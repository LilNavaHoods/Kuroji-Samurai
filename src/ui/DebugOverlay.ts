import { SceneId } from '../core/GameConfig';
import {
  AsciiCharsetId,
  AsciiColorMode,
  DEFAULT_ASCII_CALIBRATION,
  GrassGlyphMode,
} from '../graphics/asciiMath';
import { AuraPreset } from '../graphics/EmissiveFxBuilder';
import { DEFAULT_BLOOM_CONFIG, RenderMode, RenderStats } from '../graphics/Renderer';
import { DEFAULT_FOG_DENSITY, DEFAULT_WIND_INTENSITY } from '../graphics/TestSceneBuilder';
import type { PlayerModelMode } from '../gameplay/player/SkinnedAsciiCharacter';

export type StudioPresetId =
  | 'surface-ascii-3d'
  | 'kuroji-micro-hd'
  | 'ultra-fine-3px'
  | 'matrix-vision'
  | 'lantern-noir'
  | 'raw-3d-input';

export interface HybridCalibrationState {
  cellSize: number;
  renderScale: number;
  charset: AsciiCharsetId;
  glyphSharpness: number;
  contrast: number;
  brightness: number;
  gamma: number;
  edgeStrength: number;
  edgeThreshold: number;
  highlightSoftClip: number;
  grassGlyphMode: GrassGlyphMode;
  grassOverlapDensity: number;
  windIntensity: number;
  foliageOverlapEnabled: boolean;
  rainIntensity: number;
  sceneryBrightness: number;
  coatFoldContrast: number;
  crimsonArmorGlow: number;
  indigoArmorGlow: number;
  colorMode: AsciiColorMode;
  saturation: number;
  bloomStrength: number;
  scanlineIntensity: number;
  grainIntensity: number;
  glitchIntensity: number;
  fogDensity: number;
  auraPreset: AuraPreset;
  masterVolume: number;
  ambientVolume: number;
  sfxVolume: number;
  audioMuted: boolean;
}

export const DEFAULT_HYBRID_CALIBRATION: HybridCalibrationState = {
  cellSize: DEFAULT_ASCII_CALIBRATION.cellWidth, // 3.2px -> 450x187 on 1440x900
  renderScale: DEFAULT_ASCII_CALIBRATION.renderScale,
  charset: DEFAULT_ASCII_CALIBRATION.charset,
  glyphSharpness: DEFAULT_ASCII_CALIBRATION.glyphSharpness,
  contrast: DEFAULT_ASCII_CALIBRATION.contrast,
  brightness: DEFAULT_ASCII_CALIBRATION.brightness,
  gamma: DEFAULT_ASCII_CALIBRATION.gamma,
  edgeStrength: DEFAULT_ASCII_CALIBRATION.edgeStrength,
  edgeThreshold: DEFAULT_ASCII_CALIBRATION.edgeThreshold,
  highlightSoftClip: DEFAULT_ASCII_CALIBRATION.highlightSoftClip,
  grassGlyphMode: 'I',
  grassOverlapDensity: 1.0,
  windIntensity: DEFAULT_WIND_INTENSITY,
  foliageOverlapEnabled: true,
  rainIntensity: 0.25,
  sceneryBrightness: 0.42,
  coatFoldContrast: 1.0,
  crimsonArmorGlow: 1.0,
  indigoArmorGlow: 1.0,
  colorMode: DEFAULT_ASCII_CALIBRATION.colorMode,
  saturation: DEFAULT_ASCII_CALIBRATION.saturation,
  bloomStrength: DEFAULT_BLOOM_CONFIG.strength,
  scanlineIntensity: DEFAULT_ASCII_CALIBRATION.scanlineIntensity,
  grainIntensity: DEFAULT_ASCII_CALIBRATION.grainIntensity,
  glitchIntensity: 0.0,
  fogDensity: DEFAULT_FOG_DENSITY,
  auraPreset: 'SPECTRAL_BLUE',
  masterVolume: 0.72,
  ambientVolume: 0.68,
  sfxVolume: 0.82,
  audioMuted: false,
};

export interface StudioPresetDefinition {
  id: StudioPresetId;
  label: string;
  renderMode: RenderMode;
  state: Partial<HybridCalibrationState>;
}

export const STUDIO_PRESETS: readonly StudioPresetDefinition[] = [
  {
    id: 'surface-ascii-3d',
    label: '3D Surface ASCII',
    renderMode: 'SURFACE_ASCII_3D',
    state: { ...DEFAULT_HYBRID_CALIBRATION },
  },
  {
    id: 'kuroji-micro-hd',
    label: 'Pure Screen-Space',
    renderMode: 'PURE_ASCII',
    state: { ...DEFAULT_HYBRID_CALIBRATION },
  },
  {
    id: 'ultra-fine-3px',
    label: 'Ultra Fine 2.6px',
    renderMode: 'PURE_ASCII',
    state: {
      ...DEFAULT_HYBRID_CALIBRATION,
      cellSize: 2.6,
      renderScale: 1.05,
      charset: 'precision',
      glyphSharpness: 0.80,
      contrast: 1.18,
      edgeStrength: 0.50,
      edgeThreshold: 0.78,
      highlightSoftClip: 0.72,
    },
  },
  {
    id: 'matrix-vision',
    label: 'Matrix Vision',
    renderMode: 'MATRIX',
    state: {
      ...DEFAULT_HYBRID_CALIBRATION,
      cellSize: 4.5,
      charset: 'classic',
      colorMode: 'matrix',
      scanlineIntensity: 0.14,
      bloomStrength: 0.58,
    },
  },
  {
    id: 'lantern-noir',
    label: 'Lantern Noir',
    renderMode: 'PURE_ASCII',
    state: {
      ...DEFAULT_HYBRID_CALIBRATION,
      cellSize: 4.5,
      charset: 'minimal',
      colorMode: 'teal-amber',
      contrast: 1.38,
      brightness: -0.04,
      gamma: 0.96,
      highlightSoftClip: 0.42,
      bloomStrength: 0.68,
      grainIntensity: 0.03,
    },
  },
  {
    id: 'raw-3d-input',
    label: 'Raw 3D Input',
    renderMode: 'RAW_3D',
    state: {
      colorMode: 'true-color',
    },
  },
];

