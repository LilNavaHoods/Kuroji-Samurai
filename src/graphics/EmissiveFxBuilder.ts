import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { SceneLightRegistry } from './AsciiSurfaceMaterial';
import type { GlyphAtlasGenerator } from './GlyphAtlasGenerator';

export type AuraPreset =
  | 'SPECTRAL_BLUE'
  | 'GOLDEN_FLAME'
  | 'LIGHTNING_ARC'
  | 'FROST_CRYSTAL'
  | 'CELESTIAL_GOLD';

export const AURA_PRESET_ORDER: readonly AuraPreset[] = [
  'SPECTRAL_BLUE',
  'GOLDEN_FLAME',
  'LIGHTNING_ARC',
  'FROST_CRYSTAL',
  'CELESTIAL_GOLD',
] as const;

export interface AuraPresetSpec {
  id: AuraPreset;
  modeIndex: number;
  label: string;
  primaryHex: number;
  coreHex: number;
  outerHex: number;
  coreRgb: readonly [number, number, number];
  outerRgb: readonly [number, number, number];
  midRgb: readonly [number, number, number];
  ringRgb: readonly [number, number, number];
  riseSpeed: number;
  pulseFreq: number;
  pulseAmp: number;
}

const AURA_PRESET_SPECS: Record<AuraPreset, AuraPresetSpec> = {
  SPECTRAL_BLUE: {
    id: 'SPECTRAL_BLUE',
    modeIndex: 0,
    label: 'Azul Espectral',
    primaryHex: 0x38bdf8,
    coreHex: 0xe0f2fe,
    outerHex: 0x38bdf8,
    coreRgb: [0.96, 1.24, 1.42],
    midRgb: [0.36, 0.92, 1.32],
    outerRgb: [0.16, 0.58, 1.18],
    ringRgb: [0.58, 1.08, 1.38],
    riseSpeed: 3.6,
    pulseFreq: 6.4,
    pulseAmp: 0.08,
  },
  GOLDEN_FLAME: {
    id: 'GOLDEN_FLAME',
    modeIndex: 1,
    label: 'Chama Dourada',
    primaryHex: 0xff9e2c,
    coreHex: 0xfff1b8,
    outerHex: 0xff9e2c,
    coreRgb: [1.38, 1.18, 0.68],
    midRgb: [1.26, 0.72, 0.18],
    outerRgb: [1.08, 0.42, 0.08],
    ringRgb: [1.22, 0.88, 0.34],
    riseSpeed: 3.1,
    pulseFreq: 5.6,
    pulseAmp: 0.075,
  },
  LIGHTNING_ARC: {
    id: 'LIGHTNING_ARC',
    modeIndex: 2,
    label: 'Arco Relâmpago',
    primaryHex: 0xfacc15,
    coreHex: 0xfef08a,
    outerHex: 0xfacc15,
    coreRgb: [1.42, 1.38, 0.64],
    midRgb: [1.24, 1.12, 0.16],
    outerRgb: [0.98, 0.84, 0.08],
    ringRgb: [1.30, 1.22, 0.32],
    riseSpeed: 6.2,
    pulseFreq: 18.5,
    pulseAmp: 0.19,
  },
  FROST_CRYSTAL: {
    id: 'FROST_CRYSTAL',
    modeIndex: 3,
    label: 'Cristal Glacial',
    primaryHex: 0x7dd3fc,
    coreHex: 0xffffff,
    outerHex: 0x7dd3fc,
    coreRgb: [1.32, 1.40, 1.48],
    midRgb: [0.64, 1.06, 1.36],
    outerRgb: [0.36, 0.82, 1.24],
    ringRgb: [0.84, 1.24, 1.42],
    riseSpeed: 1.6,
    pulseFreq: 3.2,
    pulseAmp: 0.05,
  },
  CELESTIAL_GOLD: {
    id: 'CELESTIAL_GOLD',
    modeIndex: 4,
    label: 'Ouro Celestial',
    primaryHex: 0xfde047,
    coreHex: 0xfffbeb,
    outerHex: 0xfde047,
    coreRgb: [1.44, 1.38, 1.10],
    midRgb: [1.34, 1.16, 0.38],
    outerRgb: [1.12, 0.92, 0.22],
    ringRgb: [1.36, 1.24, 0.56],
    riseSpeed: 2.6,
    pulseFreq: 4.1,
    pulseAmp: 0.06,
  },
};

export function getAuraPresetSpec(preset: AuraPreset): AuraPresetSpec {
  return AURA_PRESET_SPECS[preset] ?? AURA_PRESET_SPECS.GOLDEN_FLAME;
}

export function getAuraPrimaryColorHex(preset: AuraPreset): number {
  return getAuraPresetSpec(preset).primaryHex;
}

export function getNextAuraPreset(current: AuraPreset): AuraPreset {
  const idx = AURA_PRESET_ORDER.indexOf(current);
  const nextIdx = idx >= 0 ? (idx + 1) % AURA_PRESET_ORDER.length : 0;
  return AURA_PRESET_ORDER[nextIdx];
}

export interface MergeGeometryEntry {
  geometry: THREE.BufferGeometry;
  matrix?: THREE.Matrix4;
}

/**
 * Safely normalizes and merges arbitrary Three.js BufferGeometries (indexed or non-indexed)
 * into a single non-indexed BufferGeometry with aligned `(position, normal, uv)` attributes.
 */
export function mergeNormalizedGeometries(
  entries: readonly MergeGeometryEntry[],
  disposeSourceGeos = false
): THREE.BufferGeometry {
  const prepared: THREE.BufferGeometry[] = [];

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const cloned = entry.geometry.index
      ? entry.geometry.toNonIndexed()
      : entry.geometry.clone();

    if (entry.matrix) {
      cloned.applyMatrix4(entry.matrix);
    }

    if (!cloned.attributes.normal) {
      cloned.computeVertexNormals();
    }
    const vertCount = cloned.attributes.position.count;
    if (!cloned.attributes.uv) {
      cloned.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(vertCount * 2), 2));
    }

    for (const attrName of Object.keys(cloned.attributes)) {
      if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv') {
        cloned.deleteAttribute(attrName);
      }
    }

    prepared.push(cloned);
    if (disposeSourceGeos) {
      entry.geometry.dispose();
    }
  }

  const merged = mergeGeometries(prepared, false);
  for (let i = 0; i < prepared.length; i++) {
    prepared[i].dispose();
  }
  if (!merged) {
    throw new Error('mergeNormalizedGeometries: failed to merge normalized geometries.');
  }
  return merged;
}

