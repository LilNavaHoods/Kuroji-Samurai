import * as THREE from 'three';
import { AsciiSurfaceMaterial, SceneLightRegistry } from '../graphics/AsciiSurfaceMaterial';
import { mergeNormalizedGeometries } from '../graphics/EmissiveFxBuilder';
import { GlyphAtlasGenerator } from '../graphics/GlyphAtlasGenerator';
import type { ProceduralTextureLibrary } from '../graphics/ProceduralTextureLibrary';
import { SURFACE_HERO_RAMP, SURFACE_STONE_RAMP } from '../graphics/asciiMath';
import {
  RAIL_CORRIDOR_Z,
  RAIL_DECK_HEIGHT_OFFSET,
  SIDEWALK_HEIGHT,
  type CityRoadNetwork,
} from '../world/city/CityRoadNetwork';
import {
  buildPolylineMetrics,
  clampNumber,
  normalizeAngleRad,
  resetPlayerCollisionAdjustment,
  samplePolylineRouteInto,
  shortestAngleDelta,
  testObbCirclePushInto,
  wrapPositive,
  type MobilityEnvironmentSnapshot,
  type MonorailScheduleSnapshot,
  type PassengerState,
  type PlayerCollisionAdjustment,
  type TransitMode,
  type TransitStop,
  type Vec2XZ,
} from './mobilityTypes';
import { TRAFFIC_MAX_PLAYER_PUSH_PER_FRAME, VEHICLE_DIMENSIONS, type TrafficSystem } from './TrafficSystem';

export const MONORAIL_TRACK_HALF_GAP = 2.8;
export const MONORAIL_HALF_SPAN_X = 356;
export const MONORAIL_TRAIN_COUNT = 2;
export const MONORAIL_CARS_PER_TRAIN = 4;
export const MONORAIL_CAR_SPACING = 5.2;
export const MONORAIL_CRUISE_SPEED = 15.5;
export const MONORAIL_HEADWAY_SECONDS = 90.0;
export const MONORAIL_STOP_DWELL_SECONDS = 7.5;

export const BUS_COUNT = 4;
export const BUS_STOP_DWELL_SECONDS = 6.0;
export const MAX_TRANSIT_PASSENGERS = 18;

export interface PublicTransitOptions {
  atlas?: GlyphAtlasGenerator;
  heroAtlas?: GlyphAtlasGenerator;
  lightRegistry?: SceneLightRegistry;
  pbrTextures?: ProceduralTextureLibrary;
  isSoftwareGl?: boolean;
}

export interface MonorailTrainAgent {
  readonly id: string;
  readonly index: number;
  readonly headGroup: THREE.Group;
  readonly carGroups: THREE.Group[];
  readonly doorGlowMesh: THREE.Mesh;
  routeDist: number;
  speed: number;
  targetStationIndex: number;
  dwellTimer: number;
  doorsOpen: boolean;
  currentStopId: string | null;
  x: number;
  y: number;
  z: number;
  yaw: number;
}

export interface UrbanBusAgent {
  readonly id: string;
  readonly index: number;
  readonly root: THREE.Group;
  readonly doorGlowMesh: THREE.Mesh;
  readonly headLightMesh: THREE.Mesh;
  readonly tailLightMesh: THREE.Mesh;
  routeDist: number;
  speed: number;
  dwellTimer: number;
  doorsOpen: boolean;
  currentStopId: string | null;
  lastServedStopId: string | null;
  x: number;
  y: number;
  z: number;
  yaw: number;
}

export interface TransitPassengerAgent {
  readonly id: string;
  readonly mode: TransitMode;
  readonly mesh: THREE.Group;
  state: PassengerState;
  homeStopIndex: number;
  destStopIndex: number;
  currentStopIndex: number;
  vehicleIndex: number; // index into trains[] or buses[] when riding/boarding
  seatOffsetX: number;
  seatOffsetY: number;
  seatOffsetZ: number;
  stateTimer: number;
  x: number;
  y: number;
  z: number;
}

const _routeSample = { x: 0, z: 0, tx: 1, tz: 0, segIndex: 0, localT: 0 };

function buildClosedMonorailLoop(): {
  waypoints: Vec2XZ[];
  segmentLengths: number[];
  cumulativeLengths: number[];
  totalLength: number;
} {
  const waypoints: Vec2XZ[] = [];
  const halfX = MONORAIL_HALF_SPAN_X;
  const r = MONORAIL_TRACK_HALF_GAP;
  const zEast = RAIL_CORRIDOR_Z - r; // heading +X
  const zWest = RAIL_CORRIDOR_Z + r; // heading -X

  // Eastbound straight (-halfX -> +halfX)
  const steps = 16;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    waypoints.push({ x: -halfX + t * halfX * 2, z: zEast });
  }
  // East turnaround semicircular arc (+halfX, center RAIL_CORRIDOR_Z, -PI/2 -> +PI/2)
  const arcSteps = 10;
  for (let i = 1; i < arcSteps; i++) {
    const ang = -Math.PI * 0.5 + (i / arcSteps) * Math.PI;
    waypoints.push({ x: halfX + Math.cos(ang) * r, z: RAIL_CORRIDOR_Z + Math.sin(ang) * r });
  }
  // Westbound straight (+halfX -> -halfX)
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    waypoints.push({ x: halfX - t * halfX * 2, z: zWest });
  }
  // West turnaround semicircular arc (-halfX, center RAIL_CORRIDOR_Z, +PI/2 -> +3*PI/2)
  for (let i = 1; i < arcSteps; i++) {
    const ang = Math.PI * 0.5 + (i / arcSteps) * Math.PI;
    waypoints.push({ x: -halfX + Math.cos(ang) * r, z: RAIL_CORRIDOR_Z + Math.sin(ang) * r });
  }

  const metrics = buildPolylineMetrics(waypoints, true);
  return { waypoints, ...metrics };
}

