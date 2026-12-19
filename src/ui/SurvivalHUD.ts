import {
  CombatTelemetrySnapshot,
  EventBus,
  KurojiEventMap,
  MinimapEventPayload,
  PlayerMovementState,
  VitalsSnapshot,
} from '../core/EventBus';
import type { NpcDialoguePayload } from '../entities/NpcSystem';
import type { SpellKey, SpellType } from '../graphics/asciiMath';
import {
  ExploredWorldMapBuffer,
  MINIMAP_CELL_FILLS,
  MINIMAP_COLORS,
  ProjectedPoint2D,
  computeVitalsClusterOpacity,
  getStructureMarkerGlyph,
  projectIsometricWorldDelta,
  projectPlayerYawToCanvasAngle,
} from './MinimapProjection';

import {
  CAPITAL_RADIUS,
  CITY_RESERVATION_HALF_SPAN,
  COASTAL_ISLETS,
  CONTINENT_BASE_RADIUS,
  CONTINENT_BRIDGE_SPOTS,
  CONTINENT_HARD_LIMIT,
  CONTINENT_PORTS,
  FOREST_LAKE_CENTER,
  FOREST_LAKE_RADIUS,
  sampleCoastRadius,
} from '../world/TerrainHeightfield';

const MINIMAP_PX = 152;
const WORLD_MAP_PX = 440;
const WORLD_MAP_RADIUS_M = 144;

interface CompactSkillSlot {
  button: HTMLButtonElement;
  glyphEl: HTMLSpanElement;
  cooldownEl: HTMLSpanElement;
  readyBorderClass: string;
  activeBorderClass: string;
  readyTextClass: string;
  lastPct: number;
  lastMode: 'ready' | 'cooldown' | 'active';
}

export interface SurvivalHudActions {
  onSwitchToTestScene?: () => void;
  onCastSpell?: (key: SpellKey) => void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { tagName?: string; isContentEditable?: boolean };
  if (el.isContentEditable) return true;
  const tag = el.tagName?.toUpperCase();
  return tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA';
}

/**
 * Minimalist "Menos é Mais" ARPG HUD (Diablo 4 / PoE 2 / BG3 discipline):
 * - Top-Right: 152×152px real-time topographic canvas minimap rotated to the 45° isometric camera
 *   with North indicator, golden structures, crimson enemies, rose-amber allies, cyan NPCs, white
 *   player arrow, and a single discreet `BIOME · PROPERTY` + `[M]` caption line.
 * - Center Overlay (`[M]`): 440×440px translucent Expanded World Map showing explored chunks,
 *   structures, live entities, compact legend, and live `(X, Z)` coordinates.
 * - Bottom-Center (< 56px total height): Ultra-compact crimson Health (140×6px) & cyan/amber
 *   Vigor (140×4px) bars above 4 square 36×36px ASCII skill slots (`LMB`, `Q`, `E`, `R`) that
 *   dim smoothly to 0.62 opacity when idle out of combat.
 * - Contextual `[F]` prompt & NPC dialogue box appear only when relevant.
 */
export class SurvivalHUD {
  private readonly root: HTMLDivElement;
  private readonly topRightWrap: HTMLDivElement;
  private readonly bottomClusterEl: HTMLDivElement;
  private readonly unsubscribers: Array<() => void> = [];

  private readonly minimapCanvas: HTMLCanvasElement;
  private readonly minimapCtx: CanvasRenderingContext2D | null;
  private readonly locationCaptionEl: HTMLSpanElement;
  private readonly clockWeatherEl: HTMLSpanElement;

  private readonly worldMapBackdrop: HTMLDivElement;
  private readonly worldMapCanvas: HTMLCanvasElement;
  private readonly worldMapCtx: CanvasRenderingContext2D | null;
  private readonly worldMapCoordsEl: HTMLSpanElement;
  private readonly worldMapBiomeEl: HTMLSpanElement;
  private readonly worldMapModeBtn: HTMLButtonElement;
  private readonly exploredMap = new ExploredWorldMapBuffer();
  private worldMapOpen = false;
  private worldMapContinentView = true;
  private lastClockWeatherText = '';

  private readonly healthFillEl: HTMLSpanElement;
  private readonly vigorFillEl: HTMLSpanElement;
  private readonly slashSlot: CompactSkillSlot;
  private readonly spellSlots: Record<SpellKey, CompactSkillSlot>;

  private readonly eventBus: EventBus<KurojiEventMap>;
  private readonly interactionPromptEl: HTMLDivElement;
  private readonly interactionToastEl: HTMLDivElement;
  private readonly dialogueCardEl: HTMLElement;
  private readonly dialogueTitleEl: HTMLSpanElement;
  private readonly dialogueRoleEl: HTMLSpanElement;
  private readonly dialogueGreetingEl: HTMLParagraphElement;
  private readonly dialogueLoreEl: HTMLParagraphElement;
  private readonly dialogueActionBtn: HTMLButtonElement;
  private activeDialogue: NpcDialoguePayload | null = null;
  private toastTimer: number | null = null;

  private readonly reticleEl: HTMLDivElement;
  private readonly reticleRingEl: SVGCircleElement;
  private readonly reticleDotEl: SVGCircleElement;
  private readonly canvasEl: HTMLCanvasElement | null;
  private readonly prevCanvasCursor: string;
  private readonly suppressedExternalReticles: Array<{ el: HTMLElement; prevDisplay: string }> = [];
  private reticleVisible = false;
  private reticleX = -9999;
  private reticleY = -9999;
  private reticlePulseTimer: number | null = null;

  private readonly projScratch: ProjectedPoint2D = { u: 0, v: 0 };
  private lastMinimapPayload: MinimapEventPayload | null = null;
  private lastCaptionText = '';
  private lastHealthPct = 100;
  private lastVigorPct = 100;
  private lastVigorLow = false;
  private currentHealth = 100;
  private inCombat = false;
  private hasActiveCastOrCombo = false;
  private lastClusterOpacity = -1;
  private lastPromptText = '';
  private lastState = '';
  private fallbackPlayerX = 0;
  private fallbackPlayerZ = 0;
  private fallbackPlayerYaw = 0;
  private fallbackBiome = 'MUNDO ABERTO';
  private fallbackProperty: string | null = null;
  private disposed = false;

