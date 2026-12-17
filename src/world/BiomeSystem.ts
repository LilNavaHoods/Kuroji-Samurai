import { clamp, fbm2D } from './WorldSeed';

export type BiomeId =
  | 'moonlit_plains'
  | 'shadow_forest'
  | 'highland_cliffs'
  | 'misty_wetlands';

export const ALL_BIOME_IDS: readonly BiomeId[] = [
  'moonlit_plains',
  'shadow_forest',
  'highland_cliffs',
  'misty_wetlands',
];

export interface BiomeDefinition {
  id: BiomeId;
  displayName: string;
  minimapChar: string;
  /** Nocturnal ground albedo RGB (0..1) for vertex-colored terrain mesh. */
  groundColor: readonly [number, number, number];
  /** Steep rock / cliff albedo RGB (0..1). */
  slopeRockColor: readonly [number, number, number];
  /** Layer-2 overlapping grass `I` palette (nocturnal moss -> tip). */
  grassBaseHex: number;
  grassTipHex: number;
  /** Layer-2 overlapping canopy palette. */
  canopyBaseHex: number;
  canopyTipHex: number;
  /** Procedural spawn densities per 48x48 m chunk. */
  treeCount: number;
  rockCount: number;
  grassTuftCount: number;
  propertyChance: number;
  /** Vertical trunk scale bias for biome identity (e.g. tall slender trunks in shadow_forest). */
  trunkHeightScale: number;
  /** Rock outcrop scale bias (e.g. craggy cliffs in highland_cliffs). */
  rockScaleBias: number;
}

export const BIOME_DEFINITIONS: Readonly<Record<BiomeId, BiomeDefinition>> = {
  moonlit_plains: {
    id: 'moonlit_plains',
    displayName: 'Planícies Sob a Lua',
    minimapChar: '.',
    groundColor: [0.15, 0.24, 0.19],
    slopeRockColor: [0.28, 0.34, 0.40],
    grassBaseHex: 0x162b20,
    grassTipHex: 0x628e64,
    canopyBaseHex: 0x0f2e28,
    canopyTipHex: 0x356c5c,
    treeCount: 9,
    rockCount: 9,
    grassTuftCount: 720,
    propertyChance: 0.72,
    trunkHeightScale: 0.92,
    rockScaleBias: 0.85,
  },
  shadow_forest: {
    id: 'shadow_forest',
    displayName: 'Floresta das Sombras',
    minimapChar: 'f',
    groundColor: [0.11, 0.20, 0.18],
    slopeRockColor: [0.22, 0.31, 0.34],
    grassBaseHex: 0x11241e,
    grassTipHex: 0x4a7a62,
    canopyBaseHex: 0x0c2828,
    canopyTipHex: 0x2c645c,
    treeCount: 30,
    rockCount: 15,
    grassTuftCount: 560,
    propertyChance: 0.46,
    trunkHeightScale: 1.32,
    rockScaleBias: 1.0,
  },
  highland_cliffs: {
    id: 'highland_cliffs',
    displayName: 'Penhascos Altos',
    minimapChar: '^',
    groundColor: [0.20, 0.24, 0.31],
    slopeRockColor: [0.36, 0.43, 0.52],
    grassBaseHex: 0x192830,
    grassTipHex: 0x567888,
    canopyBaseHex: 0x102a34,
    canopyTipHex: 0x39687a,
    treeCount: 8,
    rockCount: 24,
    grassTuftCount: 320,
    propertyChance: 0.58,
    trunkHeightScale: 0.85,
    rockScaleBias: 1.42,
  },
  misty_wetlands: {
    id: 'misty_wetlands',
    displayName: 'Várzeas Nebulosas',
    minimapChar: ',',
    groundColor: [0.11, 0.21, 0.25],
    slopeRockColor: [0.23, 0.32, 0.39],
    grassBaseHex: 0x10282c,
    grassTipHex: 0x488284,
    canopyBaseHex: 0x0c2830,
    canopyTipHex: 0x2f6470,
    treeCount: 13,
    rockCount: 12,
    grassTuftCount: 540,
    propertyChance: 0.42,
    trunkHeightScale: 1.04,
    rockScaleBias: 0.92,
  },
};

export interface BiomeWeights {
  moonlit_plains: number;
  shadow_forest: number;
  highland_cliffs: number;
  misty_wetlands: number;
}

export interface BiomeClimateSample {
  temperature: number;
  humidity: number;
  continentalness: number;
  erosion: number;
  riverInfluence: number;
  biome: BiomeId;
  weights: BiomeWeights;
}

export function createBiomeWeights(): BiomeWeights {
  return {
    moonlit_plains: 1,
    shadow_forest: 0,
    highland_cliffs: 0,
    misty_wetlands: 0,
  };
}

/**
 * Zero-allocation continuous biome weight evaluator using temperature, humidity,
 * continentalness, erosion (all in [-1, 1]) and optional riverInfluence (in [0, 1]).
 * Writes normalized smooth weights (summing to 1) into `out` and returns the dominant `BiomeId`.
 */
