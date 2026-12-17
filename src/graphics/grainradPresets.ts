export type GrainradColorMode =
  | 'rgb'
  | 'dark_fantasy'
  | 'monochrome'
  | 'grayscale'
  | 'limited';

export type GrainradRenderMode =
  | 'ascii'
  | 'halftone'
  | 'crosshatch'
  | 'contour'
  | 'noise_field'
  | 'threshold';

export type GrainradDitherAlgorithm = 'bayer' | 'noise' | 'hybrid';

export type GrainradCharsetId = 'grainrad' | 'dense' | 'classic' | 'blocks' | 'runic';

export type GrainradMonochromeTint = 'bone' | 'jade' | 'amber' | 'crimson';

export type GrainradPresetId =
  | 'dark_fantasy'
  | 'grainrad_classic'
  | 'high_density'
  | 'cinematic'
  | 'monochrome_dither'
  | 'high_contrast'
  | 'color_ascii';

export interface GrainradSettings {
  presetId: GrainradPresetId;
  asciiScale: number;
  characterSpacing: number;
  outputWidth: number;
  characterSetId: GrainradCharsetId;
  brightness: number;
  contrast: number;
  saturation: number;
  hue: number;
  sharpness: number;
  gamma: number;
  ditheringIntensity: number;
  edgeDetectionIntensity: number;
  colorMode: GrainradColorMode;
  backgroundIntensity: number;
  renderMode: GrainradRenderMode;
  ditherAlgorithm: GrainradDitherAlgorithm;
  temporalStability: number;
  bloomIntensity: number;
  monochromeTint: GrainradMonochromeTint;
  pixelSorting: boolean;
  matrixRain: boolean;
}

export interface GrainradCharacterSetDefinition {
  id: GrainradCharsetId;
  label: string;
  chars: string;
}

export interface GlyphDensityEntry {
  char: string;
  density: number;
  originalIndex?: number;
}

export interface GrainradCellDimensions {
  cellW: number;
  cellH: number;
}

export const GRAINRAD_CHARACTER_SETS: Readonly<
  Record<GrainradCharsetId, GrainradCharacterSetDefinition>
> = {
  grainrad: {
    id: 'grainrad',
    label: 'Grainrad',
    chars: ' .,:;irsXA253hMHGS#9B&@',
  },
  dense: {
    id: 'dense',
    label: 'Dense 70',
    chars: " .'`^\",:;Il!i><~+_-?][}{1)(|/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$",
  },
  classic: {
    id: 'classic',
    label: 'Classic 10',
    chars: ' .:-=+*#%@',
  },
  blocks: {
    id: 'blocks',
    label: 'Blocks',
    chars: ' .:-=+░▒▓█',
  },
  runic: {
    id: 'runic',
    label: 'Runic',
    chars: ' .·:;+x*oaucnosS8D#9B@',
  },
};

