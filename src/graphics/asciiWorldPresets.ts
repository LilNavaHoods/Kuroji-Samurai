export type AsciiWorldSpaceMode = 'world' | 'local' | 'uv';

export type AsciiWorldPresetId =
  | 'GROUND'
  | 'GRASS'
  | 'TREE'
  | 'ROCK'
  | 'CHARACTER'
  | 'CREATURE'
  | 'STRUCTURE'
  | 'EFFECT';

export const ASCII_WORLD_PRESET_IDS: readonly AsciiWorldPresetId[] = [
  'GROUND',
  'GRASS',
  'TREE',
  'ROCK',
  'CHARACTER',
  'CREATURE',
  'STRUCTURE',
  'EFFECT',
];

export type AsciiMaterialPresetId =
  | 'roofSlate'
  | 'wetStonePaver'
  | 'darkWood'
  | 'shrinePillar'
  | 'characterCloak';

export const ASCII_MATERIAL_PRESET_IDS: readonly AsciiMaterialPresetId[] = [
  'roofSlate',
  'wetStonePaver',
  'darkWood',
  'shrinePillar',
  'characterCloak',
];

export interface AsciiWorldMaterialConfig {
  /** Overall character grid density multiplier (higher = denser characters). */
  density: number;
  /** Luminance contrast curve multiplier. */
  contrast: number;
  /** Luminance gamma exponent. */
  gamma: number;
  /** Primary lit glyph ink color (hex). */
  primaryColor: number;
  /** Secondary dark/background surface underlay color (hex). */
  secondaryColor: number;
  /** Material lighting gain multiplier. */
  lightIntensity: number;
  /** Base scale of characters in world/local units (larger value = bigger glyphs). */
  charScale: number;
  /** Deterministic spatial typographic variation [0..0.45] (zero per-frame randomness). */
  glyphVariation: number;
  /** Lighting response blend [0..1] (0 = stylized ambient, 1 = full normal/point lighting). */
  lightResponse: number;
  /** Surface alpha opacity [0..1]. */
  opacity: number;

  // Extended shader controls for organic silhouettes, relief, wind, cloth, and HDR effects
  rimColor?: number;
  rimStrength?: number;
  rimPower?: number;
  minGlyph?: number;
  maxGlyph?: number;
  glyphSharpness?: number;
  spaceMode?: AsciiWorldSpaceMode;
  uvTileScale?: [number, number];
  windStrength?: number;
  windSpeed?: number;
  clothSway?: number;
  underlayStrength?: number;
  edgeBoost?: number;
  wetSpecularity?: number;
  emissiveLift?: number;
  doubleSided?: boolean;
}

/**
 * Independent preset table giving every world category its own typographic density,
 * character scale, lighting response, material underlay, and nocturnal teal/amber palette.
 */
