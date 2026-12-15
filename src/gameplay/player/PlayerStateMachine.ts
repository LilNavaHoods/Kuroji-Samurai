import { EventBus, KurojiEventMap, PlayerMovementState } from '../../core/EventBus';

export interface PlayerStateInput {
  grounded: boolean;
  verticalVelocity: number;
  horizontalSpeed: number;
  isSprinting: boolean;
  isDashing?: boolean;
  attackStep?: 0 | 1 | 2 | 3;
  isLanding?: boolean;
  isCasting?: boolean;
  isInteracting?: boolean;
}

export interface ActionAnimationSnapshot {
  state: PlayerMovementState;
  attackStep: 0 | 1 | 2 | 3;
  attackProgress: number; // 0..1 across active swing
  comboWindowActive: boolean;
  landingProgress: number; // 0..1 across landing recovery
  landingImpact: number; // normalized 0..1 squash strength
  castProgress: number; // 0..1
  interactProgress: number; // 0..1
}

export interface AttackTriggerResult {
  started: boolean;
  queued: boolean;
  step: 0 | 1 | 2 | 3;
}

const MOVE_SPEED_EPSILON = 0.18;
const RUN_SPEED_THRESHOLD = 5.4;
const JUMP_ASCENT_EPSILON = 0.25;

// Attack swing durations (seconds) & follow-up combo chaining windows
const ATTACK_DURATIONS: Readonly<Record<1 | 2 | 3, number>> = {
  1: 0.34,
  2: 0.36,
  3: 0.48,
};
const COMBO_WINDOW_DURATION = 0.46;
const ATTACK_QUEUE_MIN_PROGRESS = 0.32;
const LANDING_DURATION = 0.15;
const CAST_DURATION = 0.56;
const INTERACT_DURATION = 0.36;

/**
 * Pure deterministic evaluator for all 12 PlayerMovementState transitions.
 * Preserves full backward compatibility with base locomotion callers while supporting
 * dash, 3-hit combo attacks, landing recovery, ability cast, and interaction states.
 */
export function evaluatePlayerState(input: PlayerStateInput): PlayerMovementState {
  if (input.isDashing) {
    return 'DASHING';
  }
  if (input.attackStep === 1) return 'ATTACK_1';
  if (input.attackStep === 2) return 'ATTACK_2';
  if (input.attackStep === 3) return 'ATTACK_3';
  if (input.isCasting) {
    return 'CAST_ABILITY';
  }
  if (input.isInteracting) {
    return 'INTERACT';
  }
  if (!input.grounded) {
    return input.verticalVelocity > JUMP_ASCENT_EPSILON ? 'JUMPING' : 'FALLING';
  }
  if (input.isLanding && !input.isSprinting && input.horizontalSpeed < RUN_SPEED_THRESHOLD) {
    return 'LANDING';
  }
  if (input.horizontalSpeed <= MOVE_SPEED_EPSILON) {
    return 'IDLE';
  }
  if (input.isSprinting || input.horizontalSpeed >= RUN_SPEED_THRESHOLD) {
    return 'RUNNING';
  }
  return 'WALKING';
}

export const WEAPON_COMBAT_HOLD_SECONDS = 2.5;

export interface WeaponCombatStanceState {
  timer: number;
  ignite: number;
}

/**
 * Pure deterministic stepper for katana combat stance ignition & 2.5s auto-sheathe decay.
 * - Idle/walk/run without recent combat stays at `ignite = 0` (sheathed & dim).
 * - Attacking or channeling immediately refreshes `timer = holdDuration` and rapidly ignites to `1.0`.
 * - After `holdDuration` seconds without combat, `ignite` decays smoothly back to `0.0`.
 */
export function stepWeaponCombatStance(
  currentTimer: number,
  currentIgnite: number,
  isCombatActive: boolean,
  dt: number,
  holdDuration = WEAPON_COMBAT_HOLD_SECONDS
): WeaponCombatStanceState {
  const safeDt = Math.max(0, Math.min(dt, 0.1));
  const safeHold = Math.max(0.1, holdDuration);
  let nextTimer = isCombatActive ? safeHold : Math.max(0, currentTimer - safeDt);
  const targetIgnite = isCombatActive || nextTimer > 0 ? 1.0 : 0.0;
  const rate = targetIgnite > currentIgnite ? 14.0 : 3.2;
  let nextIgnite = currentIgnite + (targetIgnite - currentIgnite) * (1 - Math.exp(-rate * safeDt));
  if (nextIgnite < 0.004 && targetIgnite === 0) nextIgnite = 0;
  if (nextIgnite > 0.996 && targetIgnite === 1) nextIgnite = 1;
  if (nextTimer < 1e-4) nextTimer = 0;
  return { timer: nextTimer, ignite: nextIgnite };
}

/**
 * Canonical lowercase identifier map for telemetry & animation debugging.
 */
