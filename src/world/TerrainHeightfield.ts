import { BIOME_DEFINITIONS, BiomeId, sampleBiomeClimate } from './BiomeSystem';
import {
  DEFAULT_WORLD_SEED,
  clamp,
  fbm2D,
  hash2D,
  hash2DInt,
  lerp,
  parseWorldSeed,
  ridgeNoise2D,
  smoothstep,
} from './WorldSeed';

export const OPEN_WORLD_CHUNK_SIZE = 48;
export const OPEN_WORLD_WATER_LEVEL = -1.25;

export type SurfaceType = 'grass' | 'stone' | 'wood' | 'water' | 'dirt';
export type PropertyType = 'Santuário' | 'Casa de Chá' | 'Fazenda Noturna' | 'Posto de Guarda';

export interface PropertyPlacementSpec {
  id: string;
  chunkX: number;
  chunkZ: number;
  name: string;
  type: PropertyType;
  faction: string;
  biome: BiomeId;
  centerX: number;
  centerZ: number;
  padHeight: number;
  innerRadius: number;
  outerRadius: number;
  rotationY: number;
}

export interface TerrainSample {
  height: number;
  normalX: number;
  normalY: number;
  normalZ: number;
  /** 0 = completely flat, 1 = vertical cliff (`sqrt(nx^2 + nz^2)`). */
  slope: number;
  biome: BiomeId;
  isWater: boolean;
  surfaceType: SurfaceType;
  propertyId: string | null;
  /** 1 inside a flattened property courtyard, 0 in untouched wild terrain. */
  padBlend: number;
}

const PROPERTY_PREFIXES: Readonly<Record<PropertyType, readonly string[]>> = {
  Santuário: ['Santuário', 'Templo', 'Altar', 'Pavilhão'],
  'Casa de Chá': ['Casa de Chá', 'Estalagem', 'Refúgio', 'Pousada'],
  'Fazenda Noturna': ['Fazenda', 'Quinta', 'Horta', 'Solar'],
  'Posto de Guarda': ['Posto', 'Torre', 'Guarita', 'Bastião'],
};

const PROPERTY_SUFFIXES: readonly string[] = [
  'da Névoa',
  'de Kuroji',
  'do Pinheiro Negro',
  'da Lua Fria',
  'das Lanternas',
  'do Bambuzal',
  'do Vale Silencioso',
  'do Rio Sombrio',
  'da Pedra Antiga',
  'do Crepúsculo',
  'do Vento Norte',
  'da Garça Branca',
];

const PROPERTY_FACTIONS: Readonly<Record<PropertyType, string>> = {
  Santuário: 'Ordem da Névoa',
  'Casa de Chá': 'Clã dos Viajantes',
  'Fazenda Noturna': 'Comunidade do Vale',
  'Posto de Guarda': 'Vigia de Kuroji',
};

function selectPropertyType(biome: BiomeId, roll: number): PropertyType {
  if (biome === 'highland_shrine') {
    return roll < 0.62 ? 'Santuário' : 'Posto de Guarda';
  }
  if (biome === 'settlement_plains') {
    if (roll < 0.44) return 'Casa de Chá';
    if (roll < 0.78) return 'Fazenda Noturna';
    return 'Posto de Guarda';
  }
  if (biome === 'misty_valley') {
    return roll < 0.55 ? 'Casa de Chá' : 'Santuário';
  }
  // bamboo_forest
  if (roll < 0.40) return 'Santuário';
  if (roll < 0.76) return 'Fazenda Noturna';
  return 'Casa de Chá';
}

/**
 * Deterministic multi-octave open-world terrain heightfield with:
 * - Natural rolling hills, terraced mountain ridges, and flooded misty valleys
 * - Deterministic procedural property/estate lots per 48×48 m chunk
 * - Smoothstep-blended flattening pads so every house, courtyard, fence, and lantern sits grounded
 *   without floating or clipping into hillsides.
 */
export class TerrainHeightfield {
  public readonly seedInput: string;
  public readonly seed: number;
  public readonly chunkSize: number;
  public readonly waterLevel: number;

  private readonly propertyCache = new Map<string, PropertyPlacementSpec | null>();

