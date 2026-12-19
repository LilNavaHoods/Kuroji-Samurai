import {
  WORLD_HALF_SIZE_METERS,
  createMacroRegionWeights,
  getCityReservationWeight,
  getMacroRegionWeightsInto,
} from './WorldLayout';
import { clamp, fbm2D, smoothstep } from './WorldSeed';

export type BiomeId =
  | 'moonlit_plains'
  | 'shadow_forest'
  | 'highland_cliffs'
  | 'misty_wetlands'
  | 'snowy_highlands'
  | 'savanna'
  | 'desert'
  | 'coastal_beach';

export const ALL_BIOME_IDS: readonly BiomeId[] = [
  'moonlit_plains',
  'shadow_forest',
  'highland_cliffs',
  'misty_wetlands',
  'snowy_highlands',
  'savanna',
  'desert',
  'coastal_beach',
];

/**
 * Ecological sub-variants inside `shadow_forest` (dense forest, temperate woodland,
 * bamboo grove, and sacred sunlit clearing) without fragmenting `BiomeId`.
 */
export type ShadowForestVariant =
  | 'dense_forest'
  | 'temperate_woodland'
  | 'bamboo_grove'
  | 'sacred_clearing';

export interface BiomeDefinition {
  id: BiomeId;
  displayName: string;
  minimapChar: string;
  /** Ground albedo RGB (0..1) for vertex-colored terrain mesh. */
  groundColor: readonly [number, number, number];
  /** Steep rock / cliff albedo RGB (0..1). */
  slopeRockColor: readonly [number, number, number];
  /** Surface accent RGB (0..1) for snow caps, wet sand, ochre soil, or moss pockets. */
  surfaceAccentColor: readonly [number, number, number];
  /** ASCII character ramps tuned per surface family for Grainrad/Surface-Space texture feel. */
  asciiGrassPalette: string;
  asciiCanopyPalette: string;
  asciiSoilRockPalette: string;
  /** Layer-2 overlapping grass `I` palette (base -> tip). */
  grassBaseHex: number;
  grassTipHex: number;
  /** Layer-2 overlapping canopy palette. */
  canopyBaseHex: number;
  canopyTipHex: number;
  /** Shrub/fern/reed/xerophyte tint RGB (0..1). */
  shrubColor: readonly [number, number, number];
  /** Procedural spawn densities per 48x48 m chunk. */
  treeCount: number;
  shrubDensity: number;
  rockCount: number;
  grassTuftCount: number;
  propertyChance: number;
  /** Vertical trunk scale bias & horizontal canopy spread for biome silhouette identity. */
  trunkHeightScale: number;
  canopySpreadScale: number;
  /** Rock outcrop scale bias (e.g. craggy cliffs in highland_cliffs). */
  rockScaleBias: number;
  /** Regional climatology modifiers for dynamic weather, fog & ambient particles. */
  rainBias: number;
  fogBias: number;
  hasFallingLeaves: boolean;
  hasSnowFlurries: boolean;
  /** Optional hint tags consumed by fauna/audio subsystems. */
  faunaAffinity: 'balanced' | 'forest' | 'alpine' | 'wetland' | 'savanna' | 'arid' | 'coastal';
  ambientProfile: 'plains' | 'forest' | 'alpine' | 'wetland' | 'savanna' | 'desert' | 'coastal';
  /** Topographic / world-map accent tint. */
  mapAccentHex: string;
}

