import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createNoise2D } from 'simplex-noise';
import { AsciiSurfaceMaterial, MAX_SURFACE_POINT_LIGHTS, SceneLightRegistry } from './AsciiSurfaceMaterial';
import { GlyphAtlasGenerator } from './GlyphAtlasGenerator';
import { ProceduralPbrTextureSet } from './ProceduralTextureLibrary';
import { FOLIAGE_GLYPH_CHARS, GrassGlyphMode, SURFACE_BARK_RAMP, wrapToroidalCoord } from './asciiMath';
export { wrapToroidalCoord };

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
  /** Optional [0..1] organic clustering bias near stone edges, pagoda base, and pond shore. */
  clusterBias?: (x: number, z: number) => number;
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
  barkAtlas?: GlyphAtlasGenerator;
  barkTextures?: ProceduralPbrTextureSet;
  grassCount?: number;
  seed?: number;
  areaRadius?: number;
  treePosition?: THREE.Vector3;
  isExcluded?: (x: number, z: number) => boolean;
  clusterBias?: (x: number, z: number) => number;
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
    uFakeShadowMap: { value: lightRegistry.fakeShadowTexture },
    uFakeShadowCenter: { value: lightRegistry.fakeShadowCenter.clone() },
    uFakeShadowExtent: { value: lightRegistry.fakeShadowExtent },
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
    { ox: 0.0, oz: 0.0, width: 0.084, height: 0.68, subSeed: 0.0 },
    { ox: -0.15, oz: 0.105, width: 0.076, height: 0.58, subSeed: 1.0 },
    { ox: 0.145, oz: -0.098, width: 0.074, height: 0.52, subSeed: 2.0 },
    { ox: -0.074, oz: -0.142, width: 0.080, height: 0.62, subSeed: 3.0 },
    { ox: 0.096, oz: 0.138, width: 0.072, height: 0.50, subSeed: 4.0 },
    { ox: -0.175, oz: -0.042, width: 0.074, height: 0.46, subSeed: 5.0 },
    { ox: 0.178, oz: 0.048, width: 0.078, height: 0.56, subSeed: 6.0 },
    { ox: 0.024, oz: -0.165, width: 0.070, height: 0.44, subSeed: 7.0 },
    // Low clover & fern basal rosette blades for rich ground cover
    { ox: -0.115, oz: 0.165, width: 0.096, height: 0.34, subSeed: 8.0 },
    { ox: 0.125, oz: -0.162, width: 0.094, height: 0.36, subSeed: 9.0 },
    // Tall slender meadow wildflower stem
    { ox: 0.035, oz: 0.068, width: 0.086, height: 0.78, subSeed: 10.0 },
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
  uniform vec2 uPlayerVelXZ;
  uniform float uPlayerDeflectRadius;
  uniform float uCarpetFadeRadius;

  varying vec2 vUv;
  varying float vHeightT;
  varying float vSeed;
  varying float vMacroPatch;
  varying vec3 vWorldPos;
  varying vec3 vInstanceColor;
  varying float vViewDist;

  float hash21(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  float valueNoise2D(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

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
      vMacroPatch = 0.5;
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    #ifdef USE_INSTANCING_COLOR
      instCol = instanceColor;
    #endif

    vSeed = fract(tuftSeed + aCardParams.z * 0.371);

    // Deterministic 2-scale biome macro noise in world XZ
    float n1 = valueNoise2D(worldBase.xz * 0.11);
    float n2 = valueNoise2D(worldBase.xz * 0.29 + vec2(17.3, -9.1));
    float macroPatch = clamp(n1 * 0.68 + n2 * 0.32, 0.0, 1.0);
    vMacroPatch = macroPatch;

    // Cylindrical Y-axis billboard right vector so every character stays upright and legible from any angle
    vec3 camRightXZ = vec3(viewMatrix[0][0], 0.0, viewMatrix[2][0]);
    float rightLen = length(camRightXZ);
    camRightXZ = rightLen > 0.001 ? (camRightXZ / rightLen) : vec3(1.0, 0.0, 0.0);

    // Subtle distance shrink near culling horizon so grass fades smoothly without popping,
    // paired with orthographic width stability so hairline 'I|i' glyphs stay crisp everywhere on screen
    bool isOrtho = projectionMatrix[3][3] > 0.5;
    float distScale = isOrtho
      ? (1.0 - smoothstep(uMaxDistance * 0.85, uMaxDistance, baseDist) * 0.45)
      : (1.0 - smoothstep(uMaxDistance * 0.72, uMaxDistance, baseDist) * 0.65);
    float isoWidthBoost = isOrtho
      ? 1.24
      : (1.0 + smoothstep(9.0, 34.0, baseDist) * 0.95);
    float w = aCardParams.x * tuftScaleX * uBladeScale * distScale * isoWidthBoost;
    float h = aCardParams.y * tuftScaleY * mix(0.92, 1.14, clamp(uBladeScale - 0.5, 0.0, 1.0)) * distScale;

    // Continuous 2-frequency wind sway + per-card flutter phase
    float bend = vHeightT * vHeightT;
    float subPhase = aCardParams.z * 1.45 + tuftSeed * 6.2831;
    float waveA = sin(uTime * 1.85 + worldBase.x * 0.42 + worldBase.z * 0.36);
    float waveB = cos(uTime * 3.25 + worldBase.x * 0.88 - worldBase.z * 0.68 + subPhase) * 0.38;
    float flutter = sin(uTime * 5.6 + subPhase * 1.7) * 0.12;
    float sway = (waveA + waveB + flutter) * 0.19 * uWindIntensity * bend;

    // Slight natural fan tilt per sub-card so overlapping dense blades visibly layer into a continuous carpet
    float fanLean = (aCardParams.z - 5.0) * 0.032 * vHeightT;

    // Organic perimeter feather (eliminates circular cookie-cutter edge) + natural clearings
    vec2 away = worldBase.xz - uPlayerPos.xz;
    float distPlayer = length(away);
    float clearingFactor = mix(0.25, 1.0, smoothstep(0.18, 0.32, macroPatch));
    float carpetFade = clearingFactor;
    if (uCarpetFadeRadius > 0.5) {
      float edgeWarp = (n1 - 0.5) * (uCarpetFadeRadius * 0.34) + (n2 - 0.5) * (uCarpetFadeRadius * 0.16);
      float warpedDist = max(0.0, distPlayer + edgeWarp);
      carpetFade = (1.0 - smoothstep(uCarpetFadeRadius * 0.56, uCarpetFadeRadius, warpedDist)) * clearingFactor;
      if (carpetFade <= 0.01) {
        vViewDist = baseDist;
        vWorldPos = worldBase;
        vInstanceColor = instCol;
        vSeed = 0.0;
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        return;
      }
    }
    w *= (0.45 + 0.55 * carpetFade);
    h *= mix(0.68, 1.32, macroPatch) * carpetFade;

    // Gentle directional opening around player (eliminates radial crater under feet)
    float deflectRadius = clamp(uPlayerDeflectRadius, 0.55, 1.35);
    float deflectT = 1.0 - smoothstep(0.16, deflectRadius, distPlayer);
    vec2 radialDir = distPlayer > 0.001 ? (away / distPlayer) : vec2(1.0, 0.0);
    float velLen = length(uPlayerVelXZ);
    vec2 velDir = velLen > 0.08 ? (uPlayerVelXZ / velLen) : radialDir;
    vec2 deflectDir = normalize(mix(radialDir, velDir, clamp(velLen * 0.18, 0.0, 0.62)));
    float smoothDeflect = deflectT * deflectT * (3.0 - 2.0 * deflectT);
    float deflectAmt = smoothDeflect * 0.34 * bend;

    vec3 worldPos = worldBase;
    worldPos += camRightXZ * (aCardCorner.x * w + fanLean);
    worldPos.x += sway + deflectDir.x * deflectAmt;
    worldPos.z += sway * 0.58 + deflectDir.y * deflectAmt;
    worldPos.y += vHeightT * h - (abs(sway) * 0.14 + deflectAmt * 0.16);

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

  uniform sampler2D uFakeShadowMap;
  uniform vec2 uFakeShadowCenter;
  uniform float uFakeShadowExtent;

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
  varying float vMacroPatch;
  varying vec3 vWorldPos;
  varying vec3 vInstanceColor;
  varying float vViewDist;

  float sampleFakeShadow(vec2 worldXZ) {
    vec2 rel = (worldXZ - uFakeShadowCenter) / max(uFakeShadowExtent, 0.001);
    vec2 suv = rel + 0.5;
    float edgeDist = max(abs(rel.x), abs(rel.y));
    float borderMask = 1.0 - smoothstep(0.42, 0.50, edgeDist);
    if (borderMask <= 0.001) return 1.0;
    float s = texture2D(uFakeShadowMap, clamp(suv, vec2(0.004), vec2(0.996))).r;
    return mix(1.0, s, borderMask);
  }

  void main() {
    // Exact Layer-2 3D occlusion against Layer-1 structural geometry depth buffer
    if (uUseExternalDepth > 0.5) {
      vec2 screenUv = gl_FragCoord.xy / max(uCompositeResolution, vec2(1.0));
      float sceneDepth = texture2D(uSceneDepthTexture, screenUv).r;
      if (gl_FragCoord.z > sceneDepth + 0.00018) discard;
    }

    // Select character index in FOLIAGE_GLYPH_CHARS ('I|i/\\^*v~+:'')
    float glyphIdx = 0.0; // 'I'
    if (uGlyphMode > 0.5 && uGlyphMode < 1.5) {
      // 'I', '|', 'i'
      glyphIdx = vSeed < 0.52 ? 0.0 : (vSeed < 0.78 ? 1.0 : 2.0);
    } else if (uGlyphMode >= 1.5) {
      // 'I', '|', '/', '\\'
      glyphIdx = vSeed < 0.42 ? 0.0 : (vSeed < 0.66 ? 1.0 : (vSeed < 0.84 ? 3.0 : 4.0));
    }

    // Lush basal clover & wildflower clustering driven by deterministic seed + world macro patches
    float patchHue = fract(vSeed * 41.3 + vMacroPatch * 3.17);
    bool isClover = (vSeed > 0.68 && vSeed <= 0.83 && vMacroPatch > 0.34);
    bool isFlower = (vSeed > 0.83 && vMacroPatch > 0.38);
    if (isClover) {
      glyphIdx = fract(vSeed * 19.0) < 0.55 ? 5.0 : 8.0; // '^' fern tip & '~' clover leaf
    }
    if (isFlower) {
      float fg = fract(vSeed * 37.0);
      glyphIdx = fg < 0.42 ? 6.0 : (fg < 0.76 ? 9.0 : 7.0); // '*', '+', 'v' blossoms
    }

    vec2 safeUv = mix(vec2(0.05), vec2(0.95), vUv);
    float u = (glyphIdx + safeUv.x) / max(uAtlasCount, 1.0);
    float rawInk = texture2D(uFoliageAtlas, vec2(u, safeUv.y)).r;
    float fw = clamp(length(fwidth(safeUv)) * 0.65, 0.0, 0.12);
    float glyphAlpha = smoothstep(0.20 - fw, 0.46 + fw, rawInk);
    if (glyphAlpha < 0.24) discard;

    // Rich botanical biome variation + clover emerald + vibrant wildflower blossoms
    vec3 patchTint = mix(vec3(0.74, 0.96, 0.78), vec3(1.16, 1.12, 0.82), vMacroPatch);
    vec3 albedo = mix(uBaseColor, uTipColor, pow(vHeightT, 0.76)) * vInstanceColor * patchTint;
    if (isClover) {
      albedo = mix(albedo, albedo * vec3(0.84, 1.24, 0.92), 0.65);
    }
    if (isFlower) {
      vec3 flowerCol = vec3(0.95, 0.52, 0.68); // Sakura pink
      if (patchHue > 0.80) {
        flowerCol = vec3(0.98, 0.78, 0.26); // Golden yamabuki marigold
      } else if (patchHue > 0.58) {
        flowerCol = vec3(0.50, 0.76, 0.98); // Bellflower azure
      } else if (patchHue > 0.36) {
        flowerCol = vec3(0.96, 0.36, 0.32); // Spider-lily crimson
      } else if (patchHue > 0.18) {
        flowerCol = vec3(0.92, 0.96, 0.88); // Moonlit ivory blossom
      }
      albedo = mix(albedo, flowerCol, smoothstep(0.46, 0.88, vHeightT));
    }
    float rootAo = mix(0.14, 1.0, vHeightT * vHeightT);

    float fakeShadow = sampleFakeShadow(vWorldPos.xz);
    float shadowMul = mix(0.24, 1.0, fakeShadow);

    vec3 Ldir = normalize(uDirLightDir);
    float upLight = clamp(0.45 + Ldir.y * 0.52, 0.0, 1.0);
    vec3 envLighting = uDirLightColor * uDirLightIntensity * (0.36 + upLight * 0.68);
    envLighting += mix(uHemiGroundColor, uHemiSkyColor, vHeightT) * (uHemiIntensity * 1.08);
    vec3 lighting = envLighting * shadowMul;

    // Dynamic reaction to SceneLightRegistry point lights (lanterns, Will-o'-the-Wisp, katana glow, spells)
    vec3 pointTipGlow = vec3(0.0);
    for (int i = 0; i < MAX_POINT_LIGHTS; i++) {
      if (i >= uPointLightCount) break;
      vec3 toLight = uPointLightPos[i] - vWorldPos;
      float dist = length(toLight);
      float maxDist = max(uPointLightDistance[i], 0.001);
      if (dist < maxDist) {
        float normDist = clamp(dist / maxDist, 0.0, 1.0);
        float falloff = pow(1.0 - normDist * normDist, 2.0);
        float atten = falloff / (1.0 + pow(dist, max(uPointLightDecay[i], 1.0)) * 0.14);
        vec3 pCol = uPointLightColor[i];
        float pLum = dot(pCol, vec3(0.28, 0.58, 0.14));
        vec3 grassLightCol = mix(pCol, vec3(pLum * 0.92, pLum * 1.05, pLum * 0.72), 0.55);
        lighting += grassLightCol * atten * (0.44 + vHeightT * 0.60);
        float nearLight = 1.0 - smoothstep(0.55, maxDist * 0.62, dist);
        pointTipGlow += grassLightCol * atten * nearLight * 0.18;
      }
    }

    float tipMask = smoothstep(0.42, 1.0, vHeightT);
    vec3 coolRim = vec3(0.14, 0.18, 0.10) * tipMask * 0.07 * shadowMul;
    vec3 petalEmissive = isFlower ? albedo * smoothstep(0.56, 0.96, vHeightT) * 0.22 : vec3(0.0);
    vec3 linearLit = max(albedo * lighting * rootAo + coolRim + pointTipGlow * tipMask + petalEmissive, vec3(0.0));
    // Strict linear output keeping protagonist focal hierarchy while letting wildflowers sparkle
    vec3 capVec = isFlower ? vec3(0.82) : vec3(0.52);
    vec3 lit = min(linearLit, capVec);

    // Distance fade into calibrated atmospheric fog
    float distFade = 1.0 - exp(-uFogDensity * uFogDensity * vViewDist * vViewDist * 1.05);
    vec3 finalCol = mix(lit, uFogColor, clamp(distFade, 0.0, 0.94));

    gl_FragColor = vec4(finalCol, 1.0);
  }
`;

const CHAR_CANOPY_VERT = /* glsl */ `
  attribute float aGlyphIdx;
  attribute float aSeed;
  attribute float aCanopyAO;

  uniform float uTime;
  uniform float uWindIntensity;
  uniform float uGlyphScale;
  uniform float uMaxDistance;

  varying vec2 vUv;
  varying float vGlyphIdx;
  varying float vLocalY;
  varying float vCanopyAO;
  varying vec3 vWorldPos;
  varying vec3 vInstanceColor;
  varying float vViewDist;

  void main() {
    vUv = uv;
    vGlyphIdx = aGlyphIdx;
    vCanopyAO = aCanopyAO;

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
    if (centerDist < 2.8 || centerDist > uMaxDistance) {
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
    float nearFade = smoothstep(2.6, 5.2, centerDist);
    float sz = min(instScale * uGlyphScale * nearFade, centerDist * 0.055);
    vec3 worldPos = centerWorld + camRight * (position.x * sz) + camUp * (position.y * sz * 1.14);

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

  uniform vec3 uFogColor;
  uniform float uFogDensity;
  uniform float uCameraFadeEnabled;
  uniform vec3 uPlayerWorldPos;
  uniform float uFadeRadius;

  varying vec2 vUv;
  varying float vGlyphIdx;
  varying float vLocalY;
  varying float vCanopyAO;
  varying vec3 vWorldPos;
  varying vec3 vInstanceColor;
  varying float vViewDist;

  float canopyBayer4x4(vec2 cell) {
    vec2 c = mod(floor(cell), 4.0);
    int idx = int(c.y) * 4 + int(c.x);
    if (idx == 0)  return  0.0 / 16.0;
    if (idx == 1)  return  8.0 / 16.0;
    if (idx == 2)  return  2.0 / 16.0;
    if (idx == 3)  return 10.0 / 16.0;
    if (idx == 4)  return 12.0 / 16.0;
    if (idx == 5)  return  4.0 / 16.0;
    if (idx == 6)  return 14.0 / 16.0;
    if (idx == 7)  return  6.0 / 16.0;
    if (idx == 8)  return  3.0 / 16.0;
    if (idx == 9)  return 11.0 / 16.0;
    if (idx == 10) return  1.0 / 16.0;
    if (idx == 11) return  9.0 / 16.0;
    if (idx == 12) return 15.0 / 16.0;
    if (idx == 13) return  7.0 / 16.0;
    if (idx == 14) return 13.0 / 16.0;
    return 5.0 / 16.0;
  }

  void main() {
    if (uCameraFadeEnabled > 0.5) {
      vec3 focusPos = uPlayerWorldPos + vec3(0.0, 1.2, 0.0);
      vec3 seg = focusPos - cameraPosition;
      float segLenSq = max(dot(seg, seg), 1e-4);
      float t = dot(vWorldPos - cameraPosition, seg) / segLenSq;
      if (t > 0.08 && t < 0.94) {
        vec3 closestPt = cameraPosition + seg * t;
        float perpDist = length(vWorldPos - closestPt);
        float radius = max(uFadeRadius, 0.05);
        if (perpDist < radius) {
          float fadeAmount = 1.0 - smoothstep(radius * 0.28, radius, perpDist);
          float segMask = smoothstep(0.08, 0.16, t) * (1.0 - smoothstep(0.86, 0.94, t));
          if (fadeAmount * segMask > canopyBayer4x4(gl_FragCoord.xy)) discard;
        }
      }
    }

    if (uUseExternalDepth > 0.5) {
      vec2 screenUv = gl_FragCoord.xy / max(uCompositeResolution, vec2(1.0));
      float sceneDepth = texture2D(uSceneDepthTexture, screenUv).r;
      if (gl_FragCoord.z > sceneDepth + 0.00022) discard;
    }

    vec2 safeUv = mix(vec2(0.05), vec2(0.95), vUv);
    float u = (floor(vGlyphIdx) + safeUv.x) / max(uAtlasCount, 1.0);
    float rawInk = texture2D(uFoliageAtlas, vec2(u, safeUv.y)).r;
    float fw = clamp(length(fwidth(safeUv)) * 0.60, 0.0, 0.12);
    float glyphAlpha = smoothstep(0.23 - fw, 0.46 + fw, rawInk);
    if (glyphAlpha < 0.26) discard;

    float verticalT = clamp((vLocalY - uMinHeightY) / max(uHeightSpanY, 0.5), 0.0, 1.0);
    float crownLight = clamp(verticalT * 0.56 + vCanopyAO * 0.56 - 0.08, 0.0, 1.0);
    // Deep nocturnal petrol inner core -> dark pine midtone -> crisp moonlit cyan-silver outer tips
    vec3 deepCore = vec3(0.022, 0.058, 0.068);
    vec3 midCrown = mix(uBaseColor, uTipColor, pow(crownLight, 1.15));
    vec3 albedo = mix(deepCore, midCrown, 0.22 + 0.78 * crownLight) * vInstanceColor;

    float aoShade = mix(0.28, 1.08, vCanopyAO);
    vec3 lighting = uDirLightColor * uDirLightIntensity * (0.24 + crownLight * 0.74) * aoShade;
    lighting += mix(uHemiGroundColor, uHemiSkyColor, crownLight) * (uHemiIntensity * (0.62 + 0.42 * vCanopyAO));

    for (int i = 0; i < MAX_POINT_LIGHTS; i++) {
      if (i >= uPointLightCount) break;
      vec3 toLight = uPointLightPos[i] - vWorldPos;
      float dist = length(toLight);
      float maxDist = max(uPointLightDistance[i], 0.001);
      if (dist < maxDist) {
        float normDist = clamp(dist / maxDist, 0.0, 1.0);
        float falloff = pow(1.0 - normDist * normDist, 2.0);
        float atten = falloff / (1.0 + pow(dist, max(uPointLightDecay[i], 1.0)) * 0.16);
        lighting += uPointLightColor[i] * atten * (0.34 + 0.40 * vCanopyAO);
      }
    }

    vec3 moonRim = vec3(0.32, 0.50, 0.46) * pow(crownLight, 1.65) * 0.18;
    vec3 lit = min(albedo * lighting * 1.02 + moonRim, vec3(0.68));
    float distFade = 1.0 - exp(-uFogDensity * uFogDensity * vViewDist * vViewDist * 0.95);
    vec3 finalCol = mix(lit, uFogColor, clamp(distFade, 0.0, 0.92));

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

    // 11 overlapping 3D botanical & wildflower cards per tuft -> dense map-wide meadow carpet in 1 draw call
    const targetCount = Math.min(options.grassCount ?? 10400, 22000);
    const areaRadius = options.areaRadius ?? 32.0;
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
        uGlyphMode: { value: 1.0 },
        uSceneDepthTexture: { value: null },
        uCompositeResolution: { value: new THREE.Vector2(1, 1) },
        uUseExternalDepth: { value: 0.0 },
        uTime: { value: 0.0 },
        uWindIntensity: { value: 1.0 },
        uBladeScale: { value: 1.08 },
        uMaxDistance: { value: options.maxDrawDistance ?? 155.0 },
        uPlayerPos: { value: new THREE.Vector3(0, -100, 0) },
        uPlayerVelXZ: { value: new THREE.Vector2(0, 0) },
        uPlayerDeflectRadius: { value: 1.15 },
        uCarpetFadeRadius: { value: 0.0 },
        uBaseColor: { value: new THREE.Color(options.baseColorHex ?? 0x1a2d16) },
        uTipColor: { value: new THREE.Color(options.tipColorHex ?? 0x769452) },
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
    const maxAttempts = targetCount * 6;

    for (let attempt = 0; attempt < maxAttempts && placed < targetCount; attempt++) {
      let x: number;
      let z: number;
      if (bounds) {
        x = bounds.minX + rng() * (bounds.maxX - bounds.minX);
        z = bounds.minZ + rng() * (bounds.maxZ - bounds.minZ);
      } else {
        const angle = rng() * Math.PI * 2;
        const radial = Math.pow(rng(), 0.62) * areaRadius;
        x = Math.cos(angle) * radial;
        z = Math.sin(angle) * radial;
      }

      if (options.isExcluded && options.isExcluded(x, z)) continue;

      const bias = options.clusterBias ? THREE.MathUtils.clamp(options.clusterBias(x, z), 0, 1) : 0.48;
      const patchNoise = noise2D(x * 0.24, z * 0.24);
      if (patchNoise + bias * 0.48 < -0.58 && rng() > 0.55) continue;

      const clumpSize = 2 + (bias > 0.55 && rng() > 0.4 ? 1 : 0);
      for (let c = 0; c < clumpSize && placed < targetCount; c++) {
        const bx = x + (rng() - 0.5) * 0.48;
        const bz = z + (rng() - 0.5) * 0.48;
        if (
          bounds &&
          (bx < bounds.minX || bx > bounds.maxX || bz < bounds.minZ || bz > bounds.maxZ)
        ) {
          continue;
        }
        if (options.isExcluded && options.isExcluded(bx, bz)) continue;

        const heightScale = 0.66 + rng() * 0.72 + Math.max(0, patchNoise) * 0.24 + bias * 0.16;
        const widthScale = 0.84 + rng() * 0.38;
        const by = options.getHeight ? options.getHeight(bx, bz) - 0.02 : 0;

        _dummy.position.set(bx, by, bz);
        _dummy.rotation.set(0, rng() * Math.PI * 2, 0);
        _dummy.scale.set(widthScale, heightScale, widthScale);
        _dummy.updateMatrix();
        this.mesh.setMatrixAt(placed, _dummy.matrix);

        const warmReed = noise2D(bx * 0.52 + 11, bz * 0.52 - 7) > 0.66;
        if (warmReed) {
          _tmpColor.setRGB(0.96 + rng() * 0.14, 0.94 + rng() * 0.12, 0.72 + rng() * 0.10);
        } else {
          const v = 0.78 + rng() * 0.28;
          _tmpColor.setRGB(v * 0.86, v * 1.04, v * 0.88);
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
    if (placed > 0 && this.mesh.boundingSphere) {
      this.mesh.boundingSphere.radius += 2.5;
      this.mesh.frustumCulled = true;
    }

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

  public setPlayerVelocity(vx: number, vz: number): void {
    (this.material.uniforms.uPlayerVelXZ.value as THREE.Vector2).set(vx, vz);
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
    const aoAttr = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      glyphAttr[i] = canopyGlyphIndices[Math.floor(rng() * canopyGlyphIndices.length)];
      seedAttr[i] = rng();
    }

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
        uGlyphScale: { value: options.glyphScale ?? 0.42 },
        uMaxDistance: { value: options.maxDrawDistance ?? 90.0 },
        uBaseColor: { value: new THREE.Color(options.baseColorHex ?? 0x12241e) },
        uTipColor: { value: new THREE.Color(options.tipColorHex ?? 0x5a8272) },
        uMinHeightY: { value: options.minHeightY ?? 2.6 },
        uHeightSpanY: { value: options.heightSpanY ?? 2.8 },
        uCameraFadeEnabled: { value: 1.0 },
        uPlayerWorldPos: { value: this.lightRegistry.playerWorldPos.clone() },
        uFadeRadius: { value: 2.4 },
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
      // Dense branch-hugging layered clusters with minimal stray floating glyphs
      const u = rng() * Math.PI * 2;
      const r = 0.14 + 0.80 * Math.pow(rng(), 0.62);
      const lobeJitter = 0.88 + 0.18 * Math.sin(u * 3.0 + (i % 7) * 1.1);
      const yNorm = (rng() - 0.44) * 1.85;
      const px = pad.x + Math.cos(u) * r * lobeJitter * pad.rx;
      const py = pad.y + yNorm * 0.50 * pad.ry * (1.12 - r * 0.34);
      const pz = pad.z + Math.sin(u) * r * lobeJitter * pad.rz;

      const s = 0.72 + rng() * 0.54;
      _dummy.position.set(px, py, pz);
      _dummy.rotation.set(0, 0, 0);
      _dummy.scale.set(s, s, s);
      _dummy.updateMatrix();
      this.mesh.setMatrixAt(i, _dummy.matrix);

      // Inner / underside leaves sit in dark ambient occlusion; outer upper tips catch moonlight
      const ao = THREE.MathUtils.clamp(0.14 + r * 0.56 + yNorm * 0.34, 0.06, 1.0);
      aoAttr[i] = ao;

      const heightGlow = THREE.MathUtils.clamp((py - minY) / spanY, 0, 1);
      const shade = 0.54 + heightGlow * 0.42 + ao * 0.22 + (rng() - 0.5) * 0.14;
      _tmpColor.setRGB(shade * 0.80, shade * 1.04, shade * 1.06);
      this.mesh.setColorAt(i, _tmpColor);
    }

    this.geometry.setAttribute('aGlyphIdx', new THREE.InstancedBufferAttribute(glyphAttr, 1));
    this.geometry.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seedAttr, 1));
    this.geometry.setAttribute('aCanopyAO', new THREE.InstancedBufferAttribute(aoAttr, 1));

    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.mesh.computeBoundingSphere();
    if (this.mesh.boundingSphere) {
      this.mesh.boundingSphere.radius += 2.5;
      this.mesh.frustumCulled = true;
    }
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
  private readonly ownsBarkAtlas: boolean;
  private readonly foliageAtlas: GlyphAtlasGenerator;
  private readonly barkAtlas: GlyphAtlasGenerator;
  private readonly barkMaterial: AsciiSurfaceMaterial;
  private readonly barkGeometry: THREE.BufferGeometry;
  private windIntensity = 1.0;
  private disposed = false;

  constructor(options: OrganicFoliageOptions) {
    this.ownsAtlas = !options.foliageAtlas;
    this.foliageAtlas = options.foliageAtlas ?? GlyphAtlasGenerator.createFoliageGlyphAtlas(4);
    this.ownsBarkAtlas = !options.barkAtlas;
    this.barkAtlas =
      options.barkAtlas ?? GlyphAtlasGenerator.createSurfaceStripAtlas(SURFACE_BARK_RAMP, 4, 640, 0.26);

    // 1. Overlapping 3D Character Grass Field (1 draw call)
    this.grassField = new CharacterGrassField({
      lightRegistry: options.lightRegistry,
      foliageAtlas: this.foliageAtlas,
      grassCount: options.grassCount ?? 5200,
      seed: options.seed ?? 7713,
      areaRadius: options.areaRadius ?? 15.5,
      baseColorHex: 0x16261a,
      tipColorHex: 0x5c7d4c,
      isExcluded: options.isExcluded,
      clusterBias: options.clusterBias,
    });
    this.grassMesh = this.grassField.mesh;
    this.group.add(this.grassMesh);

    // 2. Hero Pine Tree: 100% ASCII Integrated Bark Mesh (1 draw call, Layer 1) + 3D Character Canopy (1 draw call, Layer 2)
    this.barkMaterial = new AsciiSurfaceMaterial({
      atlas: this.barkAtlas,
      lightRegistry: options.lightRegistry,
      preset: 'barkAscii',
      pbrSet: options.barkTextures,
      normalScale: 1.05,
      tileScale: [12, 12],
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
      const tube = new THREE.TubeGeometry(curve, 16, spec.radius, 8, false);
      const branchLen = curve.getLength();
      const uvAttr = tube.attributes.uv as THREE.BufferAttribute | undefined;
      if (uvAttr) {
        // TubeGeometry sets uv.x along branch length and uv.y around circumference.
        // Swap & scale so vertical bark characters (|, :, ;, !, #) orient vertically along trunk/branches.
        const circumTiles = Math.max(0.85, spec.radius * 4.5);
        const lengthTiles = Math.max(1.0, branchLen * 0.72);
        for (let i = 0; i < uvAttr.count; i++) {
          const alongU = uvAttr.getX(i);
          const aroundV = uvAttr.getY(i);
          uvAttr.setXY(i, aroundV * circumTiles, alongU * lengthTiles);
        }
        uvAttr.needsUpdate = true;
      }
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
      { x: 0.85, y: 4.88, z: -0.15, rx: 1.48, ry: 0.56, rz: 1.32 },
      { x: 2.68, y: 3.12, z: 1.02, rx: 1.48, ry: 0.48, rz: 1.24 },
      { x: -1.52, y: 3.68, z: 1.12, rx: 1.40, ry: 0.50, rz: 1.24 },
      { x: 2.18, y: 4.34, z: -1.14, rx: 1.32, ry: 0.48, rz: 1.18 },
      { x: -1.04, y: 5.04, z: -0.90, rx: 1.24, ry: 0.46, rz: 1.12 },
      { x: 0.55, y: 3.85, z: 0.55, rx: 1.18, ry: 0.46, rz: 1.10 },
      { x: -0.15, y: 4.36, z: -0.08, rx: 1.26, ry: 0.50, rz: 1.16 },
    ];

    this.canopyCloud = new CharacterCanopyCloud({
      lightRegistry: options.lightRegistry,
      foliageAtlas: this.foliageAtlas,
      pads: padCenters,
      count: 760,
      seed: (options.seed ?? 7713) + 101,
      minHeightY: 2.55,
      heightSpanY: 2.9,
      glyphScale: 0.42,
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

  public setPlayerVelocity(vx: number, vz: number): void {
    this.grassField.setPlayerVelocity(vx, vz);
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
    if (this.ownsBarkAtlas) {
      this.barkAtlas.dispose();
    }
    this.group.clear();
  }
}



function hashGrid2D(ix: number, iz: number, seed: number): number {
  let h = (Math.imul(ix, 374761393) + Math.imul(iz, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export interface PlayerFollowGrassCarpetOptions {
  lightRegistry: SceneLightRegistry;
  foliageAtlas?: GlyphAtlasGenerator;
  gridSide?: number;
  cellSpacing?: number;
  seed?: number;
  baseColorHex?: number;
  tipColorHex?: number;
  getHeight: (x: number, z: number) => number;
  isExcluded?: (x: number, z: number) => boolean;
}

/**
 * 1-Draw-Call Toroidal Player-Follow Ultra-Dark Grass Carpet (`InstancedMesh`):
 * - Keeps a dense, continuous 22×22 m carpet of hairline `I|i` dark grass tufts immediately around the player
 * - Toroidally wraps only newly exposed rows/columns whenever the player crosses a `cellSpacing` grid step
 * - Zero heap allocations in `update()` / `setPlayerPosition()`, strict `.dispose()`.
 */
export class PlayerFollowGrassCarpet {
  public readonly mesh: THREE.InstancedMesh;

  private readonly lightRegistry: SceneLightRegistry;
  private readonly ownsAtlas: boolean;
  private readonly foliageAtlas: GlyphAtlasGenerator;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly gridSide: number;
  private readonly cellSpacing: number;
  private readonly seed: number;
  private readonly getHeight: (x: number, z: number) => number;
  private readonly isExcluded?: (x: number, z: number) => boolean;
  private readonly totalSlots: number;

  private centerCellX = Number.NaN;
  private centerCellZ = Number.NaN;
  private overlapDensity = 1.0;
  private disposed = false;

  constructor(options: PlayerFollowGrassCarpetOptions) {
    this.lightRegistry = options.lightRegistry;
    this.ownsAtlas = !options.foliageAtlas;
    this.foliageAtlas = options.foliageAtlas ?? GlyphAtlasGenerator.createFoliageGlyphAtlas(4);
    this.gridSide = Math.max(16, Math.min(84, Math.floor(options.gridSide ?? 48)));
    this.cellSpacing = options.cellSpacing ?? 0.54;
    this.seed = options.seed ?? 9187;
    this.getHeight = options.getHeight;
    this.isExcluded = options.isExcluded;
    this.totalSlots = this.gridSide * this.gridSide;

    this.geometry = createOverlappingCharacterTuftGeometry();

    const maxDist = Math.max(145.0, this.gridSide * this.cellSpacing * 3.0);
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
        uGlyphMode: { value: 1.0 }, // 'I|i' fine hairline blades
        uSceneDepthTexture: { value: null },
        uCompositeResolution: { value: new THREE.Vector2(1, 1) },
        uUseExternalDepth: { value: 0.0 },
        uTime: { value: 0.0 },
        uWindIntensity: { value: 1.0 },
        uBladeScale: { value: 1.08 },
        uMaxDistance: { value: maxDist },
        uPlayerPos: { value: new THREE.Vector3(0, -100, 0) },
        uPlayerVelXZ: { value: new THREE.Vector2(0, 0) },
        uPlayerDeflectRadius: { value: 1.15 },
        // Keep uCarpetFadeRadius = 0 so there is NEVER a circular grass bubble cutoff around the protagonist
        uCarpetFadeRadius: { value: 0.0 },
        uBaseColor: { value: new THREE.Color(options.baseColorHex ?? 0x1a3022) },
        uTipColor: { value: new THREE.Color(options.tipColorHex ?? 0x678f54) },
        ...makeLightUniforms(this.lightRegistry),
      },
    });
    this.material.userData.usesSceneDepthOcclusion = true;

    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, this.totalSlots);
    this.mesh.userData.isAsciiOverlayLayer = true;
    this.mesh.userData.skipNormalPass = true;
    this.mesh.userData.skipWaterReflection = true;
    this.mesh.frustumCulled = false;

    for (let i = 0; i < this.totalSlots; i++) {
      _dummy.position.set(0, -100, 0);
      _dummy.rotation.set(0, 0, 0);
      _dummy.scale.set(0, 0, 0);
      _dummy.updateMatrix();
      this.mesh.setMatrixAt(i, _dummy.matrix);
      _tmpColor.setRGB(0.78, 0.94, 0.90);
      this.mesh.setColorAt(i, _tmpColor);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;

    this.lightRegistry.applyToUniforms(this.material.uniforms);
  }

  private writeSlot(slotX: number, slotZ: number, worldCellX: number, worldCellZ: number): void {
    const idx = slotZ * this.gridSide + slotX;
    const h1 = hashGrid2D(worldCellX, worldCellZ, this.seed);
    const h2 = hashGrid2D(worldCellX, worldCellZ, this.seed + 37);
    const h3 = hashGrid2D(worldCellX, worldCellZ, this.seed + 91);

    const wx = (worldCellX + 0.14 + h1 * 0.72) * this.cellSpacing;
    const wz = (worldCellZ + 0.14 + h2 * 0.72) * this.cellSpacing;

    if (this.isExcluded && this.isExcluded(wx, wz)) {
      _dummy.position.set(wx, -100, wz);
      _dummy.rotation.set(0, 0, 0);
      _dummy.scale.set(0, 0, 0);
      _dummy.updateMatrix();
      this.mesh.setMatrixAt(idx, _dummy.matrix);
      return;
    }

    const wy = this.getHeight(wx, wz) - 0.025;
    const heightScale = 0.56 + h3 * 0.68;
    const widthScale = 0.74 + h1 * 0.36;

    _dummy.position.set(wx, wy, wz);
    _dummy.rotation.set(0, h2 * Math.PI * 2, 0);
    _dummy.scale.set(widthScale, heightScale, widthScale);
    _dummy.updateMatrix();
    this.mesh.setMatrixAt(idx, _dummy.matrix);

    const shade = 0.62 + h3 * 0.36;
    _tmpColor.setRGB(shade * 0.74, shade * 0.96, shade * 0.92);
    this.mesh.setColorAt(idx, _tmpColor);
  }

  public setPlayerPosition(x: number, y: number, z: number): void {
    if (this.disposed) return;
    (this.material.uniforms.uPlayerPos.value as THREE.Vector3).set(x, y, z);

    const cx = Math.floor(x / this.cellSpacing);
    const cz = Math.floor(z / this.cellSpacing);
    if (cx === this.centerCellX && cz === this.centerCellZ) return;

    const side = this.gridSide;
    const fullRebuild =
      !Number.isFinite(this.centerCellX) ||
      Math.abs(cx - this.centerCellX) >= side ||
      Math.abs(cz - this.centerCellZ) >= side;

    if (fullRebuild) {
      for (let sz = 0; sz < side; sz++) {
        const wcz = wrapToroidalCoord(sz, cz, side);
        for (let sx = 0; sx < side; sx++) {
          const wcx = wrapToroidalCoord(sx, cx, side);
          this.writeSlot(sx, sz, wcx, wcz);
        }
      }
    } else {
      const prevCx = this.centerCellX;
      const prevCz = this.centerCellZ;
      for (let sz = 0; sz < side; sz++) {
        const wcz = wrapToroidalCoord(sz, cz, side);
        const prevWcz = wrapToroidalCoord(sz, prevCz, side);
        const rowChanged = wcz !== prevWcz;
        for (let sx = 0; sx < side; sx++) {
          const wcx = wrapToroidalCoord(sx, cx, side);
          if (rowChanged || wcx !== wrapToroidalCoord(sx, prevCx, side)) {
            this.writeSlot(sx, sz, wcx, wcz);
          }
        }
      }
    }

    this.centerCellX = cx;
    this.centerCellZ = cz;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  public setPlayerVelocity(vx: number, vz: number): void {
    if (this.disposed) return;
    (this.material.uniforms.uPlayerVelXZ.value as THREE.Vector2).set(vx, vz);
  }

  public setGlyphMode(mode: GrassGlyphMode): void {
    this.material.uniforms.uGlyphMode.value = grassGlyphModeToInt(mode);
  }

  public setOverlapDensity(density: number): void {
    const clamped = Math.max(0.2, Math.min(1.5, density));
    this.overlapDensity = clamped;
    const scaleBoost = clamped > 1.0 ? 1.0 + (clamped - 1.0) * 0.36 : 0.82 + clamped * 0.16;
    this.material.uniforms.uBladeScale.value = scaleBoost;
  }

  public getOverlapDensity(): number {
    return this.overlapDensity;
  }

  public setWindIntensity(intensity: number): void {
    this.material.uniforms.uWindIntensity.value = Math.max(0, Math.min(3.0, intensity));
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
