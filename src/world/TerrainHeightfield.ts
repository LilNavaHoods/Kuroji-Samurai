import {
  BiomeId,
  BiomeWeights,
  createBiomeWeights,
  evaluateBiomeWeightsInto,
  sampleHumidity,
  sampleTemperature,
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

export {
  ALL_STRUCTURE_ARCHETYPES,
  STRUCTURE_REGION_CHUNKS,
  StructurePlanner,
  type PropertyPlacementSpec,
  type PropertyType,
  type StructureArchetypeId,
};

export const OPEN_WORLD_CHUNK_SIZE = 48;
export const OPEN_WORLD_WATER_LEVEL = -1.25;
export const SHALLOW_WATER_MAX_DEPTH = 0.75;
export const DEEP_WATER_MIN_DEPTH = 1.2;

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
  };
}

// Minecraft 1.18+-inspired deterministic spline tables (zero runtime allocations)
// Continentalness: ~80-85%+ continuous firm land; only continentalness < -0.58 sinks into deep basins/coasts
const CONTINENTAL_X: readonly number[] = [-1.0, -0.78, -0.60, -0.56, -0.44, -0.15, 0.20, 0.55, 1.0];
const CONTINENTAL_Y: readonly number[] = [-3.15, -2.75, -1.72, -1.02, -0.22, 1.15, 2.75, 5.10, 7.65];

// Erosion amplitude spline: high erosion -> wide smooth plains; low erosion -> expressive hills/cliffs
const EROSION_AMP_X: readonly number[] = [-1.0, -0.52, -0.10, 0.28, 0.68, 1.0];
const EROSION_AMP_Y: readonly number[] = [1.32, 1.04, 0.64, 0.32, 0.16, 0.10];

// Erosion elevation lift spline: low erosion builds upland terraces, high erosion settles into broad plains
const EROSION_LIFT_X: readonly number[] = [-1.0, -0.45, 0.0, 0.45, 1.0];
const EROSION_LIFT_Y: readonly number[] = [2.45, 1.35, 0.28, -0.32, -0.50];

// Static neighbor offsets for O(1) inter-region road network (zero per-call array allocations)
const ROAD_REGION_NEIGHBOR_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [0, 1],
];

/**
 * Evaluates distance from (px, pz) to a smoothly noise-warped segment (ax, az) -> (bx, bz).
 * Produces organic meandering trails that stay 100% deterministic & continuous across chunk seams.
 */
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
    const dx0 = px - ax;
    const dz0 = pz - az;
    return Math.sqrt(dx0 * dx0 + dz0 * dz0);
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
  const dx = px - cx;
  const dz = pz - cz;
  return Math.sqrt(dx * dx + dz * dz);
}

/**
 * Deterministic Minecraft 1.18+-style multi-noise continuous continent heightfield:
 * - 4 independent seed-derived channels:
 *   1. `continentalness` (~625m scale, spline-mapped so 80-85%+ is continuous firm land; deep basins only where < -0.58)
 *   2. `erosion` (~320m scale, smooth broad plains vs. dramatic highlands/cliffs)
 *   3. `peaksValleys` (FBM + softened ridge noise, natural plateaus, ridges & valleys without artificial cones)
 *   4. `riverNoise` (domain-warped inverted ridge `1 - |noise|`, continuous 6-14m wide shallow wadeable rivers 0.15-0.55m deep)
 * - Strictly O(1) zero-allocation math hot-path with analytical central-difference normals (0.000 chunk seam discontinuity).
 */
export class TerrainHeightfield {
  public readonly seedInput: string;
  public readonly seed: number;
  public readonly chunkSize: number;
  public readonly waterLevel: number;

  // Deterministic per-channel seeds & domain offsets derived from WorldSeed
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

  public readonly structurePlanner: StructurePlanner;
  private readonly scratchWeights: BiomeWeights = createBiomeWeights();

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

