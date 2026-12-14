import * as THREE from 'three';
import {
  AsciiCharsetId,
  DEFAULT_ASCII_RAMP,
  FOLIAGE_GLYPH_CHARS,
  SEMANTIC_ASCII_ROWS,
  SEMANTIC_ATLAS_COLS,
  getCharsetSemanticRows,
} from './asciiMath';

export const RICH_SURFACE_ASCII_RAMP = ' .,:;-~=+*<>rcso0aex#%&@';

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
      glyphWidth: 24,
      glyphHeight: 32,
      fontWeight: 480,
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
   * Builds a razor-sharp high-res (`48×64` px/glyph) single-row atlas dedicated to
   * Layer-2 3D overlapping characters: grass (`I`, `|`, `i`, `/`, `\`), tree canopy
   * (`^`, `*`, `v`, `~`, `+`), and slanted rain (`|`, `:`, `'`).
   */
  public static createFoliageGlyphAtlas(maxAnisotropy = 8): GlyphAtlasGenerator {
    return new GlyphAtlasGenerator({
      ramp: FOLIAGE_GLYPH_CHARS,
      glyphWidth: 48,
      glyphHeight: 64,
      fontWeight: 500,
      strokeReinforcement: 0.25,
      maxAnisotropy,
      linearScreenFilter: true,
    });
  }

  public static createLegacyScreenAtlas(): GlyphAtlasGenerator {
    return new GlyphAtlasGenerator({
      ramp: DEFAULT_ASCII_RAMP,
      glyphWidth: 32,
      glyphHeight: 48,
      fontWeight: 600,
    });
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