export const GRAINRAD_PRESETS: Readonly<Record<GrainradPresetId, GrainradSettings>> = {
  dark_fantasy: {
    presetId: 'dark_fantasy',
    asciiScale: 4.5,
    characterSpacing: 0.94,
    outputWidth: 320,
    characterSetId: 'runic',
    brightness: 0.05,
    contrast: 1.32,
    saturation: 1.28,
    hue: 0,
    sharpness: 1.15,
    gamma: 0.88,
    ditheringIntensity: 0.30,
    edgeDetectionIntensity: 0.62,
    colorMode: 'dark_fantasy',
    backgroundIntensity: 0.06,
    renderMode: 'ascii',
    ditherAlgorithm: 'hybrid',
    temporalStability: 0.54,
    bloomIntensity: 0.65,
    monochromeTint: 'bone',
    pixelSorting: false,
    matrixRain: false,
  },
  grainrad_classic: {
    presetId: 'grainrad_classic',
    asciiScale: 5.5,
    characterSpacing: 0.98,
    outputWidth: 270,
    characterSetId: 'grainrad',
    brightness: 0.04,
    contrast: 1.30,
    saturation: 1.0,
    hue: 0,
    sharpness: 1.10,
    gamma: 0.96,
    ditheringIntensity: 0.45,
    edgeDetectionIntensity: 0.68,
    colorMode: 'rgb',
    backgroundIntensity: 0.05,
    renderMode: 'ascii',
    ditherAlgorithm: 'bayer',
    temporalStability: 0.60,
    bloomIntensity: 0.42,
    monochromeTint: 'bone',
    pixelSorting: false,
    matrixRain: false,
  },
  high_density: {
    presetId: 'high_density',
    asciiScale: 3.5,
    characterSpacing: 0.92,
    outputWidth: 400,
    characterSetId: 'dense',
    brightness: 0.06,
    contrast: 1.34,
    saturation: 1.20,
    hue: 0,
    sharpness: 1.30,
    gamma: 0.92,
    ditheringIntensity: 0.22,
    edgeDetectionIntensity: 0.48,
    colorMode: 'rgb',
    backgroundIntensity: 0.06,
    renderMode: 'ascii',
    ditherAlgorithm: 'hybrid',
    temporalStability: 0.62,
    bloomIntensity: 0.48,
    monochromeTint: 'bone',
    pixelSorting: false,
    matrixRain: false,
  },
  cinematic: {
    presetId: 'cinematic',
    asciiScale: 5.0,
    characterSpacing: 0.96,
    outputWidth: 295,
    characterSetId: 'grainrad',
    brightness: 0.03,
    contrast: 1.44,
    saturation: 1.35,
    hue: -4,
    sharpness: 0.95,
    gamma: 0.88,
    ditheringIntensity: 0.32,
    edgeDetectionIntensity: 0.56,
    colorMode: 'dark_fantasy',
    backgroundIntensity: 0.09,
    renderMode: 'ascii',
    ditherAlgorithm: 'noise',
    temporalStability: 0.72,
    bloomIntensity: 0.85,
    monochromeTint: 'amber',
    pixelSorting: false,
    matrixRain: false,
  },
  monochrome_dither: {
    presetId: 'monochrome_dither',
    asciiScale: 5.0,
    characterSpacing: 0.95,
    outputWidth: 300,
    characterSetId: 'grainrad',
    brightness: 0.05,
    contrast: 1.50,
    saturation: 0.0,
    hue: 0,
    sharpness: 1.25,
    gamma: 0.94,
    ditheringIntensity: 0.68,
    edgeDetectionIntensity: 0.76,
    colorMode: 'monochrome',
    backgroundIntensity: 0.03,
    renderMode: 'ascii',
    ditherAlgorithm: 'bayer',
    temporalStability: 0.58,
    bloomIntensity: 0.35,
    monochromeTint: 'bone',
    pixelSorting: false,
    matrixRain: false,
  },
  high_contrast: {
    presetId: 'high_contrast',
    asciiScale: 4.5,
    characterSpacing: 0.95,
    outputWidth: 325,
    characterSetId: 'classic',
    brightness: 0.04,
    contrast: 1.82,
    saturation: 1.08,
    hue: 0,
    sharpness: 1.50,
    gamma: 0.85,
    ditheringIntensity: 0.40,
    edgeDetectionIntensity: 1.05,
    colorMode: 'grayscale',
    backgroundIntensity: 0.02,
    renderMode: 'ascii',
    ditherAlgorithm: 'bayer',
    temporalStability: 0.52,
    bloomIntensity: 0.52,
    monochromeTint: 'bone',
    pixelSorting: false,
    matrixRain: false,
  },
  color_ascii: {
    presetId: 'color_ascii',
    asciiScale: 4.5,
    characterSpacing: 0.95,
    outputWidth: 320,
    characterSetId: 'grainrad',
    brightness: 0.06,
    contrast: 1.28,
    saturation: 1.62,
    hue: 0,
    sharpness: 1.08,
    gamma: 0.95,
    ditheringIntensity: 0.32,
    edgeDetectionIntensity: 0.48,
    colorMode: 'rgb',
    backgroundIntensity: 0.11,
    renderMode: 'ascii',
    ditherAlgorithm: 'hybrid',
    temporalStability: 0.58,
    bloomIntensity: 0.68,
    monochromeTint: 'jade',
    pixelSorting: false,
    matrixRain: false,
  },
};