export function toCanonicalStateName(state: PlayerMovementState): string {
  switch (state) {
    case 'IDLE':
      return 'idle';
    case 'WALKING':
      return 'walk';
    case 'RUNNING':
      return 'run';
    case 'JUMPING':
      return 'jump';
    case 'FALLING':
      return 'fall';
    case 'LANDING':
      return 'land';
    case 'DASHING':
      return 'dash';
    case 'ATTACK_1':
      return 'attack_1';
    case 'ATTACK_2':
      return 'attack_2';
    case 'ATTACK_3':
      return 'attack_3';
    case 'CAST_ABILITY':
      return 'cast_ability';
    case 'INTERACT':
      return 'interact';
  }
}

/**
 * Finite state machine managing all 12 player locomotion & combat states:
 * `IDLE`, `WALKING`, `RUNNING`, `JUMPING`, `FALLING`, `LANDING`, `DASHING`,
 * `ATTACK_1`, `ATTACK_2`, `ATTACK_3`, `CAST_ABILITY`, and `INTERACT`.
 * Manages deterministic 3-hit combo chaining, dash-cancel windows, landing recovery,
 * and zero-allocation animation progress telemetry.
 */
export class PlayerStateMachine {
  private currentState: PlayerMovementState = 'IDLE';
  private readonly eventBus?: EventBus<KurojiEventMap>;

  // Action timers (deterministic, zero-GC)
  private activeAttackStep: 0 | 1 | 2 | 3 = 0;
  private attackElapsed = 0;
  private attackDuration = 0;
  private lastCompletedStep: 0 | 1 | 2 | 3 = 0;
  private comboWindowTimer = 0;
  private queuedNextCombo = false;

  private landingElapsed = 0;
  private landingActive = false;
  private landingImpact = 0;

  private castElapsed = 0;
  private castActive = false;

  private interactElapsed = 0;
  private interactActive = false;

  // Pre-allocated scratch objects
  private readonly animSnapshot: ActionAnimationSnapshot = {
    state: 'IDLE',
    attackStep: 0,
    attackProgress: 0,
    comboWindowActive: false,
    landingProgress: 0,
    landingImpact: 0,
    castProgress: 0,
    interactProgress: 0,
  };
  private readonly triggerScratch: AttackTriggerResult = {
    started: false,
    queued: false,
    step: 0,
  };

  constructor(eventBus?: EventBus<KurojiEventMap>, initialState: PlayerMovementState = 'IDLE') {
    this.eventBus = eventBus;
    this.currentState = initialState;
  }

  public getState(): PlayerMovementState {
    return this.currentState;
  }

  public isAttacking(): boolean {
    return this.activeAttackStep !== 0;
  }

  public getActiveAttackStep(): 0 | 1 | 2 | 3 {
    return this.activeAttackStep;
  }

  public getComboDisplayStep(): 0 | 1 | 2 | 3 {
    if (this.activeAttackStep !== 0) return this.activeAttackStep;
    if (this.comboWindowTimer > 0) return this.lastCompletedStep;
    return 0;
  }

  /**
   * Requests an attack swing or queues the next combo link (ATTACK_1 -> ATTACK_2 -> ATTACK_3).
   */
  public requestAttack(): Readonly<AttackTriggerResult> {
    this.triggerScratch.started = false;
    this.triggerScratch.queued = false;
    this.triggerScratch.step = this.activeAttackStep;

    // Cannot attack while mid-ability channel
    if (this.castActive) {
      return this.triggerScratch;
    }

    if (this.activeAttackStep !== 0) {
      const progress = this.attackDuration > 0 ? this.attackElapsed / this.attackDuration : 1;
      if (this.activeAttackStep < 3 && progress >= ATTACK_QUEUE_MIN_PROGRESS) {
        this.queuedNextCombo = true;
        this.triggerScratch.queued = true;
        this.triggerScratch.step = this.activeAttackStep;
      }
      return this.triggerScratch;
    }

    // Start fresh attack or chain within combo follow-up window
    const nextStep: 1 | 2 | 3 =
      this.comboWindowTimer > 0 && this.lastCompletedStep === 1
        ? 2
        : this.comboWindowTimer > 0 && this.lastCompletedStep === 2
          ? 3
          : 1;

    this.startAttackStep(nextStep);
    this.triggerScratch.started = true;
    this.triggerScratch.step = nextStep;
    return this.triggerScratch;
  }

  private startAttackStep(step: 1 | 2 | 3): void {
    this.activeAttackStep = step;
    this.attackElapsed = 0;
    this.attackDuration = ATTACK_DURATIONS[step];
    this.comboWindowTimer = 0;
    this.queuedNextCombo = false;
    this.landingActive = false;
    this.interactActive = false;
  }

  /**
   * Dash cancels attack recovery, landing crouch, and interact gestures immediately.
   */
  public notifyDashStarted(): void {
    this.activeAttackStep = 0;
    this.attackElapsed = 0;
    this.attackDuration = 0;
    this.queuedNextCombo = false;
    this.comboWindowTimer = 0;
    this.lastCompletedStep = 0;
    this.landingActive = false;
    this.interactActive = false;
  }

