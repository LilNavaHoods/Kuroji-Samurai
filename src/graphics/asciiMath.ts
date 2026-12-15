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
  glyphSharpness: 0.84,
  brightness: 0.0,
  contrast: 1.18,
  gamma: 0.96,
  highlightSoftClip: 0.68,
  scanlineIntensity: 0.04,
  grainIntensity: 0.012,
  vignetteIntensity: 0.24,
  emissiveBoost: 1.42,
  edgeStrength: 0.58,
  edgeThreshold: 0.74,
  colorMode: 'true-color',
  saturation: 1.08,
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

/**
 * Specialized 3D Surface-Space ASCII glyph ramps tuned for high-density mesh projection:
 * - Hero/NPC garments: crisp bright uppercase & structural folds (`@ # H A m n = + - : .`)
 * - Stone & Architecture: subtle lowercase charcoal surface detail (`c o u n s w a e 8 0`)
 * - Reactive Ripple Water: concentric glyph crests & vertical reflections (`# H X = - : o G a`)
 * - Typographic Dash Clones & Rings: bold kinetic symbols (`Z S M N`)
 * - ASCII Flame Particles: crisp ember & fire glyphs (`* # ^ + o`)
 */
export const SURFACE_HERO_RAMP = ' .:-=+mnuAH#@';
export const SURFACE_STONE_RAMP = ' .,:;icounswaem0';
export const SURFACE_BARK_RAMP = ' .,:;!|#';
export const SURFACE_WATER_RAMP = ' :-=+oaeX#HG';
export const SURFACE_DASH_RAMP = ' ZSMN';
export const SURFACE_FLAME_RAMP = ' .~+*^#';

export interface WaterRippleSlot {
  x: number;
  z: number;
  startTime: number;
  strength: number;
}

/**
 * Computes player facing yaw (rotation.y where local +Z points along (sin(yaw), 0, cos(yaw)))
 * from a world origin toward a cursor-aim target point on the XZ plane.
 */
export function computeAimYawFromPoints(
  originX: number,
  originZ: number,
  targetX: number,
  targetZ: number
): number | null {
  const dx = targetX - originX;
  const dz = targetZ - originZ;
  if (dx * dx + dz * dz < 1e-6) return null;
  return Math.atan2(dx, dz);
}

/**
 * Pushes a water ripple event into a fixed-size ring buffer without allocations.
 */
export function pushWaterRipple(
  ring: WaterRippleSlot[],
  nextIndex: number,
  x: number,
  z: number,
  elapsedTime: number,
  strength = 1.0
): number {
  if (ring.length === 0) return 0;
  const safeIdx = ((nextIndex % ring.length) + ring.length) % ring.length;
  const slot = ring[safeIdx];
  slot.x = x;
  slot.z = z;
  slot.startTime = elapsedTime;
  slot.strength = Math.max(0.05, Math.min(2.0, strength));
  return (safeIdx + 1) % ring.length;
}

/**
 * Pure reference evaluator matching the concentric ASCII ripple wave in ReflectiveWater / chunk water.
 */
export function evaluateWaterRippleAmplitude(
  sampleX: number,
  sampleZ: number,
  elapsedTime: number,
  ripples: readonly WaterRippleSlot[],
  maxAge = 1.4
): number {
  let energy = 0;
  for (let i = 0; i < ripples.length; i++) {
    const r = ripples[i];
    if (r.strength <= 0.001) continue;
    const age = elapsedTime - r.startTime;
    if (age < 0 || age >= maxAge) continue;
    const radius = age * 2.75 + 0.14;
    const dist = Math.hypot(sampleX - r.x, sampleZ - r.z);
    const band = Math.exp(-Math.pow((dist - radius) * 3.1, 2));
    const wave = 0.5 + 0.5 * Math.cos((dist - radius) * 14.0);
    const fade = Math.pow(1 - age / maxAge, 1.35) * r.strength;
    energy += band * (0.55 + 0.45 * wave) * fade;
  }
  return Math.min(1.5, energy);
}

