import * as THREE from 'three';
import {
  AsciiCharsetId,
  DEFAULT_ASCII_RAMP,
  FOLIAGE_GLYPH_CHARS,
  SEMANTIC_ASCII_ROWS,
  SEMANTIC_ATLAS_COLS,
  SURFACE_BARK_RAMP,
  SURFACE_CRIMSON_RAMP,
  SURFACE_DASH_RAMP,
  SURFACE_FLAME_RAMP,
  SURFACE_FOOTPRINT_RAMP,
  SURFACE_GOLD_RAMP,
  SURFACE_HERO_RAMP,
  SURFACE_INDIGO_RAMP,
  SURFACE_SPELL_RAMP,
  SURFACE_STONE_RAMP,
  SURFACE_WATER_RAMP,
  getCharsetSemanticRows,
} from './asciiMath';
import {
  GRAINRAD_CHARACTER_SETS,
  GrainradCharsetId,
  GlyphDensityEntry,
  sortGlyphsByDensity,
} from './grainradPresets';

export const RICH_SURFACE_ASCII_RAMP = ' .,:;-~=+*<>rcso0aex#%&@';

export interface GrainradStripAtlasResult {
  texture: THREE.CanvasTexture;
  rampCount: number;
  totalGlyphs: number;
  orderedChars: string;
  dispose: () => void;
}

export interface SurfaceAtlasBundle {
  heroAtlas: GlyphAtlasGenerator;
  stoneAtlas: GlyphAtlasGenerator;
  barkAtlas: GlyphAtlasGenerator;
  waterAtlas: GlyphAtlasGenerator;
  dashAtlas: GlyphAtlasGenerator;
  flameAtlas: GlyphAtlasGenerator;
  dispose: () => void;
}

export interface SamuraiArmorAtlasBundle {
  crimsonAtlas: GlyphAtlasGenerator;
  indigoAtlas: GlyphAtlasGenerator;
  goldAtlas: GlyphAtlasGenerator;
  footprintAtlas: GlyphAtlasGenerator;
  dispose: () => void;
}

export interface GlyphAtlasOptions {
  ramp?: string;
  /** Optional multi-row semantic character sets (each row normalized to equal column count). */
  rows?: readonly string[];
  glyphWidth?: number;
  glyphHeight?: number;
  fontFamily?: string;
  fontWeight?: number;
  maxAnisotropy?: number;
  /** Adds subtle stroke reinforcement so fine punctuation/slashes remain sharp at micro cell sizes. */
  strokeReinforcement?: number;
  /** Uses LinearFilter on screenTexture (ideal for Micro-HD 3–6px cells paired with shader sharpness). */
  linearScreenFilter?: boolean;
  /** Measures real rendered canvas ink coverage and sorts each tonal row (0..3) strictly ascending. */
  sortRowsByInkDensity?: boolean;
}

/**
 * High-resolution monospace glyph atlas generator supporting:
 * - High-density multi-charset screen-space ASCII atlases (`24×32` px per glyph, optional real
 *   canvas ink-density calibration) so 3px–6px micro-cells remain razor-sharp and legible.
 * - Dedicated 3D foliage/rain character atlas (`48×64` px per glyph for overlapping `I`, `|`, `i`,
 *   `/`, `\`, `^`, `*`, `v`, `~`, `+`, `:`, `'`).
 * - Legacy mipmapped anisotropically filtered `surfaceTexture` for Legacy Surface mode.
 */
export class GlyphAtlasGenerator {
  public readonly ramp: string;
  public readonly rows: readonly string[];
  public readonly glyphCount: number;
  public readonly rowCount: number;
  public readonly glyphWidth: number;
  public readonly glyphHeight: number;

