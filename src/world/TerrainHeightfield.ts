import {
  BiomeId,
  BiomeWeights,
  createBiomeWeights,
  evaluateContinentBiomeWeightsInto,
  sampleDesertOasisWeight,
} from './BiomeSystem';
import {
  DEFAULT_WORLD_SEED,
  clamp,
  evaluateSpline,
  fbm2D,
  hash2D,
  hash2DInt,
  lerp,
  parseWorldSeed,
  ridgeNoise2D,
  smoothstep,
  valueNoise2D,
} from './WorldSeed';

import {
  ALL_STRUCTURE_ARCHETYPES,
  PropertyPlacementSpec,
  PropertyType,
  STRUCTURE_REGION_CHUNKS,
  StructureArchetypeId,
  StructurePlanner,
} from './StructurePlanner';
import {
  DEFAULT_MAIN_LAKE_CENTER,
  DEFAULT_MAIN_LAKE_MEAN_RADIUS,
  HydrologySample,
  HydrologySystem,
  WaterBodyKind,
  createHydrologySample,
} from './HydrologySystem';
import { CityDistrictPlanner } from './city/CityDistrictPlanner';
import {
  CityRoadNetwork,
  CityRoadSample,
  createCityRoadSample,
} from './city/CityRoadNetwork';
import {
  CITY_RESERVATION_HALF_SPAN,
  CITY_RESERVATION_SIZE,
  CONTINENT_MEAN_RADIUS,
  DEFAULT_LAYOUT_SEED,
  WORLD_CHUNK_SIZE,
  WORLD_HALF_SIZE_METERS,
  getCityReservationWeight,
  getRegionAt,
  isInsideChunkBounds,
  isInsideWorld,
  sampleCoastCliffiness,
  sampleCoastRadius as sampleLayoutCoastRadius,
  sampleCoastSignedDistance as sampleLayoutCoastSignedDistance,
  sampleContinentMask as sampleLayoutContinentMask,
} from './WorldLayout';

export {
  ALL_STRUCTURE_ARCHETYPES,
  CITY_RESERVATION_HALF_SPAN,
  CITY_RESERVATION_SIZE,
  STRUCTURE_REGION_CHUNKS,
  StructurePlanner,
  type PropertyPlacementSpec,
  type PropertyType,
  type StructureArchetypeId,
};

export const OPEN_WORLD_CHUNK_SIZE = WORLD_CHUNK_SIZE;
export const OPEN_WORLD_WATER_LEVEL = -1.25;
export const SHALLOW_WATER_MAX_DEPTH = 0.75;
export const DEEP_WATER_MIN_DEPTH = 1.2;

// Finite Organic Continent Geometry Constants (4,608 × 4,608 m, 96 × 96 chunks)
export const CONTINENT_BASE_RADIUS = CONTINENT_MEAN_RADIUS;
export const CONTINENT_HARD_LIMIT = WORLD_HALF_SIZE_METERS; // 2304 m
export const CAPITAL_RADIUS = 88;
export const CAPITAL_GROUND_Y = 1.4;
export const CAPITAL_RING_ROAD_RADIUS = 54;

// Forest Mirror Lake anchored in the dense SW forest ring outside the 1,152 × 1,152 m reserved capital
export const FOREST_LAKE_CENTER = DEFAULT_MAIN_LAKE_CENTER;
export const FOREST_LAKE_RADIUS = DEFAULT_MAIN_LAKE_MEAN_RADIUS;

export interface ContinentPortSpec {
  id: string;
  name: string;
  x: number;
  z: number;
  /** Direction pointing outward into open sea/bay. */
  seaYaw: number;
  biome: BiomeId;
}

export interface ContinentBridgeSpec {
  id: string;
  name: string;
  x: number;
  z: number;
  /** Deck yaw in radians: 0 = bridge spans along Z, PI/2 = spans along X. */
  yaw: number;
  length: number;
  width: number;
  kind: 'road_bridge' | 'footbridge';
}

export const CONTINENT_PORTS: readonly ContinentPortSpec[] = [
  {
    id: 'port_south_cove',
    name: 'Porto da Enseada Sul',
    x: 0,
    z: 1900,
    seaYaw: 0,
    biome: 'coastal_beach',
  },
  {
    id: 'port_east_mangrove',
    name: 'Porto Oriental das Dunas',
    x: 1860,
    z: 24,
    seaYaw: Math.PI * 0.5,
    biome: 'desert',
  },
  {
    id: 'port_north_fjord',
    name: 'Ancoradouro Boreal',
    x: -18,
    z: -1314,
    seaYaw: Math.PI,
    biome: 'snowy_highlands',
  },
  {
    id: 'port_west_dunes',
    name: 'Porto das Florestas do Oeste',
    x: -1916,
    z: -14,
    seaYaw: -Math.PI * 0.5,
    biome: 'shadow_forest',
  },
];

export const CONTINENT_BRIDGE_SPOTS: readonly ContinentBridgeSpec[] = [
  {
    id: 'bridge_north_highway',
    name: 'Ponte Imperial do Norte',
    x: 0,
    z: -920,
    yaw: 0,
    length: 18,
    width: 5.4,
    kind: 'road_bridge',
  },
  {
    id: 'bridge_south_highway',
    name: 'Ponte da Enseada Sul',
    x: 0,
    z: 910,
    yaw: 0,
    length: 18,
    width: 5.4,
    kind: 'road_bridge',
  },
  {
    id: 'bridge_east_ria',
    name: 'Ponte da Ria Leste',
    x: 960,
    z: 0,
    yaw: Math.PI * 0.5,
    length: 20,
    width: 5.2,
    kind: 'road_bridge',
  },
  {
    id: 'bridge_west_canyon',
    name: 'Ponte do Cerrado Oeste',
    x: -950,
    z: 0,
    yaw: Math.PI * 0.5,
    length: 18,
    width: 5.2,
    kind: 'road_bridge',
  },
  {
    id: 'footbridge_lake_outlet',
    name: 'Passarela do Lago Espelho',
    x: -652,
    z: 718,
    yaw: Math.PI * 0.25,
    length: 14,
    width: 3.0,
    kind: 'footbridge',
  },
  {
    id: 'footbridge_east_marsh',
    name: 'Passarela dos Mangues',
    x: 1180,
    z: 310,
    yaw: Math.PI * 0.5,
    length: 15,
    width: 2.8,
    kind: 'footbridge',
  },
  {
    id: 'footbridge_grove_stream',
    name: 'Passarela do Bosque Sagrado',
    x: 780,
    z: -720,
    yaw: -Math.PI * 0.25,
    length: 14,
    width: 2.8,
    kind: 'footbridge',
  },
  {
    id: 'footbridge_south_lagoon',
    name: 'Passarela da Ria Costeira',
    x: 280,
    z: 1140,
    yaw: Math.PI * 0.5,
    length: 16,
    width: 3.0,
    kind: 'footbridge',
  },
];

