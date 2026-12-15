import * as THREE from 'three';
import type {
  CombatStatsSnapshot,
  EventBus,
  FloatingCombatTextKind,
  FloatingCombatTextPayload,
  KurojiEventMap,
  PlayerDamagedPayload,
} from '../core/EventBus';

const MAX_FLOATING_NUMBERS = 18;
const _projVec = new THREE.Vector3();

interface FloatingTextSlot {
  el: HTMLSpanElement;
  active: boolean;
  worldX: number;
  worldY: number;
  worldZ: number;
  age: number;
  duration: number;
  riseSpeed: number;
  driftX: number;
}

const KIND_CLASSES: Readonly<Record<FloatingCombatTextKind, string>> = {
  damage: 'text-[#FFFFFF] text-[15px] font-extrabold',
  heavy: 'text-[#FEF08A] text-[17px] font-extrabold',
  spell: 'text-[#A5F3FC] text-[16px] font-extrabold',
  dodge: 'text-[#6EE7B7] text-[15px] font-extrabold tracking-[0.14em]',
  player_hurt: 'text-[#FDA4AF] text-[16px] font-extrabold',
  kill: 'text-[#FF8A5B] text-[18px] font-extrabold',
};

/**
 * Pooled DOM overlay for projected 3D->2D floating ASCII combat numbers,
 * subtle crimson screen-edge hurt flash, and compact Arena HP/wave badge in TestScene.
 * Zero per-hit DOM allocation; strictly avoids backdrop-filter over WebGL.
 */
export class CombatNumbersOverlay {
  private readonly root: HTMLDivElement;
  private readonly hurtFlashEl: HTMLDivElement;
  private readonly arenaBarEl: HTMLDivElement;
  private readonly arenaHpFillEl: HTMLSpanElement;
  private readonly arenaHpValEl: HTMLSpanElement;
  private readonly arenaWaveEl: HTMLSpanElement;
  private readonly slots: FloatingTextSlot[] = [];
  private readonly unsubscribers: Array<() => void> = [];

  private nextSlot = 0;
  private hurtFlashTimer = 0;
  private showArenaHud = false;
  private arenaHp = 100;
  private activeEnemies = 0;
  private defeatedEnemies = 0;
  private disposed = false;

  constructor(container: HTMLElement, eventBus: EventBus<KurojiEventMap>) {
    this.root = document.createElement('div');
    this.root.className = 'pointer-events-none fixed inset-0 z-25 overflow-hidden font-mono select-none';
    this.root.setAttribute('data-testid', 'combat-overlay-root');

    // Subtle crimson peripheral vignette flash when player takes damage (no backdrop-filter)
    this.hurtFlashEl = document.createElement('div');
    this.hurtFlashEl.className = 'pointer-events-none fixed inset-0 opacity-0 transition-opacity duration-75';
    this.hurtFlashEl.style.boxShadow = 'inset 0 0 72px 16px rgba(244, 63, 94, 0.58)';
    this.hurtFlashEl.setAttribute('data-testid', 'combat-hurt-flash');
    this.root.appendChild(this.hurtFlashEl);

    // Compact Arena HP + Enemy Counter badge (shown in TestScene once enemies are summoned)
    this.arenaBarEl = document.createElement('div');
    this.arenaBarEl.className =
      'hidden pointer-events-none fixed top-11 left-3 bg-[#050C14]/92 border border-[#24384D] px-2.5 py-1.5 flex flex-col gap-1 w-[214px]';
    this.arenaBarEl.setAttribute('data-testid', 'arena-combat-hud');

    const topLine = document.createElement('div');
    topLine.className = 'flex items-center justify-between text-[10px] tracking-[0.1em] tabular-nums';
    const hpLbl = document.createElement('span');
    hpLbl.className = 'text-[#94A3B8]';
    hpLbl.textContent = 'VIDA SAMURAI';
    this.arenaHpValEl = document.createElement('span');
    this.arenaHpValEl.className = 'text-[#F5A638] font-semibold';
    this.arenaHpValEl.textContent = '100/100';
    topLine.append(hpLbl, this.arenaHpValEl);

    const track = document.createElement('div');
    track.className = 'w-full h-1.5 bg-[#121F2D] overflow-hidden';
    this.arenaHpFillEl = document.createElement('span');
    this.arenaHpFillEl.className = 'block h-full bg-[#F5A638] transition-[width] duration-100';
    this.arenaHpFillEl.style.width = '100%';
    track.appendChild(this.arenaHpFillEl);

    this.arenaWaveEl = document.createElement('div');
    this.arenaWaveEl.className = 'text-[10px] tracking-[0.08em] text-[#CBD5E1] tabular-nums';
    this.arenaWaveEl.textContent = 'INIMIGOS 0 · ABATES 0';

    this.arenaBarEl.append(topLine, track, this.arenaWaveEl);
    this.root.appendChild(this.arenaBarEl);

    // Pre-allocate 18 pooled floating monospace combat text nodes
    for (let i = 0; i < MAX_FLOATING_NUMBERS; i++) {
      const el = document.createElement('span');
      el.className = 'pointer-events-none fixed top-0 left-0 opacity-0 whitespace-nowrap tracking-wider';
      el.style.textShadow = '0 1px 4px rgba(2, 6, 12, 0.96), 0 0 10px rgba(2, 6, 12, 0.85)';
      el.style.willChange = 'transform, opacity';
      el.setAttribute('data-combat-number', 'true');
      this.root.appendChild(el);
      this.slots.push({
        el,
        active: false,
        worldX: 0,
        worldY: 0,
        worldZ: 0,
        age: 0,
        duration: 0.78,
        riseSpeed: 1.4,
        driftX: 0,
      });
    }

    container.appendChild(this.root);

    this.unsubscribers.push(
      eventBus.on('combat:floatingText', (payload) => this.spawnFloatingText(payload)),
      eventBus.on('combat:playerDamaged', (payload) => this.handlePlayerDamaged(payload)),
      eventBus.on('combat:statsChanged', (stats) => this.handleStatsChanged(stats))
    );
  }