  public notifyLanded(impactSpeed: number): void {
    if (impactSpeed < 3.2) return;
    this.landingActive = true;
    this.landingElapsed = 0;
    this.landingImpact = Math.max(0.25, Math.min(1.0, (impactSpeed - 2.5) / 11.0));
  }

  public notifyCastAbility(): void {
    this.activeAttackStep = 0;
    this.queuedNextCombo = false;
    this.comboWindowTimer = 0;
    this.lastCompletedStep = 0;
    this.interactActive = false;
    this.castActive = true;
    this.castElapsed = 0;
  }

  public notifyInteract(): void {
    if (this.activeAttackStep !== 0 || this.castActive) return;
    this.interactActive = true;
    this.interactElapsed = 0;
  }

  /**
   * Advances internal timed action states and returns a newly chained attack step (2 or 3)
   * if a queued combo transitioned this tick (otherwise 0).
   */
  public tickTimers(dt: number): 0 | 2 | 3 {
    const safeDt = Math.max(0, Math.min(dt, 0.05));
    let chainedStep: 0 | 2 | 3 = 0;

    if (this.activeAttackStep !== 0) {
      this.attackElapsed += safeDt;
      if (this.attackElapsed >= this.attackDuration) {
        const finished = this.activeAttackStep;
        this.activeAttackStep = 0;
        this.attackElapsed = 0;
        this.attackDuration = 0;

        if (this.queuedNextCombo && finished < 3) {
          const next = (finished + 1) as 2 | 3;
          this.startAttackStep(next);
          chainedStep = next;
        } else {
          this.lastCompletedStep = finished === 3 ? 0 : finished;
          this.comboWindowTimer = finished === 3 ? 0 : COMBO_WINDOW_DURATION;
          this.queuedNextCombo = false;
        }
      }
    } else if (this.comboWindowTimer > 0) {
      this.comboWindowTimer = Math.max(0, this.comboWindowTimer - safeDt);
      if (this.comboWindowTimer === 0) {
        this.lastCompletedStep = 0;
      }
    }

    if (this.landingActive) {
      this.landingElapsed += safeDt;
      if (this.landingElapsed >= LANDING_DURATION) {
        this.landingActive = false;
        this.landingElapsed = 0;
      }
    }

    if (this.castActive) {
      this.castElapsed += safeDt;
      if (this.castElapsed >= CAST_DURATION) {
        this.castActive = false;
        this.castElapsed = 0;
      }
    }

    if (this.interactActive) {
      this.interactElapsed += safeDt;
      if (this.interactElapsed >= INTERACT_DURATION) {
        this.interactActive = false;
        this.interactElapsed = 0;
      }
    }

    return chainedStep;
  }

  public update(input: PlayerStateInput): PlayerMovementState {
    const next = evaluatePlayerState({
      grounded: input.grounded,
      verticalVelocity: input.verticalVelocity,
      horizontalSpeed: input.horizontalSpeed,
      isSprinting: input.isSprinting,
      isDashing: input.isDashing,
      attackStep: input.attackStep ?? this.activeAttackStep,
      isLanding: input.isLanding ?? this.landingActive,
      isCasting: input.isCasting ?? this.castActive,
      isInteracting: input.isInteracting ?? this.interactActive,
    });

    if (next !== this.currentState) {
      const previous = this.currentState;
      this.currentState = next;
      this.eventBus?.emit('player:stateChanged', { previous, current: next });
    }
    return this.currentState;
  }

  public getAnimationSnapshot(): Readonly<ActionAnimationSnapshot> {
    this.animSnapshot.state = this.currentState;
    this.animSnapshot.attackStep = this.activeAttackStep;
    this.animSnapshot.attackProgress =
      this.activeAttackStep !== 0 && this.attackDuration > 0
        ? Math.min(1, this.attackElapsed / this.attackDuration)
        : 0;
    this.animSnapshot.comboWindowActive =
      this.activeAttackStep !== 0 || this.comboWindowTimer > 0;
    this.animSnapshot.landingProgress = this.landingActive
      ? Math.min(1, this.landingElapsed / LANDING_DURATION)
      : 0;
    this.animSnapshot.landingImpact = this.landingActive ? this.landingImpact : 0;
    this.animSnapshot.castProgress = this.castActive
      ? Math.min(1, this.castElapsed / CAST_DURATION)
      : 0;
    this.animSnapshot.interactProgress = this.interactActive
      ? Math.min(1, this.interactElapsed / INTERACT_DURATION)
      : 0;
    return this.animSnapshot;
  }

  public reset(state: PlayerMovementState = 'IDLE'): void {
    this.currentState = state;
    this.activeAttackStep = 0;
    this.attackElapsed = 0;
    this.attackDuration = 0;
    this.lastCompletedStep = 0;
    this.comboWindowTimer = 0;
    this.queuedNextCombo = false;
    this.landingActive = false;
    this.landingElapsed = 0;
    this.landingImpact = 0;
    this.castActive = false;
    this.castElapsed = 0;
    this.interactActive = false;
    this.interactElapsed = 0;
  }
}