// Offshore coastal archipelagos (islets outside main organic coastline, strictly inside [-2304, 2304])
export const COASTAL_ISLETS: ReadonlyArray<{ x: number; z: number; r: number; h: number }> = [
  { x: 340, z: 1620, r: 44, h: 3.2 },
  { x: -380, z: 1660, r: 38, h: 2.8 },
  { x: 1320, z: -1280, r: 42, h: 3.6 },
  { x: -1360, z: 1320, r: 40, h: 3.4 },
];

export type SurfaceType = 'grass' | 'stone' | 'wood' | 'water' | 'dirt';

export interface TerrainNormal {
  x: number;
  y: number;
  z: number;
}

export interface TerrainSample {
  height: number;
  waterDepth: number;
  isShallowWater: boolean;
  isDeepWater: boolean;
  normal: TerrainNormal;
  normalX: number;
  normalY: number;
  normalZ: number;
  /** 0 = completely flat, 1 = vertical cliff (`sqrt(nx^2 + nz^2)`). */
  slope: number;
  biome: BiomeId;
  isWater: boolean;
  surfaceType: SurfaceType;
  roadWeight: number;
  /** Backward-compatible alias equal to `roadWeight`. */
  roadMask: number;
  propertyId: string | null;
  /** 1 inside a flattened property courtyard, 0 in untouched wild terrain. */
  padBlend: number;
  /** Classified hydrological body kind at this sample point. */
  waterKind: WaterBodyKind;
  /** True only for explicit deep navigable water bodies (lake basin, deep river/estuary, ocean). */
  isNavigableDeep: boolean;
}

export function createTerrainSample(): TerrainSample {
  return {
    height: 0,
    waterDepth: 0,
    isShallowWater: false,
    isDeepWater: false,
    normal: { x: 0, y: 1, z: 0 },
    normalX: 0,
    normalY: 1,
    normalZ: 0,
    slope: 0,
    biome: 'moonlit_plains',
    isWater: false,
    surfaceType: 'grass',
    roadWeight: 0,
    roadMask: 0,
    propertyId: null,
    padBlend: 0,
    waterKind: 'none',
    isNavigableDeep: false,
  };
}

const CONTINENTAL_X: readonly number[] = [-1.0, -0.78, -0.60, -0.56, -0.44, -0.15, 0.20, 0.55, 1.0];
const CONTINENTAL_Y: readonly number[] = [-3.15, -2.75, -1.72, -1.02, -0.22, 1.15, 2.75, 5.10, 7.65];

const EROSION_AMP_X: readonly number[] = [-1.0, -0.52, -0.10, 0.28, 0.68, 1.0];
const EROSION_AMP_Y: readonly number[] = [1.32, 1.04, 0.64, 0.32, 0.16, 0.10];

const EROSION_LIFT_X: readonly number[] = [-1.0, -0.45, 0.0, 0.45, 1.0];
const EROSION_LIFT_Y: readonly number[] = [2.45, 1.35, 0.28, -0.32, -0.50];

const ROAD_REGION_NEIGHBOR_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [0, 1],
];

function distToSegment(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): number {
  const vx = bx - ax;
  const vz = bz - az;
  const lenSq = vx * vx + vz * vz;
  if (lenSq < 1e-4) return Math.hypot(px - ax, pz - az);
  const t = clamp(((px - ax) * vx + (pz - az) * vz) / lenSq, 0, 1);
  return Math.hypot(px - (ax + vx * t), pz - (az + vz * t));
}

function distToCurvedRoadSegment(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
  seed: number
): number {
  const vx = bx - ax;
  const vz = bz - az;
  const lenSq = vx * vx + vz * vz;
  if (lenSq < 1e-4) {
    return Math.hypot(px - ax, pz - az);
  }

  const t = clamp(((px - ax) * vx + (pz - az) * vz) / lenSq, 0, 1);
  const segLen = Math.sqrt(lenSq);
  const invLen = 1.0 / segLen;
  const nx = -vz * invLen;
  const nz = vx * invLen;

  const arch = Math.sin(t * Math.PI);
  const bend = fbm2D((ax + bx) * 0.013 + t * 1.4, (az + bz) * 0.013 - t * 1.4, seed, 2);
  const lateralOffset = arch * bend * Math.min(7.5, segLen * 0.16);

  const cx = ax + vx * t + nx * lateralOffset;
  const cz = az + vz * t + nz * lateralOffset;
  return Math.hypot(px - cx, pz - cz);
}

/**
 * Pure organic continent coastline radius along polar angle `theta = atan2(z, x)`.
 * Delegates to `WorldLayout.sampleCoastRadius` so terrain SDF and the `[M]` Continent Map stay exact.
 */
export function sampleCoastRadius(theta: number, seed = DEFAULT_LAYOUT_SEED): number {
  return sampleLayoutCoastRadius(theta, seed);
}