  constructor(
    container: HTMLElement,
    eventBus: EventBus<KurojiEventMap>,
    actions: SurvivalHudActions = {}
  ) {
    this.eventBus = eventBus;
    this.root = document.createElement('div');
    this.root.className =
      'pointer-events-none fixed inset-0 z-20 flex flex-col justify-between p-4 text-[#E4EEF5] font-mono select-none';
    this.root.setAttribute('data-testid', 'survival-hud-root');

    // --- 1. Top-Right Tactical Topographic Minimap (152x152px) ---
    this.topRightWrap = document.createElement('div');
    this.topRightWrap.className =
      'flex justify-end transition-[padding] duration-150';

    const minimapBox = document.createElement('section');
    minimapBox.className = 'pointer-events-auto flex flex-col items-end gap-1';
    minimapBox.setAttribute('aria-label', 'Minimapa Topográfico Tático');
    minimapBox.setAttribute('data-testid', 'survival-minimap-panel');
    minimapBox.setAttribute('data-studio-ui', 'true');

    const mapFrame = document.createElement('div');
    mapFrame.className =
      'relative w-[152px] h-[152px] border border-[#7d9299]/30 bg-[rgba(5,10,15,0.72)] overflow-hidden shadow-[0_6px_22px_rgba(0,0,0,0.45)]';

    this.minimapCanvas = document.createElement('canvas');
    this.minimapCanvas.width = MINIMAP_PX;
    this.minimapCanvas.height = MINIMAP_PX;
    this.minimapCanvas.className = 'block w-[152px] h-[152px] cursor-pointer';
    this.minimapCanvas.setAttribute('data-testid', 'survival-minimap-canvas');
    this.minimapCanvas.title = 'Abrir Mapa Expandido [M]';
    this.minimapCanvas.addEventListener('click', () => {
      this.toggleWorldMap();
    });
    this.minimapCtx = this.minimapCanvas.getContext('2d');
    mapFrame.append(this.minimapCanvas);

    // Single discreet caption line below minimap: BIOME · PROPERTY + subtle [M]
    const captionRow = document.createElement('div');
    captionRow.className =
      'w-[152px] flex items-center justify-between gap-1.5 px-0.5 text-[9.5px] leading-none tracking-[0.07em] text-[#9fb6c4]/90';

    this.locationCaptionEl = document.createElement('span');
    this.locationCaptionEl.className = 'truncate min-w-0 uppercase';
    this.locationCaptionEl.textContent = 'MUNDO ABERTO';
    this.locationCaptionEl.setAttribute('data-testid', 'minimap-caption');

    const mapKeyBtn = document.createElement('button');
    mapKeyBtn.type = 'button';
    mapKeyBtn.className =
      'shrink-0 text-[9px] tracking-wider text-[#cbd5e1]/80 hover:text-[#f3c969] transition-colors cursor-pointer bg-transparent border-0 p-0';
    mapKeyBtn.textContent = '[M]';
    mapKeyBtn.setAttribute('data-testid', 'world-map-toggle');
    mapKeyBtn.setAttribute('aria-label', 'Alternar Mapa Mundi [M]');
    mapKeyBtn.addEventListener('click', () => {
      mapKeyBtn.blur();
      this.toggleWorldMap();
    });

    captionRow.append(this.locationCaptionEl, mapKeyBtn);

    const clockRow = document.createElement('div');
    clockRow.className =
      'w-[152px] flex items-center justify-between gap-1 px-0.5 text-[8.5px] leading-none tracking-[0.08em] text-[#7ea1b5]/85 tabular-nums';
    this.clockWeatherEl = document.createElement('span');
    this.clockWeatherEl.className = 'truncate uppercase';
    this.clockWeatherEl.textContent = '17:36 · CÉU LIMPO';
    this.clockWeatherEl.setAttribute('data-testid', 'minimap-clock-weather');
    clockRow.append(this.clockWeatherEl);

    minimapBox.append(mapFrame, captionRow, clockRow);
    this.topRightWrap.append(minimapBox);

    // --- 2. Expanded World Map Overlay ([M], 440x440px canvas) ---
    this.worldMapBackdrop = document.createElement('div');
    this.worldMapBackdrop.className =
      'hidden pointer-events-auto fixed inset-0 z-35 flex items-center justify-center bg-[rgba(3,7,11,0.58)]';
    this.worldMapBackdrop.setAttribute('data-testid', 'world-map-overlay');
    this.worldMapBackdrop.setAttribute('role', 'dialog');
    this.worldMapBackdrop.setAttribute('aria-label', 'Mapa Mundi Expandido');
    this.worldMapBackdrop.addEventListener('click', (event) => {
      if (event.target === this.worldMapBackdrop) {
        this.setWorldMapOpen(false);
      }
    });

    const worldMapPanel = document.createElement('div');
    worldMapPanel.className =
      'w-[464px] max-w-[94vw] bg-[rgba(5,10,15,0.92)] border border-[#7d9299]/35 p-3 flex flex-col gap-2 shadow-[0_18px_48px_rgba(0,0,0,0.72)]';
    worldMapPanel.setAttribute('data-studio-ui', 'true');
    worldMapPanel.addEventListener('mousedown', (e) => e.stopPropagation());
    worldMapPanel.addEventListener('wheel', (e) => e.stopPropagation());

    const wmHeader = document.createElement('div');
    wmHeader.className =
      'flex items-center justify-between gap-2 pb-1.5 border-b border-[#7d9299]/20 text-[10px] tracking-[0.12em]';

    this.worldMapBiomeEl = document.createElement('span');
    this.worldMapBiomeEl.className = 'text-[#e2edf5] font-semibold truncate uppercase';
    this.worldMapBiomeEl.textContent = 'MAPA MUNDI · MUNDO ABERTO';

    const wmHeadRight = document.createElement('div');
    wmHeadRight.className = 'flex items-center gap-3 shrink-0';

    this.worldMapCoordsEl = document.createElement('span');
    this.worldMapCoordsEl.className = 'text-[#8ea8b8] tabular-nums';
    this.worldMapCoordsEl.textContent = '(0, 0)';
    this.worldMapCoordsEl.setAttribute('data-testid', 'world-map-coords');

    this.worldMapModeBtn = document.createElement('button');
    this.worldMapModeBtn.type = 'button';
    this.worldMapModeBtn.className =
      'px-1.5 py-0.5 text-[9px] tracking-wider border border-[#38bdf8]/45 bg-[#082233] text-[#bae6fd] hover:border-[#38bdf8] cursor-pointer';
    this.worldMapModeBtn.textContent = 'CONTINENTE';
    this.worldMapModeBtn.setAttribute('data-testid', 'world-map-mode-toggle');
    this.worldMapModeBtn.addEventListener('click', () => {
      this.worldMapModeBtn.blur();
      this.worldMapContinentView = !this.worldMapContinentView;
      this.worldMapModeBtn.textContent = this.worldMapContinentView ? 'CONTINENTE' : 'LOCAL';
      this.renderWorldMap();
    });

    const wmCloseBtn = document.createElement('button');
    wmCloseBtn.type = 'button';
    wmCloseBtn.className =
      'text-[#94a3b8] hover:text-white cursor-pointer bg-transparent border-0 p-0 text-[10px] tracking-wider';
    wmCloseBtn.textContent = '[M] ×';
    wmCloseBtn.setAttribute('data-testid', 'world-map-close');
    wmCloseBtn.addEventListener('click', () => {
      wmCloseBtn.blur();
      this.setWorldMapOpen(false);
    });

    wmHeadRight.append(this.worldMapModeBtn, this.worldMapCoordsEl, wmCloseBtn);
    wmHeader.append(this.worldMapBiomeEl, wmHeadRight);

    this.worldMapCanvas = document.createElement('canvas');
    this.worldMapCanvas.width = WORLD_MAP_PX;
    this.worldMapCanvas.height = WORLD_MAP_PX;
    this.worldMapCanvas.className =
      'block w-full aspect-square max-w-[440px] max-h-[440px] border border-[#7d9299]/25 bg-[rgba(5,10,15,0.88)] mx-auto';
    this.worldMapCanvas.setAttribute('data-testid', 'world-map-canvas');
    this.worldMapCtx = this.worldMapCanvas.getContext('2d');

    const wmLegend = document.createElement('div');
    wmLegend.className =
      'flex flex-wrap items-center justify-between gap-x-3 gap-y-1 pt-1 text-[9.5px] tracking-[0.06em] text-[#8ea8b8]';

    const buildLegendGroup = (
      items: ReadonlyArray<{ glyph: string; colorClass: string; label: string }>
    ): HTMLSpanElement => {
      const group = document.createElement('span');
      group.className = 'inline-flex items-center gap-1.5';
      for (let i = 0; i < items.length; i++) {
        if (i > 0) {
          group.append(document.createTextNode('·'));
        }
        const entry = document.createElement('span');
        const glyphEl = document.createElement('span');
        glyphEl.className = `${items[i].colorClass} font-semibold`;
        glyphEl.textContent = items[i].glyph;
        entry.append(glyphEl, document.createTextNode(` ${items[i].label}`));
        group.append(entry);
      }
      return group;
    };

    wmLegend.append(
      buildLegendGroup([
        { glyph: 'C', colorClass: 'text-[#38bdf8]', label: 'Capital' },
        { glyph: 'L', colorClass: 'text-[#67e8f9]', label: 'Lago' },
        { glyph: 'H', colorClass: 'text-[#fbbf24]', label: 'Porto' },
        { glyph: 'B', colorClass: 'text-[#f3c969]', label: 'Ponte' },
        { glyph: 'V', colorClass: 'text-[#f3c969]', label: 'Vila' },
      ]),
      buildLegendGroup([
        { glyph: '●', colorClass: 'text-[#e8455a]', label: 'Inimigo' },
        { glyph: '●', colorClass: 'text-[#6ce0f5]', label: 'NPC' },
      ])
    );

    worldMapPanel.append(wmHeader, this.worldMapCanvas, wmLegend);
    this.worldMapBackdrop.append(worldMapPanel);

    // --- 3. Bottom-Center Contextual Prompt, Dialogue & Ultra-Compact Vital/Skills Cluster (< 56px) ---
    const bottomStack = document.createElement('div');
    bottomStack.className = 'flex flex-col items-center gap-2';

    this.interactionToastEl = document.createElement('div');
    this.interactionToastEl.className =
      'hidden px-2.5 py-1 bg-[rgba(5,10,15,0.84)] border border-[#7d9299]/35 text-[10px] tracking-wider text-[#cfe5f2]';
    this.interactionToastEl.setAttribute('data-testid', 'interaction-toast');

    this.dialogueCardEl = document.createElement('section');
    this.dialogueCardEl.className =
      'hidden pointer-events-auto w-[min(480px,92vw)] bg-[rgba(5,10,15,0.94)] border border-[#7d9299]/45 px-4 py-3 flex flex-col gap-2 text-xs';
    this.dialogueCardEl.setAttribute('aria-label', 'Diálogo com NPC');
    this.dialogueCardEl.setAttribute('data-testid', 'npc-dialogue-box');
    this.dialogueCardEl.setAttribute('data-studio-ui', 'true');

    const dlgHead = document.createElement('div');
    dlgHead.className =
      'flex items-center justify-between gap-2 pb-1.5 border-b border-[#7d9299]/20';
    const dlgTitleWrap = document.createElement('div');
    dlgTitleWrap.className = 'flex items-center gap-2 min-w-0';
    this.dialogueTitleEl = document.createElement('span');
    this.dialogueTitleEl.className = 'font-semibold tracking-[0.1em] text-[#f3c969] text-[11px]';
    this.dialogueRoleEl = document.createElement('span');
    this.dialogueRoleEl.className = 'text-[9.5px] tracking-wider text-[#6ce0f5]';
    dlgTitleWrap.append(this.dialogueTitleEl, this.dialogueRoleEl);

    const dlgCloseBtn = document.createElement('button');
    dlgCloseBtn.type = 'button';
    dlgCloseBtn.className =
      'px-1.5 py-0.5 text-[10px] border border-[#7d9299]/30 text-[#94a3b8] hover:text-white cursor-pointer';
    dlgCloseBtn.textContent = '[F / Esc]';
    dlgCloseBtn.setAttribute('data-testid', 'npc-dialogue-close');
    dlgCloseBtn.addEventListener('click', () => {
      dlgCloseBtn.blur();
      this.eventBus.emit('dialogue:changed', { dialogue: null });
    });
    dlgHead.append(dlgTitleWrap, dlgCloseBtn);

    this.dialogueGreetingEl = document.createElement('p');
    this.dialogueGreetingEl.className = 'm-0 text-[12px] leading-relaxed text-[#e4eef5]';

    this.dialogueLoreEl = document.createElement('p');
    this.dialogueLoreEl.className = 'm-0 text-[11px] leading-relaxed text-[#8ea8b8]';

    const dlgFooter = document.createElement('div');
    dlgFooter.className = 'flex items-center justify-between gap-2 pt-1.5 border-t border-[#7d9299]/20';

    this.dialogueActionBtn = document.createElement('button');
    this.dialogueActionBtn.type = 'button';
    this.dialogueActionBtn.className =
      'px-2.5 py-1 text-[10px] tracking-wider border border-[#6ce0f5]/45 bg-[#082536] hover:border-[#6ce0f5] text-[#e0f2fe] cursor-pointer';
    this.dialogueActionBtn.setAttribute('data-testid', 'npc-dialogue-action');
    this.dialogueActionBtn.addEventListener('click', () => {
      this.dialogueActionBtn.blur();
      if (!this.activeDialogue) return;
      this.eventBus.emit('dialogue:actionRequested', {
        npcId: this.activeDialogue.npcId,
        actionKind: this.activeDialogue.actionKind,
        propertyId: this.activeDialogue.propertyId,
      });
    });

    dlgFooter.append(this.dialogueActionBtn);
    this.dialogueCardEl.append(dlgHead, this.dialogueGreetingEl, this.dialogueLoreEl, dlgFooter);

    this.interactionPromptEl = document.createElement('div');
    this.interactionPromptEl.className =
      'hidden px-2.5 py-1 bg-[rgba(5,10,15,0.84)] border border-[#f3c969]/65 text-[10.5px] tracking-[0.08em] text-[#f3c969]';
    this.interactionPromptEl.setAttribute('data-testid', 'interaction-prompt');

    // Ultra-Compact Bottom Vital & Skills Cluster (total height = 6 + 2 + 4 + 4 + 36 = 52px < 56px)
    this.bottomClusterEl = document.createElement('div');
    this.bottomClusterEl.className =
      'pointer-events-auto flex flex-col items-center gap-[4px] transition-opacity duration-300';
    this.bottomClusterEl.style.opacity = '0.62';
    this.bottomClusterEl.setAttribute('data-testid', 'compact-hud-cluster');

    // Vital bars stack (140px x 6px crimson Health + 2px gap + 140px x 4px cyan/amber Vigor = 12px)
    const barsWrap = document.createElement('div');
    barsWrap.className = 'flex flex-col items-center gap-[2px] w-[140px]';
    barsWrap.setAttribute('aria-label', 'Vida e Vigor');

    const healthTrack = document.createElement('div');
    healthTrack.className =
      'w-[140px] h-[6px] bg-[rgba(22,8,12,0.85)] border border-[#e8455a]/35 overflow-hidden';
    this.healthFillEl = document.createElement('span');
    this.healthFillEl.className =
      'block h-full bg-[#dc2626] transition-[width] duration-150';
    this.healthFillEl.style.width = '100%';
    this.healthFillEl.setAttribute('data-testid', 'vital-health');
    healthTrack.append(this.healthFillEl);

    const vigorTrack = document.createElement('div');
    vigorTrack.className =
      'w-[140px] h-[4px] bg-[rgba(8,18,26,0.85)] border border-[#6ce0f5]/25 overflow-hidden';
    this.vigorFillEl = document.createElement('span');
    this.vigorFillEl.className =
      'block h-full bg-[#38bdf8] transition-[width,background-color] duration-150';
    this.vigorFillEl.style.width = '100%';
    this.vigorFillEl.setAttribute('data-testid', 'vital-stamina');
    vigorTrack.append(this.vigorFillEl);

    barsWrap.append(healthTrack, vigorTrack);

    // 4 Square 36x36px ASCII Skill Slots (LMB, Q, E, R)
    const skillRow = document.createElement('div');
    skillRow.className = 'flex items-center gap-1.5';
    skillRow.setAttribute('role', 'toolbar');
    skillRow.setAttribute('aria-label', 'Habilidades');
    skillRow.setAttribute('data-testid', 'ability-bar');

    const makeSquareSlot = (cfg: {
      keyHint: string;
      glyph: string;
      ariaLabel: string;
      testId: string;
      readyBorderClass: string;
      activeBorderClass: string;
      readyTextClass: string;
      onClick?: () => void;
    }): CompactSkillSlot => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `relative w-[36px] h-[36px] overflow-hidden bg-[rgba(5,10,15,0.78)] border ${cfg.readyBorderClass} flex items-center justify-center cursor-pointer transition-colors p-0`;
      btn.setAttribute('data-testid', cfg.testId);
      btn.setAttribute('aria-label', cfg.ariaLabel);
      if (cfg.onClick) {
        btn.addEventListener('click', () => {
          btn.blur();
          cfg.onClick?.();
        });
      }

      // Cooldown dark veil receding from top as skill recharges (height = remaining %)
      const cooldownEl = document.createElement('span');
      cooldownEl.className =
        'pointer-events-none absolute inset-x-0 top-0 bg-[rgba(2,5,9,0.74)] transition-[height] duration-75';
      cooldownEl.style.height = '0%';

      const keyHintEl = document.createElement('span');
      keyHintEl.className =
        'pointer-events-none absolute top-[2px] left-[3px] text-[7px] leading-none text-[#94a3b8]/75 tracking-tight';
      keyHintEl.textContent = cfg.keyHint;

      const glyphEl = document.createElement('span');
      glyphEl.className = `relative z-10 text-[11px] font-bold leading-none tracking-[0.04em] ${cfg.readyTextClass}`;
      glyphEl.textContent = cfg.glyph;

      btn.append(cooldownEl, keyHintEl, glyphEl);
      skillRow.append(btn);

      return {
        button: btn,
        glyphEl,
        cooldownEl,
        readyBorderClass: cfg.readyBorderClass,
        activeBorderClass: cfg.activeBorderClass,
        readyTextClass: cfg.readyTextClass,
        lastPct: 100,
        lastMode: 'ready',
      };
    };

