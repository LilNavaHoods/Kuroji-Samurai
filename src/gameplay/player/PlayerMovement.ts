import { GAME_CONFIG, PlayerMovementConfig } from '../../core/GameConfig';

export interface Vec3Mutable {
  x: number;
  y: number;
  z: number;
}

export interface CylinderObstacle {
  x: number;
  z: number;
  radius: number;
}

export type TerrainHeightSampler = (x: number, z: number) => number;

export interface MovementStepInput {
  forwardAxis: number; // +1 forward (W), -1 backward (S)
  rightAxis: number; // +1 right (D), -1 left (A)
  cameraYaw: number; // Horizontal camera look yaw in radians (0 = looking along -Z)
  wantsSprint: boolean;
  canSprint: boolean;
  wantsJump: boolean;
  wantsDash?: boolean;
  canDash?: boolean;
  /** Optional forward combat step-in impulse along player facing (e.g. attack lunge). */
  lungeImpulse?: number;
  /** Optional cursor-derived world aim yaw in radians for combat lunges & casts. */
  aimYaw?: number;
  /** Optional horizontal speed scalar while performing committed actions (default 1.0). */
  speedMultiplier?: number;
}

export interface MovementStepResult {
  horizontalSpeed: number;
  verticalVelocity: number;
  grounded: boolean;
  isSprinting: boolean;
  jumpedThisStep: boolean;
  dashedThisStep: boolean;
  isDashing: boolean;
  dashCooldownRemaining: number;
  dashCooldownRatio: number;
  landedThisStep: boolean;
  landingImpactSpeed: number;
  bankAngle: number;
  slopePitch: number;
  slopeRoll: number;
  dashDirX: number;
  dashDirZ: number;
  waterDepth: number;
  isInShallowWater: boolean;
}

export interface PlayerMovementOptions {
  /** Dynamic obstacle lookup for streamed open-world chunks. */
  obstaclesProvider?: (x: number, z: number) => readonly CylinderObstacle[];
  /** Disables square `worldHalfExtent` boundary clamp for infinite open-world exploration. */
  infiniteWorld?: boolean;
  /** Maximum climbable slope gradient (`rise / run`, e.g. 1.05). */
  maxClimbSlope?: number;
  /** Minimum walkable ground height (blocks walking into deep water). */
  minWalkableHeight?: number;
  /** Optional world water surface Y level for shallow-water wading speed reduction & deep-water guard. */
  waterLevel?: number;
  /** Maximum depth considered shallow water (default 0.75 m). */
  maxShallowWaterDepth?: number;
  /** Maximum depth player may wade into before deep-water blocking kicks in (default 1.2 m). */
  maxWadeableWaterDepth?: number;
  /** Horizontal speed multiplier while wading in shallow water (default 0.85 -> ~15% slower). */
  shallowWaterSpeedScale?: number;
  /** Optional explicit finite world rectangle bounds (soft non-teleporting containment fallback). */
  worldBounds?: {
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
  };
}

