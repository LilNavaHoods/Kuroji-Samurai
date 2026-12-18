import * as THREE from 'three';
import { PlayerMovementState } from '../core/EventBus';
import { GAME_CONFIG, ThirdPersonCameraConfig } from '../core/GameConfig';
import { CylinderObstacle, TerrainHeightSampler } from '../gameplay/player/PlayerMovement';
import { computeSpellZoomMultiplier } from '../graphics/asciiMath';

export interface CameraUpdateContext {
  velocity?: { x: number; y: number; z: number };
  state?: PlayerMovementState;
}

export interface ThirdPersonCameraOptions {
  obstaclesProvider?: (x: number, z: number) => readonly CylinderObstacle[];
}

// Pre-allocated scratch vectors (zero GC in update loop)
const _desiredTarget = new THREE.Vector3();
const _desiredPos = new THREE.Vector3();
const _rayDir = new THREE.Vector3();
const _shakeOffset = new THREE.Vector3();
const _camRight = new THREE.Vector3();
const _camUp = new THREE.Vector3();
const _camForward = new THREE.Vector3();

/**
 * Critically damped spring integrator for 1D values (exponentially stable, zero overshoot).
 */
function smoothDampScalar(
  current: number,
  target: number,
  velocityRef: { v: number },
  smoothTime: number,
  dt: number
): number {
  const omega = 2.0 / Math.max(0.001, smoothTime);
  const x = omega * dt;
  const exp = 1.0 / (1.0 + x + 0.48 * x * x + 0.235 * x * x * x);
  const change = current - target;
  const temp = (velocityRef.v + omega * change) * dt;
  velocityRef.v = (velocityRef.v - omega * temp) * exp;
  return target + (change + temp) * exp;
}

/**
 * Dedicated Cinematic Third-Person Follow Camera (completely independent of OrbitControls).
 * Features:
 * - Critically damped spring follow on both target and position (zero jitter on slopes)
 * - Velocity-based horizontal look-ahead
 * - Dynamic FOV boost (+4.5° during RUNNING, +6.5° during DASHING)
 * - Multi-sample terrain ray-march + dynamic obstacle collision pullback (never clips hills/structures)
 * - Configurable decaying micro camera shake for finishers, heavy landings, and abilities.
 */
export class ThirdPersonCamera {
  public readonly camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;

  private readonly config: ThirdPersonCameraConfig;
  private readonly terrainSampler: TerrainHeightSampler;
  private readonly obstacles: readonly CylinderObstacle[];
  private obstaclesProvider?: (x: number, z: number) => readonly CylinderObstacle[];
  private readonly isSoftwareGl: boolean;
  private readonly isOrthographic: boolean;
  private aspect: number;
  private lastOrthoHalfH = -1;

  private yaw = 0; // 0 = camera sits at +Z looking toward -Z
  private pitch = 0.32;
  private distance: number;
  private targetDistance: number;
  private currentSafeDistance: number;

  // Smooth +12% combat spell zoom-out state
  private spellZoomElapsed = 0;
  private spellZoomDuration = 0;
  private spellZoomBoost = 0.12;
  private currentSpellZoom = 1.0;

  private readonly currentTarget = new THREE.Vector3();
  private readonly currentPosition = new THREE.Vector3();
  private readonly targetVelX = { v: 0 };
  private readonly targetVelY = { v: 0 };
  private readonly targetVelZ = { v: 0 };
  private readonly posVelX = { v: 0 };
  private readonly posVelY = { v: 0 };
  private readonly posVelZ = { v: 0 };

  private lookAheadX = 0;
  private lookAheadZ = 0;
  private currentFov: number;
  private lastAppliedFov: number;

  // Decaying micro camera shake state
  private shakeIntensity = 0;
  private shakeDuration = 0;
  private shakeRemaining = 0;
  private shakePhase = 0;

  private initialized = false;

