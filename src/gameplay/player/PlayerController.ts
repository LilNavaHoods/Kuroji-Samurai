import * as THREE from 'three';
import {
  CombatTelemetrySnapshot,
  EventBus,
  KurojiEventMap,
  PlayerMovementState,
} from '../../core/EventBus';
import { InputManager } from '../../engine/InputManager';
import { CameraUpdateContext, ThirdPersonCamera } from '../../engine/ThirdPersonCamera';
import type { AllySummonSystem } from '../../entities/AllySummonSystem';
import type { AsciiSpellVfx } from '../../graphics/AsciiSpellVfx';
import type { SlashTrailHandle } from '../../graphics/EmissiveFxBuilder';
import { requestDimensionalSlice } from '../../graphics/Renderer';
import {
  SPELL_DEFINITIONS,
  SpellCooldownMap,
  SpellKey,
  computeAimYawFromPoints,
  computeClampedSpellTarget,
  createInitialSpellCooldowns,
  stepSpellCooldowns,
  triggerSpellCooldown,
} from '../../graphics/asciiMath';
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
  spellVfx?: AsciiSpellVfx;
  allySummon?: AllySummonSystem;
  locationMetadataResolver?: (
    x: number,
    y: number,
    z: number,
    yaw: number
  ) => LocationMetadataSnapshot;
}

