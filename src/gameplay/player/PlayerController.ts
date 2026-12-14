import {
  CombatTelemetrySnapshot,
  EventBus,
  KurojiEventMap,
  PlayerMovementState,
} from '../../core/EventBus';
import { InputManager } from '../../engine/InputManager';
import { CameraUpdateContext, ThirdPersonCamera } from '../../engine/ThirdPersonCamera';
import type { SlashTrailHandle } from '../../graphics/EmissiveFxBuilder';
import { SurvivalManager } from '../survival/SurvivalManager';
import { Player, PlayerSyncExtras } from './Player';
import { PlayerMovement } from './PlayerMovement';
import { PlayerStateMachine } from './PlayerStateMachine';

export interface LocationMetadataSnapshot {
  biomeName?: string;
  propertyName?: string | null;
  propertyType?: string | null;
  minimapAscii?: string;
  minimapLegend?: string;
}

export interface PlayerControllerOptions {
  input: InputManager;
  player: Player;
  movement: PlayerMovement;
  stateMachine: PlayerStateMachine;
  camera: ThirdPersonCamera;
  survival: SurvivalManager;
  eventBus: EventBus<KurojiEventMap>;
  zoneResolver: (x: number, z: number) => string;
  groundHeightSampler?: (x: number, z: number) => number;
  slashFx?: SlashTrailHandle;
  locationMetadataResolver?: (
    x: number,
    y: number,
    z: number,
    yaw: number
  ) => LocationMetadataSnapshot;
}

/**
 * Orchestrates player input, kinematic movement, 12-state locomotion & combat FSM,
 * 3-hit combo chaining, directional dash, synchronized footsteps/landings,
 * survival vitals integration, and cinematic third-person camera tracking.
 */
export class PlayerController {
  private readonly input: InputManager;
  private readonly player: Player;
  private readonly movement: PlayerMovement;
  private readonly stateMachine: PlayerStateMachine;
  private readonly thirdPersonCamera: ThirdPersonCamera;
  private readonly survival: SurvivalManager;
  private readonly eventBus: EventBus<KurojiEventMap>;
  private readonly zoneResolver: (x: number, z: number) => string;
  private readonly groundHeightSampler?: (x: number, z: number) => number;
  private readonly slashFx?: SlashTrailHandle;
  private readonly locationMetadataResolver?: PlayerControllerOptions['locationMetadataResolver'];

  // Pre-allocated scratch objects (zero per-frame allocations)
  private readonly syncExtrasScratch: PlayerSyncExtras;
  private readonly cameraCtxScratch: CameraUpdateContext = {};
  private readonly combatTelemetryScratch: CombatTelemetrySnapshot = {
    state: 'IDLE',
    comboStep: 0,
    dashCooldownRatio: 0,
    dashReady: true,
    cameraFov: 48,
  };

  private lastEmitX = Number.NaN;
  private lastEmitY = Number.NaN;
  private lastEmitZ = Number.NaN;
  private lastEmitYaw = Number.NaN;
  private lastZone = '';
  private lastTelemetryKey = '';
  private disposed = false;

  constructor(options: PlayerControllerOptions) {
    this.input = options.input;
    this.player = options.player;
    this.movement = options.movement;
    this.stateMachine = options.stateMachine;
    this.thirdPersonCamera = options.camera;
    this.survival = options.survival;
    this.eventBus = options.eventBus;
    this.zoneResolver = options.zoneResolver;
    this.groundHeightSampler = options.groundHeightSampler;
    this.slashFx = options.slashFx;
    this.locationMetadataResolver = options.locationMetadataResolver;

    this.syncExtrasScratch = {
      verticalVelocity: 0,
      grounded: true,
      bankAngle: 0,
      slopePitch: 0,
      slopeRoll: 0,
      groundHeight: 0,
      action: undefined,
      onFootstep: (foot, isRunning) => {
        this.eventBus.emit('player:footstep', {
          x: this.movement.position.x,
          y: this.movement.position.y,
          z: this.movement.position.z,
          isRunning,
          foot,
        });
      },
    };

    // Emit initial location, state & combat telemetry immediately so HUD starts synced
    this.emitLocationIfChanged(true);
    this.eventBus.emit('player:stateChanged', {
      previous: 'IDLE',
      current: this.stateMachine.getState(),
    });
    this.emitCombatTelemetryIfChanged(true);
  }

  public getState(): PlayerMovementState {
    return this.stateMachine.getState();
  }

  public getPosition(): Readonly<{ x: number; y: number; z: number }> {
    return this.movement.position;
  }

  public getComboStep(): 0 | 1 | 2 | 3 {
    return this.stateMachine.getComboDisplayStep();
  }

  public isDashReady(): boolean {
    return this.movement.isDashReady() && this.survival.canDash();
  }

  public resetCameraBehindPlayer(): void {
    this.thirdPersonCamera.resetBehindYaw(this.movement.yaw);
  }