  constructor(
    aspect: number,
    terrainSampler: TerrainHeightSampler = () => 0,
    obstacles: readonly CylinderObstacle[] = [],
    isSoftwareGl = false,
    config: Partial<ThirdPersonCameraConfig> = {},
    options: ThirdPersonCameraOptions = {}
  ) {
    this.config = { ...GAME_CONFIG.camera, ...config };
    this.terrainSampler = terrainSampler;
    this.obstacles = obstacles;
    this.obstaclesProvider = options.obstaclesProvider;
    this.isSoftwareGl = isSoftwareGl;
    this.isOrthographic = this.config.orthographic === true;
    this.aspect = Math.max(0.1, aspect);
    const isIsoLocked = this.config.isometricLocked !== false;
    this.yaw = isIsoLocked ? (this.config.fixedYaw ?? Math.PI * 0.25) : 0;
    this.pitch = isIsoLocked ? (this.config.fixedPitch ?? 0.74) : 0.32;
    this.distance = this.config.distance;
    this.targetDistance = this.config.distance;
    this.currentSafeDistance = this.distance;
    this.currentFov = this.config.baseFov ?? 34;
    this.lastAppliedFov = this.currentFov;

    if (this.isOrthographic) {
      const halfH = this.computeOrthoHalfHeight();
      const halfW = halfH * this.aspect;
      this.camera = new THREE.OrthographicCamera(-halfW, halfW, halfH, -halfH, 0.2, 260);
      this.lastOrthoHalfH = halfH;
    } else {
      this.camera = new THREE.PerspectiveCamera(this.currentFov, this.aspect, 0.2, 260);
    }
  }