export function evaluateBiomeWeightsInto(
  temperature: number,
  humidity: number,
  continentalness: number,
  erosion: number,
  riverInfluence: number,
  out: BiomeWeights
): BiomeId {
  // Continuous affinity scores per biome:
  // 1. highland_cliffs: elevated continentalness and/or low erosion (rugged hills & cliff plateaus)
  const cliffScore =
    (continentalness - 0.16) * 1.45 +
    (-erosion - 0.12) * 1.15 -
    riverInfluence * 0.95 -
    0.18;

  // 2. misty_wetlands: low basins, winding river floodplains, or humid flat lowlands
  const wetlandScore =
    riverInfluence * 1.75 +
    (-continentalness - 0.18) * 1.15 +
    (humidity - 0.18) * 0.82 +
    erosion * 0.35 -
    Math.max(0, continentalness - 0.25) * 1.1 -
    0.26;

  // 3. shadow_forest: lush humid & cool-to-mild continental woodlands
  const forestScore =
    (humidity + 0.06) * 1.38 +
    (0.28 - temperature) * 0.62 -
    Math.abs(continentalness - 0.08) * 0.45 -
    riverInfluence * 0.48 -
    0.12;

  // 4. moonlit_plains: broad open meadows with moderate/high erosion and drier/warmer air
  const plainsScore =
    (erosion + 0.18) * 0.72 +
    (0.14 - humidity) * 1.05 +
    (temperature + 0.12) * 0.42 -
    Math.max(0, continentalness - 0.35) * 0.95 -
    riverInfluence * 0.55;

  // Softmax kernel with sharpness k = 6.2 -> crisp pure interiors + smooth 15-30m border blending
  const k = 6.2;
  const maxS = Math.max(cliffScore, wetlandScore, forestScore, plainsScore);
  const wPlains = Math.exp((plainsScore - maxS) * k);
  const wForest = Math.exp((forestScore - maxS) * k);
  const wCliffs = Math.exp((cliffScore - maxS) * k);
  const wWetlands = Math.exp((wetlandScore - maxS) * k);
  const invSum = 1.0 / (wPlains + wForest + wCliffs + wWetlands);

  out.moonlit_plains = wPlains * invSum;
  out.shadow_forest = wForest * invSum;
  out.highland_cliffs = wCliffs * invSum;
  out.misty_wetlands = wWetlands * invSum;

  let dominant: BiomeId = 'moonlit_plains';
  let bestW = out.moonlit_plains;
  if (out.shadow_forest > bestW) {
    bestW = out.shadow_forest;
    dominant = 'shadow_forest';
  }
  if (out.highland_cliffs > bestW) {
    bestW = out.highland_cliffs;
    dominant = 'highland_cliffs';
  }
  if (out.misty_wetlands > bestW) {
    dominant = 'misty_wetlands';
  }
  return dominant;
}

const _classifyScratch: BiomeWeights = createBiomeWeights();

/**
 * Pure biome classifier driven by temperature, humidity, continentalness, erosion (all in [-1, 1])
 * and optional riverInfluence (in [0, 1]).
 */
export function classifyBiome(
  temperature: number,
  humidity: number,
  continentalness: number,
  erosion = 0,
  riverInfluence = 0
): BiomeId {
  return evaluateBiomeWeightsInto(
    temperature,
    humidity,
    continentalness,
    erosion,
    riverInfluence,
    _classifyScratch
  );
}

/**
 * Samples deterministic temperature and humidity fields in [-1, 1] at world (x, z).
 */
export function sampleTemperature(x: number, z: number, seed: number): number {
  const raw = fbm2D(x * 0.0024 - 23.7, z * 0.0024 + 14.9, (seed + 3547) | 0, 2, 2.0, 0.5);
  return clamp(raw * 1.65, -1, 1);
}

export function sampleHumidity(x: number, z: number, seed: number): number {
  const raw = fbm2D(x * 0.0026 + 17.3, z * 0.0026 - 9.1, (seed + 1871) | 0, 3, 2.0, 0.5);
  return clamp(raw * 1.65, -1, 1);
}

/**
 * Convenience climate sampler (primarily for tooling/tests); TerrainHeightfield uses the
 * zero-allocation channel evaluator directly in its hot path.
 */
export function sampleBiomeClimate(
  x: number,
  z: number,
  seed: number,
  continentalness?: number,
  erosion?: number,
  riverInfluence = 0
): BiomeClimateSample {
  const temperature = sampleTemperature(x, z, seed);
  const humidity = sampleHumidity(x, z, seed);
  const c =
    continentalness ??
    clamp(fbm2D(x * 0.0016 + 7.1, z * 0.0016 - 4.3, (seed + 409) | 0, 3, 2.0, 0.5) * 1.65, -1, 1);
  const e =
    erosion ??
    clamp(fbm2D(x * 0.0031 - 13.4, z * 0.0031 + 11.2, (seed + 1291) | 0, 3, 2.02, 0.5) * 1.65, -1, 1);
  const weights = createBiomeWeights();
  const biome = evaluateBiomeWeightsInto(temperature, humidity, c, e, riverInfluence, weights);

  return {
    temperature,
    humidity,
    continentalness: c,
    erosion: e,
    riverInfluence,
    biome,
    weights,
  };
}

export function getBiomeDefinition(biome: BiomeId): BiomeDefinition {
  return BIOME_DEFINITIONS[biome];
}
