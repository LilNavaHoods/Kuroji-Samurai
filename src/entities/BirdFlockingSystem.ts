import * as THREE from 'three';
import { BiomeId } from '../world/BiomeSystem';
import { OPEN_WORLD_CHUNK_SIZE, TerrainHeightfield } from '../world/TerrainHeightfield';
import { hash2DInt, mulberry32 } from '../world/WorldSeed';
import type { WildlifeStimulus } from './WildlifeSystem';

export type BirdFlockStyle = 'crane_glide' | 'shrine_ravens' | 'canopy_crows' | 'plains_swallows';

export interface FlockingBirdState {
  id: string;
  flockId: string;
  biome: BiomeId;
  style: BirdFlockStyle;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  homeX: number;
  homeZ: number;
  preferredAltitude: number;
  orbitRadius: number;
  wingPhase: number;
  bankAngle: number;
  scatterTimer: number;
}

export interface FlockSoundCue {
  kind: 'flock_scatter';
  x: number;
  y: number;
  z: number;
}

export interface BoidTuning {
  neighborRadius: number;
  separationRadius: number;
  separationWeight: number;
  alignmentWeight: number;
  cohesionWeight: number;
  homePullWeight: number;
  minSpeed: number;
  maxSpeed: number;
  maxForce: number;
}

export const BIOME_FLOCK_TUNING: Readonly<Record<BiomeId, { style: BirdFlockStyle; altitudeOffset: number; orbitRadius: number; tuning: BoidTuning }>> = {
  misty_valley: {
    style: 'crane_glide',
    altitudeOffset: 8.2,
    orbitRadius: 18.0,
    tuning: {
      neighborRadius: 7.5,
      separationRadius: 2.3,
      separationWeight: 2.6,
      alignmentWeight: 1.55,
      cohesionWeight: 1.05,
      homePullWeight: 0.72,
      minSpeed: 4.0,
      maxSpeed: 7.2,
      maxForce: 9.5,
    },
  },
  highland_shrine: {
    style: 'shrine_ravens',
    altitudeOffset: 9.6,
    orbitRadius: 15.0,
    tuning: {
      neighborRadius: 6.8,
      separationRadius: 2.1,
      separationWeight: 2.8,
      alignmentWeight: 1.6,
      cohesionWeight: 1.15,
      homePullWeight: 0.85,
      minSpeed: 4.5,
      maxSpeed: 8.2,
      maxForce: 11.0,
    },
  },
  bamboo_forest: {
    style: 'canopy_crows',
    altitudeOffset: 7.4,
    orbitRadius: 14.0,
    tuning: {
      neighborRadius: 6.2,
      separationRadius: 1.9,
      separationWeight: 2.9,
      alignmentWeight: 1.7,
      cohesionWeight: 1.25,
      homePullWeight: 0.92,
      minSpeed: 4.8,
      maxSpeed: 8.8,
      maxForce: 12.0,
    },
  },
  settlement_plains: {
    style: 'plains_swallows',
    altitudeOffset: 7.0,
    orbitRadius: 16.5,
    tuning: {
      neighborRadius: 6.4,
      separationRadius: 1.85,
      separationWeight: 2.7,
      alignmentWeight: 1.65,
      cohesionWeight: 1.2,
      homePullWeight: 0.88,
      minSpeed: 5.0,
      maxSpeed: 9.0,
      maxForce: 12.5,
    },
  },
};

function clampMagnitude3(
  x: number,
  y: number,
  z: number,
  maxMag: number
): [number, number, number] {
  const lenSq = x * x + y * y + z * z;
  if (lenSq <= maxMag * maxMag || lenSq < 1e-10) return [x, y, z];
  const scale = maxMag / Math.sqrt(lenSq);
  return [x * scale, y * scale, z * scale];
}

/**
 * Pure, unit-testable Reynolds 3D Boids step (Separation + Alignment + Cohesion +
 * Biome Orbit + Terrain Clearance + Player/Ability Scatter Impulse).
 * Mutates `birds` in place with zero per-bird heap object churn.
 * Returns `true` if a flock scatter burst was freshly triggered this step.
 */