  private computeOrthoHalfHeight(): number {
    const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(this.currentFov * 0.5));
    return Math.max(2.6, this.currentSafeDistance * tanHalfFov);
  }

  public setObstaclesProvider(
    provider?: (x: number, z: number) => readonly CylinderObstacle[]
  ): void {
    this.obstaclesProvider = provider;
  }

  public getYaw(): number {
    return this.yaw;
  }

  public getPitch(): number {
    return this.pitch;
  }

  public getDistance(): number {
    return this.distance;
  }

  public getActiveDistance(): number {
    return this.currentSafeDistance;
  }

  public getFov(): number {
    return this.currentFov;
  }

  public isIsometricLocked(): boolean {
    return this.config.isometricLocked !== false;
  }

  public setFixedPitch(pitch: number): void {
    const clamped = Math.max(0.55, Math.min(0.88, pitch));
    this.config.fixedPitch = clamped;
    if (this.config.isometricLocked !== false) {
      this.pitch = clamped;
    }
  }

  public setOrientation(yaw: number, pitch: number): void {
    if (this.config.isometricLocked !== false) return;
    this.yaw = yaw;
    this.pitch = Math.max(this.config.minPitch, Math.min(this.config.maxPitch, pitch));
  }

  public applyLookDelta(dx: number, dy: number): void {
    if (this.config.isometricLocked !== false) return;
    if (dx === 0 && dy === 0) return;
    this.yaw -= dx * this.config.mouseSensitivity;
    this.pitch = Math.max(
      this.config.minPitch,
      Math.min(this.config.maxPitch, this.pitch + dy * this.config.mouseSensitivity)
    );
  }

  public applyZoomDelta(wheelDeltaY: number): void {
    if (wheelDeltaY === 0) return;
    this.targetDistance = Math.max(
      this.config.minDistance,
      Math.min(this.config.maxDistance, this.targetDistance + wheelDeltaY * 0.012)
    );
  }

  /**
   * Copies the active camera -> target occlusion ray segment into caller-owned scratch vectors (zero GC).
   */
  public getOcclusionRaySegment(outCamPos: THREE.Vector3, outPlayerPos: THREE.Vector3): void {
    outCamPos.copy(this.currentPosition);
    outPlayerPos.copy(this.currentTarget);
  }

  /**
   * Adds a brief decaying micro camera shake (e.g. attack_3 finisher, heavy landing, [E] ability).
   */
  public addShake(intensity: number, duration = 0.22): void {
    if (intensity <= 0 || duration <= 0) return;
    if (intensity >= this.shakeIntensity * (this.shakeRemaining / Math.max(0.01, this.shakeDuration))) {
      this.shakeIntensity = Math.min(0.45, intensity);
      this.shakeDuration = Math.max(0.06, duration);
      this.shakeRemaining = this.shakeDuration;
    }
  }

  /**
   * Triggers a smooth temporary +12% combat zoom-out so monumental spells and enemies remain fully framed.
   */
  public triggerSpellZoom(duration = 1.25, peakBoost = 0.12): void {
    if (duration <= 0) return;
    this.spellZoomElapsed = 0;
    this.spellZoomDuration = Math.max(0.5, duration);
    this.spellZoomBoost = Math.max(0, Math.min(0.28, peakBoost));
  }

  public getSpellZoomMultiplier(): number {
    return this.currentSpellZoom;
  }

  public resetBehindYaw(characterFacingYaw: number): void {
    if (this.config.isometricLocked !== false) {
      this.yaw = this.config.fixedYaw ?? Math.PI * 0.25;
      this.pitch = this.config.fixedPitch ?? 0.74;
      this.targetDistance = this.config.distance;
      this.distance = this.config.distance;
      return;
    }
    this.yaw = characterFacingYaw + Math.PI;
    this.pitch = 0.32;
    this.targetDistance = this.config.distance;
    this.distance = this.config.distance;
  }

  public resize(width: number, height: number): void {
    this.aspect = Math.max(1, width) / Math.max(1, height);
    if (this.camera instanceof THREE.OrthographicCamera) {
      const halfH = this.computeOrthoHalfHeight();
      const halfW = halfH * this.aspect;
      this.camera.left = -halfW;
      this.camera.right = halfW;
      this.camera.top = halfH;
      this.camera.bottom = -halfH;
      this.lastOrthoHalfH = halfH;
      this.camera.updateProjectionMatrix();
    } else {
      this.camera.aspect = this.aspect;
      this.camera.updateProjectionMatrix();
    }
  }

  /**
   * Computes safe unobstructed pullback distance against both cylindrical structures/trees
   * AND rolling open-world terrain ridges along the pivot -> desired camera ray.
   * In ARPG isometric locked mode, returns maxDist directly (no destructive obstacle pullback;
   * occluding roofs/timber/canopies use Bayer 4x4 shader cutout instead, while groundClearance is enforced).
   */
  private computeSafeDistance(
    pivotX: number,
    pivotY: number,
    pivotZ: number,
    dirX: number,
    dirY: number,
    dirZ: number,
    maxDist: number
  ): number {
    if (this.config.isometricLocked !== false) {
      return maxDist;
    }
    let safeDist = maxDist;
    const pad = this.config.collisionPadding;
    const minPullback = Math.max(1.85, this.config.minDistance * 0.62);

    const horizLen = Math.hypot(dirX, dirZ);
    const normHorizX = horizLen > 0.0001 ? dirX / horizLen : 0;
    const normHorizZ = horizLen > 0.0001 ? dirZ / horizLen : 1;

    // 1. Cylindrical structure / building / tree collision along XZ ray
    const activeObstacles = this.obstaclesProvider
      ? this.obstaclesProvider(pivotX + dirX * maxDist * 0.5, pivotZ + dirZ * maxDist * 0.5)
      : this.obstacles;

    const horizMax = maxDist * horizLen;
    for (let i = 0; i < activeObstacles.length; i++) {
      const obs = activeObstacles[i];
      const ocX = obs.x - pivotX;
      const ocZ = obs.z - pivotZ;
      const proj = ocX * normHorizX + ocZ * normHorizZ;
      if (proj <= 0 || proj >= horizMax) continue;

      const perpSq = ocX * ocX + ocZ * ocZ - proj * proj;
      const hitRadius = obs.radius + pad;
      if (perpSq < hitRadius * hitRadius) {
        const hitHoriz = Math.max(0.1, proj - Math.sqrt(hitRadius * hitRadius - perpSq));
        const hitDist = horizLen > 0.05 ? hitHoriz / horizLen : safeDist;
        const clamped = Math.max(minPullback, hitDist);
        if (clamped < safeDist) {
          safeDist = clamped;
        }
      }
    }

    // 2. Multi-sample terrain heightfield ray-march along pivot -> camera segment
    const samples = Math.max(4, this.config.terrainRaySamples ?? 8);
    const clearance = this.config.groundClearance;
    for (let s = 1; s <= samples; s++) {
      const frac = s / samples;
      const sampleDist = safeDist * frac;
      const sx = pivotX + dirX * sampleDist;
      const sy = pivotY + dirY * sampleDist;
      const sz = pivotZ + dirZ * sampleDist;
      const groundAtSample = this.terrainSampler(sx, sz);

      if (sy < groundAtSample + clearance * 0.72) {
        // Pull camera forward just before the terrain crest intercepts the sightline
        const prevDist = safeDist * ((s - 0.35) / samples);
        safeDist = Math.max(minPullback, Math.min(safeDist, prevDist));
        break;
      }
    }

    return safeDist;
  }

  public update(
    dt: number,
    anchorPos: { x: number; y: number; z: number },
    context?: CameraUpdateContext
  ): void {
    const safeDt = Math.max(0.0001, Math.min(dt, 0.05));
    const cfg = this.config;

    // 1. Subtle velocity-based horizontal look-ahead
    const maxLookAhead = cfg.lookAheadDistance ?? 1.15;
    let targetAheadX = 0;
    let targetAheadZ = 0;
    if (context?.velocity) {
      const speed = Math.hypot(context.velocity.x, context.velocity.z);
      if (speed > 0.35) {
        const factor = Math.min(1.0, speed / 9.2) * maxLookAhead;
        targetAheadX = (context.velocity.x / speed) * factor;
        targetAheadZ = (context.velocity.z / speed) * factor;
      }
    }
    const aheadAlpha = 1 - Math.exp(-4.8 * safeDt);
    this.lookAheadX += (targetAheadX - this.lookAheadX) * aheadAlpha;
    this.lookAheadZ += (targetAheadZ - this.lookAheadZ) * aheadAlpha;

    _desiredTarget.set(
      anchorPos.x + this.lookAheadX,
      anchorPos.y + cfg.lookAtHeightOffset,
      anchorPos.z + this.lookAheadZ
    );

    // Smoothly damp scroll-wheel target distance & combat spell +12% zoom-out
    this.distance += (this.targetDistance - this.distance) * (1 - Math.exp(-10.5 * safeDt));

    // 2. Spherical orbit vector behind & above the protagonist (strictly locked yaw + zoom-coupled pitch in ARPG isometric mode)
    const isIsoLocked = cfg.isometricLocked !== false;
    if (isIsoLocked) {
      this.yaw = cfg.fixedYaw ?? Math.PI * 0.25;
      const zoomT = THREE.MathUtils.clamp(
        (this.distance - this.config.minDistance) /
          Math.max(0.01, this.config.maxDistance - this.config.minDistance),
        0,
        1
      );
      const dynamicIsoPitch = THREE.MathUtils.lerp(cfg.minPitch, cfg.maxPitch, zoomT);
      this.pitch = THREE.MathUtils.lerp(this.pitch, dynamicIsoPitch, 1 - Math.exp(-8.0 * safeDt));
    }
    const cosPitch = Math.cos(this.pitch);
    const sinPitch = Math.sin(this.pitch);
    const dirX = Math.sin(this.yaw) * cosPitch;
    const dirY = sinPitch;
    const dirZ = Math.cos(this.yaw) * cosPitch;

    if (this.spellZoomDuration > 0) {
      this.spellZoomElapsed += safeDt;
      this.currentSpellZoom = computeSpellZoomMultiplier(
        this.spellZoomElapsed,
        this.spellZoomDuration,
        this.spellZoomBoost
      );
      if (this.spellZoomElapsed >= this.spellZoomDuration) {
        this.spellZoomDuration = 0;
        this.currentSpellZoom = 1.0;
      }
    } else {
      this.currentSpellZoom = 1.0;
    }

    const desiredCombatDist = Math.min(
      this.config.maxDistance * 1.15,
      this.distance * this.currentSpellZoom
    );
    const pivotY = anchorPos.y + cfg.heightOffset;
    const targetSafeDist = this.computeSafeDistance(
      anchorPos.x,
      pivotY,
      anchorPos.z,
      dirX,
      dirY,
      dirZ,
      desiredCombatDist
    );

    // Pull in rapidly when hitting terrain/walls, ease back out smoothly when clear
    const distRate = targetSafeDist < this.currentSafeDistance ? 22.0 : 7.5;
    this.currentSafeDistance +=
      (targetSafeDist - this.currentSafeDistance) * (1 - Math.exp(-distRate * safeDt));

    const eyeDistance = this.isOrthographic
      ? Math.max(64.0, this.currentSafeDistance * 2.1)
      : this.currentSafeDistance;
    _rayDir.set(dirX, dirY, dirZ).multiplyScalar(eyeDistance);
    const posAheadWeight = isIsoLocked ? 1.0 : 0.45;
    _desiredPos.set(
      anchorPos.x + this.lookAheadX * posAheadWeight + _rayDir.x,
      pivotY + _rayDir.y,
      anchorPos.z + this.lookAheadZ * posAheadWeight + _rayDir.z
    );

    // Final terrain ground clearance guard at the camera's exact XZ coordinate
    const groundAtCam = this.terrainSampler(_desiredPos.x, _desiredPos.z);
    const minCamY = groundAtCam + cfg.groundClearance;
    if (_desiredPos.y < minCamY) {
      _desiredPos.y = minCamY;
    }

    // 3. Critically damped spring follow
    if (!this.initialized || this.isSoftwareGl) {
      this.currentTarget.copy(_desiredTarget);
      this.currentPosition.copy(_desiredPos);
      this.targetVelX.v = 0;
      this.targetVelY.v = 0;
      this.targetVelZ.v = 0;
      this.posVelX.v = 0;
      this.posVelY.v = 0;
      this.posVelZ.v = 0;
      this.initialized = true;
    } else {
      const targetSmoothTime = 1.35 / Math.max(1.0, cfg.targetDamping);
      const posSmoothTime = 1.45 / Math.max(1.0, cfg.positionDamping);

      this.currentTarget.x = smoothDampScalar(
        this.currentTarget.x,
        _desiredTarget.x,
        this.targetVelX,
        targetSmoothTime,
        safeDt
      );
      this.currentTarget.y = smoothDampScalar(
        this.currentTarget.y,
        _desiredTarget.y,
        this.targetVelY,
        targetSmoothTime,
        safeDt
      );
      this.currentTarget.z = smoothDampScalar(
        this.currentTarget.z,
        _desiredTarget.z,
        this.targetVelZ,
        targetSmoothTime,
        safeDt
      );

      this.currentPosition.x = smoothDampScalar(
        this.currentPosition.x,
        _desiredPos.x,
        this.posVelX,
        posSmoothTime,
        safeDt
      );
      this.currentPosition.y = smoothDampScalar(
        this.currentPosition.y,
        _desiredPos.y,
        this.posVelY,
        posSmoothTime,
        safeDt
      );
      this.currentPosition.z = smoothDampScalar(
        this.currentPosition.z,
        _desiredPos.z,
        this.posVelZ,
        posSmoothTime,
        safeDt
      );

      // Enforce hard ground clearance even after spring smoothing
      const smoothedGround = this.terrainSampler(this.currentPosition.x, this.currentPosition.z);
      const smoothedMinY = smoothedGround + cfg.groundClearance * 0.88;
      if (this.currentPosition.y < smoothedMinY) {
        this.currentPosition.y = smoothedMinY;
      }
    }

    // 4. Dynamic FOV / Orthographic zoom frustum
    const baseFov = cfg.baseFov ?? 48;
    const state = context?.state;
    let targetFov = baseFov;
    if (state === 'DASHING') {
      targetFov = baseFov + (cfg.dashFovBoost ?? 6.5);
    } else if (state === 'RUNNING') {
      targetFov = baseFov + (cfg.runFovBoost ?? 4.5);
    } else if (state === 'ATTACK_3') {
      targetFov = baseFov + 2.2;
    }
    const fovLambda = targetFov > this.currentFov ? 9.5 : 5.5;
    this.currentFov += (targetFov - this.currentFov) * (1 - Math.exp(-fovLambda * safeDt));
    if (this.camera instanceof THREE.OrthographicCamera) {
      const halfH = this.computeOrthoHalfHeight();
      if (Math.abs(halfH - this.lastOrthoHalfH) > 0.004) {
        const halfW = halfH * this.aspect;
        this.camera.left = -halfW;
        this.camera.right = halfW;
        this.camera.top = halfH;
        this.camera.bottom = -halfH;
        this.camera.updateProjectionMatrix();
        this.lastOrthoHalfH = halfH;
        this.lastAppliedFov = this.currentFov;
      }
    } else if (Math.abs(this.currentFov - this.lastAppliedFov) > 0.025) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
      this.lastAppliedFov = this.currentFov;
    }

    // 5. Micro camera shake offset in camera local right/up axes (zero allocations)
    _shakeOffset.set(0, 0, 0);
    if (this.shakeRemaining > 0) {
      this.shakeRemaining = Math.max(0, this.shakeRemaining - safeDt);
      this.shakePhase += safeDt * 58.0;
      const decay = this.shakeRemaining / Math.max(0.01, this.shakeDuration);
      const amp = this.shakeIntensity * decay * decay;

      _camForward.subVectors(this.currentTarget, this.currentPosition).normalize();
      _camRight.crossVectors(_camForward, THREE.Object3D.DEFAULT_UP).normalize();
      _camUp.crossVectors(_camRight, _camForward).normalize();

      const sx = Math.sin(this.shakePhase * 1.13) * amp;
      const sy = Math.cos(this.shakePhase * 1.71) * amp * 0.85;
      _shakeOffset
        .addScaledVector(_camRight, sx)
        .addScaledVector(_camUp, sy);
    }

    this.camera.position.copy(this.currentPosition).add(_shakeOffset);
    this.camera.lookAt(this.currentTarget);
  }
}
