import {
  DEFAULT_LAYOUT_SEED,
  WORLD_HALF_SIZE_METERS,
  getCityReservationSignedDistance,
  getCityReservationWeight,
  sampleCoastCliffiness,
  sampleCoastSignedDistance,
} from './WorldLayout';
import { clamp, fbm2D, hash2D, lerp, smoothstep, valueNoise2D } from './WorldSeed';

/**
 * Deterministic continental hydrology graph & O(1) spatial query engine for Kuroji Samurai (Module 3).
 *
 * Hydrological design:
 * 1. Main rivers originate in the northern highlands (`-Z`), carve curving valleys around the central
 *    `1,152 × 1,152 m` reserved capital footprint, and terminate in the Forest Mirror Lake, southern
 *    wetland deltas/estuaries, coastal lagoons, or the open ocean.
 * 2. Minor tributaries join main rivers across slopes, forests, and floodplains.
 * 3. Southern coastal region (`+Z`) features branching deltas, estuaries, tidal lagoons, and channels
 *    strictly bounded by the organic coastline SDF (`WorldLayout.ts`).
 * 4. The primary landmark **Forest Mirror Lake** sits in the western `shadow_forest` outside the
 *    reserved capital and well inland for every supported seed, featuring an organic asymmetric
 *    shoreline, coves, shallow pebble shelves, and a deep central mirror basin.
 * 5. Deterministic catalogs of bridges/footbridges/boardwalks and coastal harbors/coves.
 *
 * Zero dependencies on Three.js, `TerrainHeightfield`, or `BiomeSystem` so it remains a pure
 * single source of truth shared by terrain generation, water shaders, bridges, structures, and minimap.
 */

export type WaterBodyKind =
  | 'none'
  | 'ocean'
  | 'river_shallow'
  | 'river_deep'
  | 'tributary'
  | 'delta_channel'
  | 'lagoon'
  | 'lake_shallow'
  | 'lake_deep';

export type BridgeStyle =
  | 'wood_village'
  | 'stone_ancient'
  | 'tech_reinforced'
  | 'swamp_boardwalk'
  | 'stream_crossing';

export interface RiverPoint {
  readonly x: number;
  readonly z: number;
  /** Nominal half-width of the wet channel in meters. */
  readonly halfWidth: number;
  /** Target channel bed depth below `waterLevel` in meters. */
  readonly bedDepth: number;
}

export interface RiverSegment {
  readonly id: string;
  readonly riverId: string;
  readonly ax: number;
  readonly az: number;
  readonly bx: number;
  readonly bz: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
  readonly halfWidthA: number;
  readonly halfWidthB: number;
  readonly depthA: number;
  readonly depthB: number;
  readonly dirX: number;
  readonly dirZ: number;
  readonly length: number;
  readonly isMain: boolean;
  readonly isDelta: boolean;
  /** Explicit flag indicating a deep navigable water segment (depth > 1.2m). */
  readonly isDeepNavigable: boolean;
}

export interface RiverPathDescriptor {
  readonly id: string;
  readonly name: string;
  readonly isMain: boolean;
  readonly isDelta: boolean;
  readonly terminus: 'lake' | 'delta' | 'ocean' | 'river';
  readonly points: readonly RiverPoint[];
}

export interface LakeSpec {
  readonly id: string;
  readonly name: string;
  readonly centerX: number;
  readonly centerZ: number;
  readonly meanRadius: number;
  readonly maxRadius: number;
  readonly shallowDepth: number;
  readonly maxDepth: number;
  readonly shoreRimWidth: number;
  /** Whether this landmark lake receives a high-quality planar ASCII `Reflector`. */
  readonly hasPlanarReflector: boolean;
  readonly phaseA: number;
  readonly phaseB: number;
  readonly phaseC: number;
  readonly aspectX: number;
  readonly aspectZ: number;
  readonly rotation: number;
}

export interface BridgeDescriptor {
  readonly id: string;
  readonly name: string;
  readonly x: number;
  readonly z: number;
  /** Deck yaw in radians: 0 = spans along local Z, PI/2 = spans along local X. */
  readonly yaw: number;
  readonly length: number;
  readonly width: number;
  readonly style: BridgeStyle;
  readonly kind: 'road_bridge' | 'footbridge';
  readonly isNamedLandmark: boolean;
}

export interface HarborDescriptor {
  readonly id: string;
  readonly name: string;
  readonly x: number;
  readonly z: number;
  /** Direction pointing outward into open sea/bay. */
  readonly seaYaw: number;
  readonly pierLength: number;
  readonly pierWidth: number;
  readonly isMajor: boolean;
}

export interface CoastalFeatureSpec {
  readonly id: string;
  readonly kind: 'cove_beach' | 'sea_stack' | 'headland_rocks' | 'rural_dock';
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
  readonly radius: number;
}

