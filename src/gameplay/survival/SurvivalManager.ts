import { EventBus, KurojiEventMap, VitalsSnapshot } from '../../core/EventBus';
import { GAME_CONFIG, SurvivalVitalsConfig } from '../../core/GameConfig';
import { PlayerVitals } from './PlayerVitals';

export interface SurvivalTickContext {
  isSprinting: boolean;
  jumpedThisStep: boolean;
  dashedThisStep?: boolean;
  playerX: number;
  playerZ: number;
  sanctuaryRadius?: number;
}

/**
 * Coordinates PlayerVitals simulation, environmental danger awareness (sanctuary vs deep forest),
 * and diffed EventBus publication so HUD updates only occur when visible metrics change.
 */
export class SurvivalManager {
  public readonly vitals: PlayerVitals;
  private readonly eventBus: EventBus<KurojiEventMap>;
  private readonly sanctuaryRadius: number;

  // Pre-allocated snapshot scratch for zero-GC change comparison
  private readonly currentSnapshot: VitalsSnapshot = {
    health: 100,
    hunger: 100,
    stamina: 100,
    energy: 100,
    dangerLevel: 'SAFE',
    dangerReason: 'SANTUÁRIO',
  };
  private lastPublishedHealth = -1;
  private lastPublishedHunger = -1;
  private lastPublishedStamina = -1;
  private lastPublishedEnergy = -1;
  private lastPublishedDanger = '';
  private lastPublishedReason = '';

  constructor(
    eventBus: EventBus<KurojiEventMap>,
    config?: Partial<SurvivalVitalsConfig>,
    sanctuaryRadius: number = GAME_CONFIG.forest.sanctuaryRadius
  ) {
    this.eventBus = eventBus;
    this.vitals = new PlayerVitals(config);
    this.sanctuaryRadius = sanctuaryRadius;
    this.publishIfChanged(true);
  }

  public canSprint(): boolean {
    return this.vitals.canSprint();
  }

  public canJump(): boolean {
    return this.vitals.canJump();
  }

  public canDash(): boolean {
    return this.vitals.canDash();
  }

  public update(dt: number, ctx: SurvivalTickContext): void {
    const distFromSanctuary = Math.hypot(ctx.playerX, ctx.playerZ);
    const safeRadius = ctx.sanctuaryRadius ?? this.sanctuaryRadius;
    const inDeepForest = distFromSanctuary > safeRadius * 2.1;

    this.vitals.update(dt, {
      isSprinting: ctx.isSprinting,
      jumpedThisStep: ctx.jumpedThisStep,
      dashedThisStep: ctx.dashedThisStep,
      inDangerZone: inDeepForest,
    });

    this.publishIfChanged(false);
  }

  public applyDamage(amount: number): number {
    const dealt = this.vitals.takeDamage(amount);
    this.publishIfChanged(true);
    return dealt;
  }

  public rewardPerfectDodge(staminaBonus = 24): void {
    this.vitals.restoreStamina(staminaBonus);
    this.publishIfChanged(false);
  }

  public getSnapshot(): Readonly<VitalsSnapshot> {
    return this.vitals.getSnapshot(this.currentSnapshot);
  }

  private publishIfChanged(force: boolean): void {
    const snap = this.vitals.getSnapshot(this.currentSnapshot);
    const h = Math.round(snap.health * 10);
    const hu = Math.round(snap.hunger * 10);
    const st = Math.round(snap.stamina * 10);
    const en = Math.round(snap.energy * 10);

    if (
      !force &&
      h === this.lastPublishedHealth &&
      hu === this.lastPublishedHunger &&
      st === this.lastPublishedStamina &&
      en === this.lastPublishedEnergy &&
      snap.dangerLevel === this.lastPublishedDanger &&
      snap.dangerReason === this.lastPublishedReason
    ) {
      return;
    }

    this.lastPublishedHealth = h;
    this.lastPublishedHunger = hu;
    this.lastPublishedStamina = st;
    this.lastPublishedEnergy = en;
    this.lastPublishedDanger = snap.dangerLevel;
    this.lastPublishedReason = snap.dangerReason;

    this.eventBus.emit('vitals:changed', snap);
  }
}
