import * as THREE from 'three';
import { BiomeId } from '../world/BiomeSystem';
import {
  OPEN_WORLD_CHUNK_SIZE,
  OPEN_WORLD_WATER_LEVEL,
  TerrainHeightfield,
} from '../world/TerrainHeightfield';
import { hash2DInt, mulberry32 } from '../world/WorldSeed';

export type WildlifeSpecies = 'deer' | 'fox' | 'crow' | 'firefly' | 'koi';
export type WildlifeAiState = 'graze' | 'wander' | 'alert' | 'flee' | 'perch' | 'circle_fly' | 'swim_glow';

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
 * Spirit Fox (`wander` -> `alert` -> trot toward shrine/property), and
 * Nocturnal Crow (`perch` -> startled `circle_fly`).
 * Returns `true` when an audio cue should trigger (e.g. deer bolt, crow takeoff, fox chime).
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
      // Turn head/body gently toward player
      const lookYaw = Math.atan2(-dx, -dz);
      entity.yaw = normalizeAngle(entity.yaw + normalizeAngle(lookYaw - entity.yaw) * Math.min(1, safeDt * 5.0));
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
        // Steer tangent to shore
        const tmp = entity.vx;
        entity.vx = -entity.vz;
        entity.vz = tmp;
      }
    }

    entity.y = sampleHeight(entity.x, entity.z);
    entity.animPhase += safeDt * (entity.state === 'flee' ? 14.0 : entity.state === 'wander' ? 5.5 : 1.6);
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
      entity.yaw = normalizeAngle(entity.yaw + normalizeAngle(lookYaw - entity.yaw) * Math.min(1, safeDt * 5.5));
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
      entity.y = Math.max(groundY + 5.2, entity.baseAltitude + Math.sin(entity.animPhase * 1.3) * 0.9);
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

interface ActiveAnimalVisual {
  entity: WildlifeEntityState;
  chunkKey: string;
  group: THREE.Group;
  bodyMesh?: THREE.Mesh;
  headPivot?: THREE.Group;
  tailPivot?: THREE.Group;
}

const MAX_GLOW_INSTANCES = 96;
const _dummy = new THREE.Object3D();
const _tmpColor = new THREE.Color();

/**
 * Pure Three.js non-indexed geometry merger (zero `three/addons` dependency so pure Node tests stay decoupled).
 */
function mergeSimpleGeometries(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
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
    const posAttr = nonIndexed[i].getAttribute('position');
    const normAttr = nonIndexed[i].getAttribute('normal');
    positions.set(posAttr.array as Float32Array, offset * 3);
    normals.set(normAttr.array as Float32Array, offset * 3);
    offset += posAttr.count;
    nonIndexed[i].dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  return merged;
}

/**
 * Biome-Aware Open-World Wildlife System:
 * - Deer (forests & plains): graze in small groups, snap alert when approached, bolt when player sprints/uses [E]
 * - Spirit Foxes (shrines & highlands): glowing amber/magenta tail tip, watch from distance & wander near shrines
 * - Nocturnal Crows (skies & treetops): perch and startle into circling flight when player approaches
 * - Fireflies & Koi (valleys & water): single batched InstancedMesh (1 DC total!) glowing over/under water
 */
export class WildlifeSystem {
  public readonly group = new THREE.Group();

  private readonly heightfield: TerrainHeightfield;
  private readonly onSoundCue?: (cue: WildlifeSoundCue) => void;

  private readonly animalsByChunk = new Map<string, ActiveAnimalVisual[]>();
  private readonly allAnimals: ActiveAnimalVisual[] = [];
  private readonly glowEntitiesByChunk = new Map<string, WildlifeEntityState[]>();
  private readonly allGlowEntities: WildlifeEntityState[] = [];

