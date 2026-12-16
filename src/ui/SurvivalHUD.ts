import {
  CombatTelemetrySnapshot,
  DangerLevel,
  EventBus,
  KurojiEventMap,
  PlayerMovementState,
  VitalsSnapshot,
} from '../core/EventBus';
import type { NpcDialoguePayload } from '../entities/NpcSystem';
import type { SpellKey, SpellType } from '../graphics/asciiMath';

const MICRO_GRID_CELLS = 20;
const MINIMAP_W = 11;
const MINIMAP_H = 7;
const MINIMAP_WORLD_SPAN = 26;

interface MicroGridBarHandles {
  cells: HTMLSpanElement[];
  activeClass: string;
  inactiveClass: string;
  valueEl: HTMLSpanElement;
  lastRounded: number;
  lastLit: number;
}

interface SpellSlotHandles {
  button: HTMLButtonElement;
  glyphEl: HTMLSpanElement;
  statusEl: HTMLSpanElement;
  fillEl: HTMLSpanElement;
  readyBorderClass: string;
  activeBorderClass: string;
  readyAccentClass: string;
  fillClass: string;
  lastStatus: string;
  lastPct: number;
  lastMode: 'ready' | 'cooldown' | 'active';
}

export interface SurvivalHudActions {
  onSwitchToTestScene?: () => void;
  onCastSpell?: (key: SpellKey) => void;
}

const COMPASS_LABELS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

const LANDMARKS: ReadonlyArray<{ x: number; z: number; glyph: string }> = [
  { x: 0, z: -7.5, glyph: 'T' }, // Sanctuary Torii
  { x: -3.2, z: -2.4, glyph: '*' },
  { x: 3.6, z: -3.2, glyph: '*' },
  { x: 0.0, z: -11.5, glyph: '*' },
  { x: -11.5, z: 3.5, glyph: '*' },
  { x: 7.5, z: 9.2, glyph: '*' },
];

/**
 * Converts player yaw (where yaw = PI faces North / -Z, yaw = 0 faces South / +Z)
 * into a 0..360 degree compass bearing (0 = N, 90 = E, 180 = S, 270 = W).
 */
function yawToBearingDeg(yaw: number): number {
  const fx = Math.sin(yaw);
  const fz = Math.cos(yaw);
  const rad = Math.atan2(fx, -fz);
  return ((rad * 180) / Math.PI + 360) % 360;
}

function bearingToArrowGlyph(bearingDeg: number): string {
  const sector = Math.round(bearingDeg / 45) % 8;
  if (sector === 0 || sector === 7 || sector === 1) return '^';
  if (sector === 2) return '>';
  if (sector === 3 || sector === 4 || sector === 5) return 'v';
  return '<';
}

function formatCompassTape(bearingDeg: number): string {
  const idx = Math.round(bearingDeg / 45) % 8;
  const prev2 = COMPASS_LABELS[(idx + 6) % 8];
  const prev1 = COMPASS_LABELS[(idx + 7) % 8];
  const curr = COMPASS_LABELS[idx];
  const next1 = COMPASS_LABELS[(idx + 1) % 8];
  const next2 = COMPASS_LABELS[(idx + 2) % 8];
  const degStr = `${Math.round(bearingDeg).toString().padStart(3, '0')}°`;
  return `${prev2} · ${prev1} [${curr}] ${next1} · ${next2}  ${degStr}`;
}

function renderAsciiMinimap(playerX: number, playerZ: number, bearingDeg: number): string {
  const cx = Math.floor(MINIMAP_W / 2);
  const cy = Math.floor(MINIMAP_H / 2);
  const scaleX = (MINIMAP_W - 1) / (MINIMAP_WORLD_SPAN * 2);
  const scaleZ = (MINIMAP_H - 1) / (MINIMAP_WORLD_SPAN * 2);

  const grid: string[][] = [];
  for (let row = 0; row < MINIMAP_H; row++) {
    const line: string[] = [];
    for (let col = 0; col < MINIMAP_W; col++) {
      const wx = (col - cx) / scaleX;
      const wz = (row - cy) / scaleZ;
      const d = Math.hypot(wx, wz);
      line.push(d <= 9.5 ? '·' : ' ');
    }
    grid.push(line);
  }

  for (let i = 0; i < LANDMARKS.length; i++) {
    const lm = LANDMARKS[i];
    const col = Math.max(0, Math.min(MINIMAP_W - 1, Math.round(cx + lm.x * scaleX)));
    const row = Math.max(0, Math.min(MINIMAP_H - 1, Math.round(cy + lm.z * scaleZ)));
    grid[row][col] = lm.glyph;
  }

  const pCol = Math.max(0, Math.min(MINIMAP_W - 1, Math.round(cx + playerX * scaleX)));
  const pRow = Math.max(0, Math.min(MINIMAP_H - 1, Math.round(cy + playerZ * scaleZ)));
  grid[pRow][pCol] = bearingToArrowGlyph(bearingDeg);

  return grid.map((r) => `|${r.join('')}|`).join('\n');
}