/**
 * Deterministic finite-continent multi-noise heightfield (4,608 × 4,608 m, 96 × 96 chunks):
 * - Organic irregular continent SDF (`WorldLayout.ts`) with beaches, rocky headlands, bays,
 *   offshore archipelago islets, and continuous deep ocean before `±2,304 m`.
 * - Reserved central `1,152 × 1,152 m` Kuroji Imperial City plateau (dry, gently leveled,
 *   zero random rural properties) preserving safe spawn `(0, 2)` and arrival plaza.
 * - Forest Mirror Lake basin at `(-690, 680)` wrapped by dense `shadow_forest`.
 * - Cardinal biomes with smooth domain-warped transitions, sinuous rivers, and 4 cardinal highways.
 */
export class TerrainHeightfield {
  public readonly seedInput: string;
  public readonly seed: number;
  public readonly chunkSize: number;
  public readonly waterLevel: number;

  private readonly seedContinental: number;
  private readonly seedErosion: number;
  private readonly seedPeaksFbm: number;
  private readonly seedPeaksRidge: number;
  private readonly seedMidDetail: number;
  private readonly seedRiverWarpA: number;
  private readonly seedRiverWarpB: number;
  private readonly seedRiver: number;
  private readonly seedRiverWidth: number;
  private readonly seedRiverDepth: number;

  private readonly contOffX: number;
  private readonly contOffZ: number;
  private readonly erosOffX: number;
  private readonly erosOffZ: number;
  private readonly rivOffX: number;
  private readonly rivOffZ: number;

  public readonly hydrology: HydrologySystem;
  public readonly cityDistricts: CityDistrictPlanner;
  public readonly cityRoads: CityRoadNetwork;
  public readonly structurePlanner: StructurePlanner;
  private readonly scratchWeights: BiomeWeights = createBiomeWeights();
  private readonly rawWeightsScratch: BiomeWeights = createBiomeWeights();
  private readonly hydrologyScratch: HydrologySample = createHydrologySample();
  private readonly terrainHydroScratch: HydrologySample = createHydrologySample();
  private readonly cityRoadScratch: CityRoadSample = createCityRoadSample();

  constructor(
    seedInput: string | number = DEFAULT_WORLD_SEED,
    chunkSize = OPEN_WORLD_CHUNK_SIZE,
    waterLevel = OPEN_WORLD_WATER_LEVEL
  ) {
    this.seedInput = String(seedInput);
    this.seed = parseWorldSeed(seedInput);
    this.chunkSize = chunkSize;
    this.waterLevel = waterLevel;

    this.seedContinental = (this.seed + 409) | 0;
    this.seedErosion = (this.seed + 1291) | 0;
    this.seedPeaksFbm = (this.seed + 2417) | 0;
    this.seedPeaksRidge = (this.seed + 3719) | 0;
    this.seedMidDetail = (this.seed + 4933) | 0;
    this.seedRiverWarpA = (this.seed + 6133) | 0;
    this.seedRiverWarpB = (this.seed + 7417) | 0;
    this.seedRiver = (this.seed + 8831) | 0;
    this.seedRiverWidth = (this.seed + 9973) | 0;
    this.seedRiverDepth = (this.seed + 11213) | 0;

    this.contOffX = (hash2D(11, 3, this.seed) - 0.5) * 40.0;
    this.contOffZ = (hash2D(7, 19, this.seed) - 0.5) * 40.0;
    this.erosOffX = (hash2D(23, 5, this.seed) - 0.5) * 40.0;
    this.erosOffZ = (hash2D(13, 29, this.seed) - 0.5) * 40.0;
    this.rivOffX = (hash2D(31, 17, this.seed) - 0.5) * 40.0;
    this.rivOffZ = (hash2D(41, 37, this.seed) - 0.5) * 40.0;

    this.hydrology = new HydrologySystem(
      this.seed,
      CONTINENT_PORTS.map((p) => ({
        id: p.id,
        name: p.name,
        x: p.x,
        z: p.z,
        seaYaw: p.seaYaw,
        pierLength: 19.0,
        pierWidth: 4.6,
        isMajor: true,
      }))
    );
    this.cityDistricts = new CityDistrictPlanner(this.seed);
    this.cityRoads = new CityRoadNetwork(this.cityDistricts);
    this.structurePlanner = new StructurePlanner(this);
  }

  /**
   * Returns smooth sidewalk curb/ramp elevation offset (+0.18 m on raised sidewalks,
   * ramped cleanly to 0.0 at crosswalks & carriageways). Zero-GC.
   */
  public getCitySidewalkOffsetY(x: number, z: number): number {
    if (Math.abs(x) > 580 || Math.abs(z) > 580) return 0;
    this.cityRoads.sampleCityRoadInto(x, z, this.cityRoadScratch);
    return this.cityRoadScratch.surfaceOffsetY;
  }

  /**
   * Organic continent coastline radius along polar angle `theta = atan2(z, x)` for this world seed.
   */
  public sampleCoastRadius(theta: number): number {
    return sampleLayoutCoastRadius(theta, this.seed);
  }

  /**
   * Signed distance inland from the organic continent shoreline in meters (`WorldLayout.ts`):
   * - `> 0`: inside the continent landmass
   * - `0`: coastline
   * - `< 0`: open ocean beyond the coast
   */
  public sampleCoastSignedDistance(x: number, z: number): number {
    return sampleLayoutCoastSignedDistance(x, z, this.seed);
  }

  /**
   * Smooth continent mask in [0, 1]: 1 well inland, 0 in deep surrounding sea.
   */
  public sampleContinentMask(x: number, z: number): number {
    return sampleLayoutContinentMask(x, z, this.seed);
  }

  public isInsideWorld(x: number, z: number): boolean {
    return isInsideWorld(x, z);
  }

  public isInsideChunkBounds(chunkX: number, chunkZ: number): boolean {
    return isInsideChunkBounds(chunkX, chunkZ);
  }

  public getRegionAt(x: number, z: number) {
    return getRegionAt(x, z, this.seed);
  }

  public getCityReservationWeight(x: number, z: number): number {
    return getCityReservationWeight(x, z);
  }