function buildBusRingRoute(): {
  waypoints: Array<{ x: number; z: number; isCorner: boolean; axis: 'x' | 'z' }>;
  segmentLengths: number[];
  cumulativeLengths: number[];
  totalLength: number;
} {
  // Runs cleanly along the Grand Arterial Ring (±192m, outer right-hand lane +3.8m CCW)
  // linking directly to arterial bus stops without ever touching Arrival Plaza (0, 0).
  const r = 192 - 3.6; // clockwise right-hand lane inside ±192m arterial
  const cr = 8.5;
  const waypoints: Array<{ x: number; z: number; isCorner: boolean; axis: 'x' | 'z' }> = [];

  const pushStraight = (x0: number, z0: number, x1: number, z1: number, axis: 'x' | 'z') => {
    const count = 8;
    for (let i = 0; i < count; i++) {
      const t = i / count;
      waypoints.push({ x: x0 + (x1 - x0) * t, z: z0 + (z1 - z0) * t, isCorner: false, axis });
    }
  };
  const pushArc = (cx: number, cz: number, a0: number, a1: number, axis: 'x' | 'z') => {
    const steps = 4;
    for (let i = 0; i <= steps; i++) {
      const ang = a0 + ((a1 - a0) * i) / steps;
      waypoints.push({ x: cx + Math.cos(ang) * cr, z: cz + Math.sin(ang) * cr, isCorner: true, axis });
    }
  };

  pushStraight(-r + cr, -r, r - cr, -r, 'x');
  pushArc(r - cr, -r + cr, -Math.PI * 0.5, 0, 'z');
  pushStraight(r, -r + cr, r, r - cr, 'z');
  pushArc(r - cr, r - cr, 0, Math.PI * 0.5, 'x');
  pushStraight(r - cr, r, -r + cr, r, 'x');
  pushArc(-r + cr, r - cr, Math.PI * 0.5, Math.PI, 'z');
  pushStraight(-r, r - cr, -r, -r + cr, 'z');
  pushArc(-r + cr, -r + cr, Math.PI, Math.PI * 1.5, 'x');

  const metrics = buildPolylineMetrics(waypoints, true);
  return { waypoints, ...metrics };
}

function findNearestRouteDistance(
  waypoints: readonly { x: number; z: number }[],
  cumulativeLengths: readonly number[],
  segmentLengths: readonly number[],
  targetX: number,
  targetZ: number
): number {
  let bestDistSq = Infinity;
  let bestArc = 0;
  const n = waypoints.length;
  for (let i = 0; i < segmentLengths.length; i++) {
    const a = waypoints[i];
    const b = waypoints[(i + 1) % n];
    const vx = b.x - a.x;
    const vz = b.z - a.z;
    const lenSq = Math.max(1e-6, vx * vx + vz * vz);
    const t = clampNumber(((targetX - a.x) * vx + (targetZ - a.z) * vz) / lenSq, 0, 1);
    const px = a.x + vx * t;
    const pz = a.z + vz * t;
    const dSq = (px - targetX) * (px - targetX) + (pz - targetZ) * (pz - targetZ);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestArc = cumulativeLengths[i] + t * segmentLengths[i];
    }
  }
  return bestArc;
}

function createAsciiSignTexture(text: string, accentHex: string): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#090d16';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = accentHex;
  ctx.lineWidth = 4;
  ctx.strokeRect(4, 4, canvas.width - 8, canvas.height - 8);
  ctx.fillStyle = accentHex;
  ctx.font = 'bold 20px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, canvas.width / 2, canvas.height / 2);
  const tex = new THREE.CanvasTexture(canvas);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Kuroji Imperial City — Elevated Monorail, Urban Bus Fleet & Passenger Parenting System (Module 7).
 *
 * - Elevated monorail connects Western, Central (`central_station`), and Eastern stations along
 *   `CityRoadNetwork.transitSegments` (`z = 264`, `y = groundY + 6.2`) with end turnaround guideways
 *   and sleek articulated 4-car trains accented in glowing magenta/purple & cyan (concept art match).
 * - Urban buses traverse the closed Grand Arterial Ring (±192m), stopping at `CityRoadNetwork.busStops`
 *   on `WorldClock`-driven schedules while respecting `TrafficSystem` traffic signals.
 * - Real `THREE.Object3D` parenting for boarding/riding/disembarking commuter passengers guarantees
 *   zero floating or orphaned NPCs when a train or bus departs.
 */
export class PublicTransitSystem {
  public readonly group = new THREE.Group();
  public readonly roadNetwork: CityRoadNetwork;
  public readonly monorailStops: readonly TransitStop[];
  public readonly busStops: readonly TransitStop[];
  public readonly trains: readonly MonorailTrainAgent[];
  public readonly buses: readonly UrbanBusAgent[];
  public readonly passengers: readonly TransitPassengerAgent[];

  private readonly sampleGroundHeight: (x: number, z: number) => number;
  private readonly ownedAtlas: GlyphAtlasGenerator | null;
  private readonly ownedHeroAtlas: GlyphAtlasGenerator | null;
  private readonly monorailLoop: ReturnType<typeof buildClosedMonorailLoop>;
  private readonly busRoute: ReturnType<typeof buildBusRingRoute>;

  // Shared materials (ASCII surface + restrained emissive neon trim, zero real PointLight)
  private readonly trainBodyMat: AsciiSurfaceMaterial;
  private readonly busBodyMat: AsciiSurfaceMaterial;
  private readonly stationMat: AsciiSurfaceMaterial;
  private readonly passengerMat: AsciiSurfaceMaterial;
  private readonly neonMagentaMat: THREE.MeshBasicMaterial;
  private readonly neonCyanMat: THREE.MeshBasicMaterial;
  private readonly neonAmberMat: THREE.MeshBasicMaterial;
  private readonly headLightMat: THREE.MeshBasicMaterial;
  private readonly tailLightMat: THREE.MeshBasicMaterial;
  private readonly doorOpenMat: THREE.MeshBasicMaterial;
  private readonly doorClosedMat: THREE.MeshBasicMaterial;

  private readonly disposables: Array<{ dispose: () => void }> = [];
  private disposed = false;

