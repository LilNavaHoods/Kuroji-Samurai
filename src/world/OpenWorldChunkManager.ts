import * as THREE from 'three';
import { SceneLightRegistry } from '../graphics/AsciiSurfaceMaterial';
import { GlyphAtlasGenerator } from '../graphics/GlyphAtlasGenerator';
import {
  CanopyPadSpec,
  CharacterCanopyCloud,
  CharacterGrassField,
} from '../graphics/OrganicFoliageSystem';
import { CylinderObstacle } from '../gameplay/player/PlayerMovement';
import { BIOME_DEFINITIONS, BiomeId } from './BiomeSystem';
import {
  BellSpec,
  GateSpec,
  LanternSpec,
  PropertyMetadata,
  buildChunkStructures,
} from './BuildingGenerator';
import {
  OPEN_WORLD_CHUNK_SIZE,
  OPEN_WORLD_WATER_LEVEL,
  TerrainHeightfield,
} from './TerrainHeightfield';
import { hash2DInt, mulberry32 } from './WorldSeed';

export interface InteractiveLanternHandle {
  spec: LanternSpec;
  mesh: THREE.Mesh;
}

export interface InteractiveGateHandle {
  spec: GateSpec;
  isOpen: boolean;
  openProgress: number;
  leftPivot: THREE.Group;
  rightPivot: THREE.Group;
  closedObstacle: CylinderObstacle;
}

export interface InteractiveBellHandle {
  spec: BellSpec;
  pivot: THREE.Group;
  swingAmplitude: number;
  swingPhase: number;
}

export interface ChunkLifecycleEvent {
  key: string;
  chunkX: number;
  chunkZ: number;
  biome: BiomeId;
  property: PropertyMetadata | null;
  lanterns: readonly InteractiveLanternHandle[];
  gate: InteractiveGateHandle | null;
  bell: InteractiveBellHandle | null;
}

export interface OpenWorldChunkManagerOptions {
  heightfield: TerrainHeightfield;
  lightRegistry: SceneLightRegistry;
  foliageAtlas: GlyphAtlasGenerator;
  activeRadius?: number;
  onChunkLoaded?: (event: ChunkLifecycleEvent) => void;
  onChunkUnloaded?: (chunkKey: string) => void;
}

interface LoadedChunk {
  key: string;
  chunkX: number;
  chunkZ: number;
  biome: BiomeId;
  group: THREE.Group;
  disposableGeometries: THREE.BufferGeometry[];
  grassField: CharacterGrassField | null;
  canopyCloud: CharacterCanopyCloud | null;
  obstacles: CylinderObstacle[];
  lanterns: InteractiveLanternHandle[];
  gate: InteractiveGateHandle | null;
  bell: InteractiveBellHandle | null;
  property: PropertyMetadata | null;
}

const _dummy = new THREE.Object3D();
const _tmpColor = new THREE.Color();

/**
 * Infinite Open-World Chunk Streaming Manager (48×48 m chunks, amortized max 1 build/frame):
 * - Streams elevated vertex-colored terrain, valley water planes, merged traditional buildings
 *   & fenced properties, instanced boulders/trunks, and Layer-2 overlapping 3D `I` grass & canopy
 *   strictly aligned to `TerrainHeightfield`.
 * - Strictly disposes every GPU buffer on chunk unload (zero memory leak).
 */
export class OpenWorldChunkManager {
  public readonly group = new THREE.Group();
  public readonly heightfield: TerrainHeightfield;

  private readonly lightRegistry: SceneLightRegistry;
  private readonly foliageAtlas: GlyphAtlasGenerator;
  private readonly activeRadius: number;
  private readonly onChunkLoadedCb?: (event: ChunkLifecycleEvent) => void;
  private readonly onChunkUnloadedCb?: (chunkKey: string) => void;

  private readonly chunks = new Map<string, LoadedChunk>();
  private readonly discoveredProperties = new Map<string, PropertyMetadata>();
  private readonly pendingBuildQueue: Array<{ cx: number; cz: number; key: string }> = [];
  private readonly pendingKeys = new Set<string>();

  // Shared materials across all chunks (keeps shader compilation & draw state minimal)
  private readonly terrainMaterial: THREE.MeshStandardMaterial;
  private readonly waterMaterial: THREE.MeshStandardMaterial;
  private readonly woodStoneMaterial: THREE.MeshStandardMaterial;
  private readonly roofSlateMaterial: THREE.MeshStandardMaterial;
  private readonly emissiveWarmMaterial: THREE.MeshStandardMaterial;
  private readonly lanternUnlitMaterial: THREE.MeshStandardMaterial;
  private readonly bellBronzeMaterial: THREE.MeshStandardMaterial;
  private readonly barkMaterial: THREE.MeshStandardMaterial;
  private readonly rockMaterial: THREE.MeshStandardMaterial;

  // Shared instanced & interactive base geometries
  private readonly trunkGeo: THREE.CylinderGeometry;
  private readonly rockGeo: THREE.DodecahedronGeometry;
  private readonly lanternCoreGeo: THREE.BoxGeometry;
  private readonly gateDoorGeo: THREE.BoxGeometry;
  private readonly bellBodyGeo: THREE.CylinderGeometry;