export interface BloomConfig {
  threshold: number;
  strength: number;
  radius: number;
}

export const DEFAULT_BLOOM_CONFIG: BloomConfig = {
  threshold: 0.98,
  strength: 0.34,
  radius: 0.4,
};

/**
 * Pure deterministic toroidal wrap helper: maps a repeating integer grid slot `slotIndex` in `[0, span)`
 * to the nearest world cell coordinate centered around `centerIndex`.
 * Guarantees output stays strictly inside `[centerIndex - Math.floor(span / 2), centerIndex + Math.ceil(span / 2))`.
 */
export function wrapToroidalCoord(slotIndex: number, centerIndex: number, span: number): number {
  const safeSpan = Math.max(1, Math.floor(span));
  const half = Math.floor(safeSpan / 2);
  const minCell = centerIndex - half;
  const offset = (((slotIndex - minCell) % safeSpan) + safeSpan) % safeSpan;
  return minCell + offset;
}

/** Dedicated Samurai armor & footprint telemetry ASCII ramps (index 0 = space). */
export const SURFACE_CRIMSON_RAMP = ' .:-=+*168R$%#';
export const SURFACE_INDIGO_RAMP = ' .:-10*#%=X';
export const SURFACE_GOLD_RAMP = ' .:=+';
export const SURFACE_FOOTPRINT_RAMP = ' -+=08$';

export type SamuraiArmorZone = 'crimson' | 'indigo' | 'gold' | 'iron';

/**
 * Classifies a linear/sRGB albedo sample into one of the 4 Samurai multi-zone ASCII bands:
 * - `crimson`: lacquered crimson armor plates (`#%$860=+*`)
 * - `gold`: aged gold crest, rivets, and obi cord (`+:=.`)
 * - `indigo`: abyssal blue steel odoshi lacing & scabbard (`X=%#01:-`)
 * - `iron`: graphite kabuto steel, gauntlets, and war boots
 * Mirrors the GLSL `uAutoZoneFromAlbedo` classifier in `asciiSurface.frag.glsl`.
 */
export function classifyArmorZoneFromRgb(r: number, g: number, b: number): SamuraiArmorZone {
  const cr = Math.max(0, Math.min(1, r));
  const cg = Math.max(0, Math.min(1, g));
  const cb = Math.max(0, Math.min(1, b));

  // Aged Gold: warm yellow-amber high R+G, low B
  if (cr > 0.42 && cg > 0.28 && cb < cg * 0.65 && cr - cb > 0.18 && cg > cr * 0.52) {
    return 'gold';
  }
  // Crimson Lacquer: red clearly dominant over green & blue
  if (cr > cg * 1.32 && cr > cb * 1.32 && cr > 0.20) {
    return 'crimson';
  }
  // Indigo Steel: genuinely blue/cyan dominant over red (cool neutral gray stays iron)
  if (cb > cr * 1.30 && (cb - cr) > 0.10 && cb > 0.18) {
    return 'indigo';
  }
  return 'iron';
}

/**
 * Computes uniform scale factor to normalize an imported GLB character's height
 * (e.g. Mixamo cm units -> 1.85m hero scale) safely guarding against zero/degenerate boxes.
 */
export function computeNormalizedGlbScale(boxHeight: number, targetHeight = 1.85): number {
  if (!Number.isFinite(boxHeight) || boxHeight <= 1e-4) return 1.0;
  return Math.max(0.0005, Math.min(500.0, targetHeight / boxHeight));
}

export type SkinnedAnimationSlot = 'idle' | 'walk' | 'run' | 'jump' | 'dash' | 'attack' | 'cast';

/**
 * Maps arbitrary Mixamo / Blender AnimationClip names into canonical Kuroji locomotion/combat slots.
 */
