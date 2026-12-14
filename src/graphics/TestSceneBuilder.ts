import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { createNoise2D } from 'simplex-noise';
import { InputManager } from '../engine/InputManager';
import { CylinderObstacle, PlayerMovement } from '../gameplay/player/PlayerMovement';
import { PlayerStateMachine } from '../gameplay/player/PlayerStateMachine';
import { AsciiSurfaceMaterial, SceneLightRegistry } from './AsciiSurfaceMaterial';
import {
  AuraPreset,
  EmissiveFxBuilder,
  MergeGeometryEntry,
  mergeNormalizedGeometries,
} from './EmissiveFxBuilder';
import { GlyphAtlasGenerator } from './GlyphAtlasGenerator';
import { AtmosphericParticlesSystem, GlyphParticleSystem } from './GlyphParticleSystem';
import { OrganicFoliageSystem } from './OrganicFoliageSystem';
import { ReflectiveWater } from './ReflectiveWater';
import { RenderMode } from './Renderer';
import { GrassGlyphMode } from './asciiMath';

export const CHUNK_SIZE = 32;
export const DEFAULT_FOG_DENSITY = 0.022;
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

function createDampMossySoilTextures(
  maxAnisotropy: number,
  pondX: number,
  pondZ: number,
  pondRadius: number
): { colorMap: THREE.CanvasTexture; roughnessMap: THREE.CanvasTexture } {
  const size = 512;
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = size;
  colorCanvas.height = size;
  const cCtx = colorCanvas.getContext('2d');

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = 256;
  roughCanvas.height = 256;
  const rCtx = roughCanvas.getContext('2d');

  const rng = createSeededRandom(88421);
  const soilNoise = createNoise2D(createSeededRandom(5519));

  if (cCtx) {
    cCtx.fillStyle = '#090e13';
    cCtx.fillRect(0, 0, size, size);

    for (let i = 0; i < 420; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const wx = (x / size - 0.5) * 92;
      const wz = (y / size - 0.5) * 92;
      const n = soilNoise(wx * 0.12, wz * 0.12);
      const pondDist = Math.hypot(wx - pondX, wz - pondZ);
      const nearPond = pondDist < pondRadius + 3.2;

      const rad = 8 + rng() * 28;
      const grad = cCtx.createRadialGradient(x, y, 1, x, y, rad);
      if (nearPond || n > 0.18) {
        const alpha = nearPond ? 0.24 + rng() * 0.16 : 0.12 + rng() * 0.12;
        grad.addColorStop(0, `rgba(18, 42, 34, ${alpha.toFixed(3)})`);
        grad.addColorStop(0.6, `rgba(12, 28, 25, ${(alpha * 0.45).toFixed(3)})`);
        grad.addColorStop(1, 'rgba(9, 14, 19, 0)');
      } else {
        const alpha = 0.14 + rng() * 0.14;
        grad.addColorStop(0, `rgba(15, 22, 30, ${alpha.toFixed(3)})`);
        grad.addColorStop(1, 'rgba(9, 14, 19, 0)');
      }
      cCtx.fillStyle = grad;
      cCtx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
    }

    for (let i = 0; i < 2200; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const s = 1 + rng() * 1.8;
      cCtx.fillStyle = rng() > 0.55 ? 'rgba(34, 54, 62, 0.18)' : 'rgba(5, 8, 12, 0.26)';
      cCtx.fillRect(x, y, s, s);
    }
  }

  if (rCtx) {
    const rSize = 256;
    rCtx.fillStyle = '#e0e0e0';
    rCtx.fillRect(0, 0, rSize, rSize);

    const px = (pondX / 92 + 0.5) * rSize;
    const pz = (pondZ / 92 + 0.5) * rSize;
    const pondR = ((pondRadius + 3.4) / 92) * rSize;
    const wetGrad = rCtx.createRadialGradient(px, pz, pondR * 0.42, px, pz, pondR * 1.15);
    wetGrad.addColorStop(0, 'rgba(36, 36, 36, 0.96)');
    wetGrad.addColorStop(0.65, 'rgba(68, 68, 68, 0.72)');
    wetGrad.addColorStop(1, 'rgba(224, 224, 224, 0)');
    rCtx.fillStyle = wetGrad;
    rCtx.fillRect(0, 0, rSize, rSize);

    for (let i = 0; i < 160; i++) {
      const x = rng() * rSize;
      const y = rng() * rSize;
      const rad = 5 + rng() * 16;
      const g = rCtx.createRadialGradient(x, y, 1, x, y, rad);
      g.addColorStop(0, 'rgba(92, 92, 92, 0.42)');
      g.addColorStop(1, 'rgba(224, 224, 224, 0)');
      rCtx.fillStyle = g;
      rCtx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
    }
  }

  const colorMap = new THREE.CanvasTexture(colorCanvas);
  colorMap.colorSpace = THREE.SRGBColorSpace;
  colorMap.anisotropy = maxAnisotropy;

  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.colorSpace = THREE.NoColorSpace;
  roughnessMap.anisotropy = maxAnisotropy;

  return { colorMap, roughnessMap };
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

  geo.computeVertexNormals();
  return geo;
}

export interface TestSceneHandle {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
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
  setAuraPreset: (preset: AuraPreset) => void;
  getAuraPreset: () => AuraPreset;
  setFogDensity: (density: number) => void;
  resetHeroCamera: () => void;
  triggerAbility: (pos?: { x: number; y: number; z: number }) => void;
  getHeroPosition: (out: THREE.Vector3) => THREE.Vector3;
  getCameraZoomScale: () => number;
  resize: (width: number, height: number) => void;
  dispose: () => void;
}

