import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { AsciiSurfaceMaterial, SceneLightRegistry } from './AsciiSurfaceMaterial';
import { GlyphAtlasGenerator } from './GlyphAtlasGenerator';
import { ProceduralPbrTextureSet } from './ProceduralTextureLibrary';
import {
  BannerSpec,
  BrazierSpec,
  FountainSpec,
  computeBrazierFlicker,
  computeSpellZoomMultiplier,
} from './asciiMath';

export type { BannerSpec, BrazierSpec, FountainSpec };
export { computeBrazierFlicker, computeSpellZoomMultiplier };

export interface CinematicPropsSystemOptions {
  lightRegistry: SceneLightRegistry;
  stoneAtlas: GlyphAtlasGenerator;
  flameAtlas: GlyphAtlasGenerator;
  waterAtlas: GlyphAtlasGenerator;
  stonePbr?: ProceduralPbrTextureSet;
  maxFountains?: number;
  maxBraziers?: number;
  maxBanners?: number;
  /** Max concurrent flickering PointLights registered directly by braziers (respects 12-light shader cap). */
  maxBrazierLights?: number;
}

function normalizeGeometryForMerge(raw: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = raw.index ? raw.toNonIndexed() : raw.clone();
  if (!g.getAttribute('normal')) {
    g.computeVertexNormals();
  }
  const pos = g.getAttribute('position');
  if (!g.getAttribute('uv')) {
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(pos.count * 2), 2));
  }
  // Keep only position, normal, uv, color (optional) consistently
  const keep = new Set(['position', 'normal', 'uv', 'color']);
  for (const name of Object.keys(g.attributes)) {
    if (!keep.has(name)) {
      g.deleteAttribute(name);
    }
  }
  raw.dispose();
  return g;
}

function fillVertexColor(geom: THREE.BufferGeometry, r: number, g: number, b: number): void {
  const count = geom.getAttribute('position').count;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    colors[i * 3] = r;
    colors[i * 3 + 1] = g;
    colors[i * 3 + 2] = b;
  }
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

/**
 * Builds a single merged circular tiered stone fountain basin with carved outer curb,
 * stepped inner basin floor, central lotus plinth, upper catch bowl, and spout nozzle.
 */
function buildFountainBasinGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  // Outer octagonal-smooth stone plinth base
  const plinth = new THREE.CylinderGeometry(1.74, 1.92, 0.24, 16);
  plinth.translate(0, 0.12, 0);
  parts.push(normalizeGeometryForMerge(plinth));

  // Carved outer basin wall ring (hollow built from 16 segmented curb stones so inside stays recessed)
  const rimSegs = 16;
  const rimRadius = 1.54;
  const segLen = (2 * Math.PI * rimRadius) / rimSegs + 0.08;
  for (let i = 0; i < rimSegs; i++) {
    const a = (i / rimSegs) * Math.PI * 2;
    const wall = new THREE.BoxGeometry(segLen, 0.56, 0.26);
    wall.rotateY(-a + Math.PI * 0.5);
    wall.translate(Math.cos(a) * rimRadius, 0.44, Math.sin(a) * rimRadius);
    parts.push(normalizeGeometryForMerge(wall));

    const cap = new THREE.BoxGeometry(segLen * 1.04, 0.11, 0.34);
    cap.rotateY(-a + Math.PI * 0.5);
    cap.translate(Math.cos(a) * rimRadius, 0.76, Math.sin(a) * rimRadius);
    parts.push(normalizeGeometryForMerge(cap));
  }

  // Recessed wet stone basin floor
  const floor = new THREE.CylinderGeometry(1.48, 1.48, 0.12, 16);
  floor.translate(0, 0.22, 0);
  parts.push(normalizeGeometryForMerge(floor));

  // Central carved pedestal column + upper lotus tier + vertical nozzle
  const pedBase = new THREE.CylinderGeometry(0.46, 0.58, 0.34, 12);
  pedBase.translate(0, 0.42, 0);
  parts.push(normalizeGeometryForMerge(pedBase));

  const shaft = new THREE.CylinderGeometry(0.24, 0.32, 1.02, 12);
  shaft.translate(0, 1.04, 0);
  parts.push(normalizeGeometryForMerge(shaft));

  const upperBowl = new THREE.CylinderGeometry(0.68, 0.30, 0.26, 12);
  upperBowl.translate(0, 1.54, 0);
  parts.push(normalizeGeometryForMerge(upperBowl));

  const spout = new THREE.CylinderGeometry(0.11, 0.19, 0.48, 10);
  spout.translate(0, 1.84, 0);
  parts.push(normalizeGeometryForMerge(spout));

  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!merged) {
    throw new Error('Failed to merge fountain basin geometry');
  }
  return merged;
}

/**
 * Builds merged animated cyan ASCII water geometry per fountain:
 * - vertex color r = 0: circular basin water disc (concentric cyan ripple rings)
 * - vertex color r = 1: 8 arched parabolic jet ribbons + 2 crossed central rising plume curtains
 */
function buildFountainWaterGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  // 1. Basin water surface disc (r = 0)
  const disc = new THREE.CircleGeometry(1.42, 24);
  disc.rotateX(-Math.PI * 0.5);
  disc.translate(0, 0.62, 0);
  const discNorm = normalizeGeometryForMerge(disc);
  fillVertexColor(discNorm, 0.0, 0.0, 1.0);
  parts.push(discNorm);

  // Upper catch bowl shimmering disc (r = 0, smaller scale encoded in g = 1)
  const upperDisc = new THREE.CircleGeometry(0.56, 16);
  upperDisc.rotateX(-Math.PI * 0.5);
  upperDisc.translate(0, 1.66, 0);
  const upperNorm = normalizeGeometryForMerge(upperDisc);
  fillVertexColor(upperNorm, 0.0, 1.0, 1.0);
  parts.push(upperNorm);

  // 2. Central vertical rising ASCII water plume (crossed quads, r = 1, g = 0)
  for (let k = 0; k < 2; k++) {
    const plume = new THREE.PlaneGeometry(0.38, 0.92, 1, 6);
    plume.rotateY((k * Math.PI) / 2);
    plume.translate(0, 2.34, 0);
    const plumeNorm = normalizeGeometryForMerge(plume);
    fillVertexColor(plumeNorm, 1.0, 0.0, 1.0);
    parts.push(plumeNorm);
  }

  // 3. 8 Parabolic arching water streams from spout/upper bowl into lower basin (r = 1, g = 1)
  const jetCount = 8;
  const segs = 10;
  for (let j = 0; j < jetCount; j++) {
    const angle = (j / jetCount) * Math.PI * 2;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    // Perpendicular horizontal vector for ribbon width
    const px = -sinA;
    const pz = cosA;

    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const colors: number[] = [];

    const startR = 0.14;
    const endR = 1.08 + (j % 2) * 0.14;
    const startY = 2.02;
    const peakLift = 0.42 + (j % 2) * 0.08;
    const endY = 0.60;

    const sampleArc = (t: number): [number, number, number] => {
      const rad = startR + (endR - startR) * t;
      const baseY = startY + (endY - startY) * (t * t);
      const archY = baseY + Math.sin(t * Math.PI) * peakLift;
      return [cosA * rad, archY, sinA * rad];
    };

    for (let s = 0; s < segs; s++) {
      const t0 = s / segs;
      const t1 = (s + 1) / segs;
      const [x0, y0, z0] = sampleArc(t0);
      const [x1, y1, z1] = sampleArc(t1);
      const w0 = 0.095 + t0 * 0.09;
      const w1 = 0.095 + t1 * 0.09;

      // Two triangles forming quad strip
      const v00 = [x0 - px * w0, y0, z0 - pz * w0];
      const v01 = [x0 + px * w0, y0, z0 + pz * w0];
      const v10 = [x1 - px * w1, y1, z1 - pz * w1];
      const v11 = [x1 + px * w1, y1, z1 + pz * w1];

      const pushVert = (v: number[], u: number, vv: number) => {
        positions.push(v[0], v[1], v[2]);
        normals.push(cosA, 0.45, sinA);
        uvs.push(u, vv);
        colors.push(1.0, 1.0, j / jetCount);
      };

      pushVert(v00, 0, t0);
      pushVert(v01, 1, t0);
      pushVert(v11, 1, t1);

      pushVert(v00, 0, t0);
      pushVert(v11, 1, t1);
      pushVert(v10, 0, t1);
    }

    const jetGeom = new THREE.BufferGeometry();
    jetGeom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    jetGeom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    jetGeom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    jetGeom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    parts.push(jetGeom);
  }

  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!merged) {
    throw new Error('Failed to merge fountain water geometry');
  }
  return merged;
}

/**
 * Builds a single merged wrought-iron tripod brazier pedestal & fluted fire bowl.
 */
function buildBrazierStandGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  // Heavy circular foot ring
  const foot = new THREE.CylinderGeometry(0.42, 0.48, 0.12, 10);
  foot.translate(0, 0.06, 0);
  parts.push(normalizeGeometryForMerge(foot));

  // 3 splayed iron tripod legs + forged collar
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    const leg = new THREE.BoxGeometry(0.11, 1.05, 0.11);
    leg.rotateZ(0.14);
    leg.rotateY(a);
    leg.translate(Math.cos(a) * 0.25, 0.56, Math.sin(a) * 0.25);
    parts.push(normalizeGeometryForMerge(leg));
  }

  const collar = new THREE.CylinderGeometry(0.24, 0.26, 0.16, 10);
  collar.translate(0, 0.62, 0);
  parts.push(normalizeGeometryForMerge(collar));

  // Flared iron fire bowl & ornate rim flange
  const bowl = new THREE.CylinderGeometry(0.56, 0.26, 0.36, 10);
  bowl.translate(0, 1.12, 0);
  parts.push(normalizeGeometryForMerge(bowl));

  const rim = new THREE.CylinderGeometry(0.64, 0.56, 0.09, 10);
  rim.translate(0, 1.32, 0);
  parts.push(normalizeGeometryForMerge(rim));

  // Dark charcoal ember bed mound inside bowl
  const embers = new THREE.CylinderGeometry(0.46, 0.52, 0.12, 10);
  embers.translate(0, 1.33, 0);
  parts.push(normalizeGeometryForMerge(embers));

  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!merged) {
    throw new Error('Failed to merge brazier stand geometry');
  }
  return merged;
}

/**
 * Builds 3 crossed vertical flame planes rising from the brazier fire bowl.
 */
function buildBrazierFlameGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 3; i++) {
    const plane = new THREE.PlaneGeometry(0.96, 1.36, 1, 5);
    plane.rotateY((i * Math.PI) / 3);
    plane.translate(0, 1.98, 0);
    const norm = normalizeGeometryForMerge(plane);
    fillVertexColor(norm, i / 3, 1.0, 1.0);
    parts.push(norm);
  }
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!merged) {
    throw new Error('Failed to merge brazier flame geometry');
  }
  return merged;
}

