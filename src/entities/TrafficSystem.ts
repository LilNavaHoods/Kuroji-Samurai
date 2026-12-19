import * as THREE from 'three';
import { AsciiSurfaceMaterial, SceneLightRegistry } from '../graphics/AsciiSurfaceMaterial';
import { mergeNormalizedGeometries } from '../graphics/EmissiveFxBuilder';
import { GlyphAtlasGenerator } from '../graphics/GlyphAtlasGenerator';
import type { ProceduralTextureLibrary } from '../graphics/ProceduralTextureLibrary';
import { SURFACE_STONE_RAMP } from '../graphics/asciiMath';
import { SIDEWALK_HEIGHT, type CityRoadNetwork, type RoadIntersectionSpec } from '../world/city/CityRoadNetwork';
import { WORLD_CHUNK_SIZE } from '../world/WorldLayout';
import { hash2D } from '../world/WorldSeed';
import {
  buildPolylineMetrics,
  clampNumber,
  computeTrafficDensityForHour,
  normalizeAngleRad,
  resetPlayerCollisionAdjustment,
  samplePolylineRouteInto,
  shortestAngleDelta,
  testObbCirclePushInto,
  wrapPositive,
  type MobilityEnvironmentSnapshot,
  type PlayerCollisionAdjustment,
  type RoadVehicleClass,
  type TrafficRoute,
  type TrafficRouteWaypoint,
  type TrafficSignalPhase,
  type TrafficSignalState,
  type VehicleMotionState,
} from './mobilityTypes';

export const MAX_TRAFFIC_VEHICLES = 36;
export const MAX_TRAFFIC_VEHICLES_SOFTWARE_GL = 22;
export const TRAFFIC_NEAR_LOD_RADIUS = 78;
export const TRAFFIC_FAR_LOD_RADIUS = 225;
export const TRAFFIC_SIGNAL_CYCLE_SECONDS = 18.0;
export const TRAFFIC_MAX_PLAYER_PUSH_PER_FRAME = 0.34;
export const TRAFFIC_DEADLOCK_TIMEOUT_SECONDS = 4.6;

export interface TrafficSystemOptions {
  atlas?: GlyphAtlasGenerator;
  lightRegistry?: SceneLightRegistry;
  pbrTextures?: ProceduralTextureLibrary;
  isSoftwareGl?: boolean;
  seed?: number;
}

export interface TrafficVehicleDimensions {
  readonly width: number;
  readonly length: number;
  readonly height: number;
  readonly maxSpeed: number;
  readonly wheelOffsetX: number;
  readonly wheelOffsetZ: number;
}

export const VEHICLE_DIMENSIONS: Readonly<Record<RoadVehicleClass, TrafficVehicleDimensions>> = {
  car: { width: 1.78, length: 3.9, height: 1.38, maxSpeed: 9.8, wheelOffsetX: 0.84, wheelOffsetZ: 1.24 },
  taxi: { width: 1.82, length: 4.15, height: 1.52, maxSpeed: 9.2, wheelOffsetX: 0.86, wheelOffsetZ: 1.32 },
  delivery_van: { width: 2.08, length: 4.9, height: 2.28, maxSpeed: 7.9, wheelOffsetX: 0.96, wheelOffsetZ: 1.56 },
  bus: { width: 2.48, length: 9.2, height: 2.96, maxSpeed: 6.8, wheelOffsetX: 1.18, wheelOffsetZ: 3.0 },
  service: { width: 1.92, length: 4.4, height: 1.95, maxSpeed: 8.1, wheelOffsetX: 0.9, wheelOffsetZ: 1.38 },
};

export interface TrafficVehicleAgent {
  readonly id: string;
  readonly index: number;
  readonly vehicleClass: Exclude<RoadVehicleClass, 'bus'>;
  readonly routeIndex: number;
  readonly baseCruiseSpeed: number;
  readonly dims: TrafficVehicleDimensions;
  readonly colorHex: number;
  routeDist: number;
  speed: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  state: VehicleMotionState;
  stuckTimer: number;
  recoverTimer: number;
  active: boolean;
  lodTier: 'near' | 'far' | 'abstract';
  currentIntersectionId: string | null;
}

export interface TrafficGraphStats {
  routeCount: number;
  totalWaypoints: number;
  closedLoopCount: number;
  signalizedIntersectionCount: number;
  connectedEdgeCount: number;
  deadEndCount: number;
}

const _dummy = new THREE.Object3D();
const _tmpColor = new THREE.Color();
const _routeSample = { x: 0, z: 0, tx: 1, tz: 0, segIndex: 0, localT: 0 };

const SIGNAL_GREEN_END = 7.2;
const SIGNAL_YELLOW_END = 9.0;
const SIGNAL_RED_GREEN_END = 16.2;

const CAR_PALETTE = [0x3b82f6, 0x64748b, 0x0ea5e9, 0xe11d48, 0x8b5cf6, 0x10b981, 0xdbeafe];
const VAN_PALETTE = [0xd4dce6, 0x6b7280, 0x2563eb, 0x475569];