export interface HydrologySample {
  kind: WaterBodyKind;
  /** `[0, 1]` wet channel blend (0 dry, 1 center of river/delta/lake/lagoon). */
  channelMask: number;
  /** `[0, 1]` bank-transition blend for smooth valley slopes. */
  bankMask: number;
  /** `[0, 1]` mask strictly inside the primary Forest Mirror Lake organic contour. */
  lakeMask: number;
  /** `[0, 1]` mask strictly inside secondary coastal lagoons. */
  lagoonMask: number;
  /** `[0, 1]` mask strictly inside southern delta/estuary channels. */
  deltaMask: number;
  /** Desired bed depth below waterLevel in meters (0 on dry land). */
  targetDepth: number;
  /** Dominant flow direction vector on XZ (unit or zero on still water). */
  flowX: number;
  flowZ: number;
  /** Half-width estimate in meters at this river/delta sample. */
  riverHalfWidth: number;
  /** True only for explicit deep navigable bodies (lake basin, deep river/estuary, ocean). */
  isNavigableDeep: boolean;
  /** Distance inland from organic continent shoreline (`< 0` in ocean). */
  coastDistance: number;
}

export function createHydrologySample(): HydrologySample {
  return {
    kind: 'none',
    channelMask: 0,
    bankMask: 0,
    lakeMask: 0,
    lagoonMask: 0,
    deltaMask: 0,
    targetDepth: 0,
    flowX: 0,
    flowZ: 0,
    riverHalfWidth: 0,
    isNavigableDeep: false,
    coastDistance: 200,
  };
}

// Default anchor for the Forest Mirror Lake matching existing `ContinentWorld.test.ts` & `?loc=lake`
export const DEFAULT_MAIN_LAKE_CENTER = { x: -690, z: 680 } as const;
export const DEFAULT_MAIN_LAKE_MEAN_RADIUS = 26.0;

/**
 * Validated spatial anchor ensuring the primary Forest Mirror Lake is always deep inside the
 * western forested continent and outside the central `1,152 × 1,152 m` reserved capital for any seed.
 */
function resolveMainLakeSpec(seed: number): LakeSpec {
  const s = (seed + 60101) | 0;
  const meanRadius = DEFAULT_MAIN_LAKE_MEAN_RADIUS;
  let cx: number = DEFAULT_MAIN_LAKE_CENTER.x;
  let cz: number = DEFAULT_MAIN_LAKE_CENTER.z;

  const isValid = (px: number, pz: number): boolean => {
    const citySdf = getCityReservationSignedDistance(px, pz);
    const coastSdf = sampleCoastSignedDistance(px, pz, seed);
    return citySdf > 72.0 && coastSdf > 180.0;
  };

  if (!isValid(cx, cz)) {
    // Deterministically search western forest inland ring (-X, moderate +/-Z)
    outer: for (let ring = 0; ring < 6; ring++) {
      const dist = 790 + ring * 130;
      for (let i = 0; i < 12; i++) {
        const angle = Math.PI + ((i % 2 === 0 ? 1 : -1) * Math.ceil(i / 2)) * 0.16;
        const candX = Math.round(Math.cos(angle) * dist);
        const candZ = Math.round(Math.sin(angle) * dist);
        if (isValid(candX, candZ)) {
          cx = candX;
          cz = candZ;
          break outer;
        }
      }
    }
  }

  return {
    id: 'main_forest_lake',
    name: 'Lago Espelho da Floresta',
    centerX: cx,
    centerZ: cz,
    meanRadius,
    maxRadius: meanRadius * 1.38 + 3.0,
    shallowDepth: 0.42,
    maxDepth: 2.15,
    shoreRimWidth: 16.0,
    hasPlanarReflector: true,
    phaseA: hash2D(11, 23, s) * Math.PI * 2,
    phaseB: hash2D(37, 13, s) * Math.PI * 2,
    phaseC: hash2D(53, 41, s) * Math.PI * 2,
    aspectX: 1.08 + (hash2D(7, 3, s) - 0.5) * 0.14,
    aspectZ: 0.94 + (hash2D(19, 5, s) - 0.5) * 0.14,
    rotation: (hash2D(29, 17, s) - 0.5) * 0.5,
  };
}

/**
 * Smaller natural lagoons in the southern delta/wetlands (`+Z`) and western forest glade.
 * These use the economical world water shader (NO planar `Reflector`).
 */
function resolveSecondaryLagoons(seed: number): LakeSpec[] {
  const s = (seed + 64319) | 0;
  const candidates: Array<{ id: string; name: string; x: number; z: number; r: number; d: number }> = [
    { id: 'south_estuary_lagoon_east', name: 'Lagoa da Barra Leste', x: 320, z: 1245, r: 22, d: 1.45 },
    { id: 'south_estuary_lagoon_west', name: 'Lagoa dos Juncois', x: -305, z: 1280, r: 19, d: 1.15 },
    { id: 'west_grove_pond', name: 'Lagoa do Bambuzal', x: -1085, z: -260, r: 16, d: 1.05 },
  ];

  const out: LakeSpec[] = [];
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    if (getCityReservationSignedDistance(c.x, c.z) < 60) continue;
    if (sampleCoastSignedDistance(c.x, c.z, seed) < 42) continue;
    out.push({
      id: c.id,
      name: c.name,
      centerX: c.x,
      centerZ: c.z,
      meanRadius: c.r,
      maxRadius: c.r * 1.36 + 2.0,
      shallowDepth: 0.34,
      maxDepth: c.d,
      shoreRimWidth: 11.0,
      hasPlanarReflector: false,
      phaseA: hash2D(i * 11 + 3, 7, s) * Math.PI * 2,
      phaseB: hash2D(i * 17 + 5, 19, s) * Math.PI * 2,
      phaseC: hash2D(i * 23 + 13, 31, s) * Math.PI * 2,
      aspectX: 1.12,
      aspectZ: 0.88,
      rotation: (hash2D(i * 31 + 2, 11, s) - 0.5) * 1.2,
    });
  }
  return out;
}