/**
 * Builds a tall crimson runic hanging banner mounted on a dark iron pole & crossbar.
 * vertex color b = 0: iron pole/crossbar/finial (rigid)
 * vertex color b = 1: crimson banner cloth (animated cloth wind wave pinned at uv.y = 1)
 */
function buildRunicBannerGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  // Vertical iron pole (offset slightly to one side so banner hangs cleanly)
  const pole = new THREE.CylinderGeometry(0.055, 0.072, 4.15, 8);
  pole.translate(-0.52, 2.075, 0);
  const poleNorm = normalizeGeometryForMerge(pole);
  fillVertexColor(poleNorm, 0.25, 0.25, 0.0);
  parts.push(poleNorm);

  // Stone/iron socket foot
  const socket = new THREE.CylinderGeometry(0.15, 0.21, 0.28, 8);
  socket.translate(-0.52, 0.14, 0);
  const socketNorm = normalizeGeometryForMerge(socket);
  fillVertexColor(socketNorm, 0.22, 0.22, 0.0);
  parts.push(socketNorm);

  // Top horizontal banner crossbar
  const crossbar = new THREE.CylinderGeometry(0.042, 0.042, 1.24, 8);
  crossbar.rotateZ(Math.PI * 0.5);
  crossbar.translate(0.02, 3.84, 0);
  const crossNorm = normalizeGeometryForMerge(crossbar);
  fillVertexColor(crossNorm, 0.3, 0.28, 0.0);
  parts.push(crossNorm);

  // Top spearhead finial
  const finial = new THREE.ConeGeometry(0.095, 0.34, 6);
  finial.translate(-0.52, 4.28, 0);
  const finialNorm = normalizeGeometryForMerge(finial);
  fillVertexColor(finialNorm, 0.9, 0.72, 0.0);
  parts.push(finialNorm);

  // Subdivided hanging crimson cloth panel (pinned at y = 3.82, hem at y = 1.42)
  const cloth = new THREE.PlaneGeometry(0.96, 2.38, 4, 10);
  cloth.translate(0.05, 2.63, 0);
  const clothNorm = normalizeGeometryForMerge(cloth);
  fillVertexColor(clothNorm, 1.0, 0.2, 1.0);
  parts.push(clothNorm);

  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!merged) {
    throw new Error('Failed to merge runic banner geometry');
  }
  return merged;
}

const FOUNTAIN_WATER_VERT = /* glsl */ `
  attribute vec3 color;
  uniform float uTime;

  varying vec2 vUv;
  varying vec3 vColorTag;
  varying vec3 vWorldPos;
  varying float vViewDist;

  void main() {
    vUv = uv;
    vColorTag = color;
    vec3 pos = position;

    // Gentle living pulsation on water jets (r > 0.5)
    if (color.r > 0.5) {
      float sway = sin(uTime * 5.2 + uv.y * 7.5 + color.b * 6.2831) * 0.028 * uv.y;
      pos.x += sway;
      pos.z += cos(uTime * 4.7 + uv.y * 6.5 + color.b * 6.2831) * 0.028 * uv.y;
    }

    vec4 worldPos = vec4(pos, 1.0);
    #ifdef USE_INSTANCING
      worldPos = instanceMatrix * worldPos;
    #endif
    worldPos = modelMatrix * worldPos;
    vWorldPos = worldPos.xyz;

    vec4 mvPosition = viewMatrix * worldPos;
    vViewDist = -mvPosition.z;
    gl_Position = projectionMatrix * mvPosition;
  }
`;

