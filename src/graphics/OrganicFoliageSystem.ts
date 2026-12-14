import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createNoise2D } from 'simplex-noise';
import { MAX_SURFACE_POINT_LIGHTS, SceneLightRegistry } from './AsciiSurfaceMaterial';
import { GlyphAtlasGenerator } from './GlyphAtlasGenerator';
import { FOLIAGE_GLYPH_CHARS, GrassGlyphMode } from './asciiMath';

export interface CharacterGrassFieldOptions {
  lightRegistry: SceneLightRegistry;
  foliageAtlas?: GlyphAtlasGenerator;
  grassCount?: number;
  seed?: number;
  areaRadius?: number;
  /** Optional rectangular world bounds (used by OpenWorldChunkManager for chunk-local grass). */
  areaBounds?: { minX: number; maxX: number; minZ: number; maxZ: number };
  maxDrawDistance?: number;
  baseColorHex?: number;
  tipColorHex?: number;
  getHeight?: (x: number, z: number) => number;
  isExcluded?: (x: number, z: number) => boolean;
}

export interface CanopyPadSpec {
  x: number;
  y: number;
  z: number;
  rx: number;
  ry: number;
  rz: number;
}

export interface CharacterCanopyCloudOptions {
  lightRegistry: SceneLightRegistry;
  foliageAtlas?: GlyphAtlasGenerator;
  pads: readonly CanopyPadSpec[];
  count: number;
  seed?: number;
  minHeightY?: number;
  heightSpanY?: number;
  baseColorHex?: number;
  tipColorHex?: number;
  glyphScale?: number;
  maxDrawDistance?: number;
}

export interface OrganicFoliageOptions {
  lightRegistry: SceneLightRegistry;
  foliageAtlas?: GlyphAtlasGenerator;
  grassCount?: number;
  seed?: number;
  areaRadius?: number;
  treePosition?: THREE.Vector3;
  isExcluded?: (x: number, z: number) => boolean;
}

function createSeededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function grassGlyphModeToInt(mode: GrassGlyphMode): number {
  switch (mode) {
    case 'I|i':
      return 1;
    case 'I|/\\':
      return 2;
    case 'I':
    default:
      return 0;
  }
}

function makeLightUniforms(lightRegistry: SceneLightRegistry) {
  return {
    uDirLightDir: { value: lightRegistry.dirLightDir.clone() },
    uDirLightColor: { value: lightRegistry.dirLightColor.clone() },
    uDirLightIntensity: { value: lightRegistry.dirLightIntensity },
    uHemiSkyColor: { value: lightRegistry.hemiSkyColor.clone() },
    uHemiGroundColor: { value: lightRegistry.hemiGroundColor.clone() },
    uHemiIntensity: { value: lightRegistry.hemiIntensity },
    uPointLightCount: { value: 0 },
    uPointLightPos: {
      value: Array.from({ length: MAX_SURFACE_POINT_LIGHTS }, () => new THREE.Vector3()),
    },
    uPointLightColor: {
      value: Array.from({ length: MAX_SURFACE_POINT_LIGHTS }, () => new THREE.Color()),
    },
    uPointLightDistance: { value: new Float32Array(MAX_SURFACE_POINT_LIGHTS) },
    uPointLightDecay: { value: new Float32Array(MAX_SURFACE_POINT_LIGHTS).fill(1.5) },
    uFogColor: { value: lightRegistry.fogColor.clone() },
    uFogDensity: { value: lightRegistry.fogDensity },
  };
}

/**
 * Builds a 3-card overlapping 3D character tuft geometry pivoted at y = 0.
 * Each sub-card stores its local 3D base offset in `position`, its quad corner in `aCardCorner`
 * (x in [-0.5..0.5], y in [0..1]), and per-card variation `(width, height, subSeed)` in `aCardParams`.
 * In the vertex shader each card billboards horizontally around Y so every `I` character stays
 * razor-sharp from any camera angle while physically overlapping in 3D depth and swaying in the wind.
 */