function buildRoundedSquareLoop(
  id: string,
  name: string,
  halfSpan: number,
  laneOffset: number,
  clockwise: boolean,
  cruiseSpeed: number,
  cornerRadius: number,
  intersections: readonly RoadIntersectionSpec[],
  isBusRoute: boolean,
  busStopLookup?: readonly { id: string; x: number; z: number; roadAxis: 'x' | 'z' }[]
): TrafficRoute {
  // Right-hand lane displacement:
  // CW in XZ (increasing angle: E->S->W->N): +X runs at z = +halfSpan + laneOffset? Wait:
  // Check right-hand rule in (X right, Z down):
  // Moving +X (east): right hand is +Z (south).
  // Moving +Z (south): right hand is -X (west).
  // Moving -X (west): right hand is -Z (north).
  // Moving -Z (north): right hand is +X (east).
  // Thus for a CW loop (N edge going +X, E edge going +Z, S edge going -X, W edge going -Z):
  //   right hand is INSIDE (halfSpan - laneOffset)!
  // For a CCW loop (N edge going -X, W edge going +Z, S edge going +X, E edge going -Z):
  //   right hand is OUTSIDE (halfSpan + laneOffset)!
  const r = clockwise ? halfSpan - laneOffset : halfSpan + laneOffset;
  const cr = Math.min(cornerRadius, r * 0.25);

  const findNearestIx = (x: number, z: number): string | null => {
    for (let i = 0; i < intersections.length; i++) {
      const ix = intersections[i];
      if (!ix.hasTrafficSignals) continue;
      if (Math.hypot(ix.x - x, ix.z - z) < 16) return ix.id;
    }
    return null;
  };

  const waypoints: TrafficRouteWaypoint[] = [];
  const pushStraightWithStops = (
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    axis: 'x' | 'z'
  ): void => {
    const len = Math.hypot(x1 - x0, z1 - z0);
    const steps = Math.max(2, Math.round(len / 48));
    for (let i = 0; i < steps; i++) {
      const t = i / steps;
      const wx = x0 + (x1 - x0) * t;
      const wz = z0 + (z1 - z0) * t;
      let busStopId: string | null = null;
      if (isBusRoute && busStopLookup) {
        for (let b = 0; b < busStopLookup.length; b++) {
          const st = busStopLookup[b];
          if (Math.hypot(st.x - wx, st.z - wz) < 22) {
            busStopId = st.id;
            break;
          }
        }
      }
      waypoints.push({
        x: wx,
        z: wz,
        targetSpeed: cruiseSpeed,
        isCorner: false,
        intersectionId: findNearestIx(wx, wz),
        approachAxis: axis,
        busStopId,
      });
    }
  };

  const pushCornerArc = (
    cx: number,
    cz: number,
    startAng: number,
    endAng: number,
    outAxis: 'x' | 'z'
  ): void => {
    const arcSteps = 4;
    for (let i = 0; i <= arcSteps; i++) {
      const t = i / arcSteps;
      const ang = startAng + (endAng - startAng) * t;
      const wx = cx + Math.cos(ang) * cr;
      const wz = cz + Math.sin(ang) * cr;
      waypoints.push({
        x: wx,
        z: wz,
        targetSpeed: cruiseSpeed * 0.56,
        isCorner: true,
        intersectionId: null,
        approachAxis: outAxis,
        busStopId: null,
      });
    }
  };

  if (clockwise) {
    // North edge: (-r, -r) -> (+r, -r), heading +X
    pushStraightWithStops(-r + cr, -r, r - cr, -r, 'x');
    pushCornerArc(r - cr, -r + cr, -Math.PI * 0.5, 0, 'z');
    // East edge: (+r, -r) -> (+r, +r), heading +Z
    pushStraightWithStops(r, -r + cr, r, r - cr, 'z');
    pushCornerArc(r - cr, r - cr, 0, Math.PI * 0.5, 'x');
    // South edge: (+r, +r) -> (-r, +r), heading -X
    pushStraightWithStops(r - cr, r, -r + cr, r, 'x');
    pushCornerArc(-r + cr, r - cr, Math.PI * 0.5, Math.PI, 'z');
    // West edge: (-r, +r) -> (-r, -r), heading -Z
    pushStraightWithStops(-r, r - cr, -r, -r + cr, 'z');
    pushCornerArc(-r + cr, -r + cr, Math.PI, Math.PI * 1.5, 'x');
  } else {
    // CCW loop:
    // North edge: (+r, -r) -> (-r, -r), heading -X
    pushStraightWithStops(r - cr, -r, -r + cr, -r, 'x');
    pushCornerArc(-r + cr, -r + cr, -Math.PI * 0.5, -Math.PI, 'z');
    // West edge: (-r, -r) -> (-r, +r), heading +Z
    pushStraightWithStops(-r, -r + cr, -r, r - cr, 'z');
    pushCornerArc(-r + cr, r - cr, Math.PI, Math.PI * 0.5, 'x');
    // South edge: (-r, +r) -> (+r, +r), heading +X
    pushStraightWithStops(-r + cr, r, r - cr, r, 'x');
    pushCornerArc(r - cr, r - cr, Math.PI * 0.5, 0, 'z');
    // East edge: (+r, +r) -> (+r, -r), heading -Z
    pushStraightWithStops(r, r - cr, r, -r + cr, 'z');
    pushCornerArc(r - cr, -r + cr, 0, -Math.PI * 0.5, 'x');
  }

  const metrics = buildPolylineMetrics(waypoints, true);
  return {
    id,
    name,
    isClosedLoop: true,
    isBusRoute,
    waypoints,
    totalLength: metrics.totalLength,
    segmentLengths: metrics.segmentLengths,
    cumulativeLengths: metrics.cumulativeLengths,
  };
}

/**
 * Kuroji Imperial City — Road Traffic, Signal Controller & Safe Collision System (Module 7).
 *
 * - Builds continuous closed-loop road routes directly from `CityRoadNetwork` carriageways
 *   (arterials ±192m, collectors ±96m, and validated outer ring ±288m), routing cleanly around
 *   the Arrival Plaza roundabout at (0, 0) with rounded corner turns so vehicles never clip sidewalks.
 * - Zero chunk-border dead-ends: routes are global and queried/clipped per chunk during streaming.
 * - Synchronized deterministic traffic lights (green/yellow/red) with instanced emissive heads.
 * - Pooled vehicle rendering with 4 distinct procedural ASCII silhouettes, headlights/taillights
 *   controlled by Day/Night + rain (zero real per-vehicle `PointLight`), and distance LOD proxies.
 */
export class TrafficSystem {
  public readonly group = new THREE.Group();
  public readonly roadNetwork: CityRoadNetwork;
  public readonly routes: readonly TrafficRoute[];

  private readonly sampleGroundHeight: (x: number, z: number) => number;
  private readonly isSoftwareGl: boolean;
  private readonly maxVehicles: number;
  private readonly ownedAtlas: GlyphAtlasGenerator | null;

  private readonly signals: TrafficSignalState[] = [];
  private readonly signalById = new Map<string, TrafficSignalState>();
  private readonly vehicles: TrafficVehicleAgent[] = [];
  private readonly loadedChunks = new Set<string>();
  private readonly nearbySignalsScratch: TrafficSignalState[] = [];