export interface DebugMetrics extends RenderStats {
  fps: number;
  frameTimeMs: number;
  chunkX: number;
  chunkZ: number;
  auraPreset?: AuraPreset;
  sceneId?: SceneId;
  audioMuted?: boolean;
  audioUnlocked?: boolean;
  heroHatVisible?: boolean;
  playerModelMode?: PlayerModelMode;
  playerGlbLabel?: string;
}

export interface StudioWorkbenchActions {
  onSelectPreset: (preset: StudioPresetDefinition) => void;
  onSelectMode: (mode: RenderMode) => void;
  onHybridCalibrationChange: (partial: Partial<HybridCalibrationState>) => void;
  onResetCalibration: () => void;
  onResetHeroCamera: () => void;
  onTriggerAbility: () => void;
  onTriggerGlitchPulse: () => void;
  onSelectScene: (sceneId: SceneId) => void;
  onRegenerateOpenWorld: (seed: string) => void;
  onToggleAudioMute?: () => void;
  onToggleHeroHat?: () => void;
  onSelectPlayerModelMode?: (mode: PlayerModelMode) => void;
  onUploadPlayerGlb?: (file: File) => void;
  onSpawnEnemyWave?: () => void;
  onDrawerToggle?: (open: boolean) => void;
}

interface SliderHandle {
  input: HTMLInputElement;
  valueEl: HTMLSpanElement;
  format: (v: number) => string;
}

/**
 * Grainrad-Style Minimalist Studio Workbench UI:
 * - Collapsed default: 100% full-bleed viewport with ONLY a discreet top-left single-line badge
 *   (`KUROJI · 60 FPS · 320×150 · <100 DC`) and a compact top-right `Studio [Tab]` button.
 * - Expanded (`Tab` or click): Fixed `296px` right-hand retractable drawer (`#090C10/94`,
 *   `1px` border, zero CSS `backdrop-filter`, 6 collapsible sections, Copy Preset JSON).
 */
export class StudioWorkbench {
  private readonly root: HTMLDivElement;
  private readonly topBadgeEl: HTMLDivElement;
  private readonly controlsHintEl: HTMLDivElement;
  private readonly studioToggleBtn: HTMLButtonElement;
  private readonly drawer: HTMLElement;
  private readonly drawerModeTag: HTMLSpanElement;
  private readonly copyBtn: HTMLButtonElement;

  private readonly presetButtons = new Map<StudioPresetId, HTMLButtonElement>();
  private readonly charsetButtons = new Map<AsciiCharsetId, HTMLButtonElement>();
  private readonly grassGlyphButtons = new Map<GrassGlyphMode, HTMLButtonElement>();
  private readonly colorModeButtons = new Map<AsciiColorMode, HTMLButtonElement>();
  private readonly sceneButtons = new Map<SceneId, HTMLButtonElement>();
  private readonly sliders = new Map<keyof HybridCalibrationState, SliderHandle>();
  private readonly foliageToggleBtn: HTMLButtonElement;
  private readonly audioMuteBtn: HTMLButtonElement;
  private readonly hatToggleBtn: HTMLButtonElement;
  private readonly modelModeButtons = new Map<PlayerModelMode, HTMLButtonElement>();
  private readonly glbFileInput: HTMLInputElement;
  private readonly glbStatusEl: HTMLDivElement;
  private readonly worldSeedInput: HTMLInputElement;

  private readonly actions: StudioWorkbenchActions;
  private state: HybridCalibrationState = { ...DEFAULT_HYBRID_CALIBRATION };
  private activePreset: StudioPresetId | null = 'surface-ascii-3d';
  private activeSceneId: SceneId = 'test';
  private activeRenderMode: RenderMode = 'SURFACE_ASCII_3D';
  private heroHatVisible = true;
  private playerModelMode: PlayerModelMode = 'procedural';
  private playerGlbLabel = 'Samurai Procedural ativo';
  private drawerOpen = false;
  private lastBadgeText = '';
  private copyResetTimer: number | null = null;
  private disposed = false;