export const BIOME_DEFINITIONS: Readonly<Record<BiomeId, BiomeDefinition>> = {
  moonlit_plains: {
    id: 'moonlit_plains',
    displayName: 'Planícies Sob a Lua',
    minimapChar: '.',
    groundColor: [0.15, 0.24, 0.19],
    slopeRockColor: [0.28, 0.34, 0.40],
    surfaceAccentColor: [0.20, 0.30, 0.21],
    asciiGrassPalette: '.,;:"|Il/',
    asciiCanopyPalette: '.:+*#%@',
    asciiSoilRockPalette: '.:-=+*#',
    grassBaseHex: 0x162b20,
    grassTipHex: 0x628e64,
    canopyBaseHex: 0x0f2e28,
    canopyTipHex: 0x356c5c,
    shrubColor: [0.32, 0.62, 0.36],
    treeCount: 9,
    shrubDensity: 0.42,
    rockCount: 9,
    grassTuftCount: 720,
    propertyChance: 0.72,
    trunkHeightScale: 0.92,
    canopySpreadScale: 1.0,
    rockScaleBias: 0.85,
    rainBias: 0.95,
    fogBias: 0.96,
    hasFallingLeaves: true,
    hasSnowFlurries: false,
    faunaAffinity: 'balanced',
    ambientProfile: 'plains',
    mapAccentHex: '#2f5941',
  },
  shadow_forest: {
    id: 'shadow_forest',
    displayName: 'Floresta Densa das Sombras',
    minimapChar: 'f',
    groundColor: [0.11, 0.20, 0.18],
    slopeRockColor: [0.22, 0.31, 0.34],
    surfaceAccentColor: [0.15, 0.26, 0.20],
    asciiGrassPalette: '.,:;!|Il',
    asciiCanopyPalette: '.:*oO#%@',
    asciiSoilRockPalette: '.,:-=+X#',
    grassBaseHex: 0x11241e,
    grassTipHex: 0x4a7a62,
    canopyBaseHex: 0x0c2828,
    canopyTipHex: 0x2c645c,
    shrubColor: [0.24, 0.54, 0.38],
    treeCount: 30,
    shrubDensity: 0.68,
    rockCount: 15,
    grassTuftCount: 560,
    propertyChance: 0.46,
    trunkHeightScale: 1.32,
    canopySpreadScale: 1.18,
    rockScaleBias: 1.0,
    rainBias: 1.18,
    fogBias: 1.18,
    hasFallingLeaves: true,
    hasSnowFlurries: false,
    faunaAffinity: 'forest',
    ambientProfile: 'forest',
    mapAccentHex: '#1d4439',
  },
  highland_cliffs: {
    id: 'highland_cliffs',
    displayName: 'Picos & Penhascos do Norte',
    minimapChar: '^',
    groundColor: [0.20, 0.24, 0.31],
    slopeRockColor: [0.36, 0.43, 0.52],
    surfaceAccentColor: [0.54, 0.62, 0.72],
    asciiGrassPalette: '.,:`^|/\\',
    asciiCanopyPalette: '.:^*+#@',
    asciiSoilRockPalette: '-=/\\#X%@',
    grassBaseHex: 0x192830,
    grassTipHex: 0x567888,
    canopyBaseHex: 0x102a34,
    canopyTipHex: 0x39687a,
    shrubColor: [0.28, 0.46, 0.48],
    treeCount: 8,
    shrubDensity: 0.28,
    rockCount: 24,
    grassTuftCount: 320,
    propertyChance: 0.58,
    trunkHeightScale: 0.85,
    canopySpreadScale: 0.88,
    rockScaleBias: 1.42,
    rainBias: 1.08,
    fogBias: 1.12,
    hasFallingLeaves: false,
    hasSnowFlurries: true,
    faunaAffinity: 'alpine',
    ambientProfile: 'alpine',
    mapAccentHex: '#506478',
  },
  misty_wetlands: {
    id: 'misty_wetlands',
    displayName: 'Pântanos & Deltas do Sul',
    minimapChar: ',',
    groundColor: [0.11, 0.21, 0.25],
    slopeRockColor: [0.23, 0.32, 0.39],
    surfaceAccentColor: [0.08, 0.17, 0.21],
    asciiGrassPalette: '.,~:;!|I',
    asciiCanopyPalette: '.:~+*#%@',
    asciiSoilRockPalette: '.,~=:+*#',
    grassBaseHex: 0x10282c,
    grassTipHex: 0x488284,
    canopyBaseHex: 0x0c2830,
    canopyTipHex: 0x2f6470,
    shrubColor: [0.22, 0.58, 0.48],
    treeCount: 13,
    shrubDensity: 0.78,
    rockCount: 12,
    grassTuftCount: 540,
    propertyChance: 0.42,
    trunkHeightScale: 1.04,
    canopySpreadScale: 1.12,
    rockScaleBias: 0.92,
    rainBias: 1.38,
    fogBias: 1.36,
    hasFallingLeaves: true,
    hasSnowFlurries: false,
    faunaAffinity: 'wetland',
    ambientProfile: 'wetland',
    mapAccentHex: '#1f4b52',
  },
  snowy_highlands: {
    id: 'snowy_highlands',
    displayName: 'Terras Altas Nevadas (Norte)',
    minimapChar: '*',
    groundColor: [0.54, 0.62, 0.72],
    slopeRockColor: [0.30, 0.38, 0.48],
    surfaceAccentColor: [0.78, 0.85, 0.93],
    asciiGrassPalette: '.,`*+:^|',
    asciiCanopyPalette: '.:*^A#%@',
    asciiSoilRockPalette: '.:*=#X%@',
    grassBaseHex: 0x3a5266,
    grassTipHex: 0xaad0ea,
    canopyBaseHex: 0x1b3744,
    canopyTipHex: 0x82bad2,
    shrubColor: [0.46, 0.66, 0.78],
    treeCount: 16,
    shrubDensity: 0.24,
    rockCount: 19,
    grassTuftCount: 240,
    propertyChance: 0.46,
    trunkHeightScale: 1.34,
    canopySpreadScale: 0.76,
    rockScaleBias: 1.30,
    rainBias: 1.15,
    fogBias: 1.18,
    hasFallingLeaves: false,
    hasSnowFlurries: true,
    faunaAffinity: 'alpine',
    ambientProfile: 'alpine',
    mapAccentHex: '#a5ccf2',
  },
  savanna: {
    id: 'savanna',
    displayName: 'Savana & Cerrado Dourado (Leste)',
    minimapChar: '"',
    groundColor: [0.36, 0.28, 0.16],
    slopeRockColor: [0.42, 0.31, 0.22],
    surfaceAccentColor: [0.48, 0.30, 0.16],
    asciiGrassPalette: '.,;"\'|!/',
    asciiCanopyPalette: '.:-_+*#=',
    asciiSoilRockPalette: '.,:-=+%#',
    grassBaseHex: 0x3a3016,
    grassTipHex: 0xb69a46,
    canopyBaseHex: 0x2e391b,
    canopyTipHex: 0x859042,
    shrubColor: [0.64, 0.56, 0.24],
    treeCount: 8,
    shrubDensity: 0.46,
    rockCount: 12,
    grassTuftCount: 520,
    propertyChance: 0.56,
    trunkHeightScale: 0.90,
    canopySpreadScale: 1.48,
    rockScaleBias: 1.05,
    rainBias: 0.58,
    fogBias: 0.82,
    hasFallingLeaves: true,
    hasSnowFlurries: false,
    faunaAffinity: 'savanna',
    ambientProfile: 'savanna',
    mapAccentHex: '#b39534',
  },
  desert: {
    id: 'desert',
    displayName: 'Deserto & Dunas Rubras (Leste)',
    minimapChar: '~',
    groundColor: [0.50, 0.32, 0.20],
    slopeRockColor: [0.46, 0.27, 0.19],
    surfaceAccentColor: [0.64, 0.45, 0.26],
    asciiGrassPalette: '.,~-\'`\\/',
    asciiCanopyPalette: '.:+|Y#',
    asciiSoilRockPalette: '.~:-=^#X',
    grassBaseHex: 0x45311b,
    grassTipHex: 0xb28246,
    canopyBaseHex: 0x333c22,
    canopyTipHex: 0x768a48,
    shrubColor: [0.48, 0.54, 0.28],
    treeCount: 2,
    shrubDensity: 0.16,
    rockCount: 18,
    grassTuftCount: 95,
    propertyChance: 0.40,
    trunkHeightScale: 0.72,
    canopySpreadScale: 0.70,
    rockScaleBias: 1.38,
    rainBias: 0.22,
    fogBias: 0.72,
    hasFallingLeaves: false,
    hasSnowFlurries: false,
    faunaAffinity: 'arid',
    ambientProfile: 'desert',
    mapAccentHex: '#c26928',
  },
  coastal_beach: {
    id: 'coastal_beach',
    displayName: 'Praias & Enseadas (Sul)',
    minimapChar: '=',
    groundColor: [0.46, 0.39, 0.26],
    slopeRockColor: [0.30, 0.34, 0.38],
    surfaceAccentColor: [0.28, 0.24, 0.17],
    asciiGrassPalette: '.,=~\':|/',
    asciiCanopyPalette: '.:~*/#%@',
    asciiSoilRockPalette: '.,~-=+*#',
    grassBaseHex: 0x2c3c24,
    grassTipHex: 0x84aa62,
    canopyBaseHex: 0x163c2c,
    canopyTipHex: 0x4c926a,
    shrubColor: [0.36, 0.62, 0.44],
    treeCount: 6,
    shrubDensity: 0.30,
    rockCount: 11,
    grassTuftCount: 220,
    propertyChance: 0.50,
    trunkHeightScale: 1.16,
    canopySpreadScale: 1.18,
    rockScaleBias: 0.96,
    rainBias: 1.10,
    fogBias: 0.94,
    hasFallingLeaves: false,
    hasSnowFlurries: false,
    faunaAffinity: 'coastal',
    ambientProfile: 'coastal',
    mapAccentHex: '#d4b472',
  },
};