/**
 * Minimalist technical DOM/CSS Survival HUD rendered strictly outside WebGL/ASCII filters.
 * - Top-Left: Cyan/amber micro-grid vital bars (Health, Stamina, Hunger, Energy).
 * - Top-Right: Discreet ASCII compass bearing, tactical ASCII minimap, zone & danger status.
 * Mutates only DOM nodes whose displayed values changed to guarantee zero frame jitter.
 */
export class SurvivalHUD {
  private readonly root: HTMLDivElement;
  private readonly topRowEl: HTMLDivElement;
  private readonly bottomRowEl: HTMLDivElement;
  private readonly unsubscribers: Array<() => void> = [];

  private readonly healthBar: MicroGridBarHandles;
  private readonly staminaBar: MicroGridBarHandles;
  private readonly hungerBar: MicroGridBarHandles;
  private readonly energyBar: MicroGridBarHandles;
  private readonly dashCells: HTMLSpanElement[] = [];
  private readonly dashStatusEl: HTMLSpanElement;
  private readonly combatStatsEl: HTMLDivElement;
  private lastDashLit = -1;
  private lastDashLabel = '';
  private lastCombatStatsText = '';

  private readonly slashSlot: SpellSlotHandles;
  private readonly spellSlots: Record<SpellKey, SpellSlotHandles>;

  private readonly locationEl: HTMLSpanElement;
  private readonly biomeEl: HTMLSpanElement;
  private readonly coordsEl: HTMLSpanElement;
  private readonly stateEl: HTMLSpanElement;
  private readonly legendEl: HTMLSpanElement;
  private readonly propertyBannerEl: HTMLDivElement;
  private readonly dangerBadge: HTMLSpanElement;
  private readonly compassEl: HTMLDivElement;
  private readonly minimapEl: HTMLPreElement;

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
  private lastZone = '';
  private lastBiome = '';
  private lastPropertyKey = '';
  private lastCoords = '';
  private lastState = '';
  private lastDangerKey = '';
  private lastCompass = '';
  private lastMinimap = '';
  private lastLegend = '';
  private lastPromptText = '';
  private lastBearingDeg = 0;
  private disposed = false;

