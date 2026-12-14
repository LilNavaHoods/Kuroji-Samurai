import * as THREE from 'three';
import { BiomeId } from '../world/BiomeSystem';
import { OPEN_WORLD_CHUNK_SIZE, TerrainHeightfield } from '../world/TerrainHeightfield';
import { hash2DInt, mulberry32 } from '../world/WorldSeed';
import type { WildlifeStimulus } from './WildlifeSystem';

export type WolfRole = 'alpha' | 'beta';
export type WolfPackState = 'patrol' | 'howl_rally' | 'stalk' | 'encircle' | 'flee';

export interface WolfMemberState {
  id: string;
  packId: string;
  role: WolfRole;
  slotIndex: number; // 0 = alpha, 1..N = flank/echelon indices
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
 * - `[E]` Crimson Ability pulse (or close sprint burst) breaks formation into coordinated `flee`.
 * Returns an optional audio cue (`'wolf_howl'` or `'wolf_snarl'`) when triggered this step.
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

  // Also check closest pack member to player for alert detection
  let minMemberDist = distAlphaToPlayer;
  for (let i = 1; i < pack.members.length; i++) {
    const m = pack.members[i];
    const d = Math.hypot(stimulus.playerX - m.x, stimulus.playerZ - m.z);
    if (d < minMemberDist) minMemberDist = d;
  }

  let soundCue: 'wolf_howl' | 'wolf_snarl' | null = null;
  const playerInSafeZone = isBlockedAt(stimulus.playerX, stimulus.playerZ);

  // 1. Pack-level state transitions (Alpha coordinates the whole pack)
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