export interface BiomeWeights {
  moonlit_plains: number;
  shadow_forest: number;
  highland_cliffs: number;
  misty_wetlands: number;
  snowy_highlands: number;
  savanna: number;
  desert: number;
  coastal_beach: number;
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
    snowy_highlands: 0,
    savanna: 0,
    desert: 0,
    coastal_beach: 0,
  };
}

/**
 * Deterministic ecological sub-variant inside `shadow_forest`:
 * - `'dense_forest'`: towering layered canopy, mossy understory
 * - `'temperate_woodland'`: warm autumn/sakura accented groves (`bosques`)
 * - `'bamboo_grove'`: tall slender bamboo stalks & emerald wisps (`bambuzais`)
 * - `'sacred_clearing'`: sunlit mossy clearings & wildflower pockets
 */
export function sampleShadowForestVariant(
  x: number,
  z: number,
  seed: number
): ShadowForestVariant {
  const n = fbm2D(x * 0.0042 + 13.7, z * 0.0042 - 9.1, (seed + 42197) | 0, 2, 2.0, 0.5);
  const sub = fbm2D(x * 0.0068 - 5.3, z * 0.0068 + 11.4, (seed + 45817) | 0, 2, 2.0, 0.5);
  if (n > 0.24) return 'bamboo_grove';
  if (n < -0.22) return 'temperate_woodland';
  if (sub > 0.30) return 'sacred_clearing';
  return 'dense_forest';
}

