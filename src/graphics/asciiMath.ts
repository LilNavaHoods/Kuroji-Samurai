export const DEFAULT_ASCII_RAMP = ' .:-=+*#%@';

export type AsciiCharsetId = 'precision' | 'classic' | 'minimal' | 'blocks';
export type AsciiColorMode = 'true-color' | 'teal-amber' | 'matrix' | 'mono';
export type GrassGlyphMode = 'I' | 'I|i' | 'I|/\\';

/**
 * 5-row multi-semantic ASCII glyph atlas definition (16 glyphs per row, ordered by visual density):
 * Kept exported for backward compatibility and classic semantic preset.
 */
export const SEMANTIC_ASCII_ROWS: readonly string[] = [
  ' .,:;-=+csuo%$#@',
  ' .,:;-_=~csuo=#@',
  " .,'^|/\\vYit%+#@",
  ' .:+*oxX%8&$#@WM',
  '|_/\\-=+*#       ',
];

export const SEMANTIC_ATLAS_COLS = 16;
export const SEMANTIC_ATLAS_ROWS = 5;

export const PRECISION_ATLAS_COLS = 32;

/**
 * Calibrated selectable charsets ordered from lightest ink coverage (' ') to densest.
 * `precision` is additionally ink-density calibrated at canvas rasterization time.
 */
export const ASCII_CHARSETS: Readonly<Record<AsciiCharsetId, string>> = {
  precision: " .'`^,:;!i~-_+<>r/\\|vuxz1tJCO0Qmwk#8%B@",
  classic: ' .,:;-=+*csuo%$#@',
  minimal: ' .·:-=+*#%@',
  blocks: ' .:-=+≡▒▓█',
};

/**
 * Dedicated 3D overlapping character set for Layer-2 grass, canopy, and rain glyphs.
 * Index map:
 *  0:'I', 1:'|', 2:'i', 3:'/', 4:'\\', 5:'^', 6:'*', 7:'v', 8:'~', 9:'+', 10:':', 11:"'"
 */
export const FOLIAGE_GLYPH_CHARS = "I|i/\\^*v~+:'";

export type SemanticGlyphFamily = 0 | 1 | 2 | 3;

export interface AsciiCalibrationConfig {
  cellWidth: number;
  cellHeight: number;
  renderScale: number;
  charset: AsciiCharsetId;
  glyphSharpness: number;
  brightness: number;
  contrast: number;
  gamma: number;
  highlightSoftClip: number;
  scanlineIntensity: number;
  grainIntensity: number;
  vignetteIntensity: number;
  emissiveBoost: number;
  edgeStrength: number;
  edgeThreshold: number;
  colorMode: AsciiColorMode;
  saturation: number;
}

export const DEFAULT_ASCII_CALIBRATION: AsciiCalibrationConfig = {
  cellWidth: 3.2,
  cellHeight: 4.8,
  renderScale: 1.0,
  charset: 'precision',
  glyphSharpness: 0.72,
  brightness: 0.0,
  contrast: 1.14,
  gamma: 0.98,
  highlightSoftClip: 0.68,
  scanlineIntensity: 0.04,
  grainIntensity: 0.012,
  vignetteIntensity: 0.24,
  emissiveBoost: 1.42,
  edgeStrength: 0.54,
  edgeThreshold: 0.76,
  colorMode: 'true-color',
  saturation: 1.06,
};

export interface GridDimensions {
  cols: number;
  rows: number;
  totalCells: number;
}

/**
 * Builds the 5 semantic rows for a given charset ID (Rows 0..3 = Architecture, Water,
 * Vegetation, Hero/VFX; Row 4 = Directional Contour Glyphs | _ / \).
 */