export const GRAINRAD_COLOR_MODE_INDEX: Readonly<Record<GrainradColorMode, number>> = {
  rgb: 0,
  dark_fantasy: 1,
  monochrome: 2,
  grayscale: 3,
  limited: 4,
};

export const GRAINRAD_RENDER_MODE_INDEX: Readonly<Record<GrainradRenderMode, number>> = {
  ascii: 0,
  halftone: 1,
  crosshatch: 2,
  contour: 3,
  noise_field: 4,
  threshold: 5,
};

export const GRAINRAD_DITHER_ALGO_INDEX: Readonly<Record<GrainradDitherAlgorithm, number>> = {
  bayer: 0,
  noise: 1,
  hybrid: 2,
};

export const GRAINRAD_MONO_TINT_RGB: Readonly<
  Record<GrainradMonochromeTint, readonly [number, number, number]>
> = {
  bone: [0.91, 0.89, 0.84],
  jade: [0.58, 0.92, 0.72],
  amber: [0.98, 0.74, 0.42],
  crimson: [0.96, 0.42, 0.48],
};

const BAYER_4X4_MATRIX: readonly number[] = [
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5,
];

function clampFinite(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function isGrainradPresetId(value: unknown): value is GrainradPresetId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(GRAINRAD_PRESETS, value);
}

function isGrainradCharsetId(value: unknown): value is GrainradCharsetId {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(GRAINRAD_CHARACTER_SETS, value)
  );
}

function isGrainradColorMode(value: unknown): value is GrainradColorMode {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(GRAINRAD_COLOR_MODE_INDEX, value)
  );
}

function isGrainradRenderMode(value: unknown): value is GrainradRenderMode {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(GRAINRAD_RENDER_MODE_INDEX, value)
  );
}

function isGrainradDitherAlgorithm(value: unknown): value is GrainradDitherAlgorithm {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(GRAINRAD_DITHER_ALGO_INDEX, value)
  );
}

function isGrainradMonochromeTint(value: unknown): value is GrainradMonochromeTint {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(GRAINRAD_MONO_TINT_RGB, value)
  );
}

export function getGrainradPresetSettings(
  id: GrainradPresetId = 'dark_fantasy'
): GrainradSettings {
  const resolvedId: GrainradPresetId = isGrainradPresetId(id) ? id : 'dark_fantasy';
  return { ...GRAINRAD_PRESETS[resolvedId] };
}

export function sanitizeGrainradSettings(
  partial?: Partial<GrainradSettings> | null
): GrainradSettings {
  const presetId: GrainradPresetId =
    partial && isGrainradPresetId(partial.presetId) ? partial.presetId : 'dark_fantasy';
  const base = GRAINRAD_PRESETS[presetId];

  if (!partial) {
    return { ...base };
  }

  return {
    presetId,
    asciiScale: clampFinite(partial.asciiScale, 3.0, 14.0, base.asciiScale),
    characterSpacing: clampFinite(partial.characterSpacing, 0.75, 1.4, base.characterSpacing),
    outputWidth: Math.round(clampFinite(partial.outputWidth, 80, 440, base.outputWidth)),
    characterSetId: isGrainradCharsetId(partial.characterSetId)
      ? partial.characterSetId
      : base.characterSetId,
    brightness: clampFinite(partial.brightness, -0.35, 0.35, base.brightness),
    contrast: clampFinite(partial.contrast, 0.6, 2.2, base.contrast),
    saturation: clampFinite(partial.saturation, 0, 2.2, base.saturation),
    hue: clampFinite(partial.hue, -180, 180, base.hue),
    sharpness: clampFinite(partial.sharpness, 0, 2.0, base.sharpness),
    gamma: clampFinite(partial.gamma, 0.5, 2.2, base.gamma),
    ditheringIntensity: clampFinite(partial.ditheringIntensity, 0, 1.0, base.ditheringIntensity),
    edgeDetectionIntensity: clampFinite(
      partial.edgeDetectionIntensity,
      0,
      1.5,
      base.edgeDetectionIntensity
    ),
    colorMode: isGrainradColorMode(partial.colorMode) ? partial.colorMode : base.colorMode,
    backgroundIntensity: clampFinite(
      partial.backgroundIntensity,
      0,
      0.45,
      base.backgroundIntensity
    ),
    renderMode: isGrainradRenderMode(partial.renderMode) ? partial.renderMode : base.renderMode,
    ditherAlgorithm: isGrainradDitherAlgorithm(partial.ditherAlgorithm)
      ? partial.ditherAlgorithm
      : base.ditherAlgorithm,
    temporalStability: clampFinite(partial.temporalStability, 0, 0.92, base.temporalStability),
    bloomIntensity: clampFinite(partial.bloomIntensity, 0, 1.2, base.bloomIntensity),
    monochromeTint: isGrainradMonochromeTint(partial.monochromeTint)
      ? partial.monochromeTint
      : base.monochromeTint,
    pixelSorting:
      typeof partial.pixelSorting === 'boolean' ? partial.pixelSorting : base.pixelSorting,
    matrixRain: typeof partial.matrixRain === 'boolean' ? partial.matrixRain : base.matrixRain,
  };
}