  constructor(
    container: HTMLElement,
    eventBus: EventBus<KurojiEventMap>,
    actions: SurvivalHudActions = {}
  ) {
    this.eventBus = eventBus;
    this.root = document.createElement('div');
    this.root.className =
      'pointer-events-none fixed inset-0 z-20 flex flex-col justify-between p-4 sm:p-5 text-[#E4EEF5] font-mono select-none';
    this.root.setAttribute('data-testid', 'survival-hud-root');

    // --- Top Row: Top-Left Vitals Micro-Grid | Top-Right ASCII Compass & Minimap ---
    const topRow = document.createElement('div');
    topRow.className =
      'flex items-start justify-between gap-4 pt-10 transition-[padding] duration-150';
    this.topRowEl = topRow;

    // Top-Left: Micro-Grid Vitals Panel (cyan & amber technical cells)
    const vitalsCard = document.createElement('section');
    vitalsCard.className =
      'w-[236px] bg-[#050C14]/90 border border-[#1E3347] px-3 py-2.5 flex flex-col gap-2';
    vitalsCard.setAttribute('aria-label', 'Atributos de Sobrevivência');
    vitalsCard.setAttribute('data-testid', 'survival-vitals-panel');

    const vitalsHeader = document.createElement('div');
    vitalsHeader.className =
      'flex items-center justify-between text-[10px] tracking-[0.14em] text-[#7D9BB4] pb-1 border-b border-[#142536]';
    const vhLeft = document.createElement('span');
    vhLeft.textContent = 'SINAIS VITAIS';
    const vhRight = document.createElement('span');
    vhRight.className = 'text-[#4FD1E8]';
    vhRight.textContent = 'ATIVO';
    vitalsHeader.append(vhLeft, vhRight);
    vitalsCard.append(vitalsHeader);

    const makeMicroGridRow = (
      label: string,
      activeClass: string,
      inactiveClass: string,
      testId: string
    ): MicroGridBarHandles => {
      const row = document.createElement('div');
      row.className = 'flex flex-col gap-1';

      const head = document.createElement('div');
      head.className = 'flex items-center justify-between text-[10px] tabular-nums';

      const nameSpan = document.createElement('span');
      nameSpan.className = 'text-[#89A3BA] tracking-[0.12em]';
      nameSpan.textContent = label;

      const valueEl = document.createElement('span');
      valueEl.className = 'font-medium text-[#E4EEF5]';
      valueEl.textContent = '100';
      valueEl.setAttribute('data-testid', testId);

      head.append(nameSpan, valueEl);

      const grid = document.createElement('div');
      grid.className = 'grid grid-cols-20 gap-[2px] h-1.5';
      grid.style.gridTemplateColumns = `repeat(${MICRO_GRID_CELLS}, minmax(0, 1fr))`;

      const cells: HTMLSpanElement[] = [];
      for (let i = 0; i < MICRO_GRID_CELLS; i++) {
        const cell = document.createElement('span');
        cell.className = `block h-full ${activeClass}`;
        grid.append(cell);
        cells.push(cell);
      }

      row.append(head, grid);
      vitalsCard.append(row);

      return {
        cells,
        activeClass,
        inactiveClass,
        valueEl,
        lastRounded: 100,
        lastLit: MICRO_GRID_CELLS,
      };
    };

    // Primary vitals (Amber Health + Cyan Stamina) & secondary survival metrics
    this.healthBar = makeMicroGridRow('VIDA', 'bg-[#F5A638]', 'bg-[#1D2834]', 'vital-health');
    this.staminaBar = makeMicroGridRow('STAMINA', 'bg-[#4FD1E8]', 'bg-[#142736]', 'vital-stamina');
    this.hungerBar = makeMicroGridRow('FOME', 'bg-[#C97B2B]', 'bg-[#1B2430]', 'vital-hunger');
    this.energyBar = makeMicroGridRow('ENERGIA', 'bg-[#67A9D8]', 'bg-[#142433]', 'vital-energy');

    // Compact Dash Readiness Indicator (10 crisp micro-cells inside vitals panel)
    const dashRow = document.createElement('div');
    dashRow.className = 'flex flex-col gap-1 pt-1 border-t border-[#142536]';
    const dashHead = document.createElement('div');
    dashHead.className = 'flex items-center justify-between text-[10px] tabular-nums';
    const dashName = document.createElement('span');
    dashName.className = 'text-[#89A3BA] tracking-[0.12em]';
    dashName.textContent = 'DASH [CTRL]';
    this.dashStatusEl = document.createElement('span');
    this.dashStatusEl.className = 'font-medium text-[#6BE2BE]';
    this.dashStatusEl.textContent = 'PRONTO';
    this.dashStatusEl.setAttribute('data-testid', 'hud-dash-status');
    dashHead.append(dashName, this.dashStatusEl);

    const dashGrid = document.createElement('div');
    dashGrid.className = 'grid gap-[2px] h-1';
    dashGrid.style.gridTemplateColumns = 'repeat(10, minmax(0, 1fr))';
    for (let i = 0; i < 10; i++) {
      const cell = document.createElement('span');
      cell.className = 'block h-full bg-[#6BE2BE]';
      dashGrid.append(cell);
      this.dashCells.push(cell);
    }
    dashRow.append(dashHead, dashGrid);
    vitalsCard.append(dashRow);

    // Compact tactical enemy & defeat counter row
    this.combatStatsEl = document.createElement('div');
    this.combatStatsEl.className =
      'flex items-center justify-between text-[10px] tracking-[0.1em] pt-1 border-t border-[#142536] text-[#94A3B8] tabular-nums';
    this.combatStatsEl.textContent = 'INIMIGOS 0 · ABATES 0';
    this.combatStatsEl.setAttribute('data-testid', 'hud-combat-stats');
    vitalsCard.append(this.combatStatsEl);

    // Top-Right: Discreet Tactical ASCII Compass, Minimap & Location Status
    const statusCard = document.createElement('section');
    statusCard.className =
      'pointer-events-auto w-[292px] bg-[#050C14]/90 border border-[#1E3347] px-3 py-2.5 flex flex-col gap-2 text-xs';
    statusCard.setAttribute('aria-label', 'Bússola, Minimapa e Localização');
    statusCard.setAttribute('data-testid', 'survival-status-card');

    this.compassEl = document.createElement('div');
    this.compassEl.className =
      'text-[10px] tracking-[0.06em] text-[#74C8EB] pb-1.5 border-b border-[#142536] tabular-nums text-center';
    this.compassEl.textContent = formatCompassTape(0);
    this.compassEl.setAttribute('data-testid', 'survival-compass');

    const mapRow = document.createElement('div');
    mapRow.className = 'flex items-center justify-between gap-2.5';

    this.minimapEl = document.createElement('pre');
    this.minimapEl.className =
      'm-0 px-1.5 py-1 bg-[#03080E] border border-[#162839] text-[10px] leading-[1.15] text-[#9CC5DF] tracking-[0.06em] shrink-0';
    this.minimapEl.textContent = renderAsciiMinimap(0, 0, 0);
    this.minimapEl.setAttribute('data-testid', 'survival-minimap');

    const locCol = document.createElement('div');
    locCol.className = 'flex flex-col gap-1 min-w-0 flex-1 text-right';

    this.locationEl = document.createElement('span');
    this.locationEl.className = 'font-semibold tracking-wider text-[#E4EEF5] text-[10px] leading-tight truncate';
    this.locationEl.textContent = 'CLAREIRA DO SANTUÁRIO';

    this.biomeEl = document.createElement('span');
    this.biomeEl.className = 'hidden text-[9px] tracking-wider text-[#67E8F9] truncate';
    this.biomeEl.setAttribute('data-testid', 'survival-biome');

    this.coordsEl = document.createElement('span');
    this.coordsEl.className = 'text-[10px] text-[#7F9AB2] tabular-nums';
    this.coordsEl.textContent = 'X 0.0 · Z 0.0';
    this.coordsEl.setAttribute('data-testid', 'survival-coords');

    this.stateEl = document.createElement('span');
    this.stateEl.className = 'text-[10px] text-[#F5B759] tracking-wider';
    this.stateEl.textContent = 'IDLE';
    this.stateEl.setAttribute('data-testid', 'survival-player-state');

    this.legendEl = document.createElement('span');
    this.legendEl.className = 'text-[9px] text-[#5F7B94] leading-tight';
    this.legendEl.textContent = 'T torii · * luz';

    locCol.append(this.locationEl, this.biomeEl, this.coordsEl, this.stateEl, this.legendEl);
    mapRow.append(this.minimapEl, locCol);

    this.propertyBannerEl = document.createElement('div');
    this.propertyBannerEl.className =
      'hidden w-full text-center px-2 py-0.5 text-[10px] tracking-[0.08em] border border-[#8A5D1E] text-[#FDE68A] bg-[#1F1507] truncate';
    this.propertyBannerEl.setAttribute('data-testid', 'hud-property-banner');

    this.dangerBadge = document.createElement('span');
    this.dangerBadge.className =
      'w-full text-center px-2 py-0.5 text-[10px] font-semibold tracking-[0.1em] border border-[#1E5346] text-[#6BE2BE] bg-[#07201B] whitespace-nowrap';
    this.dangerBadge.textContent = 'SEGURO · SANTUÁRIO';
    this.dangerBadge.setAttribute('data-testid', 'survival-danger-badge');

    statusCard.append(this.compassEl, mapRow, this.propertyBannerEl, this.dangerBadge);
    topRow.append(vitalsCard, statusCard);

    // --- Center-Bottom Contextual Interaction Prompt, Toast & Minimalist ASCII NPC Dialogue ---
    const centerOverlay = document.createElement('div');
    centerOverlay.className =
      'pointer-events-none flex flex-col items-center gap-2 mb-1';

    this.interactionToastEl = document.createElement('div');
    this.interactionToastEl.className =
      'hidden px-3 py-1 bg-[#071522]/94 border border-[#2B5D7A] text-[11px] tracking-wider text-[#BAE6FD]';
    this.interactionToastEl.setAttribute('data-testid', 'interaction-toast');

    this.dialogueCardEl = document.createElement('section');
    this.dialogueCardEl.className =
      'hidden pointer-events-auto w-[min(520px,92vw)] bg-[#050B12]/96 border border-[#38BDF8]/70 px-4 py-3 flex flex-col gap-2 text-xs';
    this.dialogueCardEl.setAttribute('aria-label', 'Diálogo com NPC');
    this.dialogueCardEl.setAttribute('data-testid', 'npc-dialogue-box');

    const dlgHead = document.createElement('div');
    dlgHead.className =
      'flex items-center justify-between gap-2 pb-1.5 border-b border-[#162A3E]';
    const dlgTitleWrap = document.createElement('div');
    dlgTitleWrap.className = 'flex items-center gap-2 min-w-0';
    this.dialogueTitleEl = document.createElement('span');
    this.dialogueTitleEl.className = 'font-semibold tracking-[0.1em] text-[#FDE68A] text-[11px]';
    this.dialogueRoleEl = document.createElement('span');
    this.dialogueRoleEl.className =
      'px-1.5 py-0.5 text-[9px] tracking-wider border border-[#1E3A54] bg-[#091826] text-[#67E8F9]';
    dlgTitleWrap.append(this.dialogueTitleEl, this.dialogueRoleEl);

    const dlgCloseBtn = document.createElement('button');
    dlgCloseBtn.type = 'button';
    dlgCloseBtn.className =
      'px-1.5 py-0.5 text-[10px] border border-[#1E3347] text-[#94A3B8] hover:text-white hover:border-[#38BDF8] cursor-pointer';
    dlgCloseBtn.textContent = '[F / Esc] Fechar';
    dlgCloseBtn.setAttribute('data-testid', 'npc-dialogue-close');
    dlgCloseBtn.addEventListener('click', () => {
      dlgCloseBtn.blur();
      this.eventBus.emit('dialogue:changed', { dialogue: null });
    });
    dlgHead.append(dlgTitleWrap, dlgCloseBtn);

    this.dialogueGreetingEl = document.createElement('p');
    this.dialogueGreetingEl.className = 'm-0 text-[12px] leading-relaxed text-[#E4EEF5]';

    this.dialogueLoreEl = document.createElement('p');
    this.dialogueLoreEl.className = 'm-0 text-[11px] leading-relaxed text-[#8AA7C0]';

    const dlgFooter = document.createElement('div');
    dlgFooter.className = 'flex items-center justify-between gap-2 pt-1.5 border-t border-[#142536]';

    this.dialogueActionBtn = document.createElement('button');
    this.dialogueActionBtn.type = 'button';
    this.dialogueActionBtn.className =
      'px-2.5 py-1 text-[10px] tracking-wider border border-[#0E7490] bg-[#082F49] hover:border-[#38BDF8] text-[#E0F2FE] cursor-pointer';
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

    const dlgHint = document.createElement('span');
    dlgHint.className = 'text-[9px] text-[#5F7B94] tracking-wider';
    dlgHint.textContent = 'ASCII LOG · KUROJI';
    dlgFooter.append(this.dialogueActionBtn, dlgHint);

    this.dialogueCardEl.append(dlgHead, this.dialogueGreetingEl, this.dialogueLoreEl, dlgFooter);

    this.interactionPromptEl = document.createElement('div');
    this.interactionPromptEl.className =
      'hidden px-3 py-1.5 bg-[#050C14]/94 border border-[#F59E0B]/80 text-[11px] tracking-[0.08em] text-[#FDE68A]';
    this.interactionPromptEl.setAttribute('data-testid', 'interaction-prompt');

    // --- Minimalist 4-Slot Tactical ASCII Ability Bar ([LMB] Corte, [Q] Chamas, [E] Pilares, [R] Selo) ---
    const abilityBar = document.createElement('div');
    abilityBar.className =
      'pointer-events-auto flex items-stretch gap-1.5 px-2 py-1.5 bg-[#040A11]/92 border border-[#192D40]';
    abilityBar.setAttribute('role', 'toolbar');
    abilityBar.setAttribute('aria-label', 'Barra de Habilidades ASCII');
    abilityBar.setAttribute('data-testid', 'ability-bar');

    const makeSpellSlot = (config: {
      keycap: string;
      glyph: string;
      label: string;
      testId: string;
      readyBorderClass: string;
      activeBorderClass: string;
      readyAccentClass: string;
      fillClass: string;
      onClick?: () => void;
    }): SpellSlotHandles => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `relative overflow-hidden w-[92px] px-2 py-1 text-left bg-[#07111C]/95 border ${config.readyBorderClass} transition-colors cursor-pointer flex flex-col gap-0.5`;
      btn.setAttribute('data-testid', config.testId);
      btn.setAttribute('aria-label', `${config.label} [${config.keycap}]`);
      if (config.onClick) {
        btn.addEventListener('click', () => {
          btn.blur();
          config.onClick?.();
        });
      }

      const head = document.createElement('div');
      head.className = 'flex items-center justify-between gap-1 text-[9px] leading-none';

      const keyBadge = document.createElement('span');
      keyBadge.className =
        'px-1 py-[1px] bg-[#0B1926] border border-[#223B52] text-[#CBD5E1] font-semibold tracking-wider';
      keyBadge.textContent = config.keycap;

      const glyphEl = document.createElement('span');
      glyphEl.className = `text-[11px] font-bold tracking-[0.08em] ${config.readyAccentClass}`;
      glyphEl.textContent = config.glyph;

      head.append(keyBadge, glyphEl);

      const foot = document.createElement('div');
      foot.className = 'flex items-center justify-between gap-1 text-[9px] leading-tight pt-0.5';

      const nameEl = document.createElement('span');
      nameEl.className = 'text-[#A8C1D6] tracking-[0.08em] font-medium';
      nameEl.textContent = config.label;

      const statusEl = document.createElement('span');
      statusEl.className = `${config.readyAccentClass} tabular-nums font-semibold`;
      statusEl.textContent = 'PRONTO';

      foot.append(nameEl, statusEl);

      const track = document.createElement('div');
      track.className = 'w-full h-[3px] bg-[#10202F] mt-0.5 overflow-hidden';

      const fillEl = document.createElement('span');
      fillEl.className = `block h-full ${config.fillClass} transition-[width] duration-75`;
      fillEl.style.width = '100%';
      track.append(fillEl);

      btn.append(head, foot, track);
      abilityBar.append(btn);

      return {
        button: btn,
        glyphEl,
        statusEl,
        fillEl,
        readyBorderClass: config.readyBorderClass,
        activeBorderClass: config.activeBorderClass,
        readyAccentClass: config.readyAccentClass,
        fillClass: config.fillClass,
        lastStatus: 'PRONTO',
        lastPct: 100,
        lastMode: 'ready',
      };
    };