function createOverlappingCharacterTuftGeometry(): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  const positions: number[] = [];
  const corners: number[] = [];
  const cardParams: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const cards = [
    { ox: 0.0, oz: 0.0, width: 0.088, height: 0.46, subSeed: 0.0 },
    { ox: -0.058, oz: 0.044, width: 0.076, height: 0.36, subSeed: 1.0 },
    { ox: 0.056, oz: -0.042, width: 0.068, height: 0.29, subSeed: 2.0 },
  ];

  let vOffset = 0;
  for (const c of cards) {
    // 4 quad vertices: BL, BR, TL, TR
    const verts: Array<[number, number, number, number]> = [
      [-0.5, 0.0, 0.0, 0.0],
      [0.5, 0.0, 1.0, 0.0],
      [-0.5, 1.0, 0.0, 1.0],
      [0.5, 1.0, 1.0, 1.0],
    ];
    for (const [cx, cy, u, v] of verts) {
      positions.push(c.ox, 0.0, c.oz);
      corners.push(cx, cy);
      cardParams.push(c.width, c.height, c.subSeed);
      uvs.push(u, v);
    }
    indices.push(vOffset + 0, vOffset + 1, vOffset + 2, vOffset + 2, vOffset + 1, vOffset + 3);
    vOffset += 4;
  }

  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('aCardCorner', new THREE.Float32BufferAttribute(corners, 2));
  geo.setAttribute('aCardParams', new THREE.Float32BufferAttribute(cardParams, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

const CHAR_GRASS_VERT = /* glsl */ `
  attribute vec2 aCardCorner;
  attribute vec3 aCardParams; // x: baseWidth, y: baseHeight, z: subCardIndex (0..2)

  uniform float uTime;
  uniform float uWindIntensity;
  uniform float uBladeScale;
  uniform float uMaxDistance;
  uniform vec3 uPlayerPos;
  uniform float uPlayerDeflectRadius;

  varying vec2 vUv;
  varying float vHeightT;
  varying float vSeed;
  varying vec3 vWorldPos;
  varying vec3 vInstanceColor;
  varying float vViewDist;

  void main() {
    vUv = uv;
    vHeightT = aCardCorner.y;

    vec3 instCol = vec3(1.0);
    vec3 worldBase = position;
    float tuftScaleX = 1.0;
    float tuftScaleY = 1.0;
    float tuftSeed = 0.0;

    #ifdef USE_INSTANCING
      vec3 localBase = position;
      worldBase = (modelMatrix * instanceMatrix * vec4(localBase, 1.0)).xyz;
      tuftScaleX = length(vec3(instanceMatrix[0][0], instanceMatrix[0][1], instanceMatrix[0][2]));
      tuftScaleY = length(vec3(instanceMatrix[1][0], instanceMatrix[1][1], instanceMatrix[1][2]));
      tuftSeed = fract(sin(dot(vec2(instanceMatrix[3][0], instanceMatrix[3][2]), vec2(12.9898, 78.233))) * 43758.5453);
    #endif

    // Early vertex-stage distance cull eliminates fragment overdraw on far grass cards
    float baseDist = length(cameraPosition - worldBase);
    if (baseDist > uMaxDistance) {
      vViewDist = baseDist;
      vWorldPos = worldBase;
      vInstanceColor = instCol;
      vSeed = 0.0;
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    #ifdef USE_INSTANCING_COLOR
      instCol = instanceColor;
    #endif

    vSeed = fract(tuftSeed + aCardParams.z * 0.371);

    // Cylindrical Y-axis billboard right vector so every character stays upright and legible from any angle
    vec3 camRightXZ = vec3(viewMatrix[0][0], 0.0, viewMatrix[2][0]);
    float rightLen = length(camRightXZ);
    camRightXZ = rightLen > 0.001 ? (camRightXZ / rightLen) : vec3(1.0, 0.0, 0.0);

    // Subtle distance shrink near culling horizon so grass fades smoothly without popping
    float distScale = 1.0 - smoothstep(uMaxDistance * 0.72, uMaxDistance, baseDist) * 0.65;
    float w = aCardParams.x * tuftScaleX * uBladeScale * distScale;
    float h = aCardParams.y * tuftScaleY * mix(0.92, 1.12, clamp(uBladeScale - 0.5, 0.0, 1.0)) * distScale;

    // Continuous 2-frequency wind sway + per-card flutter phase
    float bend = vHeightT * vHeightT;
    float subPhase = aCardParams.z * 1.45 + tuftSeed * 6.2831;
    float waveA = sin(uTime * 1.85 + worldBase.x * 0.42 + worldBase.z * 0.36);
    float waveB = cos(uTime * 3.25 + worldBase.x * 0.88 - worldBase.z * 0.68 + subPhase) * 0.38;
    float flutter = sin(uTime * 5.6 + subPhase * 1.7) * 0.12;
    float sway = (waveA + waveB + flutter) * 0.19 * uWindIntensity * bend;

    // Slight natural fan tilt per sub-card so overlapping I characters visibly layer
    float fanLean = (aCardParams.z - 1.0) * 0.055 * vHeightT;

    // Physical radial deflection around player position
    vec2 away = worldBase.xz - uPlayerPos.xz;
    float distPlayer = length(away);
    float deflectT = 1.0 - smoothstep(0.22, max(uPlayerDeflectRadius, 0.35), distPlayer);
    vec2 deflectDir = distPlayer > 0.001 ? (away / distPlayer) : vec2(1.0, 0.0);
    float deflectAmt = deflectT * deflectT * 0.44 * bend;

    vec3 worldPos = worldBase;
    worldPos += camRightXZ * (aCardCorner.x * w + fanLean);
    worldPos.x += sway + deflectDir.x * deflectAmt;
    worldPos.z += sway * 0.58 + deflectDir.y * deflectAmt;
    worldPos.y += vHeightT * h - (abs(sway) * 0.14 + deflectAmt * 0.30);

    vWorldPos = worldPos;
    vInstanceColor = instCol;
    vViewDist = baseDist;

    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
  }
`;

const CHAR_GRASS_FRAG = /* glsl */ `
  precision highp float;

  #define MAX_POINT_LIGHTS ${MAX_SURFACE_POINT_LIGHTS}

  uniform sampler2D uFoliageAtlas;
  uniform float uAtlasCount;
  uniform float uGlyphMode; // 0 = 'I', 1 = 'I|i', 2 = 'I|slash'

  uniform sampler2D uSceneDepthTexture;
  uniform vec2 uCompositeResolution;
  uniform float uUseExternalDepth;

  uniform vec3 uBaseColor;
  uniform vec3 uTipColor;

  uniform vec3 uDirLightDir;
  uniform vec3 uDirLightColor;
  uniform float uDirLightIntensity;

  uniform vec3 uHemiSkyColor;
  uniform vec3 uHemiGroundColor;
  uniform float uHemiIntensity;

  uniform int uPointLightCount;
  uniform vec3 uPointLightPos[MAX_POINT_LIGHTS];
  uniform vec3 uPointLightColor[MAX_POINT_LIGHTS];
  uniform float uPointLightDistance[MAX_POINT_LIGHTS];
  uniform float uPointLightDecay[MAX_POINT_LIGHTS];

  uniform vec3 uFogColor;
  uniform float uFogDensity;

  varying vec2 vUv;
  varying float vHeightT;
  varying float vSeed;
  varying vec3 vWorldPos;
  varying vec3 vInstanceColor;
  varying float vViewDist;

  void main() {
    // Exact Layer-2 3D occlusion against Layer-1 structural geometry depth buffer
    if (uUseExternalDepth > 0.5) {
      vec2 screenUv = gl_FragCoord.xy / max(uCompositeResolution, vec2(1.0));
      float sceneDepth = texture2D(uSceneDepthTexture, screenUv).r;
      if (gl_FragCoord.z > sceneDepth + 0.00018) discard;
    }

    // Select character index in FOLIAGE_GLYPH_CHARS ('I|i/\^*v~+:'')
    float glyphIdx = 0.0; // 'I'
    if (uGlyphMode > 0.5 && uGlyphMode < 1.5) {
      // 'I', '|', 'i'
      glyphIdx = vSeed < 0.54 ? 0.0 : (vSeed < 0.80 ? 1.0 : 2.0);
    } else if (uGlyphMode >= 1.5) {
      // 'I', '|', '/', '\'
      glyphIdx = vSeed < 0.42 ? 0.0 : (vSeed < 0.66 ? 1.0 : (vSeed < 0.84 ? 3.0 : 4.0));
    }

    vec2 safeUv = mix(vec2(0.05), vec2(0.95), vUv);
    float u = (glyphIdx + safeUv.x) / max(uAtlasCount, 1.0);
    float rawInk = texture2D(uFoliageAtlas, vec2(u, safeUv.y)).r;
    float glyphAlpha = smoothstep(0.36, 0.58, rawInk);
    if (glyphAlpha < 0.45) discard;

    // Realistic nocturnal vertical gradient: deep moss/petrol root -> dark forest body -> subtle moonlit tip
    vec3 albedo = mix(uBaseColor, uTipColor, pow(vHeightT, 0.88)) * vInstanceColor;
    float rootAo = mix(0.26, 1.0, smoothstep(0.0, 0.62, vHeightT));

    vec3 Ldir = normalize(uDirLightDir);
    float upLight = clamp(0.38 + Ldir.y * 0.52, 0.0, 1.0);
    vec3 lighting = uDirLightColor * uDirLightIntensity * (0.28 + upLight * 0.56);
    lighting += mix(uHemiGroundColor, uHemiSkyColor, vHeightT) * (uHemiIntensity * 0.92);

    // Dynamic warm amber lighting near lanterns, pagoda & hero ability
    float warmProximity = 0.0;
    for (int i = 0; i < MAX_POINT_LIGHTS; i++) {
      if (i >= uPointLightCount) break;
      vec3 toLight = uPointLightPos[i] - vWorldPos;
      float dist = length(toLight);
      float maxDist = max(uPointLightDistance[i], 0.001);
      if (dist < maxDist) {
        float normDist = clamp(dist / maxDist, 0.0, 1.0);
        float falloff = pow(1.0 - normDist * normDist, 2.0);
        float atten = falloff / (1.0 + pow(dist, max(uPointLightDecay[i], 1.0)) * 0.16);
        lighting += uPointLightColor[i] * atten * (0.35 + vHeightT * 0.55);
        float warmth = smoothstep(0.0, 0.3, uPointLightColor[i].r - uPointLightColor[i].b * 0.8);
        warmProximity += atten * warmth;
      }
    }

    float tipMask = smoothstep(0.52, 1.0, vHeightT);
    vec3 coolRim = vec3(0.24, 0.56, 0.64) * tipMask * 0.095;
    vec3 warmRim = vec3(1.0, 0.64, 0.24) * clamp(warmProximity * 0.80, 0.0, 1.0) * tipMask * 0.30;

    // Grounded nocturnal value ceiling prevents neon mint-green blowout
    vec3 lit = min(albedo * lighting * rootAo * 0.96 + coolRim + warmRim, vec3(0.62));

    // Distance fade into dark void (#030508)
    float distFade = 1.0 - exp(-uFogDensity * uFogDensity * vViewDist * vViewDist * 1.25);
    vec3 finalCol = mix(lit, vec3(0.0005, 0.001, 0.0018), clamp(distFade, 0.0, 0.94));

    gl_FragColor = vec4(finalCol, 1.0);
  }
`;

const CHAR_CANOPY_VERT = /* glsl */ `
  attribute float aGlyphIdx;
  attribute float aSeed;

  uniform float uTime;
  uniform float uWindIntensity;
  uniform float uGlyphScale;
  uniform float uMaxDistance;

  varying vec2 vUv;
  varying float vGlyphIdx;
  varying float vLocalY;
  varying vec3 vWorldPos;
  varying vec3 vInstanceColor;
  varying float vViewDist;

  void main() {
    vUv = uv;
    vGlyphIdx = aGlyphIdx;

    vec3 instCol = vec3(1.0);
    vec3 centerWorld = vec3(0.0);
    float instScale = 1.0;
    float localY = 0.0;

    #ifdef USE_INSTANCING
      vec3 instPos = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
      localY = instPos.y;
      instScale = length(vec3(instanceMatrix[0][0], instanceMatrix[0][1], instanceMatrix[0][2]));

      float sway = sin(uTime * 1.15 + instPos.x * 0.55 + instPos.z * 0.45) * 0.075 * uWindIntensity;
      float flutter = cos(uTime * 2.55 + aSeed * 6.2831 + instPos.y * 0.85) * 0.038 * uWindIntensity;
      vec3 swayedLocal = instPos + vec3(sway + flutter, flutter * 0.30, sway * 0.50);
      centerWorld = (modelMatrix * vec4(swayedLocal, 1.0)).xyz;
    #else
      centerWorld = (modelMatrix * vec4(position, 1.0)).xyz;
    #endif

    float centerDist = length(cameraPosition - centerWorld);
    if (centerDist < 3.0 || centerDist > uMaxDistance) {
      vLocalY = localY;
      vWorldPos = centerWorld;
      vInstanceColor = instCol;
      vViewDist = centerDist;
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    #ifdef USE_INSTANCING_COLOR
      instCol = instanceColor;
    #endif

    vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    float nearFade = smoothstep(3.0, 5.4, centerDist);
    float sz = instScale * uGlyphScale * nearFade;
    vec3 worldPos = centerWorld + camRight * (position.x * sz) + camUp * (position.y * sz * 1.15);

    vLocalY = localY;
    vWorldPos = worldPos;
    vInstanceColor = instCol;
    vViewDist = centerDist;

    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
  }
`;

const CHAR_CANOPY_FRAG = /* glsl */ `
  precision highp float;

  #define MAX_POINT_LIGHTS ${MAX_SURFACE_POINT_LIGHTS}

  uniform sampler2D uFoliageAtlas;
  uniform float uAtlasCount;

  uniform sampler2D uSceneDepthTexture;
  uniform vec2 uCompositeResolution;
  uniform float uUseExternalDepth;

  uniform vec3 uBaseColor;
  uniform vec3 uTipColor;
  uniform float uMinHeightY;
  uniform float uHeightSpanY;

  uniform vec3 uDirLightDir;
  uniform vec3 uDirLightColor;
  uniform float uDirLightIntensity;

  uniform vec3 uHemiSkyColor;
  uniform vec3 uHemiGroundColor;
  uniform float uHemiIntensity;

  uniform int uPointLightCount;
  uniform vec3 uPointLightPos[MAX_POINT_LIGHTS];
  uniform vec3 uPointLightColor[MAX_POINT_LIGHTS];
  uniform float uPointLightDistance[MAX_POINT_LIGHTS];
  uniform float uPointLightDecay[MAX_POINT_LIGHTS];

  uniform float uFogDensity;

  varying vec2 vUv;
  varying float vGlyphIdx;
  varying float vLocalY;
  varying vec3 vWorldPos;
  varying vec3 vInstanceColor;
  varying float vViewDist;

  void main() {
    if (uUseExternalDepth > 0.5) {
      vec2 screenUv = gl_FragCoord.xy / max(uCompositeResolution, vec2(1.0));
      float sceneDepth = texture2D(uSceneDepthTexture, screenUv).r;
      if (gl_FragCoord.z > sceneDepth + 0.00022) discard;
    }

    vec2 safeUv = mix(vec2(0.05), vec2(0.95), vUv);
    float u = (floor(vGlyphIdx) + safeUv.x) / max(uAtlasCount, 1.0);
    float rawInk = texture2D(uFoliageAtlas, vec2(u, safeUv.y)).r;
    float glyphAlpha = smoothstep(0.36, 0.58, rawInk);
    if (glyphAlpha < 0.45) discard;

    float verticalT = clamp((vLocalY - uMinHeightY) / max(uHeightSpanY, 0.5), 0.0, 1.0);
    // Darker petrol underside blends naturally into the nocturnal forest silhouette
    vec3 deepPetrol = vec3(0.025, 0.09, 0.11);
    vec3 albedo = mix(deepPetrol, mix(uBaseColor, uTipColor, pow(verticalT, 1.15)), 0.25 + 0.75 * verticalT) * vInstanceColor;

    vec3 lighting = uDirLightColor * uDirLightIntensity * (0.30 + verticalT * 0.58);
    lighting += mix(uHemiGroundColor, uHemiSkyColor, verticalT) * (uHemiIntensity * 0.90);

    for (int i = 0; i < MAX_POINT_LIGHTS; i++) {
      if (i >= uPointLightCount) break;
      vec3 toLight = uPointLightPos[i] - vWorldPos;
      float dist = length(toLight);
      float maxDist = max(uPointLightDistance[i], 0.001);
      if (dist < maxDist) {
        float normDist = clamp(dist / maxDist, 0.0, 1.0);
        float falloff = pow(1.0 - normDist * normDist, 2.0);
        float atten = falloff / (1.0 + pow(dist, max(uPointLightDecay[i], 1.0)) * 0.16);
        lighting += uPointLightColor[i] * atten * 0.62;
      }
    }

    vec3 lit = min(albedo * lighting * 0.92 + vec3(0.12, 0.30, 0.34) * pow(verticalT, 1.4) * 0.14, vec3(0.64));
    float distFade = 1.0 - exp(-uFogDensity * uFogDensity * vViewDist * vViewDist * 0.95);
    vec3 finalCol = mix(lit, vec3(0.0005, 0.001, 0.0018), clamp(distFade, 0.0, 0.92));

    gl_FragColor = vec4(finalCol, 1.0);
  }
`;

// Pre-allocated scratch helpers (zero per-frame GC)
const _dummy = new THREE.Object3D();
const _tmpColor = new THREE.Color();

/**
 * Reusable Layer-2 3D Overlapping Character Grass Field (1 InstancedMesh draw call).
 * Renders 6,000–9,000 overlapping 3D `I` (or `I|i`, `I|/\`) characters that sway continuously
 * with wind waves and physically deflect around the player's world position.
 */
export class CharacterGrassField {
  public readonly mesh: THREE.InstancedMesh;

  private readonly lightRegistry: SceneLightRegistry;
  private readonly ownsAtlas: boolean;
  private readonly foliageAtlas: GlyphAtlasGenerator;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly placedCount: number;
  private overlapDensity = 1.0;
  private disposed = false;

  constructor(options: CharacterGrassFieldOptions) {
    this.lightRegistry = options.lightRegistry;
    this.ownsAtlas = !options.foliageAtlas;
    this.foliageAtlas = options.foliageAtlas ?? GlyphAtlasGenerator.createFoliageGlyphAtlas(4);

    // 3 overlapping 3D character cards per tuft -> 2,400 tufts = 7,200 overlapping 3D 'I's in 1 draw call!
    const targetCount = Math.min(options.grassCount ?? 2400, 3200);
    const areaRadius = options.areaRadius ?? 15.5;
    const rng = createSeededRng(options.seed ?? 7713);
    const noise2D = createNoise2D(createSeededRng((options.seed ?? 7713) + 19));

    this.geometry = createOverlappingCharacterTuftGeometry();

    this.material = new THREE.ShaderMaterial({
      vertexShader: CHAR_GRASS_VERT,
      fragmentShader: CHAR_GRASS_FRAG,
      side: THREE.DoubleSide,
      transparent: false,
      depthWrite: true,
      toneMapped: false,
      uniforms: {
        uFoliageAtlas: { value: this.foliageAtlas.screenTexture },
        uAtlasCount: { value: FOLIAGE_GLYPH_CHARS.length },
        uGlyphMode: { value: 0.0 },
        uSceneDepthTexture: { value: null },
        uCompositeResolution: { value: new THREE.Vector2(1, 1) },
        uUseExternalDepth: { value: 0.0 },
        uTime: { value: 0.0 },
        uWindIntensity: { value: 1.0 },
        uBladeScale: { value: 1.0 },
        uMaxDistance: { value: options.maxDrawDistance ?? 42.0 },
        uPlayerPos: { value: new THREE.Vector3(0, -100, 0) },
        uPlayerDeflectRadius: { value: 1.85 },
        uBaseColor: { value: new THREE.Color(options.baseColorHex ?? 0x0c221d) },
        uTipColor: { value: new THREE.Color(options.tipColorHex ?? 0x1d4d3e) },
        ...makeLightUniforms(this.lightRegistry),
      },
    });
    this.material.userData.usesSceneDepthOcclusion = true;

    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, targetCount);
    this.mesh.userData.isAsciiOverlayLayer = true;
    this.mesh.userData.skipNormalPass = true;
    this.mesh.frustumCulled = false;

    const bounds = options.areaBounds;
    let placed = 0;
    const maxAttempts = targetCount * 4;

    for (let attempt = 0; attempt < maxAttempts && placed < targetCount; attempt++) {
      let x: number;
      let z: number;
      if (bounds) {
        x = bounds.minX + rng() * (bounds.maxX - bounds.minX);
        z = bounds.minZ + rng() * (bounds.maxZ - bounds.minZ);
      } else {
        const angle = rng() * Math.PI * 2;
        const radial = Math.sqrt(rng()) * areaRadius;
        x = Math.cos(angle) * radial;
        z = Math.sin(angle) * radial;
      }

      if (options.isExcluded && options.isExcluded(x, z)) continue;

      const patchNoise = noise2D(x * 0.24, z * 0.24);
      if (patchNoise < -0.32 && rng() > 0.28) continue;

      const clumpSize = 2 + Math.floor(rng() * 3);
      for (let c = 0; c < clumpSize && placed < targetCount; c++) {
        const bx = x + (rng() - 0.5) * 0.36;
        const bz = z + (rng() - 0.5) * 0.36;
        if (
          bounds &&
          (bx < bounds.minX || bx > bounds.maxX || bz < bounds.minZ || bz > bounds.maxZ)
        ) {
          continue;
        }
        if (options.isExcluded && options.isExcluded(bx, bz)) continue;

        const heightScale = 0.62 + rng() * 0.78 + Math.max(0, patchNoise) * 0.28;
        const widthScale = 0.78 + rng() * 0.42;
        const by = options.getHeight ? options.getHeight(bx, bz) - 0.02 : 0;

        _dummy.position.set(bx, by, bz);
        _dummy.rotation.set(0, rng() * Math.PI * 2, 0);
        _dummy.scale.set(widthScale, heightScale, widthScale);
        _dummy.updateMatrix();
        this.mesh.setMatrixAt(placed, _dummy.matrix);

        const warmReed = noise2D(bx * 0.52 + 11, bz * 0.52 - 7) > 0.54;
        if (warmReed) {
          _tmpColor.setRGB(1.02 + rng() * 0.16, 0.94 + rng() * 0.14, 0.68 + rng() * 0.12);
        } else {
          const v = 0.74 + rng() * 0.34;
          _tmpColor.setRGB(v * 0.80, v * 1.02, v * 0.96);
        }
        this.mesh.setColorAt(placed, _tmpColor);
        placed++;
      }
    }

    this.placedCount = placed;
    this.mesh.count = placed;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.mesh.computeBoundingSphere();

    this.lightRegistry.applyToUniforms(this.material.uniforms);
  }

  public setGlyphMode(mode: GrassGlyphMode): void {
    this.material.uniforms.uGlyphMode.value = grassGlyphModeToInt(mode);
  }

  public setOverlapDensity(density: number): void {
    const clamped = Math.max(0.2, Math.min(1.5, density));
    this.overlapDensity = clamped;
    const countRatio = Math.min(1.0, clamped);
    this.mesh.count = Math.max(1, Math.round(this.placedCount * countRatio));
    const scaleBoost = clamped > 1.0 ? 1.0 + (clamped - 1.0) * 0.42 : 0.85 + clamped * 0.15;
    this.material.uniforms.uBladeScale.value = scaleBoost;
  }

  public getOverlapDensity(): number {
    return this.overlapDensity;
  }

  public setWindIntensity(intensity: number): void {
    this.material.uniforms.uWindIntensity.value = Math.max(0, Math.min(3.0, intensity));
  }

  public setPlayerPosition(x: number, y: number, z: number): void {
    (this.material.uniforms.uPlayerPos.value as THREE.Vector3).set(x, y, z);
  }

  public setWireframe(wireframe: boolean): void {
    this.material.wireframe = wireframe;
  }

  public update(_dt: number, elapsedTime: number): void {
    if (this.disposed) return;
    this.material.uniforms.uTime.value = elapsedTime;
    this.lightRegistry.applyToUniforms(this.material.uniforms);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.geometry.dispose();
    this.material.dispose();
    if (this.ownsAtlas) {
      this.foliageAtlas.dispose();
    }
  }
}

/**
 * Reusable Layer-2 3D Overlapping Canopy Character Cloud (1 InstancedMesh draw call).
 * Renders pine foliage pads as dense overlapping organic characters (`^`, `*`, `v`, `~`, `i`, `+`)
 * with vertical moonlit cyan gradient, wind sway, and exact 3D depth occlusion.
 */
export class CharacterCanopyCloud {
  public readonly mesh: THREE.InstancedMesh;

  private readonly lightRegistry: SceneLightRegistry;
  private readonly ownsAtlas: boolean;
  private readonly foliageAtlas: GlyphAtlasGenerator;
  private readonly geometry: THREE.PlaneGeometry;
  private readonly material: THREE.ShaderMaterial;
  private disposed = false;

  constructor(options: CharacterCanopyCloudOptions) {
    this.lightRegistry = options.lightRegistry;
    this.ownsAtlas = !options.foliageAtlas;
    this.foliageAtlas = options.foliageAtlas ?? GlyphAtlasGenerator.createFoliageGlyphAtlas(4);

    const rng = createSeededRng(options.seed ?? 3319);
    const count = Math.max(1, options.count);
    const pads = options.pads;

    // Indices inside FOLIAGE_GLYPH_CHARS ('I|i/\^*v~+:'') for organic foliage silhouettes
    const canopyGlyphIndices = [5, 6, 7, 8, 2, 9]; // ^, *, v, ~, i, +

    this.geometry = new THREE.PlaneGeometry(1, 1);
    const glyphAttr = new Float32Array(count);
    const seedAttr = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      glyphAttr[i] = canopyGlyphIndices[Math.floor(rng() * canopyGlyphIndices.length)];
      seedAttr[i] = rng();
    }
    this.geometry.setAttribute('aGlyphIdx', new THREE.InstancedBufferAttribute(glyphAttr, 1));
    this.geometry.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seedAttr, 1));

    this.material = new THREE.ShaderMaterial({
      vertexShader: CHAR_CANOPY_VERT,
      fragmentShader: CHAR_CANOPY_FRAG,
      side: THREE.DoubleSide,
      transparent: false,
      depthWrite: true,
      toneMapped: false,
      uniforms: {
        uFoliageAtlas: { value: this.foliageAtlas.screenTexture },
        uAtlasCount: { value: FOLIAGE_GLYPH_CHARS.length },
        uSceneDepthTexture: { value: null },
        uCompositeResolution: { value: new THREE.Vector2(1, 1) },
        uUseExternalDepth: { value: 0.0 },
        uTime: { value: 0.0 },
        uWindIntensity: { value: 0.85 },
        uGlyphScale: { value: options.glyphScale ?? 0.30 },
        uMaxDistance: { value: options.maxDrawDistance ?? 90.0 },
        uBaseColor: { value: new THREE.Color(options.baseColorHex ?? 0x13393a) },
        uTipColor: { value: new THREE.Color(options.tipColorHex ?? 0x4b878a) },
        uMinHeightY: { value: options.minHeightY ?? 2.6 },
        uHeightSpanY: { value: options.heightSpanY ?? 2.8 },
        ...makeLightUniforms(this.lightRegistry),
      },
    });
    this.material.userData.usesSceneDepthOcclusion = true;

    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, count);
    this.mesh.userData.isAsciiOverlayLayer = true;
    this.mesh.userData.skipNormalPass = true;
    this.mesh.frustumCulled = false;

    const minY = options.minHeightY ?? 2.6;
    const spanY = Math.max(0.5, options.heightSpanY ?? 2.8);

    for (let i = 0; i < count; i++) {
      const pad = pads[i % pads.length];
      const u = rng() * Math.PI * 2;
      const r = Math.sqrt(rng());
      const px = pad.x + Math.cos(u) * r * pad.rx;
      const py = pad.y + (rng() - 0.45) * pad.ry * (1.18 - r * 0.42);
      const pz = pad.z + Math.sin(u) * r * pad.rz;

      const s = 0.72 + rng() * 0.68;
      _dummy.position.set(px, py, pz);
      _dummy.rotation.set(0, 0, 0);
      _dummy.scale.set(s, s, s);
      _dummy.updateMatrix();
      this.mesh.setMatrixAt(i, _dummy.matrix);

      const heightGlow = THREE.MathUtils.clamp((py - minY) / spanY, 0, 1);
      const shade = 0.62 + heightGlow * 0.56 + (rng() - 0.5) * 0.16;
      _tmpColor.setRGB(shade * 0.82, shade * 1.06, shade * 1.08);
      this.mesh.setColorAt(i, _tmpColor);
    }

    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.mesh.computeBoundingSphere();
    this.lightRegistry.applyToUniforms(this.material.uniforms);
  }

  public setVisible(visible: boolean): void {
    this.mesh.visible = visible;
  }

  public setWindIntensity(intensity: number): void {
    this.material.uniforms.uWindIntensity.value = Math.max(0, Math.min(3.0, intensity)) * 0.85;
  }

  public setWireframe(wireframe: boolean): void {
    this.material.wireframe = wireframe;
  }

  public update(_dt: number, elapsedTime: number): void {
    if (this.disposed) return;
    this.material.uniforms.uTime.value = elapsedTime;
    this.lightRegistry.applyToUniforms(this.material.uniforms);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.geometry.dispose();
    this.material.dispose();
    if (this.ownsAtlas) {
      this.foliageAtlas.dispose();
    }
  }
}