const FOUNTAIN_WATER_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uGlyphAtlas;
  uniform float uGlyphCount;
  uniform float uTime;
  uniform vec3 uFogColor;
  uniform float uFogDensity;

  varying vec2 vUv;
  varying vec3 vColorTag;
  varying vec3 vWorldPos;
  varying float vViewDist;

  float hash21(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.5);
    return fract(p.x * p.y);
  }

  void main() {
    float fogFactor = clamp(1.0 - exp(-uFogDensity * uFogDensity * vViewDist * vViewDist), 0.0, 1.0);
    float maxIdx = max(uGlyphCount - 1.0, 1.0);

    if (vColorTag.r < 0.5) {
      // Basin water surface: concentric expanding cyan-silver ASCII ripple rings
      vec2 centered = (vUv - 0.5) * 2.0;
      float r = length(centered);
      if (r > 1.0) discard;

      float gridRes = vColorTag.g > 0.5 ? 12.0 : 24.0;
      vec2 grid = vUv * gridRes;
      vec2 cellId = floor(grid);
      vec2 localUv = fract(grid);

      float ringWave = sin(r * 19.0 - uTime * 4.4) * 0.5 + 0.5;
      float secondaryRing = sin(r * 31.0 - uTime * 6.2 + 1.4) * 0.5 + 0.5;
      float splashZone = exp(-pow((r - 0.76) / 0.14, 2.0)) * (vColorTag.g > 0.5 ? 0.35 : 0.95);
      float intensity = clamp(ringWave * 0.58 + secondaryRing * 0.24 + splashZone * 0.72, 0.0, 1.0);

      float glyphIdx = clamp(floor(mix(1.0, min(maxIdx, 11.0), intensity)), 0.0, maxIdx);
      vec2 safeUv = mix(vec2(0.08), vec2(0.92), localUv);
      float mask = smoothstep(0.32, 0.66, texture2D(uGlyphAtlas, vec2((glyphIdx + safeUv.x) / uGlyphCount, safeUv.y)).r);

      vec3 deepCyan = vec3(0.03, 0.11, 0.17);
      vec3 brightCyan = vec3(0.40, 0.95, 1.18);
      vec3 foamWhite = vec3(0.84, 0.99, 1.18);
      vec3 ink = mix(brightCyan, foamWhite, smoothstep(0.55, 0.95, intensity));
      vec3 col = mix(deepCyan, ink, mask * (0.45 + 0.55 * intensity));
      col = mix(col, uFogColor, fogFactor);
      gl_FragColor = vec4(col, 0.92);
      return;
    }

    // Parabolic water jet ribbons & central rising plume (flowing ASCII characters ':', '|', '.', '~', 'o')
    float flowSpeed = vColorTag.g > 0.5 ? 2.55 : -2.95;
    vec2 colsRows = vColorTag.g > 0.5 ? vec2(3.0, 14.0) : vec2(4.0, 10.0);
    vec2 flowUv = vec2(vUv.x * colsRows.x, vUv.y * colsRows.y - uTime * flowSpeed + vColorTag.b * 7.0);
    vec2 cellId = floor(flowUv);
    vec2 localUv = fract(flowUv);

    float edgeFade = smoothstep(0.0, 0.28, vUv.x) * (1.0 - smoothstep(0.72, 1.0, vUv.x));
    float tipFade = smoothstep(0.0, 0.12, vUv.y) * (1.0 - smoothstep(0.88, 1.0, vUv.y));
    float rnd = hash21(cellId);
    float dropPulse = sin(vUv.y * 14.0 - uTime * 9.0 + vColorTag.b * 6.2831) * 0.5 + 0.5;
    float lum = clamp((0.42 + 0.44 * dropPulse + 0.20 * rnd) * edgeFade, 0.0, 1.0);

    float glyphIdx = clamp(floor(mix(2.0, min(maxIdx, 12.0), lum)), 0.0, maxIdx);
    vec2 safeUv = mix(vec2(0.08), vec2(0.92), localUv);
    float glyphMask = smoothstep(0.28, 0.64, texture2D(uGlyphAtlas, vec2((glyphIdx + safeUv.x) / uGlyphCount, safeUv.y)).r);

    float alpha = glyphMask * edgeFade * tipFade * (0.62 + 0.38 * dropPulse);
    if (alpha < 0.06) discard;

    vec3 streamCyan = vec3(0.36, 0.92, 1.16);
    vec3 mistWhite = vec3(0.88, 0.98, 1.18);
    vec3 col = mix(streamCyan, mistWhite, smoothstep(0.45, 0.92, lum + (1.0 - vUv.y) * 0.25));
    col = mix(col, uFogColor, fogFactor);
    gl_FragColor = vec4(col, alpha * 0.95);
  }
`;

const BRAZIER_FLAME_VERT = /* glsl */ `
  attribute vec3 color;
  uniform float uTime;

  varying vec2 vUv;
  varying float vPlaneSeed;
  varying float vInstancePhase;
  varying float vViewDist;

  void main() {
    vUv = uv;
    vPlaneSeed = color.r;

    vec3 instOrigin = vec3(0.0);
    #ifdef USE_INSTANCING
      instOrigin = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
    #endif
    float phase = fract(sin(dot(instOrigin.xz, vec2(12.9898, 78.233))) * 43758.5453) * 6.2831;
    vInstancePhase = phase;

    vec3 pos = position;
    float rise = clamp(uv.y, 0.0, 1.0);
    float curl = sin(uTime * 7.8 + rise * 5.2 + phase + color.r * 2.1) * 0.11 * rise * rise;
    float breathe = 1.0 + sin(uTime * 11.4 + phase) * 0.06 * rise;
    pos.x = pos.x * (1.0 - rise * 0.42) + curl;
    pos.z = pos.z * (1.0 - rise * 0.42) + cos(uTime * 6.9 + rise * 4.8 + phase) * 0.09 * rise * rise;
    pos.y = 1.30 + (pos.y - 1.30) * breathe;

    vec4 worldPos = vec4(pos, 1.0);
    #ifdef USE_INSTANCING
      worldPos = instanceMatrix * worldPos;
    #endif
    worldPos = modelMatrix * worldPos;

    vec4 mvPosition = viewMatrix * worldPos;
    vViewDist = -mvPosition.z;
    gl_Position = projectionMatrix * mvPosition;
  }