  constructor(
    roadNetwork: CityRoadNetwork,
    sampleGroundHeight: (x: number, z: number) => number,
    options: PublicTransitOptions = {}
  ) {
    this.roadNetwork = roadNetwork;
    this.sampleGroundHeight = sampleGroundHeight;

    if (options.atlas) {
      this.ownedAtlas = null;
    } else {
      this.ownedAtlas = GlyphAtlasGenerator.createSurfaceStripAtlas(SURFACE_STONE_RAMP, 2);
    }
    if (options.heroAtlas) {
      this.ownedHeroAtlas = null;
    } else {
      this.ownedHeroAtlas = GlyphAtlasGenerator.createSurfaceStripAtlas(SURFACE_HERO_RAMP, 2);
    }

    const stoneAtlas = options.atlas ?? this.ownedAtlas!;
    const heroAtlas = options.heroAtlas ?? this.ownedHeroAtlas!;

    const lightRegistry = options.lightRegistry ?? new SceneLightRegistry();

    this.trainBodyMat = new AsciiSurfaceMaterial({
      atlas: stoneAtlas,
      lightRegistry,
      preset: 'samuraiDarkIron',
      surfaceRole: 'character',
      baseColor: 0x3b3556,
      rimColor: 0xc084fc,
      rimStrength: 0.78,
      lumScale: 0.86,
      metallicSheen: 0.82,
      wetSpecularity: 0.74,
      pbrSet: options.pbrTextures?.wetCobbleStone,
    });

    this.busBodyMat = new AsciiSurfaceMaterial({
      atlas: stoneAtlas,
      lightRegistry,
      preset: 'stonePaver',
      surfaceRole: 'character',
      baseColor: 0x2d4862,
      rimColor: 0x38bdf8,
      rimStrength: 0.66,
      lumScale: 0.82,
      metallicSheen: 0.56,
    });

    this.stationMat = new AsciiSurfaceMaterial({
      atlas: stoneAtlas,
      lightRegistry,
      preset: 'wetFlagstone',
      baseColor: 0x455366,
      rimColor: 0x38bdf8,
      rimStrength: 0.44,
      lumScale: 0.64,
      pbrSet: options.pbrTextures?.wetFlagstone,
    });

    this.passengerMat = new AsciiSurfaceMaterial({
      atlas: heroAtlas,
      lightRegistry,
      preset: 'npcSilver',
      surfaceRole: 'character',
      baseColor: 0x9ec5e6,
      rimColor: 0xf0abfc,
      lumScale: 0.90,
    });

    this.neonMagentaMat = new THREE.MeshBasicMaterial({ color: 0xd946ef, toneMapped: false });
    this.neonCyanMat = new THREE.MeshBasicMaterial({ color: 0x38e4ff, toneMapped: false });
    this.neonAmberMat = new THREE.MeshBasicMaterial({ color: 0xffb84d, toneMapped: false });
    this.headLightMat = new THREE.MeshBasicMaterial({ color: 0xeaf6ff, toneMapped: false });
    this.tailLightMat = new THREE.MeshBasicMaterial({ color: 0xff3b5c, toneMapped: false });
    this.doorOpenMat = new THREE.MeshBasicMaterial({ color: 0x34d399, toneMapped: false });
    this.doorClosedMat = new THREE.MeshBasicMaterial({ color: 0x475569, toneMapped: false });

    this.disposables.push(
      this.trainBodyMat,
      this.busBodyMat,
      this.stationMat,
      this.passengerMat,
      this.neonMagentaMat,
      this.neonCyanMat,
      this.neonAmberMat,
      this.headLightMat,
      this.tailLightMat,
      this.doorOpenMat,
      this.doorClosedMat
    );

    // 1. Build closed monorail loop & bus ring route
    this.monorailLoop = buildClosedMonorailLoop();
    this.busRoute = buildBusRingRoute();

    // 2. Define 3 Monorail Stations along the existing viaduct (West, Central, East)
    const stationDefs: ReadonlyArray<{
      id: string;
      name: string;
      sign: string;
      x: number;
      z: number;
      trackSide: 'eastbound' | 'westbound';
    }> = [
      { id: 'mono_west_eb', name: 'Estação Oeste', sign: '[L1] OESTE >>', x: -240, z: RAIL_CORRIDOR_Z - MONORAIL_TRACK_HALF_GAP, trackSide: 'eastbound' },
      { id: 'mono_central_eb', name: 'Estação Central', sign: '[L1] CENTRAL', x: 0, z: RAIL_CORRIDOR_Z - MONORAIL_TRACK_HALF_GAP, trackSide: 'eastbound' },
      { id: 'mono_east_eb', name: 'Estação Leste', sign: '[L1] LESTE <<', x: 240, z: RAIL_CORRIDOR_Z - MONORAIL_TRACK_HALF_GAP, trackSide: 'eastbound' },
      { id: 'mono_east_wb', name: 'Estação Leste', sign: '[L1] LESTE <<', x: 240, z: RAIL_CORRIDOR_Z + MONORAIL_TRACK_HALF_GAP, trackSide: 'westbound' },
      { id: 'mono_central_wb', name: 'Estação Central', sign: '[L1] CENTRAL', x: 0, z: RAIL_CORRIDOR_Z + MONORAIL_TRACK_HALF_GAP, trackSide: 'westbound' },
      { id: 'mono_west_wb', name: 'Estação Oeste', sign: '[L1] OESTE >>', x: -240, z: RAIL_CORRIDOR_Z + MONORAIL_TRACK_HALF_GAP, trackSide: 'westbound' },
    ];

    const builtMonoStops: TransitStop[] = stationDefs.map((s) => {
      const groundY = this.sampleGroundHeight(s.x, RAIL_CORRIDOR_Z);
      return {
        id: s.id,
        name: s.name,
        mode: 'monorail',
        x: s.x,
        y: groundY + RAIL_DECK_HEIGHT_OFFSET + 0.12,
        z: s.z,
        platformYaw: s.trackSide === 'eastbound' ? Math.PI * 0.5 : -Math.PI * 0.5,
        routeDistance: findNearestRouteDistance(
          this.monorailLoop.waypoints,
          this.monorailLoop.cumulativeLengths,
          this.monorailLoop.segmentLengths,
          s.x,
          s.z
        ),
        trackSide: s.trackSide,
      };
    });
    this.monorailStops = builtMonoStops;

    // 3. Build Monorail turnaround guideways, station canopies & readable ASCII signage
    this.buildMonorailInfrastructure(stationDefs.slice(0, 3));

    // 4. Bind Urban Bus Stops along Grand Arterial Ring (±192m)
    const builtBusStops: TransitStop[] = [];
    for (let i = 0; i < roadNetwork.busStops.length; i++) {
      const bs = roadNetwork.busStops[i];
      // Select stops near the ±192m arterial loop (within 18m of ring centerline)
      const nearHorizRing = Math.abs(Math.abs(bs.z) - 192) < 18 && Math.abs(bs.x) < 192;
      const nearVertRing = Math.abs(Math.abs(bs.x) - 192) < 18 && Math.abs(bs.z) < 192;
      if (!nearHorizRing && !nearVertRing) continue;
      const gy = this.sampleGroundHeight(bs.x, bs.z);
      builtBusStops.push({
        id: bs.id,
        name: `Parada ${bs.district.toUpperCase()}`,
        mode: 'bus',
        x: bs.x,
        y: gy + SIDEWALK_HEIGHT,
        z: bs.z,
        platformYaw: bs.yaw,
        routeDistance: findNearestRouteDistance(
          this.busRoute.waypoints,
          this.busRoute.cumulativeLengths,
          this.busRoute.segmentLengths,
          bs.x,
          bs.z
        ),
        trackSide: 'road',
      });
    }
    // Guarantee at least 4 cardinal bus stops on the arterial ring even if layout shifts
    if (builtBusStops.length < 4) {
      const fallbackPoints: ReadonlyArray<{ id: string; name: string; x: number; z: number; yaw: number }> = [
        { id: 'bus_ring_n', name: 'Parada Norte', x: 0, z: -192 + 9.2, yaw: 0 },
        { id: 'bus_ring_e', name: 'Parada Leste', x: 192 - 9.2, z: 0, yaw: Math.PI * 0.5 },
        { id: 'bus_ring_s', name: 'Parada Sul', x: 0, z: 192 - 9.2, yaw: Math.PI },
        { id: 'bus_ring_w', name: 'Parada Oeste', x: -192 + 9.2, z: 0, yaw: -Math.PI * 0.5 },
      ];
      for (let i = 0; i < fallbackPoints.length; i++) {
        const fp = fallbackPoints[i];
        const gy = this.sampleGroundHeight(fp.x, fp.z);
        builtBusStops.push({
          id: fp.id,
          name: fp.name,
          mode: 'bus',
          x: fp.x,
          y: gy + SIDEWALK_HEIGHT,
          z: fp.z,
          platformYaw: fp.yaw,
          routeDistance: findNearestRouteDistance(
            this.busRoute.waypoints,
            this.busRoute.cumulativeLengths,
            this.busRoute.segmentLengths,
            fp.x,
            fp.z
          ),
          trackSide: 'road',
        });
      }
    }
    builtBusStops.sort((a, b) => a.routeDistance - b.routeDistance);
    this.busStops = builtBusStops;

    // 5. Build Articulated Elevated Monorail Trains (2 trains × 4 cars)
    const builtTrains: MonorailTrainAgent[] = [];
    for (let i = 0; i < MONORAIL_TRAIN_COUNT; i++) {
      const startDist = wrapPositive(
        (i / MONORAIL_TRAIN_COUNT) * this.monorailLoop.totalLength,
        this.monorailLoop.totalLength
      );
      const train = this.createMonorailTrain(i, startDist);
      this.group.add(train.headGroup);
      for (let c = 1; c < train.carGroups.length; c++) {
        this.group.add(train.carGroups[c]);
      }
      builtTrains.push(train);
    }
    this.trains = builtTrains;

    // 6. Build Urban Buses (4 distinct articulated ASCII buses on Grand Arterial Ring)
    const builtBuses: UrbanBusAgent[] = [];
    for (let i = 0; i < BUS_COUNT; i++) {
      const startDist = wrapPositive((i / BUS_COUNT) * this.busRoute.totalLength, this.busRoute.totalLength);
      const bus = this.createUrbanBus(i, startDist);
      this.group.add(bus.root);
      builtBuses.push(bus);
    }
    this.buses = builtBuses;

    // 7. Build Commuter Passengers with real Object3D parenting on board vehicles
    const builtPassengers: TransitPassengerAgent[] = [];
    const paxGeo = this.buildPassengerGeometry();
    this.disposables.push(paxGeo);
    const paxCount = options.isSoftwareGl ? 10 : MAX_TRANSIT_PASSENGERS;

    for (let i = 0; i < paxCount; i++) {
      const mode: TransitMode = i % 2 === 0 ? 'monorail' : 'bus';
      const stops = mode === 'monorail' ? this.monorailStops : this.busStops;
      const homeIdx = i % stops.length;
      const destIdx = (homeIdx + 1 + (i % Math.max(1, stops.length - 1))) % stops.length;
      const stop = stops[homeIdx];

      const meshGroup = new THREE.Group();
      const body = new THREE.Mesh(paxGeo, this.passengerMat);
      body.castShadow = false;
      meshGroup.add(body);
      meshGroup.position.set(stop.x, stop.y, stop.z);
      this.group.add(meshGroup);

      builtPassengers.push({
        id: `pax_${mode}_${i}`,
        mode,
        mesh: meshGroup,
        state: 'waiting',
        homeStopIndex: homeIdx,
        destStopIndex: destIdx,
        currentStopIndex: homeIdx,
        vehicleIndex: -1,
        seatOffsetX: ((i % 2) - 0.5) * 0.85,
        seatOffsetY: mode === 'monorail' ? 0.52 : 0.72,
        seatOffsetZ: ((i % 3) - 1) * 1.15,
        stateTimer: 0,
        x: stop.x,
        y: stop.y,
        z: stop.z,
      });
    }
    this.passengers = builtPassengers;
  }