  constructor(container: HTMLElement, actions: StudioWorkbenchActions) {
    this.actions = actions;

    this.root = document.createElement('div');
    this.root.className =
      'pointer-events-none fixed inset-0 z-30 font-mono text-[#E2E8F0] select-none';
    this.root.setAttribute('data-testid', 'studio-workbench-root');

    // --- 1. Technical Telemetry Badge (hidden by default for clean full-bleed viewport; toggleable) ---
    this.topBadgeEl = document.createElement('div');
    this.topBadgeEl.className =
      'hidden pointer-events-auto fixed top-3 left-3 px-2.5 py-1 bg-[#090C10]/92 border border-[#1E293B] text-[11px] leading-none tracking-wider text-[#94A3B8] tabular-nums whitespace-nowrap';
    this.topBadgeEl.textContent = 'KUROJI · 60 FPS · 450×187 · 0 DC';
    this.topBadgeEl.setAttribute('data-testid', 'studio-status-badge');

    // --- 1b. Discreet Bottom-Center Keyboard Controls Hint (Shrine Courtyard only) ---
    this.controlsHintEl = document.createElement('div');
    this.controlsHintEl.className =
      'pointer-events-none fixed bottom-3 left-1/2 -translate-x-1/2 px-2.5 py-1 bg-[#05070A]/82 border border-[#17212E] text-[10px] leading-none tracking-wide text-[#7E95AB] whitespace-nowrap max-w-[92vw] overflow-hidden text-ellipsis';
    this.controlsHintEl.textContent =
      'WASD Mover · Scroll Zoom · LMB Corte · Q Fenda · E Pilares · R Aliados · 1-5 Aura · K Inimigos · H Chapéu · Tab Studio';
    this.controlsHintEl.setAttribute('data-testid', 'controls-hint-bar');

    // --- 2. Compact Top-Right Studio [Tab] Toggle Button ---
    this.studioToggleBtn = document.createElement('button');
    this.studioToggleBtn.type = 'button';
    this.studioToggleBtn.className =
      'pointer-events-auto fixed top-3 right-3 z-40 px-2.5 py-1 bg-[#090C10]/92 border border-[#1E293B] hover:border-[#38BDF8] text-[11px] leading-none tracking-wider text-[#E2E8F0] transition-colors cursor-pointer whitespace-nowrap';
    this.studioToggleBtn.textContent = 'Studio [Tab]';
    this.studioToggleBtn.setAttribute('data-testid', 'studio-toggle-btn');
    this.studioToggleBtn.setAttribute('aria-expanded', 'false');
    this.studioToggleBtn.addEventListener('click', () => {
      this.studioToggleBtn.blur();
      this.toggleDrawer();
    });

    // --- 3. Retractable Fixed 296px Right-Hand Drawer (Zero backdrop-filter) ---
    this.drawer = document.createElement('aside');
    this.drawer.className =
      'pointer-events-auto fixed top-0 right-0 bottom-0 z-35 w-[296px] bg-[#090C10]/95 border-l border-[#1E293B] flex flex-col translate-x-full transition-transform duration-150 ease-out';
    this.drawer.setAttribute('data-testid', 'studio-drawer');
    this.drawer.setAttribute('aria-label', 'Kuroji Studio Workbench');

    // Drawer Header
    const drawerHead = document.createElement('div');
    drawerHead.className =
      'flex items-center justify-between px-3 py-2.5 border-b border-[#1E293B] shrink-0';

    const headLeft = document.createElement('div');
    headLeft.className = 'flex items-center gap-2';
    const titleEl = document.createElement('span');
    titleEl.className = 'text-[11px] font-semibold tracking-[0.14em] text-[#F1F5F9]';
    titleEl.textContent = 'KUROJI STUDIO';

    this.drawerModeTag = document.createElement('span');
    this.drawerModeTag.className =
      'px-1.5 py-0.5 text-[9px] tracking-[0.08em] bg-[#0F172A] border border-[#233548] text-[#38BDF8]';
    this.drawerModeTag.textContent = '3D ASCII';
    headLeft.append(titleEl, this.drawerModeTag);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className =
      'px-1.5 py-0.5 text-[10px] text-[#94A3B8] hover:text-white border border-[#1E293B] hover:border-[#38BDF8] cursor-pointer';
    closeBtn.textContent = 'Tab ×';
    closeBtn.addEventListener('click', () => {
      closeBtn.blur();
      this.setDrawerOpen(false);
    });
    drawerHead.append(headLeft, closeBtn);

    // Scrollable Sections Body
    const scrollBody = document.createElement('div');
    scrollBody.className = 'flex-1 overflow-y-auto px-3 py-2 flex flex-col gap-2';

    const createSection = (title: string, defaultOpen: boolean): HTMLDivElement => {
      const wrap = document.createElement('section');
      wrap.className = 'border border-[#17212E] bg-[#0B0F15]';

      const headerBtn = document.createElement('button');
      headerBtn.type = 'button';
      headerBtn.className =
        'w-full flex items-center justify-between px-2.5 py-1.5 text-[10px] font-semibold tracking-[0.12em] text-[#94A3B8] hover:text-[#E2E8F0] border-b border-transparent cursor-pointer';
      headerBtn.setAttribute('aria-expanded', String(defaultOpen));

      const labelSpan = document.createElement('span');
      labelSpan.textContent = title;
      const iconSpan = document.createElement('span');
      iconSpan.className = 'text-[#475569]';
      iconSpan.textContent = defaultOpen ? '−' : '+';
      headerBtn.append(labelSpan, iconSpan);

      const content = document.createElement('div');
      content.className = defaultOpen
        ? 'px-2.5 py-2 flex flex-col gap-2 border-t border-[#17212E]'
        : 'hidden px-2.5 py-2 flex flex-col gap-2 border-t border-[#17212E]';

      headerBtn.addEventListener('click', () => {
        headerBtn.blur();
        const isOpen = !content.classList.contains('hidden');
        content.classList.toggle('hidden', isOpen);
        iconSpan.textContent = isOpen ? '+' : '−';
        headerBtn.setAttribute('aria-expanded', String(!isOpen));
      });

      wrap.append(headerBtn, content);
      scrollBody.append(wrap);
      return content;
    };

    const addSlider = (
      parent: HTMLElement,
      key: keyof HybridCalibrationState,
      label: string,
      min: number,
      max: number,
      step: number,
      format: (v: number) => string
    ): void => {
      const row = document.createElement('label');
      row.className = 'flex flex-col gap-1';

      const top = document.createElement('div');
      top.className = 'flex items-center justify-between text-[10px]';
      const lbl = document.createElement('span');
      lbl.className = 'text-[#94A3B8]';
      lbl.textContent = label;
      const valEl = document.createElement('span');
      valEl.className = 'text-[#E2E8F0] tabular-nums';
      const initialVal = Number(this.state[key]);
      valEl.textContent = format(initialVal);
      top.append(lbl, valEl);

      const input = document.createElement('input');
      input.type = 'range';
      input.min = String(min);
      input.max = String(max);
      input.step = String(step);
      input.value = String(initialVal);
      input.className = 'w-full h-1 accent-[#38BDF8] cursor-pointer';
      input.setAttribute('data-testid', `slider-${String(key)}`);
      input.addEventListener('input', () => {
        const v = Number(input.value);
        valEl.textContent = format(v);
        this.activePreset = null;
        this.syncPresetButtons();
        this.state = { ...this.state, [key]: v };
        this.actions.onHybridCalibrationChange({ [key]: v } as Partial<HybridCalibrationState>);
      });

      row.append(top, input);
      parent.append(row);
      this.sliders.set(key, { input, valueEl: valEl, format });
    };

    // --- Section 0: 3D Surface ASCII & Samurai Armor Calibration ---
    const secSurface = createSection('3D SURFACE ASCII', true);
    this.hatToggleBtn = document.createElement('button');
    this.hatToggleBtn.type = 'button';
    this.hatToggleBtn.setAttribute('data-testid', 'btn-toggle-hat');
    this.hatToggleBtn.addEventListener('click', () => {
      this.hatToggleBtn.blur();
      this.actions.onToggleHeroHat?.();
    });
    secSurface.append(this.hatToggleBtn);

    // Player Model Selector (Samurai Procedural vs Samurai GLB Custom) + local .glb upload
    const modelWrap = document.createElement('div');
    modelWrap.className = 'flex flex-col gap-1 pt-1 border-t border-[#17212E]';
    const modelLbl = document.createElement('span');
    modelLbl.className = 'text-[10px] text-[#94A3B8]';
    modelLbl.textContent = 'Modelo do Samurai';
    const modelRow = document.createElement('div');
    modelRow.className = 'grid grid-cols-2 gap-1';
    const modelDefs: Array<{ id: PlayerModelMode; label: string }> = [
      { id: 'procedural', label: 'Samurai Procedural' },
      { id: 'glb', label: 'Samurai GLB (Custom)' },
    ];
    for (const md of modelDefs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = md.label;
      btn.setAttribute('data-testid', `player-model-${md.id}`);
      btn.addEventListener('click', () => {
        btn.blur();
        this.playerModelMode = md.id;
        this.syncAllControls();
        this.actions.onSelectPlayerModelMode?.(md.id);
      });
      this.modelModeButtons.set(md.id, btn);
      modelRow.append(btn);
    }

    this.glbFileInput = document.createElement('input');
    this.glbFileInput.type = 'file';
    this.glbFileInput.accept = '.glb,.gltf';
    this.glbFileInput.className = 'hidden';
    this.glbFileInput.setAttribute('data-testid', 'input-upload-glb');
    this.glbFileInput.addEventListener('change', () => {
      const file = this.glbFileInput.files?.[0];
      if (file) {
        this.actions.onUploadPlayerGlb?.(file);
        this.glbFileInput.value = '';
      }
    });

    const uploadGlbBtn = document.createElement('button');
    uploadGlbBtn.type = 'button';
    uploadGlbBtn.className =
      'w-full py-1 px-2 text-[10px] tracking-wide border border-[#1E3A5F] bg-[#0B192C] hover:border-[#38BDF8] text-[#BAE6FD] cursor-pointer text-center';
    uploadGlbBtn.textContent = 'Carregar .glb Local (SkinnedMesh)';
    uploadGlbBtn.setAttribute('data-testid', 'btn-upload-glb');
    uploadGlbBtn.addEventListener('click', () => {
      uploadGlbBtn.blur();
      this.glbFileInput.click();
    });

    this.glbStatusEl = document.createElement('div');
    this.glbStatusEl.className = 'text-[9px] text-[#64748B] truncate';
    this.glbStatusEl.textContent = this.playerGlbLabel;
    this.glbStatusEl.setAttribute('data-testid', 'glb-status-label');

    modelWrap.append(modelLbl, modelRow, uploadGlbBtn, this.glbFileInput, this.glbStatusEl);
    secSurface.append(modelWrap);

    addSlider(secSurface, 'crimsonArmorGlow', 'Brilho Placas Carmesim', 0.4, 2.0, 0.05, (v) => `${v.toFixed(2)}×`);
    addSlider(secSurface, 'indigoArmorGlow', 'Brilho Placas Índigo', 0.4, 2.0, 0.05, (v) => `${v.toFixed(2)}×`);
    addSlider(secSurface, 'rainIntensity', 'Intensidade da Chuva', 0.0, 1.0, 0.05, (v) => `${Math.round(v * 100)}%`);
    addSlider(secSurface, 'sceneryBrightness', 'Brilho das Pedras / Cenário', 0.15, 0.55, 0.01, (v) => v.toFixed(2));
    addSlider(secSurface, 'coatFoldContrast', 'Contraste das Dobras', 0.3, 2.2, 0.05, (v) => `${v.toFixed(2)}×`);

    // --- Section 1: Presets (1-click) ---
    const secPresets = createSection('PRESETS', true);
    const presetGrid = document.createElement('div');
    presetGrid.className = 'grid grid-cols-2 gap-1.5';
    for (const preset of STUDIO_PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = preset.label;
      btn.setAttribute('data-testid', `preset-${preset.id}`);
      btn.addEventListener('click', () => {
        btn.blur();
        this.activePreset = preset.id;
        this.actions.onSelectPreset(preset);
      });
      this.presetButtons.set(preset.id, btn);
      presetGrid.append(btn);
    }
    secPresets.append(presetGrid);

    // --- Section 2: ASCII & Densidade ---
    const secAscii = createSection('ASCII & DENSIDADE', true);
    addSlider(secAscii, 'cellSize', 'Cell Size', 2.5, 10.0, 0.1, (v) => `${v.toFixed(1)}px`);
    addSlider(secAscii, 'renderScale', 'Render Scale', 0.5, 1.5, 0.05, (v) => `${v.toFixed(2)}×`);

    const charsetWrap = document.createElement('div');
    charsetWrap.className = 'flex flex-col gap-1';
    const charsetLbl = document.createElement('span');
    charsetLbl.className = 'text-[10px] text-[#94A3B8]';
    charsetLbl.textContent = 'Charset';
    const charsetRow = document.createElement('div');
    charsetRow.className = 'grid grid-cols-4 gap-1';
    const charsetDefs: Array<{ id: AsciiCharsetId; label: string }> = [
      { id: 'precision', label: 'Prec' },
      { id: 'classic', label: 'Classic' },
      { id: 'minimal', label: 'Min' },
      { id: 'blocks', label: 'Blocks' },
    ];
    for (const def of charsetDefs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = def.label;
      btn.setAttribute('data-testid', `charset-${def.id}`);
      btn.addEventListener('click', () => {
        btn.blur();
        this.activePreset = null;
        this.state.charset = def.id;
        this.syncAllControls();
        this.actions.onHybridCalibrationChange({ charset: def.id });
      });
      this.charsetButtons.set(def.id, btn);
      charsetRow.append(btn);
    }
    charsetWrap.append(charsetLbl, charsetRow);
    secAscii.append(charsetWrap);

    addSlider(secAscii, 'glyphSharpness', 'Glyph Sharpness', 0.2, 1.0, 0.02, (v) => v.toFixed(2));

    // --- Section 3: Contornos & Tonalidade ---
    const secTone = createSection('CONTORNOS & TONALIDADE', false);
    addSlider(secTone, 'contrast', 'Contrast', 0.6, 2.0, 0.02, (v) => v.toFixed(2));
    addSlider(secTone, 'brightness', 'Brightness', -0.25, 0.35, 0.01, (v) => v.toFixed(2));
    addSlider(secTone, 'gamma', 'Gamma', 0.55, 1.6, 0.02, (v) => v.toFixed(2));
    addSlider(secTone, 'edgeStrength', 'Edge Contour', 0.0, 1.4, 0.02, (v) => v.toFixed(2));
    addSlider(secTone, 'edgeThreshold', 'Edge Threshold', 0.25, 1.2, 0.02, (v) => v.toFixed(2));
    addSlider(secTone, 'highlightSoftClip', 'Highlight Soft-Clip', 0.0, 1.2, 0.02, (v) => v.toFixed(2));

    // --- Section 4: Vegetação 3D (Caracteres) ---
    const secVeg = createSection('VEGETAÇÃO 3D (CARACTERES)', true);
    const grassWrap = document.createElement('div');
    grassWrap.className = 'flex flex-col gap-1';
    const grassLbl = document.createElement('span');
    grassLbl.className = 'text-[10px] text-[#94A3B8]';
    grassLbl.textContent = 'Grass Glyph';
    const grassRow = document.createElement('div');
    grassRow.className = 'grid grid-cols-3 gap-1';
    const grassModes: GrassGlyphMode[] = ['I', 'I|i', 'I|/\\'];
    for (const gm of grassModes) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = gm;
      btn.setAttribute('data-testid', `grass-glyph-${gm}`);
      btn.addEventListener('click', () => {
        btn.blur();
        this.state.grassGlyphMode = gm;
        this.syncAllControls();
        this.actions.onHybridCalibrationChange({ grassGlyphMode: gm });
      });
      this.grassGlyphButtons.set(gm, btn);
      grassRow.append(btn);
    }
    grassWrap.append(grassLbl, grassRow);
    secVeg.append(grassWrap);