    this.slashSlot = makeSpellSlot({
      keycap: 'LMB',
      glyph: '///',
      label: 'CORTE',
      testId: 'ability-slot-slash',
      readyBorderClass: 'border-[#5C341A] hover:border-[#F59E0B]',
      activeBorderClass: 'border-[#FDE047] bg-[#1D1206]/95',
      readyAccentClass: 'text-[#FBBF24]',
      fillClass: 'bg-[#F59E0B]',
    });

    this.spellSlots = {
      flameCurtain: makeSpellSlot({
        keycap: 'Q',
        glyph: '|#%',
        label: 'CHAMAS',
        testId: 'ability-slot-q',
        readyBorderClass: 'border-[#6E2D16] hover:border-[#FB923C]',
        activeBorderClass: 'border-[#FDE047] bg-[#240E06]/95',
        readyAccentClass: 'text-[#FB923C]',
        fillClass: 'bg-[#F97316]',
        onClick: () => actions.onCastSpell?.('flameCurtain'),
      }),
      spiritPillars: makeSpellSlot({
        keycap: 'E',
        glyph: '[|]',
        label: 'PILARES',
        testId: 'ability-slot-e',
        readyBorderClass: 'border-[#164E63] hover:border-[#38BDF8]',
        activeBorderClass: 'border-[#67E8F9] bg-[#071D2B]/95',
        readyAccentClass: 'text-[#38BDF8]',
        fillClass: 'bg-[#38BDF8]',
        onClick: () => actions.onCastSpell?.('spiritPillars'),
      }),
      runeNova: makeSpellSlot({
        keycap: 'R',
        glyph: '(@)',
        label: 'SELO',
        testId: 'ability-slot-r',
        readyBorderClass: 'border-[#4C1D95] hover:border-[#C084FC]',
        activeBorderClass: 'border-[#E9D5FF] bg-[#190B2E]/95',
        readyAccentClass: 'text-[#C084FC]',
        fillClass: 'bg-[#A855F7]',
        onClick: () => actions.onCastSpell?.('runeNova'),
      }),
    };

