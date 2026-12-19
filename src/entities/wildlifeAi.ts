import type { BiomeId } from '../world/BiomeSystem';
import { OPEN_WORLD_WATER_LEVEL } from '../world/TerrainHeightfield';

export type WildlifeSpecies =
  | 'deer'
  | 'fox'
  | 'crow'
  | 'firefly'
  | 'koi'
  | 'hare'
  | 'boar'
  | 'heron'
  | 'lizard'
  | 'seabird';

export type WildlifeAiState =
  | 'graze'
  | 'wander'
  | 'alert'
  | 'flee'
  | 'perch'
  | 'circle_fly'
  | 'swim_glow'
  | 'rest'
  | 'drink'
  | 'return_home';

export interface WildlifeStimulus {
  playerX: number;
  playerY: number;
  playerZ: number;
  playerSprinting: boolean;
  playerSpeed: number;
  abilityPulseActive: boolean;
  hour24?: number;
  isStorming?: boolean;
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
  biomeVariant?: string;
  domestic?: boolean;
}

/**
 * Canonical Module 6 habitat map enforcing biome-coherent fauna distribution.
 */
export const BIOME_WILDLIFE_HABITATS: Readonly<Record<BiomeId, readonly WildlifeSpecies[]>> = {
  snowy_highlands: ['hare', 'deer', 'fox', 'crow'],
  shadow_forest: ['deer', 'boar', 'fox', 'crow', 'hare', 'firefly', 'koi'],
  moonlit_plains: ['deer', 'hare', 'fox', 'crow', 'firefly'],
  savanna: ['deer', 'boar', 'lizard', 'fox', 'crow'],
  desert: ['lizard', 'fox', 'crow'],
  misty_wetlands: ['heron', 'koi', 'firefly', 'crow'],
  coastal_beach: ['seabird', 'heron', 'koi', 'crow'],
  highland_cliffs: ['fox', 'hare', 'crow'],
};

export function isSpeciesAllowedInBiome(species: WildlifeSpecies, biome: BiomeId): boolean {
  return BIOME_WILDLIFE_HABITATS[biome].includes(species);
}