  public sampleContinentalness(x: number, z: number): number {
    const raw = fbm2D(
      x * 0.0017 + this.contOffX,
      z * 0.0017 + this.contOffZ,
      this.seedContinental,
      3,
      2.0,
      0.5
    );
    return clamp(raw * 1.78 + 0.06, -1, 1);
  }

  public sampleErosion(x: number, z: number): number {
    const raw = fbm2D(
      x * 0.0031 + this.erosOffX,
      z * 0.0031 + this.erosOffZ,
      this.seedErosion,
      3,
      2.02,
      0.5
    );
    return clamp(raw * 1.65, -1, 1);
  }

  public sampleRiverRidge(x: number, z: number): number {
    const warpX =
      fbm2D(x * 0.0044 + 19.4, z * 0.0044 - 11.7, this.seedRiverWarpA, 2, 2.0, 0.5) * 32.0;
    const warpZ =
      fbm2D(x * 0.0044 - 27.1, z * 0.0044 + 23.3, this.seedRiverWarpB, 2, 2.0, 0.5) * 32.0;
    const rn = fbm2D(
      (x + warpX) * 0.0044 + this.rivOffX,
      (z + warpZ) * 0.0044 + this.rivOffZ,
      this.seedRiver,
      2,
      2.0,
      0.5
    );
    return 1.0 - Math.abs(rn);
  }

  /**
   * Zero-GC hydrological query delegating directly to the deterministic `HydrologySystem`.
   */
  public sampleHydrologyInto(x: number, z: number, out: HydrologySample): HydrologySample {
    return this.hydrology.sampleHydrologyInto(x, z, out);
  }

  /**
   * Explicit carved continental streams, tributaries & deltas from `HydrologySystem`
   * plus crisp under-bridge channels passing beneath all crossings. Returns [0, 1].
   */
  private sampleNamedStreamMask(x: number, z: number): number {
    const hydro = this.hydrology.sampleHydrologyInto(x, z, this.hydrologyScratch);
    let best = Math.max(hydro.channelMask, hydro.deltaMask * 0.9);

    // Ensure every named bridge spot sits over a crisp channel perpendicular to its span
    for (let i = 0; i < this.hydrology.bridges.length; i++) {
      const b = this.hydrology.bridges[i];
      const dx = x - b.x;
      const dz = z - b.z;
      if (dx * dx + dz * dz > 28 * 28) continue;
      const cosY = Math.cos(b.yaw);
      const sinY = Math.sin(b.yaw);
      const alongBridge = dx * sinY + dz * cosY;
      const alongRiver = dx * cosY - dz * sinY;
      const chan =
        (1.0 - smoothstep(3.4, Math.max(6.2, b.length * 0.42), Math.abs(alongBridge))) *
        (1.0 - smoothstep(9.0, 22.0, Math.abs(alongRiver)));
      if (chan > best) best = chan;
    }

    return best;
  }

  public sampleBiomeWeightsInto(x: number, z: number, out: BiomeWeights): BiomeId {
    const continentalness = this.sampleContinentalness(x, z);
    const erosion = this.sampleErosion(x, z);
    const riverRidge = this.sampleRiverRidge(x, z);
    const streamMask = this.sampleNamedStreamMask(x, z);
    const riverInfluence = clamp(
      Math.max(
        smoothstep(0.86, 0.97, riverRidge) * smoothstep(-0.62, -0.45, continentalness),
        streamMask * 0.85
      ),
      0,
      1
    );
    const coastDist = this.sampleCoastSignedDistance(x, z);
    return evaluateContinentBiomeWeightsInto(
      x,
      z,
      this.seed,
      continentalness,
      erosion,
      riverInfluence,
      coastDist,
      out
    );
  }

  /**
   * Returns true if (x, z) falls inside one of the 4 zen urban park pockets in the Imperial Capital.
   */
  public isCapitalZenPark(x: number, z: number): boolean {
    const ax = Math.abs(x);
    const az = Math.abs(z);
    // Keep starter estate quadrant (+X, -Z) clear for starter courtyard, place parks in all 4 quadrants cleanly
    return ax >= 14.0 && ax <= 24.0 && az >= 14.0 && az <= 24.0;
  }