    this.slashSlot = makeSquareSlot({
      keyHint: 'LMB',
      glyph: '///',
      ariaLabel: 'Corte [LMB]',
      testId: 'ability-slot-slash',
      readyBorderClass: 'border-[#7d9299]/35 hover:border-[#f3c969]',
      activeBorderClass: 'border-[#fde047] bg-[rgba(36,24,8,0.88)]',
      readyTextClass: 'text-[#f3c969]',
    });

    this.spellSlots = {
      flameCurtain: makeSquareSlot({
        keyHint: 'Q',
        glyph: '|#%',
        ariaLabel: 'Chamas [Q]',
        testId: 'ability-slot-q',
        readyBorderClass: 'border-[#7d9299]/35 hover:border-[#fb923c]',
        activeBorderClass: 'border-[#fb923c] bg-[rgba(38,16,8,0.88)]',
        readyTextClass: 'text-[#fb923c]',
        onClick: () => actions.onCastSpell?.('flameCurtain'),
      }),
      spiritPillars: makeSquareSlot({
        keyHint: 'E',
        glyph: '[|]',
        ariaLabel: 'Pilares [E]',
        testId: 'ability-slot-e',
        readyBorderClass: 'border-[#7d9299]/35 hover:border-[#38bdf8]',
        activeBorderClass: 'border-[#67e8f9] bg-[rgba(8,28,42,0.88)]',
        readyTextClass: 'text-[#38bdf8]',
        onClick: () => actions.onCastSpell?.('spiritPillars'),
      }),
      runeNova: makeSquareSlot({
        keyHint: 'R',
        glyph: '(@)',
        ariaLabel: 'Selo [R]',
        testId: 'ability-slot-r',
        readyBorderClass: 'border-[#7d9299]/35 hover:border-[#c084fc]',
        activeBorderClass: 'border-[#e9d5ff] bg-[rgba(26,12,44,0.88)]',
        readyTextClass: 'text-[#c084fc]',
        onClick: () => actions.onCastSpell?.('runeNova'),
      }),
    };