`;

const BRAZIER_FLAME_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uGlyphAtlas;
  uniform float uGlyphCount;
  uniform float uTime;
  uniform vec3 uFogColor;
  uniform float uFogDensity;

  varying vec2 vUv;
  varying float vPlaneSeed;
  varying float vInstancePhase;
  varying float vViewDist;

  float hash21(vec2 p) {
    p = fract(p * vec2(234.34, 435.345));
    p += dot(p, p + 34.23);
    return fract(p.x * p.y);
  }

  void main() {
    float cx = abs(vUv.x - 0.5) * 2.0;
    float coneWidth = mix(0.95, 0.18, pow(max(vUv.y, 0.0001), 0.72));
    float radial = 1.0 - smoothstep(coneWidth * 0.42, coneWidth, cx);
    float vertical = smoothstep(0.0, 0.14, vUv.y) * (1.0 - smoothstep(0.58, 1.0, vUv.y));
    float body = radial * vertical;
    if (body < 0.04) discard;

    // Dense rising ASCII fire glyphs ('*', '#', '^', '%', ':')
    vec2 grid = vec2(vUv.x * 6.0, vUv.y * 8.5 - uTime * 3.8 + vInstancePhase);
    vec2 cellId = floor(grid);
    vec2 localUv = fract(grid);

    float spark = hash21(cellId + vec2(floor(vPlaneSeed * 7.0), 0.0));
    float heat = clamp(body * (0.78 + 0.45 * spark) + (1.0 - vUv.y) * 0.35 * radial, 0.0, 1.0);

    float maxIdx = max(uGlyphCount - 1.0, 1.0);
    float glyphIdx = clamp(floor(mix(1.0, maxIdx, heat)), 0.0, maxIdx);
    vec2 safeUv = mix(vec2(0.08), vec2(0.92), localUv);
    float glyphMask = smoothstep(0.26, 0.62, texture2D(uGlyphAtlas, vec2((glyphIdx + safeUv.x) / uGlyphCount, safeUv.y)).r);

    // Rich fire gradient: hot gold-white base -> vivid amber-orange -> crimson tips (kept disciplined against bloom blowout)
    vec3 crimsonTip = vec3(0.96, 0.18, 0.05);
    vec3 flameOrange = vec3(1.18, 0.48, 0.09);
    vec3 coreGold = vec3(1.26, 0.88, 0.34);

    vec3 col = mix(crimsonTip, flameOrange, smoothstep(0.18, 0.58, heat));
    col = mix(col, coreGold, smoothstep(0.62, 0.96, heat * (1.0 - vUv.y * 0.45)));

    float alpha = clamp((glyphMask * 0.92 + body * 0.22) * radial * vertical, 0.0, 1.0);
    if (alpha < 0.05) discard;

    float fogFactor = clamp(1.0 - exp(-uFogDensity * uFogDensity * vViewDist * vViewDist), 0.0, 1.0);
    col = mix(col, uFogColor, fogFactor * 0.72);
    gl_FragColor = vec4(col * (0.85 + 0.35 * glyphMask), alpha);
  }
`;

const RUNIC_BANNER_VERT = /* glsl */ `
  attribute vec3 color;
  uniform float uTime;
  uniform float uWindStrength;

  varying vec2 vUv;
  varying vec3 vColorTag;
  varying float vWaveCrest;
  varying float vViewDist;

  void main() {
    vUv = uv;
    vColorTag = color;

    vec3 instOrigin = vec3(0.0);
    #ifdef USE_INSTANCING
      instOrigin = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
    #endif
    float phase = instOrigin.x * 0.37 + instOrigin.z * 0.29;

    vec3 pos = position;
    float waveCrest = 0.0;

    // Only animate cloth vertices (color.b > 0.5); top edge uv.y = 1 stays pinned to crossbar
    if (color.b > 0.5) {
      float hang = clamp(1.0 - uv.y, 0.0, 1.0);
      float flex = hang * sqrt(max(hang, 0.0));
      float primary = sin(uTime * 2.55 - uv.y * 4.2 + phase);
      float ripple = sin(uTime * 4.4 + uv.x * 5.0 - uv.y * 6.5 + phase * 1.7) * 0.35;
      float amp = (0.14 + 0.16 * uWindStrength) * flex;
      pos.z += (primary + ripple) * amp;
      pos.x += sin(uTime * 1.9 + phase) * 0.045 * flex;
      waveCrest = primary * 0.65 + ripple;
    }
    vWaveCrest = waveCrest;

    vec4 worldPos = vec4(pos, 1.0);
    #ifdef USE_INSTANCING
      worldPos = instanceMatrix * worldPos;
    #endif
    worldPos = modelMatrix * worldPos;

    vec4 mvPosition = viewMatrix * worldPos;
    vViewDist = -mvPosition.z;
    gl_Position = projectionMatrix * mvPosition;
  }
`;

const RUNIC_BANNER_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uGlyphAtlas;
  uniform float uGlyphCount;
  uniform vec3 uFogColor;
  uniform float uFogDensity;

  varying vec2 vUv;
  varying vec3 vColorTag;
  varying float vWaveCrest;
  varying float vViewDist;

  void main() {
    float fogFactor = clamp(1.0 - exp(-uFogDensity * uFogDensity * vViewDist * vViewDist), 0.0, 1.0);

    // Rigid iron pole, crossbar & golden spearhead finial
    if (vColorTag.b < 0.5) {
      vec3 poleBase = mix(vec3(0.08, 0.11, 0.16), vec3(0.86, 0.66, 0.22), smoothstep(0.5, 0.85, vColorTag.r));
      vec3 outCol = mix(poleBase, uFogColor, fogFactor);
      gl_FragColor = vec4(outCol, 1.0);
      return;
    }

    // Swallow-tail notch cutout at bottom hem of the crimson banner
    float hemNotch = 0.14 * (1.0 - abs(vUv.x - 0.5) * 2.0);
    if (vUv.y < hemNotch) discard;

    // Surface-space ASCII textile weave across the banner
    vec2 grid = vec2(vUv.x * 10.0, vUv.y * 24.0);
    vec2 localUv = fract(grid);
    float foldLight = clamp(0.62 + vWaveCrest * 0.34, 0.18, 1.0);
    float maxIdx = max(uGlyphCount - 1.0, 1.0);
    float glyphIdx = clamp(floor(mix(2.0, min(maxIdx, 12.0), foldLight)), 0.0, maxIdx);
    vec2 safeUv = mix(vec2(0.08), vec2(0.92), localUv);
    float glyphMask = smoothstep(0.30, 0.66, texture2D(uGlyphAtlas, vec2((glyphIdx + safeUv.x) / uGlyphCount, safeUv.y)).r);

    // Crisp gold trim borders along left/right edges & top header band
    float sideBorder = step(vUv.x, 0.095) + step(0.905, vUv.x);
    float topBand = step(0.92, vUv.y);
    float trimMask = clamp(sideBorder + topBand, 0.0, 1.0);

    // Centered geometric runic sigil (diamond seal + vertical blade stroke + twin crossbar bars)
    vec2 p = vec2((vUv.x - 0.5) * 2.0, (vUv.y - 0.54) * 3.1);
    float diamond = abs(p.x) + abs(p.y);
    float outerDiamond = smoothstep(0.09, 0.02, abs(diamond - 0.62));
    float innerDiamond = smoothstep(0.07, 0.015, abs(diamond - 0.32));
    float spineBar = step(abs(p.x), 0.065) * step(abs(p.y), 0.54);
    float upperBar = step(abs(p.y - 0.22), 0.055) * step(abs(p.x), 0.36);
    float lowerBar = step(abs(p.y + 0.22), 0.055) * step(abs(p.x), 0.24);
    float runeMask = clamp(outerDiamond + innerDiamond + spineBar + upperBar + lowerBar, 0.0, 1.0);

    vec3 crimsonDark = vec3(0.09, 0.014, 0.024);
    vec3 crimsonInk = vec3(0.88, 0.16, 0.14) * (0.55 + 0.55 * foldLight);
    vec3 goldRune = vec3(1.12, 0.84, 0.34) * (0.72 + 0.35 * foldLight);

    vec3 clothCol = mix(crimsonDark, crimsonInk, glyphMask * 0.88 + 0.18);
    clothCol = mix(clothCol, goldRune, clamp(trimMask * 0.78 + runeMask * 0.94, 0.0, 1.0));
    clothCol = mix(clothCol, uFogColor, fogFactor);
    gl_FragColor = vec4(clothCol, 1.0);
  }