  /**
   * Samples raw natural terrain height before property pad flattening (O(1), zero allocations).
   */
  public sampleRawHeight(x: number, z: number): number {
    const continentalness = this.sampleContinentalness(x, z);
    const continentalBase = evaluateSpline(continentalness, CONTINENTAL_X, CONTINENTAL_Y);

    const erosion = this.sampleErosion(x, z);
    const erosionAmp = evaluateSpline(erosion, EROSION_AMP_X, EROSION_AMP_Y);
    const erosionLift = evaluateSpline(erosion, EROSION_LIFT_X, EROSION_LIFT_Y);

    const pvFbm = fbm2D(x * 0.0080 + 5.2, z * 0.0080 - 3.9, this.seedPeaksFbm, 3, 2.04, 0.5);
    const pvRidgeRaw = ridgeNoise2D(
      x * 0.0066 - 8.4,
      z * 0.0066 + 6.1,
      this.seedPeaksRidge,
      3,
      2.08,
      0.5
    );
    const pvRidge = pvRidgeRaw * (0.68 + 0.32 * (1.0 - pvRidgeRaw));
    const midDetail = fbm2D(x * 0.023, z * 0.023, this.seedMidDetail, 2, 2.05, 0.46);

    const landMask = smoothstep(-0.60, -0.42, continentalness);
    const highlandBoost =
      smoothstep(0.18, 0.72, continentalness) * (1.0 - smoothstep(-0.25, 0.45, erosion));

    const pvOffset =
      (pvFbm * 2.05 + (pvRidge - 0.36) * 3.15) * erosionAmp +
      erosionLift * (0.45 + 0.55 * smoothstep(-0.35, 0.25, continentalness)) +
      pvRidge * 2.35 * highlandBoost +
      midDetail * (0.16 + 0.34 * erosionAmp);

    let h = continentalBase + pvOffset * landMask;

    // Biome-specific macro-relief sculpting (smooth weights -> zero seams)
    const coastDist = this.sampleCoastSignedDistance(x, z);
    evaluateContinentBiomeWeightsInto(
      x,
      z,
      this.seed,
      continentalness,
      erosion,
      0,
      coastDist,
      this.rawWeightsScratch
    );

    const wNorthPeaks =
      this.rawWeightsScratch.snowy_highlands * 0.65 + this.rawWeightsScratch.highland_cliffs;
    const wBeach = this.rawWeightsScratch.coastal_beach;
    const wWetlands = this.rawWeightsScratch.misty_wetlands;
    const wSavanna = this.rawWeightsScratch.savanna;
    const wDesert = this.rawWeightsScratch.desert;

    // Northern snowy highlands & alpine peaks lift
    if (wNorthPeaks > 0.01) {
      h += (1.9 + pvRidge * 4.5) * wNorthPeaks * smoothstep(25, 110, coastDist);
    }
    // Southern coastal beaches & gentle dunes soften gracefully toward sea level
    if (wBeach > 0.01) {
      const dune = (0.5 + 0.5 * Math.sin(x * 0.042 + z * 0.032)) * 0.62;
      const beachTarget = this.waterLevel + 0.64 + dune + smoothstep(25, 160, coastDist) * 1.35;
      h = lerp(h, beachTarget, wBeach * 0.72);
    }
    // Southern swamps, deltas & mangroves stay low, humid, and gently undulating
    if (wWetlands > 0.01) {
      const marshTarget = this.waterLevel + 0.56 + midDetail * 0.40;
      h = lerp(h, marshTarget, wWetlands * 0.64);
    }
    // Eastern savanna gentle rolling fields with low mesas
    if (wSavanna > 0.01) {
      const rolling = midDetail * 0.48 + pvFbm * 0.62;
      const savTarget = this.waterLevel + 1.85 + rolling + Math.max(0, pvRidgeRaw - 0.58) * 1.8;
      h = lerp(h, savTarget, wSavanna * 0.44);
    }
    // Far-eastern desert organic crested dunes, exposed mesas & rare shallow oasis depressions
    if (wDesert > 0.01) {
      const duneDomain = x * 0.026 + z * 0.011 + pvFbm * 1.85;
      const crest = 1.0 - Math.abs(Math.sin(duneDomain));
      const duneHeight = crest * crest * 1.95 + Math.sin(x * 0.012 - z * 0.022) * 0.62;
      const mesa = smoothstep(0.48, 0.80, pvRidgeRaw) * 3.15;
      const oasis = sampleDesertOasisWeight(x, z, this.seed);
      const desertTarget = Math.max(h * 0.55 + 1.25, 0.9) + duneHeight + mesa - oasis * 1.35;
      h = lerp(h, desertTarget, wDesert * 0.62);
    }

    // Prevent accidental inland deep pits outside rivers, lake, and ocean rim
    const dryContinentLock = smoothstep(-0.56, -0.42, continentalness);
    if (dryContinentLock > 0) {
      const minDryH = this.waterLevel + 0.28;
      if (h < minDryH) {
        h = lerp(h, minDryH, dryContinentLock);
      }
    }

    // Sinuous shallow continental rivers (6m-14m wide, depth 0.18m-0.52m, 100% wadeable)
    // Strictly suppressed inside the central 1,152 × 1,152 m reserved Kuroji Imperial City footprint
    const distFromCenter = Math.hypot(x, z);
    const cityReservation = getCityReservationWeight(x, z);
    const outsideCapitalMask = 1.0 - cityReservation;
    const riverRidge = this.sampleRiverRidge(x, z);
    const riverContinentMask =
      smoothstep(-0.60, -0.46, continentalness) *
      (1.0 - smoothstep(0.66, 0.90, continentalness)) *
      outsideCapitalMask;

    if (riverContinentMask > 0.001 && riverRidge > 0.78) {
      const widthNoise = valueNoise2D(x * 0.009, z * 0.009, this.seedRiverWidth);
      const riverEdge = 0.936 + widthNoise * 0.014;
      const riverBank = smoothstep(0.79, riverEdge + 0.008, riverRidge);
      const riverChannel = smoothstep(riverEdge, 0.994, riverRidge);

      if (riverBank > 0) {
        const bankTarget = Math.min(h, this.waterLevel + 0.48);
        h = lerp(h, bankTarget, riverBank * riverContinentMask * 0.86);
      }
      if (riverChannel > 0) {
        const depthNoise = 0.5 + 0.5 * valueNoise2D(x * 0.014, z * 0.014, this.seedRiverDepth);
        const targetBedY = this.waterLevel - (0.18 + depthNoise * 0.34);
        h = lerp(h, targetBedY, riverChannel * riverContinentMask);
      }
    }

    // Connected HydrologySystem rivers, tributaries, southern deltas, estuaries, lagoons & organic Forest Mirror Lake
    const hydro = this.hydrology.sampleHydrologyInto(x, z, this.hydrologyScratch);
    if (outsideCapitalMask > 0.001 && hydro.bankMask > 0.001) {
      // Smooth valley bank grading for rivers, tributaries & lagoons
      if (hydro.lakeMask < 0.01) {
        const bankTarget = Math.min(h, this.waterLevel + 0.56);
        h = lerp(h, bankTarget, hydro.bankMask * outsideCapitalMask * 0.84);
      }
      if (hydro.channelMask > 0.001 && hydro.targetDepth > 0.001 && hydro.lakeMask < 0.01) {
        const bedTarget = this.waterLevel - hydro.targetDepth;
        h = lerp(h, bedTarget, hydro.channelMask * outsideCapitalMask);
      }
    }

    // Crisp shallow crossing beds beneath bridge catalog spans so streams flow cleanly under decks
    if (outsideCapitalMask > 0.001) {
      for (let i = 0; i < this.hydrology.bridges.length; i++) {
        const b = this.hydrology.bridges[i];
        const dx = x - b.x;
        const dz = z - b.z;
        if (dx * dx + dz * dz > 26 * 26) continue;
        const cosY = Math.cos(b.yaw);
        const sinY = Math.sin(b.yaw);
        const alongBridge = dx * sinY + dz * cosY;
        const alongRiver = dx * cosY - dz * sinY;
        const halfClear = Math.max(3.2, b.length * 0.34);
        const chan =
          (1.0 - smoothstep(halfClear * 0.65, halfClear + 1.8, Math.abs(alongBridge))) *
          (1.0 - smoothstep(9.0, 22.0, Math.abs(alongRiver)));
        if (chan > 0.01) {
          const bankBlend = smoothstep(0.02, 0.42, chan);
          const bedBlend = smoothstep(0.36, 0.84, chan);
          h = lerp(h, Math.min(h, this.waterLevel + 0.46), bankBlend * outsideCapitalMask * 0.8);
          h = lerp(h, this.waterLevel - 0.48, bedBlend * outsideCapitalMask);
        }
      }
    }

    // Organic asymmetric Forest Mirror Lake basin (shallow cove shelves + deep central mirror basin)
    if (hydro.bankMask > 0.001) {
      const mainLake = this.hydrology.mainLake;
      const ldx = x - mainLake.centerX;
      const ldz = z - mainLake.centerZ;
      const maxLakeCheck = mainLake.maxRadius + mainLake.shoreRimWidth + 2.0;
      if (ldx * ldx + ldz * ldz < maxLakeCheck * maxLakeCheck) {
        const lakeSdf = this.hydrology.sampleMainLakeSignedDistance(x, z);
        if (lakeSdf < mainLake.shoreRimWidth) {
          const shoreRing = 1.0 - smoothstep(-1.0, mainLake.shoreRimWidth, lakeSdf);
          const shoreH = this.waterLevel + 0.64 + midDetail * 0.14;
          h = lerp(h, shoreH, shoreRing * 0.90);
          if (lakeSdf < 1.2) {
            const lakeDepth = this.hydrology.sampleMainLakeDepth(x, z);
            const lakeBlend = 1.0 - smoothstep(-2.4, 0.9, lakeSdf);
            if (lakeDepth > 0.001) {
              h = lerp(h, this.waterLevel - lakeDepth, lakeBlend);
            }
          }
        }
      }
    }

    // Central 1,152 × 1,152 m reserved Kuroji Imperial City plateau:
    // - Inner arrival plaza & core (r <= 88 m, including spawn (0, 2)) stays dead-flat at CAPITAL_GROUND_Y (1.4 m)
    // - Wider reserved city area stays dry & gently graded [1.0..1.85 m], smoothly blending to outer hills
    if (cityReservation > 0.0001) {
      const outerPlazaBlend = smoothstep(CAPITAL_RADIUS + 10.0, 210.0, distFromCenter);
      const gentleGrade =
        fbm2D(x * 0.0022 + 3.1, z * 0.0022 - 4.7, this.seedMidDetail, 2, 2.0, 0.5) *
        0.42 *
        outerPlazaBlend;
      const reservedPlateauY = CAPITAL_GROUND_Y + gentleGrade;
      h = lerp(h, reservedPlateauY, cityReservation);
    }

    // Finite organic continent coastline drop-off into deep surrounding ocean (C1-smooth, zero cliff jumps)
    if (coastDist < 140.0) {
      const cliffiness = sampleCoastCliffiness(x, z, this.seed);
      const cliffWeight = smoothstep(0.34, 0.78, cliffiness);
      const deepFloor = this.waterLevel - 3.2 - smoothstep(-20.0, -140.0, coastDist) * 2.2;

      // Gentle sandy beach / cove profile
      const beachShoreT = smoothstep(-44.0, 96.0, coastDist);
      const beachLandTarget = lerp(
        this.waterLevel + 0.08,
        h,
        smoothstep(-10.0, 118.0, coastDist)
      );
      const beachH = lerp(deepFloor, beachLandTarget, beachShoreT);

      // Steeper rocky coastal headland / cliff profile
      const cliffDropT = smoothstep(-26.0, 44.0, coastDist);
      const cliffCrest = Math.max(h, this.waterLevel + 3.15 + midDetail * 0.95);
      const cliffLandTarget = lerp(cliffCrest, h, smoothstep(28.0, 118.0, coastDist));
      const cliffH = lerp(deepFloor, cliffLandTarget, cliffDropT);

      const coastBlended = lerp(beachH, cliffH, cliffWeight);
      const coastInfluence = 1.0 - smoothstep(104.0, 140.0, coastDist);
      h = lerp(h, coastBlended, coastInfluence);

      // Offshore coastal archipelago islets (bounded safely inside [-2304, +2304])
      if (coastDist < -12.0) {
        for (let i = 0; i < COASTAL_ISLETS.length; i++) {
          const isl = COASTAL_ISLETS[i];
          const idist = Math.hypot(x - isl.x, z - isl.z);
          if (idist < isl.r + 16.0) {
            const m = 1.0 - smoothstep(isl.r * 0.42, isl.r + 14.0, idist);
            const isletH = this.waterLevel + isl.h * m + midDetail * 0.35 * m;
            if (isletH > h) h = isletH;
          }
        }
      }
    }

    // Level compact coastal port landings right at shoreline edge
    for (let i = 0; i < CONTINENT_PORTS.length; i++) {
      const p = CONTINENT_PORTS[i];
      const pd = Math.hypot(x - p.x, z - p.z);
      if (pd < 24.0) {
        const dirX = Math.sin(p.seaYaw);
        const dirZ = Math.cos(p.seaYaw);
        const seaward = (x - p.x) * dirX + (z - p.z) * dirZ;
        const quayMask =
          (1.0 - smoothstep(8.0, 22.0, pd)) * (1.0 - smoothstep(-2.0, 6.0, seaward));
        const basinMask =
          (1.0 - smoothstep(10.0, 24.0, pd)) * smoothstep(2.0, 11.0, seaward);
        if (quayMask > 0.001) {
          h = lerp(h, this.waterLevel + 0.85, quayMask);
        }
        if (basinMask > 0.001) {
          h = lerp(h, this.waterLevel - 2.1, basinMask);
        }
      }
    }

    return h;
  }