    addSlider(secVeg, 'grassOverlapDensity', 'Grass Overlap Density', 0.2, 1.5, 0.05, (v) => `${Math.round(v * 100)}%`);
    addSlider(secVeg, 'windIntensity', 'Wind Speed', 0.0, 2.5, 0.05, (v) => `${v.toFixed(2)}×`);

    const foliageRow = document.createElement('div');
    foliageRow.className = 'flex items-center justify-between text-[10px] pt-0.5';
    const foliageLbl = document.createElement('span');
    foliageLbl.className = 'text-[#94A3B8]';
    foliageLbl.textContent = 'Foliage Overlap (Copa)';
    this.foliageToggleBtn = document.createElement('button');
    this.foliageToggleBtn.type = 'button';
    this.foliageToggleBtn.setAttribute('data-testid', 'toggle-foliage-overlap');
    this.foliageToggleBtn.addEventListener('click', () => {
      this.foliageToggleBtn.blur();
      this.state.foliageOverlapEnabled = !this.state.foliageOverlapEnabled;
      this.syncAllControls();
      this.actions.onHybridCalibrationChange({
        foliageOverlapEnabled: this.state.foliageOverlapEnabled,
      });
    });
    foliageRow.append(foliageLbl, this.foliageToggleBtn);
    secVeg.append(foliageRow);