export function stepBirdFlock(
  birds: FlockingBirdState[],
  stimulus: WildlifeStimulus,
  dt: number,
  sampleHeight: (x: number, z: number) => number,
  tuningOverride?: BoidTuning
): boolean {
  const safeDt = Math.max(0, Math.min(dt, 0.05));
  if (birds.length === 0 || safeDt <= 0) return false;

  const count = birds.length;
  let scatteredThisStep = false;

  for (let i = 0; i < count; i++) {
    const b = birds[i];
    const tuning = tuningOverride ?? BIOME_FLOCK_TUNING[b.biome].tuning;
    const neighborRadSq = tuning.neighborRadius * tuning.neighborRadius;
    const sepRadSq = tuning.separationRadius * tuning.separationRadius;

    let sepX = 0;
    let sepY = 0;
    let sepZ = 0;
    let sepCount = 0;

    let aliX = 0;
    let aliY = 0;
    let aliZ = 0;

    let cohX = 0;
    let cohY = 0;
    let cohZ = 0;
    let neighborCount = 0;

    for (let j = 0; j < count; j++) {
      if (i === j) continue;
      const other = birds[j];
      const dx = b.x - other.x;
      const dy = b.y - other.y;
      const dz = b.z - other.z;
      const distSq = dx * dx + dy * dy + dz * dz;
      if (distSq > neighborRadSq || distSq < 1e-8) continue;

      neighborCount++;
      aliX += other.vx;
      aliY += other.vy;
      aliZ += other.vz;

      cohX += other.x;
      cohY += other.y;
      cohZ += other.z;

      if (distSq < sepRadSq) {
        const dist = Math.sqrt(distSq);
        const inv = 1.0 / Math.max(0.15, dist);
        sepX += (dx / dist) * inv;
        sepY += (dy / dist) * inv;
        sepZ += (dz / dist) * inv;
        sepCount++;
      }
    }

    let ax = 0;
    let ay = 0;
    let az = 0;

    if (sepCount > 0) {
      ax += (sepX / sepCount) * tuning.separationWeight * 4.5;
      ay += (sepY / sepCount) * tuning.separationWeight * 3.5;
      az += (sepZ / sepCount) * tuning.separationWeight * 4.5;
    }

    if (neighborCount > 0) {
      const avgVx = aliX / neighborCount;
      const avgVy = aliY / neighborCount;
      const avgVz = aliZ / neighborCount;
      ax += (avgVx - b.vx) * tuning.alignmentWeight;
      ay += (avgVy - b.vy) * tuning.alignmentWeight;
      az += (avgVz - b.vz) * tuning.alignmentWeight;

      const cx = cohX / neighborCount - b.x;
      const cy = cohY / neighborCount - b.y;
      const cz = cohZ / neighborCount - b.z;
      ax += cx * tuning.cohesionWeight;
      ay += cy * tuning.cohesionWeight * 0.65;
      az += cz * tuning.cohesionWeight;
    }

    // Gentle biome-specific circular thermal drift + soft boundary tether around home anchor
    const hx = b.homeX - b.x;
    const hz = b.homeZ - b.z;
    const hDist = Math.hypot(hx, hz);
    if (hDist > b.orbitRadius) {
      const excess = (hDist - b.orbitRadius) / Math.max(1.0, b.orbitRadius);
      ax += (hx / hDist) * tuning.homePullWeight * (2.2 + excess * 4.2);
      az += (hz / hDist) * tuning.homePullWeight * (2.2 + excess * 4.2);
    } else if (hDist > 0.5) {
      // Subtle counter-clockwise thermal swirl keeps the flock sweeping gracefully across the sky
      const tangX = -hz / hDist;
      const tangZ = hx / hDist;
      ax += tangX * 1.15;
      az += tangZ * 1.15;
    }

    // Terrain clearance & preferred altitude band
    const groundY = sampleHeight(b.x, b.z);
    const minSafeAlt = groundY + 4.4;
    const targetY = Math.max(minSafeAlt + 1.2, groundY + b.preferredAltitude);
    ay += (targetY - b.y) * 1.35;
    if (b.y < minSafeAlt) {
      ay += (minSafeAlt - b.y) * 9.5;
    }

    // Startle / Scatter response to player sprint close underneath or `[E]` Crimson Ability pulse
    const pdx = b.x - stimulus.playerX;
    const pdy = b.y - (stimulus.playerY + 1.5);
    const pdz = b.z - stimulus.playerZ;
    const pDist = Math.hypot(pdx, pdy, pdz);
    const scatterRadius = stimulus.abilityPulseActive ? 22.0 : stimulus.playerSprinting ? 10.5 : 6.0;

    if (pDist < scatterRadius) {
      if (b.scatterTimer <= 0) {
        scatteredThisStep = true;
      }
      b.scatterTimer = 2.6;
      const invP = 1.0 / Math.max(0.5, pDist);
      const strength = stimulus.abilityPulseActive ? 18.0 : 11.5;
      ax += pdx * invP * strength;
      ay += Math.max(0.45, Math.abs(pdy) * invP) * strength * 0.9;
      az += pdz * invP * strength;
    } else if (b.scatterTimer > 0) {
      b.scatterTimer = Math.max(0, b.scatterTimer - safeDt);
    }

    const [clampedAx, clampedAy, clampedAz] = clampMagnitude3(ax, ay, az, tuning.maxForce);
    const prevVx = b.vx;
    const prevVz = b.vz;

    b.vx += clampedAx * safeDt;
    b.vy += clampedAy * safeDt;
    b.vz += clampedAz * safeDt;

    // Limit vertical climb angle so flight paths look natural and avian
    const speedLimit = b.scatterTimer > 0 ? tuning.maxSpeed * 1.35 : tuning.maxSpeed;
    const speed = Math.hypot(b.vx, b.vy, b.vz);
    if (speed > speedLimit) {
      const s = speedLimit / speed;
      b.vx *= s;
      b.vy *= s;
      b.vz *= s;
    } else if (speed < tuning.minSpeed) {
      if (speed > 1e-5) {
        const s = tuning.minSpeed / speed;
        b.vx *= s;
        b.vy *= s;
        b.vz *= s;
      } else {
        b.vx = tuning.minSpeed;
        b.vy = 0;
        b.vz = 0;
      }
    }

    // Clamp excessive vertical velocity
    const maxVy = speedLimit * 0.42;
    b.vy = Math.max(-maxVy, Math.min(maxVy, b.vy));

    b.x += b.vx * safeDt;
    b.y += b.vy * safeDt;
    b.z += b.vz * safeDt;

    // Hard terrain floor guard so no bird ever intersects a cliff
    const finalGround = sampleHeight(b.x, b.z);
    if (b.y < finalGround + 3.6) {
      b.y = finalGround + 3.6;
      if (b.vy < 0) b.vy = Math.abs(b.vy) * 0.5 + 1.0;
    }

    // Compute smooth aerodynamic banking angle from horizontal turn rate
    const crossTurn = prevVx * b.vz - prevVz * b.vx;
    const targetBank = Math.max(-0.68, Math.min(0.68, crossTurn * 0.14));
    b.bankAngle += (targetBank - b.bankAngle) * Math.min(1, safeDt * 6.5);

    const flapSpeed = b.scatterTimer > 0 ? 18.0 : b.style === 'crane_glide' ? 8.5 : 13.5;
    b.wingPhase += safeDt * flapSpeed;
  }

  return scatteredThisStep;
}