/**
 * Evaluates the organic asymmetric shoreline radius multiplier for a lake at local angle `theta`.
 * Uses harmonic lobes + deterministic phase shifts so coves, inlets, and peninsulas never look circular.
 */
export function evaluateLakeContourRadius(lake: LakeSpec, theta: number): number {
  const lobe2 = Math.cos(theta * 2.0 + lake.phaseA) * 0.105;
  const lobe3 = Math.sin(theta * 3.0 + lake.phaseB) * 0.088;
  const lobe5 = Math.cos(theta * 5.0 + lake.phaseC) * 0.048;
  const cove = Math.sin(theta * 4.0 - lake.phaseA * 0.7) * 0.052;
  return lake.meanRadius * clamp(1.0 + lobe2 + lobe3 + lobe5 + cove, 0.74, 1.26);
}

/**
 * Signed distance from a lake's organic shoreline (meters):
 * - `< 0`: inside water (negative magnitude = distance inward from shore)
 * - `0`: shoreline
 * - `> 0`: dry land outside lake
 */
export function sampleLakeSignedDistance(lake: LakeSpec, x: number, z: number): number {
  const dx = x - lake.centerX;
  const dz = z - lake.centerZ;
  const cosR = Math.cos(-lake.rotation);
  const sinR = Math.sin(-lake.rotation);
  const rx = (dx * cosR - dz * sinR) / lake.aspectX;
  const rz = (dx * sinR + dz * cosR) / lake.aspectZ;
  const dist = Math.hypot(rx, rz);
  const theta = Math.atan2(rz, rx);
  const contourR = evaluateLakeContourRadius(lake, theta);
  return dist - contourR;
}

function buildRiverSegments(paths: readonly RiverPathDescriptor[]): RiverSegment[] {
  const segs: RiverSegment[] = [];
  for (let p = 0; p < paths.length; p++) {
    const path = paths[p];
    for (let i = 0; i < path.points.length - 1; i++) {
      const a = path.points[i];
      const b = path.points[i + 1];
      const vx = b.x - a.x;
      const vz = b.z - a.z;
      const len = Math.hypot(vx, vz);
      if (len < 1e-3) continue;
      const maxHW = Math.max(a.halfWidth, b.halfWidth) + 18.0;
      const maxDepth = Math.max(a.bedDepth, b.bedDepth);
      segs.push({
        id: `${path.id}_${i}`,
        riverId: path.id,
        ax: a.x,
        az: a.z,
        bx: b.x,
        bz: b.z,
        minX: Math.min(a.x, b.x) - maxHW,
        maxX: Math.max(a.x, b.x) + maxHW,
        minZ: Math.min(a.z, b.z) - maxHW,
        maxZ: Math.max(a.z, b.z) + maxHW,
        halfWidthA: a.halfWidth,
        halfWidthB: b.halfWidth,
        depthA: a.bedDepth,
        depthB: b.bedDepth,
        dirX: vx / len,
        dirZ: vz / len,
        length: len,
        isMain: path.isMain,
        isDelta: path.isDelta,
        isDeepNavigable: maxDepth > 1.22,
      });
    }
  }
  return segs;
}