export const ASCII_WORLD_PRESETS: Readonly<Record<AsciiWorldPresetId, AsciiWorldMaterialConfig>> = {
  GROUND: {
    density: 2.85,
    contrast: 1.18,
    gamma: 1.06,
    primaryColor: 0x567482,
    secondaryColor: 0x0b151e,
    lightIntensity: 0.84,
    charScale: 0.46,
    glyphVariation: 0.24,
    lightResponse: 0.94,
    opacity: 1.0,
    rimColor: 0x7aa2bd,
    rimStrength: 0.14,
    rimPower: 3.4,
    minGlyph: 1,
    maxGlyph: 14,
    glyphSharpness: 0.62,
    spaceMode: 'world',
    windStrength: 0.0,
    underlayStrength: 0.72,
    edgeBoost: 0.25,
    wetSpecularity: 0.28,
  },
  GRASS: {
    density: 1.85,
    contrast: 1.38,
    gamma: 0.76,
    primaryColor: 0x58c796,
    secondaryColor: 0x081a18,
    lightIntensity: 1.42,
    charScale: 0.44,
    glyphVariation: 0.22,
    lightResponse: 0.74,
    opacity: 1.0,
    rimColor: 0x9cecd0,
    rimStrength: 0.48,
    rimPower: 2.1,
    minGlyph: 3,
    maxGlyph: 18,
    glyphSharpness: 0.68,
    spaceMode: 'uv',
    uvTileScale: [1.0, 3.0],
    windStrength: 0.24,
    windSpeed: 2.1,
    underlayStrength: 0.62,
    edgeBoost: 0.35,
    emissiveLift: 0.06,
    doubleSided: true,
  },
  TREE: {
    density: 2.55,
    contrast: 1.38,
    gamma: 0.86,
    primaryColor: 0x7fd1cf,
    secondaryColor: 0x0b1f28,
    lightIntensity: 1.18,
    charScale: 0.48,
    glyphVariation: 0.16,
    lightResponse: 0.92,
    opacity: 1.0,
    rimColor: 0xb7f2ed,
    rimStrength: 0.46,
    rimPower: 2.4,
    minGlyph: 2,
    maxGlyph: 21,
    glyphSharpness: 0.68,
    spaceMode: 'local',
    windStrength: 0.05,
    windSpeed: 1.45,
    underlayStrength: 0.74,
    edgeBoost: 0.45,
    doubleSided: true,
  },
  ROCK: {
    density: 2.45,
    contrast: 1.34,
    gamma: 0.88,
    primaryColor: 0x8ea1b3,
    secondaryColor: 0x101924,
    lightIntensity: 1.1,
    charScale: 0.46,
    glyphVariation: 0.2,
    lightResponse: 0.96,
    opacity: 1.0,
    rimColor: 0xc2d8eb,
    rimStrength: 0.38,
    rimPower: 2.6,
    minGlyph: 3,
    maxGlyph: 21,
    glyphSharpness: 0.7,
    spaceMode: 'local',
    windStrength: 0.0,
    underlayStrength: 0.72,
    edgeBoost: 0.65,
    wetSpecularity: 0.32,
  },
  CHARACTER: {
    density: 3.4,
    contrast: 1.32,
    gamma: 0.96,
    primaryColor: 0xe6eef8,
    secondaryColor: 0x111b2a,
    lightIntensity: 1.02,
    charScale: 0.3,
    glyphVariation: 0.22,
    lightResponse: 0.88,
    opacity: 1.0,
    rimColor: 0xcfe8ff,
    rimStrength: 0.72,
    rimPower: 2.15,
    minGlyph: 3,
    maxGlyph: 22,
    glyphSharpness: 0.76,
    spaceMode: 'local',
    windStrength: 0.0,
    clothSway: 0.036,
    underlayStrength: 0.76,
    edgeBoost: 0.72,
    wetSpecularity: 0.14,
  },
  CREATURE: {
    density: 2.65,
    contrast: 1.48,
    gamma: 0.82,
    primaryColor: 0xe35f72,
    secondaryColor: 0x180b12,
    lightIntensity: 1.24,
    charScale: 0.42,
    glyphVariation: 0.14,
    lightResponse: 0.82,
    opacity: 1.0,
    rimColor: 0xff9eab,
    rimStrength: 0.58,
    rimPower: 2.2,
    minGlyph: 4,
    maxGlyph: 22,
    glyphSharpness: 0.72,
    spaceMode: 'local',
    windStrength: 0.0,
    underlayStrength: 0.68,
    edgeBoost: 0.6,
  },
  STRUCTURE: {
    density: 2.55,
    contrast: 1.36,
    gamma: 0.86,
    primaryColor: 0xb69c82,
    secondaryColor: 0x151218,
    lightIntensity: 1.15,
    charScale: 0.46,
    glyphVariation: 0.14,
    lightResponse: 0.94,
    opacity: 1.0,
    rimColor: 0xe6cda8,
    rimStrength: 0.38,
    rimPower: 2.6,
    minGlyph: 2,
    maxGlyph: 21,
    glyphSharpness: 0.7,
    spaceMode: 'local',
    windStrength: 0.0,
    underlayStrength: 0.72,
    edgeBoost: 0.75,
    wetSpecularity: 0.22,
  },
  EFFECT: {
    density: 2.2,
    contrast: 1.52,
    gamma: 0.74,
    primaryColor: 0xffc766,
    secondaryColor: 0x241106,
    lightIntensity: 1.38,
    charScale: 0.38,
    glyphVariation: 0.12,
    lightResponse: 0.22,
    opacity: 0.94,
    rimColor: 0xffe4a8,
    rimStrength: 0.65,
    rimPower: 2.0,
    minGlyph: 6,
    maxGlyph: 23,
    glyphSharpness: 0.76,
    spaceMode: 'local',
    underlayStrength: 0.5,
    edgeBoost: 0.4,
    emissiveLift: 1.15,
    doubleSided: true,
  },
};

/**
 * Distinct architectural & character material presets for hybrid 3D-ASCII surfaces
 * (`roofSlate`, `wetStonePaver`, `darkWood`, `shrinePillar`, `characterCloak`).
 */
export const ASCII_MATERIAL_PRESETS: Readonly<
  Record<AsciiMaterialPresetId, AsciiWorldMaterialConfig>