  public setArenaHudMode(enabled: boolean): void {
    this.showArenaHud = enabled;
    this.syncArenaHud();
  }

  public setArenaHealth(hp: number): void {
    this.arenaHp = Math.max(0, Math.min(100, Math.round(hp)));
    this.syncArenaHud();
  }

  public clear(): void {
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      s.active = false;
      s.el.style.opacity = '0';
    }
    this.hurtFlashTimer = 0;
    this.hurtFlashEl.style.opacity = '0';
    this.activeEnemies = 0;
    this.defeatedEnemies = 0;
    this.arenaHp = 100;
    this.syncArenaHud();
  }

  private spawnFloatingText(payload: FloatingCombatTextPayload): void {
    if (this.disposed) return;
    const slot = this.slots[this.nextSlot];
    this.nextSlot = (this.nextSlot + 1) % MAX_FLOATING_NUMBERS;

    slot.active = true;
    slot.worldX = payload.worldX;
    slot.worldY = payload.worldY;
    slot.worldZ = payload.worldZ;
    slot.age = 0;
    slot.duration = payload.kind === 'dodge' || payload.kind === 'kill' ? 0.92 : 0.72;
    slot.riseSpeed = payload.kind === 'kill' ? 1.85 : 1.35;
    slot.driftX = ((this.nextSlot % 5) - 2) * 8;
    slot.el.textContent = payload.text;
    slot.el.className = `pointer-events-none fixed top-0 left-0 whitespace-nowrap tracking-wider ${KIND_CLASSES[payload.kind]}`;
  }

  private handlePlayerDamaged(payload: PlayerDamagedPayload): void {
    if (this.disposed) return;
    this.arenaHp = Math.max(0, Math.min(100, Math.round(payload.remainingHealth)));
    if (!payload.perfectDodge && payload.amount > 0) {
      this.hurtFlashTimer = 0.28;
    }
    this.syncArenaHud();
  }

  private handleStatsChanged(stats: CombatStatsSnapshot): void {
    if (this.disposed) return;
    this.activeEnemies = stats.activeEnemies;
    this.defeatedEnemies = stats.defeatedEnemies;
    this.syncArenaHud();
  }

  private syncArenaHud(): void {
    const visible = this.showArenaHud && (this.activeEnemies > 0 || this.defeatedEnemies > 0);
    this.arenaBarEl.classList.toggle('hidden', !visible);
    if (!visible) return;

    this.arenaHpValEl.textContent = `${this.arenaHp}/100`;
    this.arenaHpFillEl.style.width = `${this.arenaHp}%`;
    this.arenaHpFillEl.className =
      this.arenaHp <= 30
        ? 'block h-full bg-[#F43F5E] transition-[width] duration-100'
        : 'block h-full bg-[#F5A638] transition-[width] duration-100';
    this.arenaWaveEl.textContent = `INIMIGOS ${this.activeEnemies} · ABATES ${this.defeatedEnemies}`;
  }

  public update(dt: number, camera: THREE.Camera, viewportW: number, viewportH: number): void {
    if (this.disposed) return;
    const safeDt = Math.max(0, Math.min(dt, 0.05));

    if (this.hurtFlashTimer > 0) {
      this.hurtFlashTimer = Math.max(0, this.hurtFlashTimer - safeDt);
      const alpha = Math.min(1, this.hurtFlashTimer / 0.28);
      this.hurtFlashEl.style.opacity = alpha.toFixed(2);
    } else if (this.hurtFlashEl.style.opacity !== '0') {
      this.hurtFlashEl.style.opacity = '0';
    }

    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      if (!s.active) continue;
      s.age += safeDt;
      if (s.age >= s.duration) {
        s.active = false;
        s.el.style.opacity = '0';
        continue;
      }

      const progress = s.age / s.duration;
      _projVec.set(s.worldX, s.worldY + s.age * s.riseSpeed, s.worldZ);
      _projVec.project(camera);

      // Hide gracefully if behind camera or out of clip range
      if (_projVec.z < -1 || _projVec.z > 1) {
        s.el.style.opacity = '0';
        continue;
      }

      const sx = (_projVec.x * 0.5 + 0.5) * viewportW + s.driftX * progress;
      const sy = (-_projVec.y * 0.5 + 0.5) * viewportH;
      const fade = progress < 0.2 ? progress / 0.2 : 1.0 - (progress - 0.2) / 0.8;
      const scale = progress < 0.16 ? 1.18 - progress : 1.0;

      s.el.style.transform = `translate3d(${Math.round(sx)}px, ${Math.round(sy)}px, 0) translate(-50%, -50%) scale(${scale.toFixed(2)})`;
      s.el.style.opacity = Math.max(0, Math.min(1, fade)).toFixed(2);
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (let i = 0; i < this.unsubscribers.length; i++) {
      this.unsubscribers[i]();
    }
    this.unsubscribers.length = 0;
    if (this.root.parentElement) {
      this.root.parentElement.removeChild(this.root);
    }
  }
}