function createRiverNetwork(seed: number, mainLake: LakeSpec): RiverPathDescriptor[] {
  const s = (seed + 71293) | 0;
  const jitter = (ix: number, iz: number, amp: number) => (hash2D(ix, iz, s) - 0.5) * 2.0 * amp;

  return [
    // 1. North-West Main River: born in northern snowy highlands, skirts W of capital, feeds Forest Mirror Lake
    {
      id: 'north_west_main',
      name: 'Rio Boreal do Oeste',
      isMain: true,
      isDelta: false,
      terminus: 'lake',
      points: [
        { x: -160 + jitter(1, 1, 22), z: -1240, halfWidth: 4.4, bedDepth: 0.34 },
        { x: -420 + jitter(2, 1, 28), z: -1020, halfWidth: 5.6, bedDepth: 0.44 },
        { x: -780 + jitter(3, 1, 26), z: -760, halfWidth: 6.4, bedDepth: 0.52 },
        { x: -950, z: -260, halfWidth: 7.0, bedDepth: 0.56 },
        { x: -950, z: 0, halfWidth: 7.2, bedDepth: 0.56 }, // passes under West Canyon Bridge (-950, 0)
        { x: -935 + jitter(4, 1, 18), z: 340, halfWidth: 7.6, bedDepth: 0.60 },
        { x: mainLake.centerX - 18, z: mainLake.centerZ - 18, halfWidth: 8.8, bedDepth: 0.66 },
      ],
    },
    // 2. Mirror Lake Outlet -> Southern Delta & Estuary
    {
      id: 'lake_south_outlet',
      name: 'Rio do Espelho Sul',
      isMain: true,
      isDelta: false,
      terminus: 'delta',
      points: [
        { x: mainLake.centerX + 16, z: mainLake.centerZ + 16, halfWidth: 6.4, bedDepth: 0.48 },
        { x: -652, z: 718, halfWidth: 6.2, bedDepth: 0.44 }, // under Mirror Lake Footbridge (-652, 718)
        { x: -510 + jitter(5, 2, 16), z: 865, halfWidth: 7.4, bedDepth: 0.54 },
        { x: -240 + jitter(6, 2, 20), z: 930, halfWidth: 8.2, bedDepth: 0.58 },
        { x: 0, z: 910, halfWidth: 8.4, bedDepth: 0.56 }, // under South Highway Bridge (0, 910)
        { x: 165, z: 1060, halfWidth: 9.2, bedDepth: 0.64 },
        { x: 280, z: 1140, halfWidth: 9.8, bedDepth: 0.68 }, // under South Lagoon Footbridge (280, 1140)
        { x: 320, z: 1245, halfWidth: 11.2, bedDepth: 1.32 }, // estuary into lagoon
        { x: 345, z: 1520, halfWidth: 12.6, bedDepth: 1.55 }, // deep mouth into southern sea
        { x: 360, z: 1740, halfWidth: 14.5, bedDepth: 1.85 },
      ],
    },
    // 3. North-East Main River: northern highland snowmelt -> East Ria -> southern marsh delta
    {
      id: 'north_east_main',
      name: 'Rio das Nascentes do Norte',
      isMain: true,
      isDelta: false,
      terminus: 'delta',
      points: [
        { x: -180 + jitter(7, 3, 20), z: -1160, halfWidth: 4.2, bedDepth: 0.34 },
        { x: 0, z: -920, halfWidth: 6.2, bedDepth: 0.46 }, // under North Imperial Bridge (0, -920)
        { x: 420 + jitter(8, 3, 22), z: -830, halfWidth: 6.6, bedDepth: 0.48 },
        { x: 780, z: -720, halfWidth: 6.4, bedDepth: 0.46 }, // under Sacred Grove Footbridge (780, -720)
        { x: 960, z: -320, halfWidth: 7.4, bedDepth: 0.54 },
        { x: 960, z: 0, halfWidth: 7.8, bedDepth: 0.56 }, // under East Ria Bridge (960, 0)
        { x: 1180, z: 310, halfWidth: 8.6, bedDepth: 0.58 }, // under Mangrove Footbridge (1180, 310)
        { x: 1080 + jitter(9, 3, 24), z: 760, halfWidth: 9.8, bedDepth: 0.68 },
        { x: 860, z: 1160, halfWidth: 11.4, bedDepth: 1.38 },
        { x: 740, z: 1580, halfWidth: 14.0, bedDepth: 1.75 },
      ],
    },
    // 4. Forest Tributary feeding West Main River from western deep woodland
    {
      id: 'west_forest_tributary',
      name: 'Afluente do Bosque Sombrio',
      isMain: false,
      isDelta: false,
      terminus: 'river',
      points: [
        { x: -1380 + jitter(10, 4, 24), z: -560, halfWidth: 3.4, bedDepth: 0.28 },
        { x: -1190, z: -410, halfWidth: 4.1, bedDepth: 0.34 },
        { x: -1085, z: -260, halfWidth: 4.8, bedDepth: 0.40 },
        { x: -950, z: -210, halfWidth: 5.0, bedDepth: 0.42 },
      ],
    },
    // 5. Southern Delta West Branch (marshlands -> lagoon -> ocean)
    {
      id: 'south_delta_west',
      name: 'Canal Ocidental do Delta',
      isMain: false,
      isDelta: true,
      terminus: 'ocean',
      points: [
        { x: -240, z: 930, halfWidth: 6.2, bedDepth: 0.46 },
        { x: -290, z: 1120, halfWidth: 7.4, bedDepth: 0.54 },
        { x: -305, z: 1280, halfWidth: 9.5, bedDepth: 0.68 },
        { x: -255, z: 1540, halfWidth: 11.5, bedDepth: 1.48 },
        { x: -240, z: 1760, halfWidth: 13.0, bedDepth: 1.82 },
      ],
    },
    // 6. Southern Delta Central Spillway (creates braided island delta in wetlands)
    {
      id: 'south_delta_center',
      name: 'Estuário Central das Garças',
      isMain: false,
      isDelta: true,
      terminus: 'ocean',
      points: [
        { x: 0, z: 910, halfWidth: 5.8, bedDepth: 0.44 },
        { x: -65 + jitter(12, 5, 14), z: 1140, halfWidth: 6.8, bedDepth: 0.52 },
        { x: -42, z: 1410, halfWidth: 8.8, bedDepth: 0.64 },
        { x: -110, z: 1680, halfWidth: 11.2, bedDepth: 1.44 },
      ],
    },
    // 7. Highland East Creek feeding East Ria from northern slope
    {
      id: 'east_highland_tributary',
      name: 'Riacho das Pedras Altas',
      isMain: false,
      isDelta: false,
      terminus: 'river',
      points: [
        { x: 540 + jitter(14, 6, 20), z: -1120, halfWidth: 3.2, bedDepth: 0.28 },
        { x: 675, z: -920, halfWidth: 3.8, bedDepth: 0.34 },
        { x: 780, z: -720, halfWidth: 4.5, bedDepth: 0.40 },
      ],
    },
    // 8. East Savanna Arroyo feeding East Ria before exiting to eastern coast
    {
      id: 'east_savanna_mouth',
      name: 'Braço da Ria Leste',
      isMain: false,
      isDelta: true,
      terminus: 'ocean',
      points: [
        { x: 1180, z: 310, halfWidth: 6.2, bedDepth: 0.48 },
        { x: 1410, z: 380 + jitter(15, 7, 18), halfWidth: 7.4, bedDepth: 0.56 },
        { x: 1680, z: 420, halfWidth: 10.5, bedDepth: 1.36 },
      ],
    },
  ];
}

