import * as THREE from 'three';
import { AsciiSurfaceMaterial, SceneLightRegistry } from '../graphics/AsciiSurfaceMaterial';
import { GlyphAtlasGenerator } from '../graphics/GlyphAtlasGenerator';
import type { ProceduralTextureLibrary } from '../graphics/ProceduralTextureLibrary';
import { SURFACE_HERO_RAMP } from '../graphics/asciiMath';
import { BiomeId } from '../world/BiomeSystem';
import { OPEN_WORLD_CHUNK_SIZE, TerrainHeightfield } from '../world/TerrainHeightfield';
import { hash2DInt, mulberry32 } from '../world/WorldSeed';
import type { WildlifeStimulus } from './wildlifeAi';
import {
  BIOME_FLOCK_TUNING,
  stepBirdFlock,
  type BirdFlockStyle,
  type BoidTuning,
  type FlockSoundCue,
  type FlockingBirdState,
} from './birdFlockAi';

export {
  BIOME_FLOCK_TUNING,
  stepBirdFlock,
  type BirdFlockStyle,
  type BoidTuning,
  type FlockSoundCue,
  type FlockingBirdState,
};

export interface BirdFlockingSystemOptions {
  atlas?: GlyphAtlasGenerator;
  lightRegistry?: SceneLightRegistry;
  pbrTextures?: ProceduralTextureLibrary;
  onSoundCue?: (cue: FlockSoundCue) => void;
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
  const uvs = new Float32Array(totalVerts * 2);
  let offset = 0;

  for (let i = 0; i < nonIndexed.length; i++) {
    const p = nonIndexed[i].getAttribute('position');
    const n = nonIndexed[i].getAttribute('normal');
    const u = nonIndexed[i].getAttribute('uv');
    positions.set(p.array as Float32Array, offset * 3);
    normals.set(n.array as Float32Array, offset * 3);
    if (u) {
      uvs.set(u.array as Float32Array, offset * 2);
    }
    offset += p.count;
    nonIndexed[i].dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  return merged;
}

const MAX_FLOCK_BIRDS = 54;
const MAX_ACTIVE_FLOCKS = 7;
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
 * Biome-Bound 100% ASCII 3D Bird Flocking System:
 * - Renders ALL flocking birds in a single `THREE.InstancedMesh` using `AsciiSurfaceMaterial`
 *   (`ravenSilhouette` preset) — zero bright white plastic silhouettes, 1 Draw Call total!
 * - Primary crow flocks inhabit `shadow_forest`, with sparse high ravens over `highland_cliffs`
 *   and cranes gliding over `misty_wetlands`.
 */
export class BirdFlockingSystem {
  public readonly group = new THREE.Group();

  private readonly heightfield: TerrainHeightfield;
  private readonly onSoundCue?: (cue: FlockSoundCue) => void;
  private readonly ownedAtlas: GlyphAtlasGenerator | null;
  private readonly ownsLightRegistry: boolean;
  private readonly lightRegistry: SceneLightRegistry;
  private readonly flocksByChunk = new Map<string, ChunkFlockEntry>();
  private readonly activeFlocks: ChunkFlockEntry[] = [];

  private readonly birdGeo: THREE.BufferGeometry;
  private readonly birdMat: AsciiSurfaceMaterial;
  private readonly instancedMesh: THREE.InstancedMesh;
  private disposed = false;

  constructor(
    heightfield: TerrainHeightfield,
    optionsOrCallback?: BirdFlockingSystemOptions | ((cue: FlockSoundCue) => void)
  ) {
    this.heightfield = heightfield;
    const opts: BirdFlockingSystemOptions =
      typeof optionsOrCallback === 'function'
        ? { onSoundCue: optionsOrCallback }
        : (optionsOrCallback ?? {});
    this.onSoundCue = opts.onSoundCue;

    if (opts.lightRegistry) {
      this.lightRegistry = opts.lightRegistry;
      this.ownsLightRegistry = false;
    } else {
      this.lightRegistry = new SceneLightRegistry();
      this.ownsLightRegistry = true;
    }

    if (opts.atlas) {
      this.ownedAtlas = null;
    } else {
      this.ownedAtlas = GlyphAtlasGenerator.createSurfaceStripAtlas(SURFACE_HERO_RAMP, 2);
    }
    const surfaceAtlas = opts.atlas ?? this.ownedAtlas!;

    // Crisp avian silhouette (sleek torso + head + beak + tail fan + swept dihedral wings)
    const torso = new THREE.ConeGeometry(0.11, 0.56, 7);
    torso.rotateX(Math.PI * 0.5);
    const head = new THREE.SphereGeometry(0.075, 7, 6);
    head.translate(0, 0.03, 0.28);
    const beak = new THREE.ConeGeometry(0.032, 0.14, 5);
    beak.rotateX(Math.PI * 0.5);
    beak.translate(0, 0.02, 0.39);
    const tailFan = new THREE.BoxGeometry(0.26, 0.028, 0.24);
    tailFan.translate(0, 0.01, -0.33);
    const leftInnerWing = new THREE.BoxGeometry(0.36, 0.035, 0.2);
    leftInnerWing.rotateZ(0.22);
    leftInnerWing.rotateY(0.16);
    leftInnerWing.translate(-0.22, 0.06, 0.02);
    const leftOuterWing = new THREE.BoxGeometry(0.34, 0.03, 0.14);
    leftOuterWing.rotateZ(-0.12);
    leftOuterWing.rotateY(0.32);
    leftOuterWing.translate(-0.5, 0.08, -0.05);
    const rightInnerWing = new THREE.BoxGeometry(0.36, 0.035, 0.2);
    rightInnerWing.rotateZ(-0.22);
    rightInnerWing.rotateY(-0.16);
    rightInnerWing.translate(0.22, 0.06, 0.02);
    const rightOuterWing = new THREE.BoxGeometry(0.34, 0.03, 0.14);
    rightOuterWing.rotateZ(0.12);
    rightOuterWing.rotateY(-0.32);
    rightOuterWing.translate(0.5, 0.08, -0.05);

    this.birdGeo = mergeBirdGeometries([
      torso,
      head,
      beak,
      tailFan,
      leftInnerWing,
      leftOuterWing,
      rightInnerWing,
      rightOuterWing,
    ]);

    // 100% AsciiSurfaceMaterial (`ravenSilhouette`) with InstancedMesh + 512 PBR plumage support
    this.birdMat = new AsciiSurfaceMaterial({
      atlas: surfaceAtlas,
      lightRegistry: this.lightRegistry,
      preset: 'ravenSilhouette',
      pbrSet: opts.pbrTextures?.organicFurFeather,
      normalScale: 1.05,
      side: THREE.DoubleSide,
    });

    this.instancedMesh = new THREE.InstancedMesh(this.birdGeo, this.birdMat, MAX_FLOCK_BIRDS);
    this.instancedMesh.count = 0;
    this.instancedMesh.frustumCulled = false;
    this.instancedMesh.userData.skipNormalPass = true;
    this.group.add(this.instancedMesh);
  }