  private markedLandmark: { x: number; z: number } | null = null;
  private lastCenterCx = Number.NaN;
  private lastCenterCz = Number.NaN;
  private wireframeEnabled = false;
  private windIntensity = 1.0;
  private disposed = false;

  constructor(options: OpenWorldChunkManagerOptions) {
    this.heightfield = options.heightfield;
    this.lightRegistry = options.lightRegistry;
    this.foliageAtlas = options.foliageAtlas;
    this.activeRadius = Math.max(1, Math.min(2, options.activeRadius ?? 1));
    this.onChunkLoadedCb = options.onChunkLoaded;
    this.onChunkUnloadedCb = options.onChunkUnloaded;

    this.terrainMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.92,
      metalness: 0.04,
      flatShading: false,
    });

    this.waterMaterial = new THREE.MeshStandardMaterial({
      color: 0x245674,
      roughness: 0.18,
      metalness: 0.38,
      emissive: 0x0c283c,
      emissiveIntensity: 0.62,
    });

    this.woodStoneMaterial = new THREE.MeshStandardMaterial({
      color: 0x7c6f62,
      roughness: 0.78,
      metalness: 0.06,
    });

    // Moonlit cool blue-slate tiles matching TestScene pagoda readability without white blowout
    this.roofSlateMaterial = new THREE.MeshStandardMaterial({
      color: 0x6282a6,
      roughness: 0.60,
      metalness: 0.14,
    });

    // HDR warm emissive amber triggers selective Post-ASCII Bloom on lanterns & shoji windows
    this.emissiveWarmMaterial = new THREE.MeshStandardMaterial({
      color: 0xffc878,
      emissive: 0xff9a38,
      emissiveIntensity: 2.05,
      roughness: 0.4,
      metalness: 0.0,
    });

    this.lanternUnlitMaterial = new THREE.MeshStandardMaterial({
      color: 0x333c48,
      roughness: 0.85,
      metalness: 0.1,
    });

    this.bellBronzeMaterial = new THREE.MeshStandardMaterial({
      color: 0xc29a58,
      emissive: 0x38240c,
      emissiveIntensity: 0.55,
      roughness: 0.38,
      metalness: 0.55,
    });

    this.barkMaterial = new THREE.MeshStandardMaterial({
      color: 0x5c4a3e,
      roughness: 0.84,
      metalness: 0.04,
    });

    this.rockMaterial = new THREE.MeshStandardMaterial({
      color: 0x5c7084,
      roughness: 0.76,
      metalness: 0.06,
      flatShading: true,
    });

    this.trunkGeo = new THREE.CylinderGeometry(0.14, 0.28, 4.4, 6);
    this.trunkGeo.translate(0, 2.2, 0);

    this.rockGeo = new THREE.DodecahedronGeometry(0.85, 0);
    this.lanternCoreGeo = new THREE.BoxGeometry(0.32, 0.38, 0.32);
    this.gateDoorGeo = new THREE.BoxGeometry(1.78, 1.32, 0.14);
    this.bellBodyGeo = new THREE.CylinderGeometry(0.24, 0.42, 0.86, 10);
  }

  /**
   * Synchronously builds the initial 3×3 neighborhood around spawn so Frame 1 is complete.
   */
  public warmInitialChunks(worldX: number, worldZ: number): void {
    const cx = Math.floor(worldX / OPEN_WORLD_CHUNK_SIZE);
    const cz = Math.floor(worldZ / OPEN_WORLD_CHUNK_SIZE);
    this.lastCenterCx = cx;
    this.lastCenterCz = cz;

    for (let dz = -this.activeRadius; dz <= this.activeRadius; dz++) {
      for (let dx = -this.activeRadius; dx <= this.activeRadius; dx++) {
        const key = `${cx + dx},${cz + dz}`;
        if (!this.chunks.has(key)) {
          this.buildAndAttachChunk(cx + dx, cz + dz, key);
        }
      }
    }
  }

  /**
   * Updates chunk streaming (amortized max 1 chunk build per frame), foliage wind,
   * and player grass deflection.
   */
  public update(
    dt: number,
    elapsedTime: number,
    playerX: number,
    playerY: number,
    playerZ: number
  ): void {
    if (this.disposed) return;

    const cx = Math.floor(playerX / OPEN_WORLD_CHUNK_SIZE);
    const cz = Math.floor(playerZ / OPEN_WORLD_CHUNK_SIZE);

    if (cx !== this.lastCenterCx || cz !== this.lastCenterCz) {
      this.lastCenterCx = cx;
      this.lastCenterCz = cz;
      this.reconcileChunkGrid(cx, cz);
    }

    // Amortized streaming: build at most 1 queued chunk per frame to guarantee 60 FPS smoothness
    if (this.pendingBuildQueue.length > 0) {
      const next = this.pendingBuildQueue.shift();
      if (next) {
        this.pendingKeys.delete(next.key);
        if (
          Math.abs(next.cx - cx) <= this.activeRadius &&
          Math.abs(next.cz - cz) <= this.activeRadius &&
          !this.chunks.has(next.key)
        ) {
          this.buildAndAttachChunk(next.cx, next.cz, next.key);
        }
      }
    }

    // Update Layer-2 foliage wind, animated property gates & swinging shrine bells
    for (const chunk of this.chunks.values()) {
      if (chunk.grassField) {
        chunk.grassField.setPlayerPosition(playerX, playerY, playerZ);
        chunk.grassField.update(dt, elapsedTime);
      }
      if (chunk.canopyCloud) {
        chunk.canopyCloud.update(dt, elapsedTime);
      }
      if (chunk.gate) {
        const target = chunk.gate.isOpen ? 1.0 : 0.0;
        if (Math.abs(chunk.gate.openProgress - target) > 0.002) {
          chunk.gate.openProgress += (target - chunk.gate.openProgress) * Math.min(1, dt * 6.5);
          const angle = chunk.gate.openProgress * 1.38;
          chunk.gate.leftPivot.rotation.y = -angle;
          chunk.gate.rightPivot.rotation.y = angle;
        }
      }
      if (chunk.bell && chunk.bell.swingAmplitude > 0.002) {
        chunk.bell.swingPhase += dt * 7.2;
        chunk.bell.swingAmplitude *= Math.exp(-dt * 1.15);
        chunk.bell.pivot.rotation.z = Math.sin(chunk.bell.swingPhase) * chunk.bell.swingAmplitude;
        if (chunk.bell.swingAmplitude <= 0.002) {
          chunk.bell.swingAmplitude = 0;
          chunk.bell.pivot.rotation.z = 0;
        }
      }
    }
  }

  private reconcileChunkGrid(centerCx: number, centerCz: number): void {
    // Unload distant chunks strictly beyond activeRadius
    for (const [key, chunk] of this.chunks.entries()) {
      if (
        Math.abs(chunk.chunkX - centerCx) > this.activeRadius ||
        Math.abs(chunk.chunkZ - centerCz) > this.activeRadius
      ) {
        this.unloadChunk(chunk);
        this.chunks.delete(key);
      }
    }

    // Enqueue missing chunks sorted nearest-first around the player
    const toAdd: Array<{ cx: number; cz: number; key: string; distSq: number }> = [];
    for (let dz = -this.activeRadius; dz <= this.activeRadius; dz++) {
      for (let dx = -this.activeRadius; dx <= this.activeRadius; dx++) {
        const ncx = centerCx + dx;
        const ncz = centerCz + dz;
        const key = `${ncx},${ncz}`;
        if (!this.chunks.has(key) && !this.pendingKeys.has(key)) {
          toAdd.push({ cx: ncx, cz: ncz, key, distSq: dx * dx + dz * dz });
        }
      }
    }
    toAdd.sort((a, b) => a.distSq - b.distSq);
    for (const item of toAdd) {
      this.pendingKeys.add(item.key);
      this.pendingBuildQueue.push({ cx: item.cx, cz: item.cz, key: item.key });
    }
  }

  private buildAndAttachChunk(chunkX: number, chunkZ: number, key: string): void {
    const chunkGroup = new THREE.Group();
    const disposableGeometries: THREE.BufferGeometry[] = [];
    const obstacles: CylinderObstacle[] = [];
    const lanterns: InteractiveLanternHandle[] = [];
    let gate: InteractiveGateHandle | null = null;
    let bell: InteractiveBellHandle | null = null;

    const size = OPEN_WORLD_CHUNK_SIZE;
    const minX = chunkX * size;
    const minZ = chunkZ * size;
    const maxX = minX + size;
    const maxZ = minZ + size;
    const centerX = minX + size * 0.5;
    const centerZ = minZ + size * 0.5;

    const centerSample = this.heightfield.sampleTerrain(centerX, centerZ);
    const biomeDef = BIOME_DEFINITIONS[centerSample.biome];

    // 1. Elevated Vertex-Colored Terrain Mesh (24×24 subdivisions -> 2m vertex spacing)
    const segs = 24;
    const terrainGeo = new THREE.PlaneGeometry(size, size, segs, segs);
    terrainGeo.rotateX(-Math.PI * 0.5);
    terrainGeo.translate(centerX, 0, centerZ);

    const posAttr = terrainGeo.attributes.position as THREE.BufferAttribute;
    const colorArray = new Float32Array(posAttr.count * 3);
    let hasWater = false;

    for (let i = 0; i < posAttr.count; i++) {
      const vx = posAttr.getX(i);
      const vz = posAttr.getZ(i);
      const sample = this.heightfield.sampleTerrain(vx, vz);
      posAttr.setY(i, sample.height);
      if (sample.isWater) hasWater = true;

      const vBiome = BIOME_DEFINITIONS[sample.biome];
      let r = vBiome.groundColor[0];
      let g = vBiome.groundColor[1];
      let b = vBiome.groundColor[2];

      if (sample.isWater) {
        // Dark submerged lakebed
        r = 0.07;
        g = 0.14;
        b = 0.21;
      } else if (sample.padBlend > 0.78) {
        // Leveled courtyard gravel/stone
        r = 0.30;
        g = 0.35;
        b = 0.42;
      } else if (sample.surfaceType === 'dirt') {
        // Meandering earth trail
        r = 0.32;
        g = 0.26;
        b = 0.21;
      } else if (sample.slope > 0.30) {
        const t = Math.min(1, (sample.slope - 0.30) / 0.32);
        r = r + (vBiome.slopeRockColor[0] - r) * t;
        g = g + (vBiome.slopeRockColor[1] - g) * t;
        b = b + (vBiome.slopeRockColor[2] - b) * t;
      }

      colorArray[i * 3] = r;
      colorArray[i * 3 + 1] = g;
      colorArray[i * 3 + 2] = b;
    }

    terrainGeo.setAttribute('color', new THREE.BufferAttribute(colorArray, 3));
    terrainGeo.computeVertexNormals();
    disposableGeometries.push(terrainGeo);

    const terrainMesh = new THREE.Mesh(terrainGeo, this.terrainMaterial);
    terrainMesh.receiveShadow = true;
    chunkGroup.add(terrainMesh);

    // 2. Flooded Valley Water Plane (only instantiated when chunk has submerged cells)
    if (hasWater) {
      const waterGeo = new THREE.PlaneGeometry(size, size, 1, 1);
      waterGeo.rotateX(-Math.PI * 0.5);
      waterGeo.translate(centerX, OPEN_WORLD_WATER_LEVEL, centerZ);
      disposableGeometries.push(waterGeo);
      const waterMesh = new THREE.Mesh(waterGeo, this.waterMaterial);
      chunkGroup.add(waterMesh);
    }

    // 3. Procedural Buildings, Properties, Fences, Gates & Bridges (max 3 merged DCs)
    const structures = buildChunkStructures(chunkX, chunkZ, this.heightfield);
    if (structures.woodStoneGeometry) {
      disposableGeometries.push(structures.woodStoneGeometry);
      const mesh = new THREE.Mesh(structures.woodStoneGeometry, this.woodStoneMaterial);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      chunkGroup.add(mesh);
    }
    if (structures.roofSlateGeometry) {
      disposableGeometries.push(structures.roofSlateGeometry);
      const mesh = new THREE.Mesh(structures.roofSlateGeometry, this.roofSlateMaterial);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      chunkGroup.add(mesh);
    }
    if (structures.emissiveWarmGeometry) {
      disposableGeometries.push(structures.emissiveWarmGeometry);
      const mesh = new THREE.Mesh(structures.emissiveWarmGeometry, this.emissiveWarmMaterial);
      chunkGroup.add(mesh);
    }

    for (const obs of structures.obstacles) obstacles.push(obs);

    // 3b. Dynamic Toggleable Lantern Cores (shared geometry + material swap on [F])
    for (let i = 0; i < structures.lanternSpecs.length; i++) {
      const lSpec = structures.lanternSpecs[i];
      const coreMesh = new THREE.Mesh(
        this.lanternCoreGeo,
        lSpec.lit ? this.emissiveWarmMaterial : this.lanternUnlitMaterial
      );
      coreMesh.position.set(lSpec.x, lSpec.y, lSpec.z);
      chunkGroup.add(coreMesh);
      lanterns.push({ spec: lSpec, mesh: coreMesh });
    }

    // 3c. Animated Double Wooden Property Gate (starts open on spawn chunk or swings cleanly on [F])
    if (structures.gateSpec) {
      const gSpec = structures.gateSpec;
      const gateRoot = new THREE.Group();
      gateRoot.position.set(gSpec.x, gSpec.y, gSpec.z);
      gateRoot.rotation.y = gSpec.rotationY;

      const halfW = gSpec.width * 0.5;
      const leftPivot = new THREE.Group();
      leftPivot.position.set(-halfW, 0.68, 0);
      const leftDoor = new THREE.Mesh(this.gateDoorGeo, this.woodStoneMaterial);
      leftDoor.position.set(halfW * 0.48, 0, 0);
      leftPivot.add(leftDoor);

      const rightPivot = new THREE.Group();
      rightPivot.position.set(halfW, 0.68, 0);
      const rightDoor = new THREE.Mesh(this.gateDoorGeo, this.woodStoneMaterial);
      rightDoor.position.set(-halfW * 0.48, 0, 0);
      rightPivot.add(rightDoor);

      gateRoot.add(leftPivot, rightPivot);
      chunkGroup.add(gateRoot);

      gate = {
        spec: gSpec,
        isOpen: false,
        openProgress: 0,
        leftPivot,
        rightPivot,
        closedObstacle: { x: gSpec.x, z: gSpec.z, radius: 1.55 },
      };
    }

    // 3d. Swinging Bronze Shrine Bell
    if (structures.bellSpec) {
      const bSpec = structures.bellSpec;
      const pivot = new THREE.Group();
      pivot.position.set(bSpec.x, bSpec.y, bSpec.z);
      const bellMesh = new THREE.Mesh(this.bellBodyGeo, this.bellBronzeMaterial);
      bellMesh.position.y = -0.58;
      pivot.add(bellMesh);
      chunkGroup.add(pivot);

      bell = {
        spec: bSpec,
        pivot,
        swingAmplitude: 0,
        swingPhase: 0,
      };
    }

    let property = structures.property;
    if (property) {
      const existing = this.discoveredProperties.get(property.id);
      if (existing) {
        property = existing;
      } else {
        this.discoveredProperties.set(property.id, property);
      }
    }

    // 4. Deterministic Natural Props: Instanced Tree Trunks + Layer-2 Canopy + Rocks
    const chunkRng = mulberry32(hash2DInt(chunkX, chunkZ, (this.heightfield.seed + 31337) | 0));
    const canopyPads: CanopyPadSpec[] = [];
    const treeMatrices: THREE.Matrix4[] = [];
    const rockMatrices: THREE.Matrix4[] = [];
    let minCanopyY = Infinity;
    let maxCanopyY = -Infinity;

    const maxTrees = biomeDef.treeCount;
    for (let i = 0; i < maxTrees * 2 && treeMatrices.length < maxTrees; i++) {
      const tx = minX + 2.5 + chunkRng() * (size - 5.0);
      const tz = minZ + 2.5 + chunkRng() * (size - 5.0);
      // Keep spawn area, initial camera behind hero, and sightline to starter estate unobstructed
      if (Math.hypot(tx, tz - 3.5) < 12.0) continue;
      if (Math.hypot(tx - 6.0, tz + 6.0) < 6.5) continue;
      const sample = this.heightfield.sampleTerrain(tx, tz);
      if (sample.isWater || sample.padBlend > 0.25 || sample.slope > 0.44 || sample.surfaceType === 'dirt') {
        continue;
      }

      const scaleY = 0.78 + chunkRng() * 0.65;
      const scaleXZ = 0.80 + chunkRng() * 0.45;
      _dummy.position.set(tx, sample.height - 0.12, tz);
      _dummy.rotation.set(
        (chunkRng() - 0.5) * 0.10,
        chunkRng() * Math.PI * 2,
        (chunkRng() - 0.5) * 0.10
      );
      _dummy.scale.set(scaleXZ, scaleY, scaleXZ);
      _dummy.updateMatrix();
      treeMatrices.push(_dummy.matrix.clone());

      obstacles.push({ x: tx, z: tz, radius: 0.42 * scaleXZ });

      const topY = sample.height + 4.2 * scaleY;
      const lowerY = sample.height + 2.85 * scaleY;
      minCanopyY = Math.min(minCanopyY, lowerY - 0.4);
      maxCanopyY = Math.max(maxCanopyY, topY + 0.6);

      canopyPads.push({
        x: tx,
        y: topY,
        z: tz,
        rx: 1.55 * scaleXZ,
        ry: 0.58 * scaleY,
        rz: 1.55 * scaleXZ,
      });
      canopyPads.push({
        x: tx + (chunkRng() - 0.5) * 0.9,
        y: lowerY,
        z: tz + (chunkRng() - 0.5) * 0.9,
        rx: 1.90 * scaleXZ,
        ry: 0.52 * scaleY,
        rz: 1.90 * scaleXZ,
      });
    }

    if (treeMatrices.length > 0) {
      const trunkMesh = new THREE.InstancedMesh(this.trunkGeo, this.barkMaterial, treeMatrices.length);
      for (let i = 0; i < treeMatrices.length; i++) {
        trunkMesh.setMatrixAt(i, treeMatrices[i]);
      }
      trunkMesh.instanceMatrix.needsUpdate = true;
      trunkMesh.computeBoundingSphere();
      chunkGroup.add(trunkMesh);
    }

    const maxRocks = biomeDef.rockCount;
    for (let i = 0; i < maxRocks * 2 && rockMatrices.length < maxRocks; i++) {
      const rx = minX + 2.0 + chunkRng() * (size - 4.0);
      const rz = minZ + 2.0 + chunkRng() * (size - 4.0);
      if (Math.hypot(rx, rz - 2) < 4.0) continue;
      const sample = this.heightfield.sampleTerrain(rx, rz);
      if (sample.padBlend > 0.35 || sample.surfaceType === 'dirt') continue;

      const s = 0.55 + chunkRng() * 1.15;
      _dummy.position.set(rx, sample.height + s * 0.22, rz);
      _dummy.rotation.set(chunkRng() * Math.PI, chunkRng() * Math.PI, chunkRng() * Math.PI);
      _dummy.scale.set(s * (0.9 + chunkRng() * 0.4), s * 0.68, s * (0.9 + chunkRng() * 0.4));
      _dummy.updateMatrix();
      rockMatrices.push(_dummy.matrix.clone());
      obstacles.push({ x: rx, z: rz, radius: s * 0.72 });
    }

    if (rockMatrices.length > 0) {
      const rockMesh = new THREE.InstancedMesh(this.rockGeo, this.rockMaterial, rockMatrices.length);
      for (let i = 0; i < rockMatrices.length; i++) {
        rockMesh.setMatrixAt(i, rockMatrices[i]);
        const shade = 0.8 + (i % 5) * 0.08;
        _tmpColor.setRGB(shade, shade * 1.03, shade * 1.08);
        rockMesh.setColorAt(i, _tmpColor);
      }
      rockMesh.instanceMatrix.needsUpdate = true;
      if (rockMesh.instanceColor) rockMesh.instanceColor.needsUpdate = true;
      rockMesh.computeBoundingSphere();
      chunkGroup.add(rockMesh);
    }

    // 5. Layer-2 Local Chunk 3D Overlapping `I` Grass Field strictly seated on TerrainHeightfield
    const grassField = new CharacterGrassField({
      lightRegistry: this.lightRegistry,
      foliageAtlas: this.foliageAtlas,
      grassCount: biomeDef.grassTuftCount,
      seed: hash2DInt(chunkX, chunkZ, (this.heightfield.seed + 5511) | 0),
      areaBounds: { minX: minX + 0.5, maxX: maxX - 0.5, minZ: minZ + 0.5, maxZ: maxZ - 0.5 },
      maxDrawDistance: 40.0,
      baseColorHex: biomeDef.grassBaseHex,
      tipColorHex: biomeDef.grassTipHex,
      getHeight: (x, z) => this.heightfield.getHeight(x, z),
      isExcluded: (x, z) => {
        const s = this.heightfield.sampleTerrain(x, z);
        return s.isWater || s.padBlend > 0.65 || s.slope > 0.44 || s.surfaceType === 'dirt';
      },
    });
    grassField.setWindIntensity(this.windIntensity);
    grassField.setWireframe(this.wireframeEnabled);
    chunkGroup.add(grassField.mesh);

    // 6. Layer-2 Local Chunk 3D Canopy Character Cloud (1 DC per chunk)
    let canopyCloud: CharacterCanopyCloud | null = null;
    if (canopyPads.length > 0) {
      canopyCloud = new CharacterCanopyCloud({
        lightRegistry: this.lightRegistry,
        foliageAtlas: this.foliageAtlas,
        pads: canopyPads,
        count: Math.min(canopyPads.length * 16, 420),
        seed: hash2DInt(chunkX, chunkZ, (this.heightfield.seed + 9923) | 0),
        minHeightY: Number.isFinite(minCanopyY) ? minCanopyY : 2.0,
        heightSpanY: Math.max(1.5, maxCanopyY - minCanopyY),
        baseColorHex: biomeDef.canopyBaseHex,
        tipColorHex: biomeDef.canopyTipHex,
        glyphScale: 0.30,
        maxDrawDistance: 86.0,
      });
      canopyCloud.setWindIntensity(this.windIntensity);
      canopyCloud.setWireframe(this.wireframeEnabled);
      chunkGroup.add(canopyCloud.mesh);
    }

    this.group.add(chunkGroup);
    const loaded: LoadedChunk = {
      key,
      chunkX,
      chunkZ,
      biome: centerSample.biome,
      group: chunkGroup,
      disposableGeometries,
      grassField,
      canopyCloud,
      obstacles,
      lanterns,
      gate,
      bell,
      property,
    };
    this.chunks.set(key, loaded);

    this.onChunkLoadedCb?.({
      key,
      chunkX,
      chunkZ,
      biome: centerSample.biome,
      property,
      lanterns,
      gate,
      bell,
    });
  }

  private unloadChunk(chunk: LoadedChunk): void {
    this.onChunkUnloadedCb?.(chunk.key);
    this.group.remove(chunk.group);
    chunk.grassField?.dispose();
    chunk.canopyCloud?.dispose();
    for (const geo of chunk.disposableGeometries) {
      geo.dispose();
    }
    chunk.group.clear();
  }

  /**
   * Zero-allocation obstacle lookup for the player's current chunk and immediate neighbors
   * (including closed property gates that open cleanly when toggled via `[F]`).
   */
  public collectNearbyObstacles(
    worldX: number,
    worldZ: number,
    out: CylinderObstacle[]
  ): readonly CylinderObstacle[] {
    out.length = 0;
    const cx = Math.floor(worldX / OPEN_WORLD_CHUNK_SIZE);
    const cz = Math.floor(worldZ / OPEN_WORLD_CHUNK_SIZE);

    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const chunk = this.chunks.get(`${cx + dx},${cz + dz}`);
        if (!chunk) continue;
        const list = chunk.obstacles;
        for (let i = 0; i < list.length; i++) {
          out.push(list[i]);
        }
        if (chunk.gate && !chunk.gate.isOpen) {
          out.push(chunk.gate.closedObstacle);
        }
      }
    }
    return out;
  }

  /**
   * Collects the nearest N *currently lit* warm lantern positions around (worldX, worldZ)
   * so extinguishing/lighting lanterns via `[F]` alters real 3D lighting & ASCII glyphs!
   */
  public collectNearestLanterns(
    worldX: number,
    worldZ: number,
    maxCount: number,
    out: Array<{ x: number; y: number; z: number; distSq: number }>
  ): void {
    out.length = 0;
    for (const chunk of this.chunks.values()) {
      for (let i = 0; i < chunk.lanterns.length; i++) {
        const l = chunk.lanterns[i];
        if (!l.spec.lit) continue;
        const dx = l.spec.x - worldX;
        const dz = l.spec.z - worldZ;
        const distSq = dx * dx + dz * dz;
        if (distSq <= 42 * 42) {
          out.push({ x: l.spec.x, y: l.spec.y, z: l.spec.z, distSq });
        }
      }
    }
    out.sort((a, b) => a.distSq - b.distSq);
    if (out.length > maxCount) {
      out.length = maxCount;
    }
  }

  public toggleLantern(lantern: InteractiveLanternHandle): boolean {
    lantern.spec.lit = !lantern.spec.lit;
    lantern.mesh.material = lantern.spec.lit
      ? this.emissiveWarmMaterial
      : this.lanternUnlitMaterial;
    return lantern.spec.lit;
  }

  public lightAllLanternsForProperty(propertyId: string): number {
    let litCount = 0;
    for (const chunk of this.chunks.values()) {
      for (let i = 0; i < chunk.lanterns.length; i++) {
        const l = chunk.lanterns[i];
        if (l.spec.propertyId === propertyId && !l.spec.lit) {
          l.spec.lit = true;
          l.mesh.material = this.emissiveWarmMaterial;
          litCount++;
        }
      }
    }
    return litCount;
  }

  public toggleGate(gate: InteractiveGateHandle): boolean {
    gate.isOpen = !gate.isOpen;
    return gate.isOpen;
  }

  public ringBell(bell: InteractiveBellHandle): void {
    bell.swingAmplitude = 0.42;
    bell.swingPhase = 0;
  }

  public setMarkedLandmark(x: number, z: number): void {
    this.markedLandmark = { x, z };
  }

  public findNearestPropertyFrom(worldX: number, worldZ: number): PropertyMetadata | null {
    let best: PropertyMetadata | null = null;
    let bestDistSq = Number.POSITIVE_INFINITY;
    for (const chunk of this.chunks.values()) {
      const prop = chunk.property;
      if (!prop) continue;
      const dSq = (prop.centerX - worldX) ** 2 + (prop.centerZ - worldZ) ** 2;
      if (dSq > 16 && dSq < bestDistSq) {
        bestDistSq = dSq;
        best = prop;
      }
    }
    return best;
  }

  public getNearestWaterDistance(worldX: number, worldZ: number): { dist: number; x: number; z: number } | null {
    let bestDist = Number.POSITIVE_INFINITY;
    let bestX = worldX;
    let bestZ = worldZ;
    // Sample lightweight 8-direction ring at 6m & 14m to locate nearby valley water for spatial audio
    const radii = [5, 11, 18];
    for (let rIdx = 0; rIdx < radii.length; rIdx++) {
      const r = radii[rIdx];
      for (let a = 0; a < 8; a++) {
        const ang = (a / 8) * Math.PI * 2;
        const sx = worldX + Math.cos(ang) * r;
        const sz = worldZ + Math.sin(ang) * r;
        if (this.heightfield.getHeight(sx, sz) <= OPEN_WORLD_WATER_LEVEL) {
          if (r < bestDist) {
            bestDist = r;
            bestX = sx;
            bestZ = sz;
          }
        }
      }
      if (bestDist < Number.POSITIVE_INFINITY) break;
    }
    return bestDist < Number.POSITIVE_INFINITY ? { dist: bestDist, x: bestX, z: bestZ } : null;
  }

  /**
   * Returns the PropertyMetadata if the player is inside a property lot, marking it discovered.
   */
  public getActivePropertyAt(worldX: number, worldZ: number): PropertyMetadata | null {
    for (const chunk of this.chunks.values()) {
      const prop = chunk.property;
      if (!prop) continue;
      const dist = Math.hypot(worldX - prop.centerX, worldZ - prop.centerZ);
      if (dist <= prop.radius + 1.8) {
        prop.discovered = true;
        return prop;
      }
    }
    return null;
  }

  /**
   * Marks the nearest property within interaction distance as visited & lights its lanterns.
   */
  public interactWithNearestProperty(worldX: number, worldZ: number): PropertyMetadata | null {
    const active = this.getActivePropertyAt(worldX, worldZ);
    if (!active) return null;
    active.visited = true;
    active.lanternsLit = true;
    return active;
  }

  public getLoadedChunkCount(): number {
    return this.chunks.size;
  }

  public getDiscoveredPropertyCount(): number {
    let count = 0;
    for (const prop of this.discoveredProperties.values()) {
      if (prop.discovered) count++;
    }
    return count;
  }

  /**
   * Generates a live 13×7 ASCII minimap around the player displaying terrain elevation/water,
   * biomes, properties (`S`/`C`/`F`/`P`), and player facing arrow.
   */
  public renderDynamicMinimap(worldX: number, worldZ: number, facingYaw: number): string {
    const cols = 13;
    const rows = 7;
    const step = 6.5; // 6.5 m per minimap cell (~84m x 45m radar window)
    const halfCols = Math.floor(cols / 2);
    const halfRows = Math.floor(rows / 2);

    // Facing arrow from world yaw (0 = +Z South, PI = -Z North)
    const normYaw = ((facingYaw % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    let playerArrow = '@';
    if (normYaw >= Math.PI * 0.75 && normYaw < Math.PI * 1.25) {
      playerArrow = '^'; // North (-Z)
    } else if (normYaw >= Math.PI * 0.25 && normYaw < Math.PI * 0.75) {
      playerArrow = '>'; // East (+X)
    } else if (normYaw >= Math.PI * 1.25 && normYaw < Math.PI * 1.75) {
      playerArrow = '<'; // West (-X)
    } else {
      playerArrow = 'v'; // South (+Z)
    }

    const lines: string[] = [];
    for (let r = -halfRows; r <= halfRows; r++) {
      let line = '';
      for (let c = -halfCols; c <= halfCols; c++) {
        if (r === 0 && c === 0) {
          line += playerArrow;
          continue;
        }
        const sx = worldX + c * step;
        const sz = worldZ + r * step;

        if (
          this.markedLandmark &&
          Math.abs(sx - this.markedLandmark.x) < step * 0.65 &&
          Math.abs(sz - this.markedLandmark.z) < step * 0.65
        ) {
          line += '*';
          continue;
        }

        const sample = this.heightfield.sampleTerrain(sx, sz);

        if (sample.propertyId) {
          const cx = Math.floor(sx / OPEN_WORLD_CHUNK_SIZE);
          const cz = Math.floor(sz / OPEN_WORLD_CHUNK_SIZE);
          const spec = this.heightfield.getChunkPropertySpec(cx, cz);
          const sym =
            spec?.type === 'Santuário'
              ? 'S'
              : spec?.type === 'Casa de Chá'
                ? 'H'
                : spec?.type === 'Fazenda Noturna'
                  ? 'F'
                  : 'G';
          line += sym;
        } else if (sample.isWater) {
          line += '~';
        } else if (sample.height > 4.2) {
          line += '^';
        } else if (sample.surfaceType === 'dirt') {
          line += ':';
        } else {
          line += BIOME_DEFINITIONS[sample.biome].minimapChar;
        }
      }
      lines.push(line);
    }

    return lines.join('\n');
  }

  public setGrassGlyphMode(mode: 'I' | 'I|i' | 'I|/\\'): void {
    for (const chunk of this.chunks.values()) {
      chunk.grassField?.setGlyphMode(mode);
    }
  }

  public setGrassOverlapDensity(density: number): void {
    for (const chunk of this.chunks.values()) {
      chunk.grassField?.setOverlapDensity(density);
    }
  }

  public setFoliageOverlapEnabled(enabled: boolean): void {
    for (const chunk of this.chunks.values()) {
      chunk.canopyCloud?.setVisible(enabled);
    }
  }

  public setWindIntensity(intensity: number): void {
    this.windIntensity = Math.max(0, Math.min(3.0, intensity));
    for (const chunk of this.chunks.values()) {
      chunk.grassField?.setWindIntensity(this.windIntensity);
      chunk.canopyCloud?.setWindIntensity(this.windIntensity);
    }
  }

  public setWireframe(wireframe: boolean): void {
    this.wireframeEnabled = wireframe;
    this.terrainMaterial.wireframe = wireframe;
    this.waterMaterial.wireframe = wireframe;
    this.woodStoneMaterial.wireframe = wireframe;
    this.roofSlateMaterial.wireframe = wireframe;
    this.emissiveWarmMaterial.wireframe = wireframe;
    this.barkMaterial.wireframe = wireframe;
    this.rockMaterial.wireframe = wireframe;
    for (const chunk of this.chunks.values()) {
      chunk.grassField?.setWireframe(wireframe);
      chunk.canopyCloud?.setWireframe(wireframe);
    }
  }

  public getBiomeAt(worldX: number, worldZ: number): BiomeId {
    return this.heightfield.sampleTerrain(worldX, worldZ).biome;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const chunk of this.chunks.values()) {
      this.unloadChunk(chunk);
    }
    this.chunks.clear();
    this.pendingBuildQueue.length = 0;
    this.pendingKeys.clear();
    this.discoveredProperties.clear();

    this.trunkGeo.dispose();
    this.rockGeo.dispose();
    this.lanternCoreGeo.dispose();
    this.gateDoorGeo.dispose();
    this.bellBodyGeo.dispose();
    this.terrainMaterial.dispose();
    this.waterMaterial.dispose();
    this.woodStoneMaterial.dispose();
    this.roofSlateMaterial.dispose();
    this.emissiveWarmMaterial.dispose();
    this.lanternUnlitMaterial.dispose();
    this.bellBronzeMaterial.dispose();
    this.barkMaterial.dispose();
    this.rockMaterial.dispose();
    this.group.clear();
  }
}