export function mapClipNameToStateKey(clipName: string): SkinnedAnimationSlot | null {
  const n = clipName.trim().toLowerCase();
  if (!n) return null;
  if (/(dash|dodge|roll|evade|blink|step_fast)/.test(n)) return 'dash';
  if (/(attack|slash|swing|combo|strike|cut|melee)/.test(n)) return 'attack';
  if (/(cast|skill|spell|ability|channel|magic|power)/.test(n)) return 'cast';
  if (/(jump|fall|air|leap|land)/.test(n)) return 'jump';
  if (/(run|sprint|jog|charge)/.test(n)) return 'run';
  if (/(walk|stride|move|locomotion)/.test(n)) return 'walk';
  if (/(idle|stand|breath|wait|guard|ready)/.test(n)) return 'idle';
  return null;
}

/**
 * Dedicated 16-glyph monumental ASCII Spell VFX strip atlas:
 *  0:' '  1:'-'  2:'='  3:'/'  4:'\'  5:'|'  6:'I'  7:'['
 *  8:']'  9:'0' 10:'8' 11:'#' 12:'%' 13:'@' 14:'*' 15:'+'
 */
export const SURFACE_SPELL_RAMP = ' -=/\\|I[]08#%@*+';

export type SpellKey = 'flameCurtain' | 'spiritPillars' | 'runeNova';
export type SpellType = 'sword_slash' | 'flame_curtain' | 'spirit_pillars' | 'rune_nova';

export interface SpellDefinition {
  key: SpellKey;
  type: SpellType;
  hotkey: 'Q' | 'E' | 'R';
  label: string;
  iconGlyph: string;
  cooldown: number;
  radius: number;
  range: number;
  damage: number;
  knockback: number;
}

export const SPELL_DEFINITIONS: Readonly<Record<SpellKey, SpellDefinition>> = {
  flameCurtain: {
    key: 'flameCurtain',
    type: 'flame_curtain',
    hotkey: 'Q',
    label: 'Chamas',
    iconGlyph: '|#%',
    cooldown: 3.5,
    radius: 8.0,
    range: 8.0,
    damage: 42,
    knockback: 6.5,
  },
  spiritPillars: {
    key: 'spiritPillars',
    type: 'spirit_pillars',
    hotkey: 'E',
    label: 'Pilares',
    iconGlyph: '[|]',
    cooldown: 4.5,
    radius: 4.8,
    range: 10.5,
    damage: 56,
    knockback: 5.0,
  },
  runeNova: {
    key: 'runeNova',
    type: 'rune_nova',
    hotkey: 'R',
    label: 'Selo',
    iconGlyph: '(@)',
    cooldown: 6.0,
    radius: 6.8,
    range: 0.0,
    damage: 75,
    knockback: 11.5,
  },
};

export interface SpellCooldownState {
  remaining: number;
  duration: number;
  ready: boolean;
}

export interface SpellCooldownMap {
  flameCurtain: SpellCooldownState;
  spiritPillars: SpellCooldownState;
  runeNova: SpellCooldownState;
}

export function createInitialSpellCooldowns(): SpellCooldownMap {
  return {
    flameCurtain: { remaining: 0, duration: SPELL_DEFINITIONS.flameCurtain.cooldown, ready: true },
    spiritPillars: { remaining: 0, duration: SPELL_DEFINITIONS.spiritPillars.cooldown, ready: true },
    runeNova: { remaining: 0, duration: SPELL_DEFINITIONS.runeNova.cooldown, ready: true },
  };
}

export function stepSpellCooldowns(state: SpellCooldownMap, dt: number): boolean {
  const safeDt = Math.max(0, Math.min(dt, 0.1));
  let changed = false;
  const keys: SpellKey[] = ['flameCurtain', 'spiritPillars', 'runeNova'];
  for (let i = 0; i < keys.length; i++) {
    const slot = state[keys[i]];
    if (slot.remaining > 0) {
      slot.remaining = Math.max(0, slot.remaining - safeDt);
      if (slot.remaining <= 1e-4) {
        slot.remaining = 0;
        slot.ready = true;
      }
      changed = true;
    }
  }
  return changed;
}

export function triggerSpellCooldown(state: SpellCooldownMap, key: SpellKey): boolean {
  const slot = state[key];
  if (!slot.ready || slot.remaining > 0) return false;
  slot.remaining = slot.duration;
  slot.ready = false;
  return true;
}