  // Merged shared silhouettes (1-2 DC per vertebrate instead of 4-9 DC!)
  private readonly deerTorsoLegsGeo: THREE.BufferGeometry;
  private readonly deerHeadAntlersGeo: THREE.BufferGeometry;
  private readonly foxBodyHeadGeo: THREE.BufferGeometry;
  private readonly foxTailGeo: THREE.BufferGeometry;
  private readonly crowSilhouetteGeo: THREE.BufferGeometry;

  private readonly glowGeo = new THREE.OctahedronGeometry(0.11, 0);
  private readonly glowInstanced: THREE.InstancedMesh;

  private readonly deerMat = new THREE.MeshStandardMaterial({
    color: 0x9e8c78,
    emissive: 0x1b1712,
    emissiveIntensity: 0.44,
    roughness: 0.78,
    metalness: 0.04,
  });
  private readonly foxMat = new THREE.MeshStandardMaterial({
    color: 0xc8845a,
    emissive: 0x2a140c,
    emissiveIntensity: 0.52,
    roughness: 0.66,
    metalness: 0.06,
  });
  private readonly foxTailGlowMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(2.2, 0.78, 1.45),
    toneMapped: false,
  });
  private readonly crowMat = new THREE.MeshStandardMaterial({
    color: 0x5c7288,
    emissive: 0x162230,
    emissiveIntensity: 0.55,
    roughness: 0.64,
    metalness: 0.12,
  });
  private readonly glowMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    toneMapped: false,
  });

  private disposed = false;

  constructor(heightfield: TerrainHeightfield, onSoundCue?: (cue: WildlifeSoundCue) => void) {
    this.heightfield = heightfield;
    this.onSoundCue = onSoundCue;

    // 1. Build merged Deer torso + 4 legs (1 DC)
    const deerBody = new THREE.BoxGeometry(0.46, 0.50, 1.18);
    deerBody.translate(0, 0.86, 0);
    const legCoords: Array<[number, number]> = [
      [-0.16, 0.42],
      [0.16, 0.42],
      [-0.16, -0.42],
      [0.16, -0.42],
    ];
    const deerParts: THREE.BufferGeometry[] = [deerBody];
    for (let i = 0; i < legCoords.length; i++) {
      const leg = new THREE.BoxGeometry(0.11, 0.66, 0.11);
      leg.translate(legCoords[i][0], 0.34, legCoords[i][1]);
      deerParts.push(leg);
    }
    this.deerTorsoLegsGeo = mergeSimpleGeometries(deerParts);

    // 2. Build merged Deer neck + head + antlers (1 DC, pivots smoothly for grazing/alert)
    const neck = new THREE.BoxGeometry(0.24, 0.56, 0.24);
    neck.rotateX(0.22);
    neck.translate(0, 0.24, 0.08);
    const head = new THREE.BoxGeometry(0.24, 0.24, 0.42);
    head.translate(0, 0.54, 0.20);
    const leftAntler = new THREE.CylinderGeometry(0.02, 0.03, 0.46, 5);
    leftAntler.rotateZ(0.34);
    leftAntler.translate(-0.14, 0.82, 0.14);
    const rightAntler = new THREE.CylinderGeometry(0.02, 0.03, 0.46, 5);
    rightAntler.rotateZ(-0.34);
    rightAntler.translate(0.14, 0.82, 0.14);
    this.deerHeadAntlersGeo = mergeSimpleGeometries([neck, head, leftAntler, rightAntler]);

    // 3. Build merged Fox body + snout (1 DC) + separate glowing tail (1 DC)
    const fBody = new THREE.BoxGeometry(0.32, 0.30, 0.78);
    fBody.translate(0, 0.42, 0);
    const fHead = new THREE.ConeGeometry(0.16, 0.36, 6);
    fHead.rotateX(Math.PI * 0.5);
    fHead.translate(0, 0.52, 0.48);
    this.foxBodyHeadGeo = mergeSimpleGeometries([fBody, fHead]);

    const fTail = new THREE.ConeGeometry(0.13, 0.62, 6);
    fTail.rotateX(-Math.PI * 0.36);
    fTail.translate(0, 0.14, -0.24);
    this.foxTailGeo = fTail;

    // 4. Build merged Crow silhouette (body + swept wings = 1 DC)
    const cBody = new THREE.ConeGeometry(0.12, 0.44, 6);
    cBody.rotateX(Math.PI * 0.5);
    const cLeft = new THREE.BoxGeometry(0.48, 0.04, 0.22);
    cLeft.rotateZ(0.18);
    cLeft.translate(-0.26, 0.05, 0);
    const cRight = new THREE.BoxGeometry(0.48, 0.04, 0.22);
    cRight.rotateZ(-0.18);
    cRight.translate(0.26, 0.05, 0);
    this.crowSilhouetteGeo = mergeSimpleGeometries([cBody, cLeft, cRight]);

    this.glowInstanced = new THREE.InstancedMesh(this.glowGeo, this.glowMat, MAX_GLOW_INSTANCES);
    this.glowInstanced.count = 0;
    this.glowInstanced.frustumCulled = false;
    this.glowInstanced.userData.skipNormalPass = true;
    this.group.add(this.glowInstanced);
  }

  public onChunkLoaded(chunkKey: string, chunkX: number, chunkZ: number, biome: BiomeId): void {
    if (this.disposed || this.animalsByChunk.has(chunkKey)) return;

    const rng = mulberry32(hash2DInt(chunkX, chunkZ, (this.heightfield.seed + 77317) | 0));
    const chunkAnimals: ActiveAnimalVisual[] = [];
    const chunkGlows: WildlifeEntityState[] = [];
    const minX = chunkX * OPEN_WORLD_CHUNK_SIZE;
    const minZ = chunkZ * OPEN_WORLD_CHUNK_SIZE;

    // Guaranteed visible starter deer pair & spirit fox on spawn chunk (0,0) for immediate life
    if (chunkX === 0 && chunkZ === 0) {
      const deerA = this.spawnDeer(`deer_0,0_a`, chunkKey, -5.8, -6.5, rng());
      if (deerA) chunkAnimals.push(deerA);
      const deerB = this.spawnDeer(`deer_0,0_b`, chunkKey, -7.8, -8.2, rng());
      if (deerB) chunkAnimals.push(deerB);
      const fox0 = this.spawnFox(`fox_0,0_a`, chunkKey, 16.2, -9.2, rng());
      if (fox0) chunkAnimals.push(fox0);
      const crow0 = this.spawnCrow(`crow_0,0_a`, chunkKey, 4.5, -10.5, true, rng());
      chunkAnimals.push(crow0);
    } else {
      // Biome-coherent wildlife spawns (1-2 vertebrates per chunk keeps DC count tightly controlled)
      if (biome === 'bamboo_forest' || biome === 'settlement_plains') {
        const dx = minX + 10 + rng() * (OPEN_WORLD_CHUNK_SIZE - 20);
        const dz = minZ + 10 + rng() * (OPEN_WORLD_CHUNK_SIZE - 20);
        const deer = this.spawnDeer(`deer_${chunkKey}_0`, chunkKey, dx, dz, rng());
        if (deer) chunkAnimals.push(deer);
      }

      if (biome === 'highland_shrine' || (biome === 'bamboo_forest' && rng() < 0.5)) {
        const fx = minX + 12 + rng() * (OPEN_WORLD_CHUNK_SIZE - 24);
        const fz = minZ + 12 + rng() * (OPEN_WORLD_CHUNK_SIZE - 24);
        const fox = this.spawnFox(`fox_${chunkKey}_0`, chunkKey, fx, fz, rng());
        if (fox) chunkAnimals.push(fox);
      }

      if (rng() < 0.72) {
        const cx = minX + 12 + rng() * (OPEN_WORLD_CHUNK_SIZE - 24);
        const cz = minZ + 12 + rng() * (OPEN_WORLD_CHUNK_SIZE - 24);
        chunkAnimals.push(this.spawnCrow(`crow_${chunkKey}_0`, chunkKey, cx, cz, rng() < 0.55, rng()));
      }
    }

    // Batched Fireflies & Koi (zero extra draw calls — all rendered in 1 InstancedMesh)
    const glowCount = biome === 'misty_valley' ? 8 : 5;
    for (let i = 0; i < glowCount; i++) {
      const gx = minX + 6 + rng() * (OPEN_WORLD_CHUNK_SIZE - 12);
      const gz = minZ + 6 + rng() * (OPEN_WORLD_CHUNK_SIZE - 12);
      const s = this.heightfield.sampleTerrain(gx, gz);
      const species: WildlifeSpecies = s.isWater ? 'koi' : 'firefly';
      chunkGlows.push({
        id: `${species}_${chunkKey}_${i}`,
        species,
        state: 'swim_glow',
        x: gx,
        y: s.isWater ? OPEN_WORLD_WATER_LEVEL - 0.06 : s.height + 0.85,
        z: gz,
        yaw: rng() * Math.PI * 2,
        vx: 0,
        vz: 0,
        homeX: gx,
        homeZ: gz,
        baseAltitude: s.height + 0.85,
        stateTimer: 0,
        animPhase: rng() * Math.PI * 2,
        soundCooldown: 0,
      });
    }

    this.animalsByChunk.set(chunkKey, chunkAnimals);
    for (let i = 0; i < chunkAnimals.length; i++) {
      this.allAnimals.push(chunkAnimals[i]);
      this.group.add(chunkAnimals[i].group);
    }

    this.glowEntitiesByChunk.set(chunkKey, chunkGlows);
    for (let i = 0; i < chunkGlows.length; i++) {
      this.allGlowEntities.push(chunkGlows[i]);
    }
  }

  public onChunkUnloaded(chunkKey: string): void {
    const animals = this.animalsByChunk.get(chunkKey);
    if (animals) {
      for (let i = 0; i < animals.length; i++) {
        this.group.remove(animals[i].group);
        const idx = this.allAnimals.indexOf(animals[i]);
        if (idx !== -1) this.allAnimals.splice(idx, 1);
      }
      this.animalsByChunk.delete(chunkKey);
    }

    const glows = this.glowEntitiesByChunk.get(chunkKey);
    if (glows) {
      for (let i = 0; i < glows.length; i++) {
        const idx = this.allGlowEntities.indexOf(glows[i]);
        if (idx !== -1) this.allGlowEntities.splice(idx, 1);
      }
      this.glowEntitiesByChunk.delete(chunkKey);
    }
  }

  private spawnDeer(
    id: string,
    chunkKey: string,
    x: number,
    z: number,
    phaseSeed: number
  ): ActiveAnimalVisual | null {
    const sample = this.heightfield.sampleTerrain(x, z);
    if (sample.isWater || sample.padBlend > 0.55) return null;

    const root = new THREE.Group();
    const body = new THREE.Mesh(this.deerTorsoLegsGeo, this.deerMat);
    root.add(body);

    const headPivot = new THREE.Group();
    headPivot.position.set(0, 1.06, 0.52);
    const headMesh = new THREE.Mesh(this.deerHeadAntlersGeo, this.deerMat);
    headPivot.add(headMesh);
    root.add(headPivot);

    root.position.set(x, sample.height, z);

    return {
      entity: {
        id,
        species: 'deer',
        state: 'graze',
        x,
        y: sample.height,
        z,
        yaw: phaseSeed * Math.PI * 2,
        vx: 0,
        vz: 0,
        homeX: x,
        homeZ: z,
        baseAltitude: sample.height,
        stateTimer: 2.5 + phaseSeed * 3.0,
        animPhase: phaseSeed * 6.28,
        soundCooldown: 0,
      },
      chunkKey,
      group: root,
      bodyMesh: body,
      headPivot,
    };
  }

  private spawnFox(
    id: string,
    chunkKey: string,
    x: number,
    z: number,
    phaseSeed: number
  ): ActiveAnimalVisual | null {
    const sample = this.heightfield.sampleTerrain(x, z);
    if (sample.isWater) return null;

    const root = new THREE.Group();
    const body = new THREE.Mesh(this.foxBodyHeadGeo, this.foxMat);
    root.add(body);

    const tailPivot = new THREE.Group();
    tailPivot.position.set(0, 0.44, -0.36);
    const tail = new THREE.Mesh(this.foxTailGeo, this.foxTailGlowMat);
    tailPivot.add(tail);
    root.add(tailPivot);

    root.position.set(x, sample.height, z);

    return {
      entity: {
        id,
        species: 'fox',
        state: 'wander',
        x,
        y: sample.height,
        z,
        yaw: phaseSeed * Math.PI * 2,
        vx: 0,
        vz: 0,
        homeX: x,
        homeZ: z,
        baseAltitude: sample.height,
        stateTimer: 3.0,
        animPhase: phaseSeed * 6.28,
        soundCooldown: 0,
      },
      chunkKey,
      group: root,
      bodyMesh: body,
      tailPivot,
    };
  }

  private spawnCrow(
    id: string,
    chunkKey: string,
    x: number,
    z: number,
    startFlying: boolean,
    phaseSeed: number
  ): ActiveAnimalVisual {
    const groundY = this.heightfield.getHeight(x, z);
    const baseAltitude = groundY + 6.5 + phaseSeed * 3.0;

    const root = new THREE.Group();
    const body = new THREE.Mesh(this.crowSilhouetteGeo, this.crowMat);
    root.add(body);

    root.position.set(x, startFlying ? baseAltitude : groundY + 3.4, z);

    return {
      entity: {
        id,
        species: 'crow',
        state: startFlying ? 'circle_fly' : 'perch',
        x,
        y: startFlying ? baseAltitude : groundY + 3.4,
        z,
        yaw: phaseSeed * Math.PI * 2,
        vx: 0,
        vz: 0,
        homeX: x,
        homeZ: z,
        baseAltitude,
        stateTimer: startFlying ? 12.0 : 0,
        animPhase: phaseSeed * 6.28,
        soundCooldown: 0,
      },
      chunkKey,
      group: root,
      bodyMesh: body,
    };
  }

  public getActiveCount(): number {
    return this.allAnimals.length + Math.min(this.allGlowEntities.length, MAX_GLOW_INSTANCES);
  }

  public getFleeingCount(): number {
    let count = 0;
    for (let i = 0; i < this.allAnimals.length; i++) {
      if (this.allAnimals[i].entity.state === 'flee') count++;
    }
    return count;
  }

  public update(dt: number, elapsedTime: number, stimulus: WildlifeStimulus): void {
    if (this.disposed) return;

    const getHeight = (x: number, z: number): number => this.heightfield.getHeight(x, z);
    const isWater = (x: number, z: number): boolean =>
      this.heightfield.getHeight(x, z) <= this.heightfield.waterLevel + 0.1;

    // 1. Update Vertebrate Animals (Deer, Foxes, Crows)
    for (let i = 0; i < this.allAnimals.length; i++) {
      const animal = this.allAnimals[i];
      const e = animal.entity;
      const distSq = (e.x - stimulus.playerX) ** 2 + (e.z - stimulus.playerZ) ** 2;
      const visible = distSq <= 40 * 40;
      animal.group.visible = visible;
      if (!visible) continue;

      const triggerCue = stepWildlifeEntityAi(e, stimulus, dt, getHeight, isWater);
      if (triggerCue && this.onSoundCue && (e.species === 'deer' || e.species === 'fox' || e.species === 'crow')) {
        this.onSoundCue({ species: e.species, x: e.x, y: e.y, z: e.z });
      }

      animal.group.position.set(e.x, e.y, e.z);
      animal.group.rotation.y = e.yaw;

      if (e.species === 'deer') {
        if (animal.headPivot) {
          const targetPitch = e.state === 'graze' ? 0.82 + Math.sin(e.animPhase) * 0.10 : e.state === 'alert' ? -0.12 : 0.06;
          animal.headPivot.rotation.x += (targetPitch - animal.headPivot.rotation.x) * Math.min(1, dt * 8.0);
        }
        if (animal.bodyMesh) {
          // Subtle galloping bounce when fleeing/wandering (zero extra meshes!)
          animal.bodyMesh.position.y =
            e.state === 'flee' ? Math.abs(Math.sin(e.animPhase)) * 0.22 : e.state === 'wander' ? Math.abs(Math.sin(e.animPhase)) * 0.05 : 0;
        }
      } else if (e.species === 'fox' && animal.tailPivot) {
        animal.tailPivot.rotation.y = Math.sin(elapsedTime * 4.5 + e.animPhase) * 0.28;
      } else if (e.species === 'crow' && animal.bodyMesh) {
        const bank = e.state === 'circle_fly' ? Math.sin(elapsedTime * 8.5 + e.animPhase) * 0.28 : 0.0;
        animal.bodyMesh.rotation.z = bank;
        animal.bodyMesh.scale.y = e.state === 'circle_fly' ? 0.8 + Math.abs(Math.sin(elapsedTime * 11.5 + e.animPhase)) * 0.7 : 1.0;
      }
    }

    // 2. Update Batched Fireflies & Koi (1 InstancedMesh draw call total)
    let placed = 0;
    for (let i = 0; i < this.allGlowEntities.length && placed < MAX_GLOW_INSTANCES; i++) {
      const g = this.allGlowEntities[i];
      const distSq = (g.x - stimulus.playerX) ** 2 + (g.z - stimulus.playerZ) ** 2;
      if (distSq > 40 * 40) continue;

      stepWildlifeEntityAi(g, stimulus, dt, getHeight, isWater);
      const pulse = 0.72 + 0.38 * Math.sin(elapsedTime * 3.8 + g.animPhase);
      _dummy.position.set(g.x, g.y, g.z);
      _dummy.rotation.set(0, g.animPhase, 0);
      if (g.species === 'koi') {
        _dummy.scale.set(0.75, 0.45, 2.2);
        _tmpColor.setRGB(1.95, 0.78, 0.28);
      } else {
        _dummy.scale.set(pulse, pulse, pulse);
        _tmpColor.setRGB(1.45 * pulse, 1.95 * pulse, 0.85 * pulse);
      }
      _dummy.updateMatrix();
      this.glowInstanced.setMatrixAt(placed, _dummy.matrix);
      this.glowInstanced.setColorAt(placed, _tmpColor);
      placed++;
    }

    this.glowInstanced.count = placed;
    this.glowInstanced.instanceMatrix.needsUpdate = true;
    if (this.glowInstanced.instanceColor) this.glowInstanced.instanceColor.needsUpdate = true;
  }

  public setWireframe(wireframe: boolean): void {
    this.deerMat.wireframe = wireframe;
    this.foxMat.wireframe = wireframe;
    this.crowMat.wireframe = wireframe;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.allAnimals.length = 0;
    this.animalsByChunk.clear();
    this.allGlowEntities.length = 0;
    this.glowEntitiesByChunk.clear();
    this.group.clear();

    this.deerTorsoLegsGeo.dispose();
    this.deerHeadAntlersGeo.dispose();
    this.foxBodyHeadGeo.dispose();
    this.foxTailGeo.dispose();
    this.crowSilhouetteGeo.dispose();
    this.glowGeo.dispose();
    this.deerMat.dispose();
    this.foxMat.dispose();
    this.foxTailGlowMat.dispose();
    this.crowMat.dispose();
    this.glowMat.dispose();
  }
}