    this.bottomClusterEl.append(barsWrap, skillRow);

    bottomStack.append(
      this.interactionToastEl,
      this.dialogueCardEl,
      this.interactionPromptEl,
      this.bottomClusterEl
    );

    // --- 4. Circular Dashed Aiming Reticle ---
    const svgNs = 'http://www.w3.org/2000/svg';
    this.reticleEl = document.createElement('div');
    this.reticleEl.className =
      'pointer-events-none fixed top-0 left-0 z-30 w-9 h-9 opacity-0 transition-opacity duration-75 will-change-transform';
    this.reticleEl.setAttribute('aria-hidden', 'true');
    this.reticleEl.setAttribute('data-testid', 'survival-aim-reticle');

    const reticleSvg = document.createElementNS(svgNs, 'svg');
    reticleSvg.setAttribute('viewBox', '0 0 36 36');
    reticleSvg.setAttribute('width', '36');
    reticleSvg.setAttribute('height', '36');
    reticleSvg.classList.add('block', 'w-full', 'h-full', 'overflow-visible');

    const outerShadow = document.createElementNS(svgNs, 'circle');
    outerShadow.setAttribute('cx', '18');
    outerShadow.setAttribute('cy', '18');
    outerShadow.setAttribute('r', '12.5');
    outerShadow.setAttribute('fill', 'none');
    outerShadow.setAttribute('stroke', 'rgba(2, 6, 12, 0.88)');
    outerShadow.setAttribute('stroke-width', '3.6');
    outerShadow.setAttribute('stroke-dasharray', '5 3.5');

    this.reticleRingEl = document.createElementNS(svgNs, 'circle');
    this.reticleRingEl.setAttribute('cx', '18');
    this.reticleRingEl.setAttribute('cy', '18');
    this.reticleRingEl.setAttribute('r', '12.5');
    this.reticleRingEl.setAttribute('fill', 'none');
    this.reticleRingEl.setAttribute('stroke', '#E0F2FE');
    this.reticleRingEl.setAttribute('stroke-width', '1.65');
    this.reticleRingEl.setAttribute('stroke-dasharray', '5 3.5');
    this.reticleRingEl.setAttribute('stroke-linecap', 'round');

    const ticksPath = document.createElementNS(svgNs, 'path');
    ticksPath.setAttribute('d', 'M18 1.5V4.5 M18 31.5V34.5 M1.5 18H4.5 M31.5 18H34.5');
    ticksPath.setAttribute('stroke', 'rgba(103, 232, 249, 0.85)');
    ticksPath.setAttribute('stroke-width', '1.25');
    ticksPath.setAttribute('stroke-linecap', 'round');

    this.reticleDotEl = document.createElementNS(svgNs, 'circle');
    this.reticleDotEl.setAttribute('cx', '18');
    this.reticleDotEl.setAttribute('cy', '18');
    this.reticleDotEl.setAttribute('r', '1.9');
    this.reticleDotEl.setAttribute('fill', '#67E8F9');
    this.reticleDotEl.setAttribute('stroke', 'rgba(2, 6, 12, 0.92)');
    this.reticleDotEl.setAttribute('stroke-width', '0.85');

    reticleSvg.append(outerShadow, this.reticleRingEl, ticksPath, this.reticleDotEl);
    this.reticleEl.append(reticleSvg);

    this.canvasEl = container.querySelector<HTMLCanvasElement>('canvas');
    this.prevCanvasCursor = this.canvasEl ? this.canvasEl.style.cursor : '';
    if (this.canvasEl) {
      this.canvasEl.style.cursor = 'none';
    }

    const existingReticles = container.querySelectorAll<HTMLElement>(
      '[data-testid="cursor-aim-reticle"]'
    );
    for (let i = 0; i < existingReticles.length; i++) {
      const el = existingReticles[i];
      this.suppressedExternalReticles.push({ el, prevDisplay: el.style.display });
      el.style.display = 'none';
    }

    this.root.append(this.topRightWrap, bottomStack, this.worldMapBackdrop, this.reticleEl);
    container.appendChild(this.root);

    this.drawFallbackMinimap();

    if (typeof window !== 'undefined') {
      window.addEventListener('mousemove', this.onWindowMouseMove, { passive: true });
      window.addEventListener('mousedown', this.onWindowMouseDown, { passive: true });
      window.addEventListener('keydown', this.onWindowKeyDown);
      document.addEventListener('mouseleave', this.onDocumentMouseLeave);
    }

