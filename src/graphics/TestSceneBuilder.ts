import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { createNoise2D } from 'simplex-noise';
import type { InteractionSfx } from '../audio/InteractionSfx';
import type { EventBus, KurojiEventMap } from '../core/EventBus';
import { GAME_CONFIG } from '../core/GameConfig';
import { InputManager } from '../engine/InputManager';
import { CameraUpdateContext, ThirdPersonCamera } from '../engine/ThirdPersonCamera';
import { Player, type PlayerModelMode, type SkinnedGlbStatus } from '../gameplay/player/Player';
import { CylinderObstacle, PlayerMovement } from '../gameplay/player/PlayerMovement';
import { PlayerStateMachine } from '../gameplay/player/PlayerStateMachine';
import {
  animateArticulatedNpcRig,
  createSharedNpcRigResources,
  disposeSharedNpcRigResources,
  instantiateArticulatedNpcRig,
  type ArticulatedNpcRig,
  type NpcArchetype,
} from '../entities/NpcSystem';
import { AllySummonSystem } from '../entities/AllySummonSystem';
import { EnemySystem } from '../entities/EnemySystem';
import type { CombatCallbacks, CombatPlayerContext } from '../combat/CombatSystem';
import { AsciiMaterialFactory } from './AsciiMaterialFactory';
import { AsciiSpellVfx } from './AsciiSpellVfx';
import { AsciiSurfaceMaterial, SceneLightRegistry } from './AsciiSurfaceMaterial';
import { CinematicPropsSystem } from './CinematicPropsSystem';
import {
  AuraPreset,
  EmissiveFxBuilder,
  MergeGeometryEntry,
  getAuraPresetSpec,
  getAuraPrimaryColorHex,
  getNextAuraPreset,
  mergeNormalizedGeometries,
} from './EmissiveFxBuilder';
import type { SurfaceType } from '../world/TerrainHeightfield';
import { DustAndSparksSystem } from './DustAndSparksSystem';
import { GlyphAtlasGenerator } from './GlyphAtlasGenerator';
import {
  AsciiWillOTheWisp,
  AtmosphericParticlesSystem,
  GlyphParticleSystem,
} from './GlyphParticleSystem';
import { OrganicFoliageSystem } from './OrganicFoliageSystem';
import { ProceduralTextureLibrary } from './ProceduralTextureLibrary';
import { ReflectiveWater } from './ReflectiveWater';
import { RenderMode, requestDimensionalSlice } from './Renderer';
import {
  GrassGlyphMode,
  SPELL_DEFINITIONS,
  SpellKey,
  computeAimYawFromPoints,
  computeClampedSpellTarget,
  createInitialSpellCooldowns,
  stepSpellCooldowns,
  triggerSpellCooldown,
} from './asciiMath';

export const CHUNK_SIZE = 32;
export const DEFAULT_FOG_DENSITY = 0.0155;
export const DEFAULT_WIND_INTENSITY = 1.0;

function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeTransformMatrix(
  px: number,
  py: number,
  pz: number,
  rx = 0,
  ry = 0,
  rz = 0,
  sx = 1,
  sy = 1,
  sz = 1
): THREE.Matrix4 {
  _dummy.position.set(px, py, pz);
  _dummy.rotation.set(rx, ry, rz);
  _dummy.scale.set(sx, sy, sz);
  _dummy.updateMatrix();
  return _dummy.matrix.clone();
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
    grad.addColorStop(0, 'rgba(0, 0, 0, 0.88)');
    grad.addColorStop(0.55, 'rgba(0, 0, 0, 0.42)');
    grad.addColorStop(1, 'rgba(0, 0, 0, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 128, 128);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createChamferedSlabGeometry(): THREE.BufferGeometry {
  const w = 0.62;
  const d = 0.44;
  const c = 0.08;
  const shape = new THREE.Shape();
  shape.moveTo(-w + c, -d);
  shape.lineTo(w - c, -d);
  shape.lineTo(w, -d + c);
  shape.lineTo(w, d - c);
  shape.lineTo(w - c, d);
  shape.lineTo(-w + c, d);
  shape.lineTo(-w, d - c);
  shape.lineTo(-w, -d + c);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.08,
    bevelEnabled: true,
    bevelThickness: 0.03,
    bevelSize: 0.03,
    bevelSegments: 1,
  });
  geo.rotateX(-Math.PI * 0.5);
  geo.center();
  geo.translate(0, 0.06, 0);
  geo.computeVertexNormals();
  return geo;
}

function createCurvedPagodaRoofGeometry(
  baseWidth: number,
  baseDepth: number,
  ridgeWidth: number,
  height: number
): THREE.BufferGeometry {
  const segX = 12;
  const segZ = 12;
  const geo = new THREE.PlaneGeometry(baseWidth, baseDepth, segX, segZ);
  geo.rotateX(-Math.PI * 0.5);

  const pos = geo.attributes.position as THREE.BufferAttribute;
  const halfW = baseWidth * 0.5;
  const halfD = baseDepth * 0.5;
  const halfRidge = ridgeWidth * 0.5;

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);

    const ax = Math.abs(x);
    const az = Math.abs(z);

    const nx = Math.max(0, (ax - halfRidge) / Math.max(0.01, halfW - halfRidge));
    const nz = az / Math.max(0.01, halfD);
    const edgeFactor = Math.min(1, Math.max(nx, nz));
    const slope = Math.pow(1 - edgeFactor, 1.55) * height;
    const cornerStrength = Math.pow(Math.min(1, ax / halfW) * Math.min(1, az / halfD), 2.2);
    const eaveLift = cornerStrength * 0.55;

    pos.setY(i, slope + eaveLift);
  }

  const uvAttr = geo.attributes.uv as THREE.BufferAttribute | undefined;
  if (uvAttr) {
    const scaleU = Math.max(2.0, baseWidth * 0.45);
    const scaleV = Math.max(2.0, baseDepth * 0.45);
    for (let i = 0; i < uvAttr.count; i++) {
      uvAttr.setXY(i, uvAttr.getX(i) * scaleU, uvAttr.getY(i) * scaleV);
    }
    uvAttr.needsUpdate = true;
  }

  geo.computeVertexNormals();
  return geo;
}

function applyBoxWorldUVs(geo: THREE.BufferGeometry, uvScale = 0.55): void {
  const pos = geo.attributes.position as THREE.BufferAttribute | undefined;
  if (!pos) return;
  if (!geo.attributes.normal) {
    geo.computeVertexNormals();
  }
  const norm = geo.attributes.normal as THREE.BufferAttribute;
  const uvs = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const nx = Math.abs(norm.getX(i));
    const ny = Math.abs(norm.getY(i));
    const nz = Math.abs(norm.getZ(i));
    if (ny >= nx && ny >= nz) {
      uvs[i * 2] = x * uvScale;
      uvs[i * 2 + 1] = z * uvScale;
    } else if (nx >= nz) {
      uvs[i * 2] = z * uvScale;
      uvs[i * 2 + 1] = y * uvScale;
    } else {
      uvs[i * 2] = x * uvScale;
      uvs[i * 2 + 1] = y * uvScale;
    }
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
}

export interface TestSceneHandle {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  debugGroup: THREE.Group;
  lightRegistry: SceneLightRegistry;
  update: (dt: number, elapsedTime: number) => void;
  setRenderMode: (mode: RenderMode) => void;
  setDebugMode: (debugActive: boolean, wireframeActive: boolean) => void;
  setTileDensity: (multiplier: number) => void;
  setAsciiContrastGamma: (contrast: number, gamma: number) => void;
  setWindIntensity: (intensity: number) => void;
  setGrassGlyphMode: (mode: GrassGlyphMode) => void;
  setGrassOverlapDensity: (density: number) => void;
  setFoliageOverlapEnabled: (enabled: boolean) => void;
  setRainIntensity: (intensity: number) => void;
  setSceneryBrightness: (brightness: number) => void;
  setCoatFoldContrast: (contrast: number) => void;
  setCrimsonArmorGlow: (glow: number) => void;
  setIndigoArmorGlow: (glow: number) => void;
  setPlayerModelMode: (mode: PlayerModelMode) => Promise<Readonly<SkinnedGlbStatus>>;
  uploadPlayerGlb: (file: File) => Promise<Readonly<SkinnedGlbStatus>>;
  getPlayerModelMode: () => PlayerModelMode;
  getPlayerGlbStatus: () => Readonly<SkinnedGlbStatus>;
  setAuraPreset: (preset: AuraPreset) => void;
  getAuraPreset: () => AuraPreset;
  setFogDensity: (density: number) => void;
  setTemperatureCycleEnabled?: (enabled: boolean) => void;
  setAsciiConvert?: (amount: number) => void;
  resetHeroCamera: () => void;
  triggerAbility: (pos?: { x: number; y: number; z: number }) => void;
  castSpell: (key: SpellKey, ignoreCooldown?: boolean) => boolean;
  spawnEnemyWave: () => number;
  getHeroPosition: (out: THREE.Vector3) => THREE.Vector3;
  getCameraZoomScale: () => number;
  toggleHeroHat: () => boolean;
  isHeroHatVisible: () => boolean;
  resize: (width: number, height: number) => void;
  dispose: () => void;
}

const _dummy = new THREE.Object3D();
const _tmpColor = new THREE.Color();
const _aimHit = new THREE.Vector3();
const _bladeLightPos = new THREE.Vector3();
const _courtyardCamCtx: CameraUpdateContext = {};
const HERO_ORIGIN = new THREE.Vector3(0.0, 0.0, 0.2);
const SHRINE_ORIGIN = new THREE.Vector3(4.2, 0.0, -6.2);
const POND_ORIGIN = new THREE.Vector3(3.4, 0.025, 2.8);
const POND_RADIUS = 3.85;
const TREE_ORIGIN = new THREE.Vector3(-6.4, 0.0, -0.4);

function distToSegment2D(
  x: number,
  z: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): number {
  const vx = bx - ax;
  const vz = bz - az;
  const wx = x - ax;
  const wz = z - az;
  const lenSq = vx * vx + vz * vz;
  const t = lenSq > 0.0001 ? Math.max(0, Math.min(1, (wx * vx + wz * vz) / lenSq)) : 0;
  const px = ax + t * vx;
  const pz = az + t * vz;
  return Math.hypot(x - px, z - pz);
}

/**
 * Builds the Shrine Courtyard Micro-HD Diorama heavily batched via `mergeNormalizedGeometries`
 * and `InstancedMesh` so the ENTIRE 5-pass pipeline runs strictly under 100 Draw Calls at 60 FPS.
 */