  // Shared materials (ASCII surface + emissive lights, zero real PointLight)
  private readonly bodyMaterial: AsciiSurfaceMaterial;
  private readonly trimMaterial: AsciiSurfaceMaterial;
  private readonly headlightMaterial: THREE.MeshBasicMaterial;
  private readonly taillightMaterial: THREE.MeshBasicMaterial;
  private readonly amberBeaconMaterial: THREE.MeshBasicMaterial;
  private readonly signalGreenMat: THREE.MeshBasicMaterial;
  private readonly signalYellowMat: THREE.MeshBasicMaterial;
  private readonly signalRedMat: THREE.MeshBasicMaterial;

  // Instanced meshes grouped by vehicle class (near LOD) + simplified far proxy
  private readonly classMeshes: Record<
    Exclude<RoadVehicleClass, 'bus'>,
    { body: THREE.InstancedMesh; head: THREE.InstancedMesh; tail: THREE.InstancedMesh; indices: number[] }
  >;
  private readonly taxiRoofMesh: THREE.InstancedMesh;
  private readonly serviceBeaconMesh: THREE.InstancedMesh;
  private readonly farProxyMesh: THREE.InstancedMesh;
  private readonly signalGreenMesh: THREE.InstancedMesh;
  private readonly signalYellowMesh: THREE.InstancedMesh;
  private readonly signalRedMesh: THREE.InstancedMesh;

  private readonly disposables: Array<{ dispose: () => void }> = [];
  private activeTargetCount = 0;
  private disposed = false;