export function getCharsetSemanticRows(charset: AsciiCharsetId): {
  rows: string[];
  activeCols: number;
} {
  if (charset === 'precision') {
    // 32-step precision ramps
    const arch = " .'`^,:;!i~-_+r/\\|vuxz1tJCLQ0Zmw#8%B@".slice(0, 32);
    const water = " .'`,-_:;~==--__~~==ccssuuoo==##".slice(0, 32);
    const veg = " .'`^,:;|/\\i!vYt+rxn*#8%B@WM&$$#".slice(0, 32);
    const hero = " .'`+:*oxX%8&$#@WM0OQZCLJtvx#%&@".slice(0, 32);
    const edge = '|_/\\-=+*#'.padEnd(32, ' ');
    return { rows: [arch, water, veg, hero, edge], activeCols: 32 };
  }

  if (charset === 'classic') {
    const base = ASCII_CHARSETS.classic; // 17 chars -> take 16 calibrated
    const cols = 16;
    return {
      rows: [
        base.slice(0, cols),
        SEMANTIC_ASCII_ROWS[1],
        SEMANTIC_ASCII_ROWS[2],
        SEMANTIC_ASCII_ROWS[3],
        SEMANTIC_ASCII_ROWS[4],
      ],
      activeCols: cols,
    };
  }

  const single = ASCII_CHARSETS[charset];
  const cols = single.length;
  const edge = '|_/\\'.padEnd(cols, ' ').slice(0, cols);
  return {
    rows: [single, single, single, single, edge],
    activeCols: cols,
  };
}

/**
 * Computes perceived Rec.709 luminance from normalized linear/sRGB channels.
 */
export function computeLuminance(r: number, g: number, b: number): number {
  const cr = Math.max(0, r);
  const cg = Math.max(0, g);
  const cb = Math.max(0, b);
  return 0.2126 * cr + 0.7152 * cg + 0.0722 * cb;
}

/**
 * Soft-knee highlight compression (`luma / (1 + luma * knee)`) normalized so highlights
 * retain internal tonal gradations instead of clipping into flat blocks of '@' or '#'.
 */
export function applyHighlightSoftKnee(luminance: number, knee: number): number {
  const safeLuma = Math.max(0, luminance);
  const safeKnee = Math.max(0, knee);
  if (safeKnee <= 0.0001) return Math.min(1, safeLuma);
  const compressed = safeLuma / (1.0 + safeLuma * safeKnee);
  const normAtOne = 1.0 / (1.0 + safeKnee);
  // Keep gentle headroom at peak so only true specular/emissive peaks hit the very top glyph
  return Math.min(1, Math.max(0, compressed / Math.max(normAtOne * 1.04, 0.0001)));
}

/**
 * Applies gamma + contrast calibration matching ascii.frag.glsl.
 */
export function calibrateLuminance(
  luminance: number,
  gamma: number,
  contrast: number,
  brightness = 0,
  highlightSoftClip = 0
): number {
  const safeLuma = Math.max(0, luminance + brightness);
  const safeGamma = Math.max(0.1, gamma);
  const safeContrast = Math.max(0.1, contrast);
  const curved = Math.pow(safeLuma, safeGamma) * safeContrast;
  if (highlightSoftClip > 0.0001) {
    return applyHighlightSoftKnee(curved, highlightSoftClip);
  }
  return Math.min(1, Math.max(0, curved));
}

/**
 * Maps a calibrated [0, 1] luminance value to an ordered glyph index in [0, glyphCount - 1].
 */
export function mapLuminanceToGlyphIndex(
  calibratedLuminance: number,
  glyphCount: number
): number {
  if (glyphCount <= 1) return 0;
  const clamped = Math.min(0.9999, Math.max(0, calibratedLuminance));
  return Math.floor(clamped * glyphCount);
}

/**
 * Maps calibrated luminance directly to a character from the provided ramp.
 */
export function mapLuminanceToChar(
  calibratedLuminance: number,
  ramp: string = DEFAULT_ASCII_RAMP
): string {
  if (ramp.length === 0) return ' ';
  const idx = mapLuminanceToGlyphIndex(calibratedLuminance, ramp.length);
  return ramp[idx] ?? ' ';
}