/**
 * Orchestrates player input, kinematic movement, cursor-aimed lunges/casts,
 * 12-state locomotion & combat FSM, 3-hit combo chaining, monumental 3D-ASCII spells ([Q]/[E]/[R]),
 * directional dash, survival vitals integration, and third-person follow camera tracking.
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
  private readonly spellVfx?: AsciiSpellVfx;
  private readonly allySummon?: AllySummonSystem;
  private readonly locationMetadataResolver?: PlayerControllerOptions['locationMetadataResolver'];
  private readonly spellCooldowns: SpellCooldownMap = createInitialSpellCooldowns();

  // Pre-allocated scratch objects (zero per-frame allocations)
  private readonly aimHitScratch = new THREE.Vector3();
  private readonly cursorPointScratch = { x: 0, z: 0 };
  private readonly syncExtrasScratch: PlayerSyncExtras;
  private readonly cameraCtxScratch: CameraUpdateContext = {};
  private readonly combatTelemetryScratch: CombatTelemetrySnapshot;
  private readonly moveInputScratch: Parameters<PlayerMovement['step']>[1] = {
    forwardAxis: 0,
    rightAxis: 0,
    cameraYaw: 0,
    wantsSprint: false,
    canSprint: true,
    wantsJump: false,
    wantsDash: false,
    canDash: true,
    lungeImpulse: 0,
    aimYaw: undefined,
    speedMultiplier: 1.0,
  };
  private readonly fsmInputScratch: Parameters<PlayerStateMachine['update']>[0] = {
    grounded: true,
    verticalVelocity: 0,
    horizontalSpeed: 0,
    isSprinting: false,
    isDashing: false,
  };
  private readonly survivalInputScratch: Parameters<SurvivalManager['update']>[1] = {
    isSprinting: false,
    jumpedThisStep: false,
    dashedThisStep: false,
    playerX: 0,
    playerZ: 0,
  };

  private lastEmitX = Number.NaN;
  private lastEmitY = Number.NaN;
  private lastEmitZ = Number.NaN;
  private lastEmitYaw = Number.NaN;
  private lastZone = '';
  private lastTeleState: PlayerMovementState | '' = '';
  private lastTeleCombo = -1;
  private lastTeleRatioBucket = -1;
  private lastTeleDashReady = false;
  private lastTeleFovBucket = -1;
  private lastTeleQBucket = -1;
  private lastTeleEBucket = -1;
  private lastTeleRBucket = -1;
  private lastTeleActiveSpell: CombatTelemetrySnapshot['activeSpell'] | undefined = undefined;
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
    this.spellVfx = options.spellVfx;
    this.allySummon = options.allySummon;
    this.locationMetadataResolver = options.locationMetadataResolver;

    this.combatTelemetryScratch = {
      state: 'IDLE',
      comboStep: 0,
      dashCooldownRatio: 0,
      dashReady: true,
      cameraFov: this.thirdPersonCamera.getFov(),
      spells: this.spellCooldowns,
      activeSpell: null,
    };

    this.syncExtrasScratch = {
      verticalVelocity: 0,
      velocityX: 0,
      velocityZ: 0,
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

  public isDashing(): boolean {
    return this.movement.isDashing();
  }

  public getFacingYaw(): number {
    return this.movement.yaw;
  }

  public addCameraShake(intensity: number, duration: number): void {
    this.thirdPersonCamera.addShake(intensity, duration);
  }

  public getSpellCooldowns(): Readonly<SpellCooldownMap> {
    return this.spellCooldowns;
  }

  public resetCameraBehindPlayer(): void {
    this.thirdPersonCamera.resetBehindYaw(this.movement.yaw);
  }

  private resolveCursorWorldPoint(): { x: number; z: number } | undefined {
    const pos = this.movement.position;
    if (
      !this.input.raycastPointerToHorizontalPlane(
        this.thirdPersonCamera.camera,
        pos.y,
        this.aimHitScratch
      )
    ) {
      return undefined;
    }
    this.cursorPointScratch.x = this.aimHitScratch.x;
    this.cursorPointScratch.z = this.aimHitScratch.z;
    return this.cursorPointScratch;
  }

  private resolveCursorAimYaw(): number | undefined {
    const pos = this.movement.position;
    const hit = this.resolveCursorWorldPoint();
    if (!hit) return undefined;
    const dx = hit.x - pos.x;
    const dz = hit.z - pos.z;
    if (dx * dx + dz * dz < 0.025) return undefined;
    return computeAimYawFromPoints(pos.x, pos.z, hit.x, hit.z) ?? undefined;
  }

  /**
   * Casts one of the 3 monumental ASCII spells (`flameCurtain` [Q], `spiritPillars` [E], `runeNova` [R])
   * if its cooldown is ready, triggering VFX, camera feedback, and spatial `'combat:spellCast'` event.
   */
  public triggerSpell(key: SpellKey, ignoreCooldown = false): boolean {
    if (this.disposed) return false;
    if (!ignoreCooldown && !triggerSpellCooldown(this.spellCooldowns, key)) {
      return false;
    }
    if (ignoreCooldown) {
      this.spellCooldowns[key].remaining = this.spellCooldowns[key].duration;
      this.spellCooldowns[key].ready = false;
    }

    const def = SPELL_DEFINITIONS[key];
    const pos = this.movement.position;
    const cursor = this.resolveCursorWorldPoint();

    if (key === 'flameCurtain') {
      const aimYaw = this.resolveCursorAimYaw();
      if (aimYaw !== undefined) this.movement.setFacingYaw(aimYaw);
      const yaw = this.movement.yaw;
      const fx = Math.sin(yaw);
      const fz = Math.cos(yaw);
      this.stateMachine.notifyCastAbility();
      this.spellVfx?.castDimensionalSlash(pos, yaw);
      requestDimensionalSlice(0.42);
      this.thirdPersonCamera.addShake(0.16, 0.26);
      this.eventBus.emit('combat:spellCast', {
        type: 'flame_curtain',
        origin: { x: pos.x, y: pos.y, z: pos.z },
        target: { x: pos.x + fx * 4.5, y: pos.y, z: pos.z + fz * 4.5 },
        direction: { x: fx, z: fz },
        radius: def.radius,
        damage: def.damage,
        knockback: def.knockback,
      });
      this.emitCombatTelemetryIfChanged(true);
      return true;
    }

    if (key === 'spiritPillars') {
      const tgt = computeClampedSpellTarget(
        pos.x,
        pos.z,
        this.movement.yaw,
        cursor?.x,
        cursor?.z,
        def.range,
        5.2
      );
      this.movement.setFacingYaw(tgt.yaw);
      const yaw = this.movement.yaw;
      const targetY = this.groundHeightSampler ? this.groundHeightSampler(tgt.x, tgt.z) : pos.y;
      this.stateMachine.notifyCastAbility();
      this.spellVfx?.castSpiritPillars({ x: tgt.x, y: targetY, z: tgt.z });
      this.thirdPersonCamera.addShake(0.18, 0.3);
      this.eventBus.emit('combat:spellCast', {
        type: 'spirit_pillars',
        origin: { x: pos.x, y: pos.y, z: pos.z },
        target: { x: tgt.x, y: targetY, z: tgt.z },
        direction: { x: Math.sin(yaw), z: Math.cos(yaw) },
        radius: def.radius,
        damage: def.damage,
        knockback: def.knockback,
      });
      this.eventBus.emit('player:interact', {
        x: pos.x,
        y: pos.y,
        z: pos.z,
      });
      this.emitCombatTelemetryIfChanged(true);
      return true;
    }

    // key === 'runeNova' ([R]) — Crimson Summon Portal & 2 Autonomous Crimson Allies
    const aimYaw = this.resolveCursorAimYaw();
    if (aimYaw !== undefined) this.movement.setFacingYaw(aimYaw);
    const yaw = this.movement.yaw;
    this.stateMachine.notifyCastAbility();
    if (this.allySummon) {
      this.allySummon.summon(pos, yaw);
    } else {
      this.spellVfx?.castCrimsonPortal(
        { x: pos.x + Math.sin(yaw) * 2.1, y: pos.y, z: pos.z + Math.cos(yaw) * 2.1 },
        yaw
      );
    }
    this.thirdPersonCamera.addShake(0.12, 0.24);
    this.eventBus.emit('combat:spellCast', {
      type: 'rune_nova',
      origin: { x: pos.x, y: pos.y, z: pos.z },
      target: { x: pos.x, y: pos.y, z: pos.z },
      direction: { x: Math.sin(yaw), z: Math.cos(yaw) },
      radius: def.radius,
      damage: def.damage,
      knockback: def.knockback,
    });
    this.emitCombatTelemetryIfChanged(true);
    return true;
  }

  private triggerAttackVisuals(step: 1 | 2 | 3): number {
    const pos = this.movement.position;
    const yaw = this.movement.yaw;
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);

    this.slashFx?.triggerSlash(step, pos, yaw);
    this.spellVfx?.spawnDirectionalSparks(
      pos.x + fx * 1.15,
      pos.y + 1.25,
      pos.z + fz * 1.15,
      yaw,
      step === 3 ? 16 : 9,
      'flame'
    );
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
      yaw,
    });
    this.eventBus.emit('combat:spellCast', {
      type: 'sword_slash',
      origin: { x: pos.x, y: pos.y, z: pos.z },
      target: { x: pos.x + fx * 1.9, y: pos.y + 1.1, z: pos.z + fz * 1.9 },
      direction: { x: fx, z: fz },
      radius: step === 3 ? 3.2 : 2.3,
      damage: step === 3 ? 34 : 18,
      knockback: step === 3 ? 7.0 : 3.2,
      comboStep: step,
    });
    return step === 1 ? 3.5 : step === 2 ? 5.5 : 6.2;
  }

  public update(dt: number, elapsedTime: number): void {
    if (this.disposed) return;

    stepSpellCooldowns(this.spellCooldowns, dt);

    this.input.consumeMouseDelta();

    const wheel = this.input.consumeWheelDelta();
    const keyZoom = this.input.getCameraZoomAxis();
    const totalZoom = wheel + keyZoom * 720 * dt;
    if (totalZoom !== 0) {
      this.thirdPersonCamera.applyZoomDelta(totalZoom);
    }

    let lungeImpulse = 0;
    let aimYaw: number | undefined;
    const chainedStep = this.stateMachine.tickTimers(dt);
    if (chainedStep !== 0) {
      aimYaw = this.resolveCursorAimYaw();
      if (aimYaw !== undefined) this.movement.setFacingYaw(aimYaw);
      lungeImpulse = this.triggerAttackVisuals(chainedStep);
    }

    if (this.input.wasActionJustPressed('attack')) {
      const atkRes = this.stateMachine.requestAttack();
      if (atkRes.started && atkRes.step !== 0) {
        aimYaw = this.resolveCursorAimYaw();
        if (aimYaw !== undefined) this.movement.setFacingYaw(aimYaw);
        lungeImpulse = this.triggerAttackVisuals(atkRes.step);
      }
    }

    const axes = this.input.getMovementAxes();
    const wantsSprint = this.input.isActionDown('sprint');
    const wantsJump = this.input.wasActionJustPressed('jump') && this.survival.canJump();
    const wantsDash = this.input.wasActionJustPressed('dash') && this.survival.canDash();

    this.moveInputScratch.forwardAxis = axes.forward;
    this.moveInputScratch.rightAxis = axes.right;
    this.moveInputScratch.cameraYaw = this.thirdPersonCamera.getYaw();
    this.moveInputScratch.wantsSprint = wantsSprint;
    this.moveInputScratch.canSprint = this.survival.canSprint();
    this.moveInputScratch.wantsJump = wantsJump;
    this.moveInputScratch.wantsDash = wantsDash;
    this.moveInputScratch.canDash = this.survival.canDash();
    this.moveInputScratch.lungeImpulse = lungeImpulse;
    this.moveInputScratch.aimYaw = aimYaw;
    this.moveInputScratch.speedMultiplier = this.stateMachine.isAttacking() ? 0.34 : 1.0;

    const stepResult = this.movement.step(dt, this.moveInputScratch);

    if (stepResult.dashedThisStep) {
      this.stateMachine.notifyDashStarted();
      this.player.spawnAfterimage(true, true);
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

    if (this.input.wasActionJustPressed('spellFlame')) {
      this.triggerSpell('flameCurtain');
    }
    if (
      this.input.wasActionJustPressed('spellPillars') ||
      this.input.wasActionJustPressed('interact')
    ) {
      this.triggerSpell('spiritPillars');
    }
    if (this.input.wasActionJustPressed('spellNova')) {
      this.triggerSpell('runeNova');
    }
    if (this.input.wasActionJustPressed('contextAction')) {
      this.stateMachine.notifyInteract();
      this.eventBus.emit('player:action', {
        x: this.movement.position.x,
        y: this.movement.position.y,
        z: this.movement.position.z,
      });
    }

    this.fsmInputScratch.grounded = stepResult.grounded;
    this.fsmInputScratch.verticalVelocity = stepResult.verticalVelocity;
    this.fsmInputScratch.horizontalSpeed = stepResult.horizontalSpeed;
    this.fsmInputScratch.isSprinting = stepResult.isSprinting;
    this.fsmInputScratch.isDashing = stepResult.isDashing;
    const state = this.stateMachine.update(this.fsmInputScratch);

    this.survivalInputScratch.isSprinting = stepResult.isSprinting;
    this.survivalInputScratch.jumpedThisStep = stepResult.jumpedThisStep;
    this.survivalInputScratch.dashedThisStep = stepResult.dashedThisStep;
    this.survivalInputScratch.playerX = this.movement.position.x;
    this.survivalInputScratch.playerZ = this.movement.position.z;
    this.survival.update(dt, this.survivalInputScratch);

    const groundY = this.groundHeightSampler
      ? this.groundHeightSampler(this.movement.position.x, this.movement.position.z)
      : this.movement.position.y;

    this.syncExtrasScratch.verticalVelocity = stepResult.verticalVelocity;
    this.syncExtrasScratch.velocityX = this.movement.velocity.x;
    this.syncExtrasScratch.velocityZ = this.movement.velocity.z;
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
    const activeSpell = this.spellVfx?.getActiveSpellType() ?? null;

    const ratioBucket = Math.round(dashRatio * 20);
    const fovBucket = Math.round(fov * 2);
    const qBucket = Math.ceil(this.spellCooldowns.flameCurtain.remaining * 10);
    const eBucket = Math.ceil(this.spellCooldowns.spiritPillars.remaining * 10);
    const rBucket = Math.ceil(this.spellCooldowns.runeNova.remaining * 10);

    if (
      !force &&
      state === this.lastTeleState &&
      comboStep === this.lastTeleCombo &&
      ratioBucket === this.lastTeleRatioBucket &&
      dashReady === this.lastTeleDashReady &&
      fovBucket === this.lastTeleFovBucket &&
      qBucket === this.lastTeleQBucket &&
      eBucket === this.lastTeleEBucket &&
      rBucket === this.lastTeleRBucket &&
      activeSpell === this.lastTeleActiveSpell
    ) {
      return;
    }

    this.lastTeleState = state;
    this.lastTeleCombo = comboStep;
    this.lastTeleRatioBucket = ratioBucket;
    this.lastTeleDashReady = dashReady;
    this.lastTeleFovBucket = fovBucket;
    this.lastTeleQBucket = qBucket;
    this.lastTeleEBucket = eBucket;
    this.lastTeleRBucket = rBucket;
    this.lastTeleActiveSpell = activeSpell;

    this.combatTelemetryScratch.state = state;
    this.combatTelemetryScratch.comboStep = comboStep;
    this.combatTelemetryScratch.dashCooldownRatio = dashRatio;
    this.combatTelemetryScratch.dashReady = dashReady;
    this.combatTelemetryScratch.cameraFov = fov;
    this.combatTelemetryScratch.spells = this.spellCooldowns;
    this.combatTelemetryScratch.activeSpell = activeSpell;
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
