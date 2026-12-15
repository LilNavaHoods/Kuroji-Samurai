import { BiomeId } from '../world/BiomeSystem';
import type { WildlifeStimulus } from './wildlifeAi';

export type WolfRole = 'alpha' | 'beta';
export type WolfPackState = 'patrol' | 'howl_rally' | 'stalk' | 'encircle' | 'flee';

export interface WolfMemberState {
  id: string;
  packId: string;
  role: WolfRole;
  slotIndex: number;
  state: WolfPackState;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  yaw: number;
  animPhase: number;
  headPitch: number;
}

export interface WolfPackData {
  id: string;
  chunkKey: string;
  biome: BiomeId;
  homeX: number;
  homeZ: number;
  patrolRadius: number;
  patrolAngle: number;
  packState: WolfPackState;
  stateTimer: number;
  howlCooldown: number;
  snarlCooldown: number;
  members: WolfMemberState[];
}

export interface WolfSoundCue {
  kind: 'wolf_howl' | 'wolf_snarl';
  x: number;
  y: number;
  z: number;
}

function normalizeAngle(rad: number): number {
  let a = rad;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/**
 * Pure, unit-testable hierarchical Wolf Pack AI step:
 * - Alpha leads biome patrol routes (`patrol`) and triggers periodic pack rallies (`howl_rally`).
 * - Betas maintain echelon/flanking offsets behind the Alpha with inter-wolf separation.
 * - When player enters territory (outside safe property pads), Alpha transitions to `stalk`
 *   while Betas fan out into `encircle` flanking angles around the player.
 * - `[E]` Crimson Ability pulse breaks formation into coordinated `flee`.
 */
export function stepWolfPack(
  pack: WolfPackData,
  stimulus: WildlifeStimulus,
  dt: number,
  sampleHeight: (x: number, z: number) => number,
  isBlockedAt: (x: number, z: number) => boolean
): 'wolf_howl' | 'wolf_snarl' | null {
  const safeDt = Math.max(0, Math.min(dt, 0.05));
  if (pack.members.length === 0 || safeDt <= 0) return null;

  const alpha = pack.members[0];
  pack.howlCooldown = Math.max(0, pack.howlCooldown - safeDt);
  pack.snarlCooldown = Math.max(0, pack.snarlCooldown - safeDt);

  const dxPlayer = stimulus.playerX - alpha.x;
  const dzPlayer = stimulus.playerZ - alpha.z;
  const distAlphaToPlayer = Math.hypot(dxPlayer, dzPlayer);

  let minMemberDist = distAlphaToPlayer;
  for (let i = 1; i < pack.members.length; i++) {
    const m = pack.members[i];
    const d = Math.hypot(stimulus.playerX - m.x, stimulus.playerZ - m.z);
    if (d < minMemberDist) minMemberDist = d;
  }

  let soundCue: 'wolf_howl' | 'wolf_snarl' | null = null;
  const playerInSafeZone = isBlockedAt(stimulus.playerX, stimulus.playerZ);

  if (stimulus.abilityPulseActive && minMemberDist < 19.0) {
    if (pack.packState !== 'flee' && pack.snarlCooldown <= 0) {
      soundCue = 'wolf_snarl';
      pack.snarlCooldown = 5.0;
    }
    pack.packState = 'flee';
    pack.stateTimer = 4.2;
  } else if (pack.packState === 'flee') {
    pack.stateTimer -= safeDt;
    if (pack.stateTimer <= 0 && minMemberDist > 16.0) {
      pack.packState = 'patrol';
      pack.stateTimer = 6.0;
    }
  } else if (!playerInSafeZone && minMemberDist < 17.5) {
    if (pack.packState !== 'stalk' && pack.packState !== 'encircle') {
      if (pack.snarlCooldown <= 0) {
        soundCue = 'wolf_snarl';
        pack.snarlCooldown = 7.5;
      }
      pack.packState = 'stalk';
      pack.stateTimer = 3.0;
    } else if (minMemberDist < 13.5) {
      pack.packState = 'encircle';
    } else {
      pack.packState = 'stalk';
    }
  } else {
    pack.stateTimer -= safeDt;
    if (pack.packState === 'stalk' || pack.packState === 'encircle') {
      pack.packState = 'patrol';
      pack.stateTimer = 7.5;
    } else if (pack.packState === 'howl_rally') {
      if (pack.stateTimer <= 0) {
        pack.packState = 'patrol';
        pack.stateTimer = 9.0;
      }
    } else if (pack.stateTimer <= 0 && pack.howlCooldown <= 0) {
      pack.packState = 'howl_rally';
      pack.stateTimer = 2.8;
      pack.howlCooldown = 18.0;
      soundCue = 'wolf_howl';
    }
  }

  const basePlayerAngle = Math.atan2(alpha.z - stimulus.playerZ, alpha.x - stimulus.playerX);

  for (let i = 0; i < pack.members.length; i++) {
    const wolf = pack.members[i];
    const isAlpha = wolf.role === 'alpha';

    let targetX = wolf.x;
    let targetZ = wolf.z;
    let maxSpeed = 2.4;

    if (pack.packState === 'flee') {
      wolf.state = 'flee';
      const awayX = wolf.x - stimulus.playerX;
      const awayZ = wolf.z - stimulus.playerZ;
      const len = Math.max(0.01, Math.hypot(awayX, awayZ));
      const spreadAngle = (wolf.slotIndex - 1.5) * 0.22;
      const cosS = Math.cos(spreadAngle);
      const sinS = Math.sin(spreadAngle);
      const dirX = (awayX / len) * cosS - (awayZ / len) * sinS;
      const dirZ = (awayX / len) * sinS + (awayZ / len) * cosS;
      targetX = wolf.x + dirX * 10.0;
      targetZ = wolf.z + dirZ * 10.0;
      maxSpeed = isAlpha ? 6.8 : 6.5;
      wolf.headPitch = 0.05;
    } else if (pack.packState === 'howl_rally') {
      wolf.state = 'howl_rally';
      if (isAlpha) {
        targetX = wolf.x;
        targetZ = wolf.z;
        maxSpeed = 0.2;
        wolf.headPitch = -0.58;
      } else {
        const rallyAngle = alpha.yaw + Math.PI + (wolf.slotIndex - 2.0) * 0.85;
        targetX = alpha.x + Math.sin(rallyAngle) * 2.4;
        targetZ = alpha.z + Math.cos(rallyAngle) * 2.4;
        maxSpeed = 2.8;
        wolf.headPitch = -0.34;
      }
    } else if (pack.packState === 'stalk' || pack.packState === 'encircle') {
      if (isAlpha) {
        wolf.state = 'stalk';
        const holdDist = pack.packState === 'encircle' ? 8.4 : 10.2;
        const driftAngle = basePlayerAngle + Math.sin(pack.patrolAngle * 2.2) * 0.28;
        targetX = stimulus.playerX + Math.cos(driftAngle) * holdDist;
        targetZ = stimulus.playerZ + Math.sin(driftAngle) * holdDist;
        maxSpeed = 3.6;
        wolf.headPitch = 0.22;
      } else {
        wolf.state = 'encircle';
        const side = wolf.slotIndex % 2 === 1 ? 1 : -1;
        const tier = Math.ceil(wolf.slotIndex / 2);
        const flankArc = side * (1.08 + (tier - 1) * 0.92);
        const orbitShift = Math.sin(pack.patrolAngle * 1.4 + wolf.slotIndex) * 0.22;
        const flankAngle = basePlayerAngle + flankArc + orbitShift;
        const flankRadius = pack.packState === 'encircle' ? 7.6 : 9.4;
        targetX = stimulus.playerX + Math.cos(flankAngle) * flankRadius;
        targetZ = stimulus.playerZ + Math.sin(flankAngle) * flankRadius;
        maxSpeed = 4.4;
        wolf.headPitch = 0.24;
      }
    } else {
      wolf.state = 'patrol';
      wolf.headPitch = 0.04;
      if (isAlpha) {
        pack.patrolAngle += 0.24 * safeDt;
        targetX = pack.homeX + Math.cos(pack.patrolAngle) * pack.patrolRadius;
        targetZ = pack.homeZ + Math.sin(pack.patrolAngle) * pack.patrolRadius;
        maxSpeed = 2.45;
      } else {
        const backX = -Math.sin(alpha.yaw);
        const backZ = -Math.cos(alpha.yaw);
        const rightX = Math.cos(alpha.yaw);
        const rightZ = -Math.sin(alpha.yaw);
        const row = Math.ceil(wolf.slotIndex / 2);
        const side = wolf.slotIndex % 2 === 1 ? 1 : -1;
        targetX = alpha.x + backX * (row * 2.3) + rightX * (side * (1.5 + row * 0.45));
        targetZ = alpha.z + backZ * (row * 2.3) + rightZ * (side * (1.5 + row * 0.45));
        maxSpeed = 3.1;
      }
    }

    const steerX = targetX - wolf.x;
    const steerZ = targetZ - wolf.z;
    const distToTarget = Math.hypot(steerX, steerZ);

    let desiredVx = 0;
    let desiredVz = 0;
    if (distToTarget > 0.35 && maxSpeed > 0.25) {
      const arrival = Math.min(1.0, distToTarget / 1.8);
      desiredVx = (steerX / distToTarget) * maxSpeed * arrival;
      desiredVz = (steerZ / distToTarget) * maxSpeed * arrival;
    }

    for (let j = 0; j < pack.members.length; j++) {
      if (i === j) continue;
      const other = pack.members[j];
      const sdx = wolf.x - other.x;
      const sdz = wolf.z - other.z;
      const sDistSq = sdx * sdx + sdz * sdz;
      if (sDistSq < 1.9 * 1.9 && sDistSq > 1e-6) {
        const sDist = Math.sqrt(sDistSq);
        const push = ((1.9 - sDist) / 1.9) * 3.6;
        desiredVx += (sdx / sDist) * push;
        desiredVz += (sdz / sDist) * push;
      }
    }

    const accelLerp = Math.min(1.0, safeDt * 5.2);
    wolf.vx += (desiredVx - wolf.vx) * accelLerp;
    wolf.vz += (desiredVz - wolf.vz) * accelLerp;

    const nextX = wolf.x + wolf.vx * safeDt;
    const nextZ = wolf.z + wolf.vz * safeDt;

    if (!isBlockedAt(nextX, nextZ)) {
      wolf.x = nextX;
      wolf.z = nextZ;
    } else {
      const altX = wolf.x - wolf.vz * safeDt;
      const altZ = wolf.z + wolf.vx * safeDt;
      if (!isBlockedAt(altX, altZ)) {
        wolf.x = altX;
        wolf.z = altZ;
      } else {
        wolf.vx *= -0.4;
        wolf.vz *= -0.4;
      }
    }

    wolf.y = sampleHeight(wolf.x, wolf.z);

    const moveSpeed = Math.hypot(wolf.vx, wolf.vz);
    if ((wolf.state === 'stalk' || wolf.state === 'encircle') && moveSpeed < 1.35) {
      const lookYaw = Math.atan2(stimulus.playerX - wolf.x, stimulus.playerZ - wolf.z);
      wolf.yaw = normalizeAngle(
        wolf.yaw + normalizeAngle(lookYaw - wolf.yaw) * Math.min(1, safeDt * 6.5)
      );
    } else if (moveSpeed > 0.18) {
      const moveYaw = Math.atan2(wolf.vx, wolf.vz);
      wolf.yaw = normalizeAngle(
        wolf.yaw + normalizeAngle(moveYaw - wolf.yaw) * Math.min(1, safeDt * 7.0)
      );
    }

    wolf.animPhase += safeDt * (moveSpeed > 0.35 ? 3.2 + moveSpeed * 1.9 : 1.4);
  }

  return soundCue;
}