    // --- Section 5: Cor & Pós-FX ---
    const secColor = createSection('COR & PÓS-FX', false);
    const cmWrap = document.createElement('div');
    cmWrap.className = 'flex flex-col gap-1';
    const cmLbl = document.createElement('span');
    cmLbl.className = 'text-[10px] text-[#94A3B8]';
    cmLbl.textContent = 'Color Mode';
    const cmRow = document.createElement('div');
    cmRow.className = 'grid grid-cols-2 gap-1';
    const colorDefs: Array<{ id: AsciiColorMode; label: string }> = [
      { id: 'true-color', label: 'True Color' },
      { id: 'teal-amber', label: 'Teal & Amber' },
      { id: 'matrix', label: 'Matrix' },
      { id: 'mono', label: 'Mono' },
    ];
    for (const cd of colorDefs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = cd.label;
      btn.setAttribute('data-testid', `color-mode-${cd.id}`);
      btn.addEventListener('click', () => {
        btn.blur();
        this.activePreset = null;
        this.state.colorMode = cd.id;
        this.syncAllControls();
        this.actions.onHybridCalibrationChange({ colorMode: cd.id });
      });
      this.colorModeButtons.set(cd.id, btn);
      cmRow.append(btn);
    }
    cmWrap.append(cmLbl, cmRow);
    secColor.append(cmWrap);