function classifyBridgeStyle(
  x: number,
  z: number,
  kind: 'road_bridge' | 'footbridge',
  isNearCapital: boolean
): BridgeStyle {
  if (isNearCapital) return 'tech_reinforced';
  if (kind === 'footbridge') {
    if (z > 960 || (x > 980 && z > 180)) return 'swamp_boardwalk';
    if (z < -500 || Math.hypot(x - -652, z - 718) < 120) return 'stream_crossing';
    return 'wood_village';
  }
  // Road bridges on ancient highland/north/west routes -> stone arch
  if (z < -400 || x < -600) return 'stone_ancient';
  return 'wood_village';
}

function createBridgeCatalog(mainLake: LakeSpec): BridgeDescriptor[] {
  const outletOffsetX = mainLake.centerX - DEFAULT_MAIN_LAKE_CENTER.x;
  const outletOffsetZ = mainLake.centerZ - DEFAULT_MAIN_LAKE_CENTER.z;

  const base: BridgeDescriptor[] = [
    // 8 Canonical Named Bridges (aligned with existing CONTINENT_BRIDGE_SPOTS)
    {
      id: 'bridge_north_highway',
      name: 'Ponte Imperial do Norte',
      x: 0,
      z: -920,
      yaw: 0,
      length: 20,
      width: 5.4,
      style: 'stone_ancient',
      kind: 'road_bridge',
      isNamedLandmark: true,
    },
    {
      id: 'bridge_south_highway',
      name: 'Ponte da Enseada Sul',
      x: 0,
      z: 910,
      yaw: 0,
      length: 22,
      width: 5.4,
      style: 'tech_reinforced',
      kind: 'road_bridge',
      isNamedLandmark: true,
    },
    {
      id: 'bridge_east_ria',
      name: 'Ponte da Ria Leste',
      x: 960,
      z: 0,
      yaw: Math.PI * 0.5,
      length: 22,
      width: 5.2,
      style: 'tech_reinforced',
      kind: 'road_bridge',
      isNamedLandmark: true,
    },
    {
      id: 'bridge_west_canyon',
      name: 'Ponte do Cerrado Oeste',
      x: -950,
      z: 0,
      yaw: Math.PI * 0.5,
      length: 20,
      width: 5.2,
      style: 'stone_ancient',
      kind: 'road_bridge',
      isNamedLandmark: true,
    },
    {
      id: 'footbridge_lake_outlet',
      name: 'Passarela do Lago Espelho',
      x: -652 + outletOffsetX,
      z: 718 + outletOffsetZ,
      yaw: Math.PI * 0.25,
      length: 16,
      width: 3.0,
      style: 'wood_village',
      kind: 'footbridge',
      isNamedLandmark: true,
    },
    {
      id: 'footbridge_east_marsh',
      name: 'Passarela dos Mangues',
      x: 1180,
      z: 310,
      yaw: Math.PI * 0.5,
      length: 18,
      width: 2.8,
      style: 'swamp_boardwalk',
      kind: 'footbridge',
      isNamedLandmark: true,
    },
    {
      id: 'footbridge_grove_stream',
      name: 'Passarela do Bosque Sagrado',
      x: 780,
      z: -720,
      yaw: -Math.PI * 0.25,
      length: 15,
      width: 2.8,
      style: 'stream_crossing',
      kind: 'footbridge',
      isNamedLandmark: true,
    },
    {
      id: 'footbridge_south_lagoon',
      name: 'Passarela da Ria Costeira',
      x: 280,
      z: 1140,
      yaw: Math.PI * 0.5,
      length: 22,
      width: 3.0,
      style: 'swamp_boardwalk',
      kind: 'footbridge',
      isNamedLandmark: true,
    },
    // Additional deterministic secondary crossings (wetland boardwalk, reinforced perimeter, stream crossing)
    {
      id: 'boardwalk_south_delta_west',
      name: 'Passarela do Delta Ocidental',
      x: -290,
      z: 1120,
      yaw: Math.PI * 0.5,
      length: 19,
      width: 2.8,
      style: 'swamp_boardwalk',
      kind: 'footbridge',
      isNamedLandmark: false,
    },
    {
      id: 'crossing_west_tributary',
      name: 'Pinguela do Bosque',
      x: -1190,
      z: -410,
      yaw: Math.PI * 0.25,
      length: 13,
      width: 2.5,
      style: 'stream_crossing',
      kind: 'footbridge',
      isNamedLandmark: false,
    },
    {
      id: 'crossing_north_east_stone',
      name: 'Ponte de Pedra do Vale',
      x: 420,
      z: -830,
      yaw: 0,
      length: 18,
      width: 3.6,
      style: 'stone_ancient',
      kind: 'road_bridge',
      isNamedLandmark: false,
    },
  ];

  // Validate near-capital style classification dynamically
  return base.map((b) => {
    if (b.isNamedLandmark) return b;
    const nearCap = getCityReservationSignedDistance(b.x, b.z) < 260;
    return {
      ...b,
      style: classifyBridgeStyle(b.x, b.z, b.kind, nearCap),
    };
  });
}