  // 2. Step each pack member according to pack state & Alpha/Beta hierarchy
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
      // Slight radial spread so fleeing pack fans out naturally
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
        // Alpha halts and tilts snout toward the moon
        targetX = wolf.x;
        targetZ = wolf.z;
        maxSpeed = 0.2;
        wolf.headPitch = -0.58;
      } else {
        // Betas gather tightly in a semi-circle around Alpha
        const rallyAngle = alpha.yaw + Math.PI + (wolf.slotIndex - 2.0) * 0.85;
        targetX = alpha.x + Math.sin(rallyAngle) * 2.4;
        targetZ = alpha.z + Math.cos(rallyAngle) * 2.4;
        maxSpeed = 2.8;
        wolf.headPitch = -0.34;
      }
    } else if (pack.packState === 'stalk' || pack.packState === 'encircle') {
      if (isAlpha) {
        wolf.state = 'stalk';
        // Alpha holds direct frontal pressure at ~9.5m while slowly pacing
        const holdDist = pack.packState === 'encircle' ? 8.4 : 10.2;
        const driftAngle = basePlayerAngle + Math.sin(pack.patrolAngle * 2.2) * 0.28;
        targetX = stimulus.playerX + Math.cos(driftAngle) * holdDist;
        targetZ = stimulus.playerZ + Math.sin(driftAngle) * holdDist;
        maxSpeed = 3.6;
        wolf.headPitch = 0.22; // lowered stalking posture
      } else {
        wolf.state = 'encircle';
        // Betas spread to alternating flanking arcs around the player (±65°, ±125°, 180°)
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
      // Coordinated Biome Patrol: Alpha traces territorial loop, Betas hold echelon behind Alpha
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

    // Steering toward target + inter-wolf separation so packmates never overlap
    let steerX = targetX - wolf.x;
    let steerZ = targetZ - wolf.z;
    const distToTarget = Math.hypot(steerX, steerZ);

    let desiredVx = 0;
    let desiredVz = 0;
    if (distToTarget > 0.35 && maxSpeed > 0.25) {
      const arrival = Math.min(1.0, distToTarget / 1.8);
      desiredVx = (steerX / distToTarget) * maxSpeed * arrival;
      desiredVz = (steerZ / distToTarget) * maxSpeed * arrival;
    }

    // Separation from packmates within 1.9m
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

    // Smooth acceleration
    const accelLerp = Math.min(1.0, safeDt * 5.2);
    wolf.vx += (desiredVx - wolf.vx) * accelLerp;
    wolf.vz += (desiredVz - wolf.vz) * accelLerp;

    const nextX = wolf.x + wolf.vx * safeDt;
    const nextZ = wolf.z + wolf.vz * safeDt;

    if (!isBlockedAt(nextX, nextZ)) {
      wolf.x = nextX;
      wolf.z = nextZ;
    } else {
      // Slide cleanly tangent to water/safe-zone boundary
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

    // Orient facing direction: face player when stalking/encircling slowly, otherwise face travel velocity
    const moveSpeed = Math.hypot(wolf.vx, wolf.vz);
    if ((wolf.state === 'stalk' || wolf.state === 'encircle') && moveSpeed < 1.35) {
      const lookYaw = Math.atan2(stimulus.playerX - wolf.x, stimulus.playerZ - wolf.z);
      wolf.yaw = normalizeAngle(wolf.yaw + normalizeAngle(lookYaw - wolf.yaw) * Math.min(1, safeDt * 6.5));
    } else if (moveSpeed > 0.18) {
      const moveYaw = Math.atan2(wolf.vx, wolf.vz);
      wolf.yaw = normalizeAngle(wolf.yaw + normalizeAngle(moveYaw - wolf.yaw) * Math.min(1, safeDt * 7.0));
    }

    wolf.animPhase += safeDt * (moveSpeed > 0.35 ? 3.2 + moveSpeed * 1.9 : 1.4);
  }

  return soundCue;
}

function mergeWolfParts(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const nonIndexed = parts.map((g) => {
    const ni = g.index ? g.toNonIndexed() : g.clone();
    if (!ni.getAttribute('normal')) ni.computeVertexNormals();
    g.dispose();
    return ni;
  });

  let totalVerts = 0;
  for (let i = 0; i < nonIndexed.length; i++) {
    totalVerts += nonIndexed[i].getAttribute('position').count;
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  let offset = 0;
  for (let i = 0; i < nonIndexed.length; i++) {
    const p = nonIndexed[i].getAttribute('position');
    const n = nonIndexed[i].getAttribute('normal');
    positions.set(p.array as Float32Array, offset * 3);
    normals.set(n.array as Float32Array, offset * 3);
    offset += p.count;
    nonIndexed[i].dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  return merged;
}

const MAX_WOLVES = 48;
const _dummy = new THREE.Object3D();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _tmpColor = new THREE.Color();

/**
 * Open-World Wolf Pack System:
 * - Spawns hierarchical packs (1 Alpha + 2-3 Betas) in wild biomes (`bamboo_forest`,
 *   `highland_shrine`, `misty_valley`) plus a guaranteed patrolling pack on the ridge of chunk (0,0).
 * - Renders ALL wolf bodies across the entire world in 1 `InstancedMesh` + glowing eyes in 1 `InstancedMesh`
 *   (**2 Draw Calls total**!).
 */
export class WolfPackSystem {
  public readonly group = new THREE.Group();

  private readonly heightfield: TerrainHeightfield;
  private readonly onSoundCue?: (cue: WolfSoundCue) => void;
  private readonly packsByChunk = new Map<string, WolfPackData>();
  private readonly activePacks: WolfPackData[] = [];

  private readonly wolfBodyGeo: THREE.BufferGeometry;
  private readonly wolfEyesGeo: THREE.BufferGeometry;
  private readonly wolfMat: THREE.MeshStandardMaterial;
  private readonly wolfEyeMat: THREE.MeshBasicMaterial;
  private readonly bodyInstanced: THREE.InstancedMesh;
  private readonly eyesInstanced: THREE.InstancedMesh;
  private disposed = false;

  constructor(heightfield: TerrainHeightfield, onSoundCue?: (cue: WolfSoundCue) => void) {
    this.heightfield = heightfield;
    this.onSoundCue = onSoundCue;

    // Multi-part lupine silhouette (muscular chest, sleek haunch, 4 legs, neck, snout, pointed ears, bushy tail)
    const chest = new THREE.BoxGeometry(0.46, 0.44, 0.62);
    chest.translate(0, 0.72, 0.24);
    const haunch = new THREE.BoxGeometry(0.38, 0.38, 0.56);
    haunch.translate(0, 0.68, -0.26);
    const neck = new THREE.BoxGeometry(0.28, 0.34, 0.28);
    neck.rotateX(0.32);
    neck.translate(0, 0.92, 0.56);
    const skull = new THREE.BoxGeometry(0.26, 0.24, 0.34);
    skull.translate(0, 1.04, 0.72);
    const snout = new THREE.ConeGeometry(0.11, 0.28, 6);
    snout.rotateX(Math.PI * 0.5);
    snout.translate(0, 1.00, 0.98);
    const leftEar = new THREE.ConeGeometry(0.06, 0.19, 4);
    leftEar.translate(-0.09, 1.22, 0.66);
    const rightEar = new THREE.ConeGeometry(0.06, 0.19, 4);
    rightEar.translate(0.09, 1.22, 0.66);
    const tail = new THREE.ConeGeometry(0.10, 0.58, 6);
    tail.rotateX(-Math.PI * 0.38);
    tail.translate(0, 0.68, -0.76);

    const legs: THREE.BufferGeometry[] = [];
    const legCoords: Array<[number, number]> = [
      [-0.15, 0.40],
      [0.15, 0.40],
      [-0.14, -0.40],
      [0.14, -0.40],
    ];
    for (let i = 0; i < legCoords.length; i++) {
      const leg = new THREE.BoxGeometry(0.11, 0.56, 0.11);
      leg.translate(legCoords[i][0], 0.28, legCoords[i][1]);
      legs.push(leg);
    }

    this.wolfBodyGeo = mergeWolfParts([
      chest,
      haunch,
      neck,
      skull,
      snout,
      leftEar,
      rightEar,
      tail,
      ...legs,
    ]);

    // Pair of subtle emissive nocturnal eyes (reads as sharp glowing glyphs in Pure ASCII!)
    const leftEye = new THREE.BoxGeometry(0.055, 0.045, 0.055);
    leftEye.translate(-0.085, 1.06, 0.89);
    const rightEye = new THREE.BoxGeometry(0.055, 0.045, 0.055);
    rightEye.translate(0.085, 1.06, 0.89);
    this.wolfEyesGeo = mergeWolfParts([leftEye, rightEye]);

    this.wolfMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0x162230,
      emissiveIntensity: 0.52,
      roughness: 0.72,
      metalness: 0.08,
    });

    this.wolfEyeMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      toneMapped: false,
    });

    this.bodyInstanced = new THREE.InstancedMesh(this.wolfBodyGeo, this.wolfMat, MAX_WOLVES);
    this.bodyInstanced.count = 0;
    this.bodyInstanced.frustumCulled = false;

    this.eyesInstanced = new THREE.InstancedMesh(this.wolfEyesGeo, this.wolfEyeMat, MAX_WOLVES);
    this.eyesInstanced.count = 0;
    this.eyesInstanced.frustumCulled = false;
    this.eyesInstanced.userData.skipNormalPass = true;

    this.group.add(this.bodyInstanced, this.eyesInstanced);
  }

  public onChunkLoaded(chunkKey: string, chunkX: number, chunkZ: number, biome: BiomeId): void {
    if (this.disposed || this.packsByChunk.has(chunkKey)) return;

    const rng = mulberry32(hash2DInt(chunkX, chunkZ, (this.heightfield.seed + 63241) | 0));
    const isStarter = chunkX === 0 && chunkZ === 0;
    const isWolfBiome = biome === 'bamboo_forest' || biome === 'highland_shrine' || biome === 'misty_valley';
    if (!isStarter && (!isWolfBiome || rng() > 0.55)) return;

    const minX = chunkX * OPEN_WORLD_CHUNK_SIZE;
    const minZ = chunkZ * OPEN_WORLD_CHUNK_SIZE;
    const homeX = isStarter ? -7.5 : minX + 12 + rng() * (OPEN_WORLD_CHUNK_SIZE - 24);
    const homeZ = isStarter ? -13.5 : minZ + 12 + rng() * (OPEN_WORLD_CHUNK_SIZE - 24);

    const centerSample = this.heightfield.sampleTerrain(homeX, homeZ);
    if (!isStarter && (centerSample.isWater || centerSample.padBlend > 0.35)) return;

    const packSize = isStarter ? 4 : 3 + Math.floor(rng() * 2);
    const packId = `wolfpack_${chunkKey}`;
    const members: WolfMemberState[] = [];

    for (let i = 0; i < packSize; i++) {
      const role: WolfRole = i === 0 ? 'alpha' : 'beta';
      const offsetA = (i / packSize) * Math.PI * 2;
      const offsetR = i === 0 ? 0 : 2.4 + (i - 1) * 0.6;
      const wx = homeX + Math.cos(offsetA) * offsetR;
      const wz = homeZ + Math.sin(offsetA) * offsetR;
      const wy = this.heightfield.getHeight(wx, wz);

      members.push({
        id: `${packId}_${role}_${i}`,
        packId,
        role,
        slotIndex: i,
        state: 'patrol',
        x: wx,
        y: wy,
        z: wz,
        vx: 0,
        vz: 0,
        yaw: rng() * Math.PI * 2,
        animPhase: rng() * Math.PI * 2,
        headPitch: 0,
      });
    }

    const pack: WolfPackData = {
      id: packId,
      chunkKey,
      biome,
      homeX,
      homeZ,
      patrolRadius: isStarter ? 7.0 : 9.5,
      patrolAngle: rng() * Math.PI * 2,
      packState: 'patrol',
      stateTimer: 5.5 + rng() * 6.0,
      howlCooldown: 6.0 + rng() * 8.0,
      snarlCooldown: 0,
      members,
    };

    this.packsByChunk.set(chunkKey, pack);
    this.activePacks.push(pack);
  }

  public onChunkUnloaded(chunkKey: string): void {
    const pack = this.packsByChunk.get(chunkKey);
    if (!pack) return;
    this.packsByChunk.delete(chunkKey);
    const idx = this.activePacks.indexOf(pack);
    if (idx !== -1) this.activePacks.splice(idx, 1);
  }

  public getPackCount(): number {
    return this.activePacks.length;
  }

  public getActiveWolfCount(): number {
    let total = 0;
    for (let i = 0; i < this.activePacks.length; i++) {
      total += this.activePacks[i].members.length;
    }
    return Math.min(total, MAX_WOLVES);
  }

  public getFleeingWolfCount(): number {
    let total = 0;
    for (let i = 0; i < this.activePacks.length; i++) {
      const pack = this.activePacks[i];
      if (pack.packState === 'flee') total += pack.members.length;
    }
    return total;
  }

  public isPlayerBeingStalked(): boolean {
    for (let i = 0; i < this.activePacks.length; i++) {
      const st = this.activePacks[i].packState;
      if (st === 'stalk' || st === 'encircle') return true;
    }
    return false;
  }

  public getPackStateSummary(): string {
    if (this.activePacks.length === 0) return 'none';
    const states: string[] = [];
    for (let i = 0; i < this.activePacks.length; i++) {
      states.push(this.activePacks[i].packState);
    }
    return states.join(',');
  }

  public update(dt: number, stimulus: WildlifeStimulus): void {
    if (this.disposed) return;

    const getHeight = (x: number, z: number): number => this.heightfield.getHeight(x, z);
    const isBlocked = (x: number, z: number): boolean => {
      const s = this.heightfield.sampleTerrain(x, z);
      return s.isWater || s.padBlend > 0.65;
    };

    let placed = 0;

    for (let p = 0; p < this.activePacks.length; p++) {
      const pack = this.activePacks[p];
      const alpha = pack.members[0];
      if (!alpha) continue;

      const distSq = (alpha.x - stimulus.playerX) ** 2 + (alpha.z - stimulus.playerZ) ** 2;
      if (distSq > 54 * 54) continue;

      const cue = stepWolfPack(pack, stimulus, dt, getHeight, isBlocked);
      if (cue && this.onSoundCue) {
        this.onSoundCue({
          kind: cue,
          x: alpha.x,
          y: alpha.y + 1.1,
          z: alpha.z,
        });
      }

      for (let i = 0; i < pack.members.length && placed < MAX_WOLVES; i++) {
        const w = pack.members[i];
        const isAlpha = w.role === 'alpha';
        const scale = isAlpha ? 1.16 : 0.94;
        const speed = Math.hypot(w.vx, w.vz);
        const strideBob = speed > 0.35 ? Math.abs(Math.sin(w.animPhase)) * (w.state === 'flee' ? 0.18 : 0.08) : 0;

        _dummy.position.set(w.x, w.y + strideBob, w.z);
        _euler.set(w.headPitch * 0.35, w.yaw, 0, 'YXZ');
        _dummy.quaternion.setFromEuler(_euler);
        _dummy.scale.set(scale, scale, scale);
        _dummy.updateMatrix();

        this.bodyInstanced.setMatrixAt(placed, _dummy.matrix);
        this.eyesInstanced.setMatrixAt(placed, _dummy.matrix);

        // Alpha has moonlit silver-ash fur; Betas have darker nocturnal slate-indigo coats
        if (isAlpha) {
          _tmpColor.setHex(0x9fb2c6);
        } else {
          _tmpColor.setHex(0x63768a);
        }
        this.bodyInstanced.setColorAt(placed, _tmpColor);

        // Eyes flare brighter amber-crimson when stalking/encircling, pale amber when patrolling
        if (w.state === 'encircle' || w.state === 'stalk') {
          _tmpColor.setRGB(2.4, 1.05, 0.38);
        } else if (w.state === 'howl_rally') {
          _tmpColor.setRGB(1.4, 1.95, 2.3);
        } else {
          _tmpColor.setRGB(1.9, 1.45, 0.55);
        }
        this.eyesInstanced.setColorAt(placed, _tmpColor);
        placed++;
      }
    }

    this.bodyInstanced.count = placed;
    this.bodyInstanced.instanceMatrix.needsUpdate = true;
    if (this.bodyInstanced.instanceColor) this.bodyInstanced.instanceColor.needsUpdate = true;

    this.eyesInstanced.count = placed;
    this.eyesInstanced.instanceMatrix.needsUpdate = true;
    if (this.eyesInstanced.instanceColor) this.eyesInstanced.instanceColor.needsUpdate = true;
  }

  public setWireframe(wireframe: boolean): void {
    this.wolfMat.wireframe = wireframe;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.packsByChunk.clear();
    this.activePacks.length = 0;
    this.group.clear();
    this.wolfBodyGeo.dispose();
    this.wolfEyesGeo.dispose();
    this.wolfMat.dispose();
    this.wolfEyeMat.dispose();
  }
}