  private buildMonorailInfrastructure(
    stations: ReadonlyArray<{ id: string; name: string; sign: string; x: number; z: number }>
  ): void {
    const deckParts: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
    const neonMagParts: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
    const neonCyanParts: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];

    // End turnaround loops linking eastbound (z - 2.8) and westbound (z + 2.8) smoothly
    const loopEnds = [-MONORAIL_HALF_SPAN_X, MONORAIL_HALF_SPAN_X];
    for (let e = 0; e < loopEnds.length; e++) {
      const ex = loopEnds[e];
      const gy = this.sampleGroundHeight(ex, RAIL_CORRIDOR_Z);
      const deckY = gy + RAIL_DECK_HEIGHT_OFFSET;
      const signX = ex > 0 ? 1 : -1;
      for (let i = 0; i < 6; i++) {
        const ang = (i / 6) * Math.PI - Math.PI * 0.5;
        const cx = ex + signX * Math.cos(ang) * MONORAIL_TRACK_HALF_GAP;
        const cz = RAIL_CORRIDOR_Z + Math.sin(ang) * MONORAIL_TRACK_HALF_GAP;
        const mat = new THREE.Matrix4()
          .makeTranslation(cx, deckY - 0.48, cz)
          .multiply(new THREE.Matrix4().makeRotationY(-ang * signX));
        deckParts.push({ geometry: new THREE.BoxGeometry(2.2, 0.9, 2.8), matrix: mat });
        neonCyanParts.push({
          geometry: new THREE.BoxGeometry(0.28, 0.22, 2.8),
          matrix: new THREE.Matrix4().makeTranslation(cx, deckY + 0.08, cz),
        });
      }
    }