  public onChunkLoaded(chunkKey: string, chunkX: number, chunkZ: number, biome: BiomeId): void {
    if (this.disposed || this.flocksByChunk.has(chunkKey)) return;
    if (this.activeFlocks.length >= MAX_ACTIVE_FLOCKS) return;

    const rng = mulberry32(hash2DInt(chunkX, chunkZ, (this.heightfield.seed + 91453) | 0));
    const isStarter = chunkX === 0 && chunkZ === 0;

    // Biome-bound avian density: crow flocks concentrated in `shadow_forest`, sparse high birds elsewhere
    const spawnChance =
      biome === 'shadow_forest'
        ? 0.72
        : biome === 'highland_cliffs' || biome === 'snowy_highlands'
          ? 0.36
          : biome === 'misty_wetlands' || biome === 'coastal_beach'
            ? 0.34
            : biome === 'savanna'
              ? 0.24
              : 0.16;
    if (!isStarter && rng() > spawnChance) return;

    const minX = chunkX * OPEN_WORLD_CHUNK_SIZE;
    const minZ = chunkZ * OPEN_WORLD_CHUNK_SIZE;
    const homeX = isStarter ? 4.5 : minX + 12 + rng() * (OPEN_WORLD_CHUNK_SIZE - 24);
    const homeZ = isStarter ? -13.5 : minZ + 12 + rng() * (OPEN_WORLD_CHUNK_SIZE - 24);
    const groundAtHome = this.heightfield.getHeight(homeX, homeZ);

    const preset = BIOME_FLOCK_TUNING[biome];
    const starterAlt = isStarter ? 6.8 : preset.altitudeOffset;
    const birdCount = isStarter ? 7 : 5 + Math.floor(rng() * 3);
    const flockId = `flock_${chunkKey}`;
    const baseAngle = rng() * Math.PI * 2;
    const initSpeed = (preset.tuning.minSpeed + preset.tuning.maxSpeed) * 0.5;
    const birds: FlockingBirdState[] = [];

    for (let i = 0; i < birdCount; i++) {
      const spreadA = baseAngle + (i / birdCount) * Math.PI * 2;
      const spreadR = 1.6 + rng() * 3.8;
      const bx = homeX + Math.cos(spreadA) * spreadR;
      const bz = homeZ + Math.sin(spreadA) * spreadR;
      const by =
        Math.max(groundAtHome, this.heightfield.getHeight(bx, bz)) +
        starterAlt +
        (rng() - 0.5) * 1.4;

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
        orbitRadius: isStarter ? 14.5 : preset.orbitRadius,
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

      // Subtle nocturnal ink modulation over `ravenSilhouette` ASCII material
      if (flock.biome === 'misty_wetlands') {
        _tmpColor.setHex(0x9fbcc8);
      } else if (flock.biome === 'highland_cliffs') {
        _tmpColor.setHex(0x889eb4);
      } else if (flock.biome === 'shadow_forest') {
        _tmpColor.setHex(0x7c96a4);
      } else {
        _tmpColor.setHex(0x94aab8);
      }

      for (let i = 0; i < flock.birds.length && placed < MAX_FLOCK_BIRDS; i++) {
        const b = flock.birds[i];
        const horizSpeed = Math.hypot(b.vx, b.vz);
        const yaw = Math.atan2(b.vx, b.vz);
        const pitch = -Math.atan2(b.vy, Math.max(0.2, horizSpeed));

        _dummy.position.set(b.x, b.y, b.z);
        _euler.set(pitch, yaw, b.bankAngle, 'YXZ');
        _dummy.quaternion.setFromEuler(_euler);

        const flap = 0.65 + Math.abs(Math.sin(b.wingPhase)) * 0.95;
        const sizeScale =
          b.style === 'crane_glide' ? 1.2 : b.style === 'shrine_ravens' ? 1.08 : 0.94;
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
    if (this.ownedAtlas) {
      this.ownedAtlas.dispose();
    }
    if (this.ownsLightRegistry) {
      this.lightRegistry.dispose();
    }
  }
}