function normalizeAngle(rad: number): number {
  let a = rad;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function isDeepNight(hour24?: number): boolean {
  if (hour24 === undefined) return false;
  const h = ((hour24 % 24) + 24) % 24;
  return h >= 22.0 || h < 5.0;
}

function stepGroundedHerbivoreOrSmallFauna(
  entity: WildlifeEntityState,
  stimulus: WildlifeStimulus,
  safeDt: number,
  sampleHeight: (x: number, z: number) => number,
  isWaterAt: (x: number, z: number) => boolean,
  cfg: {
    fleeSpeed: number;
    wanderSpeed: number;
    basePanicDist: number;
    alertDist: number;
    homeRadius: number;
    restAtNight: boolean;
    restOnlyAtNight?: boolean;
    canDrinkNearWater: boolean;
  }
): boolean {
  const dx = entity.x - stimulus.playerX;
  const dz = entity.z - stimulus.playerZ;
  const distToPlayer = Math.hypot(dx, dz);
  const homeDx = entity.homeX - entity.x;
  const homeDz = entity.homeZ - entity.z;
  const distFromHome = Math.hypot(homeDx, homeDz);

  const stormTighten = stimulus.isStorming ? 0.72 : 1.0;
  const speedBoost = Math.min(3.5, stimulus.playerSpeed * 0.42);
  const panicDist =
    (stimulus.abilityPulseActive
      ? Math.max(14.0, cfg.basePanicDist * 2.2)
      : stimulus.playerSprinting
        ? cfg.basePanicDist * 2.1
        : cfg.basePanicDist + speedBoost * 0.35) * stormTighten;
  const alertDist = cfg.alertDist * stormTighten;
  let emitSound = false;

  if (distToPlayer < panicDist) {
    if (entity.state !== 'flee' && entity.soundCooldown <= 0) {
      emitSound = true;
      entity.soundCooldown = 3.2;
    }
    entity.state = 'flee';
    entity.stateTimer = 3.2;
    const len = Math.max(0.001, distToPlayer);
    entity.vx = (dx / len) * cfg.fleeSpeed;
    entity.vz = (dz / len) * cfg.fleeSpeed;
  } else if (entity.state === 'flee') {
    entity.stateTimer -= safeDt;
    if (entity.stateTimer <= 0 && distToPlayer > Math.max(13.0, alertDist + 1.5)) {
      if (distFromHome > cfg.homeRadius) {
        entity.state = 'return_home';
        entity.stateTimer = 5.0;
      } else {
        entity.state = 'alert';
        entity.stateTimer = 2.0;
        entity.vx = 0;
        entity.vz = 0;
      }
    }
  } else if (distToPlayer < alertDist) {
    entity.state = 'alert';
    entity.vx = 0;
    entity.vz = 0;
    const lookYaw = Math.atan2(-dx, -dz);
    entity.yaw = normalizeAngle(
      entity.yaw + normalizeAngle(lookYaw - entity.yaw) * Math.min(1, safeDt * 5.0)
    );
  } else if (entity.state === 'return_home') {
    if (distFromHome <= 2.4) {
      entity.state = 'graze';
      entity.stateTimer = 3.8;
      entity.vx = 0;
      entity.vz = 0;
    } else {
      const invH = 1 / Math.max(0.001, distFromHome);
      entity.vx = homeDx * invH * (cfg.wanderSpeed * 1.45);
      entity.vz = homeDz * invH * (cfg.wanderSpeed * 1.45);
    }
  } else {
    entity.stateTimer -= safeDt;
    const night = isDeepNight(stimulus.hour24);
    const shouldRest = stimulus.isStorming || (cfg.restAtNight && night && Math.sin(entity.animPhase * 0.3) > 0.2);

    if (shouldRest && (cfg.restOnlyAtNight ? night : true)) {
      if (entity.stateTimer <= 0 || entity.state === 'wander') {
        entity.state = 'rest';
        entity.stateTimer = 5.2;
        entity.vx = 0;
        entity.vz = 0;
      }
    } else if (entity.stateTimer <= 0) {
      const nearShore =
        cfg.canDrinkNearWater &&
        (isWaterAt(entity.x + 2.4, entity.z) ||
          isWaterAt(entity.x - 2.4, entity.z) ||
          isWaterAt(entity.x, entity.z + 2.4) ||
          isWaterAt(entity.x, entity.z - 2.4));

      if (entity.state === 'graze' && !stimulus.isStorming) {
        if (nearShore && Math.abs(Math.sin(entity.animPhase)) > 0.55) {
          entity.state = 'drink';
          entity.stateTimer = 3.2;
          entity.vx = 0;
          entity.vz = 0;
        } else if (distFromHome > cfg.homeRadius * 0.8) {
          entity.state = 'return_home';
          entity.stateTimer = 4.2;
        } else {
          entity.state = 'wander';
          entity.stateTimer = 3.5;
          const angle = entity.animPhase * 1.7;
          entity.vx = Math.cos(angle) * cfg.wanderSpeed;
          entity.vz = Math.sin(angle) * cfg.wanderSpeed;
        }
      } else {
        entity.state = 'graze';
        entity.stateTimer = 4.5;
        entity.vx = 0;
        entity.vz = 0;
      }
    }
  }

  if (entity.state === 'flee' || entity.state === 'wander' || entity.state === 'return_home') {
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
    safeDt *
    (entity.state === 'flee'
      ? 14.0
      : entity.state === 'wander' || entity.state === 'return_home'
        ? 5.5
        : entity.state === 'rest'
          ? 0.9
          : 1.6);
  return emitSound;
}

/**
 * Pure, unit-testable AI step for all Kuroji wildlife:
 * - Preserved: `deer`, `fox`, `crow`, `firefly`, `koi`
 * - Expanded (Module 6): `hare`, `boar`, `heron`, `lizard`, `seabird`
 * Includes feeding/graze, rest (night/storm), drink near water, alert, speed/distance flee,
 * return_home, and strict water/land habitat boundaries. Never attacks the player.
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
    return stepGroundedHerbivoreOrSmallFauna(entity, stimulus, safeDt, sampleHeight, isWaterAt, {
      fleeSpeed: 6.4,
      wanderSpeed: 1.15,
      basePanicDist: 4.2,
      alertDist: 11.5,
      homeRadius: 18.0,
      restAtNight: true,
      canDrinkNearWater: true,
    });
  }

  if (entity.species === 'hare') {
    return stepGroundedHerbivoreOrSmallFauna(entity, stimulus, safeDt, sampleHeight, isWaterAt, {
      fleeSpeed: 7.4,
      wanderSpeed: 1.65,
      basePanicDist: 5.0,
      alertDist: 10.5,
      homeRadius: 14.0,
      restAtNight: false,
      canDrinkNearWater: false,
    });
  }

  if (entity.species === 'boar') {
    return stepGroundedHerbivoreOrSmallFauna(entity, stimulus, safeDt, sampleHeight, isWaterAt, {
      fleeSpeed: 5.6,
      wanderSpeed: 1.05,
      basePanicDist: 3.8,
      alertDist: 9.5,
      homeRadius: 16.0,
      restAtNight: true,
      canDrinkNearWater: true,
    });
  }

  if (entity.species === 'lizard') {
    return stepGroundedHerbivoreOrSmallFauna(entity, stimulus, safeDt, sampleHeight, isWaterAt, {
      fleeSpeed: 5.8,
      wanderSpeed: 0.9,
      basePanicDist: 3.6,
      alertDist: 8.0,
      homeRadius: 10.0,
      restAtNight: true,
      restOnlyAtNight: true,
      canDrinkNearWater: false,
    });
  }

  if (entity.species === 'heron') {
    // Shore-dwelling wading bird: stays perched/drinking near shoreline, bursts into flight when startled
    const startleDist = stimulus.playerSprinting || stimulus.abilityPulseActive ? 10.2 : 5.4;
    if (entity.state !== 'circle_fly' && distToPlayer < startleDist) {
      entity.state = 'circle_fly';
      entity.stateTimer = 7.5;
      if (entity.soundCooldown <= 0) {
        emitSound = true;
        entity.soundCooldown = 5.0;
      }
    }
    if (entity.state === 'circle_fly') {
      entity.animPhase += safeDt * 1.1;
      const orbitR = 7.5;
      const prevX = entity.x;
      const prevZ = entity.z;
      entity.x = entity.homeX + Math.cos(entity.animPhase * 0.65) * orbitR;
      entity.z = entity.homeZ + Math.sin(entity.animPhase * 0.65) * orbitR;
      const groundY = sampleHeight(entity.x, entity.z);
      entity.y = Math.max(groundY + 4.8, entity.baseAltitude + Math.sin(entity.animPhase * 1.2) * 0.7);
      entity.yaw = Math.atan2(entity.x - prevX, entity.z - prevZ);
      entity.stateTimer -= safeDt;
      if (entity.stateTimer <= 0 && distToPlayer > 13.0) {
        entity.state = 'drink';
        entity.stateTimer = 5.0;
      }
    } else {
      const groundY = sampleHeight(entity.homeX, entity.homeZ);
      entity.x = entity.homeX;
      entity.z = entity.homeZ;
      entity.y = Math.max(groundY, OPEN_WORLD_WATER_LEVEL - 0.04);
      entity.animPhase += safeDt * 1.2;
      entity.state = stimulus.isStorming ? 'rest' : 'drink';
    }
    return emitSound;
  }

  if (entity.species === 'fox') {
    const canFlee = !entity.domestic && (stimulus.playerSprinting || stimulus.abilityPulseActive);
    if (distToPlayer < 4.0 && canFlee) {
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
    } else if (
      distToPlayer < (entity.domestic ? 5.2 : 10.0) &&
      distToPlayer >= (entity.domestic ? 1.8 : 4.0)
    ) {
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
    } else if (stimulus.isStorming && entity.domestic) {
      entity.state = 'rest';
      entity.vx = 0;
      entity.vz = 0;
    } else {
      entity.state = 'wander';
      entity.animPhase += safeDt * (entity.domestic ? 0.42 : 0.55);
      const orbitR = entity.domestic ? 2.8 : 4.5;
      const orbitX = entity.homeX + Math.cos(entity.animPhase) * orbitR;
      const orbitZ = entity.homeZ + Math.sin(entity.animPhase) * orbitR;
      const odx = orbitX - entity.x;
      const odz = orbitZ - entity.z;
      const olen = Math.hypot(odx, odz);
      if (olen > 0.1) {
        const speed = entity.domestic ? 1.35 : 2.1;
        entity.vx = (odx / olen) * speed;
        entity.vz = (odz / olen) * speed;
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

  if (entity.species === 'crow' || entity.species === 'seabird') {
    const startleDist = stimulus.playerSprinting || stimulus.abilityPulseActive ? 11.5 : 6.2;
    if (entity.state === 'perch' && distToPlayer < startleDist) {
      entity.state = 'circle_fly';
      entity.stateTimer = 8.0;
      if (entity.soundCooldown <= 0) {
        emitSound = true;
        entity.soundCooldown = 5.0;
      }
    }

    if (entity.state === 'circle_fly' || entity.species === 'seabird') {
      entity.state = 'circle_fly';
      entity.animPhase += safeDt * (entity.species === 'seabird' ? 0.92 : 1.15);
      const orbitR = entity.species === 'seabird' ? 11.5 : 6.5;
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
      if (entity.species === 'crow' && entity.stateTimer <= 0 && distToPlayer > 14.0) {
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
  const candX = entity.homeX + Math.cos(entity.animPhase * 0.85) * r;
  const candZ = entity.homeZ + Math.sin(entity.animPhase * 1.15) * r;
  if (entity.species === 'koi') {
    // Keep koi strictly inside water
    if (isWaterAt(candX, candZ)) {
      entity.x = candX;
      entity.z = candZ;
    }
    entity.y = OPEN_WORLD_WATER_LEVEL - 0.06;
  } else {
    entity.x = candX;
    entity.z = candZ;
    const gy = sampleHeight(entity.x, entity.z);
    entity.y = Math.max(gy, OPEN_WORLD_WATER_LEVEL) + 0.65 + Math.sin(entity.animPhase * 2.1) * 0.35;
  }
  return false;
}
