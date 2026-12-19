import * as THREE from 'three';
import { AsciiSurfaceMaterial, SceneLightRegistry } from '../graphics/AsciiSurfaceMaterial';
import { mergeNormalizedGeometries } from '../graphics/EmissiveFxBuilder';
import { GlyphAtlasGenerator } from '../graphics/GlyphAtlasGenerator';
import type { ProceduralTextureLibrary } from '../graphics/ProceduralTextureLibrary';
import { SURFACE_STONE_RAMP } from '../graphics/asciiMath';
import {
  HydrologySystem,
  createHydrologySample,
  type HydrologySample,
} from '../world/HydrologySystem';
import { OPEN_WORLD_WATER_LEVEL } from '../world/TerrainHeightfield';
import {
  buildPolylineMetrics,
  clampNumber,
  normalizeAngleRad,
  samplePolylineRouteInto,
  shortestAngleDelta,
  wrapPositive,
  type BoatClass,
  type BoatMotionState,
  type MobilityEnvironmentSnapshot,
  type WaterRoute,
  type WaterRouteWaypoint,
} from './mobilityTypes';

export const MAX_BOAT_SPEED_MPS = 6.2;
export const BOAT_MIN_NAVIGABLE_DEPTH = 1.05;
export const BOAT_BRIDGE_CLEARANCE_PAD = 3.5;

export interface BoatSystemOptions {
  atlas?: GlyphAtlasGenerator;
  waterAtlas?: GlyphAtlasGenerator;
  lightRegistry?: SceneLightRegistry;
  pbrTextures?: ProceduralTextureLibrary;
  isSoftwareGl?: boolean;
  onWaterRipple?: (x: number, z: number, strength: number, radius: number) => void;
}

export interface BoatAgent {
  readonly id: string;
  readonly index: number;
  readonly boatClass: BoatClass;
  readonly route: WaterRoute;
  readonly baseSpeed: number;
  readonly scale: number;
  readonly moored: boolean;
  routeDist: number;
  speed: number;
  dwellTimer: number;
  lastServedWpIndex: number;
  rippleCooldown: number;
  state: BoatMotionState;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  roll: number;
  phase: number;
}

const _dummy = new THREE.Object3D();
const _routeSample = { x: 0, z: 0, tx: 1, tz: 0, segIndex: 0, localT: 0 };

const WAKE_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  }
`;

const WAKE_FRAG = /* glsl */ `
  precision highp float;
  uniform float uTime;
  uniform sampler2D uWaterAtlas;
  uniform float uGlyphCount;
  varying vec2 vUv;

  void main() {
    float trailT = 1.0 - vUv.y;
    float halfSpread = mix(0.14, 0.48, trailT);
    float sideDist = abs(vUv.x - 0.5);
    float vEdge = exp(-pow((sideDist - halfSpread * 0.72) / 0.085, 2.0));
    float centerWash = exp(-pow(sideDist / 0.14, 2.0)) * 0.42 * (1.0 - trailT);
    float fade = (1.0 - trailT) * smoothstep(0.0, 0.14, trailT);
    float energy = clamp((vEdge + centerWash) * fade, 0.0, 1.0);
    if (energy < 0.08) discard;

    vec2 grid = vec2(vUv.x * 7.0, vUv.y * 12.0 - uTime * 4.2);
    vec2 cellUv = fract(grid);
    float gIdx = energy > 0.55 ? 3.0 : energy > 0.28 ? 2.0 : 1.0;
    vec2 atlasUv = vec2((gIdx + mix(0.08, 0.92, cellUv.x)) / max(uGlyphCount, 1.0), mix(0.08, 0.92, cellUv.y));
    float mask = smoothstep(0.26, 0.62, texture2D(uWaterAtlas, atlasUv).r);
    if (mask < 0.22) discard;

    vec3 col = mix(vec3(0.45, 0.72, 0.90), vec3(0.90, 0.97, 1.0), energy);
    gl_FragColor = vec4(col * (0.45 + energy * 0.55), mask * energy * 0.85);
  }