  public getSafeSpawnPoint(): { x: number; y: number; z: number } {
    const x = 0;
    const z = 2.0;
    const y = this.getHeight(x, z);
    return { x, y, z };
  }

  public getChunkPropertySpec(chunkX: number, chunkZ: number): PropertyPlacementSpec | null {
    return this.structurePlanner.getChunkStructure(chunkX, chunkZ);
  }

  /**
   * Evaluates the continuous procedural road/avenue/trail mask in [0, 1] (O(1), zero allocations).
   */
  public sampleRoadMask(x: number, z: number): number {
    let bestMask = 0;
    const roadSeed = (this.seed + 14821) | 0;
    const dist = Math.hypot(x, z);

    // 0. Kuroji Imperial City deterministic arterial/collector/local road network (1,152 × 1,152 m)
    if (Math.abs(x) <= 580 && Math.abs(z) <= 580) {
      const cityRoad = this.cityRoads.sampleCityRoadInto(x, z, this.cityRoadScratch);
      if (cityRoad.roadWeight > bestMask) {
        bestMask = cityRoad.roadWeight;
      }
      // Inside city footprint, avoid random wilderness footpath overlays
      if (this.cityDistricts.isInsideCity(x, z, -8)) {
        return clamp(bestMask, 0, 1);
      }
    }

    // 4 Cardinal Highways linking Capital Arrival Plaza to the 4 Coastal Ports
    const coastDist = this.sampleCoastSignedDistance(x, z);
    if (coastDist > -2.0) {
      const highwayFade = smoothstep(-2.0, 16.0, coastDist);
      // North highway (0, 0) -> North Port (-18, -1314)
      if (z < 20) {
        const dN = distToSegment(x, z, 0, -40, -18, -1306);
        bestMask = Math.max(bestMask, (1.0 - smoothstep(2.6, 5.2, dN)) * highwayFade);
      }
      // South highway (0, 0) -> South Port (0, 1900)
      if (z > -20) {
        const dS = distToSegment(x, z, 0, 40, 0, 1892);
        bestMask = Math.max(bestMask, (1.0 - smoothstep(2.6, 5.2, dS)) * highwayFade);
      }
      // East highway (0, 0) -> East Port (1860, 24)
      if (x > -20) {
        const dE = distToSegment(x, z, 40, 0, 1852, 24);
        bestMask = Math.max(bestMask, (1.0 - smoothstep(2.6, 5.2, dE)) * highwayFade);
      }
      // West highway (0, 0) -> West Port (-1916, -14)
      if (x < 20) {
        const dW = distToSegment(x, z, -40, 0, -1908, -14);
        bestMask = Math.max(bestMask, (1.0 - smoothstep(2.6, 5.2, dW)) * highwayFade);
      }
      // Scenic forest trail branching from South highway to the Forest Mirror Lake South Pier (-690, 708)
      if (x < 16 && x > -735 && z > 580 && z < 765) {
        const dLakeTrail = distToCurvedRoadSegment(x, z, 0, 640, -690, 708, (roadSeed + 911) | 0);
        bestMask = Math.max(bestMask, (1.0 - smoothstep(1.8, 3.8, dLakeTrail)) * 0.92);
      }
    }

    // 2. Inter-region road network linking macro-region villages/landmarks seamlessly
    const regionWorldSize = this.chunkSize * STRUCTURE_REGION_CHUNKS;
    const rx = Math.floor(x / regionWorldSize);
    const rz = Math.floor(z / regionWorldSize);

    for (let drz = -1; drz <= 1; drz++) {
      for (let drx = -1; drx <= 1; drx++) {
        const aRx = rx + drx;
        const aRz = rz + drz;
        const propA = this.structurePlanner.getRegionStructure(aRx, aRz);
        if (!propA) continue;

        for (let n = 0; n < ROAD_REGION_NEIGHBOR_OFFSETS.length; n++) {
          const off = ROAD_REGION_NEIGHBOR_OFFSETS[n];
          const bRx = aRx + off[0];
          const bRz = aRz + off[1];
          const propB = this.structurePlanner.getRegionStructure(bRx, bRz);
          if (!propB) continue;

          const pad = 11.0;
          const minRx = (propA.centerX < propB.centerX ? propA.centerX : propB.centerX) - pad;
          const maxRx = (propA.centerX > propB.centerX ? propA.centerX : propB.centerX) + pad;
          const minRz = (propA.centerZ < propB.centerZ ? propA.centerZ : propB.centerZ) - pad;
          const maxRz = (propA.centerZ > propB.centerZ ? propA.centerZ : propB.centerZ) + pad;
          if (x < minRx || x > maxRx || z < minRz || z > maxRz) continue;

          const edgeSeed = hash2DInt(aRx + bRx * 7, aRz + bRz * 13, roadSeed);
          const d = distToCurvedRoadSegment(
            x,
            z,
            propA.centerX,
            propA.centerZ,
            propB.centerX,
            propB.centerZ,
            edgeSeed
          );
          const m = 1.0 - smoothstep(1.3, 3.0, d);
          if (m > bestMask) bestMask = m;
        }
      }
    }

    // 3. Subtle wilderness mountain/valley footpath spine (only inland & outside lake)
    const lakeDist = Math.hypot(x - FOREST_LAKE_CENTER.x, z - FOREST_LAKE_CENTER.z);
    if (coastDist > 12.0 && lakeDist > FOREST_LAKE_RADIUS + 4.0 && dist > CAPITAL_RADIUS + 4.0) {
      const ridgeA = Math.abs(fbm2D(x * 0.014, z * 0.014, (this.seed + 5003) | 0, 2));
      const wildPath = (1.0 - smoothstep(0.020, 0.068, ridgeA)) * 0.85;
      if (wildPath > bestMask) bestMask = wildPath;
    }

    return clamp(bestMask, 0, 1);
  }

