export type SceneId = 'test' | 'survival' | 'openworld';

export interface PlayerMovementConfig {
  walkSpeed: number;
  runSpeed: number;
  acceleration: number;
  deceleration: number;
  airControl: number;
  airAcceleration?: number;
  airDeceleration?: number;
  jumpVelocity: number;
  gravity: number;
  turnSpeed: number;
  playerRadius: number;
  worldHalfExtent: number;
  coyoteTime?: number;
  jumpBufferTime?: number;
  dashSpeed?: number;
  dashDuration?: number;
  dashCooldown?: number;
  maxBankAngle?: number;
  maxSlopeAlign?: number;
}

export interface ThirdPersonCameraConfig {
  distance: number;
  minDistance: number;
  maxDistance: number;
  heightOffset: number;
  lookAtHeightOffset: number;
  minPitch: number;
  maxPitch: number;
  mouseSensitivity: number;
  positionDamping: number;
  targetDamping: number;
  collisionPadding: number;
  groundClearance: number;
  baseFov?: number;
  runFovBoost?: number;
  dashFovBoost?: number;
  lookAheadDistance?: number;
  terrainRaySamples?: number;
  isometricLocked?: boolean;
  fixedYaw?: number;
  fixedPitch?: number;
}

export interface SurvivalVitalsConfig {
  initialHealth: number;
  initialHunger: number;
  initialStamina: number;
  initialEnergy: number;
  hungerDecayPerSecond: number;
  staminaRunDrainPerSecond: number;
  staminaJumpCost: number;
  staminaDashCost?: number;
  staminaRecoveryPerSecond: number;
  staminaRecoveryDelay: number;
  starvationHealthDrainPerSecond: number;
  energyRecoveryPerSecond: number;
  lowStaminaLockThreshold: number;
  cautionThreshold: number;
  criticalThreshold: number;
}

export interface SurvivalForestConfig {
  seed: number;
  terrainSize: number;
  terrainSegments: number;
  grassCount: number;
  treeCount: number;
  rockCount: number;
  fogHex: number;
  fogDensity: number;
  sanctuaryRadius: number;
}

export const ISOMETRIC_YAW_CLASSIC = Math.PI * 0.25;
export const ISOMETRIC_PITCH_CLASSIC = Math.atan(Math.SQRT1_2);
export const ISOMETRIC_PITCH_HIGH = 0.74;

export const GAME_CONFIG = {
  defaultScene: 'test' as SceneId,
  player: {
    walkSpeed: 5.2,
    runSpeed: 8.8,
    acceleration: 28.0,
    deceleration: 24.0,
    airControl: 0.42,
    airAcceleration: 10.0,
    airDeceleration: 4.5,
    jumpVelocity: 7.5,
    gravity: 21.5,
    turnSpeed: 15.0,
    playerRadius: 0.48,
    worldHalfExtent: 28.0,
    coyoteTime: 0.12,
    jumpBufferTime: 0.12,
    dashSpeed: 16.5,
    dashDuration: 0.2,
    dashCooldown: 0.85,
    maxBankAngle: 0.20,
    maxSlopeAlign: 0.28,
  } satisfies PlayerMovementConfig,
  camera: {
    distance: 15.0,
    minDistance: 9.5,
    maxDistance: 22.0,
    heightOffset: 1.25,
    lookAtHeightOffset: 1.15,
    minPitch: 0.68,
    maxPitch: 0.68,
    mouseSensitivity: 0.0,
    positionDamping: 9.5,
    targetDamping: 12.0,
    collisionPadding: 0.45,
    groundClearance: 1.2,
    baseFov: 26,
    runFovBoost: 1.6,
    dashFovBoost: 2.8,
    lookAheadDistance: 2.2,
    terrainRaySamples: 6,
    isometricLocked: true,
    fixedYaw: Math.PI * 0.25,
    fixedPitch: 0.68,
  } satisfies ThirdPersonCameraConfig,
  survival: {
    initialHealth: 100,
    initialHunger: 100,
    initialStamina: 100,
    initialEnergy: 100,
    hungerDecayPerSecond: 0.42,
    staminaRunDrainPerSecond: 18.0,
    staminaJumpCost: 14.0,
    staminaDashCost: 18.0,
    staminaRecoveryPerSecond: 15.5,
    staminaRecoveryDelay: 0.6,
    starvationHealthDrainPerSecond: 2.8,
    energyRecoveryPerSecond: 1.8,
    lowStaminaLockThreshold: 8.0,
    cautionThreshold: 40.0,
    criticalThreshold: 20.0,
  } satisfies SurvivalVitalsConfig,
  forest: {
    seed: 202604,
    terrainSize: 64,
    terrainSegments: 64,
    grassCount: 5200,
    treeCount: 38,
    rockCount: 44,
    fogHex: 0x060E18,
    fogDensity: 0.024,
    sanctuaryRadius: 6.2,
  } satisfies SurvivalForestConfig,
} as const;

/**
 * Resolves the requested experience from a URL query string without relying on window globals.
 * `/` -> 'test' (original diorama preserved by default)
 * `/?scene=survival` -> 'survival' (SurvivalForestScene)
 * `/?scene=openworld` -> 'openworld' (Procedural OpenWorldScene)
 */
export function resolveSceneIdFromSearch(search: string): SceneId {
  if (!search) return GAME_CONFIG.defaultScene;
  const params = new URLSearchParams(search);
  const raw = params.get('scene')?.trim().toLowerCase();
  if (raw === 'survival') return 'survival';
  if (raw === 'openworld' || raw === 'open-world') return 'openworld';
  return 'test';
}

export function resolveWorldSeedFromSearch(search: string, fallback = 'KUROJI-7713'): string {
  if (!search) return fallback;
  const params = new URLSearchParams(search);
  const raw = params.get('seed')?.trim();
  return raw && raw.length > 0 ? raw : fallback;
}