  constructor(
    seedInput: string | number = DEFAULT_WORLD_SEED,
    chunkSize = OPEN_WORLD_CHUNK_SIZE,
    waterLevel = OPEN_WORLD_WATER_LEVEL
  ) {
    this.seedInput = String(seedInput);
    this.seed = parseWorldSeed(seedInput);
    this.chunkSize = chunkSize;
    this.waterLevel = waterLevel;
  }

  /**
   * Samples raw natural terrain height before property pad flattening.
   */
  public sampleRawHeight(x: number, z: number): number {
    const climate = sampleBiomeClimate(x, z, this.seed);

    // Broad rolling hills & valleys
    const macroHills = fbm2D(x * 0.0085, z * 0.0085, (this.seed + 71) | 0, 4, 2.04, 0.5);
    // Medium terrain undulations
    const midDetail = fbm2D(x * 0.026, z * 0.026, (this.seed + 919) | 0, 3, 2.1, 0.45);
    // Crisp highland ridge spines
    const ridges = ridgeNoise2D(x * 0.011, z * 0.011, (this.seed + 2411) | 0, 3);

    const highlandWeight = smoothstep(0.12, 0.55, climate.elevationMacro);
    const valleyWeight = smoothstep(-0.08, -0.45, climate.elevationMacro);

    let h =
      climate.elevationMacro * 5.2 +
      macroHills * 3.1 +
      midDetail * 0.68 +
      ridges * 4.4 * highlandWeight -
      valleyWeight * 2.8;

    // Gentle spawn clearing near origin (0, 0) so the player always starts on dry, scenic ground
    const originDist = Math.hypot(x, z);
    if (originDist < 20) {
      const originBlend = 1 - smoothstep(6, 20, originDist);
      const safeOriginH = clamp(h, 0.35, 2.6);
      h = lerp(h, safeOriginH, originBlend);
    }

    return h;
  }

  /**
   * Returns the deterministic procedural property placement spec for a 48×48 m chunk, or `null`
   * if the chunk is pure wilderness. Cached in O(1) for fast heightfield queries.
   */
  public getChunkPropertySpec(chunkX: number, chunkZ: number): PropertyPlacementSpec | null {
    const key = `${chunkX},${chunkZ}`;
    if (this.propertyCache.has(key)) {
      return this.propertyCache.get(key) ?? null;
    }

    const isSpawnChunk = chunkX === 0 && chunkZ === 0;
    const roll = hash2D(chunkX, chunkZ, (this.seed + 6131) | 0);

    // Pick a candidate lot center comfortably inside chunk interior so pad outerRadius stays bounded
    const margin = 13.5;
    const span = this.chunkSize - margin * 2;
    const rx = hash2D(chunkX, chunkZ, (this.seed + 7321) | 0);
    const rz = hash2D(chunkX, chunkZ, (this.seed + 8539) | 0);

    let centerX = chunkX * this.chunkSize + margin + rx * span;
    let centerZ = chunkZ * this.chunkSize + margin + rz * span;

    // On chunk (0,0), place the flagship starter estate in clear view ahead of the spawn point (0, 2)
    if (isSpawnChunk) {
      centerX = 11.5;
      centerZ = -13.5;
    }

    const climate = sampleBiomeClimate(centerX, centerZ, this.seed);
    const biomeDef = BIOME_DEFINITIONS[climate.biome];

    if (!isSpawnChunk && roll > biomeDef.propertyChance) {
      this.propertyCache.set(key, null);
      return null;
    }

    const rawCenterHeight = this.sampleRawHeight(centerX, centerZ);
    // Avoid spawning estates deep underwater (except spawn chunk which elevates gently)
    if (!isSpawnChunk && rawCenterHeight < this.waterLevel - 0.15) {
      this.propertyCache.set(key, null);
      return null;
    }

    const typeRoll = hash2D(chunkX, chunkZ, (this.seed + 9103) | 0);
    const type: PropertyType = isSpawnChunk
      ? typeRoll < 0.5
        ? 'Santuário'
        : 'Casa de Chá'
      : selectPropertyType(climate.biome, typeRoll);

    const nameHash = hash2DInt(chunkX, chunkZ, (this.seed + 10477) | 0);
    const prefixes = PROPERTY_PREFIXES[type];
    const prefix = prefixes[nameHash % prefixes.length];
    const suffix = PROPERTY_SUFFIXES[(nameHash >>> 5) % PROPERTY_SUFFIXES.length];
    const name = `${prefix} ${suffix}`;

    const innerRadius =
      type === 'Santuário'
        ? 9.5
        : type === 'Fazenda Noturna'
          ? 10.2
          : type === 'Posto de Guarda'
            ? 8.2
            : 9.0;
    const outerRadius = innerRadius + 6.5;

    // Snap pad height slightly above water level so every courtyard is dry and accessible
    const padHeight = Math.max(this.waterLevel + 0.95, rawCenterHeight + 0.25);

    // Subtle cardinal orientation (0, 90, 180, 270 deg) for authentic architectural alignment
    const rotQuarter = isSpawnChunk ? 0 : (nameHash >>> 11) & 3;
    const rotationY = rotQuarter * (Math.PI * 0.5);

    const spec: PropertyPlacementSpec = {
      id: `prop_${chunkX}_${chunkZ}`,
      chunkX,
      chunkZ,
      name,
      type,
      faction: PROPERTY_FACTIONS[type],
      biome: climate.biome,
      centerX,
      centerZ,
      padHeight,
      innerRadius,
      outerRadius,
      rotationY,
    };

    // Guard cache growth on extremely long sessions
    if (this.propertyCache.size > 4096) {
      this.propertyCache.clear();
    }
    this.propertyCache.set(key, spec);
    return spec;
  }