    centerOverlay.append(
      this.interactionToastEl,
      this.dialogueCardEl,
      this.interactionPromptEl,
      abilityBar
    );

    // --- Bottom Row: Minimal Keybind Bar & Scene Switch ---
    const bottomRow = document.createElement('div');
    bottomRow.className =
      'flex items-end justify-between gap-3 pb-1 transition-[padding] duration-150';
    this.bottomRowEl = bottomRow;

    const controlsHint = document.createElement('div');
    controlsHint.className =
      'ml-12 bg-[#050C14]/88 border border-[#192B3D] px-2.5 py-1 text-[10px] tracking-wide text-[#7E98B0]';
    controlsHint.textContent =
      'WASD Mover · CTRL/RMB Dash · LMB/J Corte · Q Chamas · E Pilares · R Selo · K Onda · F Interagir · Scroll Zoom';

    const rightSlot = document.createElement('div');
    rightSlot.className = 'pointer-events-auto flex items-center gap-2';
    if (actions.onSwitchToTestScene) {
      const switchBtn = document.createElement('button');
      switchBtn.type = 'button';
      switchBtn.className =
        'px-2.5 py-1 text-[11px] tracking-wide text-[#B8D0E4] bg-[#050C14]/90 border border-[#1E3347] hover:border-[#4FD1E8] hover:text-white transition-colors cursor-pointer whitespace-nowrap';
      switchBtn.textContent = 'Cena Teste';
      switchBtn.addEventListener('click', () => {
        switchBtn.blur();
        actions.onSwitchToTestScene?.();
      });
      rightSlot.append(switchBtn);
    }