function createCoastalFeatures(seed: number, harbors: readonly HarborDescriptor[]): CoastalFeatureSpec[] {
  const s = (seed + 79153) | 0;
  const features: CoastalFeatureSpec[] = [];
  const sampleCount = 32;

  for (let i = 0; i < sampleCount; i++) {
    const theta = (i / sampleCount) * Math.PI * 2;
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);

    // Bisect coastline radius along angle theta
    let lo = 900.0;
    let hi = WORLD_HALF_SIZE_METERS - 140.0;
    for (let it = 0; it < 10; it++) {
      const mid = (lo + hi) * 0.5;
      if (sampleCoastSignedDistance(cosT * mid, sinT * mid, seed) >= 0) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    const r = (lo + hi) * 0.5;
    const x = cosT * r;
    const z = sinT * r;

    // Avoid crowding major harbors
    let nearHarbor = false;
    for (let h = 0; h < harbors.length; h++) {
      if (Math.hypot(x - harbors[h].x, z - harbors[h].z) < 90.0) {
        nearHarbor = true;
        break;
      }
    }
    if (nearHarbor) continue;

    const cliffiness = sampleCoastCliffiness(x, z, seed);
    const roll = hash2D(i, 7, s);
    const seaYaw = Math.atan2(cosT, sinT);

    if (cliffiness > 0.62) {
      features.push({
        id: `coast_stack_${i}`,
        kind: roll < 0.55 ? 'sea_stack' : 'headland_rocks',
        x: x + cosT * (roll < 0.55 ? 24 : 8),
        z: z + sinT * (roll < 0.55 ? 24 : 8),
        yaw: seaYaw,
        radius: 4.5 + roll * 5.0,
      });
    } else if (roll < 0.22 && z > 200) {
      features.push({
        id: `rural_dock_${i}`,
        kind: 'rural_dock',
        x,
        z,
        yaw: seaYaw,
        radius: 10.0,
      });
    } else if (roll > 0.35) {
      features.push({
        id: `cove_beach_${i}`,
        kind: 'cove_beach',
        x: x - cosT * 8.0,
        z: z - sinT * 8.0,
        yaw: seaYaw,
        radius: 12.0 + roll * 10.0,
      });
    }
  }
  return features;
}

/**
 * Pure deterministic Hydrology System for Kuroji Samurai (Module 3).
 */
export class HydrologySystem {
  public readonly seed: number;
  public readonly mainLake: LakeSpec;
  public readonly lagoons: readonly LakeSpec[];
  public readonly rivers: readonly RiverPathDescriptor[];
  public readonly segments: readonly RiverSegment[];
  public readonly bridges: readonly BridgeDescriptor[];
  public readonly harbors: readonly HarborDescriptor[];
  public readonly coastalFeatures: readonly CoastalFeatureSpec[];

  private readonly warpSeedA: number;
  private readonly warpSeedB: number;
  private readonly widthSeed: number;
  private readonly depthSeed: number;

  constructor(
    seed: number = DEFAULT_LAYOUT_SEED,
    harbors: readonly HarborDescriptor[] = []
  ) {
    this.seed = seed | 0;
    this.warpSeedA = (this.seed + 83047) | 0;
    this.warpSeedB = (this.seed + 85199) | 0;
    this.widthSeed = (this.seed + 88211) | 0;
    this.depthSeed = (this.seed + 91453) | 0;

    this.mainLake = resolveMainLakeSpec(this.seed);
    this.lagoons = resolveSecondaryLagoons(this.seed);
    this.rivers = createRiverNetwork(this.seed, this.mainLake);
    this.segments = buildRiverSegments(this.rivers);
    this.bridges = createBridgeCatalog(this.mainLake);
    this.harbors = harbors;
    this.coastalFeatures = createCoastalFeatures(this.seed, this.harbors);
  }