`;

/**
 * Pure navigability validator backed strictly by `HydrologySystem`.
 * Excludes shallow streams, dry land, and low bridge clearances.
 */
export function isWaterPointNavigableForBoat(
  hydrology: HydrologySystem,
  x: number,
  z: number,
  scratch?: HydrologySample
): boolean {
  const s = scratch ?? createHydrologySample();
  hydrology.sampleHydrologyInto(x, z, s);
  const deepEnough =
    s.isNavigableDeep || s.targetDepth >= BOAT_MIN_NAVIGABLE_DEPTH || s.coastDistance < -18;
  if (!deepEnough) return false;

  const bridges = hydrology.getBridges();
  for (let i = 0; i < bridges.length; i++) {
    const b = bridges[i];
    const clearR = b.length * 0.55 + BOAT_BRIDGE_CLEARANCE_PAD;
    const dx = x - b.x;
    const dz = z - b.z;
    if (dx * dx + dz * dz < clearR * clearR) {
      return false;
    }
  }
  return true;
}

function buildWaterRouteFromWaypoints(
  id: string,
  region: WaterRoute['region'],
  boatClass: BoatClass,
  waypoints: WaterRouteWaypoint[],
  isClosedLoop: boolean
): WaterRoute {
  const metrics = buildPolylineMetrics(waypoints, isClosedLoop);
  return {
    id,
    region,
    boatClass,
    waypoints,
    isClosedLoop,
    totalLength: metrics.totalLength,
    segmentLengths: metrics.segmentLengths,
    cumulativeLengths: metrics.cumulativeLengths,
  };
}

/**
 * Kuroji Samurai — Navigable Water Transport & Harbor Boat System (Module 7).
 *
 * Uses `HydrologySystem` as its single source of truth:
 * - Lantern-lit wooden rowboats inside the deep Forest Mirror Lake (`mainLake`) basin.
 * - Fishing skiffs patrolling deep wide estuary/river mouths (strictly excluding shallow streams
 *   and low footbridges).
 * - Traditional crimson/gold-sailed junk ships & fishing vessels operating from coastal harbors
 *   along deep open water (matching the concept art).
 * - Buoyancy wave bobbing, wind heel, capped speed, docking dwell, trailing ASCII wakes, and
 *   ripple callbacks into water shaders (zero per-boat `PointLight`).
 */
export class BoatSystem {
  public readonly group = new THREE.Group();
  public readonly hydrology: HydrologySystem;
  public readonly routes: readonly WaterRoute[];
  public readonly boats: readonly BoatAgent[];

  private readonly onWaterRipple?: (x: number, z: number, strength: number, radius: number) => void;
  private readonly hydroScratch = createHydrologySample();
  private readonly ownedAtlas: GlyphAtlasGenerator | null;

  private readonly hullMaterial: AsciiSurfaceMaterial;
  private readonly sailCrimsonMaterial: AsciiSurfaceMaterial;
  private readonly lanternMaterial: THREE.MeshBasicMaterial;
  private readonly wakeMaterial: THREE.ShaderMaterial;

  private readonly classMeshes: Record<
    BoatClass,
    {
      hull: THREE.InstancedMesh;
      lantern: THREE.InstancedMesh;
      sail?: THREE.InstancedMesh;
      indices: number[];
    }
  >;
  private readonly wakeMesh: THREE.InstancedMesh;

  private readonly disposables: Array<{ dispose: () => void }> = [];
  private disposed = false;

  constructor(hydrology: HydrologySystem, options: BoatSystemOptions = {}) {
    this.hydrology = hydrology;
    this.onWaterRipple = options.onWaterRipple;

    if (options.atlas) {
      this.ownedAtlas = null;
    } else {
      this.ownedAtlas = GlyphAtlasGenerator.createSurfaceStripAtlas(SURFACE_STONE_RAMP, 2);
    }
    const atlas = options.atlas ?? this.ownedAtlas!;
    const waterAtlas = options.waterAtlas ?? atlas;

    const lightRegistry = options.lightRegistry ?? new SceneLightRegistry();

    this.hullMaterial = new AsciiSurfaceMaterial({
      atlas,
      lightRegistry,
      preset: 'darkWood',
      surfaceRole: 'character',
      baseColor: 0x8b674d,
      rimColor: 0x9cd3f5,
      rimStrength: 0.56,
      lumScale: 0.78,
      pbrSet: options.pbrTextures?.darkTimber,
    });

    this.sailCrimsonMaterial = new AsciiSurfaceMaterial({
      atlas,
      lightRegistry,
      preset: 'darkWood',
      surfaceRole: 'character',
      baseColor: 0xb8352e,
      rimColor: 0xffc66d,
      rimStrength: 0.62,
      lumScale: 0.88,
      side: THREE.DoubleSide,
    });

    this.lanternMaterial = new THREE.MeshBasicMaterial({
      color: 0xffc66d,
      toneMapped: false,
    });

    this.wakeMaterial = new THREE.ShaderMaterial({
      vertexShader: WAKE_VERT,
      fragmentShader: WAKE_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
      uniforms: {
        uTime: { value: 0 },
        uWaterAtlas: { value: waterAtlas.screenTexture },
        uGlyphCount: { value: waterAtlas.glyphCount },
      },
    });

    this.disposables.push(
      this.hullMaterial,
      this.sailCrimsonMaterial,
      this.lanternMaterial,
      this.wakeMaterial
    );

    // 1. Construct navigable routes strictly verified against HydrologySystem
    const builtRoutes: WaterRoute[] = [];
    const builtBoats: BoatAgent[] = [];
    const perClassIndices: Record<BoatClass, number[]> = {
      rowboat: [],
      fishing_skiff: [],
      transport_junk: [],
    };

    const pushBoat = (
      id: string,
      boatClass: BoatClass,
      route: WaterRoute,
      startDist: number,
      baseSpeed: number,
      scale: number,
      moored: boolean
    ) => {
      samplePolylineRouteInto(
        route.waypoints,
        route.segmentLengths,
        route.cumulativeLengths,
        route.totalLength,
        route.isClosedLoop,
        startDist,
        _routeSample
      );
      const index = builtBoats.length;
      builtBoats.push({
        id,
        index,
        boatClass,
        route,
        baseSpeed: Math.min(MAX_BOAT_SPEED_MPS, baseSpeed),
        scale,
        moored,
        routeDist: startDist,
        speed: moored ? 0 : baseSpeed * 0.7,
        dwellTimer: 0,
        lastServedWpIndex: -1,
        rippleCooldown: (index % 5) * 0.14,
        state: moored ? 'docked' : 'sailing',
        x: _routeSample.x,
        y: OPEN_WORLD_WATER_LEVEL,
        z: _routeSample.z,
        yaw: moored ? route.waypoints[0].dockYaw : Math.atan2(_routeSample.tx, _routeSample.tz),
        pitch: 0,
        roll: 0,
        phase: index * 1.17,
      });
      perClassIndices[boatClass].push(index);
    };

    // Region A: Forest Mirror Lake (deep central mirror basin + South Pier moored lantern rowboat)
    const lake = hydrology.mainLake;
    const lakeLoopWps: WaterRouteWaypoint[] = [];
    for (let i = 0; i < 8; i++) {
      const ang = (i / 8) * Math.PI * 2;
      const rx = lake.centerX + Math.cos(ang) * 10.5;
      const rz = lake.centerZ + Math.sin(ang) * 8.2;
      if (isWaterPointNavigableForBoat(hydrology, rx, rz, this.hydroScratch)) {
        lakeLoopWps.push({ x: rx, z: rz, isDock: false, dockYaw: 0, dwellSeconds: 0 });
      }
    }
    if (lakeLoopWps.length >= 3) {
      const lakeRoute = buildWaterRouteFromWaypoints(
        'lake_mirror_cruise',
        'lake',
        'rowboat',
        lakeLoopWps,
        true
      );
      builtRoutes.push(lakeRoute);
      pushBoat('boat_lake_lantern', 'rowboat', lakeRoute, 0, 2.0, 0.92, false);
    }

    // Moored rowboat docked beside South Pier inside deep lake water
    const pierDockX = lake.centerX + 3.2;
    const pierDockZ = lake.centerZ + 12.5;
    if (isWaterPointNavigableForBoat(hydrology, pierDockX, pierDockZ, this.hydroScratch)) {
      const mooredLakeRoute = buildWaterRouteFromWaypoints(
        'lake_pier_mooring',
        'lake',
        'rowboat',
        [{ x: pierDockX, z: pierDockZ, isDock: true, dockYaw: 0.25, dwellSeconds: 999 }],
        true
      );
      builtRoutes.push(mooredLakeRoute);
      pushBoat('boat_lake_moored', 'rowboat', mooredLakeRoute, 0, 0, 0.85, true);
    }

    // Region B: Deep Navigable River Estuaries ONLY (skip shallow upstream segments & low bridges!)
    for (let s = 0; s < hydrology.segments.length; s++) {
      const seg = hydrology.segments[s];
      if (!seg.isDeepNavigable) continue;
      const mx = (seg.ax + seg.bx) * 0.5;
      const mz = (seg.az + seg.bz) * 0.5;
      if (
        !isWaterPointNavigableForBoat(hydrology, seg.ax, seg.az, this.hydroScratch) ||
        !isWaterPointNavigableForBoat(hydrology, seg.bx, seg.bz, this.hydroScratch) ||
        !isWaterPointNavigableForBoat(hydrology, mx, mz, this.hydroScratch)
      ) {
        continue;
      }
      const wps: WaterRouteWaypoint[] = [
        { x: seg.ax, z: seg.az, isDock: true, dockYaw: Math.atan2(seg.dirX, seg.dirZ), dwellSeconds: 4.5 },
        { x: mx, z: mz, isDock: false, dockYaw: 0, dwellSeconds: 0 },
        { x: seg.bx, z: seg.bz, isDock: true, dockYaw: Math.atan2(-seg.dirX, -seg.dirZ), dwellSeconds: 4.5 },
      ];
      const estRoute = buildWaterRouteFromWaypoints(
        `estuary_${seg.id}`,
        'river_estuary',
        'fishing_skiff',
        wps,
        true
      );
      builtRoutes.push(estRoute);
      pushBoat(`boat_estuary_${seg.id}`, 'fishing_skiff', estRoute, 0, 3.1, 1.05, false);
      if (builtRoutes.filter((r) => r.region === 'river_estuary').length >= 3) break;
    }

    // Region C: Coastal Harbors & Open Ocean (moored fishing skiff + patrolling skiff + sailed junk ship!)
    for (let h = 0; h < hydrology.harbors.length; h++) {
      const harbor = hydrology.harbors[h];
      const outX = Math.sin(harbor.seaYaw);
      const outZ = Math.cos(harbor.seaYaw);
      const tanX = Math.cos(harbor.seaYaw);
      const tanZ = -Math.sin(harbor.seaYaw);

      // Push well offshore past pier end into deep ocean water
      const pierEndX = harbor.x + outX * (harbor.pierLength + 9.0);
      const pierEndZ = harbor.z + outZ * (harbor.pierLength + 9.0);

      // 1. Moored harbor fishing skiff docked beside pier
      const moorX = harbor.x + outX * (harbor.pierLength * 0.72) + tanX * (harbor.pierWidth * 0.5 + 3.2);
      const moorZ = harbor.z + outZ * (harbor.pierLength * 0.72) + tanZ * (harbor.pierWidth * 0.5 + 3.2);
      const mooredRoute = buildWaterRouteFromWaypoints(
        `harbor_moor_${harbor.id}`,
        'coast',
        'fishing_skiff',
        [{ x: moorX, z: moorZ, isDock: true, dockYaw: harbor.seaYaw, dwellSeconds: 999 }],
        true
      );
      builtRoutes.push(mooredRoute);
      pushBoat(`boat_moor_${harbor.id}`, 'fishing_skiff', mooredRoute, 0, 0, 1.0, true);

      // 2. Active coastal fishing skiff looping outward and docking back at pier
      const skiffWps: WaterRouteWaypoint[] = [
        { x: pierEndX, z: pierEndZ, isDock: true, dockYaw: harbor.seaYaw, dwellSeconds: 6.5 },
        { x: pierEndX + outX * 28 + tanX * 22, z: pierEndZ + outZ * 28 + tanZ * 22, isDock: false, dockYaw: 0, dwellSeconds: 0 },
        { x: pierEndX + outX * 48, z: pierEndZ + outZ * 48, isDock: false, dockYaw: 0, dwellSeconds: 0 },
        { x: pierEndX + outX * 24 - tanX * 24, z: pierEndZ + outZ * 24 - tanZ * 24, isDock: false, dockYaw: 0, dwellSeconds: 0 },
      ];
      const skiffRoute = buildWaterRouteFromWaypoints(
        `harbor_skiff_${harbor.id}`,
        'coast',
        'fishing_skiff',
        skiffWps,
        true
      );
      builtRoutes.push(skiffRoute);
      pushBoat(`boat_skiff_${harbor.id}`, 'fishing_skiff', skiffRoute, skiffRoute.totalLength * 0.25, 3.6, 1.1, false);

      // 3. Traditional crimson/gold-sailed junk ship patrolling deeper open sea (concept art hero ship!)
      const junkBaseX = harbor.x + outX * 68;
      const junkBaseZ = harbor.z + outZ * 68;
      const junkWps: WaterRouteWaypoint[] = [
        { x: junkBaseX - tanX * 46, z: junkBaseZ - tanZ * 46, isDock: false, dockYaw: 0, dwellSeconds: 0 },
        { x: junkBaseX + outX * 24, z: junkBaseZ + outZ * 24, isDock: false, dockYaw: 0, dwellSeconds: 0 },
        { x: junkBaseX + tanX * 52, z: junkBaseZ + tanZ * 52, isDock: false, dockYaw: 0, dwellSeconds: 0 },
        { x: junkBaseX - outX * 14, z: junkBaseZ - outZ * 14, isDock: false, dockYaw: 0, dwellSeconds: 0 },
      ];
      const junkRoute = buildWaterRouteFromWaypoints(
        `harbor_junk_${harbor.id}`,
        'coast',
        'transport_junk',
        junkWps,
        true
      );
      builtRoutes.push(junkRoute);
      pushBoat(`boat_junk_${harbor.id}`, 'transport_junk', junkRoute, junkRoute.totalLength * 0.4, 4.4, 1.48, false);
    }

    this.routes = builtRoutes;
    this.boats = builtBoats;

    // 2. Build 3 distinct procedural ASCII vessel geometries + instanced meshes
    const makeClass = (
      cls: BoatClass,
      hullGeo: THREE.BufferGeometry,
      lanternGeo: THREE.BufferGeometry,
      sailGeo?: THREE.BufferGeometry
    ) => {
      const indices = perClassIndices[cls];
      const cap = Math.max(1, indices.length);
      const hull = new THREE.InstancedMesh(hullGeo, this.hullMaterial, cap);
      const lantern = new THREE.InstancedMesh(lanternGeo, this.lanternMaterial, cap);
      hull.castShadow = !(options.isSoftwareGl ?? false);
      hull.receiveShadow = true;
      lantern.userData.skipNormalPass = true;
      hull.count = indices.length;
      lantern.count = indices.length;
      this.group.add(hull, lantern);
      this.disposables.push(hullGeo, lanternGeo, hull, lantern);

      let sail: THREE.InstancedMesh | undefined;
      if (sailGeo) {
        sail = new THREE.InstancedMesh(sailGeo, this.sailCrimsonMaterial, cap);
        sail.castShadow = !(options.isSoftwareGl ?? false);
        sail.count = indices.length;
        this.group.add(sail);
        this.disposables.push(sailGeo, sail);
      }
      return { hull, lantern, sail, indices };
    };

    const rowLanternGeo = new THREE.BoxGeometry(0.24, 0.30, 0.24);
    rowLanternGeo.translate(0, 1.15, 1.55);

    const skiffLanternGeo = new THREE.BoxGeometry(0.28, 0.34, 0.28);
    skiffLanternGeo.translate(0, 1.48, 2.0);

    const junkLanternGeo = new THREE.BoxGeometry(0.38, 0.44, 0.38);
    junkLanternGeo.translate(0, 2.15, 3.0);

    this.classMeshes = {
      rowboat: makeClass('rowboat', this.buildRowboatGeo(), rowLanternGeo),
      fishing_skiff: makeClass('fishing_skiff', this.buildFishingSkiffGeo(), skiffLanternGeo),
      transport_junk: makeClass(
        'transport_junk',
        this.buildJunkHullGeo(),
        junkLanternGeo,
        this.buildJunkSailGeo()
      ),
    };

    // Shared trailing V-shaped ASCII wake mesh
    const wakeGeo = new THREE.PlaneGeometry(3.8, 7.6);
    wakeGeo.rotateX(-Math.PI * 0.5);
    wakeGeo.translate(0, 0.04, -5.0);
    this.wakeMesh = new THREE.InstancedMesh(
      wakeGeo,
      this.wakeMaterial,
      Math.max(1, this.boats.length)
    );
    this.wakeMesh.userData.skipNormalPass = true;
    this.wakeMesh.userData.skipWaterReflection = true;
    this.wakeMesh.count = this.boats.length;
    this.group.add(this.wakeMesh);
    this.disposables.push(wakeGeo, this.wakeMesh);
  }

  private buildRowboatGeo(): THREE.BufferGeometry {
    return mergeNormalizedGeometries([
      { geometry: new THREE.BoxGeometry(1.38, 0.42, 3.55), matrix: new THREE.Matrix4().makeTranslation(0, 0.14, 0) },
      {
        geometry: new THREE.ConeGeometry(0.76, 1.1, 4),
        matrix: new THREE.Matrix4()
          .makeTranslation(0, 0.22, 2.2)
          .multiply(new THREE.Matrix4().makeRotationX(Math.PI * 0.5))
          .multiply(new THREE.Matrix4().makeRotationY(Math.PI * 0.25)),
      },
      { geometry: new THREE.CylinderGeometry(0.05, 0.06, 1.1, 6), matrix: new THREE.Matrix4().makeTranslation(0, 0.65, 1.55) },
      { geometry: new THREE.BoxGeometry(1.18, 0.12, 0.34), matrix: new THREE.Matrix4().makeTranslation(0, 0.34, -0.45) },
    ]);
  }

  private buildFishingSkiffGeo(): THREE.BufferGeometry {
    return mergeNormalizedGeometries([
      { geometry: new THREE.BoxGeometry(1.85, 0.60, 4.6), matrix: new THREE.Matrix4().makeTranslation(0, 0.18, 0) },
      {
        geometry: new THREE.ConeGeometry(0.98, 1.45, 4),
        matrix: new THREE.Matrix4()
          .makeTranslation(0, 0.28, 2.85)
          .multiply(new THREE.Matrix4().makeRotationX(Math.PI * 0.5))
          .multiply(new THREE.Matrix4().makeRotationY(Math.PI * 0.25)),
      },
      { geometry: new THREE.BoxGeometry(1.52, 1.12, 1.75), matrix: new THREE.Matrix4().makeTranslation(0, 0.96, -0.82) },
      { geometry: new THREE.BoxGeometry(1.80, 0.16, 2.08), matrix: new THREE.Matrix4().makeTranslation(0, 1.56, -0.82) },
    ]);
  }

  private buildJunkHullGeo(): THREE.BufferGeometry {
    return mergeNormalizedGeometries([
      { geometry: new THREE.BoxGeometry(2.55, 0.98, 6.4), matrix: new THREE.Matrix4().makeTranslation(0, 0.34, 0) },
      {
        geometry: new THREE.ConeGeometry(1.38, 2.05, 4),
        matrix: new THREE.Matrix4()
          .makeTranslation(0, 0.52, 4.05)
          .multiply(new THREE.Matrix4().makeRotationX(Math.PI * 0.5))
          .multiply(new THREE.Matrix4().makeRotationY(Math.PI * 0.25)),
      },
      // Raised stern deckhouse
      { geometry: new THREE.BoxGeometry(2.25, 1.28, 2.15), matrix: new THREE.Matrix4().makeTranslation(0, 1.38, -2.05) },
      // Twin masts
      { geometry: new THREE.CylinderGeometry(0.09, 0.12, 5.2, 6), matrix: new THREE.Matrix4().makeTranslation(0, 2.95, 0.85) },
      { geometry: new THREE.CylinderGeometry(0.08, 0.10, 3.6, 6), matrix: new THREE.Matrix4().makeTranslation(0, 2.25, -1.05) },
    ]);
  }

  private buildJunkSailGeo(): THREE.BufferGeometry {
    // Iconic ribbed crimson junk sails matching concept art harbor ships!
    return mergeNormalizedGeometries([
      {
        geometry: new THREE.BoxGeometry(0.16, 3.8, 2.85),
        matrix: new THREE.Matrix4()
          .makeTranslation(0, 3.45, 0.85)
          .multiply(new THREE.Matrix4().makeRotationY(0.28)),
      },
      {
        geometry: new THREE.BoxGeometry(0.14, 2.45, 1.85),
        matrix: new THREE.Matrix4()
          .makeTranslation(0, 2.85, -1.05)
          .multiply(new THREE.Matrix4().makeRotationY(0.28)),
      },
    ]);
  }

  public getBoatCounts(): { total: number; moving: number; docked: number } {
    let moving = 0;
    let docked = 0;
    for (let i = 0; i < this.boats.length; i++) {
      if (this.boats[i].state === 'docked') docked++;
      else moving++;
    }
    return { total: this.boats.length, moving, docked };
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
    this.wakeMaterial.uniforms.uTime.value = elapsedTime;

    // Brighten bow lanterns at dusk/night & during storms (zero real PointLights)
    const lanternScale = clampNumber(0.45 + env.artificialLightFactor * 0.72 + env.rainIntensity * 0.25, 0.4, 1.3);
    this.lanternMaterial.color.setRGB(1.0 * lanternScale, 0.78 * lanternScale, 0.43 * lanternScale);

    const weatherSpeedMult = clampNumber(1.0 - env.rainIntensity * 0.2 - (env.isStorming ? 0.14 : 0), 0.65, 1.0);
    const windClamp = clampNumber(env.windSpeed, 0.2, 2.2);

    for (let i = 0; i < this.boats.length; i++) {
      const b = this.boats[i];
      if (!b.moored) {
        if (b.dwellTimer > 0) {
          b.dwellTimer -= safeDt;
          b.speed = 0;
          b.state = 'docked';
        } else {
          const targetSpeed = Math.min(MAX_BOAT_SPEED_MPS, b.baseSpeed * weatherSpeedMult);
          b.speed += (targetSpeed - b.speed) * Math.min(1, safeDt * 2.5);
          b.routeDist = wrapPositive(b.routeDist + b.speed * safeDt, b.route.totalLength);
          b.state = 'sailing';

          samplePolylineRouteInto(
            b.route.waypoints,
            b.route.segmentLengths,
            b.route.cumulativeLengths,
            b.route.totalLength,
            b.route.isClosedLoop,
            b.routeDist,
            _routeSample
          );

          const nextWpIdx = (_routeSample.segIndex + 1) % b.route.waypoints.length;
          const nextWp = b.route.waypoints[nextWpIdx];
          if (nextWp.isDock && nextWpIdx !== b.lastServedWpIndex) {
            const distDock = Math.hypot(nextWp.x - _routeSample.x, nextWp.z - _routeSample.z);
            if (distDock < 2.6) {
              b.dwellTimer = nextWp.dwellSeconds;
              b.lastServedWpIndex = nextWpIdx;
              b.speed = 0;
              b.state = 'docked';
            }
          } else if (nextWpIdx !== b.lastServedWpIndex) {
            const prevWp = b.route.waypoints[b.lastServedWpIndex];
            if (!prevWp || Math.hypot(prevWp.x - _routeSample.x, prevWp.z - _routeSample.z) > 10) {
              b.lastServedWpIndex = -1;
            }
          }

          b.x = _routeSample.x;
          b.z = _routeSample.z;
          const desiredYaw = Math.atan2(_routeSample.tx, _routeSample.tz);
          b.yaw = normalizeAngleRad(b.yaw + shortestAngleDelta(b.yaw, desiredYaw) * Math.min(1, safeDt * 3.8));

          // Emit periodic ripple callback into water shaders when boat moves near player
          if (this.onWaterRipple && b.speed > 0.6) {
            b.rippleCooldown -= safeDt;
            if (b.rippleCooldown <= 0) {
              const pdSq = (b.x - playerX) * (b.x - playerX) + (b.z - playerZ) * (b.z - playerZ);
              if (pdSq < 110 * 110) {
                this.onWaterRipple(b.x, b.z, 0.72, 0.16);
              }
              b.rippleCooldown = 0.62;
            }
          }
        }
      } else {
        b.state = 'docked';
        b.yaw = b.route.waypoints[0].dockYaw + Math.sin(elapsedTime * 0.8 + b.phase) * 0.04;
      }

      // Bounded buoyancy wave bobbing & mild wind heel (never flips or sinks)
      const bobAmp = clampNumber((b.moored ? 0.045 : 0.085) * (0.65 + windClamp * 0.35), 0.03, 0.18);
      b.y = OPEN_WORLD_WATER_LEVEL + Math.sin(elapsedTime * 1.95 + b.phase * 2.1) * bobAmp;
      b.roll = clampNumber(
        Math.sin(elapsedTime * 1.45 + b.phase) * 0.045 * windClamp +
          (b.boatClass === 'transport_junk' ? env.windDirX * 0.035 : 0),
        -0.14,
        0.14
      );
      b.pitch = clampNumber(Math.cos(elapsedTime * 1.2 + b.phase) * 0.025 * windClamp, -0.08, 0.08);
    }

    // Commit instanced transforms per vessel class
    const classes: BoatClass[] = ['rowboat', 'fishing_skiff', 'transport_junk'];
    for (let c = 0; c < classes.length; c++) {
      const cls = classes[c];
      const bucket = this.classMeshes[cls];
      for (let k = 0; k < bucket.indices.length; k++) {
        const b = this.boats[bucket.indices[k]];
        _dummy.position.set(b.x, b.y, b.z);
        _dummy.rotation.set(b.pitch, b.yaw, b.roll);
        _dummy.scale.set(b.scale, b.scale, b.scale);
        _dummy.updateMatrix();
        bucket.hull.setMatrixAt(k, _dummy.matrix);
        bucket.lantern.setMatrixAt(k, _dummy.matrix);
        bucket.sail?.setMatrixAt(k, _dummy.matrix);
      }
      bucket.hull.instanceMatrix.needsUpdate = true;
      bucket.lantern.instanceMatrix.needsUpdate = true;
      if (bucket.sail) bucket.sail.instanceMatrix.needsUpdate = true;
    }

    // Commit trailing V-shaped ASCII wakes for moving boats only
    for (let i = 0; i < this.boats.length; i++) {
      const b = this.boats[i];
      if (b.state === 'docked' || b.speed < 0.25) {
        _dummy.scale.set(0.0001, 0.0001, 0.0001);
      } else {
        _dummy.position.set(b.x, OPEN_WORLD_WATER_LEVEL + 0.04, b.z);
        _dummy.rotation.set(0, b.yaw, 0);
        _dummy.scale.set(b.scale, 1, b.scale);
      }
      _dummy.updateMatrix();
      this.wakeMesh.setMatrixAt(i, _dummy.matrix);
    }
    this.wakeMesh.instanceMatrix.needsUpdate = true;
  }

  public setWireframe(wireframe: boolean): void {
    this.hullMaterial.wireframe = wireframe;
    this.sailCrimsonMaterial.wireframe = wireframe;
    this.lanternMaterial.wireframe = wireframe;
    this.wakeMaterial.wireframe = wireframe;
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