    this.structurePlanner = new StructurePlanner(this);
  }

  /**
   * Channel 1: Continentalness in [-1, 1] (~625m wavelength).
   * Values >= -0.58 form the continuous continent (~85-90%); values < -0.58 form deep lakes/coasts.
   */
  public sampleContinentalness(x: number, z: number): number {
    const raw = fbm2D(
      x * 0.0017 + this.contOffX,
      z * 0.0017 + this.contOffZ,
      this.seedContinental,
      3,
      2.0,
      0.5
    );
    // Broad connected landmass (~80-88% dry land + shallow rivers; deep lakes where < -0.58)
    return clamp(raw * 1.78 + 0.03, -1, 1);
  }

  /**
   * Channel 2: Erosion in [-1, 1] (~320m wavelength).
   * High erosion -> broad smooth plains; low erosion -> hills, cliffs & ridges.
   */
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

  /**
   * Channel 4: Domain-warped inverted ridge river signal in [0, 1].
   * Approaches 1.0 along continuous winding river centerlines across the continent.
   */
  public sampleRiverRidge(x: number, z: number): number {
    const warpX = fbm2D(x * 0.0044 + 19.4, z * 0.0044 - 11.7, this.seedRiverWarpA, 2, 2.0, 0.5) * 32.0;
    const warpZ = fbm2D(x * 0.0044 - 27.1, z * 0.0044 + 23.3, this.seedRiverWarpB, 2, 2.0, 0.5) * 32.0;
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
   * Zero-allocation smooth biome blend weights at world (x, z), written into `out`.
   * Returns the dominant `BiomeId`.
   */
  public sampleBiomeWeightsInto(x: number, z: number, out: BiomeWeights): BiomeId {
    const continentalness = this.sampleContinentalness(x, z);
    const erosion = this.sampleErosion(x, z);
    const riverRidge = this.sampleRiverRidge(x, z);
    const riverInfluence =
      smoothstep(0.86, 0.97, riverRidge) *
      smoothstep(-0.62, -0.45, continentalness) *
      (1.0 - smoothstep(0.62, 0.88, continentalness));
    const temperature = sampleTemperature(x, z, this.seed);
    const humidity = sampleHumidity(x, z, this.seed);
    return evaluateBiomeWeightsInto(temperature, humidity, continentalness, erosion, riverInfluence, out);
  }

  /**
   * Samples raw natural terrain height before property pad flattening (O(1), zero allocations).
   */
  public sampleRawHeight(x: number, z: number): number {
    // 1. Continentalness spline (broad continuous continent + rare deep coastal lakes)
    const continentalness = this.sampleContinentalness(x, z);
    const continentalBase = evaluateSpline(continentalness, CONTINENTAL_X, CONTINENTAL_Y);

    // 2. Erosion splines (broad plains vs. rugged highlands)
    const erosion = this.sampleErosion(x, z);
    const erosionAmp = evaluateSpline(erosion, EROSION_AMP_X, EROSION_AMP_Y);
    const erosionLift = evaluateSpline(erosion, EROSION_LIFT_X, EROSION_LIFT_Y);

    // 3. Peaks & Valleys (FBM + softened ridge noise -> organic plateaus, hills, valleys)
    const pvFbm = fbm2D(x * 0.0080 + 5.2, z * 0.0080 - 3.9, this.seedPeaksFbm, 3, 2.04, 0.5);
    const pvRidgeRaw = ridgeNoise2D(x * 0.0066 - 8.4, z * 0.0066 + 6.1, this.seedPeaksRidge, 3, 2.08, 0.5);
    // Soften ridge peaks into terraced crests so hills look organic rather than pointed cones
    const pvRidge = pvRidgeRaw * (0.68 + 0.32 * (1.0 - pvRidgeRaw));
    const midDetail = fbm2D(x * 0.023, z * 0.023, this.seedMidDetail, 2, 2.05, 0.46);

    const landMask = smoothstep(-0.60, -0.42, continentalness);
    const highlandBoost = smoothstep(0.18, 0.72, continentalness) * (1.0 - smoothstep(-0.25, 0.45, erosion));

    const pvOffset =
      (pvFbm * 2.05 + (pvRidge - 0.36) * 3.15) * erosionAmp +
      erosionLift * (0.45 + 0.55 * smoothstep(-0.35, 0.25, continentalness)) +
      pvRidge * 2.35 * highlandBoost +
      midDetail * (0.16 + 0.34 * erosionAmp);

    let h = continentalBase + pvOffset * landMask;

    // Prevent dry continental troughs from accidentally sinking below waterLevel outside deep basins
    // (deep water ONLY occurs where continentalness < -0.58; rivers are carved explicitly next)
    const dryContinentLock = smoothstep(-0.56, -0.42, continentalness);
    if (dryContinentLock > 0) {
      const minDryH = this.waterLevel + 0.22;
      if (h < minDryH) {
        h = lerp(h, minDryH, dryContinentLock);
      }
    }

    // 4. Sinuous shallow continental rivers (6m-14m wide, depth 0.15m-0.55m, 100% wadeable)
    const riverRidge = this.sampleRiverRidge(x, z);
    const riverContinentMask =
      smoothstep(-0.60, -0.46, continentalness) * (1.0 - smoothstep(0.66, 0.90, continentalness));

    if (riverContinentMask > 0.001 && riverRidge > 0.78) {
      // Gently vary river width between 6m and 14m across the continent
      const widthNoise = valueNoise2D(x * 0.009, z * 0.009, this.seedRiverWidth);
      const riverEdge = 0.936 + widthNoise * 0.014; // ~0.922..0.950 -> 6m..14m wide channels
      const riverBank = smoothstep(0.79, riverEdge + 0.008, riverRidge);
      const riverChannel = smoothstep(riverEdge, 0.994, riverRidge);

      // Gentle floodplain / bank slope down toward waterLevel so riverbanks are smooth and walkable
      if (riverBank > 0) {
        const bankTarget = Math.min(h, this.waterLevel + 0.48);
        h = lerp(h, bankTarget, riverBank * riverContinentMask * 0.86);
      }

      // Shallow riverbed strictly in [0.18m, 0.52m] below waterLevel (never deep pits)
      if (riverChannel > 0) {
        const depthNoise = 0.5 + 0.5 * valueNoise2D(x * 0.014, z * 0.014, this.seedRiverDepth);
        const targetBedY = this.waterLevel - (0.18 + depthNoise * 0.34);
        h = lerp(h, targetBedY, riverChannel * riverContinentMask);
      }
    }

    // Gentle spawn clearing around (0, 2) so ANY WorldSeed spawns player on scenic, firm, dry ground
    const sdx = x;
    const sdz = z - 2.0;
    const spawnDistSq = sdx * sdx + sdz * sdz;
    if (spawnDistSq < 400) {
      const spawnDist = Math.sqrt(spawnDistSq);
      const originBlend = 1.0 - smoothstep(6.0, 20.0, spawnDist);
      const minSafeH = this.waterLevel + 1.65;
      const safeOriginH = clamp(h, minSafeH, 2.55);
      h = lerp(h, safeOriginH, originBlend);
    }

    return h;
  }

  /**
   * Returns a guaranteed dry, gentle spawn coordinate for the active WorldSeed.
   */
  public getSafeSpawnPoint(): { x: number; y: number; z: number } {
    const x = 0;
    const z = 2.0;
    const y = this.getHeight(x, z);
    return { x, y, z };
  }

  /**
   * Returns the deterministic macro-region structure spec for a 48×48 m chunk via `StructurePlanner`,
   * or `null` if the chunk is pure wilderness (~88%+ of chunks).
   */
  public getChunkPropertySpec(chunkX: number, chunkZ: number): PropertyPlacementSpec | null {
    return this.structurePlanner.getChunkStructure(chunkX, chunkZ);
  }

  /**
   * Evaluates the continuous procedural road/trail mask in [0, 1] (O(1), zero allocations).
   */
  public sampleRoadMask(x: number, z: number): number {
    let bestMask = 0;
    const roadSeed = (this.seed + 14821) | 0;

    // 1. Starter trail from spawn (0, 2) straight into starter landmark entrance
    const starterProp = this.getChunkPropertySpec(0, 0);
    if (starterProp && Math.abs(x - 6) < 28 && Math.abs(z + 5) < 28) {
      const gateX = starterProp.centerX;
      const gateZ = starterProp.centerZ + (starterProp.innerRadius - 0.8);
      const dSpawn = distToCurvedRoadSegment(x, z, 0, 2.0, gateX, gateZ, roadSeed);
      const mSpawn = 1.0 - smoothstep(1.35, 3.1, dSpawn);
      if (mSpawn > bestMask) bestMask = mSpawn;
    }

    // 2. Inter-region road network linking macro-region landmarks seamlessly across chunk borders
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

    // 3. Subtle wilderness mountain/valley footpath spine
    const ridgeA = Math.abs(fbm2D(x * 0.014, z * 0.014, (this.seed + 5003) | 0, 2));
    const wildPath = (1.0 - smoothstep(0.020, 0.068, ridgeA)) * 0.85;
    if (wildPath > bestMask) bestMask = wildPath;

    return clamp(bestMask, 0, 1);
  }

  /**
   * Backward-compatible alias for `sampleRoadMask`.
   */
  public samplePathMask(x: number, z: number): number {
    return this.sampleRoadMask(x, z);
  }

  /**
   * Computes final terrain height at (x, z) including smoothstep-blended property flattening pads.
   * Strictly a pure O(1) function of world (x, z) so adjacent chunks share identical edge vertices!
   */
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

  /**
   * Zero-allocation O(1) terrain sample writer. Populates `out` with height, waterDepth,
   * shallow/deep water flags, unit surface normal (continuous across chunk boundaries),
   * slope, biome, surfaceType, roadWeight/roadMask, propertyId, and padBlend.
   */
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
    if (isWater) {
      surfaceType = 'water';
    } else if (padBlend > 0.85) {
      surfaceType = 'stone';
    } else if (slope > 0.42) {
      surfaceType = 'stone';
    } else if (roadWeight > 0.42 && h > this.waterLevel + 0.18) {
      surfaceType = 'dirt';
    }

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
    return out;
  }

  /**
   * Complete deterministic O(1) terrain sample. Pass a reusable `out` object in hot loops
   * for strictly zero heap allocations.
   */
  public sampleTerrain(x: number, z: number, out?: TerrainSample): TerrainSample {
    return this.sampleTerrainInto(x, z, out ?? createTerrainSample());
  }
}