    // Station platform canopies, access stair towers & readable ASCII signage boards
    for (let i = 0; i < stations.length; i++) {
      const st = stations[i];
      const gy = this.sampleGroundHeight(st.x, RAIL_CORRIDOR_Z);
      const deckY = gy + RAIL_DECK_HEIGHT_OFFSET;

      // Overhead futuristic station canopy
      deckParts.push({
        geometry: new THREE.BoxGeometry(28.0, 0.65, 11.4),
        matrix: new THREE.Matrix4().makeTranslation(st.x, deckY + 4.2, RAIL_CORRIDOR_Z),
      });
      // Support arches & stair access shaft to street level
      for (const sx of [-12.5, 0, 12.5]) {
        deckParts.push({
          geometry: new THREE.BoxGeometry(1.1, 4.4, 1.1),
          matrix: new THREE.Matrix4().makeTranslation(st.x + sx, deckY + 2.0, RAIL_CORRIDOR_Z - 5.2),
        });
        deckParts.push({
          geometry: new THREE.BoxGeometry(1.1, 4.4, 1.1),
          matrix: new THREE.Matrix4().makeTranslation(st.x + sx, deckY + 2.0, RAIL_CORRIDOR_Z + 5.2),
        });
      }
      // Street-to-platform stair access core (outside track clearance)
      deckParts.push({
        geometry: new THREE.BoxGeometry(3.4, RAIL_DECK_HEIGHT_OFFSET, 2.8),
        matrix: new THREE.Matrix4().makeTranslation(st.x - 10.5, gy + RAIL_DECK_HEIGHT_OFFSET * 0.5, RAIL_CORRIDOR_Z + 6.9),
      });

      // Glowing magenta & cyan trim strips framing platform roof (concept art aesthetic)
      neonMagParts.push({
        geometry: new THREE.BoxGeometry(28.2, 0.28, 0.32),
        matrix: new THREE.Matrix4().makeTranslation(st.x, deckY + 3.92, RAIL_CORRIDOR_Z - 5.75),
      });
      neonCyanParts.push({
        geometry: new THREE.BoxGeometry(28.2, 0.28, 0.32),
        matrix: new THREE.Matrix4().makeTranslation(st.x, deckY + 3.92, RAIL_CORRIDOR_Z + 5.75),
      });

      // Readable ASCII station sign plaque (skipped gracefully when document is undefined in Node)
      const signTex = createAsciiSignTexture(st.sign, '#38e4ff');
      if (signTex) {
        const signMat = new THREE.MeshBasicMaterial({ map: signTex, toneMapped: false });
        const signGeo = new THREE.PlaneGeometry(7.6, 1.9);
        const signMesh = new THREE.Mesh(signGeo, signMat);
        signMesh.position.set(st.x, deckY + 5.25, RAIL_CORRIDOR_Z - 5.65);
        signMesh.rotation.y = Math.PI;
        signMesh.userData.skipNormalPass = true;
        this.group.add(signMesh);

        const signMeshBack = new THREE.Mesh(signGeo, signMat);
        signMeshBack.position.set(st.x, deckY + 5.25, RAIL_CORRIDOR_Z + 5.65);
        signMeshBack.userData.skipNormalPass = true;
        this.group.add(signMeshBack);

        this.disposables.push(signTex, signMat, signGeo);
      }
    }