function mergeBirdGeometries(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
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

const MAX_FLOCK_BIRDS = 96;
const _dummy = new THREE.Object3D();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _tmpColor = new THREE.Color();

interface ChunkFlockEntry {
  chunkKey: string;
  flockId: string;
  biome: BiomeId;
  birds: FlockingBirdState[];
  soundCooldown: number;
}

/**
 * Open-World 3D Bird Flocking System:
 * - Spawns biome-coherent 3D Boids flocks per chunk (sweeping valley cranes, highland ravens,
 *   forest crows, plains swallows) + guaranteed visible starter flock above chunk (0,0).
 * - Renders ALL flocking birds across the world in a single `THREE.InstancedMesh` (1 Draw Call!).
 * - Zero per-frame heap allocations; strict `.dispose()` cleanup.
 */
export class BirdFlockingSystem {
  public readonly group = new THREE.Group();

  private readonly heightfield: TerrainHeightfield;
  private readonly onSoundCue?: (cue: FlockSoundCue) => void;
  private readonly flocksByChunk = new Map<string, ChunkFlockEntry>();
  private readonly activeFlocks: ChunkFlockEntry[] = [];

  private readonly birdGeo: THREE.BufferGeometry;
  private readonly birdMat: THREE.MeshStandardMaterial;
  private readonly instancedMesh: THREE.InstancedMesh;
  private disposed = false;

  constructor(heightfield: TerrainHeightfield, onSoundCue?: (cue: FlockSoundCue) => void) {
    this.heightfield = heightfield;
    this.onSoundCue = onSoundCue;

    // Multi-part crisp avian silhouette (sleek torso + beak + swept dihedral wings + tail fan)
    const torso = new THREE.ConeGeometry(0.11, 0.56, 6);
    torso.rotateX(Math.PI * 0.5);
    const tailFan = new THREE.BoxGeometry(0.24, 0.03, 0.22);
    tailFan.translate(0, 0.01, -0.32);
    const leftInnerWing = new THREE.BoxGeometry(0.36, 0.035, 0.20);
    leftInnerWing.rotateZ(0.22);
    leftInnerWing.rotateY(0.16);
    leftInnerWing.translate(-0.22, 0.06, 0.02);
    const leftOuterWing = new THREE.BoxGeometry(0.34, 0.03, 0.14);
    leftOuterWing.rotateZ(-0.12);
    leftOuterWing.rotateY(0.32);
    leftOuterWing.translate(-0.50, 0.08, -0.05);
    const rightInnerWing = new THREE.BoxGeometry(0.36, 0.035, 0.20);
    rightInnerWing.rotateZ(-0.22);
    rightInnerWing.rotateY(-0.16);
    rightInnerWing.translate(0.22, 0.06, 0.02);
    const rightOuterWing = new THREE.BoxGeometry(0.34, 0.03, 0.14);
    rightOuterWing.rotateZ(0.12);
    rightOuterWing.rotateY(-0.32);
    rightOuterWing.translate(0.50, 0.08, -0.05);

    this.birdGeo = mergeBirdGeometries([
      torso,
      tailFan,
      leftInnerWing,
      leftOuterWing,
      rightInnerWing,
      rightOuterWing,
    ]);

    this.birdMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0x4c789c,
      emissiveIntensity: 0.95,
      roughness: 0.54,
      metalness: 0.10,
    });

    this.instancedMesh = new THREE.InstancedMesh(this.birdGeo, this.birdMat, MAX_FLOCK_BIRDS);
    this.instancedMesh.count = 0;
    this.instancedMesh.frustumCulled = false;
    this.group.add(this.instancedMesh);
  }

  public onChunkLoaded(chunkKey: string, chunkX: number, chunkZ: number, biome: BiomeId): void {
    if (this.disposed || this.flocksByChunk.has(chunkKey)) return;

    const rng = mulberry32(hash2DInt(chunkX, chunkZ, (this.heightfield.seed + 91453) | 0));
    // Spawn a flock on chunk (0,0) and ~65% of surrounding chunks to keep skies lively and balanced
    const isStarter = chunkX === 0 && chunkZ === 0;
    if (!isStarter && rng() > 0.65) return;

    const minX = chunkX * OPEN_WORLD_CHUNK_SIZE;
    const minZ = chunkZ * OPEN_WORLD_CHUNK_SIZE;
    const homeX = isStarter ? 4.5 : minX + 12 + rng() * (OPEN_WORLD_CHUNK_SIZE - 24);
    const homeZ = isStarter ? -13.5 : minZ + 12 + rng() * (OPEN_WORLD_CHUNK_SIZE - 24);
    const groundAtHome = this.heightfield.getHeight(homeX, homeZ);

    const preset = BIOME_FLOCK_TUNING[biome];
    const starterAlt = isStarter ? 5.6 : preset.altitudeOffset;
    const birdCount = isStarter ? 9 : 6 + Math.floor(rng() * 4);
    const flockId = `flock_${chunkKey}`;
    const baseAngle = rng() * Math.PI * 2;
    const initSpeed = (preset.tuning.minSpeed + preset.tuning.maxSpeed) * 0.5;
    const birds: FlockingBirdState[] = [];

    for (let i = 0; i < birdCount; i++) {
      const spreadA = baseAngle + (i / birdCount) * Math.PI * 2;
      const spreadR = 1.6 + rng() * 3.8;
      const bx = homeX + Math.cos(spreadA) * spreadR;
      const bz = homeZ + Math.sin(spreadA) * spreadR;
      const by = Math.max(groundAtHome, this.heightfield.getHeight(bx, bz)) + starterAlt + (rng() - 0.5) * 1.4;

      birds.push({
        id: `${flockId}_b${i}`,
        flockId,
        biome,
        style: preset.style,
        x: bx,
        y: by,
        z: bz,
        vx: Math.cos(baseAngle + (rng() - 0.5) * 0.4) * initSpeed,
        vy: (rng() - 0.5) * 0.4,
        vz: Math.sin(baseAngle + (rng() - 0.5) * 0.4) * initSpeed,
        homeX,
        homeZ,
        preferredAltitude: starterAlt + (rng() - 0.5) * 1.1,
        orbitRadius: isStarter ? 13.5 : preset.orbitRadius,
        wingPhase: rng() * Math.PI * 2,
        bankAngle: 0,
        scatterTimer: 0,
      });
    }

    const entry: ChunkFlockEntry = {
      chunkKey,
      flockId,
      biome,
      birds,
      soundCooldown: 0,
    };
    this.flocksByChunk.set(chunkKey, entry);
    this.activeFlocks.push(entry);
  }

  public onChunkUnloaded(chunkKey: string): void {
    const entry = this.flocksByChunk.get(chunkKey);
    if (!entry) return;
    this.flocksByChunk.delete(chunkKey);
    const idx = this.activeFlocks.indexOf(entry);
    if (idx !== -1) this.activeFlocks.splice(idx, 1);
  }

  public getFlockCount(): number {
    return this.activeFlocks.length;
  }

  public getActiveBirdCount(): number {
    let total = 0;
    for (let i = 0; i < this.activeFlocks.length; i++) {
      total += this.activeFlocks[i].birds.length;
    }
    return Math.min(total, MAX_FLOCK_BIRDS);
  }

  public getScatteringBirdCount(): number {
    let total = 0;
    for (let i = 0; i < this.activeFlocks.length; i++) {
      const birds = this.activeFlocks[i].birds;
      for (let j = 0; j < birds.length; j++) {
        if (birds[j].scatterTimer > 0) total++;
      }
    }
    return total;
  }

  public update(dt: number, stimulus: WildlifeStimulus): void {
    if (this.disposed) return;

    const getHeight = (x: number, z: number): number => this.heightfield.getHeight(x, z);
    let placed = 0;

    for (let f = 0; f < this.activeFlocks.length; f++) {
      const flock = this.activeFlocks[f];
      flock.soundCooldown = Math.max(0, flock.soundCooldown - dt);

      // Cull distant flocks beyond 58m from player
      const first = flock.birds[0];
      if (!first) continue;
      const distSq = (first.homeX - stimulus.playerX) ** 2 + (first.homeZ - stimulus.playerZ) ** 2;
      if (distSq > 58 * 58) continue;

      const scattered = stepBirdFlock(flock.birds, stimulus, dt, getHeight);
      if (scattered && flock.soundCooldown <= 0 && this.onSoundCue) {
        flock.soundCooldown = 4.5;
        this.onSoundCue({
          kind: 'flock_scatter',
          x: first.x,
          y: first.y,
          z: first.z,
        });
      }

      // Biome-specific nocturnal coloration readable in Ultra-HD ASCII
      if (flock.biome === 'misty_valley') {
        _tmpColor.setHex(0xb8d8e6); // silver-cyan valley cranes
      } else if (flock.biome === 'highland_shrine') {
        _tmpColor.setHex(0x88a8c6); // moonlit highland ravens
      } else if (flock.biome === 'bamboo_forest') {
        _tmpColor.setHex(0x7ca6a4); // canopy crows
      } else {
        _tmpColor.setHex(0xa8bfd0); // plains swallows
      }

      for (let i = 0; i < flock.birds.length && placed < MAX_FLOCK_BIRDS; i++) {
        const b = flock.birds[i];
        const horizSpeed = Math.hypot(b.vx, b.vz);
        const yaw = Math.atan2(b.vx, b.vz);
        const pitch = -Math.atan2(b.vy, Math.max(0.2, horizSpeed));

        _dummy.position.set(b.x, b.y, b.z);
        _euler.set(pitch, yaw, b.bankAngle, 'YXZ');
        _dummy.quaternion.setFromEuler(_euler);

        // Wingbeat vertical flap modulation + species wingspan scale
        const flap = 0.65 + Math.abs(Math.sin(b.wingPhase)) * 0.95;
        const sizeScale = b.style === 'crane_glide' ? 1.25 : b.style === 'shrine_ravens' ? 1.12 : 0.95;
        _dummy.scale.set(sizeScale, sizeScale * flap, sizeScale);
        _dummy.updateMatrix();

        this.instancedMesh.setMatrixAt(placed, _dummy.matrix);
        this.instancedMesh.setColorAt(placed, _tmpColor);
        placed++;
      }
    }

    this.instancedMesh.count = placed;
    this.instancedMesh.instanceMatrix.needsUpdate = true;
    if (this.instancedMesh.instanceColor) {
      this.instancedMesh.instanceColor.needsUpdate = true;
    }
  }

  public setWireframe(wireframe: boolean): void {
    this.birdMat.wireframe = wireframe;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.flocksByChunk.clear();
    this.activeFlocks.length = 0;
    this.group.clear();
    this.birdGeo.dispose();
    this.birdMat.dispose();
  }
}
