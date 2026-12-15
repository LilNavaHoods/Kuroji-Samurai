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

export const GAME_CONFIG = {
  defaultScene: 'test' as SceneId,
  player: {
    walkSpeed: 4.8,
    runSpeed: 8.2,
    acceleration: 24.0,
    deceleration: 20.0,
    airControl: 0.42,
    airAcceleration: 10.0,
    airDeceleration: 4.5,
    jumpVelocity: 7.5,
    gravity: 21.5,
    turnSpeed: 12.0,
    playerRadius: 0.48,
    worldHalfExtent: 28.0,
    coyoteTime: 0.12,
    jumpBufferTime: 0.12,
    dashSpeed: 16.5,
    dashDuration: 0.2,
    dashCooldown: 0.85,
    maxBankAngle: 0.24,
    maxSlopeAlign: 0.28,
  } satisfies PlayerMovementConfig,
  camera: {
    distance: 6.1,
    minDistance: 3.2,
    maxDistance: 14.5,
    heightOffset: 1.85,
    lookAtHeightOffset: 1.48,
    minPitch: -0.22,
    maxPitch: 0.92,
    mouseSensitivity: 0.0028,
    positionDamping: 11.5,
    targetDamping: 14.5,
    collisionPadding: 0.48,
    groundClearance: 0.82,
    baseFov: 44,
    runFovBoost: 4.5,
    dashFovBoost: 6.5,
    lookAheadDistance: 0.95,
    terrainRaySamples: 8,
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
    grassCount: 3400,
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