    const commit = (
      parts: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }>,
      mat: THREE.Material,
      skipNormal = false
    ) => {
      if (parts.length === 0) return;
      const geo = mergeNormalizedGeometries(parts);
      this.disposables.push(geo);
      const mesh = new THREE.Mesh(geo, mat);
      if (skipNormal) mesh.userData.skipNormalPass = true;
      mesh.receiveShadow = true;
      this.group.add(mesh);
    };

    commit(deckParts, this.stationMat, false);
    commit(neonMagParts, this.neonMagentaMat, true);
    commit(neonCyanParts, this.neonCyanMat, true);
  }

  private buildMonorailCarGeometry(isLead: boolean): {
    body: THREE.BufferGeometry;
    magTrim: THREE.BufferGeometry;
    cyanTrim: THREE.BufferGeometry;
  } {
    const bodyParts: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [
      {
        geometry: new THREE.BoxGeometry(2.38, 2.25, 4.72),
        matrix: new THREE.Matrix4().makeTranslation(0, 1.24, 0),
      },
      {
        geometry: new THREE.BoxGeometry(2.12, 0.36, 4.35),
        matrix: new THREE.Matrix4().makeTranslation(0, 2.48, 0),
      },
    ];
    if (isLead) {
      // Sleek tapered aerodynamic nose cone inspired by concept art
      bodyParts.push({
        geometry: new THREE.ConeGeometry(1.18, 1.48, 4),
        matrix: new THREE.Matrix4()
          .makeTranslation(0, 1.15, 2.95)
          .multiply(new THREE.Matrix4().makeRotationX(Math.PI * 0.5))
          .multiply(new THREE.Matrix4().makeRotationY(Math.PI * 0.25)),
      });
    }

    const magTrim = mergeNormalizedGeometries([
      {
        geometry: new THREE.BoxGeometry(2.46, 0.34, 4.46),
        matrix: new THREE.Matrix4().makeTranslation(0, 1.56, 0),
      },
      {
        geometry: new THREE.BoxGeometry(2.44, 0.18, 4.46),
        matrix: new THREE.Matrix4().makeTranslation(0, 0.52, 0),
      },
    ]);

    const cyanTrim = mergeNormalizedGeometries([
      {
        geometry: new THREE.BoxGeometry(isLead ? 1.65 : 2.44, 0.22, isLead ? 0.36 : 4.25),
        matrix: new THREE.Matrix4().makeTranslation(0, isLead ? 1.05 : 2.46, isLead ? 3.22 : 0),
      },
    ]);

    return {
      body: mergeNormalizedGeometries(bodyParts),
      magTrim,
      cyanTrim,
    };
  }

  private createMonorailTrain(index: number, startDist: number): MonorailTrainAgent {
    const carGroups: THREE.Group[] = [];
    const leadAssets = this.buildMonorailCarGeometry(true);
    const midAssets = this.buildMonorailCarGeometry(false);
    const doorGeo = new THREE.BoxGeometry(2.50, 1.42, 1.05);
    this.disposables.push(
      leadAssets.body,
      leadAssets.magTrim,
      leadAssets.cyanTrim,
      midAssets.body,
      midAssets.magTrim,
      midAssets.cyanTrim,
      doorGeo
    );

    const doorGlowMesh = new THREE.Mesh(doorGeo, this.doorClosedMat);
    doorGlowMesh.position.set(0, 1.08, 0);
    doorGlowMesh.userData.skipNormalPass = true;

    for (let c = 0; c < MONORAIL_CARS_PER_TRAIN; c++) {
      const assets = c === 0 ? leadAssets : midAssets;
      const grp = new THREE.Group();
      const bodyMesh = new THREE.Mesh(assets.body, this.trainBodyMat);
      bodyMesh.castShadow = true;
      const magMesh = new THREE.Mesh(assets.magTrim, this.neonMagentaMat);
      magMesh.userData.skipNormalPass = true;
      const cyanMesh = new THREE.Mesh(assets.cyanTrim, this.neonCyanMat);
      cyanMesh.userData.skipNormalPass = true;
      grp.add(bodyMesh, magMesh, cyanMesh);
      if (c === 0) grp.add(doorGlowMesh);
      carGroups.push(grp);
    }

    samplePolylineRouteInto(
      this.monorailLoop.waypoints,
      this.monorailLoop.segmentLengths,
      this.monorailLoop.cumulativeLengths,
      this.monorailLoop.totalLength,
      true,
      startDist,
      _routeSample
    );
    const gy = this.sampleGroundHeight(_routeSample.x, _routeSample.z);

    return {
      id: `monorail_${index}`,
      index,
      headGroup: carGroups[0],
      carGroups,
      doorGlowMesh,
      routeDist: startDist,
      speed: MONORAIL_CRUISE_SPEED,
      targetStationIndex: index * 3,
      dwellTimer: 0,
      doorsOpen: false,
      currentStopId: null,
      x: _routeSample.x,
      y: gy + RAIL_DECK_HEIGHT_OFFSET + 0.14,
      z: _routeSample.z,
      yaw: Math.atan2(_routeSample.tx, _routeSample.tz),
    };
  }

  private createUrbanBus(index: number, startDist: number): UrbanBusAgent {
    const dims = VEHICLE_DIMENSIONS.bus;
    const parts: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [
      {
        geometry: new THREE.BoxGeometry(dims.width, dims.height - 0.35, dims.length),
        matrix: new THREE.Matrix4().makeTranslation(0, dims.height * 0.5 + 0.18, 0),
      },
      {
        geometry: new THREE.BoxGeometry(dims.width - 0.25, 0.24, dims.length - 0.8),
        matrix: new THREE.Matrix4().makeTranslation(0, dims.height + 0.12, 0),
      },
    ];
    for (const [wx, wz] of [
      [-dims.wheelOffsetX, dims.wheelOffsetZ],
      [dims.wheelOffsetX, dims.wheelOffsetZ],
      [-dims.wheelOffsetX, -dims.wheelOffsetZ],
      [dims.wheelOffsetX, -dims.wheelOffsetZ],
    ] as const) {
      parts.push({
        geometry: new THREE.CylinderGeometry(0.42, 0.42, 0.30, 8),
        matrix: new THREE.Matrix4()
          .makeTranslation(wx, 0.42, wz)
          .multiply(new THREE.Matrix4().makeRotationZ(Math.PI * 0.5)),
      });
    }

    const bodyGeo = mergeNormalizedGeometries(parts);
    const routeSignGeo = new THREE.BoxGeometry(1.78, 0.34, 0.24);
    routeSignGeo.translate(0, 2.55, dims.length * 0.5 + 0.04);
    const headGeo = new THREE.BoxGeometry(1.92, 0.22, 0.14);
    headGeo.translate(0, 0.72, dims.length * 0.5 + 0.05);
    const tailGeo = new THREE.BoxGeometry(2.04, 0.22, 0.14);
    tailGeo.translate(0, 0.84, -dims.length * 0.5 - 0.05);
    const doorGeo = new THREE.BoxGeometry(0.18, 1.85, 1.65);
    doorGeo.translate(dims.width * 0.5 + 0.04, 1.24, 1.85);
    this.disposables.push(bodyGeo, routeSignGeo, headGeo, tailGeo, doorGeo);

    const root = new THREE.Group();
    const bodyMesh = new THREE.Mesh(bodyGeo, this.busBodyMat);
    bodyMesh.castShadow = true;
    bodyMesh.receiveShadow = true;
    const signMesh = new THREE.Mesh(routeSignGeo, this.neonAmberMat);
    signMesh.userData.skipNormalPass = true;
    const headLightMesh = new THREE.Mesh(headGeo, this.headLightMat);
    headLightMesh.userData.skipNormalPass = true;
    const tailLightMesh = new THREE.Mesh(tailGeo, this.tailLightMat);
    tailLightMesh.userData.skipNormalPass = true;
    const doorGlowMesh = new THREE.Mesh(doorGeo, this.doorClosedMat);
    doorGlowMesh.userData.skipNormalPass = true;

    root.add(bodyMesh, signMesh, headLightMesh, tailLightMesh, doorGlowMesh);

    samplePolylineRouteInto(
      this.busRoute.waypoints,
      this.busRoute.segmentLengths,
      this.busRoute.cumulativeLengths,
      this.busRoute.totalLength,
      true,
      startDist,
      _routeSample
    );
    const gy = this.sampleGroundHeight(_routeSample.x, _routeSample.z);

    return {
      id: `bus_${index}`,
      index,
      root,
      doorGlowMesh,
      headLightMesh,
      tailLightMesh,
      routeDist: startDist,
      speed: dims.maxSpeed * 0.65,
      dwellTimer: 0,
      doorsOpen: false,
      currentStopId: null,
      lastServedStopId: null,
      x: _routeSample.x,
      y: gy,
      z: _routeSample.z,
      yaw: Math.atan2(_routeSample.tx, _routeSample.tz),
    };
  }

  private buildPassengerGeometry(): THREE.BufferGeometry {
    return mergeNormalizedGeometries([
      {
        geometry: new THREE.CylinderGeometry(0.18, 0.25, 1.12, 6),
        matrix: new THREE.Matrix4().makeTranslation(0, 0.62, 0),
      },
      {
        geometry: new THREE.SphereGeometry(0.15, 6, 5),
        matrix: new THREE.Matrix4().makeTranslation(0, 1.36, 0),
      },
    ]);
  }

  public resolveBusPlayerCollision(
    playerX: number,
    playerY: number,
    playerZ: number,
    playerRadius: number,
    out: PlayerCollisionAdjustment
  ): PlayerCollisionAdjustment {
    resetPlayerCollisionAdjustment(out);
    const dims = VEHICLE_DIMENSIONS.bus;
    for (let i = 0; i < this.buses.length; i++) {
      const b = this.buses[i];
      if (Math.abs(playerY - b.y) > dims.height + 1.0) continue;
      const dx = playerX - b.x;
      const dz = playerZ - b.z;
      const broadR = dims.length * 0.6 + playerRadius;
      if (dx * dx + dz * dz > broadR * broadR) continue;
      if (
        testObbCirclePushInto(
          b.x,
          b.z,
          b.yaw,
          dims.width * 0.5,
          dims.length * 0.5,
          playerX,
          playerZ,
          playerRadius,
          TRAFFIC_MAX_PLAYER_PUSH_PER_FRAME,
          out,
          'bus'
        )
      ) {
        b.speed = Math.min(b.speed, 0.35);
        return out;
      }
    }
    return out;
  }

  public getScheduleSnapshot(): MonorailScheduleSnapshot {
    let doorsOpenCount = 0;
    for (let i = 0; i < this.trains.length; i++) {
      if (this.trains[i].doorsOpen) doorsOpenCount++;
    }
    const lead = this.trains[0];
    const nextStop = this.monorailStops[lead.targetStationIndex % this.monorailStops.length];
    return {
      activeTrains: this.trains.length,
      headwaySeconds: MONORAIL_HEADWAY_SECONDS,
      stateLabel: doorsOpenCount > 0 ? 'EMBARQUE' : 'EM TRANSITO',
      nextStationName: nextStop?.name ?? 'Estação Central',
      doorsOpenCount,
    };
  }

  public getPassengerCounts(): { waiting: number; riding: number; total: number } {
    let waiting = 0;
    let riding = 0;
    for (let i = 0; i < this.passengers.length; i++) {
      const st = this.passengers[i].state;
      if (st === 'riding') riding++;
      else if (st === 'waiting' || st === 'boarding') waiting++;
    }
    return { waiting, riding, total: this.passengers.length };
  }

  public getMonorailLoopLength(): number {
    return this.monorailLoop.totalLength;
  }

  public update(
    dt: number,
    _elapsedTime: number,
    playerX: number,
    playerZ: number,
    env: MobilityEnvironmentSnapshot,
    trafficSystem?: TrafficSystem
  ): void {
    if (this.disposed) return;
    const safeDt = Math.min(Math.max(dt, 0), 0.05);

    const glowScale = clampNumber(
      0.52 + env.artificialLightFactor * 0.65 + env.rainIntensity * 0.22,
      0.45,
      1.35
    );
    this.neonMagentaMat.color.setRGB(0.85 * glowScale, 0.27 * glowScale, 0.94 * glowScale);
    this.neonCyanMat.color.setRGB(0.22 * glowScale, 0.89 * glowScale, 1.0 * glowScale);
    this.neonAmberMat.color.setRGB(1.0 * glowScale, 0.72 * glowScale, 0.30 * glowScale);
    this.headLightMat.color.setRGB(0.90 * glowScale, 0.95 * glowScale, 1.0 * glowScale);
    this.tailLightMat.color.setRGB(1.0 * glowScale, 0.22 * glowScale, 0.35 * glowScale);

    const weatherMult = clampNumber(1.0 - env.rainIntensity * 0.2 - (env.isStorming ? 0.12 : 0), 0.65, 1.0);

    // 1. Step Elevated Monorail Trains along closed viaduct loop with scheduled station stops
    for (let i = 0; i < this.trains.length; i++) {
      const tr = this.trains[i];
      if (tr.dwellTimer > 0) {
        tr.dwellTimer -= safeDt;
        tr.speed = 0;
        tr.doorsOpen = true;
        tr.doorGlowMesh.material = this.doorOpenMat;
        if (tr.dwellTimer <= 0) {
          tr.doorsOpen = false;
          tr.doorGlowMesh.material = this.doorClosedMat;
          tr.currentStopId = null;
          tr.targetStationIndex = (tr.targetStationIndex + 1) % this.monorailStops.length;
        }
      } else {
        const stop = this.monorailStops[tr.targetStationIndex];
        const distToStop = wrapPositive(
          stop.routeDistance - tr.routeDist,
          this.monorailLoop.totalLength
        );
        let desiredSpeed = MONORAIL_CRUISE_SPEED * weatherMult;
        if (distToStop < 26) {
          desiredSpeed = Math.max(1.8, MONORAIL_CRUISE_SPEED * (distToStop / 26));
        }
        tr.speed += (desiredSpeed - tr.speed) * Math.min(1, safeDt * 4.2);
        tr.routeDist = wrapPositive(tr.routeDist + tr.speed * safeDt, this.monorailLoop.totalLength);

        if (distToStop <= Math.max(1.4, tr.speed * safeDt + 0.5)) {
          tr.routeDist = stop.routeDistance;
          tr.speed = 0;
          tr.dwellTimer = MONORAIL_STOP_DWELL_SECONDS;
          tr.doorsOpen = true;
          tr.currentStopId = stop.id;
          tr.doorGlowMesh.material = this.doorOpenMat;
        }
      }

      // Position lead & trailing articulated cars smoothly along the closed polyline
      for (let c = 0; c < tr.carGroups.length; c++) {
        const carArc = wrapPositive(tr.routeDist - c * MONORAIL_CAR_SPACING, this.monorailLoop.totalLength);
        samplePolylineRouteInto(
          this.monorailLoop.waypoints,
          this.monorailLoop.segmentLengths,
          this.monorailLoop.cumulativeLengths,
          this.monorailLoop.totalLength,
          true,
          carArc,
          _routeSample
        );
        const carGroundY = this.sampleGroundHeight(_routeSample.x, _routeSample.z);
        const carY = carGroundY + RAIL_DECK_HEIGHT_OFFSET + 0.14;
        const yaw = Math.atan2(_routeSample.tx, _routeSample.tz);
        const grp = tr.carGroups[c];
        grp.position.set(_routeSample.x, carY, _routeSample.z);
        grp.rotation.set(0, yaw, 0);
        if (c === 0) {
          tr.x = _routeSample.x;
          tr.y = carY;
          tr.z = _routeSample.z;
          tr.yaw = yaw;
        }
      }
    }

    // 2. Step Urban Buses along Grand Arterial Ring (±192m) with stops & signal obedience
    const busDims = VEHICLE_DIMENSIONS.bus;
    for (let i = 0; i < this.buses.length; i++) {
      const bus = this.buses[i];
      if (bus.dwellTimer > 0) {
        bus.dwellTimer -= safeDt;
        bus.speed = 0;
        bus.doorsOpen = true;
        bus.doorGlowMesh.material = this.doorOpenMat;
        if (bus.dwellTimer <= 0) {
          bus.doorsOpen = false;
          bus.doorGlowMesh.material = this.doorClosedMat;
          bus.lastServedStopId = bus.currentStopId;
          bus.currentStopId = null;
        }
      } else {
        let targetSpeed = busDims.maxSpeed * weatherMult;

        samplePolylineRouteInto(
          this.busRoute.waypoints,
          this.busRoute.segmentLengths,
          this.busRoute.cumulativeLengths,
          this.busRoute.totalLength,
          true,
          bus.routeDist,
          _routeSample
        );
        const wp = this.busRoute.waypoints[_routeSample.segIndex];
        if (wp.isCorner) targetSpeed *= 0.56;

        // Obey red lights at nearest arterial signalized intersection via TrafficSystem
        if (trafficSystem) {
          const ixId = `ix_${Math.round(bus.x / 48) * 48}_${Math.round(bus.z / 48) * 48}`;
          const phase = trafficSystem.getSignalPhase(ixId, wp.axis);
          if (phase === 'red') {
            const ixX = Math.round(bus.x / 48) * 48;
            const ixZ = Math.round(bus.z / 48) * 48;
            const fwdX = _routeSample.tx;
            const fwdZ = _routeSample.tz;
            const dx = ixX - bus.x;
            const dz = ixZ - bus.z;
            const fwdDist = dx * fwdX + dz * fwdZ;
            if (fwdDist > 8 && fwdDist < 20) {
              targetSpeed = fwdDist < 12 ? 0 : targetSpeed * 0.4;
            }
          }
        }

        // Stop at upcoming arterial bus stop
        for (let s = 0; s < this.busStops.length; s++) {
          const stop = this.busStops[s];
          if (stop.id === bus.lastServedStopId) continue;
          const distToStop = wrapPositive(stop.routeDistance - bus.routeDist, this.busRoute.totalLength);
          if (distToStop < 16) {
            targetSpeed = Math.min(targetSpeed, Math.max(1.2, busDims.maxSpeed * (distToStop / 16)));
          }
          if (distToStop <= Math.max(1.2, bus.speed * safeDt + 0.6)) {
            bus.routeDist = stop.routeDistance;
            bus.speed = 0;
            bus.dwellTimer = BUS_STOP_DWELL_SECONDS;
            bus.doorsOpen = true;
            bus.currentStopId = stop.id;
            bus.doorGlowMesh.material = this.doorOpenMat;
            break;
          }
        }

        // Clear lastServedStopId once bus pulls away
        if (bus.lastServedStopId) {
          const served = this.busStops.find((s) => s.id === bus.lastServedStopId);
          if (served) {
            const dAway = Math.hypot(served.x - bus.x, served.z - bus.z);
            if (dAway > 28) bus.lastServedStopId = null;
          }
        }

        // Yield safely to player standing directly in front of the bus
        const pdx = playerX - bus.x;
        const pdz = playerZ - bus.z;
        const pFwd = pdx * _routeSample.tx + pdz * _routeSample.tz;
        const pSide = Math.abs(pdx * _routeSample.tz - pdz * _routeSample.tx);
        if (pFwd > 0.2 && pFwd < busDims.length * 0.5 + 6.5 && pSide < busDims.width * 0.5 + 1.2) {
          targetSpeed = 0;
        }

        if (bus.dwellTimer <= 0) {
          const accel = targetSpeed < bus.speed ? 9.5 : 4.2;
          bus.speed = Math.max(0, bus.speed + (targetSpeed - bus.speed) * Math.min(1, safeDt * accel));
          bus.routeDist = wrapPositive(bus.routeDist + bus.speed * safeDt, this.busRoute.totalLength);
        }
      }

      samplePolylineRouteInto(
        this.busRoute.waypoints,
        this.busRoute.segmentLengths,
        this.busRoute.cumulativeLengths,
        this.busRoute.totalLength,
        true,
        bus.routeDist,
        _routeSample
      );
      bus.x = _routeSample.x;
      bus.z = _routeSample.z;
      bus.y = this.sampleGroundHeight(bus.x, bus.z);
      const desiredYaw = Math.atan2(_routeSample.tx, _routeSample.tz);
      bus.yaw = normalizeAngleRad(bus.yaw + shortestAngleDelta(bus.yaw, desiredYaw) * Math.min(1, safeDt * 7.5));
      bus.root.position.set(bus.x, bus.y + 0.04, bus.z);
      bus.root.rotation.set(0, bus.yaw, 0);
    }

    // 3. Step Commuter Passenger Boarding / Real Object3D Parenting / Disembarking
    this.updatePassengers(safeDt);
  }

  private updatePassengers(dt: number): void {
    for (let i = 0; i < this.passengers.length; i++) {
      const p = this.passengers[i];
      const isMono = p.mode === 'monorail';
      const stops = isMono ? this.monorailStops : this.busStops;
      const stop = stops[p.currentStopIndex % stops.length];

      if (p.state === 'waiting') {
        // Ensure passenger stays grounded at the stop platform when waiting
        if (p.mesh.parent !== this.group) {
          this.group.add(p.mesh);
        }
        p.x = stop.x + Math.cos(stop.platformYaw) * (i % 3 - 1) * 0.8;
        p.y = stop.y;
        p.z = stop.z + Math.sin(stop.platformYaw) * (i % 3 - 1) * 0.8;
        p.mesh.position.set(p.x, p.y, p.z);

        // Check if an open-door vehicle is currently stopped at this exact platform
        const vehCount = isMono ? this.trains.length : this.buses.length;
        for (let v = 0; v < vehCount; v++) {
          const open = isMono ? this.trains[v].doorsOpen : this.buses[v].doorsOpen;
          const stopId = isMono ? this.trains[v].currentStopId : this.buses[v].currentStopId;
          if (open && stopId === stop.id) {
            p.state = 'boarding';
            p.vehicleIndex = v;
            p.stateTimer = 0.65;
            break;
          }
        }
      } else if (p.state === 'boarding') {
        p.stateTimer -= dt;
        if (p.stateTimer <= 0) {
          const parentObj = isMono
            ? this.trains[p.vehicleIndex].carGroups[1 % MONORAIL_CARS_PER_TRAIN]
            : this.buses[p.vehicleIndex].root;
          // REAL Three.js scene-graph parenting — impossible to float or detach when vehicle moves!
          parentObj.add(p.mesh);
          p.mesh.position.set(p.seatOffsetX, p.seatOffsetY, p.seatOffsetZ);
          p.state = 'riding';
        }
      } else if (p.state === 'riding') {
        const veh = isMono ? this.trains[p.vehicleIndex] : this.buses[p.vehicleIndex];
        p.x = veh.x;
        p.y = veh.y;
        p.z = veh.z;
        const destStop = stops[p.destStopIndex % stops.length];
        if (veh.doorsOpen && veh.currentStopId === destStop.id) {
          p.state = 'disembarking';
          p.stateTimer = 0.55;
        }
      } else if (p.state === 'disembarking') {
        p.stateTimer -= dt;
        if (p.stateTimer <= 0) {
          const destStop = stops[p.destStopIndex % stops.length];
          // Reparent cleanly back to world group at destination stop
          this.group.add(p.mesh);
          p.currentStopIndex = p.destStopIndex;
          p.destStopIndex = (p.currentStopIndex + 1 + (i % Math.max(1, stops.length - 1))) % stops.length;
          p.vehicleIndex = -1;
          p.x = destStop.x;
          p.y = destStop.y;
          p.z = destStop.z;
          p.mesh.position.set(p.x, p.y, p.z);
          p.state = 'arrived';
          p.stateTimer = 3.0;
        }
      } else if (p.state === 'arrived') {
        p.stateTimer -= dt;
        if (p.stateTimer <= 0) {
          p.state = 'waiting';
        }
      }
    }
  }

  public setWireframe(wireframe: boolean): void {
    this.trainBodyMat.wireframe = wireframe;
    this.busBodyMat.wireframe = wireframe;
    this.stationMat.wireframe = wireframe;
    this.passengerMat.wireframe = wireframe;
    this.neonMagentaMat.wireframe = wireframe;
    this.neonCyanMat.wireframe = wireframe;
    this.neonAmberMat.wireframe = wireframe;
    this.headLightMat.wireframe = wireframe;
    this.tailLightMat.wireframe = wireframe;
    this.doorOpenMat.wireframe = wireframe;
    this.doorClosedMat.wireframe = wireframe;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    // Safely detach any riding passengers from vehicle parent groups before clearing
    for (let i = 0; i < this.passengers.length; i++) {
      const p = this.passengers[i];
      if (p.mesh.parent) p.mesh.parent.remove(p.mesh);
    }
    for (let i = 0; i < this.disposables.length; i++) {
      this.disposables[i].dispose();
    }
    this.ownedAtlas?.dispose();
    this.ownedHeroAtlas?.dispose();
    this.group.clear();
  }
}