  /**
   * Computes final terrain height at (x, z) including smoothstep-blended property flattening pads.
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
        if (!prop) continue;
        const dist = Math.hypot(x - prop.centerX, z - prop.centerZ);
        if (dist >= prop.outerRadius) continue;

        const w =
          dist <= prop.innerRadius
            ? 1.0
            : 1.0 - smoothstep(prop.innerRadius, prop.outerRadius, dist);

        if (w > strongestWeight) {
          strongestWeight = w;
          blendedH = lerp(rawH, prop.padHeight, w);
        }
      }
    }

    return blendedH;
  }

  /**
   * Evaluates meandering dirt trails in [0, 1] connecting valley ridges & estates.
   */
  public samplePathMask(x: number, z: number): number {
    const ridgeA = Math.abs(fbm2D(x * 0.014, z * 0.014, (this.seed + 5003) | 0, 2));
    return 1.0 - smoothstep(0.025, 0.085, ridgeA);
  }

  /**
   * Complete deterministic terrain sample including surface normal, slope, biome, water,
   * surface classification, and active property lot ID.
   */
  public sampleTerrain(x: number, z: number): TerrainSample {
    const eps = 0.6;
    const h = this.getHeight(x, z);
    const hL = this.getHeight(x - eps, z);
    const hR = this.getHeight(x + eps, z);
    const hD = this.getHeight(x, z - eps);
    const hU = this.getHeight(x, z + eps);

    const dhdx = (hR - hL) / (2 * eps);
    const dhdz = (hU - hD) / (2 * eps);

    const nxRaw = -dhdx;
    const nyRaw = 1.0;
    const nzRaw = -dhdz;
    const invLen = 1.0 / Math.hypot(nxRaw, nyRaw, nzRaw);
    const normalX = nxRaw * invLen;
    const normalY = nyRaw * invLen;
    const normalZ = nzRaw * invLen;
    const slope = Math.hypot(normalX, normalZ);

    const climate = sampleBiomeClimate(x, z, this.seed);
    const isWater = h <= this.waterLevel;

    // Check active property pad membership
    const cx = Math.floor(x / this.chunkSize);
    const cz = Math.floor(z / this.chunkSize);
    let propertyId: string | null = null;
    let padBlend = 0;

    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const prop = this.getChunkPropertySpec(cx + dx, cz + dz);
        if (!prop) continue;
        const dist = Math.hypot(x - prop.centerX, z - prop.centerZ);
        if (dist <= prop.outerRadius) {
          const w =
            dist <= prop.innerRadius
              ? 1.0
              : 1.0 - smoothstep(prop.innerRadius, prop.outerRadius, dist);
          if (w > padBlend) {
            padBlend = w;
            if (dist <= prop.innerRadius + 1.2) {
              propertyId = prop.id;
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
    } else if (this.samplePathMask(x, z) > 0.45 && h > this.waterLevel + 0.25) {
      surfaceType = 'dirt';
    }

    return {
      height: h,
      normalX,
      normalY,
      normalZ,
      slope,
      biome: climate.biome,
      isWater,
      surfaceType,
      propertyId,
      padBlend,
    };
  }
}