const FIRE_CROWN_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormalDir;
  varying vec3 vViewDir;

  void main() {
    vUv = uv;
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vNormalDir = normalize(mat3(modelMatrix) * normal);
    vViewDir = normalize(cameraPosition - worldPos.xyz);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const FIRE_CROWN_FRAG = /* glsl */ `
  precision highp float;

  uniform float uTime;
  uniform vec3 uCoreColor;
  uniform vec3 uOuterColor;
  uniform float uIntensity;
  uniform float uAuraMode;
  uniform float uRiseSpeed;

  varying vec2 vUv;
  varying vec3 vNormalDir;
  varying vec3 vViewDir;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }

  float valueNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
      mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
      v += a * valueNoise(p);
      p = p * 2.05 + vec2(13.7, 7.3);
      a *= 0.5;
    }
    return v;
  }

  void main() {
    float alpha = 0.0;
    float coreMix = 0.0;
    float baseFade = smoothstep(0.0, 0.14, vUv.y);
    float topFade = 1.0 - smoothstep(0.64, 1.0, vUv.y);

    if (uAuraMode > 1.5 && uAuraMode < 2.5) {
      // LIGHTNING_ARC: rapid jagged zigzag electric arcs with crackling strobe
      float snapT = floor(uTime * 15.0);
      float arcCell = vUv.x * 14.0;
      float zigzag = (valueNoise(vec2(floor(arcCell), vUv.y * 12.0 + snapT * 1.7)) - 0.5) * 0.65;
      float boltDist = abs(fract(arcCell + zigzag) - 0.5);
      float bolt = 1.0 - smoothstep(0.03, 0.14, boltDist);
      float pulse = step(0.28, hash(vec2(floor(arcCell), snapT)));
      float heightEnv = smoothstep(0.02, 0.16, vUv.y) * (1.0 - smoothstep(0.72, 1.0, vUv.y));
      alpha = bolt * (0.42 + 0.58 * pulse) * heightEnv;
      coreMix = smoothstep(0.09, 0.02, boltDist);
    } else if (uAuraMode > 2.5 && uAuraMode < 3.5) {
      // FROST_CRYSTAL: orbiting crystalline facets and diamond glints
      vec2 orbitUv = vec2(vUv.x * 16.0 - uTime * 0.55, vUv.y * 4.5 + sin(vUv.x * 12.566 + uTime * 1.6) * 0.25);
      vec2 cell = fract(orbitUv) - 0.5;
      float diamond = 1.0 - smoothstep(0.14, 0.34, abs(cell.x) + abs(cell.y));
      float glint = 0.55 + 0.45 * sin(uTime * 4.2 + floor(orbitUv.x) * 2.1 + floor(orbitUv.y) * 3.7);
      float mist = fbm(vec2(vUv.x * 8.0 + uTime * 0.35, vUv.y * 3.0)) * 0.32;
      alpha = (diamond * glint * 0.92 + mist) * baseFade * topFade;
      coreMix = clamp(diamond * glint, 0.0, 1.0);
    } else if (uAuraMode > 3.5) {
      // CELESTIAL_GOLD: slender vertical rising golden light shafts
      float beamX = vUv.x * 24.0;
      float colId = floor(beamX);
      float colDist = abs(fract(beamX) - 0.5);
      float shaft = 1.0 - smoothstep(0.04, 0.19, colDist);
      float shimmer = 0.52 + 0.48 * sin(uTime * 3.6 + colId * 1.9 + vUv.y * 5.0);
      float riseBand = 0.65 + 0.35 * sin((vUv.y * 7.0 - uTime * uRiseSpeed) + colId * 2.7);
      alpha = shaft * shimmer * riseBand * smoothstep(0.0, 0.12, vUv.y) * (1.0 - smoothstep(0.78, 1.0, vUv.y));
      coreMix = clamp(shaft * (0.55 + 0.45 * riseBand), 0.0, 1.0);
    } else {
      // SPECTRAL_BLUE (0.0) & GOLDEN_FLAME (1.0): layered rising flame tongues
      float n1 = fbm(vec2(vUv.x * 10.0, vUv.y * 4.8 - uTime * uRiseSpeed));
      float n2 = fbm(vec2(vUv.x * 18.0 + 3.1, vUv.y * 6.8 - uTime * (uRiseSpeed * 1.45)));
      float flameNoise = n1 * 0.65 + n2 * 0.35;
      float heightMask = 1.0 - smoothstep(0.02, 0.84, vUv.y);
      float shape = heightMask + (flameNoise - 0.5) * 0.74;
      alpha = smoothstep(0.42, 0.76, shape) * baseFade * topFade;
      coreMix = smoothstep(0.48, 0.88, shape * (1.0 - vUv.y * 0.75));
    }

    if (alpha < 0.03) discard;

    vec3 hdrColor = mix(uOuterColor, uCoreColor, coreMix) * uIntensity;
    float edgeBoost = 0.68 + 0.32 * abs(dot(normalize(vNormalDir), normalize(vViewDir)));
    gl_FragColor = vec4(hdrColor * edgeBoost, clamp(alpha * 0.68, 0.0, 0.92));
  }
`;

const SHOJI_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying float vViewDist;

  void main() {
    vUv = uv;
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    vViewDist = length(cameraPosition - worldPos.xyz);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const SHOJI_FRAG = /* glsl */ `
  precision highp float;

  uniform float uTime;
  uniform vec2 uGridCount;
  uniform vec3 uCoreColor;
  uniform vec3 uEdgeColor;
  uniform vec3 uFrameColor;
  uniform vec3 uFogColor;
  uniform float uFogDensity;

  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying float vViewDist;

  float hash21(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.5);
    return fract(p.x * p.y);
  }

  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
      mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  void main() {
    float fiberCoarse = vnoise(vUv * vec2(18.0, 22.0));
    float fiberFine = vnoise(vUv * vec2(68.0, 84.0) + vec2(fiberCoarse * 1.4));
    float fiberLines = vnoise(vec2(vUv.x * 120.0, vUv.y * 14.0));
    float paperTex = 0.82 + fiberCoarse * 0.14 + fiberFine * 0.10 + fiberLines * 0.06;

    // Panel-wide warm hearth radial glow centered lower-middle
    vec2 centered = (vUv - vec2(0.5, 0.42)) * vec2(1.48, 1.38);
    float radialDist = clamp(length(centered), 0.0, 1.0);
    float verticalHeat = smoothstep(0.02, 0.48, vUv.y) * (1.0 - smoothstep(0.70, 1.0, vUv.y) * 0.42);
    float panelHeat = clamp((1.0 - pow(radialDist, 1.25) * 0.88) * (0.58 + 0.42 * verticalHeat), 0.0, 1.0);

    // Per-pane kumiko shadow & soft inner lantern warmth
    vec2 cellUv = fract(vUv * uGridCount);
    vec2 cellDelta = (cellUv - 0.5) * 2.0;
    float cellGlow = clamp(1.0 - dot(cellDelta, cellDelta) * 0.34, 0.25, 1.0);
    float coreWeight = clamp(panelHeat * (0.70 + 0.30 * cellGlow), 0.0, 1.0);

    float candlePulse =
      1.0 +
      sin(uTime * 4.2 + vWorldPos.x * 0.7) * 0.045 +
      sin(uTime * 9.7 + vWorldPos.z * 0.9) * 0.022 +
      sin(uTime * 16.3) * 0.01;

    vec3 paperGlow = mix(uEdgeColor, uCoreColor, pow(coreWeight, 0.92)) * paperTex * candlePulse;

    // Crisp Kumiko wooden lattice mullions tuned to stay clearly legible in Micro-ASCII
    vec2 distEdge = min(cellUv, 1.0 - cellUv);
    float barX = 1.0 - smoothstep(0.052, 0.078, distEdge.x);
    float barY = 1.0 - smoothstep(0.058, 0.088, distEdge.y);

    vec2 panelEdge = min(vUv, 1.0 - vUv);
    float outerFrame = max(
      1.0 - smoothstep(0.040, 0.058, panelEdge.x),
      1.0 - smoothstep(0.044, 0.064, panelEdge.y)
    );
    float frameMask = clamp(max(max(barX, barY), outerFrame), 0.0, 1.0);

    float mullionShadowX = smoothstep(0.05, 0.24, distEdge.x);
    float mullionShadowY = smoothstep(0.06, 0.26, distEdge.y);
    float contactShade = mix(0.42, 1.0, mullionShadowX * mullionShadowY);

    float lowerKick = 1.0 - smoothstep(0.09, 0.13, vUv.y);
    frameMask = max(frameMask, lowerKick * 0.96);

    vec3 shadedPaper = mix(uEdgeColor * 0.72, paperGlow, contactShade);
    vec3 woodColor = uFrameColor * (0.78 + 0.22 * coreWeight);
    vec3 col = mix(shadedPaper, woodColor, frameMask);

    float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vViewDist * vViewDist);
    vec3 finalCol = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));

    gl_FragColor = vec4(finalCol, 1.0);
  }
`;

// Instanced pendulum sway vertex shader for batched hanging chochin lanterns (1 draw call)
const HANGING_LANTERN_BODY_VERT = /* glsl */ `
  attribute float aPhase;

  uniform float uTime;

  varying vec2 vUv;
  varying float vPhase;

  void main() {
    vUv = uv;
    vPhase = aPhase;

    float angZ = sin(uTime * 1.45 + aPhase) * 0.075;
    float angX = cos(uTime * 1.15 + aPhase * 1.3) * 0.055;

    // Pivot sits at local origin (0, 0, 0); lantern hangs below (-y)
    float cz = cos(angZ);
    float sz = sin(angZ);
    float cx = cos(angX);
    float sx = sin(angX);

    vec3 p = position;
    vec3 pz = vec3(p.x * cz - p.y * sz, p.x * sz + p.y * cz, p.z);
    vec3 swayed = vec3(pz.x, pz.y * cx - pz.z * sx, pz.y * sx + pz.z * cx);

    vec4 localPos = vec4(swayed, 1.0);
    #ifdef USE_INSTANCING
      localPos = instanceMatrix * localPos;
    #endif
    gl_Position = projectionMatrix * modelViewMatrix * localPos;
  }
`;

const HANGING_LANTERN_BODY_FRAG = /* glsl */ `
  precision highp float;

  uniform float uTime;

  varying vec2 vUv;
  varying float vPhase;

  void main() {
    float ribs = smoothstep(0.06, 0.18, abs(fract(vUv.y * 6.0) - 0.5));
    float vertCore = 1.0 - abs(vUv.y - 0.5) * 1.65;
    float pulse =
      1.0 +
      sin(uTime * 5.3 + vPhase) * 0.06 +
      sin(uTime * 11.9 + vPhase * 1.7) * 0.03 +
      sin(uTime * 18.4 + vPhase * 2.3) * 0.014;

    vec3 coreCol = vec3(1.56, 1.08, 0.42);
    vec3 rimCol = vec3(0.96, 0.38, 0.09);
    vec3 ribCol = vec3(0.14, 0.06, 0.03);

    vec3 paper = mix(rimCol, coreCol, clamp(vertCore, 0.0, 1.0)) * pulse;
    vec3 col = mix(ribCol, paper, 0.25 + 0.75 * ribs);

    gl_FragColor = vec4(col, 1.0);
  }
`;

const HANGING_LANTERN_CAP_FRAG = /* glsl */ `
  precision highp float;

  void main() {
    gl_FragColor = vec4(0.07, 0.05, 0.04, 1.0);
  }
`;

const CRIMSON_PILLAR_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormalDir;
  varying vec3 vViewDir;

  void main() {
    vUv = uv;
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vNormalDir = normalize(mat3(modelMatrix) * normal);
    vViewDir = normalize(cameraPosition - worldPos.xyz);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const CRIMSON_PILLAR_FRAG = /* glsl */ `
  precision highp float;

  uniform float uTime;
  uniform float uProgress;
  uniform float uStrength;

  varying vec2 vUv;
  varying vec3 vNormalDir;
  varying vec3 vViewDir;

  float hash21(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.43);
    return fract(p.x * p.y);
  }

  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
      mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  void main() {
    float streakA = vnoise(vec2(vUv.x * 16.0, vUv.y * 5.0 - uTime * 7.5));
    float streakB = vnoise(vec2(vUv.x * 28.0 + 4.3, vUv.y * 9.0 - uTime * 11.0));
    float energy = streakA * 0.62 + streakB * 0.38;

    float heightFade = smoothstep(0.0, 0.08, vUv.y) * (1.0 - smoothstep(0.58, 1.0, vUv.y));
    float viewAlign = abs(dot(normalize(vNormalDir), normalize(vViewDir)));
    float coreMask = smoothstep(0.18, 0.85, viewAlign + energy * 0.35);

    float alpha = heightFade * (0.45 + 0.55 * energy) * uStrength;
    if (alpha < 0.02) discard;

    vec3 outerCrimson = vec3(2.85, 0.16, 0.32);
    vec3 hotCore = vec3(3.6, 1.15, 1.35);
    vec3 col = mix(outerCrimson, hotCore, coreMask * (1.0 - uProgress * 0.45)) * (0.9 + 0.55 * energy);
    gl_FragColor = vec4(col, alpha);
  }
`;

const SHOCKWAVE_RING_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SHOCKWAVE_RING_FRAG = /* glsl */ `
  precision highp float;

  uniform float uProgress;
  uniform float uStrength;

  varying vec2 vUv;

  void main() {
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    float targetR = mix(0.12, 0.96, pow(uProgress, 0.62));
    float bandWidth = mix(0.14, 0.06, uProgress);
    float dist = abs(r - targetR);
    float ring = exp(-(dist * dist) / max(bandWidth * bandWidth, 0.0004));
    float innerEcho = exp(-pow(r - max(0.05, targetR - 0.18), 2.0) / 0.0035) * 0.45;
    float alpha = (ring + innerEcho) * smoothstep(1.0, 0.86, r) * uStrength;
    if (alpha < 0.02) discard;

    vec3 col = mix(vec3(2.6, 0.14, 0.30), vec3(3.4, 0.95, 1.15), clamp(ring, 0.0, 1.0));
    gl_FragColor = vec4(col, alpha);
  }
`;

const SLASH_ARC_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SLASH_ARC_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uSpellAtlas;
  uniform float uHasAtlas;
  uniform float uProgress;
  uniform float uStrength;
  uniform float uDirection;
  uniform vec3 uCoreColor;
  uniform vec3 uOuterColor;

  varying vec2 vUv;

  float hash21(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.43);
    return fract(p.x * p.y);
  }

  float sampleSlashGlyph(float idx, vec2 cellUv) {
    if (cellUv.x < 0.06 || cellUv.x > 0.94 || cellUv.y < 0.05 || cellUv.y > 0.95) return 0.0;
    vec2 inset = (cellUv - vec2(0.06, 0.05)) / vec2(0.88, 0.90);
    float u = (clamp(floor(idx + 0.5), 0.0, 15.0) + clamp(inset.x, 0.02, 0.98)) / 16.0;
    float v = clamp(inset.y, 0.02, 0.98);
    return smoothstep(0.24, 0.60, texture2D(uSpellAtlas, vec2(u, v)).r);
  }

  void main() {
    float arcU = uDirection >= 0.0 ? vUv.x : (1.0 - vUv.x);
    float head = clamp(uProgress * 1.48, 0.0, 1.25);
    float tail = clamp((uProgress - 0.16) * 1.38, 0.0, 1.05);

    float inSpan = smoothstep(tail - 0.14, tail + 0.08, arcU) * (1.0 - smoothstep(head - 0.05, head + 0.04, arcU));
    float headHot = exp(-pow((arcU - min(head, 0.98)) / 0.11, 2.0));

    // Crisp outer razor edge + multi-row ASCII glyph bands inside the slash ribbon
    float radialProfile = smoothstep(0.02, 0.34, vUv.y) * (1.0 - smoothstep(0.90, 1.0, vUv.y));
    float outerRazor = smoothstep(0.76, 0.94, vUv.y);

    float glyphPattern = 1.0;
    if (uHasAtlas > 0.5) {
      vec2 grid = vec2(arcU * 26.0 - uProgress * 6.0, vUv.y * 4.0);
      vec2 cid = floor(grid);
      vec2 cuv = fract(grid);
      float h = hash21(cid);
      // Outer row: razor slashes / \ = *, inner rows: dense fire glyphs # % 8 0
      float gIdx = 11.0;
      if (vUv.y > 0.72) {
        gIdx = h < 0.34 ? 3.0 : (h < 0.66 ? 2.0 : 14.0);
      } else if (vUv.y > 0.36) {
        gIdx = h < 0.28 ? 11.0 : (h < 0.56 ? 12.0 : (h < 0.80 ? 10.0 : 9.0));
      } else {
        gIdx = h < 0.45 ? 14.0 : (h < 0.78 ? 15.0 : 1.0);
      }
      float ink = sampleSlashGlyph(gIdx, cuv);
      // Combine razor edge gleam with crisp individual ASCII characters
      glyphPattern = max(ink * 1.15, outerRazor * 0.78);
    }

    float alpha = inSpan * radialProfile * glyphPattern * uStrength;
    if (alpha < 0.03) discard;

    vec3 col = mix(uOuterColor, uCoreColor, clamp(outerRazor * 0.68 + headHot * 0.72, 0.0, 1.0));
    col *= (0.94 + 0.38 * headHot);
    gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.96));
  }