  /** Mipmapped, anisotropically filtered texture for Legacy Surface ASCII & 3D billboards. */
  public readonly surfaceTexture: THREE.CanvasTexture;
  /** High-resolution non-mipmapped texture dedicated to Micro-ASCII screen-space post-processing. */
  public readonly screenTexture: THREE.CanvasTexture;
  /** Backward-compatible alias pointing to `screenTexture`. */
  public readonly texture: THREE.CanvasTexture;

  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly fontFamily: string;
  private readonly fontWeight: number;
  private readonly strokeReinforcement: number;
  private readonly sortRowsByInkDensity: boolean;
  private currentRows: string[];
  private disposed = false;

  constructor(options: GlyphAtlasOptions = {}) {
    if (options.rows && options.rows.length > 0) {
      const cols = Math.max(
        1,
        options.rows.reduce((maxLen, row) => Math.max(maxLen, row.length), 0)
      );
      this.currentRows = options.rows.map((row) => row.padEnd(cols, ' '));
      this.rows = this.currentRows;
      this.ramp = this.currentRows[0];
      this.glyphCount = cols;
      this.rowCount = this.currentRows.length;
    } else {
      const singleRamp =
        options.ramp && options.ramp.length > 0 ? options.ramp : RICH_SURFACE_ASCII_RAMP;
      this.ramp = singleRamp;
      this.currentRows = [singleRamp];
      this.rows = this.currentRows;
      this.glyphCount = singleRamp.length;
      this.rowCount = 1;
    }

    this.glyphWidth = options.glyphWidth ?? 64;
    this.glyphHeight = options.glyphHeight ?? 64;
    this.fontFamily =
      options.fontFamily ??
      '"JetBrains Mono", "IBM Plex Mono", Consolas, ui-monospace, SFMono-Regular, Menlo, Monaco, monospace';
    this.fontWeight = options.fontWeight ?? 700;
    this.strokeReinforcement = options.strokeReinforcement ?? 0;
    this.sortRowsByInkDensity = options.sortRowsByInkDensity ?? false;

    this.canvas = document.createElement('canvas');
    this.canvas.width = this.glyphWidth * this.glyphCount;
    this.canvas.height = this.glyphHeight * this.rowCount;

    const ctx = this.canvas.getContext('2d', { willReadFrequently: this.sortRowsByInkDensity });
    if (!ctx) {
      throw new Error('GlyphAtlasGenerator: unable to acquire 2D canvas context.');
    }
    this.ctx = ctx;

    this.drawGlyphs();

    // Dedicated Surface-Space 3D texture: mipmaps + trilinear + max anisotropy
    this.surfaceTexture = new THREE.CanvasTexture(this.canvas);
    this.surfaceTexture.generateMipmaps = true;
    this.surfaceTexture.minFilter = THREE.LinearMipmapLinearFilter;
    this.surfaceTexture.magFilter = THREE.LinearFilter;
    this.surfaceTexture.wrapS = THREE.ClampToEdgeWrapping;
    this.surfaceTexture.wrapT = THREE.ClampToEdgeWrapping;
    this.surfaceTexture.anisotropy = Math.max(1, options.maxAnisotropy ?? 8);
    this.surfaceTexture.colorSpace = THREE.NoColorSpace;
    this.surfaceTexture.needsUpdate = true;

    // Dedicated Screen-Space texture: high-res 24×32 without mipmap blur
    const screenFilter = options.linearScreenFilter ? THREE.LinearFilter : THREE.NearestFilter;
    this.screenTexture = new THREE.CanvasTexture(this.canvas);
    this.screenTexture.generateMipmaps = false;
    this.screenTexture.minFilter = screenFilter;
    this.screenTexture.magFilter = screenFilter;
    this.screenTexture.wrapS = THREE.ClampToEdgeWrapping;
    this.screenTexture.wrapT = THREE.ClampToEdgeWrapping;
    this.screenTexture.colorSpace = THREE.NoColorSpace;
    this.screenTexture.needsUpdate = true;

    this.texture = this.screenTexture;

    // Re-rasterize once JetBrains Mono / IBM Plex Mono web fonts finish loading
    if (typeof document !== 'undefined' && 'fonts' in document && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (this.disposed) return;
        this.drawGlyphs();
        this.surfaceTexture.needsUpdate = true;
        this.screenTexture.needsUpdate = true;
      });
    }
  }

  /**
   * Builds a high-resolution (24×32 px/glyph) multi-semantic atlas for the selected charset.
   * For `precision`, measures real canvas ink coverage per glyph to guarantee monotonic density.
   */
  public static createCharsetAtlas(charset: AsciiCharsetId = 'precision'): GlyphAtlasGenerator {
    const { rows } = getCharsetSemanticRows(charset);
    return new GlyphAtlasGenerator({
      rows,
      glyphWidth: 28,
      glyphHeight: 36,
      fontWeight: 540,
      strokeReinforcement: 0.0,
      linearScreenFilter: true,
      sortRowsByInkDensity: charset === 'precision',
    });
  }

  /**
   * Backward-compatible alias for the default high-density Pure-ASCII atlas.
   */
  public static createPureAsciiAtlas(): GlyphAtlasGenerator {
    return GlyphAtlasGenerator.createCharsetAtlas('precision');
  }

  /**
   * Builds a razor-sharp high-res (`64×80` px/glyph) single-row atlas dedicated to
   * Layer-2 3D overlapping characters: grass (`I`, `|`, `i`, `/`, `\`), tree canopy
   * (`^`, `*`, `v`, `~`, `+`), and slanted rain (`|`, `:`, `'`).
   */
  public static createFoliageGlyphAtlas(maxAnisotropy = 8): GlyphAtlasGenerator {
    return new GlyphAtlasGenerator({
      ramp: FOLIAGE_GLYPH_CHARS,
      glyphWidth: 64,
      glyphHeight: 80,
      fontWeight: 560,
      strokeReinforcement: 0.16,
      maxAnisotropy,
      linearScreenFilter: true,
    });
  }

  public static createLegacyScreenAtlas(): GlyphAtlasGenerator {
    return new GlyphAtlasGenerator({
      ramp: DEFAULT_ASCII_RAMP,
      glyphWidth: 32,
      glyphHeight: 48,
      fontWeight: 620,
    });
  }

  /**
   * Builds a dedicated 1-row mipmapped strip atlas (96×112 px/glyph) for 3D Surface-Space ASCII
   * materials with zero vertical mip-bleed and ClampToEdge wrapping.
   */
  public static createSurfaceStripAtlas(
    ramp: string,
    maxAnisotropy = 16,
    fontWeight = 700,
    strokeReinforcement = 0.18,
    linearScreenFilter = true
  ): GlyphAtlasGenerator {
    return new GlyphAtlasGenerator({
      ramp,
      glyphWidth: 96,
      glyphHeight: 112,
      fontWeight,
      strokeReinforcement,
      maxAnisotropy,
      linearScreenFilter,
    });
  }

  /**
   * Builds the dedicated razor-sharp 16-glyph Spell VFX atlas (` -=/\I[]08#%@*+`)
   * for monumental 3D ASCII flame curtains, celestial pillars, rune domes, and blade arcs.
   */
  public static createSpellGlyphAtlas(maxAnisotropy = 8): GlyphAtlasGenerator {
    return GlyphAtlasGenerator.createSurfaceStripAtlas(
      SURFACE_SPELL_RAMP,
      maxAnisotropy,
      720,
      0.20,
      true
    );
  }

  /**
   * Builds a Grainrad-calibrated horizontal strip atlas (`32×44` px per glyph) sorted by real
   * measured canvas ink coverage density, followed by the 4 directional edge glyphs `['-', '|', '/', '\\']`.
   */
  public static createGrainradStripAtlas(
    charsetId: GrainradCharsetId
  ): GrainradStripAtlasResult {
    const GLYPH_W = 48;
    const GLYPH_H = 66;
    const FONT_SPEC =
      '700 44px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    const DIRECTIONAL_EDGE_GLYPHS: readonly string[] = ['-', '|', '/', '\\'];

    const charsetDef =
      GRAINRAD_CHARACTER_SETS[charsetId] ?? GRAINRAD_CHARACTER_SETS.grainrad;

    // Deduplicate characters from the selected charset and guarantee leading space (' ')
    const seen = new Set<string>([' ']);
    const uniqueRampChars: string[] = [' '];
    for (const ch of Array.from(charsetDef.chars)) {
      if (!seen.has(ch)) {
        seen.add(ch);
        uniqueRampChars.push(ch);
      }
    }

    const rampCount = uniqueRampChars.length;
    const totalGlyphs = rampCount + DIRECTIONAL_EDGE_GLYPHS.length;

    const stripCanvas = document.createElement('canvas');
    stripCanvas.width = GLYPH_W * totalGlyphs;
    stripCanvas.height = GLYPH_H;
    const stripCtx = stripCanvas.getContext('2d');
    if (!stripCtx) {
      throw new Error(
        'GlyphAtlasGenerator.createGrainradStripAtlas: unable to acquire 2D canvas context.'
      );
    }

    const scratchCanvas = document.createElement('canvas');
    scratchCanvas.width = GLYPH_W;
    scratchCanvas.height = GLYPH_H;
    const scratchCtx = scratchCanvas.getContext('2d', { willReadFrequently: true });

    const measureAndRasterize = (): string => {
      const measuredEntries: GlyphDensityEntry[] = uniqueRampChars.map((ch, idx) => {
        if (ch === ' ' || !scratchCtx) {
          return { char: ch, density: ch === ' ' ? 0 : idx / Math.max(1, rampCount), originalIndex: idx };
        }
        scratchCtx.clearRect(0, 0, GLYPH_W, GLYPH_H);
        scratchCtx.font = FONT_SPEC;
        scratchCtx.textAlign = 'center';
        scratchCtx.textBaseline = 'middle';
        scratchCtx.fillStyle = '#ffffff';
        scratchCtx.fillText(ch, GLYPH_W * 0.5, GLYPH_H * 0.5);

        const imgData = scratchCtx.getImageData(0, 0, GLYPH_W, GLYPH_H).data;
        let inkSum = 0;
        for (let i = 0; i < imgData.length; i += 4) {
          // Sum red & alpha channels on cleared scratch canvas to measure actual ink coverage
          inkSum += imgData[i] + imgData[i + 3];
        }
        return {
          char: ch,
          density: inkSum / (GLYPH_W * GLYPH_H * 510),
          originalIndex: idx,
        };
      });

      const sortedEntries = sortGlyphsByDensity(measuredEntries);
      const stripChars: string[] = [
        ...sortedEntries.map((entry) => entry.char),
        ...DIRECTIONAL_EDGE_GLYPHS,
      ];

      stripCtx.clearRect(0, 0, stripCanvas.width, stripCanvas.height);
      stripCtx.fillStyle = '#000000';
      stripCtx.fillRect(0, 0, stripCanvas.width, stripCanvas.height);

      stripCtx.font = FONT_SPEC;
      stripCtx.textAlign = 'center';
      stripCtx.textBaseline = 'middle';
      stripCtx.fillStyle = '#ffffff';
      stripCtx.imageSmoothingEnabled = true;

      for (let i = 0; i < stripChars.length; i++) {
        const ch = stripChars[i];
        if (ch === ' ') continue;
        stripCtx.fillText(ch, i * GLYPH_W + GLYPH_W * 0.5, GLYPH_H * 0.5);
      }

      return stripChars.join('');
    };

    const initialOrderedChars = measureAndRasterize();

    const texture = new THREE.CanvasTexture(stripCanvas);
    texture.flipY = true;
    texture.generateMipmaps = true;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.colorSpace = THREE.NoColorSpace;
    texture.needsUpdate = true;

    let disposed = false;

    const result: GrainradStripAtlasResult = {
      texture,
      rampCount,
      totalGlyphs,
      orderedChars: initialOrderedChars,
      dispose: () => {
        if (disposed) return;
        disposed = true;
        texture.dispose();
      },
    };

    if (typeof document !== 'undefined' && 'fonts' in document && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (disposed) return;
        result.orderedChars = measureAndRasterize();
        texture.needsUpdate = true;
      });
    }

    return result;
  }

  public static createSurfaceAtlasBundle(maxAnisotropy = 16): SurfaceAtlasBundle {
    const heroAtlas = GlyphAtlasGenerator.createSurfaceStripAtlas(SURFACE_HERO_RAMP, maxAnisotropy, 700, 0.18);
    const stoneAtlas = GlyphAtlasGenerator.createSurfaceStripAtlas(SURFACE_STONE_RAMP, maxAnisotropy, 700, 0.18);
    const barkAtlas = GlyphAtlasGenerator.createSurfaceStripAtlas(SURFACE_BARK_RAMP, maxAnisotropy, 700, 0.18);
    const waterAtlas = GlyphAtlasGenerator.createSurfaceStripAtlas(SURFACE_WATER_RAMP, maxAnisotropy, 700, 0.20, false);
    const dashAtlas = GlyphAtlasGenerator.createSurfaceStripAtlas(SURFACE_DASH_RAMP, maxAnisotropy, 760, 0.34, false);
    const flameAtlas = GlyphAtlasGenerator.createSurfaceStripAtlas(SURFACE_FLAME_RAMP, maxAnisotropy, 700, 0.24);

    return {
      heroAtlas,
      stoneAtlas,
      barkAtlas,
      waterAtlas,
      dashAtlas,
      flameAtlas,
      dispose: () => {
        heroAtlas.dispose();
        stoneAtlas.dispose();
        barkAtlas.dispose();
        waterAtlas.dispose();
        dashAtlas.dispose();
        flameAtlas.dispose();
      },
    };
  }

  private static resolveSamuraiArmorAnisotropy(requestedMaxAnisotropy: number): number {
    const fallback = Math.max(1, Math.min(16, requestedMaxAnisotropy));
    if (typeof document === 'undefined') return fallback;
    try {
      const probeCanvas = document.createElement('canvas');
      const gl = probeCanvas.getContext('webgl2') ?? probeCanvas.getContext('webgl');
      if (!gl) return fallback;
      const ext =
        gl.getExtension('EXT_texture_filter_anisotropic') ??
        gl.getExtension('WEBKIT_EXT_TEXTURE_FILTER_ANISOTROPIC') ??
        gl.getExtension('MOZ_EXT_TEXTURE_FILTER_ANISOTROPIC');
      const gpuMax = ext ? Number(gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 1) : 1;
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return Math.max(1, Math.min(16, Math.max(fallback, gpuMax)));
    } catch {
      return fallback;
    }
  }

  public static createSamuraiArmorAtlasBundle(maxAnisotropy = 16): SamuraiArmorAtlasBundle {
    const effectiveAnisotropy = GlyphAtlasGenerator.resolveSamuraiArmorAnisotropy(maxAnisotropy);
    const crimsonAtlas = GlyphAtlasGenerator.createSurfaceStripAtlas(
      SURFACE_CRIMSON_RAMP,
      effectiveAnisotropy,
      700,
      0.18
    );
    const indigoAtlas = GlyphAtlasGenerator.createSurfaceStripAtlas(
      SURFACE_INDIGO_RAMP,
      effectiveAnisotropy,
      700,
      0.18
    );
    const goldAtlas = GlyphAtlasGenerator.createSurfaceStripAtlas(
      SURFACE_GOLD_RAMP,
      effectiveAnisotropy,
      700,
      0.18
    );
    const footprintAtlas = GlyphAtlasGenerator.createSurfaceStripAtlas(
      SURFACE_FOOTPRINT_RAMP,
      effectiveAnisotropy,
      700,
      0.18
    );

    return {
      crimsonAtlas,
      indigoAtlas,
      goldAtlas,
      footprintAtlas,
      dispose: () => {
        crimsonAtlas.dispose();
        indigoAtlas.dispose();
        goldAtlas.dispose();
        footprintAtlas.dispose();
      },
    };
  }

  public getSemanticColumnCount(): number {
    return this.rowCount > 1 ? this.glyphCount : Math.min(this.glyphCount, SEMANTIC_ATLAS_COLS);
  }

  public setAnisotropy(maxAnisotropy: number): void {
    if (this.disposed) return;
    this.surfaceTexture.anisotropy = Math.max(1, maxAnisotropy);
    this.surfaceTexture.needsUpdate = true;
  }

  /**
   * Measures actual ink pixel coverage for a string of characters on an offscreen scratch cell
   * and returns them sorted from least ink (' ' pinned at index 0) to heaviest ink.
   */
  private sortRowByMeasuredInk(rowStr: string, fontSpec: string): string {
    if (rowStr.length <= 2) return rowStr;
    const probe = document.createElement('canvas');
    probe.width = this.glyphWidth;
    probe.height = this.glyphHeight;
    const pCtx = probe.getContext('2d', { willReadFrequently: true });
    if (!pCtx) return rowStr;

    pCtx.font = fontSpec;
    pCtx.textAlign = 'center';
    pCtx.textBaseline = 'middle';
    pCtx.fillStyle = '#FFFFFF';
    pCtx.strokeStyle = '#FFFFFF';
    pCtx.lineJoin = 'round';

    const cx = this.glyphWidth * 0.5;
    const cy = this.glyphHeight * 0.53;
    const head = rowStr[0];
    const rest = Array.from(rowStr.slice(1));

    const scored = rest.map((ch, idx) => {
      if (ch === ' ') return { ch, idx, ink: 0 };
      pCtx.clearRect(0, 0, probe.width, probe.height);
      pCtx.fillStyle = '#000000';
      pCtx.fillRect(0, 0, probe.width, probe.height);
      pCtx.fillStyle = '#FFFFFF';
      if (this.strokeReinforcement > 0.01) {
        pCtx.lineWidth = this.strokeReinforcement;
        pCtx.strokeText(ch, cx, cy);
      }
      pCtx.fillText(ch, cx, cy);
      const data = pCtx.getImageData(0, 0, probe.width, probe.height).data;
      let sum = 0;
      for (let i = 0; i < data.length; i += 4) {
        sum += data[i];
      }
      return { ch, idx, ink: sum };
    });

    scored.sort((a, b) => (a.ink !== b.ink ? a.ink - b.ink : a.idx - b.idx));
    return head + scored.map((s) => s.ch).join('');
  }

  private drawGlyphs(): void {
    const {
      ctx,
      canvas,
      glyphWidth,
      glyphHeight,
      fontWeight,
      fontFamily,
      strokeReinforcement,
    } = this;

    const fontSize = Math.round(Math.min(glyphHeight * 0.78, glyphWidth * 1.16));
    const fontSpec = `${fontWeight} ${fontSize}px ${fontFamily}`;

    // Optionally calibrate tonal rows (0..3) by real measured canvas ink coverage (leave Row 4 edges untouched)
    const activeRows = this.sortRowsByInkDensity
      ? this.currentRows.map((rowStr, rIdx) =>
          rIdx < 4 ? this.sortRowByMeasuredInk(rowStr, fontSpec) : rowStr
        )
      : this.currentRows;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.font = fontSpec;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#FFFFFF';
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineJoin = 'round';
    ctx.imageSmoothingEnabled = true;

    for (let r = 0; r < activeRows.length; r++) {
      const rowStr = activeRows[r];
      const cy = r * glyphHeight + glyphHeight * 0.53;
      for (let c = 0; c < rowStr.length; c++) {
        const char = rowStr[c];
        if (char === ' ') continue;
        const cx = c * glyphWidth + glyphWidth * 0.5;
        if (strokeReinforcement > 0.01) {
          ctx.lineWidth = strokeReinforcement;
          ctx.strokeText(char, cx, cy);
        }
        ctx.fillText(char, cx, cy);
      }
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.surfaceTexture.dispose();
    this.screenTexture.dispose();
  }
}

export { SEMANTIC_ASCII_ROWS };