`;

interface TrackedBrazierLight {
  id: string;
  position: THREE.Vector3;
  baseIntensity: number;
  distance: number;
  phaseSeed: number;
}

/**
 * Pooled, zero-GC, draw-call-budgeted cinematic environment prop system (max 5 draw calls total):
 * 1. Animated Cyan-ASCII Water Fountains (stone basin + parabolic cyan glyph jets & basin ripples)
 * 2. Wrought-Iron Braziers with Dense Rising ASCII Flames & flickering PointLights
 * 3. Crimson Runic Banners with vertex-shader cloth wind animation
 */
export class CinematicPropsSystem {
  public readonly group: THREE.Group;

  private readonly lightRegistry: SceneLightRegistry;
  private readonly maxFountains: number;
  private readonly maxBraziers: number;
  private readonly maxBanners: number;
  private readonly maxBrazierLights: number;

  private readonly fountainBasinMesh: THREE.InstancedMesh;
  private readonly fountainWaterMesh: THREE.InstancedMesh;
  private readonly brazierStandMesh: THREE.InstancedMesh;
  private readonly brazierFlameMesh: THREE.InstancedMesh;
  private readonly bannerMesh: THREE.InstancedMesh;

  private readonly fountainBasinMat: AsciiSurfaceMaterial;
  private readonly fountainWaterMat: THREE.ShaderMaterial;
  private readonly brazierStandMat: AsciiSurfaceMaterial;
  private readonly brazierFlameMat: THREE.ShaderMaterial;
  private readonly bannerMat: THREE.ShaderMaterial;

  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly trackedLights: TrackedBrazierLight[] = [];
  private readonly registeredLightIds: Set<string> = new Set();

  // Reusable scratch objects (zero per-frame GC)
  private readonly dummy = new THREE.Object3D();
  private disposed = false;

  constructor(options: CinematicPropsSystemOptions) {
    this.lightRegistry = options.lightRegistry;
    this.maxFountains = Math.max(1, options.maxFountains ?? 16);
    this.maxBraziers = Math.max(1, options.maxBraziers ?? 48);
    this.maxBanners = Math.max(1, options.maxBanners ?? 48);
    this.maxBrazierLights = Math.max(0, options.maxBrazierLights ?? 4);

    this.group = new THREE.Group();
    this.group.name = 'CinematicPropsSystem';

    // 1. Fountain Basin (DC 1)
    const basinGeo = buildFountainBasinGeometry();
    this.ownedGeometries.push(basinGeo);
    this.fountainBasinMat = new AsciiSurfaceMaterial({
      atlas: options.stoneAtlas,
      lightRegistry: this.lightRegistry,
      preset: 'wetFlagstone',
      pbrSet: options.stonePbr,
      lumScale: 0.44,
      wetPuddleReflect: 0.9,
    });
    this.fountainBasinMesh = new THREE.InstancedMesh(basinGeo, this.fountainBasinMat, this.maxFountains);
    this.fountainBasinMesh.name = 'CinematicFountainBasins';
    this.fountainBasinMesh.count = 0;
    this.fountainBasinMesh.visible = false;
    this.fountainBasinMesh.frustumCulled = false;
    this.fountainBasinMesh.userData.skipNormalPass = true;
    this.fountainBasinMesh.userData.skipWaterReflection = true;
    this.group.add(this.fountainBasinMesh);

    // 2. Fountain Cyan ASCII Water Jets & Ripples (DC 2)
    const waterGeo = buildFountainWaterGeometry();
    this.ownedGeometries.push(waterGeo);
    this.fountainWaterMat = new THREE.ShaderMaterial({
      vertexShader: FOUNTAIN_WATER_VERT,
      fragmentShader: FOUNTAIN_WATER_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
      uniforms: {
        uGlyphAtlas: { value: options.waterAtlas.surfaceTexture },
        uGlyphCount: { value: options.waterAtlas.glyphCount },
        uTime: { value: 0 },
        uFogColor: { value: this.lightRegistry.fogColor.clone() },
        uFogDensity: { value: this.lightRegistry.fogDensity },
      },
    });
    this.fountainWaterMesh = new THREE.InstancedMesh(waterGeo, this.fountainWaterMat, this.maxFountains);
    this.fountainWaterMesh.name = 'CinematicFountainWater';
    this.fountainWaterMesh.count = 0;
    this.fountainWaterMesh.visible = false;
    this.fountainWaterMesh.frustumCulled = false;
    this.fountainWaterMesh.userData.skipNormalPass = true;
    this.fountainWaterMesh.userData.skipWaterReflection = true;
    this.group.add(this.fountainWaterMesh);

    // 3. Iron Brazier Stands (DC 3)
    const standGeo = buildBrazierStandGeometry();
    this.ownedGeometries.push(standGeo);
    this.brazierStandMat = new AsciiSurfaceMaterial({
      atlas: options.stoneAtlas,
      lightRegistry: this.lightRegistry,
      preset: 'samuraiDarkIron',
      surfaceRole: 'scenery',
      lumScale: 0.36,
      contrast: 1.32,
      wetSpecularity: 0.72,
      useTriplanar: true,
      mappingMode: 'triplanar',
      triplanarScale: 13.0,
    });
    this.brazierStandMesh = new THREE.InstancedMesh(standGeo, this.brazierStandMat, this.maxBraziers);
    this.brazierStandMesh.name = 'CinematicBrazierStands';
    this.brazierStandMesh.count = 0;
    this.brazierStandMesh.visible = false;
    this.brazierStandMesh.frustumCulled = false;
    this.brazierStandMesh.userData.skipNormalPass = true;
    this.brazierStandMesh.userData.skipWaterReflection = true;
    this.group.add(this.brazierStandMesh);

    // 4. Dense Rising ASCII Brazier Flames (DC 4)
    const flameGeo = buildBrazierFlameGeometry();
    this.ownedGeometries.push(flameGeo);
    this.brazierFlameMat = new THREE.ShaderMaterial({
      vertexShader: BRAZIER_FLAME_VERT,
      fragmentShader: BRAZIER_FLAME_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      toneMapped: false,
      uniforms: {
        uGlyphAtlas: { value: options.flameAtlas.surfaceTexture },
        uGlyphCount: { value: options.flameAtlas.glyphCount },
        uTime: { value: 0 },
        uFogColor: { value: this.lightRegistry.fogColor.clone() },
        uFogDensity: { value: this.lightRegistry.fogDensity },
      },
    });
    this.brazierFlameMesh = new THREE.InstancedMesh(flameGeo, this.brazierFlameMat, this.maxBraziers);
    this.brazierFlameMesh.name = 'CinematicBrazierFlames';
    this.brazierFlameMesh.count = 0;
    this.brazierFlameMesh.visible = false;
    this.brazierFlameMesh.frustumCulled = false;
    this.brazierFlameMesh.userData.skipNormalPass = true;
    this.brazierFlameMesh.userData.skipWaterReflection = true;
    this.group.add(this.brazierFlameMesh);

    // 5. Crimson Runic Banners (DC 5)
    const bannerGeo = buildRunicBannerGeometry();
    this.ownedGeometries.push(bannerGeo);
    this.bannerMat = new THREE.ShaderMaterial({
      vertexShader: RUNIC_BANNER_VERT,
      fragmentShader: RUNIC_BANNER_FRAG,
      side: THREE.DoubleSide,
      toneMapped: false,
      uniforms: {
        uGlyphAtlas: { value: options.stoneAtlas.surfaceTexture },
        uGlyphCount: { value: options.stoneAtlas.glyphCount },
        uTime: { value: 0 },
        uWindStrength: { value: 0.72 },
        uFogColor: { value: this.lightRegistry.fogColor.clone() },
        uFogDensity: { value: this.lightRegistry.fogDensity },
      },
    });
    this.bannerMesh = new THREE.InstancedMesh(bannerGeo, this.bannerMat, this.maxBanners);
    this.bannerMesh.name = 'CinematicRunicBanners';
    this.bannerMesh.count = 0;
    this.bannerMesh.visible = false;
    this.bannerMesh.frustumCulled = false;
    this.bannerMesh.userData.skipNormalPass = true;
    this.bannerMesh.userData.skipWaterReflection = true;
    this.group.add(this.bannerMesh);
  }

  /**
   * Synchronizes all active fountains, braziers, and banners into pooled GPU instance buffers.
   * Called once in TestScene or only on chunk load/unload in OpenWorldScene (zero per-frame overhead).
   */
  public setProps(
    fountains: readonly FountainSpec[],
    braziers: readonly BrazierSpec[],
    banners: readonly BannerSpec[]
  ): void {
    if (this.disposed) return;

    // Fountains
    const fCount = Math.min(fountains.length, this.maxFountains);
    for (let i = 0; i < fCount; i++) {
      const f = fountains[i];
      const sc = f.scale ?? 1.0;
      this.dummy.position.set(f.x, f.y, f.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(sc, sc, sc);
      this.dummy.updateMatrix();
      this.fountainBasinMesh.setMatrixAt(i, this.dummy.matrix);
      this.fountainWaterMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.fountainBasinMesh.count = fCount;
    this.fountainBasinMesh.visible = fCount > 0;
    this.fountainBasinMesh.instanceMatrix.needsUpdate = true;
    this.fountainWaterMesh.count = fCount;
    this.fountainWaterMesh.visible = fCount > 0;
    this.fountainWaterMesh.instanceMatrix.needsUpdate = true;

    // Braziers + optional flickering PointLights
    for (const oldId of this.registeredLightIds) {
      this.lightRegistry.removePointLight(oldId);
    }
    this.registeredLightIds.clear();
    this.trackedLights.length = 0;

    const bCount = Math.min(braziers.length, this.maxBraziers);
    let lightsAdded = 0;
    for (let i = 0; i < bCount; i++) {
      const b = braziers[i];
      const sc = b.scale ?? 1.0;
      this.dummy.position.set(b.x, b.y, b.z);
      this.dummy.rotation.set(0, (i * 1.13) % (Math.PI * 2), 0);
      this.dummy.scale.set(sc, sc, sc);
      this.dummy.updateMatrix();
      this.brazierStandMesh.setMatrixAt(i, this.dummy.matrix);
      this.brazierFlameMesh.setMatrixAt(i, this.dummy.matrix);

      if (b.registerLight && lightsAdded < this.maxBrazierLights) {
        const lightId = b.id ?? `cinematic_brazier_${lightsAdded}`;
        const pos = new THREE.Vector3(b.x, b.y + 1.65 * sc, b.z);
        const baseIntensity = b.lightIntensity ?? 3.6;
        const distance = b.lightDistance ?? 14.0;
        this.lightRegistry.registerPointLight({
          id: lightId,
          position: pos,
          color: 0xff8a30,
          intensity: baseIntensity,
          distance,
          decay: 1.45,
          enabled: true,
        });
        this.registeredLightIds.add(lightId);
        this.trackedLights.push({
          id: lightId,
          position: pos,
          baseIntensity,
          distance,
          phaseSeed: i * 1.618 + b.x * 0.13 + b.z * 0.19,
        });
        lightsAdded++;
      }
    }
    this.brazierStandMesh.count = bCount;
    this.brazierStandMesh.visible = bCount > 0;
    this.brazierStandMesh.instanceMatrix.needsUpdate = true;
    this.brazierFlameMesh.count = bCount;
    this.brazierFlameMesh.visible = bCount > 0;
    this.brazierFlameMesh.instanceMatrix.needsUpdate = true;

    // Crimson Runic Banners
    const bnCount = Math.min(banners.length, this.maxBanners);
    for (let i = 0; i < bnCount; i++) {
      const bn = banners[i];
      const sc = bn.scale ?? 1.0;
      this.dummy.position.set(bn.x, bn.y, bn.z);
      this.dummy.rotation.set(0, bn.yaw ?? 0, 0);
      this.dummy.scale.set(sc, sc, sc);
      this.dummy.updateMatrix();
      this.bannerMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.bannerMesh.count = bnCount;
    this.bannerMesh.visible = bnCount > 0;
    this.bannerMesh.instanceMatrix.needsUpdate = true;
  }

  public setWindStrength(strength: number): void {
    this.bannerMat.uniforms.uWindStrength.value = Math.max(0.1, Math.min(2.0, strength));
  }

  public setWireframe(wireframe: boolean): void {
    this.fountainBasinMat.wireframe = wireframe;
    this.fountainWaterMat.wireframe = wireframe;
    this.brazierStandMat.wireframe = wireframe;
    this.brazierFlameMat.wireframe = wireframe;
    this.bannerMat.wireframe = wireframe;
  }

  public update(dt: number, elapsedTime: number): void {
    if (this.disposed) return;

    this.fountainBasinMat.update(dt, elapsedTime);
    this.brazierStandMat.update(dt, elapsedTime);

    this.fountainWaterMat.uniforms.uTime.value = elapsedTime;
    this.brazierFlameMat.uniforms.uTime.value = elapsedTime;
    this.bannerMat.uniforms.uTime.value = elapsedTime;

    // Sync scene fog dynamically
    (this.fountainWaterMat.uniforms.uFogColor.value as THREE.Color).copy(this.lightRegistry.fogColor);
    this.fountainWaterMat.uniforms.uFogDensity.value = this.lightRegistry.fogDensity;
    (this.brazierFlameMat.uniforms.uFogColor.value as THREE.Color).copy(this.lightRegistry.fogColor);
    this.brazierFlameMat.uniforms.uFogDensity.value = this.lightRegistry.fogDensity;
    (this.bannerMat.uniforms.uFogColor.value as THREE.Color).copy(this.lightRegistry.fogColor);
    this.bannerMat.uniforms.uFogDensity.value = this.lightRegistry.fogDensity;

    // Flicker registered brazier point lights (zero heap allocations)
    for (let i = 0; i < this.trackedLights.length; i++) {
      const l = this.trackedLights[i];
      const flicker = computeBrazierFlicker(elapsedTime, l.phaseSeed);
      this.lightRegistry.updatePointLight(l.id, l.position, l.baseIntensity * flicker);
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const id of this.registeredLightIds) {
      this.lightRegistry.removePointLight(id);
    }
    this.registeredLightIds.clear();
    this.trackedLights.length = 0;

    for (const geo of this.ownedGeometries) {
      geo.dispose();
    }
    this.ownedGeometries.length = 0;

    this.fountainBasinMat.dispose();
    this.fountainWaterMat.dispose();
    this.brazierStandMat.dispose();
    this.brazierFlameMat.dispose();
    this.bannerMat.dispose();
  }
}