export function sampleBayer4x4(x: number, y: number): number {
  const fx = Number.isFinite(x) ? Math.floor(x) : 0;
  const fy = Number.isFinite(y) ? Math.floor(y) : 0;
  const ix = ((fx % 4) + 4) % 4;
  const iy = ((fy % 4) + 4) % 4;
  return BAYER_4X4_MATRIX[iy * 4 + ix] / 16.0;
}

export function sortGlyphsByDensity(entries: readonly GlyphDensityEntry[]): GlyphDensityEntry[] {
  return entries
    .map((entry, idx) => ({
      entry,
      order: entry.originalIndex ?? idx,
      density:
        entry.char === ' '
          ? -1
          : Number.isFinite(entry.density)
            ? entry.density
            : 0,
    }))
    .sort((a, b) => {
      if (a.density !== b.density) {
        return a.density - b.density;
      }
      return a.order - b.order;
    })
    .map((item) => ({
      char: item.entry.char,
      density: item.entry.char === ' ' ? 0 : Math.max(0, Number.isFinite(item.entry.density) ? item.entry.density : 0),
      originalIndex: item.order,
    }));
}

export function selectStabilizedGlyphIndex(
  luminance: number,
  prevIndex: number,
  glyphCount: number,
  stability: number
): number {
  const count = Math.max(1, Number.isFinite(glyphCount) ? Math.floor(glyphCount) : 1);
  const maxIndex = count - 1;
  if (maxIndex === 0) return 0;

  const luma = clampFinite(luminance, 0, 1, 0);
  const stab = clampFinite(stability, 0, 0.92, 0);
  const continuousIndex = luma * maxIndex;
  const targetIndex = Math.max(0, Math.min(maxIndex, Math.round(continuousIndex)));

  if (!Number.isFinite(prevIndex) || prevIndex < 0 || prevIndex > maxIndex || stab <= 0.001) {
    return targetIndex;
  }

  const clampedPrev = Math.round(prevIndex);
  const hysteresisHalfBand = 0.5 + stab * 0.45;
  if (Math.abs(continuousIndex - clampedPrev) <= hysteresisHalfBand) {
    return clampedPrev;
  }
  return targetIndex;
}

export function computeGrainradCellSize(
  viewportWidth: number,
  clientWidth: number,
  settings: Pick<GrainradSettings, 'outputWidth' | 'asciiScale' | 'characterSpacing'>
): GrainradCellDimensions {
  const safeViewportWidth =
    Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1;
  const safeClientWidth =
    Number.isFinite(clientWidth) && clientWidth > 0 ? clientWidth : safeViewportWidth;

  const dprScale = safeViewportWidth / Math.max(1, safeClientWidth || safeViewportWidth);
  const widthDrivenCell = safeViewportWidth / Math.max(80, settings.outputWidth);
  const scaleDrivenCell = settings.asciiScale * dprScale;
  const cellW = Math.max(
    3.0,
    (widthDrivenCell * 0.45 + scaleDrivenCell * 0.55) * settings.characterSpacing
  );
  const cellH = cellW * 1.32;

  return { cellW, cellH };
}