/**
 * Sparse oasis weight in `[0, 1]` inside arid desert basins, enabling lush palm/xerophyte pockets
 * without fragmenting `BiomeId`.
 */
export function sampleDesertOasisWeight(x: number, z: number, seed: number): number {
  const n = fbm2D(x * 0.0052 + 21.3, z * 0.0052 - 14.8, (seed + 51413) | 0, 2, 2.0, 0.5);
  return smoothstep(0.46, 0.72, n);
}

/**
 * Continuous 8-biome climate evaluator (zero heap allocations).
 * Backwards compatible with legacy 6-argument calls while seamlessly supporting all 8 canonical biomes
 * via optional `coastDist` (default inland `220m`).
 */
export function evaluateBiomeWeightsInto(
  temperature: number,
  humidity: number,
  continentalness: number,
  erosion: number,
  riverInfluence: number,
  out: BiomeWeights,
  coastDist = 220.0
): BiomeId {
  const cliffScore =
    (continentalness - 0.16) * 1.45 +
    (-erosion - 0.12) * 1.15 -
    riverInfluence * 0.95 -
    0.18;

  const wetlandScore =
    riverInfluence * 1.75 +
    (-continentalness - 0.18) * 1.15 +
    (humidity - 0.18) * 0.82 +
    erosion * 0.35 -
    Math.max(0, continentalness - 0.25) * 1.1 -
    0.26;

  const forestScore =
    (humidity + 0.06) * 1.38 +
    (0.28 - temperature) * 0.62 -
    Math.abs(continentalness - 0.08) * 0.45 -
    riverInfluence * 0.48 -
    0.12;

  const plainsScore =
    (erosion + 0.18) * 0.72 +
    (0.14 - humidity) * 1.05 +
    (temperature + 0.12) * 0.42 -
    Math.max(0, continentalness - 0.35) * 0.95 -
    riverInfluence * 0.55;

  // Extended 4 biomes driven cleanly by extreme climate / coastal proximity
  const snowyScore =
    (-temperature - 0.48) * 2.15 +
    (continentalness - 0.05) * 0.85 -
    riverInfluence * 0.75 -
    0.34;

  const savannaScore =
    (temperature - 0.38) * 3.0 +
    -humidity * 0.95 +
    (erosion - 0.05) * 0.55 -
    Math.max(0, -humidity - 0.52) * 2.8 -
    Math.max(0, continentalness - 0.45) * 0.9 -
    riverInfluence * 0.65 +
    0.05;

  const desertScore =
    (temperature - 0.46) * 2.85 +
    (-humidity - 0.42) * 2.55 -
    riverInfluence * 1.2 -
    0.10;

  const nearCoast = 1.0 - smoothstep(-25.0, 120.0, coastDist);
  const coastalScore =
    nearCoast * (2.6 + Math.max(0, temperature + 0.2) * 0.65 - Math.max(0, continentalness - 0.35) * 0.7) -
    1.18;

  const k = 6.2;
  const maxS = Math.max(
    plainsScore,
    forestScore,
    cliffScore,
    wetlandScore,
    snowyScore,
    savannaScore,
    desertScore,
    coastalScore
  );

  const ePlains = Math.exp((plainsScore - maxS) * k);
  const eForest = Math.exp((forestScore - maxS) * k);
  const eCliffs = Math.exp((cliffScore - maxS) * k);
  const eWetlands = Math.exp((wetlandScore - maxS) * k);
  const eSnowy = Math.exp((snowyScore - maxS) * k);
  const eSavanna = Math.exp((savannaScore - maxS) * k);
  const eDesert = Math.exp((desertScore - maxS) * k);
  const eCoastal = Math.exp((coastalScore - maxS) * k);

  const invSum =
    1.0 / (ePlains + eForest + eCliffs + eWetlands + eSnowy + eSavanna + eDesert + eCoastal);

  out.moonlit_plains = ePlains * invSum;
  out.shadow_forest = eForest * invSum;
  out.highland_cliffs = eCliffs * invSum;
  out.misty_wetlands = eWetlands * invSum;
  out.snowy_highlands = eSnowy * invSum;
  out.savanna = eSavanna * invSum;
  out.desert = eDesert * invSum;
  out.coastal_beach = eCoastal * invSum;

  let dominant: BiomeId = 'moonlit_plains';
  let bestW = out.moonlit_plains;
  for (let i = 1; i < ALL_BIOME_IDS.length; i++) {
    const id = ALL_BIOME_IDS[i];
    const w = out[id];
    if (w > bestW) {
      bestW = w;
      dominant = id;
    }
  }
  return dominant;
}