> = {
  roofSlate: {
    density: 2.65,
    contrast: 1.4,
    gamma: 0.86,
    primaryColor: 0x7ba4cc,
    secondaryColor: 0x122234,
    lightIntensity: 1.16,
    charScale: 0.46,
    glyphVariation: 0.14,
    lightResponse: 0.95,
    opacity: 1.0,
    rimColor: 0xbce0ff,
    rimStrength: 0.52,
    rimPower: 2.35,
    minGlyph: 2,
    maxGlyph: 22,
    glyphSharpness: 0.72,
    spaceMode: 'world',
    underlayStrength: 0.8,
    edgeBoost: 0.92,
    wetSpecularity: 0.42,
    doubleSided: true,
  },
  wetStonePaver: {
    density: 2.95,
    contrast: 1.34,
    gamma: 0.88,
    primaryColor: 0x8d9aa6,
    secondaryColor: 0x101822,
    lightIntensity: 1.12,
    charScale: 0.44,
    glyphVariation: 0.18,
    lightResponse: 0.96,
    opacity: 1.0,
    rimColor: 0xbcd4e8,
    rimStrength: 0.34,
    rimPower: 2.8,
    minGlyph: 2,
    maxGlyph: 21,
    glyphSharpness: 0.72,
    spaceMode: 'world',
    underlayStrength: 0.76,
    edgeBoost: 0.78,
    wetSpecularity: 0.52,
  },
  darkWood: {
    density: 2.6,
    contrast: 1.28,
    gamma: 0.92,
    primaryColor: 0x7a604e,
    secondaryColor: 0x16100d,
    lightIntensity: 1.08,
    charScale: 0.44,
    glyphVariation: 0.14,
    lightResponse: 0.94,
    opacity: 1.0,
    rimColor: 0xc99c74,
    rimStrength: 0.28,
    rimPower: 2.8,
    minGlyph: 2,
    maxGlyph: 19,
    glyphSharpness: 0.66,
    spaceMode: 'local',
    underlayStrength: 0.78,
    edgeBoost: 0.68,
    wetSpecularity: 0.18,
  },
  shrinePillar: {
    density: 2.7,
    contrast: 1.34,
    gamma: 0.88,
    primaryColor: 0xa66154,
    secondaryColor: 0x1f1112,
    lightIntensity: 1.14,
    charScale: 0.42,
    glyphVariation: 0.12,
    lightResponse: 0.94,
    opacity: 1.0,
    rimColor: 0xf0ad7e,
    rimStrength: 0.42,
    rimPower: 2.5,
    minGlyph: 3,
    maxGlyph: 20,
    glyphSharpness: 0.7,
    spaceMode: 'local',
    underlayStrength: 0.82,
    edgeBoost: 0.75,
    wetSpecularity: 0.28,
  },
  characterCloak: {
    density: 3.35,
    contrast: 1.46,
    gamma: 0.84,
    primaryColor: 0xe6eef8,
    secondaryColor: 0x121d2c,
    lightIntensity: 1.12,
    charScale: 0.34,
    glyphVariation: 0.11,
    lightResponse: 0.9,
    opacity: 1.0,
    rimColor: 0xd4ecff,
    rimStrength: 0.76,
    rimPower: 2.15,
    minGlyph: 4,
    maxGlyph: 23,
    glyphSharpness: 0.76,
    spaceMode: 'uv',
    uvTileScale: [11, 14],
    clothSway: 0.04,
    underlayStrength: 0.78,
    edgeBoost: 0.76,
    wetSpecularity: 0.15,
  },
};

/**
 * Resolves a validated preset configuration merged with optional overrides (pure, unit-testable).
 */
export function resolveAsciiWorldPreset(
  preset: AsciiWorldPresetId,
  overrides?: Partial<AsciiWorldMaterialConfig>
): AsciiWorldMaterialConfig {
  const base = ASCII_WORLD_PRESETS[preset];
  const merged: AsciiWorldMaterialConfig = {
    ...base,
    ...overrides,
  };
  return {
    ...merged,
    density: Math.max(0.2, Math.min(8.0, merged.density)),
    contrast: Math.max(0.3, Math.min(3.5, merged.contrast)),
    gamma: Math.max(0.25, Math.min(2.5, merged.gamma)),
    lightIntensity: Math.max(0.0, Math.min(4.0, merged.lightIntensity)),
    charScale: Math.max(0.05, Math.min(4.0, merged.charScale)),
    glyphVariation: Math.max(0.0, Math.min(0.6, merged.glyphVariation)),
    lightResponse: Math.max(0.0, Math.min(1.0, merged.lightResponse)),
    opacity: Math.max(0.05, Math.min(1.0, merged.opacity)),
  };
}

/**
 * Resolves one of the 5 named architectural/character surface material presets.
 */
export function resolveAsciiMaterialPreset(
  preset: AsciiMaterialPresetId,
  overrides?: Partial<AsciiWorldMaterialConfig>
): AsciiWorldMaterialConfig {
  const base = ASCII_MATERIAL_PRESETS[preset];
  const merged: AsciiWorldMaterialConfig = {
    ...base,
    ...overrides,
  };
  return {
    ...merged,
    density: Math.max(0.2, Math.min(8.0, merged.density)),
    contrast: Math.max(0.3, Math.min(3.5, merged.contrast)),
    gamma: Math.max(0.25, Math.min(2.5, merged.gamma)),
    lightIntensity: Math.max(0.0, Math.min(4.0, merged.lightIntensity)),
    charScale: Math.max(0.05, Math.min(4.0, merged.charScale)),
    glyphVariation: Math.max(0.0, Math.min(0.6, merged.glyphVariation)),
    lightResponse: Math.max(0.0, Math.min(1.0, merged.lightResponse)),
    opacity: Math.max(0.05, Math.min(1.0, merged.opacity)),
  };
}
