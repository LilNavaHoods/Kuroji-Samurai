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
  stepWolfPack,
  type WolfMemberState,
  type WolfPackData,
  type WolfPackState,
  type WolfRole,
  type WolfSoundCue,
} from './wolfPackAi';

export {
  stepWolfPack,
  type WolfMemberState,
  type WolfPackData,
  type WolfPackState,
  type WolfRole,
  type WolfSoundCue,
};

export interface WolfPackSystemOptions {
  atlas?: GlyphAtlasGenerator;
  lightRegistry?: SceneLightRegistry;
  pbrTextures?: ProceduralTextureLibrary;
  onSoundCue?: (cue: WolfSoundCue) => void;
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

const MAX_WOLVES = 24;
const MAX_ACTIVE_PACKS = 5;
const _dummy = new THREE.Object3D();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _tmpColor = new THREE.Color();

/**
 * Biome-Bound ASCII Open-World Wolf Pack System:
 * - Spawns distant hierarchical packs (1 Alpha + 2-3 Betas) strictly in `shadow_forest`.
 * - Renders ALL wolves with `AsciiSurfaceMaterial` (`wildlifeDarkCoat`) in 1 `InstancedMesh`
 *   + subtle nocturnal glowing eyes in 1 `InstancedMesh` (**2 Draw Calls total**!).
 */
export class WolfPackSystem {
  public readonly group = new THREE.Group();

  private readonly heightfield: TerrainHeightfield;
  private readonly onSoundCue?: (cue: WolfSoundCue) => void;
  private readonly ownedAtlas: GlyphAtlasGenerator | null;
  private readonly ownsLightRegistry: boolean;
  private readonly lightRegistry: SceneLightRegistry;
  private readonly packsByChunk = new Map<string, WolfPackData>();
  private readonly activePacks: WolfPackData[] = [];

  private readonly wolfBodyGeo: THREE.BufferGeometry;
  private readonly wolfEyesGeo: THREE.BufferGeometry;
  private readonly wolfMat: AsciiSurfaceMaterial;
  private readonly wolfEyeMat: THREE.MeshBasicMaterial;
  private readonly bodyInstanced: THREE.InstancedMesh;
  private readonly eyesInstanced: THREE.InstancedMesh;
  private disposed = false;

  constructor(
    heightfield: TerrainHeightfield,
    optionsOrCallback?: WolfPackSystemOptions | ((cue: WolfSoundCue) => void)
  ) {
    this.heightfield = heightfield;
    const opts: WolfPackSystemOptions =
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

    // Sculpted multi-part lupine silhouette (muscular chest, neck ruff, tapered snout, bushy tail)
    const chest = new THREE.CylinderGeometry(0.24, 0.20, 0.62, 8);
    chest.rotateX(Math.PI * 0.5);
    chest.scale(0.95, 1.08, 1.0);
    chest.translate(0, 0.72, 0.24);
    const haunch = new THREE.CylinderGeometry(0.19, 0.16, 0.56, 8);
    haunch.rotateX(Math.PI * 0.5);
    haunch.translate(0, 0.68, -0.26);
    const ruff = new THREE.ConeGeometry(0.24, 0.34, 8);
    ruff.rotateX(-Math.PI * 0.34);
    ruff.translate(0, 0.86, 0.48);
    const neck = new THREE.CylinderGeometry(0.13, 0.16, 0.36, 8);
    neck.rotateX(0.36);
    neck.translate(0, 0.92, 0.56);
    const skull = new THREE.BoxGeometry(0.24, 0.22, 0.32);
    skull.translate(0, 1.04, 0.72);
    const snout = new THREE.ConeGeometry(0.105, 0.30, 7);
    snout.rotateX(Math.PI * 0.5);
    snout.translate(0, 1.0, 0.99);
    const leftEar = new THREE.ConeGeometry(0.055, 0.20, 5);
    leftEar.translate(-0.09, 1.22, 0.66);
    const rightEar = new THREE.ConeGeometry(0.055, 0.20, 5);
    rightEar.translate(0.09, 1.22, 0.66);
    const tail = new THREE.ConeGeometry(0.115, 0.62, 7);
    tail.rotateX(-Math.PI * 0.38);
    tail.translate(0, 0.68, -0.78);

    const legs: THREE.BufferGeometry[] = [];
    const legCoords: Array<[number, number]> = [
      [-0.15, 0.4],
      [0.15, 0.4],
      [-0.14, -0.4],
      [0.14, -0.4],
    ];
    for (let i = 0; i < legCoords.length; i++) {
      const upperLeg = new THREE.CylinderGeometry(0.068, 0.054, 0.30, 6);
      upperLeg.translate(legCoords[i][0], 0.42, legCoords[i][1]);
      const lowerLeg = new THREE.CylinderGeometry(0.048, 0.042, 0.30, 6);
      lowerLeg.translate(legCoords[i][0], 0.15, legCoords[i][1] + 0.02);
      legs.push(upperLeg, lowerLeg);
    }

    this.wolfBodyGeo = mergeWolfParts([
      chest,
      haunch,
      ruff,
      neck,
      skull,
      snout,
      leftEar,
      rightEar,
      tail,
      ...legs,
    ]);

    const leftEye = new THREE.BoxGeometry(0.055, 0.045, 0.055);
    leftEye.translate(-0.085, 1.06, 0.89);
    const rightEye = new THREE.BoxGeometry(0.055, 0.045, 0.055);
    rightEye.translate(0.085, 1.06, 0.89);
    this.wolfEyesGeo = mergeWolfParts([leftEye, rightEye]);

    // 100% AsciiSurfaceMaterial (`wildlifeDarkCoat`) with 512 PBR fur relief — zero white plastic wolves!
    this.wolfMat = new AsciiSurfaceMaterial({
      atlas: surfaceAtlas,
      lightRegistry: this.lightRegistry,
      preset: 'wildlifeDarkCoat',
      pbrSet: opts.pbrTextures?.organicFurFeather,
      normalScale: 1.15,
      triplanarScale: 8.8,
    });

    this.wolfEyeMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      toneMapped: false,
    });