    this.unsubscribers.push(
      eventBus.on('vitals:changed', (snap) => this.applyVitals(snap)),
      eventBus.on('player:stateChanged', ({ current }) => this.applyPlayerState(current)),
      eventBus.on('player:combatTelemetry', (snap) => this.applyCombatTelemetry(snap)),
      eventBus.on('location:changed', (payload) => this.applyLocation(payload)),
      eventBus.on('minimap:snapshot', (payload) => this.applyMinimapSnapshot(payload)),
      eventBus.on('interaction:promptChanged', ({ prompt }) => this.applyInteractionPrompt(prompt)),
      eventBus.on('dialogue:changed', ({ dialogue }) => this.applyDialogue(dialogue)),
      eventBus.on('interaction:feedback', ({ message }) => this.showToast(message)),
      eventBus.on('player:attack', () => this.pulseAimReticle('#FBBF24')),
      eventBus.on('player:dash', () => this.pulseAimReticle('#67E8F9')),
      eventBus.on('combat:spellCast', ({ type }) => {
        if (type === 'flame_curtain') this.pulseAimReticle('#FB923C');
        else if (type === 'spirit_pillars') this.pulseAimReticle('#38BDF8');
        else if (type === 'rune_nova') this.pulseAimReticle('#C084FC');
      }),
      eventBus.on('combat:statsChanged', (stats) => {
        if (this.disposed) return;
        this.inCombat = stats.inCombat || stats.activeTelegraphs > 0;
        this.syncClusterOpacity();
      })
    );
  }

  private readonly onWindowKeyDown = (event: KeyboardEvent): void => {
    if (this.disposed || event.repeat) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (isEditableTarget(event.target)) return;

    if (event.code === 'KeyM' && !event.shiftKey) {
      event.preventDefault();
      this.toggleWorldMap();
    } else if (event.code === 'Escape' && this.worldMapOpen) {
      event.preventDefault();
      this.setWorldMapOpen(false);
    }
  };

  private readonly onWindowMouseMove = (event: MouseEvent): void => {
    if (this.disposed) return;
    const target = event.target as HTMLElement | null;
    const overUi = Boolean(
      this.worldMapOpen ||
        (target &&
          typeof target.closest === 'function' &&
          target.closest('[data-studio-ui], button, input, select, textarea, a, [role="button"]'))
    );
    this.updateAimReticle(event.clientX, event.clientY, !overUi);
  };

  private readonly onWindowMouseDown = (event: MouseEvent): void => {
    if (this.disposed || this.worldMapOpen) return;
    if (event.button === 0 && this.reticleVisible) {
      this.pulseAimReticle('#FBBF24');
    } else if (event.button === 2 && this.reticleVisible) {
      this.pulseAimReticle('#67E8F9');
    }
  };

  private readonly onDocumentMouseLeave = (): void => {
    this.updateAimReticle(this.reticleX, this.reticleY, false);
  };

  public isWorldMapOpen(): boolean {
    return this.worldMapOpen;
  }

  public setWorldMapOpen(open: boolean): void {
    if (this.disposed || this.worldMapOpen === open) return;
    this.worldMapOpen = open;
    this.worldMapBackdrop.classList.toggle('hidden', !open);
    if (open) {
      this.updateAimReticle(this.reticleX, this.reticleY, false);
      this.renderWorldMap();
    }
    if (typeof document !== 'undefined') {
      document.body.dataset.worldMapOpen = open ? 'true' : 'false';
    }
  }

  public toggleWorldMap(): void {
    this.setWorldMapOpen(!this.worldMapOpen);
  }

  public updateAimReticle(clientX: number, clientY: number, visible: boolean): void {
    if (this.disposed) return;
    if (visible !== this.reticleVisible) {
      this.reticleVisible = visible;
      this.reticleEl.classList.toggle('opacity-0', !visible);
      this.reticleEl.classList.toggle('opacity-100', visible);
    }
    if (visible && (clientX !== this.reticleX || clientY !== this.reticleY)) {
      this.reticleX = clientX;
      this.reticleY = clientY;
      this.reticleEl.style.transform = `translate3d(${clientX - 18}px, ${clientY - 18}px, 0)`;
    }
  }

  public pulseAimReticle(accentHex: string): void {
    if (this.disposed) return;
    this.reticleRingEl.setAttribute('stroke', accentHex);
    this.reticleDotEl.setAttribute('fill', accentHex);
    if (this.reticlePulseTimer !== null) {
      window.clearTimeout(this.reticlePulseTimer);
    }
    this.reticlePulseTimer = window.setTimeout(() => {
      if (this.disposed) return;
      this.reticleRingEl.setAttribute('stroke', '#E0F2FE');
      this.reticleDotEl.setAttribute('fill', '#67E8F9');
      this.reticlePulseTimer = null;
    }, 180);
  }

  public setRightInset(drawerOpen: boolean): void {
    if (this.disposed) return;
    this.topRightWrap.classList.toggle('pr-[304px]', drawerOpen);
  }

  private syncClusterOpacity(): void {
    const nextOpacity = computeVitalsClusterOpacity(
      this.inCombat,
      this.currentHealth,
      this.hasActiveCastOrCombo
    );
    if (nextOpacity !== this.lastClusterOpacity) {
      this.lastClusterOpacity = nextOpacity;
      this.bottomClusterEl.style.opacity = String(nextOpacity);
    }
  }

  public applyVitals(snapshot: Readonly<VitalsSnapshot>): void {
    if (this.disposed) return;

    this.currentHealth = snapshot.health;
    const healthPct = Math.max(0, Math.min(100, Math.round(snapshot.health)));
    if (healthPct !== this.lastHealthPct) {
      this.lastHealthPct = healthPct;
      this.healthFillEl.style.width = `${healthPct}%`;
    }

    const vigorPct = Math.max(0, Math.min(100, Math.round(snapshot.stamina)));
    if (vigorPct !== this.lastVigorPct) {
      this.lastVigorPct = vigorPct;
      this.vigorFillEl.style.width = `${vigorPct}%`;
    }
    const vigorLow = vigorPct < 30;
    if (vigorLow !== this.lastVigorLow) {
      this.lastVigorLow = vigorLow;
      this.vigorFillEl.className = vigorLow
        ? 'block h-full bg-[#f59e0b] transition-[width,background-color] duration-150'
        : 'block h-full bg-[#38bdf8] transition-[width,background-color] duration-150';
    }

    this.syncClusterOpacity();
  }

  public applyPlayerState(state: PlayerMovementState): void {
    if (this.disposed || state === this.lastState) return;
    this.lastState = state;
    if (typeof document !== 'undefined') {
      document.body.dataset.playerState = state.toLowerCase();
    }
  }

  public applyCombatTelemetry(snap: Readonly<CombatTelemetrySnapshot>): void {
    if (this.disposed) return;

    const comboStep = snap.comboStep;
    const slashMode: 'ready' | 'active' = comboStep > 0 ? 'active' : 'ready';
    const slashPct = comboStep > 0 ? Math.round((comboStep / 3) * 100) : 100;
    this.updateSkillSlot(this.slashSlot, slashPct, slashMode);

    let anyActiveSpell = false;
    if (snap.spells) {
      const active: SpellType | null = snap.activeSpell ?? null;
      const entries: Array<[SpellKey, SpellType]> = [
        ['flameCurtain', 'flame_curtain'],
        ['spiritPillars', 'spirit_pillars'],
        ['runeNova', 'rune_nova'],
      ];
      for (let i = 0; i < entries.length; i++) {
        const [spellKey, spellType] = entries[i];
        const cd = snap.spells[spellKey];
        const isActive = active === spellType;
        if (isActive) anyActiveSpell = true;
        const pct = cd.ready
          ? 100
          : Math.max(
              0,
              Math.min(100, Math.round((1 - cd.remaining / Math.max(0.01, cd.duration)) * 100))
            );
        const mode: 'ready' | 'cooldown' | 'active' = isActive
          ? 'active'
          : cd.ready
            ? 'ready'
            : 'cooldown';
        this.updateSkillSlot(this.spellSlots[spellKey], pct, mode);
      }
    }

    this.hasActiveCastOrCombo =
      comboStep > 0 || anyActiveSpell || snap.state === 'CAST_ABILITY' || snap.state === 'DASHING';
    this.syncClusterOpacity();
  }

  private updateSkillSlot(
    slot: CompactSkillSlot,
    readyPct: number,
    mode: 'ready' | 'cooldown' | 'active'
  ): void {
    if (readyPct !== slot.lastPct) {
      slot.lastPct = readyPct;
      const remainingPct = mode === 'cooldown' ? Math.max(0, 100 - readyPct) : 0;
      slot.cooldownEl.style.height = `${remainingPct}%`;
    }
    if (mode !== slot.lastMode) {
      slot.lastMode = mode;
      const borderAndBg =
        mode === 'active'
          ? slot.activeBorderClass
          : mode === 'ready'
            ? `bg-[rgba(5,10,15,0.78)] ${slot.readyBorderClass}`
            : 'bg-[rgba(5,10,15,0.62)] border-[#1e2d3b]';
      slot.button.className = `relative w-[36px] h-[36px] overflow-hidden border ${borderAndBg} flex items-center justify-center cursor-pointer transition-colors p-0`;
      slot.glyphEl.className =
        mode === 'cooldown'
          ? 'relative z-10 text-[11px] font-bold leading-none tracking-[0.04em] text-[#64748b]'
          : `relative z-10 text-[11px] font-bold leading-none tracking-[0.04em] ${slot.readyTextClass}`;
      if (mode !== 'cooldown') {
        slot.cooldownEl.style.height = '0%';
      }
    }
  }

  private updateCaption(biomeName: string, propertyName: string | null): void {
    const caption = propertyName ? `${biomeName} · ${propertyName}` : biomeName;
    if (caption !== this.lastCaptionText) {
      this.lastCaptionText = caption;
      this.locationCaptionEl.textContent = caption;
    }
  }

  public applyLocation(payload: KurojiEventMap['location:changed']): void {
    if (this.disposed) return;
    this.fallbackPlayerX = payload.x;
    this.fallbackPlayerZ = payload.z;
    if (typeof payload.yaw === 'number' && Number.isFinite(payload.yaw)) {
      this.fallbackPlayerYaw = payload.yaw;
    }
    this.fallbackBiome = payload.biomeName || payload.zoneName || 'MUNDO ABERTO';
    this.fallbackProperty = payload.propertyName ?? null;

    if (!this.lastMinimapPayload) {
      this.updateCaption(this.fallbackBiome, this.fallbackProperty);
      this.drawFallbackMinimap();
    }
  }

  public applyMinimapSnapshot(payload: MinimapEventPayload): void {
    if (this.disposed) return;
    this.lastMinimapPayload = payload;
    this.exploredMap.ingestSnapshot(payload.snapshot);
    this.updateCaption(payload.biomeName, payload.propertyName);
    if (payload.clockLabel || payload.weatherLabel) {
      const scaleTag =
        payload.timeScale && payload.timeScale > 1.05 ? ` (${Math.round(payload.timeScale)}×)` : '';
      const nextCw = `${payload.clockLabel ?? '17:36'} · ${payload.weatherLabel ?? 'CÉU LIMPO'}${scaleTag}`;
      if (nextCw !== this.lastClockWeatherText) {
        this.lastClockWeatherText = nextCw;
        this.clockWeatherEl.textContent = nextCw;
      }
    }
    this.renderTacticalMinimap(payload);
    if (this.worldMapOpen) {
      this.renderWorldMap();
    }
  }

  private drawFallbackMinimap(): void {
    const ctx = this.minimapCtx;
    if (!ctx) return;
    const size = MINIMAP_PX;
    const half = size * 0.5;

    ctx.clearRect(0, 0, size, size);
    ctx.fillStyle = MINIMAP_COLORS.background;
    ctx.fillRect(0, 0, size, size);

    // Subtle concentric range rings
    ctx.strokeStyle = 'rgba(125, 146, 153, 0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(half, half, 36, 0, Math.PI * 2);
    ctx.arc(half, half, 62, 0, Math.PI * 2);
    ctx.stroke();

    this.drawNorthIndicator(ctx, size);
    this.drawPlayerArrow(ctx, half, half, this.fallbackPlayerYaw, 6.2);
  }

  private renderTacticalMinimap(payload: MinimapEventPayload): void {
    const ctx = this.minimapCtx;
    if (!ctx) return;

    const size = MINIMAP_PX;
    const half = size * 0.5;
    const { snapshot, playerX, playerZ, playerYaw, enemies, allies, npcs } = payload;
    const n = snapshot.gridSize;
    const radius = snapshot.radius;
    // Scale so the inscribed circle of the 32x32 square spans the full 152x152 viewport cleanly
    const pixelsPerMeter = (size * 0.5) / (radius * 0.72);
    const cellWorld = (radius * 2) / n;
    const cellPx = Math.ceil(cellWorld * pixelsPerMeter) + 0.6;

    ctx.clearRect(0, 0, size, size);
    ctx.fillStyle = MINIMAP_COLORS.background;
    ctx.fillRect(0, 0, size, size);

    // 1. Draw 32x32 topographic terrain rotated +45° in canvas Y-down (= -45° isometric alignment)
    ctx.save();
    ctx.translate(half, half);
    ctx.rotate(Math.PI * 0.25);

    const gridSpanPx = radius * 2 * pixelsPerMeter;
    const startPx = -gridSpanPx * 0.5;
    const stepPx = gridSpanPx / n;
    const grid = snapshot.grid;

    for (let row = 0; row < n; row++) {
      const py = startPx + row * stepPx;
      const rowOffset = row * n;
      for (let col = 0; col < n; col++) {
        const cell = grid[rowOffset + col];
        ctx.fillStyle = MINIMAP_CELL_FILLS[cell] ?? MINIMAP_COLORS.grass;
        ctx.fillRect(startPx + col * stepPx, py, cellPx, cellPx);
      }
    }
    ctx.restore();

    // Subtle dark tactical frame vignette for legibility of markers & compass N
    ctx.strokeStyle = 'rgba(125, 146, 153, 0.12)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(half, half, half - 14, 0, Math.PI * 2);
    ctx.stroke();

    // 2. Subtle warm pips for roadside lanterns/campfires/braziers
    ctx.fillStyle = 'rgba(232, 179, 90, 0.58)';
    for (let i = 0; i < snapshot.landmarks.length; i++) {
      const lm = snapshot.landmarks[i];
      projectIsometricWorldDelta(lm.x - playerX, lm.z - playerZ, this.projScratch);
      const sx = half + this.projScratch.u * pixelsPerMeter;
      const sy = half + this.projScratch.v * pixelsPerMeter;
      if (sx < 4 || sx > size - 4 || sy < 4 || sy > size - 4) continue;
      ctx.fillRect(sx - 1, sy - 1, 2, 2);
    }

    // 3. Golden Structure Markers (P Pagode, V Vila, T Torre, B Ponte)
    ctx.font = 'bold 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < snapshot.structures.length; i++) {
      const st = snapshot.structures[i];
      projectIsometricWorldDelta(st.x - playerX, st.z - playerZ, this.projScratch);
      const sx = Math.max(10, Math.min(size - 10, half + this.projScratch.u * pixelsPerMeter));
      const sy = Math.max(10, Math.min(size - 10, half + this.projScratch.v * pixelsPerMeter));
      const glyph = getStructureMarkerGlyph(st.type);

      ctx.fillStyle = 'rgba(5, 10, 15, 0.85)';
      ctx.beginPath();
      ctx.arc(sx, sy, 6.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = MINIMAP_COLORS.structure;
      ctx.fillText(glyph, sx, sy + 0.5);
    }

    // 4. NPCs (cyan #6ce0f5)
    ctx.fillStyle = MINIMAP_COLORS.npc;
    for (let i = 0; i < npcs.length; i++) {
      const npc = npcs[i];
      projectIsometricWorldDelta(npc.x - playerX, npc.z - playerZ, this.projScratch);
      const sx = half + this.projScratch.u * pixelsPerMeter;
      const sy = half + this.projScratch.v * pixelsPerMeter;
      if (sx < 4 || sx > size - 4 || sy < 4 || sy > size - 4) continue;
      ctx.beginPath();
      ctx.arc(sx, sy, 2.4, 0, Math.PI * 2);
      ctx.fill();
    }

    // 5. Allies (rose-amber #f29cb8)
    ctx.fillStyle = MINIMAP_COLORS.ally;
    for (let i = 0; i < allies.length; i++) {
      const ally = allies[i];
      projectIsometricWorldDelta(ally.x - playerX, ally.z - playerZ, this.projScratch);
      const sx = half + this.projScratch.u * pixelsPerMeter;
      const sy = half + this.projScratch.v * pixelsPerMeter;
      if (sx < 4 || sx > size - 4 || sy < 4 || sy > size - 4) continue;
      ctx.beginPath();
      ctx.arc(sx, sy, 2.6, 0, Math.PI * 2);
      ctx.fill();
    }

    // 6. Enemies (crimson #e8455a)
    ctx.fillStyle = MINIMAP_COLORS.enemy;
    for (let i = 0; i < enemies.length; i++) {
      const enemy = enemies[i];
      projectIsometricWorldDelta(enemy.x - playerX, enemy.z - playerZ, this.projScratch);
      const sx = half + this.projScratch.u * pixelsPerMeter;
      const sy = half + this.projScratch.v * pixelsPerMeter;
      if (sx < 4 || sx > size - 4 || sy < 4 || sy > size - 4) continue;
      ctx.beginPath();
      ctx.arc(sx, sy, 2.6, 0, Math.PI * 2);
      ctx.fill();
    }

    // 7. North Compass Indicator along top-right isometric north border + crisp white Player Arrow
    this.drawNorthIndicator(ctx, size);
    this.drawPlayerArrow(ctx, half, half, playerYaw, 6.2);
  }

  private renderWorldMap(): void {
    const ctx = this.worldMapCtx;
    if (!ctx) return;

    const size = WORLD_MAP_PX;
    const half = size * 0.5;
    const payload = this.lastMinimapPayload;
    const playerX = payload ? payload.playerX : this.fallbackPlayerX;
    const playerZ = payload ? payload.playerZ : this.fallbackPlayerZ;
    const playerYaw = payload ? payload.playerYaw : this.fallbackPlayerYaw;
    const biomeName = payload ? payload.biomeName : this.fallbackBiome;
    const propName = payload ? payload.propertyName : this.fallbackProperty;

    this.worldMapBiomeEl.textContent = propName
      ? `MAPA MUNDI · ${biomeName} · ${propName}`
      : `MAPA MUNDI · ${biomeName}`;
    this.worldMapCoordsEl.textContent = `(${Math.round(playerX)}, ${Math.round(playerZ)})`;

    if (this.worldMapContinentView) {
      this.renderContinentOverviewMap(ctx, size, playerX, playerZ, playerYaw);
      return;
    }

    ctx.clearRect(0, 0, size, size);
    ctx.fillStyle = 'rgba(5, 10, 15, 0.94)';
    ctx.fillRect(0, 0, size, size);

    const pixelsPerMeter = (size * 0.5) / WORLD_MAP_RADIUS_M;

    // Subtle chunk coordinate grid aligned with isometric orientation
    ctx.save();
    ctx.translate(half, half);
    ctx.rotate(Math.PI * 0.25);

    const cellM = this.exploredMap.getCellSizeMeters();
    const tileDim = this.exploredMap.getTileDim();
    const tileSpanM = this.exploredMap.getTileSpanMeters();
    const cellPx = Math.ceil(cellM * pixelsPerMeter) + 0.6;

    for (const tile of this.exploredMap.tiles.values()) {
      const tileOriginX = tile.tx * tileSpanM;
      const tileOriginZ = tile.tz * tileSpanM;
      const cx = tileOriginX + tileSpanM * 0.5 - playerX;
      const cz = tileOriginZ + tileSpanM * 0.5 - playerZ;
      if (Math.abs(cx) > WORLD_MAP_RADIUS_M * 1.6 || Math.abs(cz) > WORLD_MAP_RADIUS_M * 1.6) {
        continue;
      }

      const cells = tile.cells;
      for (let lz = 0; lz < tileDim; lz++) {
        const wz = tileOriginZ + lz * cellM;
        const py = (wz - playerZ) * pixelsPerMeter;
        const rowOff = lz * tileDim;
        for (let lx = 0; lx < tileDim; lx++) {
          const val = cells[rowOff + lx];
          if (val === 255) continue;
          const wx = tileOriginX + lx * cellM;
          const px = (wx - playerX) * pixelsPerMeter;
          ctx.fillStyle = MINIMAP_CELL_FILLS[val] ?? MINIMAP_COLORS.grass;
          ctx.fillRect(px, py, cellPx, cellPx);
        }
      }
    }

    // Subtle 48m chunk grid lines over explored space
    ctx.strokeStyle = 'rgba(125, 146, 153, 0.08)';
    ctx.lineWidth = 1;
    const chunkM = 48;
    const minChunkX = Math.floor((playerX - WORLD_MAP_RADIUS_M * 1.5) / chunkM);
    const maxChunkX = Math.ceil((playerX + WORLD_MAP_RADIUS_M * 1.5) / chunkM);
    const minChunkZ = Math.floor((playerZ - WORLD_MAP_RADIUS_M * 1.5) / chunkM);
    const maxChunkZ = Math.ceil((playerZ + WORLD_MAP_RADIUS_M * 1.5) / chunkM);
    ctx.beginPath();
    for (let cx = minChunkX; cx <= maxChunkX; cx++) {
      const gx = (cx * chunkM - playerX) * pixelsPerMeter;
      ctx.moveTo(gx, -size);
      ctx.lineTo(gx, size);
    }
    for (let cz = minChunkZ; cz <= maxChunkZ; cz++) {
      const gz = (cz * chunkM - playerZ) * pixelsPerMeter;
      ctx.moveTo(-size, gz);
      ctx.lineTo(size, gz);
    }
    ctx.stroke();
    ctx.restore();

    // Discovered structures across all explored chunks
    ctx.font = 'bold 11px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const st of this.exploredMap.structures.values()) {
      projectIsometricWorldDelta(st.x - playerX, st.z - playerZ, this.projScratch);
      const sx = half + this.projScratch.u * pixelsPerMeter;
      const sy = half + this.projScratch.v * pixelsPerMeter;
      if (sx < 14 || sx > size - 14 || sy < 14 || sy > size - 14) continue;

      ctx.fillStyle = 'rgba(5, 10, 15, 0.9)';
      ctx.beginPath();
      ctx.arc(sx, sy, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(243, 201, 105, 0.55)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = MINIMAP_COLORS.structure;
      ctx.fillText(st.glyph, sx, sy + 0.5);
    }

    if (payload) {
      // Live NPCs, Allies, Enemies
      const drawDots = (
        points: readonly { x: number; z: number }[],
        color: string,
        dotRadius: number
      ): void => {
        ctx.fillStyle = color;
        for (let i = 0; i < points.length; i++) {
          projectIsometricWorldDelta(points[i].x - playerX, points[i].z - playerZ, this.projScratch);
          const sx = half + this.projScratch.u * pixelsPerMeter;
          const sy = half + this.projScratch.v * pixelsPerMeter;
          if (sx < 6 || sx > size - 6 || sy < 6 || sy > size - 6) continue;
          ctx.beginPath();
          ctx.arc(sx, sy, dotRadius, 0, Math.PI * 2);
          ctx.fill();
        }
      };

      drawDots(payload.npcs, MINIMAP_COLORS.npc, 3.2);
      drawDots(payload.allies, MINIMAP_COLORS.ally, 3.5);
      drawDots(payload.enemies, MINIMAP_COLORS.enemy, 3.5);
    }

    this.drawNorthIndicator(ctx, size);
    this.drawPlayerArrow(ctx, half, half, playerYaw, 8.2);
  }

  private renderContinentOverviewMap(
    ctx: CanvasRenderingContext2D,
    size: number,
    playerX: number,
    playerZ: number,
    playerYaw: number
  ): void {
    const half = size * 0.5;
    const scale = (size * 0.46) / CONTINENT_HARD_LIMIT;

    // 1. Deep surrounding ocean background + subtle latitude/longitude graticule
    ctx.clearRect(0, 0, size, size);
    ctx.fillStyle = '#071421';
    ctx.fillRect(0, 0, size, size);

    ctx.strokeStyle = 'rgba(56, 130, 178, 0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(half, half, CONTINENT_BASE_RADIUS * scale, 0, Math.PI * 2);
    ctx.arc(half, half, CITY_RESERVATION_HALF_SPAN * 1.75 * scale, 0, Math.PI * 2);
    ctx.moveTo(half, 14);
    ctx.lineTo(half, size - 14);
    ctx.moveTo(14, half);
    ctx.lineTo(size - 14, half);
    ctx.stroke();

    // Subtle finite world border frame (4,608 × 4,608 m -> ±2,304 m)
    const worldEdgeHalfPx = CONTINENT_HARD_LIMIT * scale;
    ctx.strokeStyle = 'rgba(56, 130, 178, 0.22)';
    ctx.strokeRect(
      half - worldEdgeHalfPx,
      half - worldEdgeHalfPx,
      worldEdgeHalfPx * 2,
      worldEdgeHalfPx * 2
    );

    // 2. Finite organic continent coastline silhouette (North-Up for instant geographic clarity!)
    ctx.save();
    ctx.beginPath();
    const steps = 144;
    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      const r = sampleCoastRadius(a);
      const x = half + Math.cos(a) * r * scale;
      const y = half + Math.sin(a) * r * scale;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fillStyle = '#14241c';
    ctx.fill();
    ctx.clip();

    // 3. Soft cardinal region color washes inside the clipped 4,608 m continent
    const paintBiomeZone = (wx: number, wz: number, rad: number, color: string): void => {
      const gx = half + wx * scale;
      const gy = half + wz * scale;
      const gr = rad * scale;
      const grad = ctx.createRadialGradient(gx, gy, gr * 0.1, gx, gy, gr);
      grad.addColorStop(0, color);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, size, size);
    };

    paintBiomeZone(0, -1260, 1050, 'rgba(182, 212, 232, 0.42)'); // North: Snowy Highlands & Cliffs
    paintBiomeZone(-1180, 0, 1040, 'rgba(34, 104, 72, 0.42)'); // West: Shadow Forest, Groves & Bamboo
    paintBiomeZone(880, 0, 740, 'rgba(182, 148, 62, 0.36)'); // East inner: Savanna
    paintBiomeZone(1420, 0, 860, 'rgba(196, 108, 48, 0.44)'); // Far East: Desert Dunes
    paintBiomeZone(-260, 1060, 880, 'rgba(36, 118, 104, 0.38)'); // South inland: Misty Wetlands & Deltas
    paintBiomeZone(140, 1340, 920, 'rgba(212, 180, 114, 0.38)'); // South coast: Coastal Beach
    paintBiomeZone(FOREST_LAKE_CENTER.x, FOREST_LAKE_CENTER.z, 540, 'rgba(28, 86, 56, 0.44)'); // Forest around Lake

    // 4. Cardinal highways linking Capital Arrival Plaza to the 4 Coastal Ports
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.36)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    for (let i = 0; i < CONTINENT_PORTS.length; i++) {
      const p = CONTINENT_PORTS[i];
      ctx.moveTo(half, half);
      ctx.lineTo(half + p.x * scale, half + p.z * scale);
    }
    ctx.stroke();

    // Central 1,152 × 1,152 m reserved Kuroji Imperial City footprint (Module 4 reservation)
    const cityHalfPx = CITY_RESERVATION_HALF_SPAN * scale;
    ctx.save();
    ctx.fillStyle = 'rgba(15, 29, 44, 0.48)';
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.52)';
    ctx.lineWidth = 1.2;
    ctx.setLineDash([4, 3]);
    ctx.fillRect(half - cityHalfPx, half - cityHalfPx, cityHalfPx * 2, cityHalfPx * 2);
    ctx.strokeRect(half - cityHalfPx, half - cityHalfPx, cityHalfPx * 2, cityHalfPx * 2);
    ctx.restore();

    // Inner Arrival Plaza / Core ring (r = 88 m)
    ctx.fillStyle = 'rgba(15, 29, 44, 0.88)';
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.82)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(half, half, Math.max(6, CAPITAL_RADIUS * scale), 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Forest Mirror Lake
    ctx.fillStyle = '#256c96';
    ctx.strokeStyle = 'rgba(103, 232, 249, 0.7)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(
      half + FOREST_LAKE_CENTER.x * scale,
      half + FOREST_LAKE_CENTER.z * scale,
      Math.max(6, FOREST_LAKE_RADIUS * scale),
      0,
      Math.PI * 2
    );
    ctx.fill();
    ctx.stroke();

    ctx.restore();

    // Coastline crisp outline
    ctx.beginPath();
    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      const r = sampleCoastRadius(a);
      const x = half + Math.cos(a) * r * scale;
      const y = half + Math.sin(a) * r * scale;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.strokeStyle = 'rgba(125, 198, 226, 0.48)';
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // Offshore coastal archipelago islets synchronized with TerrainHeightfield.COASTAL_ISLETS
    ctx.fillStyle = '#1b3026';
    for (let i = 0; i < COASTAL_ISLETS.length; i++) {
      const isl = COASTAL_ISLETS[i];
      ctx.beginPath();
      ctx.arc(
        half + isl.x * scale,
        half + isl.z * scale,
        Math.max(4.5, isl.r * scale),
        0,
        Math.PI * 2
      );
      ctx.fill();
      ctx.stroke();
    }

    // Cardinal region labels aligned to Module 2 macro biome distribution
    ctx.font = 'bold 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(219, 234, 254, 0.88)';
    ctx.fillText('N · NEVE & PICOS', half, 24);
    ctx.fillStyle = 'rgba(253, 230, 138, 0.88)';
    ctx.fillText('S · PÂNTANOS & PRAIAS', half, size - 22);
    ctx.fillStyle = 'rgba(253, 186, 116, 0.88)';
    ctx.fillText('L · SAVANA/DESERTO', size - 66, half - 14);
    ctx.fillStyle = 'rgba(110, 231, 183, 0.88)';
    ctx.fillText('O · FLORESTA & BOSQUES', 70, half - 14);

    // Continental markers: Capital (C), Mirror Lake (L), 4 Ports (H), 8 Bridges (B)
    const drawPin = (wx: number, wz: number, glyph: string, color: string, r = 7.5): void => {
      const sx = half + wx * scale;
      const sy = half + wz * scale;
      ctx.fillStyle = 'rgba(5, 10, 15, 0.92)';
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.font = 'bold 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillText(glyph, sx, sy + 0.5);
    };

    for (let i = 0; i < CONTINENT_BRIDGE_SPOTS.length; i++) {
      drawPin(CONTINENT_BRIDGE_SPOTS[i].x, CONTINENT_BRIDGE_SPOTS[i].z, 'B', '#f3c969', 6.2);
    }
    for (let i = 0; i < CONTINENT_PORTS.length; i++) {
      drawPin(CONTINENT_PORTS[i].x, CONTINENT_PORTS[i].z, 'H', '#fbbf24', 7.2);
    }
    drawPin(FOREST_LAKE_CENTER.x, FOREST_LAKE_CENTER.z, 'L', '#67e8f9', 7.8);
    drawPin(0, 0, 'C', '#38bdf8', 9.0);

    // Live Player marker (North-up orientation)
    const px = half + playerX * scale;
    const pz = half + playerZ * scale;
    ctx.save();
    ctx.translate(px, pz);
    ctx.rotate(Math.atan2(Math.cos(playerYaw), Math.sin(playerYaw)));
    ctx.beginPath();
    ctx.moveTo(7.5, 0);
    ctx.lineTo(-5.5, -4.8);
    ctx.lineTo(-2.5, 0);
    ctx.lineTo(-5.5, 4.8);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#03070b';
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.restore();
  }

  private drawNorthIndicator(ctx: CanvasRenderingContext2D, size: number): void {
    // World North (0, -1) projects to (+SQRT1_2, -SQRT1_2) -> top-right corner of the isometric map
    const nx = size - 13;
    const ny = 13;
    ctx.fillStyle = 'rgba(5, 10, 15, 0.85)';
    ctx.beginPath();
    ctx.arc(nx, ny, 7.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(125, 146, 153, 0.45)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = '#e2edf5';
    ctx.font = 'bold 9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', nx, ny + 0.5);
  }

  private drawPlayerArrow(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    yaw: number,
    radius: number
  ): void {
    const angle = projectPlayerYawToCanvasAngle(yaw);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);

    ctx.beginPath();
    ctx.moveTo(radius, 0);
    ctx.lineTo(-radius * 0.72, -radius * 0.62);
    ctx.lineTo(-radius * 0.34, 0);
    ctx.lineTo(-radius * 0.72, radius * 0.62);
    ctx.closePath();

    ctx.fillStyle = MINIMAP_COLORS.player;
    ctx.fill();
    ctx.strokeStyle = 'rgba(5, 10, 15, 0.92)';
    ctx.lineWidth = 1.25;
    ctx.stroke();
    ctx.restore();
  }

  private applyInteractionPrompt(
    prompt: KurojiEventMap['interaction:promptChanged']['prompt']
  ): void {
    if (this.disposed) return;
    const nextText = prompt && !this.activeDialogue ? `[F] ${prompt.label}` : '';
    if (nextText === this.lastPromptText) return;
    this.lastPromptText = nextText;
    if (nextText) {
      this.interactionPromptEl.textContent = nextText;
      this.interactionPromptEl.classList.remove('hidden');
    } else {
      this.interactionPromptEl.classList.add('hidden');
    }
    if (typeof document !== 'undefined') {
      document.body.dataset.activePrompt = nextText;
    }
  }

  private applyDialogue(dialogue: NpcDialoguePayload | null): void {
    if (this.disposed) return;
    this.activeDialogue = dialogue;
    if (dialogue) {
      this.dialogueTitleEl.textContent = dialogue.name.toUpperCase();
      this.dialogueRoleEl.textContent = dialogue.roleTitle.toUpperCase();
      this.dialogueGreetingEl.textContent = `“${dialogue.greeting}”`;
      this.dialogueLoreEl.textContent = dialogue.lore;
      this.dialogueActionBtn.textContent = `[1] ${dialogue.actionLabel}`;
      this.dialogueCardEl.classList.remove('hidden');
      this.interactionPromptEl.classList.add('hidden');
      this.lastPromptText = '';
    } else {
      this.dialogueCardEl.classList.add('hidden');
    }
    if (typeof document !== 'undefined') {
      document.body.dataset.dialogueOpen = dialogue ? 'true' : 'false';
      document.body.dataset.dialogueNpc = dialogue ? dialogue.name : '';
    }
  }

  private showToast(message: string): void {
    if (this.disposed || !message) return;
    this.interactionToastEl.textContent = message;
    this.interactionToastEl.classList.remove('hidden');
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
    }
    this.toastTimer = window.setTimeout(() => {
      if (!this.disposed) {
        this.interactionToastEl.classList.add('hidden');
      }
    }, 2800);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (typeof window !== 'undefined') {
      window.removeEventListener('mousemove', this.onWindowMouseMove);
      window.removeEventListener('mousedown', this.onWindowMouseDown);
      window.removeEventListener('keydown', this.onWindowKeyDown);
      document.removeEventListener('mouseleave', this.onDocumentMouseLeave);
    }
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
    if (this.reticlePulseTimer !== null) {
      window.clearTimeout(this.reticlePulseTimer);
      this.reticlePulseTimer = null;
    }
    if (this.canvasEl) {
      this.canvasEl.style.cursor = this.prevCanvasCursor;
    }
    for (let i = 0; i < this.suppressedExternalReticles.length; i++) {
      const entry = this.suppressedExternalReticles[i];
      entry.el.style.display = entry.prevDisplay;
    }
    this.suppressedExternalReticles.length = 0;
    this.exploredMap.clear();
    for (let i = 0; i < this.unsubscribers.length; i++) {
      this.unsubscribers[i]();
    }
    this.unsubscribers.length = 0;
    if (this.root.parentElement) {
      this.root.parentElement.removeChild(this.root);
    }
  }
}
