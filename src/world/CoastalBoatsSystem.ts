import * as THREE from 'three';
import { AsciiSurfaceMaterial, SceneLightRegistry } from '../graphics/AsciiSurfaceMaterial';
import { mergeNormalizedGeometries } from '../graphics/EmissiveFxBuilder';
import { SurfaceAtlasBundle } from '../graphics/GlyphAtlasGenerator';
import { ProceduralTextureLibrary } from '../graphics/ProceduralTextureLibrary';
import {
  BridgeGeometryBuckets,
  WalkableDeckBox,
  appendStyledBridgeGeometry,
  sampleDeckBoxHeightAt,
} from './BridgeGenerator';
import {
  appendCoastalFeatureGeometry,
  appendCoastalHarborGeometry,
} from './CoastalGenerator';
import {
  CONTINENT_BRIDGE_SPOTS,
  CONTINENT_PORTS,
  OPEN_WORLD_WATER_LEVEL,
  TerrainHeightfield,
} from './TerrainHeightfield';

export interface CoastalBoatsOptions {
  heightfield: TerrainHeightfield;
  lightRegistry: SceneLightRegistry;
  surfaceBundle: SurfaceAtlasBundle;
  pbrTextures: ProceduralTextureLibrary;
}

interface BoatAgent {
  anchorX: number;
  anchorZ: number;
  orbitRx: number;
  orbitRz: number;
  phase: number;
  angularSpeed: number;
  scale: number;
  moored: boolean;
  mooredYaw: number;
  x: number;
  z: number;
  yaw: number;
}

const _dummy = new THREE.Object3D();

const WAKE_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  }
`;

const WAKE_FRAG = /* glsl */ `
  precision highp float;
  uniform float uTime;
  uniform sampler2D uWaterAtlas;
  uniform float uGlyphCount;
  varying vec2 vUv;

  void main() {
    // V-shaped trailing ASCII foam wake behind patrolling boats & ferries
    float trailT = 1.0 - vUv.y;
    float halfSpread = mix(0.14, 0.48, trailT);
    float sideDist = abs(vUv.x - 0.5);
    float vEdge = exp(-pow((sideDist - halfSpread * 0.72) / 0.085, 2.0));
    float centerWash = exp(-pow(sideDist / 0.14, 2.0)) * 0.45 * (1.0 - trailT);
    float fade = (1.0 - trailT) * smoothstep(0.0, 0.14, trailT);
    float energy = clamp((vEdge + centerWash) * fade, 0.0, 1.0);
    if (energy < 0.08) discard;

    vec2 grid = vec2(vUv.x * 7.0, vUv.y * 12.0 - uTime * 4.5);
    vec2 cellUv = fract(grid);
    float gIdx = energy > 0.55 ? 3.0 : energy > 0.28 ? 2.0 : 1.0;
    vec2 atlasUv = vec2((gIdx + mix(0.08, 0.92, cellUv.x)) / max(uGlyphCount, 1.0), mix(0.08, 0.92, cellUv.y));
    float mask = smoothstep(0.28, 0.62, texture2D(uWaterAtlas, atlasUv).r);
    if (mask < 0.25) discard;

    vec3 col = mix(vec3(0.42, 0.72, 0.88), vec3(0.86, 0.96, 1.0), energy);
    gl_FragColor = vec4(col * (0.45 + energy * 0.55), mask * energy * 0.85);
  }