const _macroScratch = createMacroRegionWeights();

/**
 * Continent-scale smooth 8-biome ecological evaluator (zero heap allocations)
 * aligned to the `4,608 × 4,608 m` finite continent (`WorldLayout.ts`):
 * - Center (`±576 m` reserved Kuroji Imperial City): reserved smoothly via `getCityReservationWeight`
 *   on neutral `moonlit_plains` terrain (no separate natural `BiomeId`).
 * - North (`-Z`): `snowy_highlands` transitioning into `highland_cliffs` and `shadow_forest`.
 * - West (`-X`): `shadow_forest` (dense forest, temperate woodland/bosques, bamboo groves & clearings).
 * - East (`+X`): `savanna` transitioning smoothly outward into `desert` dunes & mesas.
 * - South (`+Z`): `misty_wetlands` (deltas/rivers) transitioning to `coastal_beach` along shorelines.
 *
 * Uses `WorldLayout.getMacroRegionWeightsInto` + domain warping + climate/relief modulation
 * + softmax normalization so all 8 weights remain finite, non-negative, and sum to `1.0`.
 */
export function evaluateContinentBiomeWeightsInto(
  x: number,
  z: number,
  seed: number,
  continentalness: number,
  erosion: number,
  riverInfluence: number,
  coastDist: number,
  out: BiomeWeights
): BiomeId {
  getMacroRegionWeightsInto(x, z, seed, _macroScratch);
  const capitalMask = getCityReservationWeight(x, z);
  const outsideCapital = 1.0 - capitalMask;

  // Domain warp coordinates gently so ecological boundaries undulate organically
  const warpX = fbm2D(x * 0.0014 + 9.3, z * 0.0014 - 7.1, (seed + 7013) | 0, 2, 2.0, 0.5) * 140.0;
  const warpZ = fbm2D(x * 0.0014 - 15.7, z * 0.0014 + 12.4, (seed + 7919) | 0, 2, 2.0, 0.5) * 140.0;
  const wx = x + warpX;
  const wz = z + warpZ;
  const wDist = Math.hypot(wx, wz);

  // Local climate & ecological patch noise (no rigid quadrants!)
  const temp = sampleTemperature(x, z, seed);
  const humid = sampleHumidity(x, z, seed);
  const ecoNoise = fbm2D(x * 0.0021 + 5.7, z * 0.0021 - 8.9, (seed + 53171) | 0, 2, 2.0, 0.5);

  // Normalize cardinal macro weights over land so offshore/shore transitions stay smooth
  const landMacroSum =
    _macroScratch.north + _macroScratch.south + _macroScratch.east + _macroScratch.west;
  const invMacro = landMacroSum > 1e-4 ? 1.0 / landMacroSum : 0;
  const nMacro = _macroScratch.north * invMacro;
  const sMacro = _macroScratch.south * invMacro;
  const eMacro = _macroScratch.east * invMacro;
  const wMacro = _macroScratch.west * invMacro;

  const outerBand = smoothstep(560.0, 920.0, wDist) * outsideCapital;
  const farBand = smoothstep(1040.0, 1340.0, wDist) * outsideCapital;
  const nearCoast = 1.0 - smoothstep(-30.0, 195.0, coastDist);

  // Forest Mirror Lake anchor at (-690, 680) sits inside dense SW shadow_forest transition
  const lakeDist = Math.hypot(x - -690.0, z - 680.0);
  const lakeForestAnchor = (1.0 - smoothstep(70.0, 240.0, lakeDist)) * outsideCapital;

  // Reserved central area defaults smoothly to calm neutral plains until Module 4 builds the city
  const sPlains =
    capitalMask * 3.2 +
    outsideCapital *
      (0.55 +
        (1.0 - outerBand) * 1.15 +
        wMacro * smoothstep(0.15, 0.58, ecoNoise) * 0.72 +
        eMacro * (1.0 - smoothstep(660.0, 960.0, wDist)) * 0.52 +
        erosion * 0.28 +
        (0.12 - humid) * 0.24) -
    lakeForestAnchor * 2.2 -
    0.72;

  // 1. North (-Z): Snowy Highlands transitioning to Highland Cliffs & cool Shadow Forest edges
  const cliffRelief = clamp((continentalness + 0.12) * 0.72 + (-erosion + 0.10) * 0.72, -0.5, 1.25);
  const sSnow =
    outerBand *
      nMacro *
      (2.95 - Math.max(0, cliffRelief - 0.42) * 0.95 - Math.max(0, temp - 0.1) * 0.35) +
    farBand * nMacro * 0.65 -
    1.15;

  const sCliffs =
    outerBand * nMacro * (1.75 + cliffRelief * 1.38) +
    outsideCapital * Math.max(0, continentalness - 0.44) * 1.2 * Math.max(0, -erosion) +
    outerBand * smoothstep(-0.35, 0.35, nMacro * wMacro * 4.0) * 0.45 -
    1.20;

  // 2. West (-X): Shadow Forest (bosques, bambuzais, temperada, densa, clareiras) & Mirror Lake anchor
  const nwTransition = Math.min(1, nMacro * 1.4) * Math.min(1, wMacro * 1.4);
  const sForest =
    lakeForestAnchor * 4.1 +
    outerBand * (wMacro * 2.85 + nwTransition * 0.75) +
    outsideCapital * (1.0 - outerBand) * smoothstep(-0.15, 0.55, wMacro) * 1.25 +
    outsideCapital * Math.max(0, humid - 0.15) * 0.42 -
    outerBand * eMacro * 0.95 -
    0.85;

  // 3. East (+X): Savanna (mid-east) transitioning smoothly into Desert (far-east arid dunes)
  const desertRadius = smoothstep(1060.0, 1340.0, wDist);
  const savannaBand = smoothstep(560.0, 760.0, wDist) * (1.0 - smoothstep(1100.0, 1350.0, wDist));
  const sSavanna =
    outerBand *
      eMacro *
      (savannaBand * 2.9 + (1.0 - desertRadius) * 0.85 + (0.18 - humid) * 0.25) +
    outsideCapital * (1.0 - outerBand) * eMacro * 0.9 -
    1.12;

  const sDesert =
    farBand * eMacro * (2.95 + desertRadius * 0.75 + temp * 0.28 - humid * 0.26) +
    outerBand * eMacro * smoothstep(1160.0, 1460.0, wDist) * 0.65 -
    riverInfluence * 1.15 -
    1.24;

  // 4. South (+Z): Misty Wetlands (deltas/lowlands/rivers) transitioning into Coastal Beach
  const sWetlands =
    outerBand *
      sMacro *
      (2.75 - nearCoast * 0.85 + Math.max(0, humid) * 0.35 + riverInfluence * 0.55) +
    outsideCapital * riverInfluence * (0.42 + sMacro * 0.92) +
    outsideCapital * Math.max(0, humid - 0.42) * 0.32 -
    lakeForestAnchor * 2.6 -
    1.14;

  // Southern coast strongly favors coastal_beach; gentle non-northern coves can also form sandy pockets
  const beachCoastAffinity = 0.35 + sMacro * 1.85 + Math.max(0, 0.4 - nMacro) * 0.35;
  const sBeach =
    outsideCapital *
      nearCoast *
      (2.35 * beachCoastAffinity + (1.0 - smoothstep(-10.0, 120.0, coastDist)) * 0.85) +
    outerBand * sMacro * smoothstep(1260.0, 1580.0, wDist) * 0.95 -
    lakeForestAnchor * 2.4 -
    1.18;

  // Softmax normalization (k = 4.6 -> distinct biome interiors with smooth organic borders)
  const k = 4.6;
  const maxS = Math.max(
    sPlains,
    sForest,
    sCliffs,
    sWetlands,
    sSnow,
    sSavanna,
    sDesert,
    sBeach
  );

  const ePlains = Math.exp((sPlains - maxS) * k);
  const eForest = Math.exp((sForest - maxS) * k);
  const eCliffs = Math.exp((sCliffs - maxS) * k);
  const eWetlands = Math.exp((sWetlands - maxS) * k);
  const eSnow = Math.exp((sSnow - maxS) * k);
  const eSavanna = Math.exp((sSavanna - maxS) * k);
  const eDesert = Math.exp((sDesert - maxS) * k);
  const eBeach = Math.exp((sBeach - maxS) * k);

  const invSum =
    1.0 / (ePlains + eForest + eCliffs + eWetlands + eSnow + eSavanna + eDesert + eBeach);

  out.moonlit_plains = ePlains * invSum;
  out.shadow_forest = eForest * invSum;
  out.highland_cliffs = eCliffs * invSum;
  out.misty_wetlands = eWetlands * invSum;
  out.snowy_highlands = eSnow * invSum;
  out.savanna = eSavanna * invSum;
  out.desert = eDesert * invSum;
  out.coastal_beach = eBeach * invSum;

  let dominant: BiomeId = 'moonlit_plains';
  let bestW = out.moonlit_plains;
  for (let i = 1; i < ALL_BIOME_IDS.length; i++) {
    const id = ALL_BIOME_IDS[i];
    const w = out[id];
    if (w > bestW) {
      bestW = w;
      dominant = id;
    }
  }
  return dominant;
}