export function buildTestScene(
  webglRenderer: THREE.WebGLRenderer,
  isSoftwareGl: boolean,
  input?: InputManager,
  eventBus?: EventBus<KurojiEventMap>,
  interactionSfx?: InteractionSfx
): TestSceneHandle {
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const wireframeTargets: THREE.MeshStandardMaterial[] = [];
  const textures: THREE.Texture[] = [];

  const trackGeo = <T extends THREE.BufferGeometry>(geo: T): T => {
    geometries.push(geo);
    return geo;
  };
  const trackMat = <T extends THREE.Material>(mat: T, allowWireframe = true): T => {
    materials.push(mat);
    if (allowWireframe && mat instanceof THREE.MeshStandardMaterial) {
      wireframeTargets.push(mat);
    }
    return mat;
  };
  const trackTex = <T extends THREE.Texture>(tex: T): T => {
    textures.push(tex);
    return tex;
  };

  // --- Scene & Deep Nocturnal Ink-Black Void Atmosphere (Videos 1–7) ---
  const scene = new THREE.Scene();
  const bgHex = 0x010203;
  const fogHex = 0x010203;
  scene.background = new THREE.Color(bgHex);
  const fog = new THREE.FogExp2(fogHex, DEFAULT_FOG_DENSITY);
  scene.fog = fog;

  const pmremGenerator = new THREE.PMREMGenerator(webglRenderer);
  const envRenderTarget = pmremGenerator.fromScene(new RoomEnvironment(), 0.04);
  scene.environment = envRenderTarget.texture;
  scene.environmentIntensity = 0.22;
  pmremGenerator.dispose();
  trackTex(envRenderTarget.texture);

  const maxAnisotropy = Math.min(8, webglRenderer.capabilities.getMaxAnisotropy());
  const surfaceAtlas = new GlyphAtlasGenerator({ maxAnisotropy });
  const surfaceBundle = GlyphAtlasGenerator.createSurfaceAtlasBundle(maxAnisotropy);
  const foliageAtlas = GlyphAtlasGenerator.createFoliageGlyphAtlas(maxAnisotropy);
  const spellAtlas = GlyphAtlasGenerator.createSpellGlyphAtlas(maxAnisotropy);
  const pbrTextures = new ProceduralTextureLibrary({ maxAnisotropy, size: 512 });
  const lightRegistry = new SceneLightRegistry();
  lightRegistry.setDirectionalLight(new THREE.Vector3(-6, 26, 16), 0xa8c8e6, 1.28);
  lightRegistry.setHemisphereLight(0x2c4660, 0x090e14, 0.62);
  lightRegistry.setFog(fogHex, DEFAULT_FOG_DENSITY);

  const materialFactory = new AsciiMaterialFactory(surfaceAtlas, lightRegistry);
  const contactShadowTex = trackTex(createContactShadowTexture());

  // --- Locked Isometric Follow Camera (no free orbit) ---
  const isoCamera = new ThirdPersonCamera(
    16 / 9,
    () => 0,
    [],
    isSoftwareGl,
    {
      ...GAME_CONFIG.camera,
      orthographic: true,
    }
  );
  const camera = isoCamera.camera;
  isoCamera.update(0.016, HERO_ORIGIN);

  // --- Lighting Rig ---
  const hemiLight = new THREE.HemisphereLight(0x2c4660, 0x090e14, 0.62);
  scene.add(hemiLight);

  const moonLight = new THREE.DirectionalLight(0xa8c8e6, 1.28);
  moonLight.position.set(-6, 26, 16);
  if (!isSoftwareGl) {
    moonLight.castShadow = true;
    moonLight.shadow.mapSize.set(2048, 2048);
    moonLight.shadow.camera.near = 4;
    moonLight.shadow.camera.far = 58;
    moonLight.shadow.camera.left = -18;
    moonLight.shadow.camera.right = 18;
    moonLight.shadow.camera.top = 18;
    moonLight.shadow.camera.bottom = -18;
    moonLight.shadow.bias = -0.0004;
    moonLight.shadow.normalBias = 0.025;
  }
  scene.add(moonLight);

  const shrineWarmPos = new THREE.Vector3(SHRINE_ORIGIN.x - 1.2, 2.7, SHRINE_ORIGIN.z + 2.0);
  const shrineWarmLight = new THREE.PointLight(0xffb347, 6.2, 8.0, 1.65);
  shrineWarmLight.position.copy(shrineWarmPos);
  scene.add(shrineWarmLight);

  lightRegistry.registerPointLight({
    id: 'shrineWarm',
    position: shrineWarmPos,
    color: 0xffb347,
    intensity: 0.82,
    distance: 7.5,
    decay: 1.65,
  });

  const moonPinePos = new THREE.Vector3(TREE_ORIGIN.x + 1.4, 5.2, TREE_ORIGIN.z - 0.8);
  lightRegistry.registerPointLight({
    id: 'moonPineAccent',
    position: moonPinePos,
    color: 0x8ad6ea,
    intensity: 0.72,
    distance: 8.5,
    decay: 1.5,
  });

  // --- Ground Soil Plane (1 DC) with calibrated triplanar 3D Surface ASCII ---
  const soilMat = trackMat(
    new AsciiSurfaceMaterial({
      atlas: surfaceBundle.stoneAtlas,
      lightRegistry,
      preset: 'terrainDark',
      pbrSet: pbrTextures.terrainSoilMossRock,
      normalScale: 0.78,
      triplanarScale: 6.4,
    }),
    false
  );
  const soilPlane = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(92, 92, 1, 1)), soilMat);
  soilPlane.rotation.x = -Math.PI * 0.5;
  soilPlane.position.y = -0.01;
  soilPlane.receiveShadow = !isSoftwareGl;
  soilPlane.userData.skipWaterReflection = true;
  scene.add(soilPlane);

  // --- Layer 1 Architectural 3D Surface ASCII Materials (Wet Reflective Flagstones & Roofs) ---
  const stoneSlabMat = trackMat(
    new AsciiSurfaceMaterial({
      atlas: surfaceBundle.stoneAtlas,
      lightRegistry,
      preset: 'wetFlagstone',
      pbrSet: pbrTextures.wetFlagstone,
      normalScale: 1.04,
      triplanarScale: 4.8,
      lumScale: 1.02,
      underlayStrength: 0.04,
      wetPuddleReflect: 0.58,
    }),
    false
  );
  const courtyardSlabMat = trackMat(
    new AsciiSurfaceMaterial({
      atlas: surfaceBundle.stoneAtlas,
      lightRegistry,
      preset: 'wetFlagstone',
      pbrSet: pbrTextures.wetFlagstone,
      normalScale: 1.04,
      mappingMode: 'triplanar',
      triplanarScale: 4.8,
      lumScale: 1.02,
      underlayStrength: 0.04,
      wetSpecularity: 0.88,
      wetPuddleReflect: 0.60,
    }),
    false
  );
  const roofSlateMat = trackMat(
    new AsciiSurfaceMaterial({
      atlas: surfaceBundle.stoneAtlas,
      lightRegistry,
      preset: 'roofSlate',
      pbrSet: pbrTextures.roofTiles,
      normalScale: 1.05,
      mappingMode: 'uv',
      tileScale: [5.4, 5.0],
      lumScale: 0.46,
      wetSpecularity: 0.62,
      side: THREE.DoubleSide,
    }),
    false
  );
  const darkTimberMat = trackMat(
    new AsciiSurfaceMaterial({
      atlas: surfaceBundle.stoneAtlas,
      lightRegistry,
      preset: 'darkTimber',
      pbrSet: pbrTextures.darkTimber,
      normalScale: 0.98,
    }),
    false
  );
  const shrinePillarMat = trackMat(
    new AsciiSurfaceMaterial({
      atlas: surfaceBundle.stoneAtlas,
      lightRegistry,
      preset: 'shrinePillar',
      pbrSet: pbrTextures.darkTimber,
      normalScale: 0.95,
    }),
    false
  );
  const courtyardNpcRes = createSharedNpcRigResources(surfaceBundle.heroAtlas, lightRegistry, pbrTextures);

  // --- Layer 1a: Chamfered Stone Slabs (1 InstancedMesh DC) ---
  const rng = createSeededRandom(31337);
  const noise2D = createNoise2D(createSeededRandom(4242));
  const slabGeo = trackGeo(createChamferedSlabGeometry());
  applyBoxWorldUVs(slabGeo, 0.85);

  const isOnStonePath = (x: number, z: number): boolean => {
    if (Math.hypot(x - HERO_ORIGIN.x, z - HERO_ORIGIN.z) < 2.25) return true;
    if (distToSegment2D(x, z, -5.2, 6.4, -1.6, 2.8) < 1.25) return true;
    if (distToSegment2D(x, z, -1.6, 2.8, 0.0, 0.2) < 1.45) return true;
    if (distToSegment2D(x, z, 0.0, 0.2, 2.2, -3.5) < 1.45) return true;
    if (distToSegment2D(x, z, -5.0, -2.0, -1.0, -5.2) < 1.35) return true;
    if (distToSegment2D(x, z, -2.8, -2.5, 0.0, 0.2) < 1.35) return true;
    return false;
  };

  const slabTransforms: Array<{
    x: number;
    y: number;
    z: number;
    rx: number;
    ry: number;
    rz: number;
    sx: number;
    sy: number;
    sz: number;
    shade: number;
  }> = [];

  const gridAngle = -Math.PI * 0.14;
  const cosA = Math.cos(gridAngle);
  const sinA = Math.sin(gridAngle);

  for (let row = -11; row <= 11; row++) {
    for (let col = -11; col <= 11; col++) {
      const lx = col * 1.32 + (row % 2 === 0 ? 0 : 0.64) + (rng() - 0.5) * 0.14;
      const lz = row * 0.98 + (rng() - 0.5) * 0.12;
      const wx = lx * cosA - lz * sinA;
      const wz = lx * sinA + lz * cosA;

      if (Math.hypot(wx - POND_ORIGIN.x, wz - POND_ORIGIN.z) < POND_RADIUS + 0.25) continue;
      if (Math.hypot(wx - SHRINE_ORIGIN.x, wz - SHRINE_ORIGIN.z) < 3.9) continue;
      if (Math.hypot(wx - TREE_ORIGIN.x, wz - TREE_ORIGIN.z) < 1.8) continue;

      const onPath = isOnStonePath(wx, wz);
      const scatterNoise = noise2D(wx * 0.28, wz * 0.28);
      if (!onPath && !(scatterNoise > 0.44 && Math.hypot(wx, wz) < 8.8)) continue;

      slabTransforms.push({
        x: wx,
        y: -0.015 + (rng() - 0.5) * 0.045,
        z: wz,
        rx: (rng() - 0.5) * 0.055,
        ry: gridAngle + (rng() - 0.5) * 0.16,
        rz: (rng() - 0.5) * 0.055,
        sx: 0.78 + rng() * 0.34,
        sy: 0.78 + rng() * 0.48,
        sz: 0.78 + rng() * 0.34,
        shade: 0.66 + rng() * 0.42,
      });
    }
  }

  const shoreStones: Array<[number, number, number]> = [
    [1.1, 2.7, 0.88],
    [0.2, 4.1, 0.84],
    [-0.9, 5.2, 0.9],
    [-2.1, 6.2, 0.85],
    [2.3, 6.9, 0.78],
  ];
  for (const [sx, sz, sc] of shoreStones) {
    slabTransforms.push({
      x: sx,
      y: 0.01,
      z: sz,
      rx: (rng() - 0.5) * 0.04,
      ry: rng() * Math.PI,
      rz: (rng() - 0.5) * 0.04,
      sx: sc,
      sy: 1.0,
      sz: sc * 0.9,
      shade: 0.82,
    });
  }

  const slabsInstanced = new THREE.InstancedMesh(slabGeo, courtyardSlabMat, slabTransforms.length);
  for (let i = 0; i < slabTransforms.length; i++) {
    const t = slabTransforms[i];
    _dummy.position.set(t.x, t.y, t.z);
    _dummy.rotation.set(t.rx, t.ry, t.rz);
    _dummy.scale.set(t.sx, t.sy, t.sz);
    _dummy.updateMatrix();
    slabsInstanced.setMatrixAt(i, _dummy.matrix);
    _tmpColor.setRGB(t.shade * 0.92, t.shade * 0.96, t.shade * 1.03);
    slabsInstanced.setColorAt(i, _tmpColor);
  }
  slabsInstanced.instanceMatrix.needsUpdate = true;
  if (slabsInstanced.instanceColor) slabsInstanced.instanceColor.needsUpdate = true;
  slabsInstanced.computeBoundingSphere();
  slabsInstanced.userData.skipWaterReflection = true;
  scene.add(slabsInstanced);

  // --- Layer 3 Builder ---
  const emissiveFx = new EmissiveFxBuilder(lightRegistry);
  const crimsonAbility = emissiveFx.createCrimsonAbility(scene);
  crimsonAbility.group.userData.skipWaterReflection = true;
  scene.add(crimsonAbility.group);

  // --- Layer 1b: Batched Two-Tier Pagoda / Shrine (7 draw calls total, down from ~38!) ---
  const shrineGroup = new THREE.Group();
  shrineGroup.position.copy(SHRINE_ORIGIN);
  shrineGroup.rotation.y = -Math.PI * 0.16;

  const roofRidgeMat = trackMat(
    new AsciiSurfaceMaterial({
      atlas: surfaceBundle.stoneAtlas,
      lightRegistry,
      preset: 'roofSlate',
      baseColor: 0x96b6d6,
      rimColor: 0xcce8ff,
      rimStrength: 0.56,
      lumScale: 0.48,
      mappingMode: 'uv',
      tileScale: [7.5, 4.5],
      pbrSet: pbrTextures.roofTiles,
    }),
    false
  );

  const lowerShojiMat = emissiveFx.createShojiMaterial(5, 6, fogHex, DEFAULT_FOG_DENSITY);
  const upperShojiMat = emissiveFx.createShojiMaterial(4, 4, fogHex, DEFAULT_FOG_DENSITY);

  // 1. Merged Stone Plinths + Monumental 5-Step Shrine Staircase & Cheek Walls (1 DC)
  const mergedPlinthGeo = trackGeo(
    mergeNormalizedGeometries(
      [
        { geometry: new THREE.BoxGeometry(7.6, 0.54, 6.1), matrix: makeTransformMatrix(0, 0.27, 0) },
        { geometry: new THREE.BoxGeometry(6.5, 0.42, 5.1), matrix: makeTransformMatrix(0, 0.75, 0) },
        // Wide monumental stepped approach with crisp high-contrast treads
        { geometry: new THREE.BoxGeometry(3.95, 0.20, 0.72), matrix: makeTransformMatrix(0, 0.10, 4.35) },
        { geometry: new THREE.BoxGeometry(3.75, 0.36, 0.70), matrix: makeTransformMatrix(0, 0.18, 3.85) },
        { geometry: new THREE.BoxGeometry(3.55, 0.54, 0.68), matrix: makeTransformMatrix(0, 0.27, 3.38) },
        { geometry: new THREE.BoxGeometry(3.35, 0.72, 0.66), matrix: makeTransformMatrix(0, 0.36, 2.92) },
        { geometry: new THREE.BoxGeometry(3.15, 0.90, 0.64), matrix: makeTransformMatrix(0, 0.45, 2.48) },
        // Flanking carved stone staircase cheek walls
        { geometry: new THREE.BoxGeometry(0.42, 0.98, 2.65), matrix: makeTransformMatrix(-1.95, 0.44, 3.45, -0.22, 0, 0) },
        { geometry: new THREE.BoxGeometry(0.42, 0.98, 2.65), matrix: makeTransformMatrix(1.95, 0.44, 3.45, -0.22, 0, 0) },
      ],
      true
    )
  );
  applyBoxWorldUVs(mergedPlinthGeo, 0.56);
  const plinthMesh = new THREE.Mesh(mergedPlinthGeo, stoneSlabMat);
  plinthMesh.userData.skipWaterReflection = true;
  shrineGroup.add(plinthMesh);

  // 2. Glowing Shoji Chambers (2 DCs: lower 5x6 & upper 4x4)
  const lowerShoji = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(4.8, 2.85, 3.6)), lowerShojiMat);
  lowerShoji.position.y = 2.32;
  shrineGroup.add(lowerShoji);

  const upperShoji = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(3.1, 1.45, 2.4)), upperShojiMat);
  upperShoji.position.y = 6.2;
  shrineGroup.add(upperShoji);

  // 3. Merged Structural Pillars (11 -> 1 DC)
  const lowerPillarGeo = new THREE.CylinderGeometry(0.16, 0.19, 3.15, 8);
  const upperColGeo = new THREE.CylinderGeometry(0.11, 0.12, 1.52, 7);
  const pillarEntries: MergeGeometryEntry[] = [];
  const pillarCoords: Array<[number, number]> = [
    [-2.55, -1.95], [0.0, -1.95], [2.55, -1.95],
    [-2.55, 1.95], [2.55, 1.95], [-1.25, 1.95], [1.25, 1.95],
  ];
  for (const [px, pz] of pillarCoords) {
    pillarEntries.push({ geometry: lowerPillarGeo, matrix: makeTransformMatrix(px, 2.45, pz) });
  }
  const upperCorners: Array<[number, number]> = [
    [-1.6, -1.24], [1.6, -1.24], [-1.6, 1.24], [1.6, 1.24],
  ];
  for (const [ux, uz] of upperCorners) {
    pillarEntries.push({ geometry: upperColGeo, matrix: makeTransformMatrix(ux, 6.22, uz) });
  }
  const mergedPillarsGeo = trackGeo(mergeNormalizedGeometries(pillarEntries, false));
  applyBoxWorldUVs(mergedPillarsGeo, 0.65);
  lowerPillarGeo.dispose();
  upperColGeo.dispose();
  const shrinePillarsMesh = new THREE.Mesh(mergedPillarsGeo, shrinePillarMat);
  shrinePillarsMesh.userData.skipWaterReflection = true;
  shrineGroup.add(shrinePillarsMesh);

  // 4. Merged Dark Timber Structure (beams + balcony + 8 handrails + wing + all rafters + all spindles -> 1 DC!)
  const timberEntries: MergeGeometryEntry[] = [];
  const eaveBeamGeo = new THREE.BoxGeometry(5.6, 0.24, 4.3);
  const balconyDeckGeo = new THREE.BoxGeometry(4.35, 0.16, 3.5);
  const upperBeamGeo = new THREE.BoxGeometry(3.55, 0.2, 2.75);
  const wingBaseGeo = new THREE.BoxGeometry(3.8, 1.65, 0.65);
  const railFBGeo = new THREE.BoxGeometry(4.3, 0.08, 0.08);
  const railLRGeo = new THREE.BoxGeometry(0.08, 0.08, 3.45);
  const rafterGeo = new THREE.BoxGeometry(0.11, 0.1, 1.45);
  const spindleGeo = new THREE.BoxGeometry(0.08, 0.68, 0.08);

  timberEntries.push(
    { geometry: eaveBeamGeo, matrix: makeTransformMatrix(0, 3.92, 0) },
    { geometry: balconyDeckGeo, matrix: makeTransformMatrix(0, 5.44, 0) },
    { geometry: upperBeamGeo, matrix: makeTransformMatrix(0, 6.95, 0) },
    { geometry: wingBaseGeo, matrix: makeTransformMatrix(-5.0, 0.82, -1.65) }
  );

  for (const ry of [5.76, 6.08]) {
    timberEntries.push(
      { geometry: railFBGeo, matrix: makeTransformMatrix(0, ry, 1.68) },
      { geometry: railFBGeo, matrix: makeTransformMatrix(0, ry, -1.68) },
      { geometry: railLRGeo, matrix: makeTransformMatrix(-2.1, ry, 0) },
      { geometry: railLRGeo, matrix: makeTransformMatrix(2.1, ry, 0) }
    );
  }

  for (let i = -5; i <= 5; i++) {
    const x = i * 0.68;
    timberEntries.push(
      { geometry: rafterGeo, matrix: makeTransformMatrix(x, 4.02, 2.55, 0.24, 0, 0, 1, 1, 1.1) },
      { geometry: rafterGeo, matrix: makeTransformMatrix(x, 4.02, -2.55, -0.24, 0, 0, 1, 1, 1.1) }
    );
  }
  for (let i = -4; i <= 4; i++) {
    const z = i * 0.68;
    timberEntries.push(
      { geometry: rafterGeo, matrix: makeTransformMatrix(-3.25, 4.02, z, 0, Math.PI * 0.5, -0.24, 1, 1, 1.15) },
      { geometry: rafterGeo, matrix: makeTransformMatrix(3.25, 4.02, z, 0, Math.PI * 0.5, 0.24, 1, 1, 1.15) }
    );
  }
  for (let i = -3; i <= 3; i++) {
    const x = i * 0.68;
    timberEntries.push(
      { geometry: rafterGeo, matrix: makeTransformMatrix(x, 7.02, 1.82, 0.24, 0, 0, 1, 1, 0.85) },
      { geometry: rafterGeo, matrix: makeTransformMatrix(x, 7.02, -1.82, -0.24, 0, 0, 1, 1, 0.85) }
    );
  }
  for (let i = -2; i <= 2; i++) {
    const z = i * 0.72;
    timberEntries.push(
      { geometry: rafterGeo, matrix: makeTransformMatrix(-2.28, 7.02, z, 0, Math.PI * 0.5, -0.24, 1, 1, 0.85) },
      { geometry: rafterGeo, matrix: makeTransformMatrix(2.28, 7.02, z, 0, Math.PI * 0.5, 0.24, 1, 1, 0.85) }
    );
  }

  for (let i = -4; i <= 4; i++) {
    const x = i * 0.52;
    const isCorner = Math.abs(i) === 4;
    const sy = isCorner ? 1.18 : 1.0;
    const sxz = isCorner ? 1.45 : 1.0;
    const yOff = isCorner ? 5.88 : 5.82;
    timberEntries.push(
      { geometry: spindleGeo, matrix: makeTransformMatrix(x, yOff, 1.68, 0, 0, 0, sxz, sy, sxz) },
      { geometry: spindleGeo, matrix: makeTransformMatrix(x, yOff, -1.68, 0, 0, 0, sxz, sy, sxz) }
    );
  }
  for (let i = -2; i <= 2; i++) {
    const z = i * 0.56;
    timberEntries.push(
      { geometry: spindleGeo, matrix: makeTransformMatrix(-2.1, 5.82, z) },
      { geometry: spindleGeo, matrix: makeTransformMatrix(2.1, 5.82, z) }
    );
  }

  const mergedTimberGeo = trackGeo(mergeNormalizedGeometries(timberEntries, false));
  applyBoxWorldUVs(mergedTimberGeo, 0.58);
  eaveBeamGeo.dispose();
  balconyDeckGeo.dispose();
  upperBeamGeo.dispose();
  wingBaseGeo.dispose();
  railFBGeo.dispose();
  railLRGeo.dispose();
  rafterGeo.dispose();
  spindleGeo.dispose();
  const shrineTimberMesh = new THREE.Mesh(mergedTimberGeo, darkTimberMat);
  shrineTimberMesh.userData.skipWaterReflection = true;
  shrineGroup.add(shrineTimberMesh);

  // 5. Merged Curved Slate Roofs (3 -> 1 DC)
  const mergedRoofsGeo = trackGeo(
    mergeNormalizedGeometries(
      [
        { geometry: createCurvedPagodaRoofGeometry(8.4, 7.0, 2.6, 2.05), matrix: makeTransformMatrix(0, 3.92, 0) },
        { geometry: createCurvedPagodaRoofGeometry(5.9, 4.9, 2.0, 1.78), matrix: makeTransformMatrix(0, 6.95, 0) },
        { geometry: createCurvedPagodaRoofGeometry(4.6, 1.9, 3.6, 0.75), matrix: makeTransformMatrix(-5.0, 1.65, -1.65) },
      ],
      true
    )
  );
  const shrineRoofsMesh = new THREE.Mesh(mergedRoofsGeo, roofSlateMat);
  shrineRoofsMesh.userData.skipWaterReflection = true;
  shrineGroup.add(shrineRoofsMesh);

  // 6. Merged Roof Ridges & Finials (4 -> 1 DC)
  const finialGeo = new THREE.ConeGeometry(0.14, 0.55, 5);
  const lowerRidgeGeo = new THREE.BoxGeometry(3.1, 0.18, 0.22);
  const upperRidgeGeo = new THREE.BoxGeometry(2.55, 0.2, 0.22);
  const mergedRidgesGeo = trackGeo(
    mergeNormalizedGeometries(
      [
        { geometry: lowerRidgeGeo, matrix: makeTransformMatrix(0, 5.95, 0) },
        { geometry: upperRidgeGeo, matrix: makeTransformMatrix(0, 8.72, 0) },
        { geometry: finialGeo, matrix: makeTransformMatrix(-1.3, 8.95, 0, 0, 0, 0.22) },
        { geometry: finialGeo, matrix: makeTransformMatrix(1.3, 8.95, 0, 0, 0, -0.22) },
      ],
      false
    )
  );
  applyBoxWorldUVs(mergedRidgesGeo, 0.72);
  finialGeo.dispose();
  lowerRidgeGeo.dispose();
  upperRidgeGeo.dispose();
  const shrineRidgesMesh = new THREE.Mesh(mergedRidgesGeo, roofRidgeMat);
  shrineRidgesMesh.userData.skipWaterReflection = true;
  shrineGroup.add(shrineRidgesMesh);

  // 7. 4 Hanging Eave Lanterns (batched into 2 InstancedMesh DCs inside EmissiveFxBuilder)
  shrineGroup.updateMatrixWorld(true);
  const eaveCornerDefs: Array<{ id: string; local: [number, number, number] }> = [
    { id: 'eaveLanternFL', local: [-3.75, 4.24, 3.05] },
    { id: 'eaveLanternFR', local: [3.75, 4.24, 3.05] },
    { id: 'eaveLanternBL', local: [-3.75, 4.24, -3.05] },
    { id: 'eaveLanternBR', local: [3.75, 4.24, -3.05] },
  ];
  const hangingSpecs = eaveCornerDefs.map((def) => {
    const localPos = new THREE.Vector3(def.local[0], def.local[1], def.local[2]);
    const worldLightPos = new THREE.Vector3(def.local[0], def.local[1] - 0.68, def.local[2]);
    shrineGroup.localToWorld(worldLightPos);
    return {
      id: def.id,
      localPosition: localPos,
      worldLightPosition: worldLightPos,
      cordLength: 0.42,
    };
  });
  const eaveLanternsMesh = emissiveFx.createHangingEaveLanterns(hangingSpecs, scene);
  eaveLanternsMesh.userData.skipWaterReflection = true;
  shrineGroup.add(eaveLanternsMesh);
  // Reclaim rear hidden eave point lights so primary courtyard braziers + dynamic spells fit cleanly within 12 lights
  lightRegistry.removePointLight('eaveLanternBL');
  lightRegistry.removePointLight('eaveLanternBR');
  scene.add(shrineGroup);

  // --- Layer 1c: Unified Articulated Playable Protagonist (`durumagi`, toggleable `gat` hat, ASCII flames) ---
  const heroPlayer = new Player(materialFactory, {
    lightRegistry,
    heroAtlas: surfaceBundle.heroAtlas,
    dashAtlas: surfaceBundle.dashAtlas,
    flameAtlas: surfaceBundle.flameAtlas,
    pbrTextures,
    scene,
  });
  // ReflectiveWater renders hero silhouette analytically via uReflectors[0]
  heroPlayer.group.userData.skipWaterReflection = true;
  heroPlayer.afterimageGroup.userData.skipWaterReflection = true;

  const slashFx = emissiveFx.createSlashTrailFx(scene, spellAtlas);
  slashFx.group.userData.skipWaterReflection = true;
  scene.add(slashFx.group);

  const triggerCourtyardShake = (intensity: number, duration: number): void => {
    isoCamera.addShake(intensity, duration);
  };
  const triggerCourtyardSpellZoom = (duration: number): void => {
    isoCamera.triggerSpellZoom(Math.max(duration, 0.65), 0.12);
  };

  const dustAndSparks = new DustAndSparksSystem({
    dustCount: isSoftwareGl ? 68 : 136,
    dustHalfExtent: 15.5,
    dustHeightSpan: 6.4,
    maxSparks: isSoftwareGl ? 90 : 180,
    groundHeightSampler: () => 0,
    seed: 7331,
    maxAnisotropy,
  });
  dustAndSparks.setFocusPosition(HERO_ORIGIN.x, HERO_ORIGIN.y, HERO_ORIGIN.z);
  scene.add(dustAndSparks.group);

  const spellVfx = new AsciiSpellVfx({
    scene,
    lightRegistry,
    spellAtlas,
    isSoftwareGl,
    groundHeightSampler: () => 0,
    onNovaDetonate: () => {
      triggerCourtyardShake(0.26, 0.34);
      eventBus?.emit('vfx:chromaticPulse', { strength: 0.015, duration: 0.34 });
      dustAndSparks.emitImpactSparks(
        heroMovement.position.x,
        heroMovement.position.y + 0.5,
        heroMovement.position.z,
        {
          count: 34,
          palette: 'violet',
          speedMin: 5.2,
          speedMax: 11.4,
          upwardBias: 4.2,
        }
      );
    },
    onPillarImpact: () => {
      triggerCourtyardShake(0.08, 0.11);
      dustAndSparks.emitImpactSparks(
        heroMovement.position.x + Math.sin(heroMovement.yaw) * 2.8,
        heroMovement.position.y + 0.25,
        heroMovement.position.z + Math.cos(heroMovement.yaw) * 2.8,
        {
          count: 14,
          palette: 'cyan',
          speedMin: 3.6,
          speedMax: 7.8,
          upwardBias: 3.6,
        }
      );
    },
  });
  spellVfx.group.userData.skipWaterReflection = true;
  scene.add(spellVfx.group);

  // --- Tactical Enemy Archetypes & Combat System (Arena Training Mode via [K]) ---
  const enemySystem = new EnemySystem({
    atlas: surfaceBundle.heroAtlas,
    spellAtlas,
    lightRegistry,
    pbrTextures,
    groundHeightSampler: () => 0,
    eventBus,
    maxActiveEnemies: 10,
  });
  enemySystem.group.userData.skipWaterReflection = true;
  scene.add(enemySystem.group);

  let arenaPlayerHealth = 100;
  const combatPlayerScratch: CombatPlayerContext = {
    x: HERO_ORIGIN.x,
    y: HERO_ORIGIN.y,
    z: HERO_ORIGIN.z,
    vx: 0,
    vz: 0,
    yaw: Math.PI * 0.24,
    isDashing: false,
    radius: 0.55,
  };

  const courtyardCombatCallbacks: CombatCallbacks = {
    onEnemyHit: (ev) => {
      interactionSfx?.playBladeHitImpact(ev.heavy);
      const sparkPalette =
        ev.sourceType === 'spirit_pillars'
          ? 'cyan'
          : ev.sourceType === 'rune_nova'
            ? 'violet'
            : 'flame';
      spellVfx.spawnDirectionalSparks(
        ev.x,
        ev.y,
        ev.z,
        heroMovement.yaw,
        ev.heavy ? 12 : 7,
        sparkPalette
      );
      dustAndSparks.emitImpactSparks(ev.x, ev.y + 0.9, ev.z, {
        count: ev.heavy ? 20 : 12,
        palette: sparkPalette,
        directionYaw: heroMovement.yaw,
        spread: 1.05,
        speedMin: ev.heavy ? 4.4 : 3.2,
        speedMax: ev.heavy ? 9.6 : 7.4,
      });
    },
    onEnemyKilled: (enemy) => {
      interactionSfx?.playEnemyDissolveSfx();
      triggerCourtyardShake(0.16, 0.22);
      dustAndSparks.emitImpactSparks(enemy.x, enemy.y + 0.85, enemy.z, {
        count: 26,
        palette: 'crimson',
        speedMin: 3.4,
        speedMax: 8.8,
        upwardBias: 3.6,
      });
    },
    onEnemyAttackExecute: (enemy) => {
      if (enemy.archetype === 'iron_juggernaut') {
        interactionSfx?.playJuggernautSlamSfx();
        triggerCourtyardShake(0.14, 0.2);
        dustAndSparks.emitImpactSparks(enemy.x, enemy.y + 0.2, enemy.z, {
          count: 24,
          palette: 'gold',
          speedMin: 4.5,
          speedMax: 9.8,
          upwardBias: 3.2,
        });
      } else if (enemy.archetype === 'void_channeler') {
        interactionSfx?.playChannelerCastSfx();
        dustAndSparks.emitImpactSparks(enemy.x, enemy.y + 1.1, enemy.z, {
          count: 14,
          palette: 'violet',
          speedMin: 2.8,
          speedMax: 6.4,
        });
      } else {
        interactionSfx?.playSwordSlash(2);
      }
    },
    onPlayerHit: (ev) => {
      if (ev.perfectDodge) {
        interactionSfx?.playPerfectDodgeSfx();
        dustAndSparks.emitImpactSparks(ev.x, ev.y + 1.0, ev.z, {
          count: 18,
          palette: 'steel',
          speedMin: 3.8,
          speedMax: 8.2,
        });
        eventBus?.emit('combat:playerDamaged', {
          amount: 0,
          source: ev.source,
          remainingHealth: arenaPlayerHealth,
          maxHealth: 100,
          perfectDodge: true,
          x: ev.x,
          y: ev.y,
          z: ev.z,
        });
        return;
      }
      arenaPlayerHealth = Math.max(0, arenaPlayerHealth - ev.damage);
      interactionSfx?.playPlayerHurtSfx();
      triggerCourtyardShake(0.15, 0.22);
      dustAndSparks.emitImpactSparks(ev.x, ev.y + 1.0, ev.z, {
        count: 14,
        palette: 'crimson',
        speedMin: 3.0,
        speedMax: 7.2,
      });
      eventBus?.emit('combat:playerDamaged', {
        amount: ev.damage,
        source: ev.source,
        remainingHealth: arenaPlayerHealth,
        maxHealth: 100,
        perfectDodge: false,
        x: ev.x,
        y: ev.y,
        z: ev.z,
      });
      if (arenaPlayerHealth <= 0) {
        arenaPlayerHealth = 100;
        eventBus?.emit('combat:floatingText', {
          worldX: ev.x,
          worldY: ev.y + 1.2,
          worldZ: ev.z,
          text: 'VIDA RESTAURADA',
          kind: 'dodge',
        });
      }
    },
    onHitstopTriggered: (_duration, shakeIntensity) => {
      triggerCourtyardShake(shakeIntensity, 0.16);
    },
  };

  // --- Autonomous Crimson Allies Summon System (Vídeo 7 — 2 pooled warriors) ---
  const allySummon = new AllySummonSystem({
    scene,
    lightRegistry,
    heroAtlas: surfaceBundle.heroAtlas,
    pbrTextures,
    groundHeightSampler: () => 0,
    spellVfx,
    enemySystem,
    combatCallbacks: courtyardCombatCallbacks,
    eventBus,
    onAllySlashSfx: () => interactionSfx?.playSwordSlash(2),
    isSoftwareGl,
  });
  scene.add(allySummon.group);

  const spellCooldowns = createInitialSpellCooldowns();
  const cursorPointScratch = { x: 0, z: 0 };

  const heroBladeThreeLight = new THREE.PointLight(0xff8e36, isSoftwareGl ? 0 : 4.8, 6.5, 1.7);
  heroBladeThreeLight.position.set(HERO_ORIGIN.x + 0.8, 1.5, HERO_ORIGIN.z + 0.6);
  scene.add(heroBladeThreeLight);

  lightRegistry.registerPointLight({
    id: 'heroCharmLight',
    position: new THREE.Vector3(HERO_ORIGIN.x, 1.95, HERO_ORIGIN.z),
    color: 0xffb347,
    intensity: 1.35,
    distance: 7.0,
    decay: 1.55,
  });
  lightRegistry.registerPointLight({
    id: 'heroKatanaGlow',
    position: new THREE.Vector3(HERO_ORIGIN.x + 0.8, 1.45, HERO_ORIGIN.z + 0.6),
    color: 0xff8e36,
    intensity: 0.95,
    distance: 4.4,
    decay: 1.7,
  });

  // Shared shadow disc geometry/material for courtyard NPCs
  const shadowDiscMat = trackMat(
    new THREE.MeshBasicMaterial({
      map: contactShadowTex,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
    }),
    false
  );
  const shadowDiscGeo = trackGeo(new THREE.CircleGeometry(1.18, 20));

  // --- Layer 1d: Haloed Sanctuary NPCs (Emerald & Crimson striped robes + golden halos, Videos 2 & 4) ---
  const npcSpecs: Array<{
    pos: [number, number, number];
    rotY: number;
    archetype: NpcArchetype;
    scale: number;
    phase: number;
  }> = [
    { pos: [-2.6, 0, -2.2], rotY: Math.PI * 0.24, archetype: 'merchant', scale: 0.96, phase: 0.4 },
    { pos: [-4.4, 0, -0.8], rotY: Math.PI * 0.34, archetype: 'guardian', scale: 0.98, phase: 1.9 },
    { pos: [0.6, 0, -4.6], rotY: Math.PI * 0.14, archetype: 'monk', scale: 0.95, phase: 3.1 },
  ];

  const courtyardNpcs: Array<{ rig: ArticulatedNpcRig; phase: number; archetype: NpcArchetype }> = [];
  const npcShadowEntries: MergeGeometryEntry[] = [];

  for (const spec of npcSpecs) {
    const rig = instantiateArticulatedNpcRig(courtyardNpcRes, spec.archetype, spec.scale);
    rig.root.position.set(spec.pos[0], spec.pos[1], spec.pos[2]);
    rig.root.rotation.y = spec.rotY;
    rig.root.userData.skipWaterReflection = true;
    scene.add(rig.root);
    courtyardNpcs.push({ rig, phase: spec.phase, archetype: spec.archetype });

    const npcMatWorld = makeTransformMatrix(
      spec.pos[0], spec.pos[1], spec.pos[2],
      0, spec.rotY, 0,
      spec.scale, spec.scale, spec.scale
    );
    npcShadowEntries.push({
      geometry: shadowDiscGeo,
      matrix: npcMatWorld.multiply(makeTransformMatrix(0, 0.025, 0, -Math.PI * 0.5, 0, 0)),
    });
  }

  const npcShadowsMesh = new THREE.Mesh(
    trackGeo(mergeNormalizedGeometries(npcShadowEntries, false)),
    shadowDiscMat
  );
  npcShadowsMesh.userData.skipNormalPass = true;
  npcShadowsMesh.userData.skipWaterReflection = true;
  scene.add(npcShadowsMesh);

  // --- Layer 3c: 3 Batched Stone Garden Lanterns (2 DCs instead of 30!) ---
  const lanternsGroup = emissiveFx.createStoneLanterns(
    [
      { id: 'lanternPathFront', position: new THREE.Vector3(-2.6, 0, 4.4), rotationY: 0.4 },
      { id: 'lanternPondEdge', position: new THREE.Vector3(1.85, 0, 2.85), rotationY: -0.3 },
      { id: 'lanternShrineStep', position: new THREE.Vector3(1.45, 0, -3.55), rotationY: 0.2 },
    ],
    stoneSlabMat,
    scene
  );
  lanternsGroup.userData.skipWaterReflection = true;
  scene.add(lanternsGroup);

  // --- Layer 3d: Restrained Sanctuary Fire Bowl (clean nocturnal courtyard without orange flood) ---
  const cinematicProps = new CinematicPropsSystem({
    lightRegistry,
    stoneAtlas: surfaceBundle.stoneAtlas,
    flameAtlas: surfaceBundle.flameAtlas,
    waterAtlas: surfaceBundle.waterAtlas,
    stonePbr: pbrTextures.wetFlagstone,
    maxFountains: 1,
    maxBraziers: 2,
    maxBanners: 1,
    maxBrazierLights: 1,
  });
  cinematicProps.setProps(
    [],
    [
      {
        id: 'brazierCourtyardCampfire',
        x: 2.35,
        y: 0,
        z: -2.1,
        scale: 0.62,
        registerLight: true,
        lightIntensity: 0.85,
        lightDistance: 5.8,
      },
    ],
    []
  );
  scene.add(cinematicProps.group);

  lightRegistry.packLights();

  // --- Layer 2: 3D Overlapping Character Foliage (Full-map meadow + wildflowers + sage-cyan canopy) ---
  const foliage = new OrganicFoliageSystem({
    lightRegistry,
    foliageAtlas,
    barkAtlas: surfaceBundle.barkAtlas,
    barkTextures: pbrTextures.bark,
    grassCount: isSoftwareGl ? 5600 : 12000,
    areaRadius: 38.0,
    seed: 7713,
    treePosition: TREE_ORIGIN,
    isExcluded: (x: number, z: number): boolean => {
      if (isOnStonePath(x, z)) return true;
      if (Math.hypot(x - POND_ORIGIN.x, z - POND_ORIGIN.z) < POND_RADIUS - 0.15) return true;
      if (Math.hypot(x - SHRINE_ORIGIN.x, z - SHRINE_ORIGIN.z) < 4.45) return true;
      if (Math.hypot(x + 2.6, z - 4.4) < 0.72) return true;
      if (Math.hypot(x - 1.85, z - 2.85) < 0.72) return true;
      if (Math.hypot(x - 1.45, z + 3.55) < 0.72) return true;
      return false;
    },
    clusterBias: (x: number, z: number): number => {
      const pondDist = Math.hypot(x - POND_ORIGIN.x, z - POND_ORIGIN.z);
      const shrineDist = Math.hypot(x - SHRINE_ORIGIN.x, z - SHRINE_ORIGIN.z);
      const lanternMin = Math.min(
        Math.hypot(x + 2.6, z - 4.4),
        Math.hypot(x - 1.85, z - 2.85),
        Math.hypot(x - 1.45, z + 3.55)
      );
      let bias = 0.28;
      if (pondDist >= POND_RADIUS - 0.15 && pondDist <= POND_RADIUS + 1.45) bias += 0.45;
      if (shrineDist >= 4.55 && shrineDist <= 6.4) bias += 0.40;
      if (lanternMin < 1.95) bias += 0.35;
      if (isOnStonePath(x + 0.55, z) || isOnStonePath(x - 0.55, z) || isOnStonePath(x, z + 0.55) || isOnStonePath(x, z - 0.55)) {
        bias += 0.32;
      }
      return Math.min(1.0, bias);
    },
  });
  foliage.setPlayerPosition(HERO_ORIGIN.x, HERO_ORIGIN.y, HERO_ORIGIN.z);
  lightRegistry.setPlayerWorldPosition(HERO_ORIGIN.x, HERO_ORIGIN.y, HERO_ORIGIN.z);
  foliage.group.traverse((obj) => {
    obj.userData.skipWaterReflection = true;
  });
  scene.add(foliage.group);

  // --- Layer 2b: Subtle Sparse Ambient Embers (1 DC; primary flames live on Player hat & blade) ---
  const glyphParticles = new GlyphParticleSystem({
    atlas: surfaceBundle.flameAtlas,
    anchorPosition: HERO_ORIGIN,
    robeParticleCount: 14,
    hatSparkCount: 12,
    seed: 9941,
  });
  glyphParticles.mesh.userData.skipWaterReflection = true;
  scene.add(glyphParticles.mesh);

  // --- Layer 2c: Razor-thin Diagonal Translucent Rain + Subdued Pine Spores (2 DCs) ---
  const atmosphere = new AtmosphericParticlesSystem({
    foliageAtlas,
    rainCount: isSoftwareGl ? 220 : 380,
    rainAreaRadius: 18.0,
    rainHeight: 15.5,
    sporeCount: isSoftwareGl ? 18 : 26,
    sporeAnchor: new THREE.Vector3(TREE_ORIGIN.x + 0.4, 3.6, TREE_ORIGIN.z + 0.1),
    sporeRadius: 2.15,
    seed: 5219,
  });
  atmosphere.setRainIntensity(0.25);
  atmosphere.group.userData.skipWaterReflection = true;
  scene.add(atmosphere.group);

  // --- Layer 2d: Dynamic Floating ASCII Will-o'-the-Wisps (Video 5 — real-time ASCII wall/roof/grass lighting) ---
  const shrineWisp = new AsciiWillOTheWisp({
    lightRegistry,
    scene,
    lightId: 'wispLight',
    anchorPosition: new THREE.Vector3(2.3, 2.25, -3.1),
    glyphCount: 28,
    orbitRadiusX: 2.55,
    orbitRadiusZ: 1.95,
    orbitSpeed: 0.56,
    verticalAmplitude: 0.42,
    colorHex: 0x52c8ff,
    lightDistance: 11.0,
    lightIntensity: 1.95,
    seed: 3107,
    maxAnisotropy,
    isSoftwareGl,
  });
  scene.add(shrineWisp.mesh);

  const gardenWisp = new AsciiWillOTheWisp({
    lightRegistry,
    scene,
    lightId: 'wispLightGarden',
    anchorPosition: new THREE.Vector3(-2.5, 1.9, 1.9),
    glyphCount: 26,
    orbitRadiusX: 2.05,
    orbitRadiusZ: 1.75,
    orbitSpeed: 0.48,
    verticalAmplitude: 0.36,
    colorHex: 0x52c8ff,
    lightDistance: 11.0,
    lightIntensity: 1.95,
    seed: 6419,
    maxAnisotropy,
    isSoftwareGl,
  });
  scene.add(gardenWisp.mesh);

  // --- Reflective Obsidian Pond (1 DC) w/ Reactive ASCII Ripples & Aura Reflection ---
  const water = new ReflectiveWater({
    radius: POND_RADIUS,
    position: POND_ORIGIN,
    fogColor: fogHex,
    fogDensity: DEFAULT_FOG_DENSITY,
    isSoftwareGl,
    maxAnisotropy,
  });
  water.setAuraColor(getAuraPrimaryColorHex('SPECTRAL_BLUE'));
  scene.add(water.mesh);

  // --- F1 Debug Helpers Group ---
  const debugGroup = new THREE.Group();
  debugGroup.visible = false;
  debugGroup.userData.skipWaterReflection = true;

  const chunkGrid = new THREE.GridHelper(CHUNK_SIZE, 16, 0x38bdf8, 0x1e293b);
  chunkGrid.position.y = 0.08;
  debugGroup.add(chunkGrid);

  const half = CHUNK_SIZE * 0.5;
  const borderVerts = new Float32Array([
    -half, 0.12, -half,  half, 0.12, -half,
     half, 0.12, -half,  half, 0.12,  half,
     half, 0.12,  half, -half, 0.12,  half,
    -half, 0.12,  half, -half, 0.12, -half,
    -half, 0.12, -half, -half, 4.2,  -half,
     half, 0.12, -half,  half, 4.2,  -half,
     half, 0.12,  half,  half, 4.2,   half,
    -half, 0.12,  half, -half, 4.2,   half,
  ]);
  const borderGeo = trackGeo(new THREE.BufferGeometry());
  borderGeo.setAttribute('position', new THREE.BufferAttribute(borderVerts, 3));
  const borderMat = trackMat(new THREE.LineBasicMaterial({ color: 0x38bdf8 }), false);
  debugGroup.add(new THREE.LineSegments(borderGeo, borderMat));

  const shrineBoxHelper = new THREE.Box3Helper(
    new THREE.Box3(
      new THREE.Vector3(SHRINE_ORIGIN.x - 4.4, 0, SHRINE_ORIGIN.z - 3.8),
      new THREE.Vector3(SHRINE_ORIGIN.x + 4.4, 9.2, SHRINE_ORIGIN.z + 3.8)
    ),
    0xf59e0b
  );
  debugGroup.add(shrineBoxHelper);

  const heroBoxHelper = new THREE.Box3Helper(
    new THREE.Box3(
      new THREE.Vector3(HERO_ORIGIN.x - 0.95, 0, HERO_ORIGIN.z - 0.95),
      new THREE.Vector3(HERO_ORIGIN.x + 0.95, 3.6, HERO_ORIGIN.z + 0.95)
    ),
    0x34d399
  );
  debugGroup.add(heroBoxHelper);

  const axes = new THREE.AxesHelper(3.5);
  axes.position.set(0, 0.14, 0);
  debugGroup.add(axes);

  scene.add(debugGroup);

  // --- Kinematic Hero Controller (WASD / Arrows / Shift / Space + Locked Isometric Follow Camera & Scroll/+/- Zoom) ---
  const courtyardObstacles: CylinderObstacle[] = [
    // Pagoda shrine base footprint
    { x: SHRINE_ORIGIN.x, z: SHRINE_ORIGIN.z, radius: 3.9 },
    // Hero pine trunk
    { x: TREE_ORIGIN.x, z: TREE_ORIGIN.z, radius: 0.95 },
    // Deep center of reflective pond (allows wading cleanly onto the black mirror surface for reflections & ripples)
    { x: POND_ORIGIN.x, z: POND_ORIGIN.z, radius: 1.5 },
    // 3 Stone garden lanterns
    { x: -2.6, z: 4.4, radius: 0.56 },
    { x: 1.85, z: 2.85, radius: 0.56 },
    { x: 1.45, z: -3.55, radius: 0.56 },
    // 3 Haloed Sanctuary NPCs
    { x: -2.6, z: -2.2, radius: 0.62 },
    { x: -4.4, z: -0.8, radius: 0.62 },
    { x: 0.6, z: -4.6, radius: 0.62 },
    // Subtle Sanctuary Fire Bowl
    { x: 2.35, z: -2.1, radius: 0.48 },
  ];
  isoCamera.setObstaclesProvider(() => courtyardObstacles);

  const heroMovement = new PlayerMovement(
    { x: HERO_ORIGIN.x, y: HERO_ORIGIN.y, z: HERO_ORIGIN.z },
    () => 0,
    courtyardObstacles,
    {
      walkSpeed: 5.2,
      runSpeed: 8.6,
      jumpVelocity: 7.4,
      gravity: 21.0,
      playerRadius: 0.55,
      worldHalfExtent: 15.6,
    }
  );
  heroMovement.yaw = Math.PI * 0.24;
  const heroStateMachine = new PlayerStateMachine();
  const resolveCourtyardSurface = (x: number, z: number): SurfaceType => {
    const pondDist = Math.hypot(x - POND_ORIGIN.x, z - POND_ORIGIN.z);
    if (pondDist < POND_RADIUS + 0.35) return 'water';
    if (isOnStonePath(x, z)) return 'stone';
    return 'grass';
  };

  const courtyardSyncExtras = {
    verticalVelocity: 0,
    velocityX: 0,
    velocityZ: 0,
    grounded: true,
    bankAngle: 0,
    slopePitch: 0,
    slopeRoll: 0,
    groundHeight: 0,
    action: heroStateMachine.getAnimationSnapshot(),
    onFootstep: (_foot: 'left' | 'right', isRunning: boolean): void => {
      const px = heroMovement.position.x;
      const pz = heroMovement.position.z;
      const surface = resolveCourtyardSurface(px, pz);
      interactionSfx?.playFootstep(surface, isRunning);
      if (surface === 'grass') {
        interactionSfx?.playGrassRustle(isRunning ? 0.95 : 0.55);
      }
      if (surface === 'water') {
        water.triggerRipple(px, pz, lastElapsedTime, isRunning ? 1.25 : 0.86, 0.04);
      }
    },
  };
  let lastElapsedTime = 0;
  let lastHeroState = '';
  let lastDataCoordKey = '';
  let datasetSyncTimer = 0;
  const lastDatasetValues: Record<string, string> = {};

  const resolveCourtyardAimYaw = (): number | undefined => {
    const hx = heroMovement.position.x;
    const hy = heroMovement.position.y;
    const hz = heroMovement.position.z;
    if (!input || !input.raycastPointerToHorizontalPlane(camera, hy, _aimHit)) {
      return undefined;
    }
    const dx = _aimHit.x - hx;
    const dz = _aimHit.z - hz;
    if (dx * dx + dz * dz < 0.025) return undefined;
    return computeAimYawFromPoints(hx, hz, _aimHit.x, _aimHit.z) ?? undefined;
  };

  if (typeof document !== 'undefined') {
    document.body.dataset.playerState = 'idle';
    document.body.dataset.heroX = HERO_ORIGIN.x.toFixed(2);
    document.body.dataset.heroY = HERO_ORIGIN.y.toFixed(2);
    document.body.dataset.heroZ = HERO_ORIGIN.z.toFixed(2);
  }

  // --- Frame Update (Zero Allocations) ---
  const update = (dt: number, elapsedTime: number): void => {
    lastElapsedTime = elapsedTime;
    let heroSpeed = 0;
    let heroGrounded = true;
    let heroSprinting = false;
    let heroState = heroStateMachine.getState();

    // Step combat & hitstop first so heavy impacts briefly freeze motion (0.035-0.055s)
    combatPlayerScratch.x = heroMovement.position.x;
    combatPlayerScratch.y = heroMovement.position.y;
    combatPlayerScratch.z = heroMovement.position.z;
    combatPlayerScratch.vx = heroMovement.velocity.x;
    combatPlayerScratch.vz = heroMovement.velocity.z;
    combatPlayerScratch.yaw = heroMovement.yaw;
    combatPlayerScratch.isDashing = heroMovement.isDashing();
    const combatStep = enemySystem.update(
      dt,
      elapsedTime,
      camera,
      combatPlayerScratch,
      courtyardCombatCallbacks
    );
    const simDt = combatStep.simDt;

    if (input) {
      // 1. Drain mouse delta without orbiting locked isometric camera
      input.consumeMouseDelta();

      // 2. Smooth scroll-wheel & keyboard (+ / -) isometric zoom
      const wheelDelta = input.consumeWheelDelta();
      const keyZoom = input.getCameraZoomAxis();
      const totalZoom = wheelDelta + keyZoom * 720 * dt;
      if (totalZoom !== 0) {
        isoCamera.applyZoomDelta(totalZoom);
      }

      // 3. Cursor-aimed 3-hit combo chaining & attack lunges
      let lungeImpulse = 0;
      let aimYaw: number | undefined;
      const emitCourtyardSlash = (step: 1 | 2 | 3): void => {
        const yaw = heroMovement.yaw;
        const sfx = Math.sin(yaw);
        const sfz = Math.cos(yaw);
        const pos = heroMovement.position;
        slashFx.triggerSlash(step, pos, yaw);
        spellVfx.spawnDirectionalSparks(
          pos.x + sfx * 1.15,
          pos.y + 1.25,
          pos.z + sfz * 1.15,
          yaw,
          step === 3 ? 16 : 9,
          'flame'
        );
        dustAndSparks.emitImpactSparks(
          pos.x + sfx * 1.15,
          pos.y + 1.15,
          pos.z + sfz * 1.15,
          {
            count: step === 3 ? 16 : 9,
            palette: 'flame',
            directionYaw: yaw,
            spread: 0.95,
            speedMin: 3.0,
            speedMax: step === 3 ? 8.6 : 6.4,
          }
        );
        interactionSfx?.playSwordSlash(step);
        if (step === 3) {
          heroPlayer.spawnAfterimage(false);
          triggerCourtyardShake(0.14, 0.22);
        }
        const slashPayload = {
          type: 'sword_slash' as const,
          origin: { x: pos.x, y: pos.y, z: pos.z },
          target: { x: pos.x + sfx * 1.9, y: pos.y + 1.1, z: pos.z + sfz * 1.9 },
          direction: { x: sfx, z: sfz },
          radius: step === 3 ? 3.2 : 2.3,
          damage: step === 3 ? 34 : 18,
          knockback: step === 3 ? 7.0 : 3.2,
          comboStep: step,
        };
        eventBus?.emit('combat:spellCast', slashPayload);
        enemySystem.handlePlayerSpellCast(slashPayload, courtyardCombatCallbacks);
      };

      const chainedStep = heroStateMachine.tickTimers(simDt);
      if (chainedStep !== 0) {
        aimYaw = resolveCourtyardAimYaw();
        if (aimYaw !== undefined) heroMovement.setFacingYaw(aimYaw);
        lungeImpulse = chainedStep === 2 ? 5.5 : 6.2;
        emitCourtyardSlash(chainedStep);
      }
      if (input.wasActionJustPressed('attack')) {
        const atk = heroStateMachine.requestAttack();
        if (atk.started && atk.step !== 0) {
          aimYaw = resolveCourtyardAimYaw();
          if (aimYaw !== undefined) heroMovement.setFacingYaw(aimYaw);
          lungeImpulse = atk.step === 1 ? 3.5 : atk.step === 2 ? 5.5 : 6.2;
          emitCourtyardSlash(atk.step);
          const atkPondDist = Math.hypot(
            heroMovement.position.x - POND_ORIGIN.x,
            heroMovement.position.z - POND_ORIGIN.z
          );
          if (atkPondDist < POND_RADIUS + 0.55) {
            water.triggerRipple(heroMovement.position.x, heroMovement.position.z, elapsedTime, 1.35, 0.04);
          }
        }
      }

      // 4. Isometric camera-relative kinematic hero locomotion (WASD / Arrows / Shift / Space / Dash)
      const cameraYaw = isoCamera.getYaw();
      const axes = input.getMovementAxes();
      const wantsSprint = input.isActionDown('sprint');
      const wantsJump = input.wasActionJustPressed('jump');
      const wantsDash = input.wasActionJustPressed('dash');

      const stepResult = heroMovement.step(simDt, {
        forwardAxis: axes.forward,
        rightAxis: axes.right,
        cameraYaw,
        wantsSprint,
        canSprint: true,
        wantsJump,
        wantsDash,
        canDash: true,
        lungeImpulse,
        aimYaw,
        speedMultiplier: heroStateMachine.isAttacking() ? 0.34 : 1.0,
      });

      heroSpeed = stepResult.horizontalSpeed;
      heroGrounded = stepResult.grounded;
      heroSprinting = stepResult.isSprinting;

      if (stepResult.dashedThisStep) {
        heroStateMachine.notifyDashStarted();
        heroPlayer.spawnAfterimage(true, true);
        slashFx.triggerGroundBurst(heroMovement.position, 0.92, 'dash');
        interactionSfx?.playDashWhoosh();
        dustAndSparks.emitImpactSparks(
          heroMovement.position.x,
          heroMovement.position.y + 0.45,
          heroMovement.position.z,
          {
            count: 10,
            palette: 'steel',
            directionYaw: Math.atan2(-stepResult.dashDirX, -stepResult.dashDirZ),
            spread: 0.85,
            speedMin: 2.2,
            speedMax: 5.4,
            upwardBias: 1.6,
            lifeMin: 0.16,
            lifeMax: 0.32,
          }
        );
      }
      if (stepResult.jumpedThisStep) {
        heroPlayer.triggerSquash(-0.6);
      }
      if (stepResult.landedThisStep) {
        heroStateMachine.notifyLanded(stepResult.landingImpactSpeed);
        heroPlayer.triggerSquash(Math.min(2.1, stepResult.landingImpactSpeed * 0.16));
        const landSurface = resolveCourtyardSurface(
          heroMovement.position.x,
          heroMovement.position.z
        );
        interactionSfx?.playLanding(landSurface, stepResult.landingImpactSpeed);
        if (stepResult.landingImpactSpeed > 3.5) {
          slashFx.triggerGroundBurst(
            heroMovement.position,
            Math.min(1.0, stepResult.landingImpactSpeed / 12.0),
            'dust'
          );
          if (landSurface !== 'water') {
            dustAndSparks.emitImpactSparks(
              heroMovement.position.x,
              heroMovement.position.y + 0.08,
              heroMovement.position.z,
              {
                count: Math.min(16, Math.round(stepResult.landingImpactSpeed * 1.4)),
                palette: 'gold',
                speedMin: 1.8,
                speedMax: 4.8,
                upwardBias: 1.9,
                lifeMin: 0.18,
                lifeMax: 0.36,
              }
            );
          }
        }
        if (landSurface === 'water') {
          water.triggerRipple(heroMovement.position.x, heroMovement.position.z, elapsedTime, 1.45, 0.03);
        }
      }

      // 5. Monumental 3D-ASCII Spells ([Q] Flame Curtain, [E] Spirit Pillars, [R] Rune Nova) & [F] Toggle Aura
      stepSpellCooldowns(spellCooldowns, dt);
      if (input.wasActionJustPressed('spellFlame')) {
        castSpell('flameCurtain');
      }
      if (input.wasActionJustPressed('spellPillars') || input.wasActionJustPressed('interact')) {
        castSpell('spiritPillars');
      }
      if (input.wasActionJustPressed('spellNova')) {
        castSpell('runeNova');
      }
      if (input.wasActionJustPressed('contextAction')) {
        heroStateMachine.notifyInteract();
        const nextPreset = getNextAuraPreset(emissiveFx.getAuraPreset());
        setAuraPreset(nextPreset);
      }

      heroState = heroStateMachine.update({
        grounded: stepResult.grounded,
        verticalVelocity: stepResult.verticalVelocity,
        horizontalSpeed: stepResult.horizontalSpeed,
        isSprinting: stepResult.isSprinting,
        isDashing: stepResult.isDashing,
      });

      if (heroState !== lastHeroState) {
        lastHeroState = heroState;
        if (typeof document !== 'undefined') {
          document.body.dataset.playerState = heroState.toLowerCase();
        }
      }

      courtyardSyncExtras.verticalVelocity = stepResult.verticalVelocity;
      courtyardSyncExtras.velocityX = heroMovement.velocity.x;
      courtyardSyncExtras.velocityZ = heroMovement.velocity.z;
      courtyardSyncExtras.grounded = stepResult.grounded;
      courtyardSyncExtras.bankAngle = stepResult.bankAngle;
      courtyardSyncExtras.slopePitch = stepResult.slopePitch;
      courtyardSyncExtras.slopeRoll = stepResult.slopeRoll;
      courtyardSyncExtras.action = heroStateMachine.getAnimationSnapshot();

      input.endFrame();
    } else {
      courtyardSyncExtras.action = heroStateMachine.getAnimationSnapshot();
    }

    const hx = heroMovement.position.x;
    const hy = heroMovement.position.y;
    const hz = heroMovement.position.z;

    heroPlayer.syncTransform(
      heroMovement.position,
      heroMovement.yaw,
      heroState,
      heroSpeed,
      simDt,
      elapsedTime,
      courtyardSyncExtras
    );

    // Sync interactive 3D grass deflection, camera cutout player pos, hero blade & charm lights
    foliage.setPlayerPosition(hx, hy, hz);
    lightRegistry.setPlayerWorldPosition(hx, hy, hz);
    const charmPos = heroPlayer.getLanternLightPosition();
    const charmFlicker = 1.0 + Math.sin(elapsedTime * 5.8) * 0.05;
    lightRegistry.updatePointLight('heroCharmLight', charmPos, 0.95 * charmFlicker);

    const bladeIgnite = heroPlayer.getWeaponCombatIntensity();
    heroPlayer.getBladeLightPosition(_bladeLightPos);
    const bladeFlicker = 1.0 + Math.sin(elapsedTime * 11.2) * 0.08;
    heroBladeThreeLight.position.copy(_bladeLightPos);
    heroBladeThreeLight.intensity = isSoftwareGl || bladeIgnite <= 0.02 ? 0 : 6.4 * bladeIgnite * bladeFlicker;
    lightRegistry.updatePointLight(
      'heroKatanaGlow',
      _bladeLightPos,
      bladeIgnite > 0.02 ? 1.85 * bladeIgnite * bladeFlicker : 0
    );

    const pondDist = Math.hypot(hx - POND_ORIGIN.x, hz - POND_ORIGIN.z);
    if (pondDist < POND_RADIUS + 2.6 && hy < 2.2) {
      water.setPlayerState(hx, hy, hz, heroMovement.yaw, heroSpeed, bladeIgnite);
    } else {
      water.setPlayerState(0, -100, 0, 0, 0, 0);
    }
    water.setReflector(0, 0, 0, 0, 0);
    if (pondDist < POND_RADIUS + 0.45 && heroGrounded) {
      if (heroSpeed > 0.45) {
        water.triggerRipple(hx, hz, elapsedTime, heroSprinting ? 1.25 : 0.88, heroSprinting ? 0.14 : 0.22);
      } else {
        water.triggerRipple(hx, hz, elapsedTime, 0.72, 0.72);
      }
    }

    glyphParticles.setAnchorPosition(hx, hy, hz);
    glyphParticles.setMoveVelocity(
      heroMovement.velocity.x,
      heroMovement.velocity.y,
      heroMovement.velocity.z
    );
    heroBoxHelper.box.min.set(hx - 0.95, hy, hz - 0.95);
    heroBoxHelper.box.max.set(hx + 0.95, hy + 3.6, hz + 0.95);

    datasetSyncTimer -= dt;
    if (typeof document !== 'undefined' && datasetSyncTimer <= 0) {
      datasetSyncTimer = 0.25;
      const ds = document.body.dataset;
      const setDs = (key: string, val: string): void => {
        if (lastDatasetValues[key] !== val) {
          lastDatasetValues[key] = val;
          ds[key] = val;
        }
      };

      setDs('weaponIgnite', bladeIgnite.toFixed(2));
      setDs('activeSpell', spellVfx.getActiveSpellType() ?? 'none');
      setDs('spellQReady', spellCooldowns.flameCurtain.ready ? 'true' : 'false');
      setDs('spellEReady', spellCooldowns.spiritPillars.ready ? 'true' : 'false');
      setDs('spellRReady', spellCooldowns.runeNova.ready ? 'true' : 'false');
      setDs('enemyCount', String(combatStep.activeEnemies));
      setDs('enemiesDefeated', String(combatStep.defeatedEnemies));
      setDs('activeTelegraphs', String(combatStep.activeTelegraphs));
      setDs('lastDamageDealt', String(enemySystem.combat.getLastDamageDealt()));
      setDs('playerHealth', String(arenaPlayerHealth));
      setDs('combatHitstop', combatStep.hitstopActive ? 'true' : 'false');
      setDs('activeAllies', String(allySummon.getActiveCount()));
      const coordKey = `${hx.toFixed(2)},${hy.toFixed(2)},${hz.toFixed(2)}`;
      if (coordKey !== lastDataCoordKey) {
        lastDataCoordKey = coordKey;
        setDs('heroX', hx.toFixed(2));
        setDs('heroY', hy.toFixed(2));
        setDs('heroZ', hz.toFixed(2));
      }
    }

    const shrineFlicker =
      1.0 +
      Math.sin(elapsedTime * 4.3) * 0.055 +
      Math.sin(elapsedTime * 10.7 + 0.8) * 0.028 +
      Math.sin(elapsedTime * 17.9 + 1.4) * 0.012;
    shrineWarmLight.intensity = 6.2 * shrineFlicker;
    lightRegistry.updatePointLight('shrineWarm', undefined, 0.82 * shrineFlicker);

    courtyardNpcRes.materials.monk.setClothMotion(0, 0, 0, elapsedTime * 1.35, 0.16, 0);
    courtyardNpcRes.materials.guardian.setClothMotion(0, 0, 0, elapsedTime * 1.5, 0.2, 0);
    courtyardNpcRes.materials.merchant.setClothMotion(0, 0, 0, elapsedTime * 1.4, 0.18, 0);
    for (let i = 0; i < courtyardNpcs.length; i++) {
      const npc = courtyardNpcs[i];
      const dx = npc.rig.root.position.x - hx;
      const dz = npc.rig.root.position.z - hz;
      const nearHero = dx * dx + dz * dz < 4.5 * 4.5;
      animateArticulatedNpcRig(
        npc.rig,
        nearHero ? 'greet_player' : 'idle',
        elapsedTime,
        npc.phase
      );
    }

    emissiveFx.update(dt, elapsedTime);
    cinematicProps.update(dt, elapsedTime);
    spellVfx.update(dt, elapsedTime);
    allySummon.update(simDt, elapsedTime, heroMovement.position, heroMovement.yaw);
    shrineWisp.update(dt, elapsedTime);
    gardenWisp.update(dt, elapsedTime);
    lightRegistry.update(dt, elapsedTime);
    moonLight.color.copy(lightRegistry.dirLightColor);
    hemiLight.color.copy(lightRegistry.hemiSkyColor);
    hemiLight.groundColor.copy(lightRegistry.hemiGroundColor);
    foliage.update(dt, elapsedTime);
    glyphParticles.update(dt, elapsedTime);
    atmosphere.update(dt, elapsedTime);
    dustAndSparks.setFocusPosition(hx, hy, hz);
    dustAndSparks.update(dt, elapsedTime);
    water.update(dt, elapsedTime);

    _courtyardCamCtx.velocity = heroMovement.velocity;
    _courtyardCamCtx.state = heroState;
    isoCamera.update(dt, heroMovement.position, _courtyardCamCtx);
  };

  // --- Live Calibration & Mode Controls ---
  const setRenderMode = (mode: RenderMode): void => {
    const isDebug = mode === 'RAW_3D' || mode === 'WIREFRAME';
    const isWire = mode === 'WIREFRAME';
    const isAsciiLike =
      mode === 'SURFACE_ASCII_3D' || mode === 'PURE_ASCII' || mode === 'MATRIX';
    debugGroup.visible = isDebug;

    lightRegistry.setGlobalRawMode(mode !== 'SURFACE_ASCII_3D' && mode !== 'LEGACY_SURFACE');
    lightRegistry.setGlobalWireframe(isWire);
    foliage.setWireframe(isWire);
    emissiveFx.setWireframe(isWire);
    cinematicProps.setWireframe(isWire);
    spellVfx.setWireframe(isWire);
    enemySystem.setWireframe(isWire);
    allySummon.setWireframe(isWire);
    glyphParticles.setPureAsciiMode(isAsciiLike);
    glyphParticles.setWireframe(isWire);
    shrineWisp.setWireframe(isWire);
    gardenWisp.setWireframe(isWire);
    atmosphere.setWireframe(isWire);
    dustAndSparks.setWireframe(isWire);
    water.setWireframe(isWire);

    for (let i = 0; i < wireframeTargets.length; i++) {
      wireframeTargets[i].wireframe = isWire;
    }
  };

  setRenderMode('PURE_ASCII');

  const setDebugMode = (debugActive: boolean, wireframeActive: boolean): void => {
    setRenderMode(debugActive ? (wireframeActive ? 'WIREFRAME' : 'RAW_3D') : 'PURE_ASCII');
  };

  const resolveCourtyardCursorPoint = (): { x: number; z: number } | undefined => {
    if (!input) return undefined;
    if (!input.raycastPointerToHorizontalPlane(camera, heroMovement.position.y, _aimHit)) {
      return undefined;
    }
    cursorPointScratch.x = _aimHit.x;
    cursorPointScratch.z = _aimHit.z;
    return cursorPointScratch;
  };

  const castSpell = (key: SpellKey, ignoreCooldown = false): boolean => {
    if (!ignoreCooldown && !triggerSpellCooldown(spellCooldowns, key)) {
      return false;
    }
    if (ignoreCooldown) {
      spellCooldowns[key].remaining = spellCooldowns[key].duration;
      spellCooldowns[key].ready = false;
    }
    const def = SPELL_DEFINITIONS[key];
    const pos = heroMovement.position;
    const cursor = resolveCourtyardCursorPoint();

    if (key === 'flameCurtain') {
      const castYaw = resolveCourtyardAimYaw();
      if (castYaw !== undefined) heroMovement.setFacingYaw(castYaw);
      const yaw = heroMovement.yaw;
      const fx = Math.sin(yaw);
      const fz = Math.cos(yaw);
      heroStateMachine.notifyCastAbility();
      spellVfx.castDimensionalSlash(pos, yaw);
      requestDimensionalSlice(0.42);
      triggerCourtyardShake(0.16, 0.26);
      triggerCourtyardSpellZoom(1.24);
      interactionSfx?.playFlameCurtainSfx();
      const flamePayload = {
        type: 'flame_curtain' as const,
        origin: { x: pos.x, y: pos.y, z: pos.z },
        target: { x: pos.x + fx * 4.5, y: pos.y, z: pos.z + fz * 4.5 },
        direction: { x: fx, z: fz },
        radius: def.radius,
        damage: def.damage,
        knockback: def.knockback,
      };
      eventBus?.emit('combat:spellCast', flamePayload);
      enemySystem.handlePlayerSpellCast(flamePayload, courtyardCombatCallbacks);
      return true;
    }

    if (key === 'spiritPillars') {
      const tgt = computeClampedSpellTarget(
        pos.x,
        pos.z,
        heroMovement.yaw,
        cursor?.x,
        cursor?.z,
        def.range,
        4.6
      );
      heroMovement.setFacingYaw(tgt.yaw);
      const yaw = heroMovement.yaw;
      heroStateMachine.notifyCastAbility();
      spellVfx.castSpiritPillars({ x: tgt.x, y: 0, z: tgt.z });
      triggerCourtyardShake(0.16, 0.28);
      triggerCourtyardSpellZoom(1.38);
      interactionSfx?.playSpiritPillarsSfx();
      const pillarsPayload = {
        type: 'spirit_pillars' as const,
        origin: { x: pos.x, y: pos.y, z: pos.z },
        target: { x: tgt.x, y: 0, z: tgt.z },
        direction: { x: Math.sin(yaw), z: Math.cos(yaw) },
        radius: def.radius,
        damage: def.damage,
        knockback: def.knockback,
      };
      eventBus?.emit('combat:spellCast', pillarsPayload);
      enemySystem.handlePlayerSpellCast(pillarsPayload, courtyardCombatCallbacks);
      return true;
    }

    const castYaw = resolveCourtyardAimYaw();
    if (castYaw !== undefined) heroMovement.setFacingYaw(castYaw);
    const yaw = heroMovement.yaw;
    heroStateMachine.notifyCastAbility();
    allySummon.summon(pos, yaw);
    triggerCourtyardShake(0.12, 0.24);
    triggerCourtyardSpellZoom(1.36);
    interactionSfx?.playRuneNovaSfx();
    const novaPayload = {
      type: 'rune_nova' as const,
      origin: { x: pos.x, y: pos.y, z: pos.z },
      target: { x: pos.x, y: pos.y, z: pos.z },
      direction: { x: Math.sin(yaw), z: Math.cos(yaw) },
      radius: def.radius,
      damage: def.damage,
      knockback: def.knockback,
    };
    eventBus?.emit('combat:spellCast', novaPayload);
    enemySystem.handlePlayerSpellCast(novaPayload, courtyardCombatCallbacks);
    eventBus?.emit('combat:floatingText', {
      worldX: pos.x + Math.sin(yaw) * 2.1,
      worldY: pos.y + 2.4,
      worldZ: pos.z + Math.cos(yaw) * 2.1,
      text: 'ALIADOS CARMESIM',
      kind: 'heavy',
    });
    return true;
  };

  const spawnEnemyWave = (): number => {
    const pos = heroMovement.position;
    // Face wave into the open courtyard along isometric camera look direction
    const camYaw = isoCamera.getYaw();
    const camFwdX = -Math.sin(camYaw);
    const camFwdZ = -Math.cos(camYaw);
    const spawnYaw = Math.atan2(camFwdX, camFwdZ);
    heroMovement.yaw = spawnYaw;
    const spawned = enemySystem.spawnTestWave(pos.x, pos.z, spawnYaw);
    interactionSfx?.playChannelerCastSfx();
    triggerCourtyardShake(0.1, 0.16);
    eventBus?.emit('combat:floatingText', {
      worldX: pos.x + Math.sin(spawnYaw) * 4.5,
      worldY: pos.y + 3.0,
      worldZ: pos.z + Math.cos(spawnYaw) * 4.5,
      text: 'ONDA INVOCADA',
      kind: 'heavy',
    });
    return spawned.length;
  };

  const triggerAbility = (pos?: { x: number; y: number; z: number }): void => {
    if (pos) {
      spellVfx.castSpiritPillars(pos);
      interactionSfx?.playSpiritPillarsSfx();
      return;
    }
    castSpell('spiritPillars', true);
  };

  const getHeroPosition = (out: THREE.Vector3): THREE.Vector3 => {
    return out.set(heroMovement.position.x, heroMovement.position.y, heroMovement.position.z);
  };

  const getCameraZoomScale = (): number => {
    const dist = isoCamera.getDistance();
    return Math.max(0.84, Math.min(1.12, 0.72 + (dist / 15.0) * 0.28));
  };

  const setTileDensity = (multiplier: number): void => {
    lightRegistry.setGlobalDensityMultiplier(multiplier);
  };

  const setAsciiContrastGamma = (contrast: number, gamma: number): void => {
    lightRegistry.setGlobalContrastGamma(contrast, gamma);
  };

  const setWindIntensity = (intensity: number): void => {
    foliage.setWindIntensity(intensity);
    cinematicProps.setWindStrength(intensity * 0.72);
    dustAndSparks.setWindVelocity(intensity * 0.55, intensity * 0.25);
  };

  const setGrassGlyphMode = (mode: GrassGlyphMode): void => {
    foliage.setGrassGlyphMode(mode);
  };

  const setGrassOverlapDensity = (density: number): void => {
    foliage.setGrassOverlapDensity(density);
  };

  const setFoliageOverlapEnabled = (enabled: boolean): void => {
    foliage.setFoliageOverlapEnabled(enabled);
  };

  const setRainIntensity = (intensity: number): void => {
    atmosphere.setRainIntensity(intensity);
  };

  const setSceneryBrightness = (brightness: number): void => {
    lightRegistry.setGlobalSceneryBrightness(brightness);
  };

  const setCoatFoldContrast = (contrast: number): void => {
    lightRegistry.setGlobalFoldContrast(contrast);
  };

  const setAuraPreset = (preset: AuraPreset): void => {
    emissiveFx.setAuraPreset(preset);
    glyphParticles.setAuraPreset(preset);
    heroPlayer.setAuraPreset(preset);
    const primaryHex = getAuraPrimaryColorHex(preset);
    lightRegistry.updatePointLight('heroCharmLight', undefined, undefined, primaryHex);
    water.setAuraColor(primaryHex);
    if (typeof document !== 'undefined') {
      document.body.dataset.auraPreset = preset;
    }
  };

  setAuraPreset('GOLDEN_FLAME');

  const DIGIT_AURA_MAP: Record<string, AuraPreset> = {
    Digit1: 'SPECTRAL_BLUE',
    Digit2: 'GOLDEN_FLAME',
    Digit3: 'LIGHTNING_ARC',
    Digit4: 'FROST_CRYSTAL',
    Digit5: 'CELESTIAL_GOLD',
  };

  const onAuraCycleKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.repeat || event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
    ) {
      return;
    }
    const directPreset = DIGIT_AURA_MAP[event.code];
    if (directPreset) {
      setAuraPreset(directPreset);
      interactionSfx?.playLanternToggle(true);
      const spec = getAuraPresetSpec(directPreset);
      eventBus?.emit('interaction:feedback', {
        message: `Aura Elemental: ${spec.label}`,
      });
      return;
    }
    if (event.code === 'KeyG') {
      const nextPreset = getNextAuraPreset(emissiveFx.getAuraPreset());
      setAuraPreset(nextPreset);
      interactionSfx?.playLanternToggle(true);
      const spec = getAuraPresetSpec(nextPreset);
      eventBus?.emit('interaction:feedback', {
        message: `Aura Elemental: ${spec.label}`,
      });
    }
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', onAuraCycleKeyDown);
  }

  const getAuraPreset = (): AuraPreset => emissiveFx.getAuraPreset();

  const setFogDensity = (density: number): void => {
    const clamped = Math.max(0.004, Math.min(0.08, density));
    fog.density = clamped;
    lightRegistry.setFog(fogHex, clamped);
    emissiveFx.setShojiFog(fogHex, clamped);
    water.setFog(fogHex, clamped);
  };

  const resetHeroCamera = (): void => {
    isoCamera.resetBehindYaw(0);
    _courtyardCamCtx.velocity = heroMovement.velocity;
    _courtyardCamCtx.state = heroStateMachine.getState();
    isoCamera.update(0.016, heroMovement.position, _courtyardCamCtx);
  };

  const resize = (width: number, height: number): void => {
    isoCamera.resize(width, height);
  };

  const dispose = (): void => {
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', onAuraCycleKeyDown);
    }

    chunkGrid.dispose();
    shrineBoxHelper.dispose();
    heroBoxHelper.dispose();
    axes.dispose();

    heroPlayer.dispose();
    disposeSharedNpcRigResources(courtyardNpcRes);
    materialFactory.dispose();
    foliage.dispose();
    cinematicProps.dispose();
    spellVfx.dispose();
    allySummon.dispose();
    enemySystem.dispose();
    emissiveFx.dispose();
    glyphParticles.dispose();
    shrineWisp.dispose();
    gardenWisp.dispose();
    atmosphere.dispose();
    dustAndSparks.dispose();
    water.dispose();

    slabsInstanced.dispose();

    for (let i = 0; i < geometries.length; i++) {
      geometries[i].dispose();
    }
    for (let i = 0; i < materials.length; i++) {
      materials[i].dispose();
    }
    for (let i = 0; i < textures.length; i++) {
      textures[i].dispose();
    }

    pbrTextures.dispose();
    spellAtlas.dispose();
    foliageAtlas.dispose();
    surfaceBundle.dispose();
    surfaceAtlas.dispose();
    lightRegistry.dispose();
    scene.clear();
  };

  return {
    scene,
    camera,
    debugGroup,
    lightRegistry,
    update,
    setRenderMode,
    setDebugMode,
    setTileDensity,
    setAsciiContrastGamma,
    setWindIntensity,
    setGrassGlyphMode,
    setGrassOverlapDensity,
    setFoliageOverlapEnabled,
    setRainIntensity,
    setSceneryBrightness,
    setCoatFoldContrast,
    setCrimsonArmorGlow: (glow: number) => lightRegistry.setGlobalCrimsonArmorGlow(glow),
    setIndigoArmorGlow: (glow: number) => lightRegistry.setGlobalIndigoArmorGlow(glow),
    setPlayerModelMode: (mode: PlayerModelMode) => heroPlayer.setModelMode(mode),
    uploadPlayerGlb: (file: File) => heroPlayer.loadCustomGlbFile(file),
    getPlayerModelMode: () => heroPlayer.getModelMode(),
    getPlayerGlbStatus: () => heroPlayer.getGlbStatus(),
    setAuraPreset,
    getAuraPreset,
    setFogDensity,
    setTemperatureCycleEnabled: (enabled: boolean) => lightRegistry.setTemperatureCycleEnabled(enabled),
    setAsciiConvert: (amount: number) => lightRegistry.setGlobalAsciiConvert(amount),
    resetHeroCamera,
    triggerAbility,
    castSpell,
    spawnEnemyWave,
    getHeroPosition,
    getCameraZoomScale,
    toggleHeroHat: () => heroPlayer.toggleHat(),
    isHeroHatVisible: () => heroPlayer.isHatVisible(),
    resize,
    dispose,
  };
}