    bottomRow.append(controlsHint, rightSlot);

    const bottomStack = document.createElement('div');
    bottomStack.className = 'flex flex-col gap-1.5';
    bottomStack.append(centerOverlay, bottomRow);

    // --- Circular Dashed Aiming Reticle (SVG tactical ring following free cursor in isometric mode) ---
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

    // Suppress any generic fallback cursor reticle inside container so only one reticle renders
    const existingReticles = container.querySelectorAll<HTMLElement>('[data-testid="cursor-aim-reticle"]');
    for (let i = 0; i < existingReticles.length; i++) {
      const el = existingReticles[i];
      this.suppressedExternalReticles.push({ el, prevDisplay: el.style.display });
      el.style.display = 'none';
    }

    this.root.append(topRow, bottomStack, this.reticleEl);
    container.appendChild(this.root);

    if (typeof window !== 'undefined') {
      window.addEventListener('mousemove', this.onWindowMouseMove, { passive: true });
      window.addEventListener('mousedown', this.onWindowMouseDown, { passive: true });
      document.addEventListener('mouseleave', this.onDocumentMouseLeave);
    }

    this.unsubscribers.push(
      eventBus.on('vitals:changed', (snap) => this.applyVitals(snap)),
      eventBus.on('player:stateChanged', ({ current }) => this.applyPlayerState(current)),
      eventBus.on('player:combatTelemetry', (snap) => this.applyCombatTelemetry(snap)),
      eventBus.on('location:changed', (payload) => this.applyLocation(payload)),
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
        const txt = `INIMIGOS ${stats.activeEnemies} · ABATES ${stats.defeatedEnemies}`;
        if (txt !== this.lastCombatStatsText) {
          this.lastCombatStatsText = txt;
          this.combatStatsEl.textContent = txt;
          this.combatStatsEl.className =
            stats.activeEnemies > 0
              ? 'flex items-center justify-between text-[10px] tracking-[0.1em] pt-1 border-t border-[#3B1822] text-[#FDA4AF] font-semibold tabular-nums'
              : 'flex items-center justify-between text-[10px] tracking-[0.1em] pt-1 border-t border-[#142536] text-[#94A3B8] tabular-nums';
        }
      })
    );
  }

  private readonly onWindowMouseMove = (event: MouseEvent): void => {
    if (this.disposed) return;
    const target = event.target as HTMLElement | null;
    const overUi = Boolean(
      target &&
        typeof target.closest === 'function' &&
        target.closest('[data-studio-ui], button, input, select, textarea, a, [role="button"]')
    );
    this.updateAimReticle(event.clientX, event.clientY, !overUi);
  };

  private readonly onWindowMouseDown = (event: MouseEvent): void => {
    if (this.disposed) return;
    if (event.button === 0 && this.reticleVisible) {
      this.pulseAimReticle('#FBBF24');
    } else if (event.button === 2 && this.reticleVisible) {
      this.pulseAimReticle('#67E8F9');
    }
  };

  private readonly onDocumentMouseLeave = (): void => {
    this.updateAimReticle(this.reticleX, this.reticleY, false);
  };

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
    this.topRowEl.classList.toggle('pr-[308px]', drawerOpen);
    this.bottomRowEl.classList.toggle('pr-[308px]', drawerOpen);
  }

  public applyVitals(snapshot: Readonly<VitalsSnapshot>): void {
    if (this.disposed) return;

    this.updateMicroGridBar(this.healthBar, snapshot.health);
    this.updateMicroGridBar(this.staminaBar, snapshot.stamina);
    this.updateMicroGridBar(this.hungerBar, snapshot.hunger);
    this.updateMicroGridBar(this.energyBar, snapshot.energy);

    const dangerKey = `${snapshot.dangerLevel}:${snapshot.dangerReason}`;
    if (dangerKey !== this.lastDangerKey) {
      this.lastDangerKey = dangerKey;
      this.applyDangerBadge(snapshot.dangerLevel, snapshot.dangerReason);
    }
  }

  public applyPlayerState(state: PlayerMovementState): void {
    if (this.disposed || state === this.lastState) return;
    this.lastState = state;

    let display = state as string;
    let colorClass = 'text-[#F5B759]';
    if (state === 'ATTACK_1') {
      display = 'COMBO 1/3';
      colorClass = 'text-[#FB7185] font-semibold';
    } else if (state === 'ATTACK_2') {
      display = 'COMBO 2/3';
      colorClass = 'text-[#FDA4AF] font-semibold';
    } else if (state === 'ATTACK_3') {
      display = 'COMBO 3/3 · FINISHER';
      colorClass = 'text-[#FDE047] font-semibold';
    } else if (state === 'DASHING') {
      display = 'DASH';
      colorClass = 'text-[#67E8F9] font-semibold';
    } else if (state === 'CAST_ABILITY') {
      display = 'HABILIDADE';
      colorClass = 'text-[#F43F5E] font-semibold';
    } else if (state === 'LANDING') {
      display = 'ATERRISSANDO';
      colorClass = 'text-[#93C5FD]';
    }

    this.stateEl.className = `text-[10px] ${colorClass} tracking-wider`;
    this.stateEl.textContent = display;
    if (typeof document !== 'undefined') {
      document.body.dataset.playerState = state.toLowerCase();
    }
  }

  public applyCombatTelemetry(snap: Readonly<CombatTelemetrySnapshot>): void {
    if (this.disposed) return;

    const readiness = Math.max(0, Math.min(1, 1 - snap.dashCooldownRatio));
    const lit = snap.dashReady ? 10 : Math.floor(readiness * 10);
    const label = snap.dashReady ? 'PRONTO' : `${Math.round(readiness * 100)}%`;

    if (lit !== this.lastDashLit) {
      this.lastDashLit = lit;
      const activeBg = snap.dashReady ? 'bg-[#6BE2BE]' : 'bg-[#38BDF8]';
      for (let i = 0; i < this.dashCells.length; i++) {
        this.dashCells[i].className = `block h-full ${i < lit ? activeBg : 'bg-[#142433]'}`;
      }
    }
    if (label !== this.lastDashLabel) {
      this.lastDashLabel = label;
      this.dashStatusEl.textContent = label;
      this.dashStatusEl.className = snap.dashReady
        ? 'font-medium text-[#6BE2BE]'
        : 'font-medium text-[#38BDF8]';
    }

    // Update [LMB] Combo Sword Slash Slot
    const comboStep = snap.comboStep;
    const slashStatus = comboStep > 0 ? `${comboStep}/3` : 'PRONTO';
    const slashMode: 'ready' | 'active' = comboStep > 0 ? 'active' : 'ready';
    const slashPct = comboStep > 0 ? Math.round((comboStep / 3) * 100) : 100;
    this.updateSpellSlot(this.slashSlot, slashStatus, slashPct, slashMode);

    // Update [Q], [E], [R] Monumental Spell Slots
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
        const pct = cd.ready
          ? 100
          : Math.max(0, Math.min(100, Math.round((1 - cd.remaining / Math.max(0.01, cd.duration)) * 100)));
        const status = cd.ready ? 'PRONTO' : `${cd.remaining.toFixed(1)}s`;
        const mode: 'ready' | 'cooldown' | 'active' = isActive
          ? 'active'
          : cd.ready
            ? 'ready'
            : 'cooldown';
        this.updateSpellSlot(this.spellSlots[spellKey], status, pct, mode);
      }
    }
  }

  private updateSpellSlot(
    slot: SpellSlotHandles,
    status: string,
    pct: number,
    mode: 'ready' | 'cooldown' | 'active'
  ): void {
    if (status !== slot.lastStatus) {
      slot.lastStatus = status;
      slot.statusEl.textContent = status;
    }
    if (pct !== slot.lastPct) {
      slot.lastPct = pct;
      slot.fillEl.style.width = `${pct}%`;
    }
    if (mode !== slot.lastMode) {
      slot.lastMode = mode;
      const borderAndBg =
        mode === 'active'
          ? slot.activeBorderClass
          : mode === 'ready'
            ? `bg-[#07111C]/95 ${slot.readyBorderClass}`
            : 'bg-[#050B12]/90 border-[#1A2B3C] opacity-80';
      slot.button.className = `relative overflow-hidden w-[92px] px-2 py-1 text-left border ${borderAndBg} transition-colors cursor-pointer flex flex-col gap-0.5`;
      slot.statusEl.className =
        mode === 'cooldown'
          ? 'text-[#7F9AB2] tabular-nums font-medium'
          : `${slot.readyAccentClass} tabular-nums font-semibold`;
      slot.fillEl.className = `block h-full ${
        mode === 'cooldown' ? 'bg-[#3B556E]' : slot.fillClass
      } transition-[width] duration-75`;
    }
  }

  public applyLocation(payload: KurojiEventMap['location:changed']): void {
    if (this.disposed) return;
    const {
      zoneName,
      x,
      y,
      z,
      yaw,
      biomeName,
      propertyName,
      propertyType,
      minimapAscii,
      minimapLegend,
    } = payload;

    if (zoneName !== this.lastZone) {
      this.lastZone = zoneName;
      this.locationEl.textContent = zoneName;
    }

    const nextBiome = biomeName ?? '';
    if (nextBiome !== this.lastBiome) {
      this.lastBiome = nextBiome;
      if (nextBiome) {
        this.biomeEl.textContent = nextBiome.toUpperCase();
        this.biomeEl.classList.remove('hidden');
      } else {
        this.biomeEl.classList.add('hidden');
      }
    }

    const propKey = propertyName ? `${propertyName} · ${propertyType ?? ''}` : '';
    if (propKey !== this.lastPropertyKey) {
      this.lastPropertyKey = propKey;
      if (propertyName) {
        this.propertyBannerEl.textContent = propertyType
          ? `${propertyName} (${propertyType})`
          : propertyName;
        this.propertyBannerEl.classList.remove('hidden');
      } else {
        this.propertyBannerEl.classList.add('hidden');
      }
    }

    const coordText =
      typeof y === 'number' && Number.isFinite(y)
        ? `X ${x.toFixed(1)} · Y ${y.toFixed(1)} · Z ${z.toFixed(1)}`
        : `X ${x.toFixed(1)} · Z ${z.toFixed(1)}`;
    if (coordText !== this.lastCoords) {
      this.lastCoords = coordText;
      this.coordsEl.textContent = coordText;
    }

    if (typeof yaw === 'number' && Number.isFinite(yaw)) {
      this.lastBearingDeg = yawToBearingDeg(yaw);
    }

    const compassText = formatCompassTape(this.lastBearingDeg);
    if (compassText !== this.lastCompass) {
      this.lastCompass = compassText;
      this.compassEl.textContent = compassText;
    }

    const mapText = minimapAscii ?? renderAsciiMinimap(x, z, this.lastBearingDeg);
    if (mapText !== this.lastMinimap) {
      this.lastMinimap = mapText;
      this.minimapEl.textContent = mapText;
    }

    const legendText = minimapLegend ?? 'T torii · * luz';
    if (legendText !== this.lastLegend) {
      this.lastLegend = legendText;
      this.legendEl.textContent = legendText;
    }
  }

  private updateMicroGridBar(bar: MicroGridBarHandles, value: number): void {
    const rounded = Math.max(0, Math.min(100, Math.round(value)));
    if (rounded === bar.lastRounded) return;
    bar.lastRounded = rounded;
    bar.valueEl.textContent = `${rounded}`;

    const lit = Math.round((rounded / 100) * MICRO_GRID_CELLS);
    if (lit === bar.lastLit) return;
    bar.lastLit = lit;

    for (let i = 0; i < bar.cells.length; i++) {
      bar.cells[i].className = `block h-full ${i < lit ? bar.activeClass : bar.inactiveClass}`;
    }
  }

  private applyDangerBadge(level: DangerLevel, reason: string): void {
    if (level === 'CRITICAL') {
      this.dangerBadge.className =
        'w-full text-center px-2 py-0.5 text-[10px] font-semibold tracking-[0.1em] border border-[#8F2434] text-[#FDA4AF] bg-[#280B11] whitespace-nowrap';
      this.dangerBadge.textContent = `CRÍTICO · ${reason}`;
    } else if (level === 'CAUTION') {
      this.dangerBadge.className =
        'w-full text-center px-2 py-0.5 text-[10px] font-semibold tracking-[0.1em] border border-[#8A5D1E] text-[#FCD34D] bg-[#251A09] whitespace-nowrap';
      this.dangerBadge.textContent = `ATENÇÃO · ${reason}`;
    } else {
      this.dangerBadge.className =
        'w-full text-center px-2 py-0.5 text-[10px] font-semibold tracking-[0.1em] border border-[#1E5346] text-[#6BE2BE] bg-[#07201B] whitespace-nowrap';
      this.dangerBadge.textContent = `SEGURO · ${reason}`;
    }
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
    for (let i = 0; i < this.unsubscribers.length; i++) {
      this.unsubscribers[i]();
    }
    this.unsubscribers.length = 0;
    if (this.root.parentElement) {
      this.root.parentElement.removeChild(this.root);
    }
  }
}