    addSlider(secColor, 'saturation', 'Saturation', 0.0, 2.0, 0.05, (v) => v.toFixed(2));
    addSlider(secColor, 'bloomStrength', 'Bloom Strength', 0.0, 1.4, 0.02, (v) => v.toFixed(2));
    addSlider(secColor, 'scanlineIntensity', 'CRT Scanlines', 0.0, 0.6, 0.02, (v) => v.toFixed(2));
    addSlider(secColor, 'grainIntensity', 'Film Grain', 0.0, 0.25, 0.01, (v) => v.toFixed(2));

    const glitchBtn = document.createElement('button');
    glitchBtn.type = 'button';
    glitchBtn.className =
      'w-full mt-0.5 py-1 text-[10px] tracking-wider border border-[#1E3A5F] bg-[#0C1929] hover:border-[#38BDF8] text-[#7DD3FC] cursor-pointer';
    glitchBtn.textContent = 'Trigger Glitch Pulse';
    glitchBtn.addEventListener('click', () => {
      glitchBtn.blur();
      this.actions.onTriggerGlitchPulse();
    });
    secColor.append(glitchBtn);

    // --- Section 5b: Áudio Procedural Espacial (Web Audio API) ---
    const secAudio = createSection('ÁUDIO PROCEDURAL', true);
    addSlider(secAudio, 'masterVolume', 'Master', 0.0, 1.0, 0.02, (v) => `${Math.round(v * 100)}%`);
    addSlider(secAudio, 'ambientVolume', 'Ambiente', 0.0, 1.0, 0.02, (v) => `${Math.round(v * 100)}%`);
    addSlider(secAudio, 'sfxVolume', 'SFX', 0.0, 1.0, 0.02, (v) => `${Math.round(v * 100)}%`);

    const muteRow = document.createElement('div');
    muteRow.className = 'flex items-center justify-between text-[10px] pt-0.5';
    const muteLbl = document.createElement('span');
    muteLbl.className = 'text-[#94A3B8]';
    muteLbl.textContent = 'Áudio [V]';
    this.audioMuteBtn = document.createElement('button');
    this.audioMuteBtn.type = 'button';
    this.audioMuteBtn.setAttribute('data-testid', 'btn-audio-mute');
    this.audioMuteBtn.addEventListener('click', () => {
      this.audioMuteBtn.blur();
      this.actions.onToggleAudioMute?.();
    });
    muteRow.append(muteLbl, this.audioMuteBtn);
    secAudio.append(muteRow);

    // --- Section 6: Mundo & Utilitários ---
    const secWorld = createSection('MUNDO & UTILITÁRIOS', true);
    const sceneRow = document.createElement('div');
    sceneRow.className = 'grid grid-cols-3 gap-1';
    const sceneDefs: Array<{ id: SceneId; label: string }> = [
      { id: 'openworld', label: 'Mundo Aberto' },
      { id: 'test', label: 'Shrine' },
      { id: 'survival', label: 'Floresta' },
    ];
    for (const sd of sceneDefs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = sd.label;
      btn.setAttribute('data-testid', `scene-btn-${sd.id}`);
      btn.addEventListener('click', () => {
        btn.blur();
        this.actions.onSelectScene(sd.id);
      });
      this.sceneButtons.set(sd.id, btn);
      sceneRow.append(btn);
    }
    secWorld.append(sceneRow);

    // Editable World Seed + Regenerate Open World button
    const seedWrap = document.createElement('div');
    seedWrap.className = 'flex flex-col gap-1 pt-1 border-t border-[#17212E]';
    const seedLbl = document.createElement('span');
    seedLbl.className = 'text-[10px] text-[#94A3B8]';
    seedLbl.textContent = 'World Seed (Mundo Aberto)';

    const seedControls = document.createElement('div');
    seedControls.className = 'flex items-center gap-1';