  constructor(
    roadNetwork: CityRoadNetwork,
    sampleGroundHeight: (x: number, z: number) => number,
    options: TrafficSystemOptions = {}
  ) {
    this.roadNetwork = roadNetwork;
    this.sampleGroundHeight = sampleGroundHeight;
    this.isSoftwareGl = options.isSoftwareGl ?? false;
    this.maxVehicles = this.isSoftwareGl ? MAX_TRAFFIC_VEHICLES_SOFTWARE_GL : MAX_TRAFFIC_VEHICLES;
    const seed = options.seed ?? 20250411;

    // 1. Build global connected closed-loop traffic routes strictly inside valid CityRoadNetwork corridors
    const builtRoutes: TrafficRoute[] = [];
    const inters = roadNetwork.intersections;

    // Inner Capital Collector Boulevard (±96m, right-hand offsets inside/outside)
    builtRoutes.push(
      buildRoundedSquareLoop(
        'collector_96_cw',
        'Anel Interno Sentido Horário',
        96,
        2.25,
        true,
        8.4,
        6.5,
        inters,
        false
      ),
      buildRoundedSquareLoop(
        'collector_96_ccw',
        'Anel Interno Sentido Anti-Horário',
        96,
        2.25,
        false,
        8.4,
        6.5,
        inters,
        false
      )
    );

    // Grand Arterial Boulevard (±192m, multi-lane highway loop)
    builtRoutes.push(
      buildRoundedSquareLoop(
        'arterial_192_cw',
        'Avenida Arterial Sentido Horário',
        192,
        3.2,
        true,
        10.2,
        9.0,
        inters,
        false
      ),
      buildRoundedSquareLoop(
        'arterial_192_ccw',
        'Avenida Arterial Sentido Anti-Horário',
        192,
        3.2,
        false,
        10.2,
        9.0,
        inters,
        false
      )
    );

    // Outer Collector Ring (±288m) — only added if all 4 corners lie inside organic city boundary
    const outerCornersInside =
      roadNetwork.planner.isInsideCity(-288, -288, 0) &&
      roadNetwork.planner.isInsideCity(288, -288, 0) &&
      roadNetwork.planner.isInsideCity(288, 288, 0) &&
      roadNetwork.planner.isInsideCity(-288, 288, 0);
    if (outerCornersInside) {
      builtRoutes.push(
        buildRoundedSquareLoop(
          'collector_288_cw',
          'Anel Perimetral Sentido Horário',
          288,
          2.25,
          true,
          9.4,
          7.0,
          inters,
          false
        )
      );
    }

    this.routes = builtRoutes;

    // 2. Build deterministic signal controllers for all signalized CityRoadNetwork intersections
    for (let i = 0; i < inters.length; i++) {
      const ix = inters[i];
      if (!ix.hasTrafficSignals) continue;
      const gridPhase = Math.abs(Math.round(ix.x / 48) + Math.round(ix.z / 48)) % 3;
      const state: TrafficSignalState = {
        intersectionId: ix.id,
        x: ix.x,
        z: ix.z,
        halfSpanX: ix.halfSpanX,
        halfSpanZ: ix.halfSpanZ,
        cycleOffset: gridPhase * 6.0,
        nsPhase: 'green',
        ewPhase: 'red',
      };
      this.signals.push(state);
      this.signalById.set(ix.id, state);
    }

    // 3. Create ASCII surface materials (accept optional injected atlas for headless Vitest Node runs)
    if (options.atlas) {
      this.ownedAtlas = null;
    } else {
      this.ownedAtlas = GlyphAtlasGenerator.createSurfaceStripAtlas(SURFACE_STONE_RAMP, 2);
    }
    const atlas = options.atlas ?? this.ownedAtlas!;

    const lightRegistry = options.lightRegistry ?? new SceneLightRegistry();
    this.bodyMaterial = new AsciiSurfaceMaterial({
      atlas,
      lightRegistry,
      preset: 'samuraiDarkIron',
      surfaceRole: 'character',
      baseColor: 0x9ab0c7,
      rimColor: 0x7dd3fc,
      rimStrength: 0.68,
      lumScale: 0.84,
      metallicSheen: 0.64,
      wetSpecularity: 0.62,
      pbrSet: options.pbrTextures?.wetCobbleStone,
    });

    this.trimMaterial = new AsciiSurfaceMaterial({
      atlas,
      lightRegistry,
      preset: 'stonePaver',
      surfaceRole: 'character',
      baseColor: 0x2a3340,
      rimColor: 0x94a3b8,
      rimStrength: 0.32,
      lumScale: 0.56,
    });

    this.headlightMaterial = new THREE.MeshBasicMaterial({ color: 0xeaf6ff, toneMapped: false });
    this.taillightMaterial = new THREE.MeshBasicMaterial({ color: 0xff3b5c, toneMapped: false });
    this.amberBeaconMaterial = new THREE.MeshBasicMaterial({ color: 0xffb84d, toneMapped: false });
    this.signalGreenMat = new THREE.MeshBasicMaterial({ color: 0x22d3a8, toneMapped: false });
    this.signalYellowMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24, toneMapped: false });
    this.signalRedMat = new THREE.MeshBasicMaterial({ color: 0xf43f5e, toneMapped: false });

    this.disposables.push(
      this.bodyMaterial,
      this.trimMaterial,
      this.headlightMaterial,
      this.taillightMaterial,
      this.amberBeaconMaterial,
      this.signalGreenMat,
      this.signalYellowMat,
      this.signalRedMat
    );

    // 4. Spawn deterministic pooled vehicle fleet across routes
    const classOrder: Array<Exclude<RoadVehicleClass, 'bus'>> = [
      'car',
      'car',
      'taxi',
      'delivery_van',
      'car',
      'service',
    ];
    const perClassIndices: Record<Exclude<RoadVehicleClass, 'bus'>, number[]> = {
      car: [],
      taxi: [],
      delivery_van: [],
      service: [],
    };

    for (let i = 0; i < this.maxVehicles; i++) {
      const routeIndex = i % this.routes.length;
      const route = this.routes[routeIndex];
      const slotInRoute = Math.floor(i / this.routes.length);
      const countInRoute = Math.ceil((this.maxVehicles - routeIndex) / this.routes.length);
      const baseSpacing = route.totalLength / Math.max(1, countInRoute);
      const jitter = (hash2D(i, routeIndex, seed) - 0.5) * Math.min(20, baseSpacing * 0.25);
      const startDist = wrapPositive(slotInRoute * baseSpacing + jitter, route.totalLength);

      const vClass = classOrder[i % classOrder.length];
      const dims = VEHICLE_DIMENSIONS[vClass];
      const colorHex =
        vClass === 'taxi'
          ? 0xf59e0b
          : vClass === 'service'
            ? 0x38bdf8
            : vClass === 'delivery_van'
              ? VAN_PALETTE[i % VAN_PALETTE.length]
              : CAR_PALETTE[i % CAR_PALETTE.length];

      samplePolylineRouteInto(
        route.waypoints,
        route.segmentLengths,
        route.cumulativeLengths,
        route.totalLength,
        true,
        startDist,
        _routeSample
      );
      const groundY = this.sampleGroundHeight(_routeSample.x, _routeSample.z);

      const agent: TrafficVehicleAgent = {
        id: `veh_${vClass}_${i}`,
        index: i,
        vehicleClass: vClass,
        routeIndex,
        baseCruiseSpeed: dims.maxSpeed * (0.86 + hash2D(i + 7, 3, seed) * 0.24),
        dims,
        colorHex,
        routeDist: startDist,
        speed: dims.maxSpeed * 0.6,
        x: _routeSample.x,
        y: groundY,
        z: _routeSample.z,
        yaw: Math.atan2(_routeSample.tx, _routeSample.tz),
        state: 'cruising',
        stuckTimer: 0,
        recoverTimer: 0,
        active: true,
        lodTier: 'abstract',
        currentIntersectionId: null,
      };
      this.vehicles.push(agent);
      perClassIndices[vClass].push(i);
    }

    // 5. Build distinct procedural ASCII geometries for each vehicle silhouette (zero external assets)
    const createClassGroup = (
      vClass: Exclude<RoadVehicleClass, 'bus'>,
      bodyGeo: THREE.BufferGeometry,
      headGeo: THREE.BufferGeometry,
      tailGeo: THREE.BufferGeometry
    ) => {
      const indices = perClassIndices[vClass];
      const capacity = Math.max(1, indices.length);
      const body = new THREE.InstancedMesh(bodyGeo, this.bodyMaterial, capacity);
      const head = new THREE.InstancedMesh(headGeo, this.headlightMaterial, capacity);
      const tail = new THREE.InstancedMesh(tailGeo, this.taillightMaterial, capacity);
      body.castShadow = !this.isSoftwareGl;
      body.receiveShadow = true;
      head.userData.skipNormalPass = true;
      tail.userData.skipNormalPass = true;
      body.count = 0;
      head.count = 0;
      tail.count = 0;
      this.group.add(body, head, tail);
      this.disposables.push(bodyGeo, headGeo, tailGeo, body, head, tail);
      return { body, head, tail, indices };
    };

    this.classMeshes = {
      car: createClassGroup(
        'car',
        this.buildCarGeometry(),
        this.buildLightBarGeo(1.26, 0.14, 0.12, 0.56, 1.94),
        this.buildLightBarGeo(1.36, 0.14, 0.12, 0.60, -1.94)
      ),
      taxi: createClassGroup(
        'taxi',
        this.buildTaxiGeometry(),
        this.buildLightBarGeo(1.32, 0.14, 0.12, 0.58, 2.06),
        this.buildLightBarGeo(1.40, 0.14, 0.12, 0.62, -2.06)
      ),
      delivery_van: createClassGroup(
        'delivery_van',
        this.buildVanGeometry(),
        this.buildLightBarGeo(1.56, 0.18, 0.14, 0.72, 2.44),
        this.buildLightBarGeo(1.68, 0.22, 0.14, 0.80, -2.44)
      ),
      service: createClassGroup(
        'service',
        this.buildServiceTruckGeometry(),
        this.buildLightBarGeo(1.42, 0.16, 0.12, 0.68, 2.18),
        this.buildLightBarGeo(1.52, 0.16, 0.12, 0.68, -2.18)
      ),
    };

    // Taxi glowing roof sign & service amber beacon (separate tiny instanced meshes)
    const taxiSignGeo = new THREE.BoxGeometry(0.68, 0.18, 0.28);
    taxiSignGeo.translate(0, 1.62, 0.08);
    this.taxiRoofMesh = new THREE.InstancedMesh(
      taxiSignGeo,
      this.amberBeaconMaterial,
      Math.max(1, perClassIndices.taxi.length)
    );
    this.taxiRoofMesh.userData.skipNormalPass = true;
    this.taxiRoofMesh.count = 0;

    const beaconGeo = new THREE.BoxGeometry(0.76, 0.18, 0.22);
    beaconGeo.translate(0, 2.02, 0.85);
    this.serviceBeaconMesh = new THREE.InstancedMesh(
      beaconGeo,
      this.amberBeaconMaterial,
      Math.max(1, perClassIndices.service.length)
    );
    this.serviceBeaconMesh.userData.skipNormalPass = true;
    this.serviceBeaconMesh.count = 0;

    // Simplified far LOD proxy slab (1 draw call for all distant vehicles!)
    const proxyGeo = new THREE.BoxGeometry(1.9, 1.4, 4.1);
    proxyGeo.translate(0, 0.78, 0);
    this.farProxyMesh = new THREE.InstancedMesh(proxyGeo, this.trimMaterial, this.maxVehicles);
    this.farProxyMesh.userData.skipNormalPass = true;
    this.farProxyMesh.count = 0;

    // Instanced emissive traffic signal bulbs (sized to fit ImperialCityGenerator gantry housing)
    const maxVisibleSignals = 24;
    const bulbGeo = new THREE.BoxGeometry(0.46, 0.28, 0.38);
    this.signalGreenMesh = new THREE.InstancedMesh(bulbGeo, this.signalGreenMat, maxVisibleSignals * 2);
    this.signalYellowMesh = new THREE.InstancedMesh(bulbGeo, this.signalYellowMat, maxVisibleSignals * 2);
    this.signalRedMesh = new THREE.InstancedMesh(bulbGeo, this.signalRedMat, maxVisibleSignals * 2);
    this.signalGreenMesh.userData.skipNormalPass = true;
    this.signalYellowMesh.userData.skipNormalPass = true;
    this.signalRedMesh.userData.skipNormalPass = true;
    this.signalGreenMesh.count = 0;
    this.signalYellowMesh.count = 0;
    this.signalRedMesh.count = 0;

    this.group.add(
      this.taxiRoofMesh,
      this.serviceBeaconMesh,
      this.farProxyMesh,
      this.signalGreenMesh,
      this.signalYellowMesh,
      this.signalRedMesh
    );

    this.disposables.push(
      taxiSignGeo,
      beaconGeo,
      proxyGeo,
      bulbGeo,
      this.taxiRoofMesh,
      this.serviceBeaconMesh,
      this.farProxyMesh,
      this.signalGreenMesh,
      this.signalYellowMesh,
      this.signalRedMesh
    );

    this.activeTargetCount = this.maxVehicles;
    this.updateSignals(0);
  }

  private buildLightBarGeo(
    width: number,
    height: number,
    depth: number,
    y: number,
    z: number
  ): THREE.BufferGeometry {
    const left = new THREE.BoxGeometry(width * 0.28, height, depth);
    const right = new THREE.BoxGeometry(width * 0.28, height, depth);
    const offset = width * 0.36;
    return mergeNormalizedGeometries([
      { geometry: left, matrix: new THREE.Matrix4().makeTranslation(-offset, y, z) },
      { geometry: right, matrix: new THREE.Matrix4().makeTranslation(offset, y, z) },
    ]);
  }

  private appendWheels(
    parts: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }>,
    offsetX: number,
    offsetZ: number,
    radius: number,
    width: number
  ): void {
    const wheelOffsets: ReadonlyArray<[number, number]> = [
      [-offsetX, offsetZ],
      [offsetX, offsetZ],
      [-offsetX, -offsetZ],
      [offsetX, -offsetZ],
    ];
    for (let i = 0; i < wheelOffsets.length; i++) {
      const [wx, wz] = wheelOffsets[i];
      const geo = new THREE.CylinderGeometry(radius, radius, width, 8);
      const mat = new THREE.Matrix4()
        .makeTranslation(wx, radius, wz)
        .multiply(new THREE.Matrix4().makeRotationZ(Math.PI * 0.5));
      parts.push({ geometry: geo, matrix: mat });
    }
  }

  private buildCarGeometry(): THREE.BufferGeometry {
    const parts: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
    // Lower cyber-coupe chassis + hood + cabin
    parts.push({
      geometry: new THREE.BoxGeometry(1.74, 0.52, 3.82),
      matrix: new THREE.Matrix4().makeTranslation(0, 0.56, 0),
    });
    parts.push({
      geometry: new THREE.BoxGeometry(1.46, 0.50, 2.02),
      matrix: new THREE.Matrix4().makeTranslation(0, 1.06, -0.18),
    });
    this.appendWheels(parts, 0.84, 1.24, 0.32, 0.24);
    return mergeNormalizedGeometries(parts);
  }

  private buildTaxiGeometry(): THREE.BufferGeometry {
    const parts: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
    parts.push({
      geometry: new THREE.BoxGeometry(1.78, 0.56, 4.08),
      matrix: new THREE.Matrix4().makeTranslation(0, 0.58, 0),
    });
    parts.push({
      geometry: new THREE.BoxGeometry(1.58, 0.62, 2.28),
      matrix: new THREE.Matrix4().makeTranslation(0, 1.15, -0.10),
    });
    this.appendWheels(parts, 0.86, 1.32, 0.33, 0.24);
    return mergeNormalizedGeometries(parts);
  }

  private buildVanGeometry(): THREE.BufferGeometry {
    const parts: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
    parts.push({
      geometry: new THREE.BoxGeometry(2.04, 1.72, 4.66),
      matrix: new THREE.Matrix4().makeTranslation(0, 1.24, -0.12),
    });
    parts.push({
      geometry: new THREE.BoxGeometry(1.94, 0.92, 0.72),
      matrix: new THREE.Matrix4().makeTranslation(0, 0.86, 2.15),
    });
    this.appendWheels(parts, 0.96, 1.56, 0.38, 0.28);
    return mergeNormalizedGeometries(parts);
  }

  private buildServiceTruckGeometry(): THREE.BufferGeometry {
    const parts: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
    // Forward cab + flatbed cargo frame
    parts.push({
      geometry: new THREE.BoxGeometry(1.88, 1.34, 1.62),
      matrix: new THREE.Matrix4().makeTranslation(0, 1.08, 1.24),
    });
    parts.push({
      geometry: new THREE.BoxGeometry(1.88, 0.42, 2.75),
      matrix: new THREE.Matrix4().makeTranslation(0, 0.62, -0.78),
    });
    parts.push({
      geometry: new THREE.BoxGeometry(1.76, 0.56, 0.14),
      matrix: new THREE.Matrix4().makeTranslation(0, 1.02, -2.08),
    });
    this.appendWheels(parts, 0.90, 1.38, 0.35, 0.26);
    return mergeNormalizedGeometries(parts);
  }

  public onChunkLoaded(chunkKey: string): void {
    this.loadedChunks.add(chunkKey);
  }

  public onChunkUnloaded(chunkKey: string): void {
    this.loadedChunks.delete(chunkKey);
  }

  public getLoadedChunkCount(): number {
    return this.loadedChunks.size;
  }

  public getRouteEdgesInChunk(
    chunkX: number,
    chunkZ: number
  ): Array<{ routeId: string; fromX: number; fromZ: number; toX: number; toZ: number }> {
    const minX = chunkX * WORLD_CHUNK_SIZE;
    const minZ = chunkZ * WORLD_CHUNK_SIZE;
    const maxX = minX + WORLD_CHUNK_SIZE;
    const maxZ = minZ + WORLD_CHUNK_SIZE;
    const out: Array<{ routeId: string; fromX: number; fromZ: number; toX: number; toZ: number }> = [];
    for (let r = 0; r < this.routes.length; r++) {
      const route = this.routes[r];
      const wps = route.waypoints;
      for (let i = 0; i < wps.length; i++) {
        const a = wps[i];
        const b = wps[(i + 1) % wps.length];
        const eMinX = Math.min(a.x, b.x);
        const eMaxX = Math.max(a.x, b.x);
        const eMinZ = Math.min(a.z, b.z);
        const eMaxZ = Math.max(a.z, b.z);
        if (eMaxX >= minX && eMinX <= maxX && eMaxZ >= minZ && eMinZ <= maxZ) {
          out.push({ routeId: route.id, fromX: a.x, fromZ: a.z, toX: b.x, toZ: b.z });
        }
      }
    }
    return out;
  }

  public getRoadGraphStats(): TrafficGraphStats {
    let totalWaypoints = 0;
    let closedLoopCount = 0;
    let connectedEdgeCount = 0;
    for (let i = 0; i < this.routes.length; i++) {
      const r = this.routes[i];
      totalWaypoints += r.waypoints.length;
      if (r.isClosedLoop) {
        closedLoopCount++;
        connectedEdgeCount += r.waypoints.length;
      } else {
        connectedEdgeCount += Math.max(0, r.waypoints.length - 1);
      }
    }
    return {
      routeCount: this.routes.length,
      totalWaypoints,
      closedLoopCount,
      signalizedIntersectionCount: this.signals.length,
      connectedEdgeCount,
      deadEndCount: 0,
    };
  }

  public getSignalPhase(intersectionId: string, axis: 'x' | 'z'): TrafficSignalPhase {
    const s = this.signalById.get(intersectionId);
    if (!s) return 'green';
    return axis === 'z' ? s.nsPhase : s.ewPhase;
  }

  public getVehicles(): readonly TrafficVehicleAgent[] {
    return this.vehicles;
  }

  public getActiveVehicleCount(): number {
    let count = 0;
    for (let i = 0; i < this.vehicles.length; i++) {
      if (this.vehicles[i].active) count++;
    }
    return count;
  }

  /**
   * Deterministic red/yellow/green signal cycle across all signalized city intersections.
   */
  public updateSignals(elapsedTime: number): void {
    for (let i = 0; i < this.signals.length; i++) {
      const s = this.signals[i];
      const t = wrapPositive(elapsedTime + s.cycleOffset, TRAFFIC_SIGNAL_CYCLE_SECONDS);
      if (t < SIGNAL_GREEN_END) {
        s.nsPhase = 'green';
        s.ewPhase = 'red';
      } else if (t < SIGNAL_YELLOW_END) {
        s.nsPhase = 'yellow';
        s.ewPhase = 'red';
      } else if (t < SIGNAL_RED_GREEN_END) {
        s.nsPhase = 'red';
        s.ewPhase = 'green';
      } else {
        s.nsPhase = 'red';
        s.ewPhase = 'yellow';
      }
    }
  }

  /**
   * Safe bounded oriented-box vs circle collision against active vehicles.
   * Pushes player gently out of vehicle footprint (capped at `TRAFFIC_MAX_PLAYER_PUSH_PER_FRAME`),
   * zero extreme knockback and zero vehicle damage.
   */
  public resolvePlayerCollision(
    playerX: number,
    playerY: number,
    playerZ: number,
    playerRadius: number,
    out: PlayerCollisionAdjustment
  ): PlayerCollisionAdjustment {
    resetPlayerCollisionAdjustment(out);
    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      if (!v.active) continue;
      if (Math.abs(playerY - v.y) > v.dims.height + 1.0) continue;
      const dx = playerX - v.x;
      const dz = playerZ - v.z;
      const broadR = v.dims.length * 0.65 + playerRadius;
      if (dx * dx + dz * dz > broadR * broadR) continue;
      const hit = testObbCirclePushInto(
        v.x,
        v.z,
        v.yaw,
        v.dims.width * 0.5,
        v.dims.length * 0.5,
        playerX,
        playerZ,
        playerRadius,
        TRAFFIC_MAX_PLAYER_PUSH_PER_FRAME,
        out,
        v.vehicleClass
      );
      if (hit) {
        v.speed = Math.min(v.speed, 0.5);
        v.state = 'yielding_player';
        return out;
      }
    }
    return out;
  }

  public update(
    dt: number,
    elapsedTime: number,
    playerX: number,
    playerZ: number,
    env: MobilityEnvironmentSnapshot
  ): void {
    if (this.disposed) return;
    const safeDt = Math.min(Math.max(dt, 0), 0.05);

    this.updateSignals(elapsedTime);

    // Adjust emissive headlight/taillight brightness based on Day/Night & rain (no real PointLights!)
    const lightBoost = clampNumber(
      0.38 + env.artificialLightFactor * 0.72 + env.rainIntensity * 0.28,
      0.35,
      1.32
    );
    this.headlightMaterial.color.setRGB(0.86 * lightBoost, 0.94 * lightBoost, 1.0 * lightBoost);
    this.taillightMaterial.color.setRGB(1.0 * lightBoost, 0.22 * lightBoost, 0.34 * lightBoost);
    this.amberBeaconMaterial.color.setRGB(1.0 * lightBoost, 0.72 * lightBoost, 0.28 * lightBoost);

    // Diurnal density from WorldClock
    const density = computeTrafficDensityForHour(env.hour24);
    this.activeTargetCount = Math.max(6, Math.round(this.maxVehicles * density));

    // Weather slows speeds & widens safe following gap
    const weatherSpeedMult = clampNumber(
      1.0 - env.rainIntensity * 0.28 - (env.isStorming ? 0.14 : 0),
      0.56,
      1.0
    );
    const weatherGapMult = 1.0 + env.rainIntensity * 0.45 + (env.isStorming ? 0.15 : 0);

    // Step simulation for all vehicles
    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      v.active = i < this.activeTargetCount;
      if (!v.active) continue;

      const route = this.routes[v.routeIndex];
      samplePolylineRouteInto(
        route.waypoints,
        route.segmentLengths,
        route.cumulativeLengths,
        route.totalLength,
        true,
        v.routeDist,
        _routeSample
      );
      const currWp = route.waypoints[_routeSample.segIndex];
      const nextWp = route.waypoints[(_routeSample.segIndex + 1) % route.waypoints.length];
      const fwdX = _routeSample.tx;
      const fwdZ = _routeSample.tz;
      const desiredYaw = Math.atan2(fwdX, fwdZ);

      let targetSpeed = v.baseCruiseSpeed * weatherSpeedMult;
      let nextState: VehicleMotionState = 'cruising';

      // 1. Slow on corners
      if (currWp.isCorner || nextWp.isCorner) {
        targetSpeed = Math.min(targetSpeed, nextWp.targetSpeed * weatherSpeedMult);
        nextState = 'slowing_curve';
      }

      // 2. Red/yellow signal check approaching signalized intersection
      let blockedByRed = false;
      if (nextWp.intersectionId) {
        v.currentIntersectionId = nextWp.intersectionId;
        const phase = this.getSignalPhase(nextWp.intersectionId, nextWp.approachAxis);
        if (phase === 'red' || phase === 'yellow') {
          const distToIx = Math.hypot(nextWp.x - v.x, nextWp.z - v.z);
          if (distToIx > 5.0 && distToIx < 18.5) {
            blockedByRed = true;
            targetSpeed = distToIx < 10.5 ? 0 : Math.min(targetSpeed, v.baseCruiseSpeed * ((distToIx - 10.5) / 8.0));
            nextState = 'waiting_signal';
          }
        }
      } else {
        v.currentIntersectionId = null;
      }

      // 3. Safe following distance behind vehicles on same route or directly ahead
      let blockedByVehicle = false;
      const safeGap = (v.dims.length * 1.65 + 3.4) * weatherGapMult;
      for (let j = 0; j < this.vehicles.length; j++) {
        if (i === j) continue;
        const other = this.vehicles[j];
        if (!other.active) continue;
        const ox = other.x - v.x;
        const oz = other.z - v.z;
        const distSq = ox * ox + oz * oz;
        if (distSq > (safeGap + 8.0) * (safeGap + 8.0)) continue;
        const forwardDot = ox * fwdX + oz * fwdZ;
        const sideDot = Math.abs(ox * fwdZ - oz * fwdX);
        const alignDot = Math.sin(v.yaw) * Math.sin(other.yaw) + Math.cos(v.yaw) * Math.cos(other.yaw);
        if (forwardDot > 0.5 && sideDot < 2.2 && (alignDot > 0.35 || forwardDot < 7.0)) {
          const clearance = forwardDot - (v.dims.length + other.dims.length) * 0.5;
          if (clearance < safeGap) {
            blockedByVehicle = true;
            if (clearance < 2.4) {
              targetSpeed = 0;
            } else {
              targetSpeed = Math.min(
                targetSpeed,
                Math.max(0.8, other.speed * ((clearance - 2.4) / Math.max(1, safeGap - 2.4)))
              );
            }
            nextState = 'yielding_vehicle';
          }
        }
      }

      // 4. Yield safely to player standing directly in lane ahead
      let blockedByPlayer = false;
      const pdx = playerX - v.x;
      const pdz = playerZ - v.z;
      const pFwd = pdx * fwdX + pdz * fwdZ;
      const pSide = Math.abs(pdx * fwdZ - pdz * fwdX);
      if (pFwd > 0.2 && pFwd < v.dims.length * 0.5 + 6.2 && pSide < v.dims.width * 0.5 + 1.15) {
        blockedByPlayer = true;
        targetSpeed = 0;
        nextState = 'yielding_player';
      }

      // 5. Deadlock recovery watchdog (never stuck forever unless obeying red light or player)
      if (!blockedByRed && !blockedByPlayer && blockedByVehicle && v.speed < 0.25) {
        v.stuckTimer += safeDt;
        if (v.stuckTimer > TRAFFIC_DEADLOCK_TIMEOUT_SECONDS) {
          v.recoverTimer = 1.6;
          v.stuckTimer = 0;
        }
      } else {
        v.stuckTimer = Math.max(0, v.stuckTimer - safeDt * 0.6);
      }

      if (v.recoverTimer > 0 && !blockedByPlayer && !blockedByRed) {
        v.recoverTimer -= safeDt;
        targetSpeed = Math.max(targetSpeed, 2.8);
        nextState = 'recovering';
      }

      const accel = targetSpeed < v.speed ? 11.5 : 4.8;
      v.speed = Math.max(0, v.speed + (targetSpeed - v.speed) * Math.min(1, safeDt * accel));
      v.state = nextState;

      v.routeDist = wrapPositive(v.routeDist + v.speed * safeDt, route.totalLength);
      samplePolylineRouteInto(
        route.waypoints,
        route.segmentLengths,
        route.cumulativeLengths,
        route.totalLength,
        true,
        v.routeDist,
        _routeSample
      );
      v.x = _routeSample.x;
      v.z = _routeSample.z;
      v.y = this.sampleGroundHeight(v.x, v.z);
      v.yaw = normalizeAngleRad(v.yaw + shortestAngleDelta(v.yaw, desiredYaw) * Math.min(1, safeDt * 9.5));

      const distToPlayer = Math.hypot(v.x - playerX, v.z - playerZ);
      if (distToPlayer <= TRAFFIC_NEAR_LOD_RADIUS) {
        v.lodTier = 'near';
      } else if (distToPlayer <= TRAFFIC_FAR_LOD_RADIUS) {
        v.lodTier = 'far';
      } else {
        v.lodTier = 'abstract';
      }
    }

    this.commitVisualInstances(playerX, playerZ);
  }

  private commitVisualInstances(playerX: number, playerZ: number): void {
    const classKeys: Array<Exclude<RoadVehicleClass, 'bus'>> = [
      'car',
      'taxi',
      'delivery_van',
      'service',
    ];
    let farCount = 0;
    let taxiCount = 0;
    let serviceCount = 0;

    for (let k = 0; k < classKeys.length; k++) {
      const key = classKeys[k];
      const bucket = this.classMeshes[key];
      let nearCount = 0;

      for (let i = 0; i < bucket.indices.length; i++) {
        const v = this.vehicles[bucket.indices[i]];
        if (!v.active || v.lodTier === 'abstract') continue;

        _dummy.position.set(v.x, v.y + 0.03, v.z);
        _dummy.rotation.set(0, v.yaw, 0);
        _dummy.scale.set(1, 1, 1);
        _dummy.updateMatrix();

        if (v.lodTier === 'near') {
          bucket.body.setMatrixAt(nearCount, _dummy.matrix);
          bucket.head.setMatrixAt(nearCount, _dummy.matrix);
          bucket.tail.setMatrixAt(nearCount, _dummy.matrix);
          _tmpColor.setHex(v.colorHex);
          bucket.body.setColorAt(nearCount, _tmpColor);
          if (key === 'taxi') {
            this.taxiRoofMesh.setMatrixAt(taxiCount++, _dummy.matrix);
          } else if (key === 'service') {
            this.serviceBeaconMesh.setMatrixAt(serviceCount++, _dummy.matrix);
          }
          nearCount++;
        } else {
          this.farProxyMesh.setMatrixAt(farCount, _dummy.matrix);
          _tmpColor.setHex(v.colorHex);
          this.farProxyMesh.setColorAt(farCount, _tmpColor);
          farCount++;
        }
      }

      bucket.body.count = nearCount;
      bucket.head.count = nearCount;
      bucket.tail.count = nearCount;
      bucket.body.instanceMatrix.needsUpdate = true;
      bucket.head.instanceMatrix.needsUpdate = true;
      bucket.tail.instanceMatrix.needsUpdate = true;
      if (bucket.body.instanceColor) bucket.body.instanceColor.needsUpdate = true;
    }

    this.taxiRoofMesh.count = taxiCount;
    this.taxiRoofMesh.instanceMatrix.needsUpdate = true;
    this.serviceBeaconMesh.count = serviceCount;
    this.serviceBeaconMesh.instanceMatrix.needsUpdate = true;
    this.farProxyMesh.count = farCount;
    this.farProxyMesh.instanceMatrix.needsUpdate = true;
    if (this.farProxyMesh.instanceColor) this.farProxyMesh.instanceColor.needsUpdate = true;

    // Render emissive signal indicator bulbs at nearest signalized intersections
    this.nearbySignalsScratch.length = 0;
    const maxRangeSq = 155 * 155;
    for (let i = 0; i < this.signals.length; i++) {
      const s = this.signals[i];
      const dx = s.x - playerX;
      const dz = s.z - playerZ;
      if (dx * dx + dz * dz <= maxRangeSq) {
        this.nearbySignalsScratch.push(s);
        if (this.nearbySignalsScratch.length >= 24) break;
      }
    }

    let gCount = 0;
    let yCount = 0;
    let rCount = 0;
    for (let i = 0; i < this.nearbySignalsScratch.length; i++) {
      const s = this.nearbySignalsScratch[i];
      const groundY = this.sampleGroundHeight(s.x, s.z);
      const poleX = s.x + s.halfSpanX + 1.1;
      const poleZ = s.z + s.halfSpanZ + 1.1;
      // ImperialCityGenerator rotates the gantry PI around Y, so the arm (+2.8m local X) extends to -X
      const headX = poleX - 2.8;
      const headBaseY = groundY + SIDEWALK_HEIGHT + 4.65;
      const nsOffsetY = s.nsPhase === 'red' ? 0.28 : s.nsPhase === 'yellow' ? 0.0 : -0.28;

      // NS signal indicator seated inside the hanging gantry housing (red top, yellow mid, green bottom)
      _dummy.position.set(headX, headBaseY + nsOffsetY, poleZ);
      _dummy.rotation.set(0, 0, 0);
      _dummy.scale.set(1, 1, 1);
      _dummy.updateMatrix();
      if (s.nsPhase === 'green') this.signalGreenMesh.setMatrixAt(gCount++, _dummy.matrix);
      else if (s.nsPhase === 'yellow') this.signalYellowMesh.setMatrixAt(yCount++, _dummy.matrix);
      else this.signalRedMesh.setMatrixAt(rCount++, _dummy.matrix);

      // EW signal indicator mounted directly on the gantry steel pole mast (no floating NW lamp)
      _dummy.position.set(poleX, groundY + SIDEWALK_HEIGHT + 3.85, poleZ);
      _dummy.scale.set(0.72, 0.85, 0.85);
      _dummy.updateMatrix();
      if (s.ewPhase === 'green') this.signalGreenMesh.setMatrixAt(gCount++, _dummy.matrix);
      else if (s.ewPhase === 'yellow') this.signalYellowMesh.setMatrixAt(yCount++, _dummy.matrix);
      else this.signalRedMesh.setMatrixAt(rCount++, _dummy.matrix);
    }

    this.signalGreenMesh.count = gCount;
    this.signalYellowMesh.count = yCount;
    this.signalRedMesh.count = rCount;
    this.signalGreenMesh.instanceMatrix.needsUpdate = true;
    this.signalYellowMesh.instanceMatrix.needsUpdate = true;
    this.signalRedMesh.instanceMatrix.needsUpdate = true;
  }

  public setWireframe(wireframe: boolean): void {
    this.bodyMaterial.wireframe = wireframe;
    this.trimMaterial.wireframe = wireframe;
    this.headlightMaterial.wireframe = wireframe;
    this.taillightMaterial.wireframe = wireframe;
    this.amberBeaconMaterial.wireframe = wireframe;
    this.signalGreenMat.wireframe = wireframe;
    this.signalYellowMat.wireframe = wireframe;
    this.signalRedMat.wireframe = wireframe;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (let i = 0; i < this.disposables.length; i++) {
      this.disposables[i].dispose();
    }
    this.ownedAtlas?.dispose();
    this.group.clear();
  }
}
