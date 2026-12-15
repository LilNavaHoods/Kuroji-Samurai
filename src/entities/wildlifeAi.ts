import { OPEN_WORLD_WATER_LEVEL } from '../world/TerrainHeightfield';

export type WildlifeSpecies = 'deer' | 'fox' | 'crow' | 'firefly' | 'koi';
export type WildlifeAiState =
  | 'graze'
  | 'wander'
  | 'alert'
  | 'flee'
  | 'perch'
  | 'circle_fly'
  | 'swim_glow';

export interface WildlifeStimulus {
  playerX: number;
  playerY: number;
  playerZ: number;
  playerSprinting: boolean;
  playerSpeed: number;
  abilityPulseActive: boolean;
}

export interface WildlifeSoundCue {
  species: 'deer' | 'fox' | 'crow';
  x: number;
  y: number;
  z: number;
}

export interface WildlifeEntityState {
  id: string;
  species: WildlifeSpecies;
  state: WildlifeAiState;
  x: number;
  y: number;
  z: number;
  yaw: number;
  vx: number;
  vz: number;
  homeX: number;
  homeZ: number;
  baseAltitude: number;
  stateTimer: number;
  animPhase: number;
  soundCooldown: number;
}

function normalizeAngle(rad: number): number {
  let a = rad;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/**
 * Pure, unit-testable AI step for Deer (`graze` -> `alert` -> `flee`),
 * Spirit Fox (`wander` -> `alert` -> trot near shrines/ruins), and
 * Nocturnal Crow (`perch` -> startled `circle_fly`).
 * Returns `true` when an audio cue should trigger.
 */
export function stepWildlifeEntityAi(
  entity: WildlifeEntityState,
  stimulus: WildlifeStimulus,
  dt: number,
  sampleHeight: (x: number, z: number) => number,
  isWaterAt: (x: number, z: number) => boolean
): boolean {
  const safeDt = Math.max(0, Math.min(dt, 0.05));
  entity.soundCooldown = Math.max(0, entity.soundCooldown - safeDt);
  const dx = entity.x - stimulus.playerX;
  const dz = entity.z - stimulus.playerZ;
  const distToPlayer = Math.hypot(dx, dz);
  let emitSound = false;

  if (entity.species === 'deer') {
    const panicDist = stimulus.abilityPulseActive ? 14.0 : stimulus.playerSprinting ? 10.5 : 4.2;
    const alertDist = 11.5;

    if (distToPlayer < panicDist) {
      if (entity.state !== 'flee' && entity.soundCooldown <= 0) {
        emitSound = true;
        entity.soundCooldown = 3.2;
      }
      entity.state = 'flee';
      entity.stateTimer = 3.2;
      const len = Math.max(0.001, distToPlayer);
      entity.vx = (dx / len) * 6.4;
      entity.vz = (dz / len) * 6.4;
    } else if (entity.state === 'flee') {
      entity.stateTimer -= safeDt;
      if (entity.stateTimer <= 0 && distToPlayer > 13.0) {
        entity.state = 'alert';
        entity.stateTimer = 2.0;
        entity.vx = 0;
        entity.vz = 0;
      }
    } else if (distToPlayer < alertDist) {
      entity.state = 'alert';
      entity.vx = 0;
      entity.vz = 0;
      const lookYaw = Math.atan2(-dx, -dz);
      entity.yaw = normalizeAngle(
        entity.yaw + normalizeAngle(lookYaw - entity.yaw) * Math.min(1, safeDt * 5.0)
      );
    } else {
      entity.stateTimer -= safeDt;
      if (entity.stateTimer <= 0) {
        if (entity.state === 'graze') {
          entity.state = 'wander';
          entity.stateTimer = 3.5;
          const angle = entity.animPhase * 1.7;
          entity.vx = Math.cos(angle) * 1.15;
          entity.vz = Math.sin(angle) * 1.15;
        } else {
          entity.state = 'graze';
          entity.stateTimer = 4.5;
          entity.vx = 0;
          entity.vz = 0;
        }
      }
    }

    if (entity.state === 'flee' || entity.state === 'wander') {
      const nextX = entity.x + entity.vx * safeDt;
      const nextZ = entity.z + entity.vz * safeDt;
      if (!isWaterAt(nextX, nextZ)) {
        entity.x = nextX;
        entity.z = nextZ;
        const desiredYaw = Math.atan2(entity.vx, entity.vz);
        entity.yaw = normalizeAngle(
          entity.yaw + normalizeAngle(desiredYaw - entity.yaw) * Math.min(1, safeDt * 7.0)
        );
      } else {
        const tmp = entity.vx;
        entity.vx = -entity.vz;
        entity.vz = tmp;
      }
    }

    entity.y = sampleHeight(entity.x, entity.z);
    entity.animPhase +=
      safeDt * (entity.state === 'flee' ? 14.0 : entity.state === 'wander' ? 5.5 : 1.6);
    return emitSound;
  }

  if (entity.species === 'fox') {
    if (distToPlayer < 4.0 && (stimulus.playerSprinting || stimulus.abilityPulseActive)) {
      if (entity.state !== 'flee' && entity.soundCooldown <= 0) {
        emitSound = true;
        entity.soundCooldown = 4.0;
      }
      entity.state = 'flee';
      entity.stateTimer = 2.6;
      const len = Math.max(0.001, distToPlayer);
      entity.vx = (dx / len) * 5.2;
      entity.vz = (dz / len) * 5.2;
    } else if (entity.state === 'flee') {
      entity.stateTimer -= safeDt;
      if (entity.stateTimer <= 0) {
        entity.state = 'alert';
        entity.stateTimer = 2.5;
        entity.vx = 0;
        entity.vz = 0;
      }
    } else if (distToPlayer < 10.0 && distToPlayer >= 4.0) {
      if (entity.state !== 'alert' && entity.soundCooldown <= 0) {
        emitSound = true;
        entity.soundCooldown = 6.5;
      }
      entity.state = 'alert';
      const lookYaw = Math.atan2(-dx, -dz);
      entity.yaw = normalizeAngle(
        entity.yaw + normalizeAngle(lookYaw - entity.yaw) * Math.min(1, safeDt * 5.5)
      );
      entity.vx = 0;
      entity.vz = 0;
    } else {
      entity.state = 'wander';
      entity.animPhase += safeDt * 0.55;
      const orbitX = entity.homeX + Math.cos(entity.animPhase) * 4.5;
      const orbitZ = entity.homeZ + Math.sin(entity.animPhase) * 4.5;
      const odx = orbitX - entity.x;
      const odz = orbitZ - entity.z;
      const olen = Math.hypot(odx, odz);
      if (olen > 0.1) {
        entity.vx = (odx / olen) * 2.1;
        entity.vz = (odz / olen) * 2.1;
      }
    }

    if (entity.state === 'flee' || entity.state === 'wander') {
      const nextX = entity.x + entity.vx * safeDt;
      const nextZ = entity.z + entity.vz * safeDt;
      if (!isWaterAt(nextX, nextZ)) {
        entity.x = nextX;
        entity.z = nextZ;
        const desiredYaw = Math.atan2(entity.vx, entity.vz);
        entity.yaw = normalizeAngle(
          entity.yaw + normalizeAngle(desiredYaw - entity.yaw) * Math.min(1, safeDt * 6.5)
        );
      }
    }

    entity.y = sampleHeight(entity.x, entity.z);
    if (entity.state !== 'wander') {
      entity.animPhase += safeDt * (entity.state === 'flee' ? 12.0 : 2.5);
    }
    return emitSound;
  }

  if (entity.species === 'crow') {
    const startleDist = stimulus.playerSprinting || stimulus.abilityPulseActive ? 11.5 : 6.2;
    if (entity.state === 'perch' && distToPlayer < startleDist) {
      entity.state = 'circle_fly';
      entity.stateTimer = 8.0;
      if (entity.soundCooldown <= 0) {
        emitSound = true;
        entity.soundCooldown = 5.0;
      }
    }

    if (entity.state === 'circle_fly') {
      entity.animPhase += safeDt * 1.15;
      const orbitR = 6.5;
      const prevX = entity.x;
      const prevZ = entity.z;
      entity.x = entity.homeX + Math.cos(entity.animPhase * 0.72) * orbitR;
      entity.z = entity.homeZ + Math.sin(entity.animPhase * 0.72) * orbitR;
      const groundY = sampleHeight(entity.x, entity.z);
      entity.y = Math.max(
        groundY + 5.2,
        entity.baseAltitude + Math.sin(entity.animPhase * 1.3) * 0.9
      );
      entity.yaw = Math.atan2(entity.x - prevX, entity.z - prevZ);
      entity.stateTimer -= safeDt;
      if (entity.stateTimer <= 0 && distToPlayer > 14.0) {
        entity.state = 'perch';
      }
    } else {
      const groundY = sampleHeight(entity.homeX, entity.homeZ);
      entity.x = entity.homeX;
      entity.z = entity.homeZ;
      entity.y = groundY + 3.4;
      entity.animPhase += safeDt * 1.5;
    }
    return emitSound;
  }

  // Firefly / Koi
  entity.animPhase += safeDt * (entity.species === 'firefly' ? 1.8 : 0.9);
  const r = entity.species === 'firefly' ? 2.4 : 3.2;
  entity.x = entity.homeX + Math.cos(entity.animPhase * 0.85) * r;
  entity.z = entity.homeZ + Math.sin(entity.animPhase * 1.15) * r;
  if (entity.species === 'koi') {
    entity.y = OPEN_WORLD_WATER_LEVEL - 0.06;
  } else {
    const gy = sampleHeight(entity.x, entity.z);
    entity.y = Math.max(gy, OPEN_WORLD_WATER_LEVEL) + 0.65 + Math.sin(entity.animPhase * 2.1) * 0.35;
  }
  return false;
}