const _dummy = new THREE.Object3D();
const _tmpColor = new THREE.Color();
const _camOffset = new THREE.Vector3();
const _resetCamPos = new THREE.Vector3();
const _resetCamTarget = new THREE.Vector3();
const HERO_CAM_POS = new THREE.Vector3(16.8, 14.2, 16.8);
const HERO_CAM_TARGET = new THREE.Vector3(0.2, 1.45, -0.4);
const HERO_ORIGIN = new THREE.Vector3(0.0, 0.0, 0.2);
const HERO_CAM_REL_OFFSET = new THREE.Vector3().subVectors(HERO_CAM_POS, HERO_CAM_TARGET);
const HERO_TARGET_REL_OFFSET = new THREE.Vector3().subVectors(HERO_CAM_TARGET, HERO_ORIGIN);
const SHRINE_ORIGIN = new THREE.Vector3(4.2, 0.0, -6.2);
const POND_ORIGIN = new THREE.Vector3(4.3, 0.025, 3.3);
const POND_RADIUS = 4.15;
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
  input?: InputManager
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

  // --- Scene & Deep Nocturnal Void Atmosphere ---
  const scene = new THREE.Scene();
  const bgHex = 0x030508;
  const fogHex = 0x030508;
  scene.background = new THREE.Color(bgHex);
  const fog = new THREE.FogExp2(fogHex, DEFAULT_FOG_DENSITY);
  scene.fog = fog;

  const pmremGenerator = new THREE.PMREMGenerator(webglRenderer);
  const envRenderTarget = pmremGenerator.fromScene(new RoomEnvironment(), 0.04);
  scene.environment = envRenderTarget.texture;
  scene.environmentIntensity = 0.28;
  pmremGenerator.dispose();
  trackTex(envRenderTarget.texture);

  const maxAnisotropy = Math.min(8, webglRenderer.capabilities.getMaxAnisotropy());
  const surfaceAtlas = new GlyphAtlasGenerator({ maxAnisotropy });
  const foliageAtlas = GlyphAtlasGenerator.createFoliageGlyphAtlas(maxAnisotropy);
  const lightRegistry = new SceneLightRegistry();
  lightRegistry.setDirectionalLight(new THREE.Vector3(-14, 24, 11), 0x9ec5e8, 1.24);
  lightRegistry.setHemisphereLight(0x284e6c, 0x090c10, 0.56);
  lightRegistry.setFog(fogHex, DEFAULT_FOG_DENSITY);

  const contactShadowTex = trackTex(createContactShadowTexture());
  const { colorMap: soilColorMap, roughnessMap: soilRoughnessMap } = createDampMossySoilTextures(
    maxAnisotropy,
    POND_ORIGIN.x,
    POND_ORIGIN.z,
    POND_RADIUS
  );
  trackTex(soilColorMap);
  trackTex(soilRoughnessMap);

  // --- Camera + OrbitControls ---
  const camera = new THREE.PerspectiveCamera(30, 16 / 9, 0.5, 140);
  camera.position.copy(HERO_CAM_POS);
  camera.lookAt(HERO_CAM_TARGET);

  const controls = new OrbitControls(camera, webglRenderer.domElement);
  controls.target.copy(HERO_CAM_TARGET);
  controls.enableDamping = !isSoftwareGl;
  controls.dampingFactor = 0.075;
  controls.enablePan = true;
  controls.panSpeed = 0.65;
  controls.rotateSpeed = 0.72;
  controls.zoomSpeed = 0.85;
  controls.minDistance = 10.5;
  controls.maxDistance = 39.0;
  controls.minPolarAngle = 0.36;
  controls.maxPolarAngle = 1.22;
  controls.update();

  let resettingCamera = false;
  const onControlsStart = (): void => {
    resettingCamera = false;
  };
  controls.addEventListener('start', onControlsStart);

  // --- Lighting Rig ---
  const hemiLight = new THREE.HemisphereLight(0x284e6c, 0x090c10, 0.58);
  scene.add(hemiLight);

  const moonLight = new THREE.DirectionalLight(0x9ec5e8, 1.24);
  moonLight.position.set(-14, 24, 11);
  if (!isSoftwareGl) {
    moonLight.castShadow = true;
    moonLight.shadow.mapSize.set(1024, 1024);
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

  const shrineWarmPos = new THREE.Vector3(SHRINE_ORIGIN.x - 1.2, 2.9, SHRINE_ORIGIN.z + 2.0);
  const shrineWarmLight = new THREE.PointLight(0xffb347, 20, 17.5, 1.55);
  shrineWarmLight.position.copy(shrineWarmPos);
  scene.add(shrineWarmLight);

  lightRegistry.registerPointLight({
    id: 'shrineWarm',
    position: shrineWarmPos,
    color: 0xffb347,
    intensity: 2.35,
    distance: 17.0,
    decay: 1.5,
  });

  const moonPinePos = new THREE.Vector3(TREE_ORIGIN.x + 1.4, 5.2, TREE_ORIGIN.z - 0.8);
  lightRegistry.registerPointLight({
    id: 'moonPineAccent',
    position: moonPinePos,
    color: 0x8ad6ea,
    intensity: 1.28,
    distance: 11.5,
    decay: 1.45,
  });

  // --- Ground Soil Plane (1 DC) ---
  const soilMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: soilColorMap,
      roughnessMap: soilRoughnessMap,
      roughness: 1.0,
      metalness: 0.08,
    })
  );
  const soilPlane = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(92, 92, 1, 1)), soilMat);
  soilPlane.rotation.x = -Math.PI * 0.5;
  soilPlane.position.y = -0.01;
  soilPlane.receiveShadow = !isSoftwareGl;
  scene.add(soilPlane);

  // --- Layer 1 Materials ---
  const stoneSlabMat = trackMat(
    new AsciiSurfaceMaterial({ atlas: surfaceAtlas, lightRegistry, preset: 'wetStonePaver' }),
    false
  );
  const roofSlateMat = trackMat(
    new AsciiSurfaceMaterial({
      atlas: surfaceAtlas,
      lightRegistry,
      preset: 'roofSlate',
      side: THREE.DoubleSide,
    }),
    false
  );
  const darkTimberMat = trackMat(
    new AsciiSurfaceMaterial({ atlas: surfaceAtlas, lightRegistry, preset: 'darkWood' }),
    false
  );
  const shrinePillarMat = trackMat(
    new AsciiSurfaceMaterial({ atlas: surfaceAtlas, lightRegistry, preset: 'shrinePillar' }),
    false
  );
  const heroCloakMat = trackMat(
    new AsciiSurfaceMaterial({
      atlas: surfaceAtlas,
      lightRegistry,
      preset: 'characterCloak',
      baseColor: 0x223244,
      bgColor: 0x060c14,
      rimColor: 0x9cd4f2,
      rimStrength: 0.96,
      clothSway: 0.036,
    }),
    false
  );
  const heroHatMat = trackMat(
    new AsciiSurfaceMaterial({ atlas: surfaceAtlas, lightRegistry, preset: 'heroHat' }),
    false
  );
  const npcCrimsonMat = trackMat(
    new AsciiSurfaceMaterial({
      atlas: surfaceAtlas,
      lightRegistry,
      preset: 'npcCrimson',
      clothSway: 0.022,
    }),
    false
  );
  const npcJadeMat = trackMat(
    new AsciiSurfaceMaterial({
      atlas: surfaceAtlas,
      lightRegistry,
      preset: 'npcJade',
      clothSway: 0.022,
    }),
    false
  );
  const npcAshMat = trackMat(
    new AsciiSurfaceMaterial({
      atlas: surfaceAtlas,
      lightRegistry,
      preset: 'characterCloak',
      baseColor: 0x8e99a8,
      rimColor: 0xaab9cc,
      contrast: 1.32,
      clothSway: 0.022,
    }),
    false
  );

  // --- Layer 1a: Chamfered Stone Slabs (1 InstancedMesh DC) ---
  const rng = createSeededRandom(31337);
  const noise2D = createNoise2D(createSeededRandom(4242));
  const slabGeo = trackGeo(createChamferedSlabGeometry());

  const isOnStonePath = (x: number, z: number): boolean => {
    if (Math.hypot(x - HERO_ORIGIN.x, z - HERO_ORIGIN.z) < 2.95) return true;
    if (distToSegment2D(x, z, -5.2, 6.8, -1.6, 3.0) < 1.55) return true;
    if (distToSegment2D(x, z, -1.6, 3.0, 0.0, 0.2) < 1.75) return true;
    if (distToSegment2D(x, z, 0.0, 0.2, 2.2, -3.5) < 1.55) return true;
    if (distToSegment2D(x, z, -5.8, -2.5, -1.2, -6.2) < 2.0) return true;
    if (distToSegment2D(x, z, -3.2, -3.5, 0.0, 0.2) < 1.8) return true;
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
      const lx = col * 1.38 + (row % 2 === 0 ? 0 : 0.66) + (rng() - 0.5) * 0.16;
      const lz = row * 1.04 + (rng() - 0.5) * 0.14;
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

  const slabsInstanced = new THREE.InstancedMesh(slabGeo, stoneSlabMat, slabTransforms.length);
  for (let i = 0; i < slabTransforms.length; i++) {
    const t = slabTransforms[i];
    _dummy.position.set(t.x, t.y, t.z);
    _dummy.rotation.set(t.rx, t.ry, t.rz);
    _dummy.scale.set(t.sx, t.sy, t.sz);
    _dummy.updateMatrix();
    slabsInstanced.setMatrixAt(i, _dummy.matrix);
    _tmpColor.setRGB(t.shade * 1.02, t.shade * 0.96, t.shade * 0.88);
    slabsInstanced.setColorAt(i, _tmpColor);
  }
  slabsInstanced.instanceMatrix.needsUpdate = true;
  if (slabsInstanced.instanceColor) slabsInstanced.instanceColor.needsUpdate = true;
  slabsInstanced.computeBoundingSphere();
  scene.add(slabsInstanced);

  // --- Layer 3 Builder ---
  const emissiveFx = new EmissiveFxBuilder(lightRegistry);
  const crimsonAbility = emissiveFx.createCrimsonAbility(scene);
  scene.add(crimsonAbility.group);

  // --- Layer 1b: Batched Two-Tier Pagoda / Shrine (7 draw calls total, down from ~38!) ---
  const shrineGroup = new THREE.Group();
  shrineGroup.position.copy(SHRINE_ORIGIN);
  shrineGroup.rotation.y = -Math.PI * 0.16;

  const roofRidgeMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x7ba4ca,
      roughness: 0.32,
      metalness: 0.42,
    })
  );

  const lowerShojiMat = emissiveFx.createShojiMaterial(5, 6, fogHex, DEFAULT_FOG_DENSITY);
  const upperShojiMat = emissiveFx.createShojiMaterial(4, 4, fogHex, DEFAULT_FOG_DENSITY);

  // 1. Merged Stone Plinths + Stairs (4 -> 1 DC)
  const mergedPlinthGeo = trackGeo(
    mergeNormalizedGeometries(
      [
        { geometry: new THREE.BoxGeometry(7.2, 0.52, 5.8), matrix: makeTransformMatrix(0, 0.26, 0) },
        { geometry: new THREE.BoxGeometry(6.3, 0.38, 4.9), matrix: makeTransformMatrix(0, 0.71, 0) },
        { geometry: new THREE.BoxGeometry(2.5, 0.28, 1.35), matrix: makeTransformMatrix(0, 0.14, 3.4) },
        { geometry: new THREE.BoxGeometry(2.3, 0.52, 0.85), matrix: makeTransformMatrix(0, 0.26, 2.95) },
      ],
      true
    )
  );
  shrineGroup.add(new THREE.Mesh(mergedPlinthGeo, stoneSlabMat));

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
  lowerPillarGeo.dispose();
  upperColGeo.dispose();
  shrineGroup.add(new THREE.Mesh(mergedPillarsGeo, shrinePillarMat));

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
  eaveBeamGeo.dispose();
  balconyDeckGeo.dispose();
  upperBeamGeo.dispose();
  wingBaseGeo.dispose();
  railFBGeo.dispose();
  railLRGeo.dispose();
  rafterGeo.dispose();
  spindleGeo.dispose();
  shrineGroup.add(new THREE.Mesh(mergedTimberGeo, darkTimberMat));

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
  shrineGroup.add(new THREE.Mesh(mergedRoofsGeo, roofSlateMat));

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
  finialGeo.dispose();
  lowerRidgeGeo.dispose();
  upperRidgeGeo.dispose();
  shrineGroup.add(new THREE.Mesh(mergedRidgesGeo, roofRidgeMat));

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
  shrineGroup.add(emissiveFx.createHangingEaveLanterns(hangingSpecs, scene));
  scene.add(shrineGroup);

  // --- Layer 1c: Batched Protagonist (8 DCs instead of 18!) ---
  const heroGroup = new THREE.Group();
  heroGroup.position.copy(HERO_ORIGIN);
  heroGroup.rotation.y = Math.PI * 0.24;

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
  const heroShadow = new THREE.Mesh(shadowDiscGeo, shadowDiscMat);
  heroShadow.rotation.x = -Math.PI * 0.5;
  heroShadow.position.y = 0.025;
  heroShadow.userData.skipNormalPass = true;
  heroGroup.add(heroShadow);

  // Merged Hero Cloak + Mantle + Left/Right Sleeves (4 -> 1 DC)
  const robePoints = [
    new THREE.Vector2(0.64, 0.0),
    new THREE.Vector2(0.56, 0.52),
    new THREE.Vector2(0.45, 1.18),
    new THREE.Vector2(0.42, 1.56),
    new THREE.Vector2(0.5, 1.98),
    new THREE.Vector2(0.32, 2.28),
    new THREE.Vector2(0.18, 2.42),
  ];
  const heroRobeGeo = new THREE.LatheGeometry(robePoints, 20);
  const mantleGeo = new THREE.CylinderGeometry(0.3, 0.64, 0.68, 16);
  const sleeveGeo = new THREE.CylinderGeometry(0.16, 0.34, 1.05, 12);
  const mergedHeroCloakGeo = trackGeo(
    mergeNormalizedGeometries(
      [
        { geometry: heroRobeGeo },
        { geometry: mantleGeo, matrix: makeTransformMatrix(0, 2.02, 0) },
        { geometry: sleeveGeo, matrix: makeTransformMatrix(-0.48, 1.52, 0.06, 0.1, 0, 0.28) },
        { geometry: sleeveGeo, matrix: makeTransformMatrix(0.48, 1.52, 0.1, 0.24, 0, -0.34) },
      ],
      false
    )
  );
  heroRobeGeo.dispose();
  mantleGeo.dispose();
  sleeveGeo.dispose();
  const heroCloakMesh = new THREE.Mesh(mergedHeroCloakGeo, heroCloakMat);
  heroCloakMesh.castShadow = !isSoftwareGl;
  heroGroup.add(heroCloakMesh);

  // Merged Hero Golden Sash (4 -> 1 DC)
  const sashGoldMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(1.42, 1.05, 0.32),
      toneMapped: false,
    }),
    false
  );
  const sashRingGeo = new THREE.TorusGeometry(0.44, 0.042, 10, 24);
  const sashKnotGeo = new THREE.SphereGeometry(0.075, 10, 8);
  const sashTailGeo = new THREE.CylinderGeometry(0.024, 0.016, 0.52, 6);
  const mergedSashGeo = trackGeo(
    mergeNormalizedGeometries(
      [
        { geometry: sashRingGeo, matrix: makeTransformMatrix(0, 1.38, 0, Math.PI * 0.5, 0, 0) },
        { geometry: sashKnotGeo, matrix: makeTransformMatrix(0.06, 1.35, 0.44) },
        { geometry: sashTailGeo, matrix: makeTransformMatrix(-0.02, 1.1, 0.46, 0, 0, 0.16) },
        { geometry: sashTailGeo, matrix: makeTransformMatrix(0.12, 1.06, 0.45, 0, 0, -0.14) },
      ],
      false
    )
  );
  sashRingGeo.dispose();
  sashKnotGeo.dispose();
  sashTailGeo.dispose();
  heroGroup.add(new THREE.Mesh(mergedSashGeo, sashGoldMat));

  // Merged Hero Head + Gat Hat Brim + Crown (3 -> 1 DC)
  const mergedHeroHatGeo = trackGeo(
    mergeNormalizedGeometries(
      [
        { geometry: new THREE.SphereGeometry(0.22, 12, 10), matrix: makeTransformMatrix(0, 2.52, 0) },
        { geometry: new THREE.CylinderGeometry(0.26, 0.9, 0.18, 28), matrix: makeTransformMatrix(0, 2.74, 0) },
        { geometry: new THREE.CylinderGeometry(0.21, 0.27, 0.34, 16), matrix: makeTransformMatrix(0, 2.95, 0) },
      ],
      true
    )
  );
  const heroHatMesh = new THREE.Mesh(mergedHeroHatGeo, heroHatMat);
  heroHatMesh.castShadow = !isSoftwareGl;
  heroGroup.add(heroHatMesh);

  const heroAuraLightPos = new THREE.Vector3(HERO_ORIGIN.x, HERO_ORIGIN.y + 3.05, HERO_ORIGIN.z);
  const heroAura = emissiveFx.createHeroHatAura(0.92, heroAuraLightPos, scene);
  heroAura.group.position.y = 2.68;
  heroGroup.add(heroAura.group);

  const swordPivot = new THREE.Group();
  swordPivot.position.set(0.56, 1.38, 0.24);
  swordPivot.rotation.set(0.38, 0.12, -0.88);
  const bladeWorldPos = new THREE.Vector3(HERO_ORIGIN.x + 1.1, 1.35, HERO_ORIGIN.z + 0.8);
  swordPivot.add(emissiveFx.createGlowingKatana(bladeWorldPos, scene));
  heroGroup.add(swordPivot);

  scene.add(heroGroup);

  // --- Layer 1d: 3 Batched Faction NPC Silhouettes (5 DCs instead of 18!) ---
  const npcRobeGeo = new THREE.LatheGeometry(
    [
      new THREE.Vector2(0.56, 0.0),
      new THREE.Vector2(0.5, 0.65),
      new THREE.Vector2(0.42, 1.4),
      new THREE.Vector2(0.46, 1.95),
      new THREE.Vector2(0.24, 2.3),
    ],
    14
  );
  const npcSleeveGeo = new THREE.CylinderGeometry(0.14, 0.28, 0.92, 10);
  const npcHeadGeo = new THREE.SphereGeometry(0.19, 10, 8);
  const npcHatGeo = new THREE.CylinderGeometry(0.18, 0.72, 0.22, 18);

  const mergedNpcCloakBase = trackGeo(
    mergeNormalizedGeometries(
      [
        { geometry: npcRobeGeo },
        { geometry: npcSleeveGeo, matrix: makeTransformMatrix(-0.42, 1.48, 0.04, 0, 0, 0.22) },
        { geometry: npcSleeveGeo, matrix: makeTransformMatrix(0.42, 1.48, 0.04, 0, 0, -0.22) },
      ],
      false
    )
  );

  const npcSpecs: Array<{
    pos: [number, number, number];
    rotY: number;
    mat: THREE.Material;
    scale: number;
  }> = [
    { pos: [-5.5, 0, -2.5], rotY: Math.PI * 0.32, mat: npcAshMat, scale: 0.94 },
    { pos: [-3.55, 0, -4.55], rotY: Math.PI * 0.24, mat: npcCrimsonMat, scale: 0.98 },
    { pos: [-1.55, 0, -6.1], rotY: Math.PI * 0.18, mat: npcJadeMat, scale: 0.96 },
  ];

  const npcHatEntries: MergeGeometryEntry[] = [];
  const npcShadowEntries: MergeGeometryEntry[] = [];

  for (const spec of npcSpecs) {
    const npcMatWorld = makeTransformMatrix(
      spec.pos[0], spec.pos[1], spec.pos[2],
      0, spec.rotY, 0,
      spec.scale, spec.scale, spec.scale
    );

    const cloakMesh = new THREE.Mesh(mergedNpcCloakBase, spec.mat);
    cloakMesh.position.set(spec.pos[0], spec.pos[1], spec.pos[2]);
    cloakMesh.rotation.y = spec.rotY;
    cloakMesh.scale.setScalar(spec.scale);
    scene.add(cloakMesh);

    npcHatEntries.push(
      { geometry: npcHeadGeo, matrix: npcMatWorld.clone().multiply(makeTransformMatrix(0, 2.38, 0)) },
      { geometry: npcHatGeo, matrix: npcMatWorld.clone().multiply(makeTransformMatrix(0, 2.6, 0)) }
    );
    npcShadowEntries.push({
      geometry: shadowDiscGeo,
      matrix: npcMatWorld.clone().multiply(makeTransformMatrix(0, 0.025, 0, -Math.PI * 0.5, 0, 0)),
    });
  }

  npcRobeGeo.dispose();
  npcSleeveGeo.dispose();
  npcHeadGeo.dispose();
  npcHatGeo.dispose();

  scene.add(new THREE.Mesh(trackGeo(mergeNormalizedGeometries(npcHatEntries, false)), heroHatMat));
  const npcShadowsMesh = new THREE.Mesh(
    trackGeo(mergeNormalizedGeometries(npcShadowEntries, false)),
    shadowDiscMat
  );
  npcShadowsMesh.userData.skipNormalPass = true;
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
  scene.add(lanternsGroup);

  lightRegistry.packLights();

  // --- Layer 2: 3D Overlapping Character Foliage (I grass + overlapping pine canopy + merged bark) ---
  const foliage = new OrganicFoliageSystem({
    lightRegistry,
    foliageAtlas,
    grassCount: isSoftwareGl ? 1800 : 2500,
    areaRadius: 15.6,
    seed: 7713,
    treePosition: TREE_ORIGIN,
    isExcluded: (x: number, z: number): boolean => {
      if (isOnStonePath(x, z)) return true;
      if (Math.hypot(x - POND_ORIGIN.x, z - POND_ORIGIN.z) < POND_RADIUS - 0.15) return true;
      if (Math.hypot(x - SHRINE_ORIGIN.x, z - SHRINE_ORIGIN.z) < 4.55) return true;
      if (Math.hypot(x + 2.6, z - 4.4) < 0.72) return true;
      if (Math.hypot(x - 1.85, z - 2.85) < 0.72) return true;
      if (Math.hypot(x - 1.45, z + 3.55) < 0.72) return true;
      return false;
    },
  });
  foliage.setPlayerPosition(HERO_ORIGIN.x, HERO_ORIGIN.y, HERO_ORIGIN.z);
  scene.add(foliage.group);

  // --- Layer 2b: Floating Hero Rune Particles (1 DC) ---
  const glyphParticles = new GlyphParticleSystem({
    atlas: surfaceAtlas,
    anchorPosition: HERO_ORIGIN,
    robeParticleCount: 140,
    hatSparkCount: 40,
    seed: 9941,
  });
  scene.add(glyphParticles.mesh);

  // --- Layer 2c: Slanted Character Rain (|, :, ') + Cyan Character Spores (2 DCs) ---
  const atmosphere = new AtmosphericParticlesSystem({
    foliageAtlas,
    rainCount: isSoftwareGl ? 220 : 380,
    rainAreaRadius: 18.0,
    rainHeight: 15.5,
    sporeCount: isSoftwareGl ? 32 : 56,
    sporeAnchor: new THREE.Vector3(TREE_ORIGIN.x + 0.5, 2.8, TREE_ORIGIN.z + 0.2),
    sporeRadius: 3.8,
    seed: 5219,
  });
  scene.add(atmosphere.group);

  // --- Reflective Pond (1 DC) ---
  const water = new ReflectiveWater({
    radius: POND_RADIUS,
    position: POND_ORIGIN,
    fogColor: fogHex,
    fogDensity: DEFAULT_FOG_DENSITY,
    isSoftwareGl,
  });
  scene.add(water.mesh);

  // --- F1 Debug Helpers Group ---
  const debugGroup = new THREE.Group();
  debugGroup.visible = false;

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

  // --- Kinematic Hero Controller (WASD / Arrows / Shift / Space + Q/C & +/- Camera) ---
  const courtyardObstacles: CylinderObstacle[] = [
    // Pagoda shrine base footprint
    { x: SHRINE_ORIGIN.x, z: SHRINE_ORIGIN.z, radius: 3.9 },
    // Hero pine trunk
    { x: TREE_ORIGIN.x, z: TREE_ORIGIN.z, radius: 0.95 },
    // Deep center of reflective pond (allows wading near shallow rim)
    { x: POND_ORIGIN.x, z: POND_ORIGIN.z, radius: 3.25 },
    // 3 Stone garden lanterns
    { x: -2.6, z: 4.4, radius: 0.56 },
    { x: 1.85, z: 2.85, radius: 0.56 },
    { x: 1.45, z: -3.55, radius: 0.56 },
    // 3 Faction NPC silhouettes
    { x: -5.5, z: -2.5, radius: 0.65 },
    { x: -3.55, z: -4.55, radius: 0.65 },
    { x: -1.55, z: -6.1, radius: 0.65 },
  ];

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
  let stridePhase = 0;
  let lastHeroState = '';
  let lastDataCoordKey = '';

  if (typeof document !== 'undefined') {
    document.body.dataset.playerState = 'idle';
    document.body.dataset.heroX = HERO_ORIGIN.x.toFixed(2);
    document.body.dataset.heroY = HERO_ORIGIN.y.toFixed(2);
    document.body.dataset.heroZ = HERO_ORIGIN.z.toFixed(2);
  }

  // --- Frame Update (Zero Allocations) ---
  const update = (dt: number, elapsedTime: number): void => {
    let heroSpeed = 0;
    let heroGrounded = true;
    let heroSprinting = false;

    if (input) {
      // 1. Keyboard camera orbit (Q / C) around controls.target
      const keyTurn = input.getCameraTurnAxis();
      if (keyTurn !== 0) {
        resettingCamera = false;
        _camOffset.subVectors(camera.position, controls.target);
        const angle = -keyTurn * 1.85 * dt;
        const cosA = Math.cos(angle);
        const sinA = Math.sin(angle);
        const nx = _camOffset.x * cosA + _camOffset.z * sinA;
        const nz = -_camOffset.x * sinA + _camOffset.z * cosA;
        _camOffset.x = nx;
        _camOffset.z = nz;
        camera.position.copy(controls.target).add(_camOffset);
      }

      // 2. Keyboard camera zoom (+ / -)
      const keyZoom = input.getCameraZoomAxis();
      if (keyZoom !== 0) {
        resettingCamera = false;
        _camOffset.subVectors(camera.position, controls.target);
        const dist = _camOffset.length();
        if (dist > 0.001) {
          const nextDist = Math.max(
            controls.minDistance,
            Math.min(controls.maxDistance, dist * Math.exp(keyZoom * 1.15 * dt))
          );
          _camOffset.multiplyScalar(nextDist / dist);
          camera.position.copy(controls.target).add(_camOffset);
        }
      }

      // 3. Camera-relative kinematic hero locomotion (WASD / Arrows / Shift / Space)
      const fx = controls.target.x - camera.position.x;
      const fz = controls.target.z - camera.position.z;
      const cameraYaw = Math.atan2(-fx, -fz);
      const axes = input.getMovementAxes();
      const wantsSprint = input.isActionDown('sprint');
      const wantsJump = input.wasActionJustPressed('jump');

      const prevX = heroMovement.position.x;
      const prevY = heroMovement.position.y;
      const prevZ = heroMovement.position.z;

      const stepResult = heroMovement.step(dt, {
        forwardAxis: axes.forward,
        rightAxis: axes.right,
        cameraYaw,
        wantsSprint,
        canSprint: true,
        wantsJump,
      });

      heroSpeed = stepResult.horizontalSpeed;
      heroGrounded = stepResult.grounded;
      heroSprinting = stepResult.isSprinting;

      const heroState = heroStateMachine.update({
        grounded: stepResult.grounded,
        verticalVelocity: stepResult.verticalVelocity,
        horizontalSpeed: stepResult.horizontalSpeed,
        isSprinting: stepResult.isSprinting,
      });

      if (heroState !== lastHeroState) {
        lastHeroState = heroState;
        if (typeof document !== 'undefined') {
          document.body.dataset.playerState = heroState.toLowerCase();
        }
      }

      // Translate follow camera & orbit target smoothly with hero displacement
      const dx = heroMovement.position.x - prevX;
      const dy = heroMovement.position.y - prevY;
      const dz = heroMovement.position.z - prevZ;
      if (dx !== 0 || dy !== 0 || dz !== 0) {
        controls.target.x += dx;
        controls.target.y += dy * 0.35;
        controls.target.z += dz;
        camera.position.x += dx;
        camera.position.y += dy * 0.35;
        camera.position.z += dz;
      }

      // 4. Contextual keyboard actions (E = Crimson Ability, F = Toggle Hero Aura Preset)
      if (input.wasActionJustPressed('interact')) {
        triggerAbility();
      }
      if (input.wasActionJustPressed('contextAction')) {
        const nextPreset: AuraPreset =
          emissiveFx.getAuraPreset() === 'GOLDEN_FLAME' ? 'SPECTRAL_BLUE' : 'GOLDEN_FLAME';
        setAuraPreset(nextPreset);
      }

      input.endFrame();
    }

    // Procedural hero animation (breathe, walk/sprint stride bob, lean, grounded contact shadow)
    const moveRatio = Math.min(1.0, heroSpeed / 8.6);
    if (heroGrounded && heroSpeed > 0.15) {
      stridePhase += dt * (heroSpeed * (heroSprinting ? 1.75 : 1.5));
    }
    const breatheBob = Math.sin(elapsedTime * 1.85) * 0.032 * (1.0 - moveRatio * 0.7);
    const strideBob = heroGrounded ? Math.abs(Math.sin(stridePhase)) * 0.11 * moveRatio : 0;

    const hx = heroMovement.position.x;
    const hy = heroMovement.position.y;
    const hz = heroMovement.position.z;

    heroGroup.position.set(hx, hy + breatheBob + strideBob, hz);
    heroGroup.rotation.y = heroMovement.yaw;

    // Subtle torso lean & katana cadence while moving
    const targetLean = heroGrounded ? moveRatio * (heroSprinting ? 0.14 : 0.08) : -0.05;
    heroCloakMesh.rotation.x += (targetLean - heroCloakMesh.rotation.x) * Math.min(1, dt * 10);
    swordPivot.rotation.z =
      -0.88 + Math.sin(elapsedTime * 1.55) * 0.025 + Math.sin(stridePhase) * 0.14 * moveRatio;
    swordPivot.rotation.x = 0.38 + Math.cos(stridePhase) * 0.1 * moveRatio;

    // Keep contact shadow anchored on ground plane even when jumping
    heroShadow.position.y = 0.025 - (hy + breatheBob + strideBob);
    const shadowScale = Math.max(0.55, 1.0 - hy * 0.16);
    heroShadow.scale.setScalar(shadowScale);

    // Sync interactive 3D grass deflection, hero lights, orbiting runes, and F1 debug box
    foliage.setPlayerPosition(hx, hy, hz);
    emissiveFx.syncHeroLights(hx, hy, hz, heroMovement.yaw);
    glyphParticles.setAnchorPosition(hx, hy, hz);
    heroBoxHelper.box.min.set(hx - 0.95, hy, hz - 0.95);
    heroBoxHelper.box.max.set(hx + 0.95, hy + 3.6, hz + 0.95);

    if (typeof document !== 'undefined') {
      const coordKey = `${hx.toFixed(2)},${hy.toFixed(2)},${hz.toFixed(2)}`;
      if (coordKey !== lastDataCoordKey) {
        lastDataCoordKey = coordKey;
        document.body.dataset.heroX = hx.toFixed(2);
        document.body.dataset.heroY = hy.toFixed(2);
        document.body.dataset.heroZ = hz.toFixed(2);
      }
    }

    const shrineFlicker =
      1.0 +
      Math.sin(elapsedTime * 4.3) * 0.055 +
      Math.sin(elapsedTime * 10.7 + 0.8) * 0.028 +
      Math.sin(elapsedTime * 17.9 + 1.4) * 0.012;
    shrineWarmLight.intensity = 20.0 * shrineFlicker;
    lightRegistry.updatePointLight('shrineWarm', undefined, 2.35 * shrineFlicker);

    emissiveFx.update(dt, elapsedTime);
    lightRegistry.update(dt, elapsedTime);
    foliage.update(dt, elapsedTime);
    glyphParticles.update(dt, elapsedTime);
    atmosphere.update(dt, elapsedTime);
    water.update(dt, elapsedTime);

    if (resettingCamera) {
      _resetCamTarget.set(
        hx + HERO_TARGET_REL_OFFSET.x,
        HERO_TARGET_REL_OFFSET.y,
        hz + HERO_TARGET_REL_OFFSET.z
      );
      _resetCamPos.copy(_resetCamTarget).add(HERO_CAM_REL_OFFSET);

      const alpha = isSoftwareGl ? 1.0 : 1.0 - Math.exp(-7.5 * dt);
      camera.position.lerp(_resetCamPos, alpha);
      controls.target.lerp(_resetCamTarget, alpha);
      if (
        camera.position.distanceToSquared(_resetCamPos) < 0.002 &&
        controls.target.distanceToSquared(_resetCamTarget) < 0.002
      ) {
        camera.position.copy(_resetCamPos);
        controls.target.copy(_resetCamTarget);
        resettingCamera = false;
      }
    }

    controls.update();
  };

  // --- Live Calibration & Mode Controls ---
  const setRenderMode = (mode: RenderMode): void => {
    const isDebug = mode === 'RAW_3D' || mode === 'WIREFRAME';
    const isWire = mode === 'WIREFRAME';
    const isPureAscii = mode === 'PURE_ASCII' || mode === 'MATRIX';
    debugGroup.visible = isDebug;

    lightRegistry.setGlobalRawMode(mode !== 'LEGACY_SURFACE');
    lightRegistry.setGlobalWireframe(isWire);
    foliage.setWireframe(isWire);
    emissiveFx.setWireframe(isWire);
    glyphParticles.setPureAsciiMode(isPureAscii);
    glyphParticles.setWireframe(isWire);
    atmosphere.setWireframe(isWire);
    water.setWireframe(isWire);

    for (let i = 0; i < wireframeTargets.length; i++) {
      wireframeTargets[i].wireframe = isWire;
    }
  };

  setRenderMode('PURE_ASCII');

  const setDebugMode = (debugActive: boolean, wireframeActive: boolean): void => {
    setRenderMode(debugActive ? (wireframeActive ? 'WIREFRAME' : 'RAW_3D') : 'PURE_ASCII');
  };

  const triggerAbility = (pos?: { x: number; y: number; z: number }): void => {
    if (pos) {
      crimsonAbility.trigger(pos);
      return;
    }
    const sinY = Math.sin(heroMovement.yaw);
    const cosY = Math.cos(heroMovement.yaw);
    crimsonAbility.trigger({
      x: heroMovement.position.x + sinY * 1.45,
      y: 0.0,
      z: heroMovement.position.z + cosY * 1.45,
    });
  };

  const getHeroPosition = (out: THREE.Vector3): THREE.Vector3 => {
    return out.set(heroMovement.position.x, heroMovement.position.y, heroMovement.position.z);
  };

  const defaultCamDist = HERO_CAM_POS.distanceTo(HERO_CAM_TARGET);
  const getCameraZoomScale = (): number => {
    const dist = camera.position.distanceTo(controls.target);
    const ratio = dist / Math.max(defaultCamDist, 1.0);
    return Math.max(0.85, Math.min(1.12, 0.72 + ratio * 0.28));
  };

  const setTileDensity = (multiplier: number): void => {
    lightRegistry.setGlobalDensityMultiplier(multiplier);
  };

  const setAsciiContrastGamma = (contrast: number, gamma: number): void => {
    lightRegistry.setGlobalContrastGamma(contrast, gamma);
  };

  const setWindIntensity = (intensity: number): void => {
    foliage.setWindIntensity(intensity);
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

  const setAuraPreset = (preset: AuraPreset): void => {
    emissiveFx.setAuraPreset(preset);
    glyphParticles.setAuraPreset(preset);
  };

  const getAuraPreset = (): AuraPreset => emissiveFx.getAuraPreset();

  const setFogDensity = (density: number): void => {
    const clamped = Math.max(0.004, Math.min(0.08, density));
    fog.density = clamped;
    lightRegistry.setFog(fogHex, clamped);
    emissiveFx.setShojiFog(fogHex, clamped);
    water.setFog(fogHex, clamped);
  };

  const resetHeroCamera = (): void => {
    _resetCamTarget.set(
      heroMovement.position.x + HERO_TARGET_REL_OFFSET.x,
      HERO_TARGET_REL_OFFSET.y,
      heroMovement.position.z + HERO_TARGET_REL_OFFSET.z
    );
    _resetCamPos.copy(_resetCamTarget).add(HERO_CAM_REL_OFFSET);

    if (isSoftwareGl) {
      camera.position.copy(_resetCamPos);
      controls.target.copy(_resetCamTarget);
      controls.update();
      resettingCamera = false;
      return;
    }
    resettingCamera = true;
  };

  const resize = (width: number, height: number): void => {
    camera.aspect = Math.max(1, width) / Math.max(1, height);
    camera.updateProjectionMatrix();
  };

  const dispose = (): void => {
    controls.removeEventListener('start', onControlsStart);
    controls.dispose();

    chunkGrid.dispose();
    shrineBoxHelper.dispose();
    heroBoxHelper.dispose();
    axes.dispose();

    foliage.dispose();
    emissiveFx.dispose();
    glyphParticles.dispose();
    atmosphere.dispose();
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

    foliageAtlas.dispose();
    surfaceAtlas.dispose();
    lightRegistry.dispose();
    scene.clear();
  };

  return {
    scene,
    camera,
    controls,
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
    setAuraPreset,
    getAuraPreset,
    setFogDensity,
    resetHeroCamera,
    triggerAbility,
    getHeroPosition,
    getCameraZoomScale,
    resize,
    dispose,
  };
}