`;

const GROUND_BURST_FRAG = /* glsl */ `
  precision highp float;

  uniform float uProgress;
  uniform float uStrength;
  uniform vec3 uColor;

  varying vec2 vUv;

  void main() {
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    float angle = atan(p.y, p.x);
    float targetR = mix(0.14, 0.92, pow(uProgress, 0.65));
    float width = mix(0.18, 0.07, uProgress);
    float ring = exp(-pow((r - targetR) / max(width, 0.02), 2.0));
    float spokes = 0.68 + 0.32 * cos(angle * 8.0 + uProgress * 3.0);
    float alpha = ring * spokes * smoothstep(1.0, 0.84, r) * uStrength;
    if (alpha < 0.02) discard;

    gl_FragColor = vec4(uColor * (0.9 + 0.4 * ring), alpha * 0.88);
  }
`;

/**
 * Builds a curved 3D crescent ribbon arc in the XZ plane for sword slash trails.
 * u = 0..1 along sweep angle, v = 0..1 from inner radius to outer razor tip.
 */
function createSlashArcGeometry(
  innerRadius: number,
  outerRadius: number,
  sweepAngle: number,
  segments = 28
): THREE.BufferGeometry {
  const positions = new Float32Array((segments + 1) * 2 * 3);
  const normals = new Float32Array((segments + 1) * 2 * 3);
  const uvs = new Float32Array((segments + 1) * 2 * 2);
  const indices: number[] = [];

  const startAngle = -sweepAngle * 0.5;
  for (let i = 0; i <= segments; i++) {
    const u = i / segments;
    const ang = startAngle + u * sweepAngle;
    const sinA = Math.sin(ang);
    const cosA = Math.cos(ang);
    // Taper arc thickness at both ends for a razor crescent silhouette
    const crescent = Math.sin(u * Math.PI);
    const localInner = innerRadius + (outerRadius - innerRadius) * (1.0 - crescent) * 0.58;
    const localOuter = outerRadius * (0.86 + 0.14 * crescent);

    const v0 = i * 2;
    const v1 = v0 + 1;

    positions[v0 * 3] = sinA * localInner;
    positions[v0 * 3 + 1] = 0;
    positions[v0 * 3 + 2] = cosA * localInner;
    normals[v0 * 3 + 1] = 1;
    uvs[v0 * 2] = u;
    uvs[v0 * 2 + 1] = 0;

    positions[v1 * 3] = sinA * localOuter;
    positions[v1 * 3 + 1] = 0;
    positions[v1 * 3 + 2] = cosA * localOuter;
    normals[v1 * 3 + 1] = 1;
    uvs[v1 * 2] = u;
    uvs[v1 * 2 + 1] = 1;

    if (i < segments) {
      const a = v0;
      const b = v1;
      const c = v0 + 2;
      const d = v1 + 2;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

export interface LanternInstanceSpec {
  id: string;
  position: THREE.Vector3;
  rotationY?: number;
}

export interface HangingLanternSpec {
  id: string;
  localPosition: THREE.Vector3;
  worldLightPosition: THREE.Vector3;
  cordLength?: number;
}

export interface HeroAuraHandle {
  group: THREE.Group;
  setPreset: (preset: AuraPreset) => void;
  update: (dt: number, elapsedTime: number) => void;
}

export interface CrimsonAbilityHandle {
  group: THREE.Group;
  trigger: (worldPos: { x: number; y: number; z: number }) => void;
  isActive: () => boolean;
}

export interface SlashTrailHandle {
  group: THREE.Group;
  triggerSlash: (step: 1 | 2 | 3, worldPos: { x: number; y: number; z: number }, yaw: number) => void;
  triggerGroundBurst: (
    worldPos: { x: number; y: number; z: number },
    strength: number,
    tint?: 'dust' | 'dash'
  ) => void;
  isActive: () => boolean;
}

// Pre-allocated scratch helpers (zero per-frame GC)
const _tmpMat4 = new THREE.Matrix4();
const _tmpColor = new THREE.Color();
const _dummy = new THREE.Object3D();

/**
 * Layer 3: HDR Emissive FX Builder (batched for minimal draw calls + selective UnrealBloomPass).
 */
export class EmissiveFxBuilder {
  private readonly lightRegistry: SceneLightRegistry;
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly instancedMeshes: THREE.InstancedMesh[] = [];

  private readonly fireCrownMaterials: THREE.ShaderMaterial[] = [];
  private readonly haloRingMaterials: THREE.MeshBasicMaterial[] = [];
  private readonly shojiMaterials: THREE.ShaderMaterial[] = [];
  private readonly hangingLanternTimeMats: THREE.ShaderMaterial[] = [];
  private readonly hangingLanternLights: Array<{
    id: string;
    light: THREE.PointLight | null;
    baseThreeIntensity: number;
    baseRegistryIntensity: number;
    phase: number;
  }> = [];

  private stoneLanternCoresMesh: THREE.InstancedMesh | null = null;
  private readonly lanternEntries: Array<{
    id: string;
    instanceIndex: number;
    light: THREE.PointLight;
    baseThreeIntensity: number;
    baseRegistryIntensity: number;
    phase: number;
  }> = [];

  private heroAuraLightId: string | null = null;
  private heroAuraThreeLight: THREE.PointLight | null = null;
  private heroBladeThreeLight: THREE.PointLight | null = null;
  private readonly heroLightScratch = new THREE.Vector3();
  private auraPreset: AuraPreset = 'GOLDEN_FLAME';

  private abilityGroup: THREE.Group | null = null;
  private abilityPillarMesh: THREE.Mesh | null = null;
  private abilityInnerMesh: THREE.Mesh | null = null;
  private abilityRingMesh: THREE.Mesh | null = null;
  private abilityPillarMat: THREE.ShaderMaterial | null = null;
  private abilityRingMat: THREE.ShaderMaterial | null = null;
  private abilityThreeLight: THREE.PointLight | null = null;
  private readonly abilityLightPos = new THREE.Vector3();
  private abilityTimer = -1;
  private readonly abilityDuration = 1.35;

  // Combat slash arc + ground impact/dash burst state (zero GC)
  private slashGroup: THREE.Group | null = null;
  private slashPivot: THREE.Group | null = null;
  private slashMesh: THREE.Mesh | null = null;
  private slashMat: THREE.ShaderMaterial | null = null;
  private slashLight: THREE.PointLight | null = null;
  private readonly slashLightPos = new THREE.Vector3();
  private slashTimer = -1;
  private slashDuration = 0.28;
  private slashSpinRate = 0;

  private groundBurstMesh: THREE.Mesh | null = null;
  private groundBurstMat: THREE.ShaderMaterial | null = null;
  private groundBurstTimer = -1;
  private groundBurstDuration = 0.34;
  private groundBurstPeakStrength = 1.0;

  private disposed = false;

  constructor(lightRegistry: SceneLightRegistry) {
    this.lightRegistry = lightRegistry;
  }

  private trackGeo<T extends THREE.BufferGeometry>(geo: T): T {
    this.geometries.push(geo);
    return geo;
  }

  private trackMat<T extends THREE.Material>(mat: T): T {
    this.materials.push(mat);
    return mat;
  }

  public getAuraPreset(): AuraPreset {
    return this.auraPreset;
  }

  /**
   * Builds a custom translucent washi-paper Shoji ShaderMaterial calibrated for Micro-ASCII:
   * dark charred cedar kumiko mullions stay crisp against warm amber paper without blowing out.
   */
  public createShojiMaterial(
    gridX = 4,
    gridY = 6,
    fogHex = 0x030508,
    fogDensity = 0.022
  ): THREE.ShaderMaterial {
    const mat = this.trackMat(
      new THREE.ShaderMaterial({
        vertexShader: SHOJI_VERT,
        fragmentShader: SHOJI_FRAG,
        toneMapped: false,
        uniforms: {
          uTime: { value: 0 },
          uGridCount: { value: new THREE.Vector2(gridX, gridY) },
          // True golden-amber core (#ffd275) darkening cleanly to burnt orange (#b84a12) at lattice edges
          uCoreColor: { value: new THREE.Color(0xffd275).multiplyScalar(1.06) },
          uEdgeColor: { value: new THREE.Color(0xb84a12).multiplyScalar(0.84) },
          uFrameColor: { value: new THREE.Color(0x0a0503) },
          uFogColor: { value: new THREE.Color(fogHex) },
          uFogDensity: { value: fogDensity },
        },
      })
    );
    this.shojiMaterials.push(mat);
    return mat;
  }

  public setShojiFog(colorHex: number, density: number): void {
    for (let i = 0; i < this.shojiMaterials.length; i++) {
      (this.shojiMaterials[i].uniforms.uFogColor.value as THREE.Color).setHex(colorHex);
      this.shojiMaterials[i].uniforms.uFogDensity.value = density;
    }
  }

  /**
   * Builds 4 traditional hanging warm paper lanterns (chochin) batched into ONLY 2 InstancedMesh
   * draw calls (1 for cords+caps+tassels, 1 for glowing ribbed bodies) with GPU pendulum sway.
   */
  public createHangingEaveLanterns(
    specs: HangingLanternSpec[],
    scene: THREE.Scene
  ): THREE.Group {
    const group = new THREE.Group();
    if (specs.length === 0) return group;

    const cordLen = specs[0].cordLength ?? 0.42;
    const bodyY = -cordLen - 0.24;

    // 1. Merged non-emissive hardware geometry (cord + topCap + bottomCap + tassel)
    const cordGeo = new THREE.CylinderGeometry(0.012, 0.012, cordLen, 5);
    const capGeo = new THREE.CylinderGeometry(0.14, 0.17, 0.06, 10);
    const tasselGeo = new THREE.ConeGeometry(0.04, 0.14, 6);

    const hardwareEntries: MergeGeometryEntry[] = [
      {
        geometry: cordGeo,
        matrix: new THREE.Matrix4().makeTranslation(0, -cordLen * 0.5, 0),
      },
      {
        geometry: capGeo,
        matrix: new THREE.Matrix4().makeTranslation(0, bodyY + 0.24, 0),
      },
      {
        geometry: capGeo,
        matrix: new THREE.Matrix4().makeTranslation(0, bodyY - 0.24, 0),
      },
      {
        geometry: tasselGeo,
        matrix: new THREE.Matrix4()
          .makeTranslation(0, bodyY - 0.34, 0)
          .multiply(new THREE.Matrix4().makeRotationX(Math.PI)),
      },
    ];
    const mergedCapGeo = this.trackGeo(mergeNormalizedGeometries(hardwareEntries, false));
    cordGeo.dispose();
    capGeo.dispose();
    tasselGeo.dispose();

    const bodyGeo = this.trackGeo(new THREE.CylinderGeometry(0.16, 0.15, 0.44, 12, 1, false));
    bodyGeo.translate(0, bodyY, 0);

    const phases = new Float32Array(specs.length);
    for (let i = 0; i < specs.length; i++) {
      phases[i] = i * 1.75 + 0.6;
    }
    mergedCapGeo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phases, 1));
    bodyGeo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phases.slice(), 1));

    const capMat = this.trackMat(
      new THREE.ShaderMaterial({
        vertexShader: HANGING_LANTERN_BODY_VERT,
        fragmentShader: HANGING_LANTERN_CAP_FRAG,
        uniforms: { uTime: { value: 0 } },
      })
    );
    const bodyMat = this.trackMat(
      new THREE.ShaderMaterial({
        vertexShader: HANGING_LANTERN_BODY_VERT,
        fragmentShader: HANGING_LANTERN_BODY_FRAG,
        toneMapped: false,
        uniforms: { uTime: { value: 0 } },
      })
    );
    this.hangingLanternTimeMats.push(capMat, bodyMat);

    const capsInstanced = new THREE.InstancedMesh(mergedCapGeo, capMat, specs.length);
    const bodiesInstanced = new THREE.InstancedMesh(bodyGeo, bodyMat, specs.length);
    this.instancedMeshes.push(capsInstanced, bodiesInstanced);

    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i];
      _dummy.position.copy(spec.localPosition);
      _dummy.rotation.set(0, 0, 0);
      _dummy.scale.set(1, 1, 1);
      _dummy.updateMatrix();
      capsInstanced.setMatrixAt(i, _dummy.matrix);
      bodiesInstanced.setMatrixAt(i, _dummy.matrix);

      let threeLight: THREE.PointLight | null = null;
      if (i < 2) {
        threeLight = new THREE.PointLight(0xffa43c, 7.2, 9.5, 1.65);
        threeLight.position.copy(spec.worldLightPosition);
        scene.add(threeLight);
      }

      const baseRegistryIntensity = 1.15;
      this.lightRegistry.registerPointLight({
        id: spec.id,
        position: spec.worldLightPosition,
        color: 0xffa43c,
        intensity: baseRegistryIntensity,
        distance: 9.2,
        decay: 1.55,
      });

      this.hangingLanternLights.push({
        id: spec.id,
        light: threeLight,
        baseThreeIntensity: 7.2,
        baseRegistryIntensity,
        phase: phases[i],
      });
    }

    capsInstanced.instanceMatrix.needsUpdate = true;
    bodiesInstanced.instanceMatrix.needsUpdate = true;
    capsInstanced.computeBoundingSphere();
    bodiesInstanced.computeBoundingSphere();

    group.add(capsInstanced);
    group.add(bodiesInstanced);
    return group;
  }

  public createHeroHatAura(
    hatRadius: number,
    worldLightPos: THREE.Vector3,
    scene: THREE.Scene
  ): HeroAuraHandle {
    const group = new THREE.Group();

    const ringMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(1.12, 0.84, 0.28),
        toneMapped: false,
      })
    );
    this.haloRingMaterials.push(ringMat);

    const ringMesh = new THREE.Mesh(
      this.trackGeo(new THREE.TorusGeometry(hatRadius, 0.011, 10, 42)),
      ringMat
    );
    ringMesh.rotation.x = Math.PI * 0.5;
    group.add(ringMesh);

    const fireMat = this.trackMat(
      new THREE.ShaderMaterial({
        vertexShader: FIRE_CROWN_VERT,
        fragmentShader: FIRE_CROWN_FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
        uniforms: {
          uTime: { value: 0 },
          uCoreColor: { value: new THREE.Color(1.38, 1.18, 0.68) },
          uOuterColor: { value: new THREE.Color(1.08, 0.42, 0.08) },
          uIntensity: { value: 0.78 },
          uAuraMode: { value: 1.0 },
          uRiseSpeed: { value: 3.1 },
        },
      })
    );
    this.fireCrownMaterials.push(fireMat);

    const outerFlameGeo = this.trackGeo(
      new THREE.CylinderGeometry(hatRadius * 1.02, hatRadius * 0.99, 0.44, 36, 8, true)
    );
    outerFlameGeo.translate(0, 0.2, 0);
    const outerFlame = new THREE.Mesh(outerFlameGeo, fireMat);
    outerFlame.userData.skipNormalPass = true;
    group.add(outerFlame);

    const pointLight = new THREE.PointLight(0xffb347, 6.4, 9.8, 1.6);
    pointLight.position.copy(worldLightPos);
    scene.add(pointLight);
    this.heroAuraThreeLight = pointLight;
    this.heroAuraLightId = 'heroCrownAura';

    this.lightRegistry.registerPointLight({
      id: this.heroAuraLightId,
      position: worldLightPos,
      color: 0xffb347,
      intensity: 1.08,
      distance: 9.2,
      decay: 1.55,
    });

    const handle: HeroAuraHandle = {
      group,
      setPreset: (preset: AuraPreset) => this.setAuraPreset(preset),
      update: (dt: number, elapsedTime: number) => this.update(dt, elapsedTime),
    };

    this.setAuraPreset(this.auraPreset);
    return handle;
  }

  /**
   * Builds the protagonist's katana batched into 2 draw calls (merged dark metal hilt+tsuba+spine + HDR blade edge).
   */
  public createGlowingKatana(worldBladePos: THREE.Vector3, scene: THREE.Scene): THREE.Group {
    const sword = new THREE.Group();

    const metalMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x3b4454,
        roughness: 0.34,
        metalness: 0.72,
      })
    );
    const edgeHdrMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(2.05, 0.68, 1.02),
        toneMapped: false,
      })
    );

    const hiltGeo = new THREE.CylinderGeometry(0.032, 0.036, 0.44, 8);
    const tsubaGeo = new THREE.CylinderGeometry(0.11, 0.11, 0.03, 12);
    const spineGeo = new THREE.BoxGeometry(0.035, 1.98, 0.045);

    const mergedMetalGeo = this.trackGeo(
      mergeNormalizedGeometries(
        [
          { geometry: hiltGeo, matrix: new THREE.Matrix4().makeTranslation(0, -0.22, 0) },
          { geometry: tsubaGeo, matrix: new THREE.Matrix4().makeTranslation(0, 0.01, 0) },
          { geometry: spineGeo, matrix: new THREE.Matrix4().makeTranslation(-0.02, 1.02, 0) },
        ],
        true
      )
    );
    sword.add(new THREE.Mesh(mergedMetalGeo, metalMat));

    const glowingEdge = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.052, 2.02, 0.024)),
      edgeHdrMat
    );
    glowingEdge.position.set(0.024, 1.04, 0);
    sword.add(glowingEdge);

    const bladeLight = new THREE.PointLight(0xff8f1f, 6.8, 7.2, 1.6);
    bladeLight.position.copy(worldBladePos);
    scene.add(bladeLight);
    this.heroBladeThreeLight = bladeLight;

    this.lightRegistry.registerPointLight({
      id: 'heroKatanaGlow',
      position: worldBladePos,
      color: 0xff8f1f,
      intensity: 1.45,
      distance: 7.2,
      decay: 1.55,
    });

    return sword;
  }

  /**
   * Synchronizes the hero crown aura and katana lights to a moving protagonist (zero GC).
   */
  public syncHeroLights(x: number, y: number, z: number, yaw: number): void {
    this.heroLightScratch.set(x, y + 3.05, z);
    if (this.heroAuraThreeLight) {
      this.heroAuraThreeLight.position.copy(this.heroLightScratch);
    }
    if (this.heroAuraLightId) {
      this.lightRegistry.updatePointLight(this.heroAuraLightId, this.heroLightScratch);
    }

    const sinY = Math.sin(yaw);
    const cosY = Math.cos(yaw);
    // Local blade glow offset (right +0.92, forward +0.72) rotated by hero yaw
    const bx = x + cosY * 0.92 + sinY * 0.72;
    const bz = z - sinY * 0.92 + cosY * 0.72;
    this.heroLightScratch.set(bx, y + 1.35, bz);
    if (this.heroBladeThreeLight) {
      this.heroBladeThreeLight.position.copy(this.heroLightScratch);
    }
    this.lightRegistry.updatePointLight('heroKatanaGlow', this.heroLightScratch);
  }

  /**
   * Builds all traditional Japanese stone garden lanterns (Toro) batched into ONLY 2 draw calls:
   * 1 merged stone mesh for every base/shaft/platform/corner-post/roof/finial + 1 InstancedMesh for HDR cores.
   */
  public createStoneLanterns(
    specs: LanternInstanceSpec[],
    stoneMaterial: THREE.Material,
    scene: THREE.Scene
  ): THREE.Group {
    const group = new THREE.Group();
    if (specs.length === 0) return group;

    const baseGeo = new THREE.CylinderGeometry(0.36, 0.48, 0.28, 6);
    const shaftGeo = new THREE.CylinderGeometry(0.15, 0.19, 1.05, 6);
    const platformGeo = new THREE.CylinderGeometry(0.42, 0.28, 0.18, 6);
    const pillarGeo = new THREE.BoxGeometry(0.055, 0.44, 0.055);
    const roofGeo = new THREE.ConeGeometry(0.62, 0.38, 6);
    const finialGeo = new THREE.SphereGeometry(0.095, 10, 8);

    const pillarOffsets: Array<[number, number]> = [
      [-0.18, -0.18],
      [0.18, -0.18],
      [-0.18, 0.18],
      [0.18, 0.18],
    ];

    const stoneEntries: MergeGeometryEntry[] = [];
    const localMat = new THREE.Matrix4();

    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i];
      _dummy.position.copy(spec.position);
      _dummy.rotation.set(0, spec.rotationY ?? 0, 0);
      _dummy.scale.set(1, 1, 1);
      _dummy.updateMatrix();
      const lanternWorldMat = _dummy.matrix.clone();

      const pushPart = (geo: THREE.BufferGeometry, x: number, y: number, z: number) => {
        localMat.makeTranslation(x, y, z);
        stoneEntries.push({
          geometry: geo,
          matrix: lanternWorldMat.clone().multiply(localMat),
        });
      };

      pushPart(baseGeo, 0, 0.14, 0);
      pushPart(shaftGeo, 0, 0.78, 0);
      pushPart(platformGeo, 0, 1.38, 0);
      for (const [px, pz] of pillarOffsets) {
        pushPart(pillarGeo, px, 1.66, pz);
      }
      pushPart(roofGeo, 0, 2.06, 0);
      pushPart(finialGeo, 0, 2.3, 0);
    }

    const mergedStoneGeo = this.trackGeo(mergeNormalizedGeometries(stoneEntries, false));
    baseGeo.dispose();
    shaftGeo.dispose();
    platformGeo.dispose();
    pillarGeo.dispose();
    roofGeo.dispose();
    finialGeo.dispose();

    const mergedStoneMesh = new THREE.Mesh(mergedStoneGeo, stoneMaterial);
    group.add(mergedStoneMesh);

    const coreGeo = this.trackGeo(new THREE.BoxGeometry(0.34, 0.42, 0.34));
    const coreMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        toneMapped: false,
      })
    );
    const coresMesh = new THREE.InstancedMesh(coreGeo, coreMat, specs.length);
    this.stoneLanternCoresMesh = coresMesh;
    this.instancedMeshes.push(coresMesh);

    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i];
      _dummy.position.set(spec.position.x, spec.position.y + 1.66, spec.position.z);
      _dummy.rotation.set(0, spec.rotationY ?? 0, 0);
      _dummy.scale.set(1, 1, 1);
      _dummy.updateMatrix();
      coresMesh.setMatrixAt(i, _dummy.matrix);
      _tmpColor.setRGB(2.25, 1.38, 0.44);
      coresMesh.setColorAt(i, _tmpColor);

      const lightWorldPos = new THREE.Vector3(
        spec.position.x,
        spec.position.y + 1.72,
        spec.position.z
      );

      const threeLight = new THREE.PointLight(0xffa43c, 10.0, 9.0, 1.7);
      threeLight.position.copy(lightWorldPos);
      scene.add(threeLight);

      const baseRegistryIntensity = 0.85;
      this.lightRegistry.registerPointLight({
        id: spec.id,
        position: lightWorldPos,
        color: 0xffa43c,
        intensity: baseRegistryIntensity,
        distance: 6.8,
        decay: 1.65,
      });

      this.lanternEntries.push({
        id: spec.id,
        instanceIndex: i,
        light: threeLight,
        baseThreeIntensity: 10.0,
        baseRegistryIntensity,
        phase: i * 2.15 + 0.4,
      });
    }

    coresMesh.instanceMatrix.needsUpdate = true;
    if (coresMesh.instanceColor) coresMesh.instanceColor.needsUpdate = true;
    coresMesh.computeBoundingSphere();
    group.add(coresMesh);

    return group;
  }

  public createCrimsonAbility(scene: THREE.Scene): CrimsonAbilityHandle {
    const group = new THREE.Group();
    group.visible = false;

    const pillarMat = this.trackMat(
      new THREE.ShaderMaterial({
        vertexShader: CRIMSON_PILLAR_VERT,
        fragmentShader: CRIMSON_PILLAR_FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
        uniforms: {
          uTime: { value: 0 },
          uProgress: { value: 0 },
          uStrength: { value: 0 },
        },
      })
    );

    const outerPillarGeo = this.trackGeo(new THREE.CylinderGeometry(0.95, 1.15, 11.5, 22, 1, true));
    outerPillarGeo.translate(0, 5.75, 0);
    const outerPillar = new THREE.Mesh(outerPillarGeo, pillarMat);
    outerPillar.userData.skipNormalPass = true;
    outerPillar.renderOrder = 4;
    group.add(outerPillar);

    const innerPillarGeo = this.trackGeo(new THREE.CylinderGeometry(0.38, 0.52, 12.2, 16, 1, true));
    innerPillarGeo.translate(0, 6.1, 0);
    const innerPillar = new THREE.Mesh(innerPillarGeo, pillarMat);
    innerPillar.userData.skipNormalPass = true;
    innerPillar.renderOrder = 4;
    group.add(innerPillar);

    const ringMat = this.trackMat(
      new THREE.ShaderMaterial({
        vertexShader: SHOCKWAVE_RING_VERT,
        fragmentShader: SHOCKWAVE_RING_FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
        uniforms: {
          uProgress: { value: 0 },
          uStrength: { value: 0 },
        },
      })
    );

    const ringGeo = this.trackGeo(new THREE.PlaneGeometry(13.5, 13.5, 1, 1));
    ringGeo.rotateX(-Math.PI * 0.5);
    const ringMesh = new THREE.Mesh(ringGeo, ringMat);
    ringMesh.position.y = 0.08;
    ringMesh.userData.skipNormalPass = true;
    ringMesh.renderOrder = 4;
    group.add(ringMesh);

    const threeLight = new THREE.PointLight(0xff1e42, 0.0, 16.5, 1.45);
    scene.add(threeLight);

    this.lightRegistry.registerPointLight({
      id: 'crimsonAbilityLight',
      position: this.abilityLightPos,
      color: 0xff1e42,
      intensity: 0.0,
      distance: 16.0,
      decay: 1.4,
    });

    this.abilityGroup = group;
    this.abilityPillarMesh = outerPillar;
    this.abilityInnerMesh = innerPillar;
    this.abilityRingMesh = ringMesh;
    this.abilityPillarMat = pillarMat;
    this.abilityRingMat = ringMat;
    this.abilityThreeLight = threeLight;

    return {
      group,
      trigger: (worldPos) => this.triggerCrimsonAbility(worldPos),
      isActive: () => this.abilityTimer >= 0,
    };
  }

  public triggerCrimsonAbility(worldPos: { x: number; y: number; z: number }): void {
    if (!this.abilityGroup || !this.abilityPillarMat || !this.abilityRingMat) return;
    this.abilityGroup.position.set(worldPos.x, worldPos.y, worldPos.z);
    this.abilityGroup.visible = true;
    this.abilityTimer = 0.0;
    this.abilityLightPos.set(worldPos.x, worldPos.y + 2.4, worldPos.z);

    if (this.abilityThreeLight) {
      this.abilityThreeLight.position.copy(this.abilityLightPos);
      this.abilityThreeLight.intensity = 34.0;
    }
    this.lightRegistry.updatePointLight('crimsonAbilityLight', this.abilityLightPos, 3.85, 0xff1e42);
    this.abilityPillarMat.uniforms.uProgress.value = 0.0;
    this.abilityPillarMat.uniforms.uStrength.value = 1.0;
    this.abilityRingMat.uniforms.uProgress.value = 0.0;
    this.abilityRingMat.uniforms.uStrength.value = 1.0;
  }

  /**
   * Builds the 3D-to-ASCII emissive blade slash trail & landing/dash ground dust ring (max 2 DCs when active, 0 when idle).
   */
  public createSlashTrailFx(
    scene: THREE.Scene,
    spellAtlas?: GlyphAtlasGenerator
  ): SlashTrailHandle {
    const group = new THREE.Group();

    const slashPivot = new THREE.Group();
    slashPivot.visible = false;

    const slashGeo = this.trackGeo(createSlashArcGeometry(0.84, 2.75, Math.PI * 1.44, 32));
    const slashMat = this.trackMat(
      new THREE.ShaderMaterial({
        vertexShader: SLASH_ARC_VERT,
        fragmentShader: SLASH_ARC_FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
        uniforms: {
          uSpellAtlas: { value: spellAtlas ? spellAtlas.surfaceTexture : null },
          uHasAtlas: { value: spellAtlas ? 1.0 : 0.0 },
          uProgress: { value: 0 },
          uStrength: { value: 0 },
          uDirection: { value: 1.0 },
          uCoreColor: { value: new THREE.Color(1.48, 1.24, 0.56) },
          uOuterColor: { value: new THREE.Color(1.36, 0.28, 0.10) },
        },
      })
    );
    const slashMesh = new THREE.Mesh(slashGeo, slashMat);
    slashMesh.userData.skipNormalPass = true;
    slashMesh.renderOrder = 5;
    slashPivot.add(slashMesh);
    group.add(slashPivot);

    const groundBurstGeo = this.trackGeo(new THREE.PlaneGeometry(3.2, 3.2, 1, 1));
    groundBurstGeo.rotateX(-Math.PI * 0.5);
    const groundBurstMat = this.trackMat(
      new THREE.ShaderMaterial({
        vertexShader: SHOCKWAVE_RING_VERT,
        fragmentShader: GROUND_BURST_FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
        uniforms: {
          uProgress: { value: 0 },
          uStrength: { value: 0 },
          uColor: { value: new THREE.Color(0.55, 0.88, 1.08) },
        },
      })
    );
    const groundBurstMesh = new THREE.Mesh(groundBurstGeo, groundBurstMat);
    groundBurstMesh.visible = false;
    groundBurstMesh.userData.skipNormalPass = true;
    groundBurstMesh.renderOrder = 4;
    group.add(groundBurstMesh);

    const slashLight = new THREE.PointLight(0xff8f1f, 0, 10.5, 1.5);
    scene.add(slashLight);

    this.lightRegistry.registerPointLight({
      id: 'heroSlashLight',
      position: this.slashLightPos,
      color: 0xff8f1f,
      intensity: 0,
      distance: 10.5,
      decay: 1.5,
    });

    this.slashGroup = group;
    this.slashPivot = slashPivot;
    this.slashMesh = slashMesh;
    this.slashMat = slashMat;
    this.slashLight = slashLight;
    this.groundBurstMesh = groundBurstMesh;
    this.groundBurstMat = groundBurstMat;

    return {
      group,
      triggerSlash: (step, worldPos, yaw) => this.triggerSlash(step, worldPos, yaw),
      triggerGroundBurst: (worldPos, strength, tint) =>
        this.triggerGroundBurst(worldPos, strength, tint),
      isActive: () => this.slashTimer >= 0 || this.groundBurstTimer >= 0,
    };
  }

  public triggerSlash(
    step: 1 | 2 | 3,
    worldPos: { x: number; y: number; z: number },
    yaw: number
  ): void {
    if (!this.slashPivot || !this.slashMesh || !this.slashMat) return;

    this.slashPivot.position.set(worldPos.x, worldPos.y + 1.32, worldPos.z);
    this.slashPivot.rotation.set(0, yaw, 0);
    this.slashPivot.visible = true;

    const u = this.slashMat.uniforms;
    if (step === 1) {
      // Diagonal descending right-to-left golden-crimson ASCII cut
      this.slashMesh.rotation.set(0.22, 0.14, -0.46);
      this.slashMesh.scale.set(1.18, 1.0, 1.24);
      u.uDirection.value = 1.0;
      (u.uCoreColor.value as THREE.Color).setRGB(1.54, 1.28, 0.60);
      (u.uOuterColor.value as THREE.Color).setRGB(1.42, 0.32, 0.10);
      this.slashDuration = 0.30;
      this.slashSpinRate = -1.6;
    } else if (step === 2) {
      // Ascending reverse left-to-right counter flame slash
      this.slashMesh.rotation.set(-0.18, -0.12, 0.52);
      this.slashMesh.scale.set(1.26, 1.0, 1.32);
      u.uDirection.value = -1.0;
      (u.uCoreColor.value as THREE.Color).setRGB(1.56, 1.30, 0.64);
      (u.uOuterColor.value as THREE.Color).setRGB(1.46, 0.26, 0.10);
      this.slashDuration = 0.32;
      this.slashSpinRate = 1.9;
    } else {
      // Wide spinning horizontal finisher (blazing gold-crimson glyph arc)
      this.slashMesh.rotation.set(0.06, 0.0, 0.08);
      this.slashMesh.scale.set(1.52, 1.0, 1.52);
      u.uDirection.value = 1.0;
      (u.uCoreColor.value as THREE.Color).setRGB(1.62, 1.36, 0.68);
      (u.uOuterColor.value as THREE.Color).setRGB(1.50, 0.22, 0.10);
      this.slashDuration = 0.42;
      this.slashSpinRate = -4.2;
    }

    u.uProgress.value = 0;
    u.uStrength.value = 1.15;
    this.slashTimer = 0;

    const fx = Math.sin(yaw) * 1.15;
    const fz = Math.cos(yaw) * 1.15;
    this.slashLightPos.set(worldPos.x + fx, worldPos.y + 1.38, worldPos.z + fz);
    if (this.slashLight) {
      this.slashLight.position.copy(this.slashLightPos);
      this.slashLight.color.setHex(step === 3 ? 0xff5a18 : 0xff8f1f);
      this.slashLight.intensity = step === 3 ? 22.0 : 15.5;
    }
    this.lightRegistry.updatePointLight(
      'heroSlashLight',
      this.slashLightPos,
      step === 3 ? 2.5 : 1.85,
      step === 3 ? 0xff5a18 : 0xff8f1f
    );
  }

  public triggerGroundBurst(
    worldPos: { x: number; y: number; z: number },
    strength = 0.85,
    tint: 'dust' | 'dash' = 'dust'
  ): void {
    if (!this.groundBurstMesh || !this.groundBurstMat) return;
    this.groundBurstMesh.position.set(worldPos.x, worldPos.y + 0.06, worldPos.z);
    const scale = tint === 'dash' ? 1.42 : 0.78 + strength * 0.52;
    this.groundBurstMesh.scale.set(scale, 1, scale);
    this.groundBurstMesh.visible = true;

    const col = this.groundBurstMat.uniforms.uColor.value as THREE.Color;
    if (tint === 'dash') {
      col.setRGB(0.48, 0.92, 1.18);
    } else {
      col.setRGB(0.68, 0.78, 0.88);
    }
    const peak = tint === 'dash' ? Math.max(0.55, Math.min(0.92, strength * 0.9)) : Math.max(0.25, Math.min(0.75, strength * 0.65));
    this.groundBurstMat.uniforms.uProgress.value = 0;
    this.groundBurstMat.uniforms.uStrength.value = peak;
    this.groundBurstPeakStrength = peak;
    this.groundBurstDuration = tint === 'dash' ? 0.34 : 0.32;
    this.groundBurstTimer = 0;
  }

  public setAuraPreset(preset: AuraPreset): void {
    this.auraPreset = preset;
    const spec = getAuraPresetSpec(preset);

    for (let i = 0; i < this.fireCrownMaterials.length; i++) {
      const u = this.fireCrownMaterials[i].uniforms;
      (u.uCoreColor.value as THREE.Color).setRGB(spec.coreRgb[0], spec.coreRgb[1], spec.coreRgb[2]);
      (u.uOuterColor.value as THREE.Color).setRGB(spec.outerRgb[0], spec.outerRgb[1], spec.outerRgb[2]);
      u.uAuraMode.value = spec.modeIndex;
      u.uRiseSpeed.value = spec.riseSpeed;
    }

    for (let i = 0; i < this.haloRingMaterials.length; i++) {
      this.haloRingMaterials[i].color.setRGB(spec.ringRgb[0], spec.ringRgb[1], spec.ringRgb[2]);
    }

    if (this.heroAuraThreeLight) {
      this.heroAuraThreeLight.color.setHex(spec.primaryHex);
    }
    if (this.heroAuraLightId) {
      this.lightRegistry.updatePointLight(
        this.heroAuraLightId,
        undefined,
        undefined,
        spec.primaryHex
      );
    }
  }

  public setWireframe(wireframe: boolean): void {
    for (let i = 0; i < this.materials.length; i++) {
      const m = this.materials[i];
      if ('wireframe' in m) {
        (m as THREE.MeshBasicMaterial | THREE.MeshStandardMaterial | THREE.ShaderMaterial).wireframe =
          wireframe;
      }
    }
  }

  public update(_dt: number, elapsedTime: number): void {
    if (this.disposed) return;

    const spec = getAuraPresetSpec(this.auraPreset);
    const fastCrack =
      this.auraPreset === 'LIGHTNING_ARC'
        ? Math.sin(elapsedTime * 31.0) * 0.11 + Math.sin(elapsedTime * 53.0) * 0.06
        : Math.sin(elapsedTime * 12.3) * 0.032 + Math.sin(elapsedTime * 19.1) * 0.014;
    const auraPulse = 1.0 + Math.sin(elapsedTime * spec.pulseFreq) * spec.pulseAmp + fastCrack;
    for (let i = 0; i < this.fireCrownMaterials.length; i++) {
      this.fireCrownMaterials[i].uniforms.uTime.value = elapsedTime;
      this.fireCrownMaterials[i].uniforms.uIntensity.value = 0.86 * auraPulse;
    }

    if (this.heroAuraThreeLight) {
      this.heroAuraThreeLight.intensity = 6.4 * auraPulse;
    }
    if (this.heroAuraLightId) {
      this.lightRegistry.updatePointLight(this.heroAuraLightId, undefined, 1.08 * auraPulse);
    }

    for (let i = 0; i < this.shojiMaterials.length; i++) {
      this.shojiMaterials[i].uniforms.uTime.value = elapsedTime;
    }

    for (let i = 0; i < this.hangingLanternTimeMats.length; i++) {
      this.hangingLanternTimeMats[i].uniforms.uTime.value = elapsedTime;
    }

    for (let i = 0; i < this.hangingLanternLights.length; i++) {
      const entry = this.hangingLanternLights[i];
      const f =
        1.0 +
        Math.sin(elapsedTime * 5.2 + entry.phase) * 0.065 +
        Math.sin(elapsedTime * 11.7 + entry.phase * 1.7) * 0.03 +
        Math.sin(elapsedTime * 18.9 + entry.phase * 2.1) * 0.015;
      if (entry.light) {
        entry.light.intensity = entry.baseThreeIntensity * f;
      }
      this.lightRegistry.updatePointLight(entry.id, undefined, entry.baseRegistryIntensity * f);
    }

    if (this.lanternEntries.length > 0 && this.stoneLanternCoresMesh) {
      for (let i = 0; i < this.lanternEntries.length; i++) {
        const entry = this.lanternEntries[i];
        const f =
          1.0 +
          Math.sin(elapsedTime * 5.4 + entry.phase) * 0.07 +
          Math.sin(elapsedTime * 12.1 + entry.phase * 1.7) * 0.032 +
          Math.sin(elapsedTime * 19.6 + entry.phase * 2.4) * 0.014;
        entry.light.intensity = entry.baseThreeIntensity * f;
        _tmpColor.setRGB(2.25 * f, 1.38 * f, 0.44 * f);
        this.stoneLanternCoresMesh.setColorAt(entry.instanceIndex, _tmpColor);
        this.lightRegistry.updatePointLight(entry.id, undefined, entry.baseRegistryIntensity * f);
      }
      if (this.stoneLanternCoresMesh.instanceColor) {
        this.stoneLanternCoresMesh.instanceColor.needsUpdate = true;
      }
    }

    if (
      this.abilityTimer >= 0 &&
      this.abilityGroup &&
      this.abilityPillarMat &&
      this.abilityRingMat &&
      this.abilityPillarMesh &&
      this.abilityInnerMesh
    ) {
      this.abilityTimer += Math.max(0.001, _dt);
      const t = Math.min(1.0, this.abilityTimer / this.abilityDuration);
      const rise = Math.min(1.0, t / 0.14);
      const fade = Math.pow(1.0 - t, 1.35);
      const strength = rise * fade;

      const radScale = 0.55 + 0.72 * Math.sin(Math.min(1.0, t * 1.45) * Math.PI * 0.5);
      this.abilityPillarMesh.scale.set(radScale, 0.45 + 0.65 * rise, radScale);
      this.abilityInnerMesh.scale.set(radScale * 0.85, 0.6 + 0.5 * rise, radScale * 0.85);

      this.abilityPillarMat.uniforms.uTime.value = elapsedTime;
      this.abilityPillarMat.uniforms.uProgress.value = t;
      this.abilityPillarMat.uniforms.uStrength.value = strength;

      this.abilityRingMat.uniforms.uProgress.value = t;
      this.abilityRingMat.uniforms.uStrength.value = fade * 1.15;

      const flicker = 0.92 + 0.16 * Math.sin(elapsedTime * 34.0);
      if (this.abilityThreeLight) {
        this.abilityThreeLight.intensity = 38.0 * strength * flicker;
      }
      this.lightRegistry.updatePointLight(
        'crimsonAbilityLight',
        this.abilityLightPos,
        4.1 * strength * flicker
      );

      if (this.abilityTimer >= this.abilityDuration) {
        this.abilityTimer = -1;
        this.abilityGroup.visible = false;
        if (this.abilityThreeLight) this.abilityThreeLight.intensity = 0;
        this.lightRegistry.updatePointLight('crimsonAbilityLight', undefined, 0);
      }
    }

    // Update 3D-to-ASCII emissive combat slash arc
    if (this.slashTimer >= 0 && this.slashPivot && this.slashMesh && this.slashMat) {
      const safeDt = Math.max(0.001, Math.min(_dt, 0.05));
      this.slashTimer += safeDt;
      const t = Math.min(1.0, this.slashTimer / this.slashDuration);
      const fade = Math.sin(Math.min(1.0, t / 0.22) * Math.PI * 0.5) * Math.pow(1.0 - t, 1.15);
      this.slashMat.uniforms.uProgress.value = t;
      this.slashMat.uniforms.uStrength.value = fade * 1.25;
      this.slashMesh.rotation.y += this.slashSpinRate * safeDt;

      if (this.slashLight) {
        this.slashLight.intensity = 22.0 * fade;
      }
      this.lightRegistry.updatePointLight('heroSlashLight', this.slashLightPos, 2.5 * fade);

      if (this.slashTimer >= this.slashDuration) {
        this.slashTimer = -1;
        this.slashPivot.visible = false;
        if (this.slashLight) this.slashLight.intensity = 0;
        this.lightRegistry.updatePointLight('heroSlashLight', undefined, 0);
      }
    }

    // Update landing / dash ground burst ring
    if (this.groundBurstTimer >= 0 && this.groundBurstMesh && this.groundBurstMat) {
      const safeDt = Math.max(0.001, Math.min(_dt, 0.05));
      this.groundBurstTimer += safeDt;
      const t = Math.min(1.0, this.groundBurstTimer / this.groundBurstDuration);
      const fade = Math.pow(1.0 - t, 1.4) * this.groundBurstPeakStrength;
      this.groundBurstMat.uniforms.uProgress.value = t;
      this.groundBurstMat.uniforms.uStrength.value = fade;

      if (this.groundBurstTimer >= this.groundBurstDuration) {
        this.groundBurstTimer = -1;
        this.groundBurstMesh.visible = false;
      }
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (let i = 0; i < this.instancedMeshes.length; i++) {
      this.instancedMeshes[i].dispose();
    }
    this.instancedMeshes.length = 0;
    for (let i = 0; i < this.geometries.length; i++) {
      this.geometries[i].dispose();
    }
    for (let i = 0; i < this.materials.length; i++) {
      this.materials[i].dispose();
    }
    this.fireCrownMaterials.length = 0;
    this.haloRingMaterials.length = 0;
    this.shojiMaterials.length = 0;
    this.hangingLanternTimeMats.length = 0;
    this.hangingLanternLights.length = 0;
    this.lanternEntries.length = 0;
  }
}

export { _tmpMat4 };
