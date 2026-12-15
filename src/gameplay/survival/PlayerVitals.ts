import { DangerLevel, VitalsSnapshot } from '../../core/EventBus';
import { GAME_CONFIG, SurvivalVitalsConfig } from '../../core/GameConfig';

export interface VitalsUpdateInput {
  isSprinting: boolean;
  jumpedThisStep?: boolean;
  dashedThisStep?: boolean;
  inDangerZone?: boolean;
}

export function clampVital(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

/**
 * Pure survival vitals model (Health, Hunger, Stamina, Energy) strictly bounded in [0, 100].
 * Completely decoupled from DOM/HUD and Three.js rendering.
 */
export class PlayerVitals {
  private health: number;
  private hunger: number;
  private stamina: number;
  private energy: number;
  private staminaRecoveryTimer = 0;
  private staminaExhaustedLock = false;
  private dangerLevel: DangerLevel = 'SAFE';
  private dangerReason = 'ESTÁVEL';

  private readonly config: SurvivalVitalsConfig;

  constructor(config: Partial<SurvivalVitalsConfig> = {}) {
    this.config = { ...GAME_CONFIG.survival, ...config };
    this.health = clampVital(this.config.initialHealth);
    this.hunger = clampVital(this.config.initialHunger);
    this.stamina = clampVital(this.config.initialStamina);
    this.energy = clampVital(this.config.initialEnergy);
    this.recomputeDanger(false);
  }

  public getHealth(): number {
    return this.health;
  }

  public getHunger(): number {
    return this.hunger;
  }

  public getStamina(): number {
    return this.stamina;
  }

  public getEnergy(): number {
    return this.energy;
  }

  public getDangerLevel(): DangerLevel {
    return this.dangerLevel;
  }

  public getDangerReason(): string {
    return this.dangerReason;
  }

  public canSprint(): boolean {
    if (this.staminaExhaustedLock) {
      return this.stamina >= this.config.lowStaminaLockThreshold * 2.2;
    }
    return this.stamina > 1.0;
  }

  public canJump(): boolean {
    return this.stamina >= this.config.staminaJumpCost * 0.4;
  }

  public canDash(): boolean {
    const dashCost = this.config.staminaDashCost ?? 18.0;
    return this.stamina >= dashCost * 0.45;
  }

  public isAlive(): boolean {
    return this.health > 0;
  }

  public setHealth(value: number): void {
    this.health = clampVital(value);
    this.recomputeDanger(false);
  }

  public setHunger(value: number): void {
    this.hunger = clampVital(value);
    this.recomputeDanger(false);
  }

  public setStamina(value: number): void {
    this.stamina = clampVital(value);
    this.recomputeDanger(false);
  }

  public setEnergy(value: number): void {
    this.energy = clampVital(value);
    this.recomputeDanger(false);
  }

  public consumeEnergy(amount: number): boolean {
    if (amount <= 0) return true;
    if (this.energy < amount) return false;
    this.energy = clampVital(this.energy - amount);
    return true;
  }

  public takeDamage(amount: number): number {
    const safeAmount = Math.max(0, Number.isFinite(amount) ? amount : 0);
    if (safeAmount <= 0) return 0;
    const prev = this.health;
    this.health = clampVital(this.health - safeAmount);
    this.recomputeDanger(this.health <= this.config.cautionThreshold);
    return prev - this.health;
  }

  public restoreHealth(amount: number): void {
    this.health = clampVital(this.health + Math.max(0, amount));
    this.recomputeDanger(false);
  }

  public restoreStamina(amount: number): void {
    this.stamina = clampVital(this.stamina + Math.max(0, amount));
    if (this.stamina >= this.config.lowStaminaLockThreshold * 2.2) {
      this.staminaExhaustedLock = false;
    }
    this.recomputeDanger(false);
  }

  public restoreHunger(amount: number): void {
    this.hunger = clampVital(this.hunger + Math.max(0, amount));
    this.recomputeDanger(false);
  }

  public update(dt: number, input: VitalsUpdateInput): void {
    const safeDt = Math.max(0, Math.min(dt, 1.0));
    const cfg = this.config;

    // 1. Progressive hunger decay (faster while sprinting)
    const hungerRate = input.isSprinting
      ? cfg.hungerDecayPerSecond * 1.45
      : cfg.hungerDecayPerSecond;
    this.hunger = clampVital(this.hunger - hungerRate * safeDt);

    // 2. Jump & Dash stamina burst costs
    if (input.jumpedThisStep) {
      this.stamina = clampVital(this.stamina - cfg.staminaJumpCost);
      this.staminaRecoveryTimer = cfg.staminaRecoveryDelay;
    }
    if (input.dashedThisStep) {
      const dashCost = cfg.staminaDashCost ?? 18.0;
      this.stamina = clampVital(this.stamina - dashCost);
      this.staminaRecoveryTimer = cfg.staminaRecoveryDelay;
    }

    // 3. Stamina drain when sprinting vs recovery when resting
    if (input.isSprinting && this.stamina > 0) {
      this.stamina = clampVital(this.stamina - cfg.staminaRunDrainPerSecond * safeDt);
      this.staminaRecoveryTimer = cfg.staminaRecoveryDelay;
      if (this.stamina <= cfg.lowStaminaLockThreshold) {
        this.staminaExhaustedLock = true;
      }
    } else {
      if (this.staminaRecoveryTimer > 0) {
        this.staminaRecoveryTimer = Math.max(0, this.staminaRecoveryTimer - safeDt);
      } else {
        // Slower stamina recovery when starving
        const hungerFactor = this.hunger > 15 ? 1.0 : 0.45;
        this.stamina = clampVital(
          this.stamina + cfg.staminaRecoveryPerSecond * hungerFactor * safeDt
        );
      }
      if (this.staminaExhaustedLock && this.stamina >= cfg.lowStaminaLockThreshold * 2.2) {
        this.staminaExhaustedLock = false;
      }
    }

    // 4. Critical starvation drains Health
    if (this.hunger <= 0.001) {
      this.health = clampVital(this.health - cfg.starvationHealthDrainPerSecond * safeDt);
    }

    // 5. Passive energy regeneration (reserved for future spirit/ability skills)
    if (this.hunger > 20 && this.energy < 100) {
      this.energy = clampVital(this.energy + cfg.energyRecoveryPerSecond * safeDt);
    }

    this.recomputeDanger(Boolean(input.inDangerZone));
  }

  public getSnapshot(out?: VitalsSnapshot): VitalsSnapshot {
    if (out) {
      out.health = this.health;
      out.hunger = this.hunger;
      out.stamina = this.stamina;
      out.energy = this.energy;
      out.dangerLevel = this.dangerLevel;
      out.dangerReason = this.dangerReason;
      return out;
    }
    return {
      health: this.health,
      hunger: this.hunger,
      stamina: this.stamina,
      energy: this.energy,
      dangerLevel: this.dangerLevel,
      dangerReason: this.dangerReason,
    };
  }

  private recomputeDanger(inDangerZone: boolean): void {
    const cfg = this.config;
    if (this.health <= cfg.criticalThreshold || this.hunger <= 5) {
      this.dangerLevel = 'CRITICAL';
      this.dangerReason = this.hunger <= 5 ? 'INANIÇÃO' : 'VIDA CRÍTICA';
      return;
    }
    if (
      this.health <= cfg.cautionThreshold ||
      this.hunger <= cfg.cautionThreshold ||
      this.staminaExhaustedLock ||
      inDangerZone
    ) {
      this.dangerLevel = 'CAUTION';
      if (this.hunger <= cfg.cautionThreshold) {
        this.dangerReason = 'FOME';
      } else if (this.staminaExhaustedLock) {
        this.dangerReason = 'EXAUSTÃO';
      } else if (inDangerZone) {
        this.dangerReason = 'MATA DENSA';
      } else {
        this.dangerReason = 'FERIDO';
      }
      return;
    }
    this.dangerLevel = 'SAFE';
    this.dangerReason = 'SANTUÁRIO';
  }
}