/**
 * Layer-2 3D Character Foliage System for the Shrine Courtyard:
 * - 1 draw call of 6,000–7,800 overlapping 3D `I` grass characters with wind + player deflection.
 * - 1 draw call of merged Hero Pine twisted bark trunk + 4 reaching branches (Layer 1).
 * - 1 draw call of 580 overlapping 3D pine canopy characters (`^`, `*`, `v`, `~`, `i`, `+`).
 */
export class OrganicFoliageSystem {
  public readonly group = new THREE.Group();
  public readonly grassField: CharacterGrassField;
  public readonly grassMesh: THREE.InstancedMesh;
  public readonly canopyCloud: CharacterCanopyCloud;
  public readonly heroTreeGroup = new THREE.Group();

  private readonly ownsAtlas: boolean;
  private readonly foliageAtlas: GlyphAtlasGenerator;
  private readonly barkMaterial: THREE.MeshStandardMaterial;
  private readonly barkGeometry: THREE.BufferGeometry;
  private windIntensity = 1.0;
  private disposed = false;

  constructor(options: OrganicFoliageOptions) {
    this.ownsAtlas = !options.foliageAtlas;
    this.foliageAtlas = options.foliageAtlas ?? GlyphAtlasGenerator.createFoliageGlyphAtlas(4);

    // 1. Overlapping 3D Character Grass Field (1 draw call)
    this.grassField = new CharacterGrassField({
      lightRegistry: options.lightRegistry,
      foliageAtlas: this.foliageAtlas,
      grassCount: options.grassCount ?? 2400,
      seed: options.seed ?? 7713,
      areaRadius: options.areaRadius ?? 15.5,
      isExcluded: options.isExcluded,
    });
    this.grassMesh = this.grassField.mesh;
    this.group.add(this.grassMesh);

    // 2. Hero Pine Tree: Merged Bark Mesh (1 draw call, Layer 1) + 3D Character Canopy (1 draw call, Layer 2)
    this.barkMaterial = new THREE.MeshStandardMaterial({
      color: 0x261f1e,
      roughness: 0.88,
      metalness: 0.06,
    });

    const treePos = options.treePosition ?? new THREE.Vector3(-6.2, 0, -1.2);
    this.heroTreeGroup.position.copy(treePos);

    const branchSpecs: Array<{ points: THREE.Vector3[]; radius: number }> = [
      {
        radius: 0.28,
        points: [
          new THREE.Vector3(0, 0, 0),
          new THREE.Vector3(0.35, 1.15, -0.18),
          new THREE.Vector3(0.95, 2.35, 0.25),
          new THREE.Vector3(0.55, 3.65, 0.12),
          new THREE.Vector3(0.85, 4.75, -0.15),
        ],
      },
      {
        radius: 0.15,
        points: [
          new THREE.Vector3(0.72, 2.1, 0.16),
          new THREE.Vector3(1.85, 2.65, 0.78),
          new THREE.Vector3(2.85, 2.95, 1.05),
        ],
      },
      {
        radius: 0.14,
        points: [
          new THREE.Vector3(0.65, 2.8, 0.2),
          new THREE.Vector3(-0.65, 3.35, 0.85),
          new THREE.Vector3(-1.65, 3.55, 1.15),
        ],
      },
      {
        radius: 0.12,
        points: [
          new THREE.Vector3(0.6, 3.45, 0.08),
          new THREE.Vector3(1.65, 4.05, -0.82),
          new THREE.Vector3(2.35, 4.25, -1.25),
        ],
      },
      {
        radius: 0.11,
        points: [
          new THREE.Vector3(0.75, 4.15, -0.05),
          new THREE.Vector3(-0.35, 4.75, -0.75),
          new THREE.Vector3(-1.15, 4.95, -0.95),
        ],
      },
    ];

    const rawTubes: THREE.BufferGeometry[] = branchSpecs.map((spec) => {
      const curve = new THREE.CatmullRomCurve3(spec.points);
      const tube = new THREE.TubeGeometry(curve, 14, spec.radius, 7, false);
      return tube.index ? tube.toNonIndexed() : tube;
    });
    const mergedBark = mergeGeometries(rawTubes, false);
    for (const t of rawTubes) t.dispose();
    if (!mergedBark) {
      throw new Error('OrganicFoliageSystem: failed to merge Hero Pine bark geometries.');
    }
    this.barkGeometry = mergedBark;
    const barkMesh = new THREE.Mesh(this.barkGeometry, this.barkMaterial);
    this.heroTreeGroup.add(barkMesh);

    const padCenters: CanopyPadSpec[] = [
      { x: 0.85, y: 4.95, z: -0.15, rx: 1.55, ry: 0.56, rz: 1.4 },
      { x: 2.65, y: 3.18, z: 1.05, rx: 1.60, ry: 0.48, rz: 1.32 },
      { x: -1.55, y: 3.72, z: 1.15, rx: 1.48, ry: 0.50, rz: 1.32 },
      { x: 2.15, y: 4.38, z: -1.15, rx: 1.38, ry: 0.48, rz: 1.22 },
      { x: -1.05, y: 5.08, z: -0.9, rx: 1.28, ry: 0.46, rz: 1.18 },
      { x: 0.45, y: 3.92, z: 0.75, rx: 1.22, ry: 0.46, rz: 1.15 },
      { x: -0.25, y: 4.38, z: -0.1, rx: 1.32, ry: 0.50, rz: 1.22 },
    ];

    this.canopyCloud = new CharacterCanopyCloud({
      lightRegistry: options.lightRegistry,
      foliageAtlas: this.foliageAtlas,
      pads: padCenters,
      count: 460,
      seed: (options.seed ?? 7713) + 101,
      minHeightY: 2.6,
      heightSpanY: 2.8,
      glyphScale: 0.30,
    });
    this.heroTreeGroup.add(this.canopyCloud.mesh);

    this.group.add(this.heroTreeGroup);
  }