const _classifyScratch: BiomeWeights = createBiomeWeights();

/**
 * Pure biome classifier driven by temperature, humidity, continentalness, erosion (all in [-1, 1]),
 * optional riverInfluence (in [0, 1]), and optional coastDist (meters from shoreline).
 */
export function classifyBiome(
  temperature: number,
  humidity: number,
  continentalness: number,
  erosion = 0,
  riverInfluence = 0,
  coastDist = 220.0
): BiomeId {
  return evaluateBiomeWeightsInto(
    temperature,
    humidity,
    continentalness,
    erosion,
    riverInfluence,
    _classifyScratch,
    coastDist
  );
}

/**
 * Samples deterministic temperature in [-1, 1] at world (x, z) with a gentle latitude bias
 * (North `-Z` cooler, South/East warmer) blended with multi-octave noise.
 */
export function sampleTemperature(x: number, z: number, seed: number): number {
  const raw = fbm2D(x * 0.0024 - 23.7, z * 0.0024 + 14.9, (seed + 3547) | 0, 2, 2.0, 0.5);
  const latBias = clamp((z / WORLD_HALF_SIZE_METERS) * 0.34, -0.34, 0.34);
  const eastAridBias = clamp((x / WORLD_HALF_SIZE_METERS) * 0.16, -0.1, 0.18);
  return clamp(raw * 1.48 + latBias + eastAridBias, -1, 1);
}

/**
 * Samples deterministic humidity in [-1, 1] at world (x, z) with subtle regional moisture gradients
 * (West forest & South wetlands damper, East savanna/desert drier).
 */
export function sampleHumidity(x: number, z: number, seed: number): number {
  const raw = fbm2D(x * 0.0026 + 17.3, z * 0.0026 - 9.1, (seed + 1871) | 0, 3, 2.0, 0.5);
  const westMoist = clamp((-x / WORLD_HALF_SIZE_METERS) * 0.22, -0.24, 0.24);
  const southMoist = clamp((z / WORLD_HALF_SIZE_METERS) * 0.14, -0.12, 0.16);
  return clamp(raw * 1.48 + westMoist + southMoist, -1, 1);
}

export function sampleBiomeClimate(
  x: number,
  z: number,
  seed: number,
  continentalness?: number,
  erosion?: number,
  riverInfluence = 0,
  coastDist = 220.0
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
  const biome = evaluateBiomeWeightsInto(
    temperature,
    humidity,
    c,
    e,
    riverInfluence,
    weights,
    coastDist
  );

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