/**
 * Maps a Sobel gradient vector (gx, gy) to a directional contour glyph index in Row 4:
 * 0 -> '|' (vertical edge), 1 -> '_' (horizontal edge), 2 -> '/' (pos diagonal), 3 -> '\' (neg diagonal).
 */
export function classifyEdgeDirectionIndex(gx: number, gy: number): 0 | 1 | 2 | 3 {
  const angle = Math.atan2(gy, gx);
  const absAngle = Math.abs(angle);
  const deg = (absAngle * 180) / Math.PI;

  if (deg < 22.5 || deg >= 157.5) {
    return 0; // '|'
  }
  if (deg >= 67.5 && deg < 112.5) {
    return 1; // '_'
  }
  return gx * gy > 0 ? 3 : 2; // '\' or '/'
}

/**
 * Computes a smooth glitch transition pulse envelope [0..1] for elapsed time since trigger.
 */
export function computeGlitchPulseEnvelope(elapsedSinceTrigger: number, duration = 0.35): number {
  if (elapsedSinceTrigger < 0 || duration <= 0 || elapsedSinceTrigger >= duration) return 0;
  const t = elapsedSinceTrigger / duration;
  const attack = Math.min(1, t / 0.14);
  const decay = Math.pow(1 - t, 1.45);
  return Math.max(0, Math.min(1, attack * decay));
}

/**
 * Computes physical ASCII grid cell counts for a viewport and cell size.
 */
export function computeAsciiGridDimensions(
  pixelWidth: number,
  pixelHeight: number,
  cellWidth: number,
  cellHeight: number
): GridDimensions {
  const safeCellW = Math.max(1, cellWidth);
  const safeCellH = Math.max(1, cellHeight);
  const cols = Math.max(1, Math.floor(Math.max(1, pixelWidth) / safeCellW));
  const rows = Math.max(1, Math.floor(Math.max(1, pixelHeight) / safeCellH));
  return {
    cols,
    rows,
    totalCells: cols * rows,
  };
}

/**
 * Converts a world-space coordinate (x, z) to chunk coordinates for chunkSize (default 32).
 */
export function worldToChunkCoords(
  worldX: number,
  worldZ: number,
  chunkSize: number = 32
): { chunkX: number; chunkZ: number } {
  const safeSize = Math.max(1, chunkSize);
  return {
    chunkX: Math.floor(worldX / safeSize),
    chunkZ: Math.floor(worldZ / safeSize),
  };
}

/**
 * Maps calibrated luminance [0, 1] into a constrained glyph band [minGlyph, maxGlyph],
 * matching the band selection in asciiSurface.frag.glsl.
 */
export function mapLuminanceToGlyphBand(
  calibratedLuminance: number,
  minGlyph: number,
  maxGlyph: number,
  glyphCount: number
): number {
  const maxAllowed = Math.max(0, glyphCount - 1);
  const clampedMin = Math.min(maxAllowed, Math.max(0, Math.floor(minGlyph)));
  const clampedMax = Math.min(maxAllowed, Math.max(clampedMin, Math.floor(maxGlyph)));
  const span = Math.max(1, clampedMax - clampedMin + 1);
  const t = Math.min(0.9999, Math.max(0, calibratedLuminance));
  return clampedMin + Math.floor(t * span);
}

/**
 * Computes smooth windowed inverse-distance attenuation matching asciiSurface.frag.glsl.
 */
export function computePointLightAttenuation(
  distance: number,
  maxDistance: number,
  decay: number = 1.5
): number {
  if (distance < 0 || maxDistance <= 0 || distance >= maxDistance) return 0;
  const normDist = Math.min(1, Math.max(0, distance / maxDistance));
  const smoothFalloff = Math.pow(1 - normDist * normDist, 2);
  return smoothFalloff / (1 + Math.pow(distance, Math.max(decay, 1)) * 0.14);
}