  public getAllLakes(): LakeSpec[] {
    return [this.mainLake, ...this.lagoons];
  }

  public getMainLake(): LakeSpec {
    return this.mainLake;
  }

  public getBridges(): readonly BridgeDescriptor[] {
    return this.bridges;
  }

  public sampleMainLakeSignedDistance(x: number, z: number): number {
    return sampleLakeSignedDistance(this.mainLake, x, z);
  }

  public isInsideMainLake(x: number, z: number, pad = 0): boolean {
    const dx = x - this.mainLake.centerX;
    const dz = z - this.mainLake.centerZ;
    const bound = this.mainLake.maxRadius + pad;
    if (dx * dx + dz * dz > bound * bound) return false;
    return sampleLakeSignedDistance(this.mainLake, x, z) <= pad;
  }

  /**
   * Computes exact target depth (`> 0` submerged, `0` dry) inside the organic Forest Mirror Lake:
   * - Asymmetric sandy/pebble shallow shelf near shore (`0.18..0.68 m`, walkable at coves!)
   * - Deeper central basin (`1.5..2.15 m`, blocks walking on deep floor)
   */
  public sampleMainLakeDepth(x: number, z: number): number {
    const sdf = sampleLakeSignedDistance(this.mainLake, x, z);
    if (sdf >= 0) return 0;
    const inward = -sdf;
    const shelfT = smoothstep(0.0, 5.8, inward);
    const basinNoise = valueNoise2D(x * 0.045 + 3.2, z * 0.045 - 1.9, this.depthSeed) * 0.28;
    const deepT = smoothstep(4.2, 16.5, inward);
    return clamp(
      shelfT * this.mainLake.shallowDepth +
        deepT * (this.mainLake.maxDepth - this.mainLake.shallowDepth + basinNoise),
      0,
      this.mainLake.maxDepth + 0.35
    );
  }