  private triggerAttackVisuals(step: 1 | 2 | 3): number {
    const pos = this.movement.position;
    this.slashFx?.triggerSlash(step, pos, this.movement.yaw);
    if (step === 3) {
      this.thirdPersonCamera.addShake(0.16, 0.24);
      this.player.spawnAfterimage(false);
    } else if (step === 2) {
      this.thirdPersonCamera.addShake(0.06, 0.12);
    }
    this.eventBus.emit('player:attack', {
      step,
      x: pos.x,
      y: pos.y,
      z: pos.z,
      yaw: this.movement.yaw,
    });
    return step === 1 ? 3.2 : step === 2 ? 5.2 : 6.0;
  }

  public update(dt: number, elapsedTime: number): void {
    if (this.disposed) return;

    // 1. Apply mouse look, wheel zoom, and keyboard camera controls (Q/C, +/-)
    const mouse = this.input.consumeMouseDelta();
    const keyTurn = this.input.getCameraTurnAxis();
    const turnDx = mouse.dx + keyTurn * 240 * dt;
    if (turnDx !== 0 || mouse.dy !== 0) {
      this.thirdPersonCamera.applyLookDelta(turnDx, mouse.dy);
    }

    const wheel = this.input.consumeWheelDelta();
    const keyZoom = this.input.getCameraZoomAxis();
    const totalZoom = wheel + keyZoom * 720 * dt;
    if (totalZoom !== 0) {
      this.thirdPersonCamera.applyZoomDelta(totalZoom);
    }

    // 2. Advance timed combat/action state machine & handle queued 3-hit combo links
    let lungeImpulse = 0;
    const chainedStep = this.stateMachine.tickTimers(dt);
    if (chainedStep !== 0) {
      lungeImpulse = this.triggerAttackVisuals(chainedStep);
    }

    if (this.input.wasActionJustPressed('attack')) {
      const atkRes = this.stateMachine.requestAttack();
      if (atkRes.started && atkRes.step !== 0) {
        lungeImpulse = this.triggerAttackVisuals(atkRes.step);
      }
    }

    // 3. Step kinematic movement relative to horizontal camera yaw (with coyote time, jump buffer & dash)
    const axes = this.input.getMovementAxes();
    const wantsSprint = this.input.isActionDown('sprint');
    const wantsJump = this.input.wasActionJustPressed('jump') && this.survival.canJump();
    const wantsDash = this.input.wasActionJustPressed('dash') && this.survival.canDash();

    const stepResult = this.movement.step(dt, {
      forwardAxis: axes.forward,
      rightAxis: axes.right,
      cameraYaw: this.thirdPersonCamera.getYaw(),
      wantsSprint,
      canSprint: this.survival.canSprint(),
      wantsJump,
      wantsDash,
      canDash: this.survival.canDash(),
      lungeImpulse,
      speedMultiplier: this.stateMachine.isAttacking() ? 0.34 : 1.0,
    });

    // 4. React to dash, jump takeoff, and weighted landing events
    if (stepResult.dashedThisStep) {
      this.stateMachine.notifyDashStarted();
      this.player.spawnAfterimage(true);
      this.slashFx?.triggerGroundBurst(this.movement.position, 0.92, 'dash');
      this.thirdPersonCamera.addShake(0.08, 0.14);
      this.eventBus.emit('player:dash', {
        x: this.movement.position.x,
        y: this.movement.position.y,
        z: this.movement.position.z,
        dirX: stepResult.dashDirX,
        dirZ: stepResult.dashDirZ,
      });
    }

    if (stepResult.jumpedThisStep) {
      this.player.triggerSquash(-0.6);
    }

    if (stepResult.landedThisStep) {
      this.stateMachine.notifyLanded(stepResult.landingImpactSpeed);
      this.player.triggerSquash(Math.min(2.1, stepResult.landingImpactSpeed * 0.16));
      if (stepResult.landingImpactSpeed > 3.5) {
        this.slashFx?.triggerGroundBurst(
          this.movement.position,
          Math.min(1.0, stepResult.landingImpactSpeed / 12.0),
          'dust'
        );
      }
      if (stepResult.landingImpactSpeed > 8.5) {
        this.thirdPersonCamera.addShake(
          Math.min(0.2, (stepResult.landingImpactSpeed - 7.5) * 0.028),
          0.2
        );
      }
      this.eventBus.emit('player:landed', {
        x: this.movement.position.x,
        y: this.movement.position.y,
        z: this.movement.position.z,
        impactSpeed: stepResult.landingImpactSpeed,
      });
    }

    // 5. Contextual interaction / ability triggers (E / F)
    if (this.input.wasActionJustPressed('interact')) {
      this.stateMachine.notifyCastAbility();
      this.thirdPersonCamera.addShake(0.22, 0.3);
      this.eventBus.emit('player:interact', {
        x: this.movement.position.x,
        y: this.movement.position.y,
        z: this.movement.position.z,
      });
    }
    if (this.input.wasActionJustPressed('contextAction')) {
      this.stateMachine.notifyInteract();
      this.eventBus.emit('player:action', {
        x: this.movement.position.x,
        y: this.movement.position.y,
        z: this.movement.position.z,
      });
    }

    // 6. Evaluate 12-state locomotion & combat state machine
    const state = this.stateMachine.update({
      grounded: stepResult.grounded,
      verticalVelocity: stepResult.verticalVelocity,
      horizontalSpeed: stepResult.horizontalSpeed,
      isSprinting: stepResult.isSprinting,
      isDashing: stepResult.isDashing,
    });

    // 7. Update survival vitals (hunger, sprint/jump/dash stamina drain, recovery, danger)
    this.survival.update(dt, {
      isSprinting: stepResult.isSprinting,
      jumpedThisStep: stepResult.jumpedThisStep,
      dashedThisStep: stepResult.dashedThisStep,
      playerX: this.movement.position.x,
      playerZ: this.movement.position.z,
    });

    // 8. Sync articulated 3D character rig & cinematic follow camera (zero GC)
    const groundY = this.groundHeightSampler
      ? this.groundHeightSampler(this.movement.position.x, this.movement.position.z)
      : this.movement.position.y;

    this.syncExtrasScratch.verticalVelocity = stepResult.verticalVelocity;
    this.syncExtrasScratch.grounded = stepResult.grounded;
    this.syncExtrasScratch.bankAngle = stepResult.bankAngle;
    this.syncExtrasScratch.slopePitch = stepResult.slopePitch;
    this.syncExtrasScratch.slopeRoll = stepResult.slopeRoll;
    this.syncExtrasScratch.groundHeight = groundY;
    this.syncExtrasScratch.action = this.stateMachine.getAnimationSnapshot();

    this.player.syncTransform(
      this.movement.position,
      this.movement.yaw,
      state,
      stepResult.horizontalSpeed,
      dt,
      elapsedTime,
      this.syncExtrasScratch
    );

    this.cameraCtxScratch.velocity = this.movement.velocity;
    this.cameraCtxScratch.state = state;
    this.thirdPersonCamera.update(dt, this.movement.position, this.cameraCtxScratch);

    this.emitLocationIfChanged(false);
    this.emitCombatTelemetryIfChanged(false);
    this.input.endFrame();
  }