    this.bodyInstanced = new THREE.InstancedMesh(this.wolfBodyGeo, this.wolfMat, MAX_WOLVES);
    this.bodyInstanced.count = 0;
    this.bodyInstanced.frustumCulled = false;
    this.bodyInstanced.userData.skipNormalPass = true;

    this.eyesInstanced = new THREE.InstancedMesh(this.wolfEyesGeo, this.wolfEyeMat, MAX_WOLVES);
    this.eyesInstanced.count = 0;
    this.eyesInstanced.frustumCulled = false;
    this.eyesInstanced.userData.skipNormalPass = true;

    this.group.add(this.bodyInstanced, this.eyesInstanced);
  }

  public onChunkLoaded(chunkKey: string, chunkX: number, chunkZ: number, biome: BiomeId): void {
    if (this.disposed || this.packsByChunk.has(chunkKey)) return;
    if (this.activePacks.length >= MAX_ACTIVE_PACKS) return;

    // Strict biome binding: distant wolf packs belong exclusively to `shadow_forest`
    if (biome !== 'shadow_forest') return;

    const rng = mulberry32(hash2DInt(chunkX, chunkZ, (this.heightfield.seed + 63241) | 0));
    if (rng() > 0.58) return;

    const minX = chunkX * OPEN_WORLD_CHUNK_SIZE;
    const minZ = chunkZ * OPEN_WORLD_CHUNK_SIZE;
    const isStarter = chunkX === 0 && chunkZ === 0;
    // Keep starter shadow_forest pack prowling at a safe atmospheric distance from spawn (0, 2)
    const homeX = isStarter ? -16.5 : minX + 12 + rng() * (OPEN_WORLD_CHUNK_SIZE - 24);
    const homeZ = isStarter ? -19.5 : minZ + 12 + rng() * (OPEN_WORLD_CHUNK_SIZE - 24);

    const centerSample = this.heightfield.sampleTerrain(homeX, homeZ);
    if (centerSample.isWater || centerSample.padBlend > 0.35) return;

    const packSize = 3 + Math.floor(rng() * 2); // 3-4 wolves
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
      patrolRadius: 9.5,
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
        const scale = isAlpha ? 1.15 : 0.94;
        const speed = Math.hypot(w.vx, w.vz);
        const strideBob =
          speed > 0.35
            ? Math.abs(Math.sin(w.animPhase)) * (w.state === 'flee' ? 0.18 : 0.08)
            : 0;

        _dummy.position.set(w.x, w.y + strideBob, w.z);
        _euler.set(w.headPitch * 0.35, w.yaw, 0, 'YXZ');
        _dummy.quaternion.setFromEuler(_euler);
        _dummy.scale.set(scale, scale, scale);
        _dummy.updateMatrix();

        this.bodyInstanced.setMatrixAt(placed, _dummy.matrix);
        this.eyesInstanced.setMatrixAt(placed, _dummy.matrix);

        // Restrained nocturnal fur modulation over `wildlifeDarkCoat` ASCII material
        if (isAlpha) {
          _tmpColor.setHex(0xa8bacb);
        } else {
          _tmpColor.setHex(0x6b7e92);
        }
        this.bodyInstanced.setColorAt(placed, _tmpColor);

        if (w.state === 'encircle' || w.state === 'stalk') {
          _tmpColor.setRGB(2.2, 0.95, 0.34);
        } else if (w.state === 'howl_rally') {
          _tmpColor.setRGB(1.3, 1.85, 2.2);
        } else {
          _tmpColor.setRGB(1.75, 1.32, 0.48);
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
    if (this.ownedAtlas) {
      this.ownedAtlas.dispose();
    }
    if (this.ownsLightRegistry) {
      this.lightRegistry.dispose();
    }
  }
}