/**
 * Resolves a spell target coordinate on the XZ plane clamped to `maxRange` from the caster.
 * Falls back to `defaultForwardDist` along caster `yaw` when cursor coordinates are omitted.
 */
export function computeClampedSpellTarget(
  originX: number,
  originZ: number,
  yaw: number,
  cursorX: number | undefined,
  cursorZ: number | undefined,
  maxRange: number,
  defaultForwardDist = 5.2
): { x: number; z: number; yaw: number } {
  const safeMax = Math.max(0, maxRange);
  if (safeMax <= 1e-4) {
    return { x: originX, z: originZ, yaw };
  }
  if (typeof cursorX === 'number' && typeof cursorZ === 'number' && Number.isFinite(cursorX) && Number.isFinite(cursorZ)) {
    const dx = cursorX - originX;
    const dz = cursorZ - originZ;
    const dist = Math.hypot(dx, dz);
    if (dist > 0.25) {
      const clampedDist = Math.min(dist, safeMax);
      const scale = clampedDist / dist;
      return {
        x: originX + dx * scale,
        z: originZ + dz * scale,
        yaw: Math.atan2(dx, dz),
      };
    }
  }
  const dist = Math.min(defaultForwardDist, safeMax);
  return {
    x: originX + Math.sin(yaw) * dist,
    z: originZ + Math.cos(yaw) * dist,
    yaw,
  };
}

/**
 * Crisp attack/exponential-decay envelope [0..1] for brief chromatic aberration impact pulses.
 */
export function computeChromaticPulseEnvelope(elapsed: number, duration = 0.28): number {
  if (elapsed < 0 || duration <= 0 || elapsed >= duration) return 0;
  const t = elapsed / duration;
  const attack = Math.min(1, t / 0.12);
  const decay = Math.pow(1 - t, 1.85);
  return Math.max(0, Math.min(1, attack * decay));
}

export interface FountainSpec {
  x: number;
  y: number;
  z: number;
  scale?: number;
}

export interface BrazierSpec {
  id?: string;
  x: number;
  y: number;
  z: number;
  scale?: number;
  /** Whether this brazier registers a flickering PointLight in SceneLightRegistry. */
  registerLight?: boolean;
  lightIntensity?: number;
  lightDistance?: number;
}

export interface BannerSpec {
  x: number;
  y: number;
  z: number;
  yaw?: number;
  scale?: number;
}

/**
 * Pure deterministic organic flame flicker factor bounded strictly within [0.80, 1.24].
 */
export function computeBrazierFlicker(elapsedTime: number, phaseSeed: number): number {
  const t = elapsedTime + phaseSeed * 1.73;
  const wave =
    Math.sin(t * 7.3) * 0.48 +
    Math.sin(t * 13.7 + 1.1) * 0.32 +
    Math.cos(t * 21.1 + phaseSeed * 3.1) * 0.2;
  return Math.max(0.8, Math.min(1.24, 1.02 + wave * 0.22));
}

/**
 * Pure smooth combat spell zoom-out multiplier (+12% default peak distance boost).
 * Rises quickly at cast onset, holds wide framing through the monumental peak, then eases cleanly back to 1.0.
 */
export function computeSpellZoomMultiplier(
  elapsedSinceCast: number,
  duration: number,
  peakBoost = 0.12
): number {
  if (duration <= 0 || elapsedSinceCast <= 0 || elapsedSinceCast >= duration) {
    return 1.0;
  }
  const u = elapsedSinceCast / duration;
  let envelope: number;
  if (u < 0.18) {
    const t = u / 0.18;
    envelope = 1.0 - Math.pow(1.0 - t, 3);
  } else if (u < 0.58) {
    envelope = 1.0;
  } else {
    const t = (u - 0.58) / 0.42;
    envelope = 0.5 * (1.0 + Math.cos(t * Math.PI));
  }
  return 1.0 + Math.max(0, peakBoost) * Math.max(0, Math.min(1, envelope));
}