  private emitCombatTelemetryIfChanged(force: boolean): void {
    const state = this.stateMachine.getState();
    const comboStep = this.stateMachine.getComboDisplayStep();
    const dashRatio = this.movement.getDashCooldownRatio();
    const dashReady = this.movement.isDashReady() && this.survival.canDash();
    const fov = this.thirdPersonCamera.getFov();

    const ratioBucket = Math.round(dashRatio * 20);
    const fovBucket = Math.round(fov * 2);
    const key = `${state}:${comboStep}:${ratioBucket}:${dashReady ? 1 : 0}:${fovBucket}`;
    if (!force && key === this.lastTelemetryKey) return;
    this.lastTelemetryKey = key;

    this.combatTelemetryScratch.state = state;
    this.combatTelemetryScratch.comboStep = comboStep;
    this.combatTelemetryScratch.dashCooldownRatio = dashRatio;
    this.combatTelemetryScratch.dashReady = dashReady;
    this.combatTelemetryScratch.cameraFov = fov;
    this.eventBus.emit('player:combatTelemetry', this.combatTelemetryScratch);
  }

  private emitLocationIfChanged(force: boolean): void {
    const px = this.movement.position.x;
    const py = this.movement.position.y;
    const pz = this.movement.position.z;
    const yaw = this.movement.yaw;
    const zone = this.zoneResolver(px, pz);
    const rx = Math.round(px * 10);
    const ry = Math.round(py * 10);
    const rz = Math.round(pz * 10);
    const ryaw = Math.round(yaw * 12);

    if (
      !force &&
      zone === this.lastZone &&
      rx === this.lastEmitX &&
      ry === this.lastEmitY &&
      rz === this.lastEmitZ &&
      ryaw === this.lastEmitYaw
    ) {
      return;
    }

    this.lastZone = zone;
    this.lastEmitX = rx;
    this.lastEmitY = ry;
    this.lastEmitZ = rz;
    this.lastEmitYaw = ryaw;

    const meta = this.locationMetadataResolver?.(px, py, pz, yaw);
    this.eventBus.emit('location:changed', {
      zoneName: zone,
      x: px,
      y: py,
      z: pz,
      yaw,
      biomeName: meta?.biomeName,
      propertyName: meta?.propertyName,
      propertyType: meta?.propertyType,
      minimapAscii: meta?.minimapAscii,
      minimapLegend: meta?.minimapLegend,
    });
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
  }
}