  /**
   * Zero-GC hydrological evaluation at world `(x, z)`.
   * Guaranteed C1-continuous across chunk boundaries because it depends only on `(x, z, seed)`.
   */
  public sampleHydrologyInto(x: number, z: number, out: HydrologySample): HydrologySample {
    const coastDist = sampleCoastSignedDistance(x, z, this.seed);
    out.coastDistance = coastDist;
    out.kind = 'none';
    out.channelMask = 0;
    out.bankMask = 0;
    out.lakeMask = 0;
    out.lagoonMask = 0;
    out.deltaMask = 0;
    out.targetDepth = 0;
    out.flowX = 0;
    out.flowZ = 0;
    out.riverHalfWidth = 0;
    out.isNavigableDeep = false;

    if (coastDist < -24.0) {
      out.kind = 'ocean';
      out.channelMask = 1.0;
      out.isNavigableDeep = true;
      out.targetDepth = Math.min(5.5, 1.8 + smoothstep(-24.0, -140.0, coastDist) * 3.4);
      return out;
    }

    const cityReservation = getCityReservationWeight(x, z);
    const outsideCapitalMask = 1.0 - cityReservation;

    // 1. Primary Forest Mirror Lake (organic contour, shallow cove shelf + deep central mirror basin)
    const ldx = x - this.mainLake.centerX;
    const ldz = z - this.mainLake.centerZ;
    const maxLakeCheck = this.mainLake.maxRadius + this.mainLake.shoreRimWidth;
    if (ldx * ldx + ldz * ldz < maxLakeCheck * maxLakeCheck) {
      const sdf = sampleLakeSignedDistance(this.mainLake, x, z);
      const bankM = 1.0 - smoothstep(-1.5, this.mainLake.shoreRimWidth, sdf);
      if (bankM > out.bankMask) out.bankMask = bankM;
      if (sdf < 2.2) {
        const lakeM = 1.0 - smoothstep(-1.8, 1.6, sdf);
        out.lakeMask = lakeM;
        const depth = this.sampleMainLakeDepth(x, z);
        if (depth > 0.001) {
          out.channelMask = lakeM;
          out.targetDepth = depth;
          out.isNavigableDeep = depth > 1.2;
          out.kind = out.isNavigableDeep ? 'lake_deep' : 'lake_shallow';
          // Subtle radial outflow drift toward south-east outlet
          out.flowX = 0.707;
          out.flowZ = 0.707;
        }
      }
    }

    // 2. Secondary Coastal Lagoons & Forest Pond
    for (let i = 0; i < this.lagoons.length; i++) {
      const lag = this.lagoons[i];
      const dx = x - lag.centerX;
      const dz = z - lag.centerZ;
      const bound = lag.maxRadius + lag.shoreRimWidth;
      if (dx * dx + dz * dz > bound * bound) continue;
      const sdf = sampleLakeSignedDistance(lag, x, z);
      const bankM = 1.0 - smoothstep(-1.2, lag.shoreRimWidth, sdf);
      if (bankM > out.bankMask) out.bankMask = bankM;
      if (sdf < 1.2) {
        const lagM = 1.0 - smoothstep(-1.4, 1.1, sdf);
        if (lagM > out.lagoonMask) out.lagoonMask = lagM;
        if (sdf < 0) {
          const inward = -sdf;
          const depth =
            smoothstep(0, 4.5, inward) * lag.shallowDepth +
            smoothstep(3.5, 13.0, inward) * (lag.maxDepth - lag.shallowDepth);
          if (depth > out.targetDepth) {
            out.targetDepth = depth;
            out.channelMask = Math.max(out.channelMask, lagM);
            out.isNavigableDeep = depth > 1.2;
            out.kind = 'lagoon';
          }
        }
      }
    }

    // 3. Connected Continental River, Tributary & Delta Network (strictly outside reserved capital)
    if (outsideCapitalMask > 0.001) {
      // Mild organic domain warp so straight spline waypoints meander naturally without breaking bridges
      let bridgeLock = 1.0;
      for (let i = 0; i < this.bridges.length; i++) {
        const b = this.bridges[i];
        const bdSq = (x - b.x) * (x - b.x) + (z - b.z) * (z - b.z);
        if (bdSq < 42 * 42) {
          const fade = smoothstep(14.0, 42.0, Math.sqrt(bdSq));
          if (fade < bridgeLock) bridgeLock = fade;
        }
      }
      const warpAmp = 11.5 * bridgeLock;
      const wx =
        warpAmp > 0.05
          ? x + fbm2D(x * 0.008 + 4.1, z * 0.008 - 2.9, this.warpSeedA, 2, 2.0, 0.5) * warpAmp
          : x;
      const wz =
        warpAmp > 0.05
          ? z + fbm2D(x * 0.008 - 7.3, z * 0.008 + 6.5, this.warpSeedB, 2, 2.0, 0.5) * warpAmp
          : z;

      const widthJitter = 1.0 + valueNoise2D(x * 0.015, z * 0.015, this.widthSeed) * 0.16;

      for (let i = 0; i < this.segments.length; i++) {
        const seg = this.segments[i];
        if (wx < seg.minX || wx > seg.maxX || wz < seg.minZ || wz > seg.maxZ) continue;

        const vx = seg.bx - seg.ax;
        const vz = seg.bz - seg.az;
        const t = clamp(((wx - seg.ax) * vx + (wz - seg.az) * vz) / (seg.length * seg.length), 0, 1);
        const cx = seg.ax + vx * t;
        const cz = seg.az + vz * t;
        const d = Math.hypot(wx - cx, wz - cz);

        const hw = lerp(seg.halfWidthA, seg.halfWidthB, t) * widthJitter;
        const bankOuter = hw + 9.5;
        if (d > bankOuter) continue;

        const bankM = (1.0 - smoothstep(hw * 0.65, bankOuter, d)) * outsideCapitalMask;
        if (bankM > out.bankMask) out.bankMask = bankM;

        const chanM = (1.0 - smoothstep(hw * 0.52, hw * 1.12, d)) * outsideCapitalMask;
        if (chanM > 0.001) {
          const baseDepth = lerp(seg.depthA, seg.depthB, t);
          const bedDepth = baseDepth * (0.65 + 0.35 * (1.0 - smoothstep(0, hw * 0.9, d)));
          if (seg.isDelta && chanM > out.deltaMask) {
            out.deltaMask = chanM;
          }
          if (chanM * bedDepth > out.channelMask * out.targetDepth || out.kind === 'none') {
            if (bedDepth > out.targetDepth * 0.92 || out.lakeMask < 0.25) {
              out.channelMask = Math.max(out.channelMask, chanM);
              out.targetDepth = Math.max(out.targetDepth, bedDepth * chanM);
              out.flowX = seg.dirX;
              out.flowZ = seg.dirZ;
              out.riverHalfWidth = hw;
              if (out.lakeMask < 0.35 && out.lagoonMask < 0.35) {
                if (seg.isDelta) {
                  out.kind = 'delta_channel';
                } else if (seg.isDeepNavigable && bedDepth * chanM > 1.2) {
                  out.kind = 'river_deep';
                } else {
                  out.kind = seg.isMain ? 'river_shallow' : 'tributary';
                }
              }
              if (out.targetDepth > 1.2) {
                out.isNavigableDeep = true;
              }
            }
          }
        }
      }
    }

    if (coastDist <= 0 && out.kind === 'none') {
      out.kind = 'ocean';
      out.channelMask = 1.0 - smoothstep(-18, 4, coastDist);
    }

    return out;
  }

  /**
   * Returns true if `(x, z)` lies inside an explicit deep water body (lake basin, deep estuary/river, or ocean).
   */
  public isDeepWaterAt(x: number, z: number, scratch?: HydrologySample): boolean {
    const s = scratch ?? createHydrologySample();
    this.sampleHydrologyInto(x, z, s);
    return s.isNavigableDeep || s.targetDepth > 1.2 || s.coastDistance < -18;
  }
}