  public setGrassGlyphMode(mode: GrassGlyphMode): void {
    this.grassField.setGlyphMode(mode);
  }

  public setGrassOverlapDensity(density: number): void {
    this.grassField.setOverlapDensity(density);
  }

  public setFoliageOverlapEnabled(enabled: boolean): void {
    this.canopyCloud.setVisible(enabled);
  }

  public setPlayerPosition(x: number, y: number, z: number): void {
    this.grassField.setPlayerPosition(x, y, z);
  }

  public setWindIntensity(intensity: number): void {
    const clamped = Math.max(0, Math.min(3.0, intensity));
    this.windIntensity = clamped;
    this.grassField.setWindIntensity(clamped);
    this.canopyCloud.setWindIntensity(clamped);
  }

  public setWireframe(wireframe: boolean): void {
    this.grassField.setWireframe(wireframe);
    this.canopyCloud.setWireframe(wireframe);
    this.barkMaterial.wireframe = wireframe;
  }

  public update(dt: number, elapsedTime: number): void {
    if (this.disposed) return;
    this.grassField.update(dt, elapsedTime);
    this.canopyCloud.update(dt, elapsedTime);
    this.heroTreeGroup.rotation.z = Math.sin(elapsedTime * 0.95) * 0.014 * this.windIntensity;
    this.heroTreeGroup.rotation.x = Math.cos(elapsedTime * 0.72) * 0.009 * this.windIntensity;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.grassField.dispose();
    this.canopyCloud.dispose();
    this.barkGeometry.dispose();
    this.barkMaterial.dispose();
    if (this.ownsAtlas) {
      this.foliageAtlas.dispose();
    }
    this.group.clear();
  }
}
