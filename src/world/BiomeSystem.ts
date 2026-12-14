import { fbm2D } from './WorldSeed';

export type BiomeId =
  | 'bamboo_forest'
  | 'highland_shrine'
  | 'misty_valley'
  | 'settlement_plains';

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
}

export const BIOME_DEFINITIONS: Readonly<Record<BiomeId, BiomeDefinition>> = {
  bamboo_forest: {
    id: 'bamboo_forest',
    displayName: 'Floresta de Bambu',
    minimapChar: 'f',
    groundColor: [0.16, 0.28, 0.25],
    slopeRockColor: [0.28, 0.36, 0.42],
    grassBaseHex: 0x0b211c,
    grassTipHex: 0x1b4c3d,
    canopyBaseHex: 0x103634,
    canopyTipHex: 0x3b7874,
    treeCount: 16,
    rockCount: 9,
    grassTuftCount: 380,
    propertyChance: 0.52,
  },
  highland_shrine: {
    id: 'highland_shrine',
    displayName: 'Santuário das Montanhas',
    minimapChar: '^',
    groundColor: [0.22, 0.27, 0.34],
    slopeRockColor: [0.36, 0.44, 0.54],
    grassBaseHex: 0x0d1f21,
    grassTipHex: 0x20474d,
    canopyBaseHex: 0x133840,
    canopyTipHex: 0x4b8792,
    treeCount: 9,
    rockCount: 15,
    grassTuftCount: 240,
    propertyChance: 0.68,
  },
  misty_valley: {
    id: 'misty_valley',
    displayName: 'Vale Nebuloso',
    minimapChar: '~',
    groundColor: [0.14, 0.24, 0.30],
    slopeRockColor: [0.26, 0.36, 0.46],
    grassBaseHex: 0x091d20,
    grassTipHex: 0x18424a,
    canopyBaseHex: 0x0e2f38,
    canopyTipHex: 0x386d78,
    treeCount: 11,
    rockCount: 10,
    grassTuftCount: 300,
    propertyChance: 0.45,
  },
  settlement_plains: {
    id: 'settlement_plains',
    displayName: 'Planícies dos Vilarejos',
    minimapChar: '.',
    groundColor: [0.18, 0.27, 0.23],
    slopeRockColor: [0.31, 0.36, 0.42],
    grassBaseHex: 0x0e231c,
    grassTipHex: 0x244f3d,
    canopyBaseHex: 0x153a36,
    canopyTipHex: 0x457d72,
    treeCount: 7,
    rockCount: 8,
    grassTuftCount: 360,
    propertyChance: 0.78,
  },
};

export interface BiomeClimateSample {
  elevationMacro: number;
  moisture: number;
  temperature: number;
  biome: BiomeId;
}

/**
 * Pure biome classifier driven by macro elevation, moisture, and temperature in [-1, 1].
 */
export function classifyBiome(
  elevationMacro: number,
  moisture: number,
  temperature: number
): BiomeId {
  if (elevationMacro >= 0.34) {
    return 'highland_shrine';
  }
  if (elevationMacro <= -0.24 || (moisture >= 0.34 && elevationMacro < 0.12)) {
    return 'misty_valley';
  }
  if (moisture >= -0.04 && temperature >= -0.32) {
    return 'bamboo_forest';
  }
  return 'settlement_plains';
}

/**
 * Samples deterministic macro climate fields at world (x, z) and classifies the biome.
 */
export function sampleBiomeClimate(x: number, z: number, seed: number): BiomeClimateSample {
  const elevationMacro = fbm2D(x * 0.0048, z * 0.0048, (seed + 409) | 0, 3, 2.05, 0.5);
  const moisture = fbm2D(x * 0.0062 + 17.3, z * 0.0062 - 9.1, (seed + 1871) | 0, 3, 2.0, 0.5);
  const temperature = fbm2D(x * 0.0055 - 23.7, z * 0.0055 + 14.9, (seed + 3547) | 0, 2, 2.0, 0.5);

  return {
    elevationMacro,
    moisture,
    temperature,
    biome: classifyBiome(elevationMacro, moisture, temperature),
  };
}

export function getBiomeDefinition(biome: BiomeId): BiomeDefinition {
  return BIOME_DEFINITIONS[biome];
}