    this.worldSeedInput = document.createElement('input');
    this.worldSeedInput.type = 'text';
    this.worldSeedInput.value = 'KUROJI-7713';
    this.worldSeedInput.placeholder = 'Ex: KUROJI-7713';
    this.worldSeedInput.className =
      'min-w-0 flex-1 px-1.5 py-1 bg-[#050A10] border border-[#1E293B] focus:border-[#38BDF8] outline-none text-[10px] text-[#E2E8F0] tracking-wider select-text';
    this.worldSeedInput.setAttribute('data-testid', 'world-seed-input');
    this.worldSeedInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.worldSeedInput.blur();
        this.actions.onRegenerateOpenWorld(this.worldSeedInput.value.trim() || 'KUROJI-7713');
      }
    });

    const genBtn = document.createElement('button');
    genBtn.type = 'button';
    genBtn.className =
      'px-2 py-1 text-[10px] tracking-wide border border-[#0E7490] bg-[#082F49] hover:border-[#38BDF8] text-[#BAE6FD] cursor-pointer whitespace-nowrap';
    genBtn.textContent = 'Gerar Novo Mapa';
    genBtn.setAttribute('data-testid', 'btn-generate-map');
    genBtn.addEventListener('click', () => {
      genBtn.blur();
      const raw = this.worldSeedInput.value.trim();
      const nextSeed =
        raw.length > 0 ? raw : `KUROJI-${Math.floor(1000 + Math.random() * 9000)}`;
      this.worldSeedInput.value = nextSeed;
      this.actions.onRegenerateOpenWorld(nextSeed);
    });

    seedControls.append(this.worldSeedInput, genBtn);
    seedWrap.append(seedLbl, seedControls);
    secWorld.append(seedWrap);

    const utilGrid = document.createElement('div');
    utilGrid.className = 'grid grid-cols-2 gap-1.5';

    const makeActionBtn = (label: string, testId: string, onClick: () => void, accent = false) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = accent
        ? 'py-1 px-2 text-[10px] tracking-wide border border-[#7F1D1D] bg-[#240B10] hover:border-[#F43F5E] text-[#FDA4AF] cursor-pointer'
        : 'py-1 px-2 text-[10px] tracking-wide border border-[#1E293B] bg-[#0F172A] hover:border-[#38BDF8] text-[#CBD5E1] cursor-pointer';
      btn.textContent = label;
      btn.setAttribute('data-testid', testId);
      btn.addEventListener('click', () => {
        btn.blur();
        onClick();
      });
      return btn;
    };

    utilGrid.append(
      makeActionBtn('Invocar Onda [K]', 'btn-spawn-wave', () => this.actions.onSpawnEnemyWave?.(), true),
      makeActionBtn('Habilidade [E]', 'btn-ability', () => this.actions.onTriggerAbility(), true),
      makeActionBtn('Reset Câmera [Home]', 'btn-reset-cam', () => this.actions.onResetHeroCamera()),
      makeActionBtn('Reset Padrão', 'btn-reset-default', () => {
        this.activePreset = 'surface-ascii-3d';
        this.actions.onResetCalibration();
      })
    );

    this.copyBtn = makeActionBtn('Copiar Preset JSON', 'btn-copy-preset', () => {
      const payload = JSON.stringify(
        {
          engine: 'kuroji-ascii-3d',
          renderMode: this.activeRenderMode,
          ...this.state,
        },
        null,
        2
      );
      if (navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(payload).catch(() => {});
      }
      this.copyBtn.textContent = 'Copiado!';
      if (this.copyResetTimer !== null) window.clearTimeout(this.copyResetTimer);
      this.copyResetTimer = window.setTimeout(() => {
        if (!this.disposed) this.copyBtn.textContent = 'Copiar Preset JSON';
      }, 1600);
    });
    utilGrid.append(this.copyBtn);
    secWorld.append(utilGrid);

    this.drawer.append(drawerHead, scrollBody);
    this.root.append(this.topBadgeEl, this.controlsHintEl, this.studioToggleBtn, this.drawer);
    container.appendChild(this.root);

    this.syncAllControls();
  }

  public isDrawerOpen(): boolean {
    return this.drawerOpen;
  }

  public setDrawerOpen(open: boolean): void {
    if (this.drawerOpen === open) return;
    this.drawerOpen = open;
    this.drawer.classList.toggle('translate-x-full', !open);
    this.drawer.classList.toggle('translate-x-0', open);
    this.studioToggleBtn.classList.toggle('hidden', open);
    this.studioToggleBtn.setAttribute('aria-expanded', String(open));
    this.actions.onDrawerToggle?.(open);
  }

  public toggleDrawer(): void {
    this.setDrawerOpen(!this.drawerOpen);
  }

  // Legacy keybind compatibility aliases
  public toggleCalibrationDock(): void {
    this.toggleDrawer();
  }

  public toggleTelemetryPanel(): void {
    this.topBadgeEl.classList.toggle('hidden');
  }

  public setState(nextState: HybridCalibrationState, presetId: StudioPresetId | null = null): void {
    this.state = { ...nextState };
    this.activePreset = presetId;
    this.syncAllControls();
  }

  public setWorldSeed(seed: string): void {
    if (this.worldSeedInput.value !== seed) {
      this.worldSeedInput.value = seed;
    }
  }

  private syncPresetButtons(): void {
    for (const [id, btn] of this.presetButtons.entries()) {
      const active = id === this.activePreset;
      btn.className = active
        ? 'py-1 px-1.5 text-[10px] tracking-wide border border-[#38BDF8] bg-[#0C2538] text-[#E0F2FE] cursor-pointer text-left truncate'
        : 'py-1 px-1.5 text-[10px] tracking-wide border border-[#1E293B] bg-[#0F172A]/80 hover:border-[#475569] text-[#94A3B8] cursor-pointer text-left truncate';
    }
  }

  private syncAllControls(): void {
    this.syncPresetButtons();

    for (const [key, handle] of this.sliders.entries()) {
      const v = Number(this.state[key]);
      handle.input.value = String(v);
      handle.valueEl.textContent = handle.format(v);
    }

    for (const [id, btn] of this.charsetButtons.entries()) {
      const active = id === this.state.charset;
      btn.className = active
        ? 'py-1 text-[10px] border border-[#38BDF8] bg-[#0C2538] text-[#E0F2FE] cursor-pointer'
        : 'py-1 text-[10px] border border-[#1E293B] bg-[#0F172A]/80 hover:border-[#475569] text-[#94A3B8] cursor-pointer';
    }

    for (const [gm, btn] of this.grassGlyphButtons.entries()) {
      const active = gm === this.state.grassGlyphMode;
      btn.className = active
        ? 'py-1 text-[10px] border border-[#34D399] bg-[#08241C] text-[#A7F3D0] cursor-pointer'
        : 'py-1 text-[10px] border border-[#1E293B] bg-[#0F172A]/80 hover:border-[#475569] text-[#94A3B8] cursor-pointer';
    }

    const foliageOn = this.state.foliageOverlapEnabled;
    this.foliageToggleBtn.textContent = foliageOn ? 'ON' : 'OFF';
    this.foliageToggleBtn.className = foliageOn
      ? 'px-2.5 py-0.5 text-[10px] border border-[#34D399] bg-[#08241C] text-[#6EE7B7] cursor-pointer'
      : 'px-2.5 py-0.5 text-[10px] border border-[#334155] bg-[#0F172A] text-[#64748B] cursor-pointer';

    for (const [cm, btn] of this.colorModeButtons.entries()) {
      const active = cm === this.state.colorMode;
      btn.className = active
        ? 'py-1 text-[10px] border border-[#38BDF8] bg-[#0C2538] text-[#E0F2FE] cursor-pointer'
        : 'py-1 text-[10px] border border-[#1E293B] bg-[#0F172A]/80 hover:border-[#475569] text-[#94A3B8] cursor-pointer';
    }

    const muted = this.state.audioMuted;
    this.audioMuteBtn.textContent = muted ? 'MUTE [V]' : 'ATIVO [V]';
    this.audioMuteBtn.className = muted
      ? 'px-2.5 py-0.5 text-[10px] border border-[#991B1B] bg-[#280B11] text-[#FDA4AF] cursor-pointer'
      : 'px-2.5 py-0.5 text-[10px] border border-[#34D399] bg-[#08241C] text-[#6EE7B7] cursor-pointer';

    this.hatToggleBtn.textContent = this.heroHatVisible ? 'Chapéu Gat [H]: ON' : 'Chapéu Gat [H]: OFF';
    this.hatToggleBtn.className = this.heroHatVisible
      ? 'w-full py-1 px-2 text-[10px] tracking-wide border border-[#F59E0B] bg-[#241A08] text-[#FDE68A] cursor-pointer text-center'
      : 'w-full py-1 px-2 text-[10px] tracking-wide border border-[#1E293B] bg-[#0F172A] hover:border-[#38BDF8] text-[#94A3B8] cursor-pointer text-center';

    for (const [mid, btn] of this.modelModeButtons.entries()) {
      const active = mid === this.playerModelMode;
      btn.className = active
        ? 'py-1 px-1 text-[9px] border border-[#F43F5E] bg-[#2A0B14] text-[#FECDD3] cursor-pointer truncate'
        : 'py-1 px-1 text-[9px] border border-[#1E293B] bg-[#0F172A]/80 hover:border-[#475569] text-[#94A3B8] cursor-pointer truncate';
    }
    this.glbStatusEl.textContent = this.playerGlbLabel;

    for (const [sid, btn] of this.sceneButtons.entries()) {
      const active = sid === this.activeSceneId;
      btn.className = active
        ? 'py-1 text-[10px] border border-[#F59E0B] bg-[#241A08] text-[#FDE68A] cursor-pointer'
        : 'py-1 text-[10px] border border-[#1E293B] bg-[#0F172A]/80 hover:border-[#475569] text-[#94A3B8] cursor-pointer';
    }
  }

  public update(metrics: DebugMetrics): void {
    if (this.disposed) return;

    this.activeRenderMode = metrics.renderMode;
    if (metrics.sceneId && metrics.sceneId !== this.activeSceneId) {
      this.activeSceneId = metrics.sceneId;
      this.controlsHintEl.classList.toggle('hidden', this.activeSceneId !== 'test');
      this.syncAllControls();
    }

    if (typeof metrics.audioMuted === 'boolean' && metrics.audioMuted !== this.state.audioMuted) {
      this.state = { ...this.state, audioMuted: metrics.audioMuted };
      this.syncAllControls();
    }

    if (typeof metrics.heroHatVisible === 'boolean' && metrics.heroHatVisible !== this.heroHatVisible) {
      this.heroHatVisible = metrics.heroHatVisible;
      this.syncAllControls();
    }

    if (metrics.playerModelMode && metrics.playerModelMode !== this.playerModelMode) {
      this.playerModelMode = metrics.playerModelMode;
      this.syncAllControls();
    }
    if (metrics.playerGlbLabel && metrics.playerGlbLabel !== this.playerGlbLabel) {
      this.playerGlbLabel = metrics.playerGlbLabel;
      this.glbStatusEl.textContent = this.playerGlbLabel;
    }

    const fpsStr = Math.round(metrics.fps).toString().padStart(2, ' ');
    const audioTag = this.state.audioMuted ? 'MUTE' : metrics.audioUnlocked ? '♪ ON' : '♪';
    const badgeText = `KUROJI · ${fpsStr} FPS · ${metrics.gridCols}×${metrics.gridRows} · ${metrics.drawCalls} DC · ${audioTag}`;
    if (badgeText !== this.lastBadgeText) {
      this.lastBadgeText = badgeText;
      this.topBadgeEl.textContent = badgeText;
    }

    const modeLabel =
      metrics.renderMode === 'SURFACE_ASCII_3D'
        ? '3D ASCII'
        : metrics.renderMode === 'MATRIX'
          ? 'MATRIX'
          : metrics.renderMode === 'RAW_3D'
            ? 'RAW 3D'
            : metrics.renderMode === 'WIREFRAME'
              ? 'WIRE'
              : metrics.renderMode === 'LEGACY_SURFACE'
                ? 'LEGACY'
                : 'PURE ASCII';
    if (this.drawerModeTag.textContent !== modeLabel) {
      this.drawerModeTag.textContent = modeLabel;
    }

    if (typeof document !== 'undefined') {
      document.body.dataset.renderMode = metrics.renderMode.toLowerCase();
      document.body.dataset.matrixMode = metrics.matrixMode ? 'true' : 'false';
      document.body.dataset.gridCols = String(metrics.gridCols);
      document.body.dataset.gridRows = String(metrics.gridRows);
      document.body.dataset.drawCalls = String(metrics.drawCalls);
      document.body.dataset.triangles = String(metrics.triangles);
      document.body.dataset.geometries = String(metrics.geometries);
      document.body.dataset.textures = String(metrics.textures);
      document.body.dataset.fps = String(Math.round(metrics.fps));
      document.body.dataset.frameMs = metrics.frameTimeMs.toFixed(1);
      document.body.dataset.audioMuted = this.state.audioMuted ? 'true' : 'false';
      document.body.dataset.heroHat = this.heroHatVisible ? 'on' : 'off';
      document.body.dataset.playerModel = this.playerModelMode;
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.copyResetTimer !== null) {
      window.clearTimeout(this.copyResetTimer);
      this.copyResetTimer = null;
    }
    if (this.root.parentElement) {
      this.root.parentElement.removeChild(this.root);
    }
  }
}

export { StudioWorkbench as DebugOverlay };