function normalizeAngle(rad: number): number {
  let a = rad;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/**
 * Pure kinematic 3D player movement & collision solver decoupled from Three.js rendering.
 * Features:
 * - Camera-relative XZ movement with distinct ground vs. air acceleration/deceleration curves
 * - Coyote Time (0.12s) & Jump Buffering (0.12s)
 * - Directional Dash / Dodge burst with cooldown (0.85s) & obstacle-safe sliding
 * - Adaptive smooth turn speed, lateral banking/lean on tight turns, and terrain slope alignment
 * - Landing impact velocity detection & cylindrical obstacle push-out with zero per-step allocations.
 */
export class PlayerMovement {
  public readonly position: Vec3Mutable;
  public readonly velocity: Vec3Mutable = { x: 0, y: 0, z: 0 };
  public yaw = 0;
  public grounded = true;
  public bankAngle = 0;
  public slopePitch = 0;
  public slopeRoll = 0;

  private readonly config: PlayerMovementConfig;
  private readonly terrainSampler: TerrainHeightSampler;
  private readonly obstacles: readonly CylinderObstacle[];
  private readonly obstaclesProvider?: (x: number, z: number) => readonly CylinderObstacle[];
  private readonly infiniteWorld: boolean;
  private readonly maxClimbSlope: number;
  private readonly minWalkableHeight: number;
  private readonly waterLevel: number;
  private readonly maxShallowWaterDepth: number;
  private readonly maxWadeableWaterDepth: number;
  private readonly shallowWaterSpeedScale: number;
  private readonly worldBounds: {
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
  } | null;

  private coyoteTimer = 0;
  private jumpBufferTimer = 0;
  private dashTimer = 0;
  private dashCooldownTimer = 0;
  private dashDirX = 0;
  private dashDirZ = -1;

  private readonly stepResult: MovementStepResult = {
    horizontalSpeed: 0,
    verticalVelocity: 0,
    grounded: true,
    isSprinting: false,
    jumpedThisStep: false,
    dashedThisStep: false,
    isDashing: false,
    dashCooldownRemaining: 0,
    dashCooldownRatio: 0,
    landedThisStep: false,
    landingImpactSpeed: 0,
    bankAngle: 0,
    slopePitch: 0,
    slopeRoll: 0,
    dashDirX: 0,
    dashDirZ: -1,
    waterDepth: 0,
    isInShallowWater: false,
  };

  constructor(
    initialPosition: { x: number; y: number; z: number },
    terrainSampler: TerrainHeightSampler = () => 0,
    obstacles: readonly CylinderObstacle[] = [],
    config: Partial<PlayerMovementConfig> = {},
    options: PlayerMovementOptions = {}
  ) {
    this.config = { ...GAME_CONFIG.player, ...config };
    this.terrainSampler = terrainSampler;
    this.obstacles = obstacles;
    this.obstaclesProvider = options.obstaclesProvider;
    this.infiniteWorld = options.infiniteWorld ?? false;
    this.maxClimbSlope = options.maxClimbSlope ?? Number.POSITIVE_INFINITY;
    this.waterLevel = options.waterLevel ?? Number.NEGATIVE_INFINITY;
    this.maxShallowWaterDepth = options.maxShallowWaterDepth ?? 0.75;
    this.maxWadeableWaterDepth = options.maxWadeableWaterDepth ?? 1.2;
    this.shallowWaterSpeedScale = options.shallowWaterSpeedScale ?? 0.85;
    this.worldBounds = options.worldBounds ? { ...options.worldBounds } : null;
    if (options.minWalkableHeight !== undefined) {
      this.minWalkableHeight = options.minWalkableHeight;
    } else if (Number.isFinite(this.waterLevel)) {
      this.minWalkableHeight = this.waterLevel - this.maxWadeableWaterDepth;
    } else {
      this.minWalkableHeight = Number.NEGATIVE_INFINITY;
    }
    const initX = this.worldBounds
      ? clamp(
          initialPosition.x,
          this.worldBounds.minX + this.config.playerRadius,
          this.worldBounds.maxX - this.config.playerRadius
        )
      : initialPosition.x;
    const initZ = this.worldBounds
      ? clamp(
          initialPosition.z,
          this.worldBounds.minZ + this.config.playerRadius,
          this.worldBounds.maxZ - this.config.playerRadius
        )
      : initialPosition.z;
    const groundY = this.terrainSampler(initX, initZ);
    this.position = {
      x: initX,
      y: Math.max(initialPosition.y, groundY),
      z: initZ,
    };
    this.coyoteTimer = this.config.coyoteTime ?? 0.12;
  }

  public getConfig(): Readonly<PlayerMovementConfig> {
    return this.config;
  }

  public isDashReady(): boolean {
    return this.dashCooldownTimer <= 0 && this.dashTimer <= 0;
  }

  public isDashing(): boolean {
    return this.dashTimer > 0;
  }

  public setFacingYaw(yaw: number): void {
    if (Number.isFinite(yaw)) {
      this.yaw = normalizeAngle(yaw);
    }
  }

  public getDashCooldownRatio(): number {
    const cd = this.config.dashCooldown ?? 0.85;
    return cd > 0 ? clamp(this.dashCooldownTimer / cd, 0, 1) : 0;
  }

  public step(dt: number, input: MovementStepInput): Readonly<MovementStepResult> {
    const safeDt = Math.max(0, Math.min(dt, 0.05));
    const cfg = this.config;
    const coyoteMax = cfg.coyoteTime ?? 0.12;
    const jumpBufferMax = cfg.jumpBufferTime ?? 0.12;
    const dashSpeed = cfg.dashSpeed ?? 16.5;
    const dashDuration = cfg.dashDuration ?? 0.2;
    const dashCooldown = cfg.dashCooldown ?? 0.85;
    const maxBank = cfg.maxBankAngle ?? 0.24;
    const maxSlopeAlign = cfg.maxSlopeAlign ?? 0.28;

    const wasGrounded = this.grounded;
    const prevYaw = this.yaw;

    // Update cooldown & forgiveness timers
    if (this.dashCooldownTimer > 0) {
      this.dashCooldownTimer = Math.max(0, this.dashCooldownTimer - safeDt);
    }
    if (this.grounded) {
      this.coyoteTimer = coyoteMax;
    } else if (this.coyoteTimer > 0) {
      this.coyoteTimer = Math.max(0, this.coyoteTimer - safeDt);
    }

    if (input.wantsJump) {
      this.jumpBufferTimer = jumpBufferMax;
    } else if (this.jumpBufferTimer > 0) {
      this.jumpBufferTimer = Math.max(0, this.jumpBufferTimer - safeDt);
    }

    // 1. Derive horizontal forward/right unit vectors from cameraYaw
    // At cameraYaw = 0: forward = (0, -1), right = (1, 0)
    const sinY = Math.sin(input.cameraYaw);
    const cosY = Math.cos(input.cameraYaw);
    const camForwardX = -sinY;
    const camForwardZ = -cosY;
    const camRightX = cosY;
    const camRightZ = -sinY;

    let wishX = camForwardX * input.forwardAxis + camRightX * input.rightAxis;
    let wishZ = camForwardZ * input.forwardAxis + camRightZ * input.rightAxis;
    const wishLen = Math.hypot(wishX, wishZ);
    const hasMoveInput = wishLen > 0.001;
    if (hasMoveInput) {
      wishX /= wishLen;
      wishZ /= wishLen;
    }

    // 2. Directional Dash / Dodge burst (cancels run or attack recovery)
    let dashedThisStep = false;
    if (
      input.wantsDash &&
      (input.canDash ?? true) &&
      this.dashCooldownTimer <= 0 &&
      this.dashTimer <= 0
    ) {
      if (hasMoveInput) {
        this.dashDirX = wishX;
        this.dashDirZ = wishZ;
      } else {
        this.dashDirX = Math.sin(this.yaw);
        this.dashDirZ = Math.cos(this.yaw);
      }
      this.dashTimer = dashDuration;
      this.dashCooldownTimer = dashCooldown;
      this.velocity.x = this.dashDirX * dashSpeed;
      this.velocity.z = this.dashDirZ * dashSpeed;
      if (!this.grounded && this.velocity.y < 0) {
        this.velocity.y *= 0.3;
      }
      this.yaw = Math.atan2(this.dashDirX, this.dashDirZ);
      dashedThisStep = true;
    }

    const isDashing = this.dashTimer > 0;
    const speedMult = input.speedMultiplier ?? 1.0;

    // 3. Optional attack lunge step-in along cursor aim or player facing
    if (!isDashing && input.lungeImpulse && input.lungeImpulse > 0) {
      if (typeof input.aimYaw === 'number' && Number.isFinite(input.aimYaw)) {
        this.yaw = normalizeAngle(input.aimYaw);
        this.velocity.x = Math.sin(this.yaw) * input.lungeImpulse;
        this.velocity.z = Math.cos(this.yaw) * input.lungeImpulse;
      } else {
        const lx = hasMoveInput ? wishX : Math.sin(this.yaw);
        const lz = hasMoveInput ? wishZ : Math.cos(this.yaw);
        this.velocity.x = lx * input.lungeImpulse;
        this.velocity.z = lz * input.lungeImpulse;
        if (hasMoveInput) {
          this.yaw = Math.atan2(lx, lz);
        }
      }
    }

    // 4. Horizontal acceleration / deceleration curves (ground vs. air vs. dash)
    let isSprinting = false;
    if (isDashing) {
      this.dashTimer = Math.max(0, this.dashTimer - safeDt);
      const dashProgress = 1.0 - this.dashTimer / Math.max(0.01, dashDuration);
      // Fast front-loaded burst tapering smoothly into run speed on exit
      const burstFactor = 1.0 - 0.36 * dashProgress * dashProgress;
      const curDashSpeed = dashSpeed * burstFactor;
      this.velocity.x = this.dashDirX * curDashSpeed;
      this.velocity.z = this.dashDirZ * curDashSpeed;
    } else {
      // Shallow water (~15% speed drag in waterDepth <= 0.75m, smoothly deepening toward 1.2m)
      // while allowing player to walk and sprint freely across rivers and wetlands
      let waterSpeedFactor = 1.0;
      if (this.grounded && Number.isFinite(this.waterLevel)) {
        const curGroundY = this.terrainSampler(this.position.x, this.position.z);
        const curDepth = this.waterLevel - curGroundY;
        if (curDepth > 0.03) {
          if (curDepth <= this.maxShallowWaterDepth) {
            const t = clamp((curDepth - 0.03) / 0.15, 0, 1);
            waterSpeedFactor = 1.0 + (this.shallowWaterSpeedScale - 1.0) * t;
          } else {
            const extraT = clamp(
              (curDepth - this.maxShallowWaterDepth) /
                Math.max(0.1, this.maxWadeableWaterDepth - this.maxShallowWaterDepth),
              0,
              1
            );
            waterSpeedFactor = this.shallowWaterSpeedScale * (1.0 - 0.15 * extraT);
          }
        }
      }

      isSprinting =
        hasMoveInput && input.wantsSprint && input.canSprint && this.grounded && speedMult >= 0.9;
      const baseSpeed = (isSprinting ? cfg.runSpeed : cfg.walkSpeed) * waterSpeedFactor;
      const targetSpeed = hasMoveInput ? baseSpeed * speedMult : 0;
      const targetVx = wishX * targetSpeed;
      const targetVz = wishZ * targetSpeed;

      let rate: number;
      if (this.grounded) {
        rate = hasMoveInput ? cfg.acceleration : cfg.deceleration;
        // Responsive pivot grip when reversing movement direction
        if (hasMoveInput) {
          const curSpeed = Math.hypot(this.velocity.x, this.velocity.z);
          if (curSpeed > 0.5) {
            const alignment = (this.velocity.x * wishX + this.velocity.z * wishZ) / curSpeed;
            if (alignment < -0.15) {
              rate *= 1.45;
            }
          }
        }
      } else {
        const airAccel = cfg.airAcceleration ?? cfg.acceleration * cfg.airControl;
        const airDecel = cfg.airDeceleration ?? cfg.deceleration * cfg.airControl * 0.6;
        rate = hasMoveInput ? airAccel : airDecel;
      }

      if (!hasMoveInput) {
        const stopAlpha = 1 - Math.exp(-rate * 0.45 * safeDt);
        this.velocity.x += (targetVx - this.velocity.x) * stopAlpha;
        this.velocity.z += (targetVz - this.velocity.z) * stopAlpha;
        if (Math.hypot(this.velocity.x, this.velocity.z) < 0.03) {
          this.velocity.x = 0;
          this.velocity.z = 0;
        }
      } else {
        const accelAlpha = 1 - Math.exp(-rate * 0.38 * safeDt);
        this.velocity.x += (targetVx - this.velocity.x) * accelAlpha;
        this.velocity.z += (targetVz - this.velocity.z) * accelAlpha;
        if (Math.hypot(targetVx - this.velocity.x, targetVz - this.velocity.z) < 0.005) {
          this.velocity.x = targetVx;
          this.velocity.z = targetVz;
        }
      }
    }

    // 5. Jump impulse (supports Coyote Time & Jump Buffering) + Gravity
    let jumpedThisStep = false;
    const canCoyoteJump = this.grounded || this.coyoteTimer > 0;
    if (this.jumpBufferTimer > 0 && canCoyoteJump && !isDashing) {
      this.velocity.y = cfg.jumpVelocity;
      this.grounded = false;
      this.coyoteTimer = 0;
      this.jumpBufferTimer = 0;
      jumpedThisStep = true;
    }

    const gravityScale = isDashing && !this.grounded ? 0.35 : 1.0;
    this.velocity.y -= cfg.gravity * gravityScale * safeDt;

    // 6. Integrate position (with optional steep cliff & deep-water guards for OpenWorldScene)
    const prevX = this.position.x;
    const prevZ = this.position.z;
    let nextX = prevX + this.velocity.x * safeDt;
    let nextZ = prevZ + this.velocity.z * safeDt;

    if (
      (Number.isFinite(this.maxClimbSlope) || Number.isFinite(this.minWalkableHeight)) &&
      (nextX !== prevX || nextZ !== prevZ)
    ) {
      const prevGround = this.terrainSampler(prevX, prevZ);
      const stepDist = Math.hypot(nextX - prevX, nextZ - prevZ);
      const nextGround = this.terrainSampler(nextX, nextZ);

      const hitsDeepWater =
        nextGround < this.minWalkableHeight && nextGround < prevGround;
      const climbsTooSteep =
        this.grounded &&
        stepDist > 0.0001 &&
        (nextGround - prevGround) / stepDist > this.maxClimbSlope;

      if (hitsDeepWater || climbsTooSteep) {
        const testGroundX = this.terrainSampler(nextX, prevZ);
        const testGroundZ = this.terrainSampler(prevX, nextZ);
        const canSlideX =
          !(testGroundX < this.minWalkableHeight && testGroundX < prevGround) &&
          (!this.grounded ||
            Math.abs(nextX - prevX) < 0.0001 ||
            (testGroundX - prevGround) / Math.abs(nextX - prevX) <= this.maxClimbSlope);
        const canSlideZ =
          !(testGroundZ < this.minWalkableHeight && testGroundZ < prevGround) &&
          (!this.grounded ||
            Math.abs(nextZ - prevZ) < 0.0001 ||
            (testGroundZ - prevGround) / Math.abs(nextZ - prevZ) <= this.maxClimbSlope);

        if (canSlideX && !canSlideZ) {
          nextZ = prevZ;
          this.velocity.z = 0;
        } else if (canSlideZ && !canSlideX) {
          nextX = prevX;
          this.velocity.x = 0;
        } else {
          nextX = prevX;
          nextZ = prevZ;
          this.velocity.x = 0;
          this.velocity.z = 0;
        }
      }
    }

    this.position.x = nextX;
    this.position.y += this.velocity.y * safeDt;
    this.position.z = nextZ;

    // 7. Resolve cylindrical world collisions (trees, rocks, walls, buildings)
    const pRadius = cfg.playerRadius;
    const activeObstacles = this.obstaclesProvider
      ? this.obstaclesProvider(this.position.x, this.position.z)
      : this.obstacles;
    for (let i = 0; i < activeObstacles.length; i++) {
      const obs = activeObstacles[i];
      const dx = this.position.x - obs.x;
      const dz = this.position.z - obs.z;
      const minDist = pRadius + obs.radius;
      const distSq = dx * dx + dz * dz;
      if (distSq < minDist * minDist) {
        const dist = Math.sqrt(distSq);
        const nx = dist > 0.0001 ? dx / dist : 1;
        const nz = dist > 0.0001 ? dz / dist : 0;
        const push = minDist - dist;
        this.position.x += nx * push;
        this.position.z += nz * push;

        const vn = this.velocity.x * nx + this.velocity.z * nz;
        if (vn < 0) {
          this.velocity.x -= vn * nx;
          this.velocity.z -= vn * nz;
        }
      }
    }

    // 7b. Ensure obstacle push-out cannot shove the player into deep ocean water
    if (Number.isFinite(this.minWalkableHeight)) {
      const postObsGround = this.terrainSampler(this.position.x, this.position.z);
      const prevGround = this.terrainSampler(prevX, prevZ);
      if (postObsGround < this.minWalkableHeight && postObsGround < prevGround) {
        this.position.x = prevX;
        this.position.z = prevZ;
        this.velocity.x = 0;
        this.velocity.z = 0;
      }
    }

    // 8. Soft non-teleporting containment fallback at finite world boundary
    if (this.worldBounds) {
      const minX = this.worldBounds.minX + pRadius;
      const maxX = this.worldBounds.maxX - pRadius;
      const minZ = this.worldBounds.minZ + pRadius;
      const maxZ = this.worldBounds.maxZ - pRadius;
      if (this.position.x < minX) {
        this.position.x = minX;
        if (this.velocity.x < 0) this.velocity.x = 0;
      } else if (this.position.x > maxX) {
        this.position.x = maxX;
        if (this.velocity.x > 0) this.velocity.x = 0;
      }
      if (this.position.z < minZ) {
        this.position.z = minZ;
        if (this.velocity.z < 0) this.velocity.z = 0;
      } else if (this.position.z > maxZ) {
        this.position.z = maxZ;
        if (this.velocity.z > 0) this.velocity.z = 0;
      }
    } else if (!this.infiniteWorld) {
      const limit = cfg.worldHalfExtent - pRadius;
      if (this.position.x < -limit) {
        this.position.x = -limit;
        if (this.velocity.x < 0) this.velocity.x = 0;
      } else if (this.position.x > limit) {
        this.position.x = limit;
        if (this.velocity.x > 0) this.velocity.x = 0;
      }
      if (this.position.z < -limit) {
        this.position.z = -limit;
        if (this.velocity.z < 0) this.velocity.z = 0;
      } else if (this.position.z > limit) {
        this.position.z = limit;
        if (this.velocity.z > 0) this.velocity.z = 0;
      }
    }

    // 9. Ground contact resolution & landing impact detection
    const preContactVy = this.velocity.y;
    const groundY = this.terrainSampler(this.position.x, this.position.z);
    let landedThisStep = false;
    let landingImpactSpeed = 0;

    // Gentle slope stick when walking downhill while grounded (avoids micro-hopping on hills)
    const snapTolerance = wasGrounded && !jumpedThisStep && this.velocity.y <= 0 ? 0.16 : 0.015;
    if (this.position.y <= groundY + snapTolerance && this.velocity.y <= 0) {
      if (!wasGrounded) {
        landedThisStep = true;
        landingImpactSpeed = Math.abs(preContactVy);
      }
      this.position.y = groundY;
      this.velocity.y = 0;
      this.grounded = true;
    } else if (this.position.y > groundY + 0.06) {
      this.grounded = false;
    }

    // 10. Adaptive smooth shortest-arc yaw rotation + lateral banking on tight turns
    const horizontalSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    if (!isDashing && hasMoveInput && horizontalSpeed > 0.12) {
      const desiredYaw = Math.atan2(wishX, wishZ);
      const diff = normalizeAngle(desiredYaw - this.yaw);
      // Faster snap when accelerating from low speed or executing sharp 180 pivots
      const adaptiveTurn =
        cfg.turnSpeed * (horizontalSpeed < 2.2 ? 1.35 : 1.0) * (this.grounded ? 1.0 : 0.55);
      const turnAlpha = 1 - Math.exp(-adaptiveTurn * safeDt);
      this.yaw = normalizeAngle(this.yaw + diff * turnAlpha);
    }

    const yawDelta = normalizeAngle(this.yaw - prevYaw);
    const turnRate = clamp(safeDt > 0.0001 ? yawDelta / safeDt : 0, -12, 12);
    const speedRatio = clamp(horizontalSpeed / Math.max(1, cfg.runSpeed), 0, 1.25);
    const targetBank =
      this.grounded && !isDashing
        ? clamp(-turnRate * 0.055 * speedRatio, -maxBank, maxBank)
        : 0;
    const bankAlpha = 1 - Math.exp(-11.0 * safeDt);
    this.bankAngle += (targetBank - this.bankAngle) * bankAlpha;

    // 11. Subtle terrain slope alignment (pitch & roll sampled along player local axes)
    let targetPitch = 0;
    let targetRoll = 0;
    if (this.grounded) {
      const sampleOffset = 0.45;
      const fx = Math.sin(this.yaw) * sampleOffset;
      const fz = Math.cos(this.yaw) * sampleOffset;
      const rx = Math.cos(this.yaw) * sampleOffset;
      const rz = -Math.sin(this.yaw) * sampleOffset;

      const hFwd = this.terrainSampler(this.position.x + fx, this.position.z + fz);
      const hBack = this.terrainSampler(this.position.x - fx, this.position.z - fz);
      const hRight = this.terrainSampler(this.position.x + rx, this.position.z + rz);
      const hLeft = this.terrainSampler(this.position.x - rx, this.position.z - rz);

      // Uphill tilts slightly back (-X in local forward +Z), downhill tilts forward (+X)
      targetPitch = clamp(
        -Math.atan2(hFwd - hBack, sampleOffset * 2) * 0.55,
        -maxSlopeAlign,
        maxSlopeAlign
      );
      targetRoll = clamp(
        Math.atan2(hRight - hLeft, sampleOffset * 2) * 0.45,
        -maxSlopeAlign,
        maxSlopeAlign
      );
    }
    const slopeAlpha = 1 - Math.exp(-10.0 * safeDt);
    this.slopePitch += (targetPitch - this.slopePitch) * slopeAlpha;
    this.slopeRoll += (targetRoll - this.slopeRoll) * slopeAlpha;

    const finalWaterDepth = Number.isFinite(this.waterLevel)
      ? Math.max(0, this.waterLevel - groundY)
      : 0;

    this.stepResult.horizontalSpeed = horizontalSpeed;
    this.stepResult.verticalVelocity = this.velocity.y;
    this.stepResult.grounded = this.grounded;
    this.stepResult.isSprinting = isSprinting && horizontalSpeed > 0.2;
    this.stepResult.jumpedThisStep = jumpedThisStep;
    this.stepResult.dashedThisStep = dashedThisStep;
    this.stepResult.isDashing = isDashing;
    this.stepResult.dashCooldownRemaining = this.dashCooldownTimer;
    this.stepResult.dashCooldownRatio = this.getDashCooldownRatio();
    this.stepResult.landedThisStep = landedThisStep;
    this.stepResult.landingImpactSpeed = landingImpactSpeed;
    this.stepResult.bankAngle = this.bankAngle;
    this.stepResult.slopePitch = this.slopePitch;
    this.stepResult.slopeRoll = this.slopeRoll;
    this.stepResult.dashDirX = this.dashDirX;
    this.stepResult.dashDirZ = this.dashDirZ;
    this.stepResult.waterDepth = finalWaterDepth;
    this.stepResult.isInShallowWater =
      finalWaterDepth > 0 && finalWaterDepth <= this.maxShallowWaterDepth;
    return this.stepResult;
  }
}