`;

/**
 * Batched Bridges (5 styles via `BridgeGenerator`), Coastal Harbors & Features (via `CoastalGenerator`),
 * Forest Mirror Lake South Pier, and moored/patrolling boats with ASCII wakes.
 * Uses `heightfield.hydrology` as its single source of truth.
 */
export class CoastalBoatsSystem {
  public readonly group = new THREE.Group();

  private readonly timberMaterial: AsciiSurfaceMaterial;
  private readonly stoneMaterial: AsciiSurfaceMaterial;
  private readonly techSteelMaterial: AsciiSurfaceMaterial;
  private readonly boatHullMaterial: AsciiSurfaceMaterial;
  private readonly beaconMaterial: THREE.MeshBasicMaterial;
  private readonly beaconCyanMaterial: THREE.MeshBasicMaterial;
  private readonly wakeMaterial: THREE.ShaderMaterial;

  private readonly boatMesh: THREE.InstancedMesh;
  private readonly boatLanternMesh: THREE.InstancedMesh;
  private readonly wakeMesh: THREE.InstancedMesh;

  private readonly walkableDecks: WalkableDeckBox[] = [];
  private readonly boats: BoatAgent[] = [];
  private readonly disposables: Array<{ dispose: () => void }> = [];
  private readonly bridgeCount: number;
  private readonly portCount: number;
  private externalBoatsActive = false;
  private disposed = false;

  constructor(options: CoastalBoatsOptions) {
    const stoneAtlas = options.surfaceBundle.stoneAtlas;
    const hydrology = options.heightfield.hydrology;
    const mainLake = hydrology.mainLake;

    this.timberMaterial = new AsciiSurfaceMaterial({
      atlas: stoneAtlas,
      lightRegistry: options.lightRegistry,
      preset: 'darkTimber',
      pbrSet: options.pbrTextures.darkTimber,
      normalScale: 0.95,
    });

    this.stoneMaterial = new AsciiSurfaceMaterial({
      atlas: stoneAtlas,
      lightRegistry: options.lightRegistry,
      preset: 'wetFlagstone',
      pbrSet: options.pbrTextures.wetFlagstone,
      normalScale: 0.96,
    });

    this.techSteelMaterial = new AsciiSurfaceMaterial({
      atlas: stoneAtlas,
      lightRegistry: options.lightRegistry,
      preset: 'wetFlagstone',
      baseColor: 0x263442,
      rimColor: 0x38bdf8,
      lumScale: 0.66,
      wetSpecularity: 0.95,
      wetPuddleReflect: 0.85,
      pbrSet: options.pbrTextures.wetFlagstone,
      normalScale: 0.85,
    });

    this.boatHullMaterial = new AsciiSurfaceMaterial({
      atlas: stoneAtlas,
      lightRegistry: options.lightRegistry,
      preset: 'darkWood',
      surfaceRole: 'character',
      baseColor: 0x8d6c52,
      rimColor: 0xaed8f4,
      lumScale: 0.72,
      pbrSet: options.pbrTextures.darkTimber,
    });

    this.beaconMaterial = new THREE.MeshBasicMaterial({
      color: 0xffc66d,
      toneMapped: false,
    });

    this.beaconCyanMaterial = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      toneMapped: false,
    });

    this.wakeMaterial = new THREE.ShaderMaterial({
      vertexShader: WAKE_VERT,
      fragmentShader: WAKE_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
      uniforms: {
        uTime: { value: 0 },
        uWaterAtlas: { value: options.surfaceBundle.waterAtlas.screenTexture },
        uGlyphCount: { value: options.surfaceBundle.waterAtlas.glyphCount },
      },
    });

    this.disposables.push(
      this.timberMaterial,
      this.stoneMaterial,
      this.techSteelMaterial,
      this.boatHullMaterial,
      this.beaconMaterial,
      this.beaconCyanMaterial,
      this.wakeMaterial
    );

    const buckets: BridgeGeometryBuckets = {
      timber: [],
      stone: [],
      techSteel: [],
      beaconWarm: [],
      beaconCyan: [],
    };

    // 1. Build all HydrologySystem bridges (5 distinct architectural styles, bank-aligned)
    const bridges = hydrology.getBridges();
    this.bridgeCount = bridges.length || CONTINENT_BRIDGE_SPOTS.length;
    for (let i = 0; i < bridges.length; i++) {
      appendStyledBridgeGeometry(bridges[i], options.heightfield, buckets, this.walkableDecks);
    }

    // 2. Build all Coastal Harbors (`hydrology.harbors`) + secondary coastal features
    const harbors =
      hydrology.harbors.length > 0
        ? hydrology.harbors
        : CONTINENT_PORTS.map((p) => ({
            id: p.id,
            name: p.name,
            x: p.x,
            z: p.z,
            seaYaw: p.seaYaw,
            pierLength: 19.0,
            pierWidth: 4.6,
            isMajor: true,
          }));
    this.portCount = harbors.length;

    for (let i = 0; i < harbors.length; i++) {
      const h = harbors[i];
      const anchors = appendCoastalHarborGeometry(h, buckets, this.walkableDecks);

      // 1 moored decorative harbor boat + 1 coastal patrol vessel
      this.boats.push({
        anchorX: anchors.mooredAnchorX,
        anchorZ: anchors.mooredAnchorZ,
        orbitRx: 0,
        orbitRz: 0,
        phase: i * 1.4,
        angularSpeed: 0,
        scale: 1.05,
        moored: true,
        mooredYaw: h.seaYaw,
        x: 0,
        z: 0,
        yaw: h.seaYaw,
      });
      this.boats.push({
        anchorX: anchors.ferryAnchorX,
        anchorZ: anchors.ferryAnchorZ,
        orbitRx: 26.0,
        orbitRz: 16.0,
        phase: i * 1.9 + 0.6,
        angularSpeed: 0.14 + (i % 2) * 0.04,
        scale: 1.28,
        moored: false,
        mooredYaw: 0,
        x: 0,
        z: 0,
        yaw: 0,
      });
    }

    for (let i = 0; i < hydrology.coastalFeatures.length; i++) {
      appendCoastalFeatureGeometry(hydrology.coastalFeatures[i], buckets, this.walkableDecks);
    }

    // 3. Forest Mirror Lake South Pier (aligned to dynamic `mainLake.centerX / centerZ`)
    const lakePierLen = 11.5;
    const lakePierW = 3.2;
    const lakePierDeckY = OPEN_WORLD_WATER_LEVEL + 0.42;
    const lakePierCx = mainLake.centerX;
    const lakePierCz = mainLake.centerZ + mainLake.meanRadius - 3.0;

    this.walkableDecks.push({
      id: 'forest_lake_south_pier',
      cx: lakePierCx,
      cz: lakePierCz,
      cosYaw: 1,
      sinYaw: 0,
      halfW: lakePierW * 0.5 + 0.2,
      halfL: lakePierLen * 0.5 + 0.7,
      bankAY: lakePierDeckY,
      bankBY: lakePierDeckY,
      archHeight: 0,
      thicknessOffset: 0.15,
    });

    const lakePierMat = new THREE.Matrix4().makeTranslation(lakePierCx, lakePierDeckY, lakePierCz);
    buckets.timber.push({
      geometry: new THREE.BoxGeometry(lakePierW, 0.28, lakePierLen),
      matrix: lakePierMat.clone(),
    });
    for (const side of [-1.42, 1.42]) {
      for (const zOff of [-5.2, -1.6, 2.0, 5.2]) {
        buckets.timber.push({
          geometry: new THREE.CylinderGeometry(0.14, 0.18, 2.6, 6),
          matrix: lakePierMat.clone().multiply(new THREE.Matrix4().makeTranslation(side, -1.0, zOff)),
        });
      }
      buckets.beaconWarm.push({
        geometry: new THREE.BoxGeometry(0.28, 0.34, 0.28),
        matrix: lakePierMat.clone().multiply(new THREE.Matrix4().makeTranslation(side, 0.96, -lakePierLen * 0.47)),
      });
      buckets.timber.push({
        geometry: new THREE.BoxGeometry(0.16, 0.88, 0.16),
        matrix: lakePierMat.clone().multiply(new THREE.Matrix4().makeTranslation(side, 0.44, -lakePierLen * 0.47)),
      });
    }

    // 2 Serene decorative boats on the Forest Mirror Lake
    this.boats.push({
      anchorX: lakePierCx + 3.4,
      anchorZ: lakePierCz - 2.6,
      orbitRx: 0,
      orbitRz: 0,
      phase: 0.4,
      angularSpeed: 0,
      scale: 0.85,
      moored: true,
      mooredYaw: 0.25,
      x: 0,
      z: 0,
      yaw: 0.25,
    });
    this.boats.push({
      anchorX: mainLake.centerX - 4.0,
      anchorZ: mainLake.centerZ - 3.5,
      orbitRx: 11.5,
      orbitRz: 8.5,
      phase: 1.1,
      angularSpeed: 0.16,
      scale: 0.92,
      moored: false,
      mooredYaw: 0,
      x: 0,
      z: 0,
      yaw: 0,
    });

    // Merge static buckets (at most 5 draw calls for ALL bridges, harbors, docks, sea stacks & pier)
    const attachBucket = (
      entries: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }>,
      mat: THREE.Material,
      castShadow: boolean,
      skipNormal = false
    ) => {
      if (entries.length === 0) return;
      const geo = mergeNormalizedGeometries(entries);
      this.disposables.push(geo);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = castShadow;
      mesh.receiveShadow = castShadow;
      if (skipNormal) mesh.userData.skipNormalPass = true;
      this.group.add(mesh);
    };

    attachBucket(buckets.timber, this.timberMaterial, true);
    attachBucket(buckets.stone, this.stoneMaterial, true);
    attachBucket(buckets.techSteel, this.techSteelMaterial, true);
    attachBucket(buckets.beaconWarm, this.beaconMaterial, false, true);
    attachBucket(buckets.beaconCyan, this.beaconCyanMaterial, false, true);

    // 4. Instanced Boats, Boat Bow Lanterns & Trailing ASCII Wakes (3 draw calls total)
    const boatGeo = this.buildBoatGeometry();
    const lanternGeo = new THREE.BoxGeometry(0.28, 0.34, 0.28);
    lanternGeo.translate(0, 1.35, 1.85);
    const wakeGeo = new THREE.PlaneGeometry(3.8, 7.6);
    wakeGeo.rotateX(-Math.PI * 0.5);
    wakeGeo.translate(0, 0.04, -5.2);
    this.disposables.push(boatGeo, lanternGeo, wakeGeo);

    const boatCount = this.boats.length;
    this.boatMesh = new THREE.InstancedMesh(boatGeo, this.boatHullMaterial, boatCount);
    this.boatLanternMesh = new THREE.InstancedMesh(lanternGeo, this.beaconMaterial, boatCount);
    this.wakeMesh = new THREE.InstancedMesh(wakeGeo, this.wakeMaterial, boatCount);
    this.boatMesh.castShadow = true;
    this.boatLanternMesh.userData.skipNormalPass = true;
    this.wakeMesh.userData.skipNormalPass = true;
    this.wakeMesh.userData.skipWaterReflection = true;
    this.group.add(this.boatMesh, this.boatLanternMesh, this.wakeMesh);
  }

  private buildBoatGeometry(): THREE.BufferGeometry {
    const entries: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
    entries.push({
      geometry: new THREE.BoxGeometry(1.75, 0.58, 4.4),
      matrix: new THREE.Matrix4().makeTranslation(0, 0.16, 0),
    });
    entries.push({
      geometry: new THREE.ConeGeometry(0.95, 1.45, 4),
      matrix: new THREE.Matrix4()
        .makeTranslation(0, 0.26, 2.75)
        .multiply(new THREE.Matrix4().makeRotationX(Math.PI * 0.5))
        .multiply(new THREE.Matrix4().makeRotationY(Math.PI * 0.25)),
    });
    entries.push({
      geometry: new THREE.BoxGeometry(1.48, 1.05, 1.65),
      matrix: new THREE.Matrix4().makeTranslation(0, 0.92, -0.75),
    });
    entries.push({
      geometry: new THREE.BoxGeometry(1.72, 0.14, 1.95),
      matrix: new THREE.Matrix4().makeTranslation(0, 1.50, -0.75),
    });
    return mergeNormalizedGeometries(entries);
  }

  /**
   * Zero-GC walkable deck height lookup across all styled bridges, harbor piers, rural docks,
   * and the Forest Mirror Lake South Pier.
   */
  public getBridgeDeckHeightAt(x: number, z: number): number | null {
    for (let i = 0; i < this.walkableDecks.length; i++) {
      const h = sampleDeckBoxHeightAt(this.walkableDecks[i], x, z);
      if (h !== null) return h;
    }
    return null;
  }

  public getWalkableDeckCount(): number {
    return this.walkableDecks.length;
  }

  public setExternalBoatsActive(active: boolean): void {
    this.externalBoatsActive = active;
    this.boatMesh.visible = !active;
    this.boatLanternMesh.visible = !active;
    this.wakeMesh.visible = !active;
  }

  public update(dt: number, elapsedTime: number, windStrength = 1.0): void {
    if (this.disposed || this.externalBoatsActive) return;
    const safeDt = Math.min(dt, 0.05);
    this.wakeMaterial.uniforms.uTime.value = elapsedTime;

    for (let i = 0; i < this.boats.length; i++) {
      const b = this.boats[i];
      if (!b.moored) {
        b.phase = (b.phase + b.angularSpeed * safeDt) % (Math.PI * 2);
        const nx = b.anchorX + Math.cos(b.phase) * b.orbitRx;
        const nz = b.anchorZ + Math.sin(b.phase) * b.orbitRz;
        const tx = -Math.sin(b.phase) * b.orbitRx;
        const tz = Math.cos(b.phase) * b.orbitRz;
        b.x = nx;
        b.z = nz;
        b.yaw = Math.atan2(tx, tz);
      } else {
        b.x = b.anchorX;
        b.z = b.anchorZ;
        b.yaw = b.mooredYaw + Math.sin(elapsedTime * 0.9 + b.phase) * 0.05;
      }

      const bobAmp = (b.moored ? 0.05 : 0.09) * Math.min(1.6, 0.7 + windStrength * 0.35);
      const bobY = Math.sin(elapsedTime * 2.1 + b.phase * 2.0) * bobAmp;
      const roll = Math.sin(elapsedTime * 1.65 + b.phase) * 0.045 * Math.min(1.8, windStrength);

      _dummy.position.set(b.x, OPEN_WORLD_WATER_LEVEL + bobY, b.z);
      _dummy.rotation.set(0, b.yaw, roll);
      _dummy.scale.set(b.scale, b.scale, b.scale);
      _dummy.updateMatrix();
      this.boatMesh.setMatrixAt(i, _dummy.matrix);
      this.boatLanternMesh.setMatrixAt(i, _dummy.matrix);

      if (b.moored) {
        _dummy.scale.set(0.0001, 0.0001, 0.0001);
      } else {
        _dummy.position.set(b.x, OPEN_WORLD_WATER_LEVEL + 0.04, b.z);
        _dummy.rotation.set(0, b.yaw, 0);
        _dummy.scale.set(b.scale, 1, b.scale);
      }
      _dummy.updateMatrix();
      this.wakeMesh.setMatrixAt(i, _dummy.matrix);
    }

    this.boatMesh.instanceMatrix.needsUpdate = true;
    this.boatLanternMesh.instanceMatrix.needsUpdate = true;
    this.wakeMesh.instanceMatrix.needsUpdate = true;
  }

  public setWireframe(wireframe: boolean): void {
    this.timberMaterial.wireframe = wireframe;
    this.stoneMaterial.wireframe = wireframe;
    this.techSteelMaterial.wireframe = wireframe;
    this.boatHullMaterial.wireframe = wireframe;
    this.beaconMaterial.wireframe = wireframe;
    this.beaconCyanMaterial.wireframe = wireframe;
    this.wakeMaterial.wireframe = wireframe;
  }

  public getInstanceBudget(): {
    bridges: number;
    ports: number;
    boats: number;
  } {
    return {
      bridges: this.bridgeCount,
      ports: this.portCount,
      boats: this.boats.length,
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.boatMesh.dispose();
    this.boatLanternMesh.dispose();
    this.wakeMesh.dispose();
    for (let i = 0; i < this.disposables.length; i++) {
      this.disposables[i].dispose();
    }
    this.group.clear();
  }
}