  public samplePathMask(x: number, z: number): number {
    return this.sampleRoadMask(x, z);
  }

  public getHeight(x: number, z: number): number {
    const rawH = this.sampleRawHeight(x, z);
    const cx = Math.floor(x / this.chunkSize);
    const cz = Math.floor(z / this.chunkSize);

    let blendedH = rawH;
    let strongestWeight = 0;

    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const prop = this.getChunkPropertySpec(cx + dx, cz + dz);
        if (!prop || !prop.flattenTerrain) continue;
        const pdx = x - prop.centerX;
        const pdz = z - prop.centerZ;
        const distSq = pdx * pdx + pdz * pdz;
        const outerR = prop.outerRadius;
        if (distSq >= outerR * outerR) continue;

        const dist = Math.sqrt(distSq);
        const w =
          dist <= prop.innerRadius
            ? 1.0
            : 1.0 - smoothstep(prop.innerRadius, outerR, dist);

        if (w > strongestWeight) {
          strongestWeight = w;
          blendedH = lerp(rawH, prop.padHeight, w);
        }
      }
    }

    return blendedH;
  }

  public sampleTerrainInto(x: number, z: number, out: TerrainSample): TerrainSample {
    const eps = 0.6;
    const h = this.getHeight(x, z);
    const hL = this.getHeight(x - eps, z);
    const hR = this.getHeight(x + eps, z);
    const hD = this.getHeight(x, z - eps);
    const hU = this.getHeight(x, z + eps);

    const inv2Eps = 1.0 / (2.0 * eps);
    const dhdx = (hR - hL) * inv2Eps;
    const dhdz = (hU - hD) * inv2Eps;

    const nxRaw = -dhdx;
    const nyRaw = 1.0;
    const nzRaw = -dhdz;
    const invLen = 1.0 / Math.sqrt(nxRaw * nxRaw + nyRaw * nyRaw + nzRaw * nzRaw);
    const normalX = nxRaw * invLen;
    const normalY = nyRaw * invLen;
    const normalZ = nzRaw * invLen;
    const slope = Math.sqrt(normalX * normalX + normalZ * normalZ);

    const biome = this.sampleBiomeWeightsInto(x, z, this.scratchWeights);
    const waterDepth = h < this.waterLevel ? this.waterLevel - h : 0;
    const isWater = waterDepth > 0;
    const isShallowWater = waterDepth > 0 && waterDepth <= SHALLOW_WATER_MAX_DEPTH;
    const isDeepWater = waterDepth > DEEP_WATER_MIN_DEPTH;
    const roadWeight = this.sampleRoadMask(x, z);

    const cx = Math.floor(x / this.chunkSize);
    const cz = Math.floor(z / this.chunkSize);
    let propertyId: string | null = null;
    let padBlend = 0;

    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const prop = this.getChunkPropertySpec(cx + dx, cz + dz);
        if (!prop) continue;
        const pdx = x - prop.centerX;
        const pdz = z - prop.centerZ;
        const distSq = pdx * pdx + pdz * pdz;
        const outerR = prop.outerRadius;
        if (distSq <= outerR * outerR) {
          const dist = Math.sqrt(distSq);
          if (dist <= prop.innerRadius + 1.2) {
            propertyId = prop.id;
          }
          if (prop.flattenTerrain) {
            const w =
              dist <= prop.innerRadius
                ? 1.0
                : 1.0 - smoothstep(prop.innerRadius, outerR, dist);
            if (w > padBlend) {
              padBlend = w;
            }
          }
        }
      }
    }

    let surfaceType: SurfaceType = 'grass';
    const insideCapitalCore =
      Math.abs(x) <= 560 && Math.abs(z) <= 560 && this.cityDistricts.isInsideCity(x, z, -4);
    if (isWater) {
      surfaceType = 'water';
    } else if (padBlend > 0.85) {
      surfaceType = 'stone';
    } else if (insideCapitalCore) {
      // Curated urban parks keep grass surfaces; streets/sidewalks/plazas are paved stone/asphalt
      if (this.cityDistricts.sampleParkWeight(x, z) > 0.35 || this.isCapitalZenPark(x, z)) {
        surfaceType = 'grass';
      } else if (roadWeight > 0.55) {
        surfaceType = 'dirt';
      } else {
        surfaceType = 'stone';
      }
    } else if (slope > 0.42) {
      surfaceType = 'stone';
    } else if (roadWeight > 0.42 && h > this.waterLevel + 0.18) {
      surfaceType = 'dirt';
    }

    const hydroOut = this.hydrology.sampleHydrologyInto(x, z, this.terrainHydroScratch);

    out.height = h;
    out.waterDepth = waterDepth;
    out.isShallowWater = isShallowWater;
    out.isDeepWater = isDeepWater;
    out.normal.x = normalX;
    out.normal.y = normalY;
    out.normal.z = normalZ;
    out.normalX = normalX;
    out.normalY = normalY;
    out.normalZ = normalZ;
    out.slope = slope;
    out.biome = biome;
    out.isWater = isWater;
    out.surfaceType = surfaceType;
    out.roadWeight = roadWeight;
    out.roadMask = roadWeight;
    out.propertyId = propertyId;
    out.padBlend = padBlend;
    out.waterKind = isWater
      ? hydroOut.kind !== 'none'
        ? hydroOut.kind
        : isDeepWater
          ? 'ocean'
          : 'river_shallow'
      : 'none';
    out.isNavigableDeep = isWater && (isDeepWater || hydroOut.isNavigableDeep);
    return out;
  }

  public sampleTerrain(x: number, z: number, out?: TerrainSample): TerrainSample {
    return this.sampleTerrainInto(x, z, out ?? createTerrainSample());
  }
}
