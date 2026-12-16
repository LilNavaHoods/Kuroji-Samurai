import * as THREE from 'three';
import { SceneLightRegistry } from './AsciiSurfaceMaterial';
import { GlyphAtlasGenerator } from './GlyphAtlasGenerator';
import type { SpellType } from './asciiMath';

/**
 * Shared GLSL helpers for crisp 16-glyph Spell Atlas sampling (` -=/\I[]08#%@*+`).
 * Indices:
 *  0:' '  1:'-'  2:'='  3:'/'  4:'\'  5:'|'  6:'I'  7:'['
 *  8:']'  9:'0' 10:'8' 11:'#' 12:'%' 13:'@' 14:'*' 15:'+'
 */
const SPELL_ATLAS_GLSL_HELPERS = /* glsl */ `
  const float GLYPH_COUNT = 16.0;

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

  float sampleSpellGlyph(sampler2D atlas, float glyphIdx, vec2 cellUv) {
    // Small inset eliminates neighbor bleed across mip/linear taps
    if (cellUv.x < 0.06 || cellUv.x > 0.94 || cellUv.y < 0.05 || cellUv.y > 0.95) return 0.0;
    vec2 insetUv = (cellUv - vec2(0.06, 0.05)) / vec2(0.88, 0.90);
    float u = (clamp(floor(glyphIdx + 0.5), 0.0, GLYPH_COUNT - 1.0) + clamp(insetUv.x, 0.02, 0.98)) / GLYPH_COUNT;
    float v = clamp(insetUv.y, 0.02, 0.98);
    float raw = texture2D(atlas, vec2(u, v)).r;
    return smoothstep(0.26, 0.62, raw);
  }
`;

// ============================================================================
// 1. FLAME CURTAIN SHADER ([Q] Onda / Muralha de Chamas ASCII)
// ============================================================================
const FLAME_CURTAIN_VERT = /* glsl */ `
  uniform float uTime;
  uniform float uProgress;
  uniform float uLayerIndex;

  varying vec2 vUv;
  varying float vHeightRatio;

  void main() {
    vUv = uv;
    vHeightRatio = uv.y;
    vec3 p = position;
    // Organic lateral flame sway increasing toward the upper tips
    float flutter = sin(uv.x * 18.0 + uTime * 9.5 + uLayerIndex * 1.7) * 0.14 * uv.y;
    float surge = sin(uv.y * 5.0 - uTime * 11.0 + uLayerIndex) * 0.08 * uv.y;
    p.x += flutter;
    p.z += surge;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }
`;

const FLAME_CURTAIN_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uSpellAtlas;
  uniform float uTime;
  uniform float uProgress;
  uniform float uStrength;
  uniform float uLayerIndex;
  uniform vec2 uGridCount;

  varying vec2 vUv;
  varying float vHeightRatio;

  ${SPELL_ATLAS_GLSL_HELPERS}

  void main() {
    // Rising columns of ASCII flame characters scrolling smoothly upward
    vec2 gridUv = vec2(vUv.x * uGridCount.x, vUv.y * uGridCount.y - uTime * 6.8 - uLayerIndex * 1.3);
    vec2 cellId = floor(gridUv);
    vec2 cellUv = fract(gridUv);

    // Taper left/right fan edges and sculpt tall turbulent fire tongues along the curtain
    float edgeMask = smoothstep(0.0, 0.14, vUv.x) * (1.0 - smoothstep(0.86, 1.0, vUv.x));
    float tongueNoise =
      vnoise(vec2(vUv.x * 9.5 + uLayerIndex * 2.3, uTime * 2.2)) * 0.62 +
      vnoise(vec2(vUv.x * 21.0 - uLayerIndex, uTime * 4.6)) * 0.38;
    float maxFlameHeight = clamp((0.52 + tongueNoise * 0.56) * edgeMask * (1.05 - uProgress * 0.25), 0.0, 1.0);

    float riseReveal = smoothstep(0.0, 0.16, uProgress);
    float activeTop = maxFlameHeight * (0.35 + 0.65 * riseReveal);
    if (vHeightRatio > activeTop + 0.12) discard;

    float heat = clamp(1.0 - vHeightRatio / max(activeTop, 0.12), 0.0, 1.0);
    float randCell = hash21(cellId + vec2(floor(uTime * 10.0) * 0.07, uLayerIndex * 3.1));

    // Pick vertical flame glyphs by thermal tier: |, I, #, %, 8, 0 + ember tips *, +
    float glyphIdx = 5.0; // '|'
    if (heat > 0.72) {
      // Blazing white-gold base: 0, 8, #, %
      glyphIdx = randCell < 0.25 ? 9.0 : (randCell < 0.52 ? 10.0 : (randCell < 0.78 ? 11.0 : 12.0));
    } else if (heat > 0.36) {
      // Mid roaring flame wall: |, I, #, %, 8
      glyphIdx = randCell < 0.28 ? 5.0 : (randCell < 0.52 ? 6.0 : (randCell < 0.74 ? 11.0 : (randCell < 0.88 ? 12.0 : 10.0)));
    } else if (heat > 0.08) {
      // Upper flickering crimson tongues: |, I, *, +
      glyphIdx = randCell < 0.38 ? 5.0 : (randCell < 0.68 ? 6.0 : (randCell < 0.84 ? 14.0 : 15.0));
    } else {
      // Dissolving ASCII smoke embers
      if (randCell < 0.45) discard;
      glyphIdx = randCell < 0.72 ? 14.0 : 1.0;
    }

    float ink = sampleSpellGlyph(uSpellAtlas, glyphIdx, cellUv);
    if (ink < 0.05) discard;

    // Thermal gradient: pale yellow-gold base -> blazing amber -> deep crimson tips -> dark ember smoke
    vec3 colWhiteGold = vec3(1.42, 1.24, 0.66);
    vec3 colOrangeCore = vec3(1.46, 0.62, 0.10);
    vec3 colCrimsonTip = vec3(1.12, 0.14, 0.10);
    vec3 colSmoke = vec3(0.42, 0.07, 0.08);

    vec3 col = mix(colSmoke, colCrimsonTip, smoothstep(0.0, 0.22, heat));
    col = mix(col, colOrangeCore, smoothstep(0.22, 0.64, heat));
    col = mix(col, colWhiteGold, smoothstep(0.64, 0.96, heat));

    float baseMask = smoothstep(0.0, 0.06, vHeightRatio);
    float topFade = 1.0 - smoothstep(max(0.05, activeTop - 0.14), activeTop + 0.10, vHeightRatio);
    float alpha = ink * edgeMask * baseMask * topFade * uStrength;
    if (alpha < 0.03) discard;

    gl_FragColor = vec4(col * (0.88 + 0.26 * heat), clamp(alpha, 0.0, 0.95));
  }
`;

const FLAME_GROUND_ARC_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uSpellAtlas;
  uniform float uTime;
  uniform float uProgress;
  uniform float uStrength;

  varying vec2 vUv;

  ${SPELL_ATLAS_GLSL_HELPERS}

  void main() {
    // Fan coordinates: origin at (0.5, 0.08) projecting toward +Y
    vec2 p = vec2((vUv.x - 0.5) * 2.0, vUv.y);
    float dist = length(vec2(p.x, max(0.0, p.y - 0.04)));
    float angle = abs(atan(p.x, max(0.001, p.y - 0.04)));
    if (angle > 0.72 || dist > 0.96 || dist < 0.08) discard;

    float waveFront = mix(0.14, 0.94, pow(uProgress, 0.62));
    float trailMask = smoothstep(waveFront - 0.42, waveFront - 0.06, dist) * (1.0 - smoothstep(waveFront - 0.03, waveFront + 0.04, dist));
    float angleMask = 1.0 - smoothstep(0.56, 0.70, angle);

    // Tactical dashed leading arc + scattered fiery floor runes
    float dashArc = exp(-pow((dist - waveFront) / 0.022, 2.0)) * step(0.35, fract(angle * 16.0));
    vec2 cell = vec2(vUv.x * 26.0, vUv.y * 26.0);
    vec2 cid = floor(cell);
    vec2 cuv = fract(cell);
    float r = hash21(cid + vec2(floor(uTime * 8.0) * 0.11, 1.7));
    float glyphIdx = r < 0.35 ? 2.0 : (r < 0.65 ? 11.0 : (r < 0.85 ? 14.0 : 9.0));
    float ink = sampleSpellGlyph(uSpellAtlas, glyphIdx, cuv);

    float combined = max(dashArc * 0.85, ink * trailMask * 0.92) * angleMask * uStrength;
    if (combined < 0.03) discard;

    vec3 col = mix(vec3(1.18, 0.24, 0.10), vec3(1.42, 1.12, 0.48), clamp(dashArc + (1.0 - (waveFront - dist) * 2.2), 0.0, 1.0));
    gl_FragColor = vec4(col, clamp(combined, 0.0, 0.88));
  }
`;

// ============================================================================
// 2. SPIRIT PILLARS + RUNE DOME SHADERS ([E] Domo de Runas + Pilares Celestes)
// ============================================================================
const BASIC_UV_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const RUNE_GROUND_CIRCLE_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uSpellAtlas;
  uniform float uTime;
  uniform float uProgress;
  uniform float uStrength;

  varying vec2 vUv;

  ${SPELL_ATLAS_GLSL_HELPERS}

  void main() {
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    if (r > 1.0) discard;

    float ang = atan(p.y, p.x);
    float expand = smoothstep(0.0, 0.24, uProgress);
    float targetR = mix(0.22, 0.92, pow(expand, 0.65));

    // Crisp outer dashed tactical ring
    float outerRing = exp(-pow((r - targetR) / 0.016, 2.0));
    float outerDash = step(0.32, fract((ang / 6.2831853 + uTime * 0.08) * 32.0));
    float outerLine = outerRing * outerDash;

    // Inner thin solid geometric ring + cardinal crosshair ticks
    float innerR = targetR * 0.66;
    float innerRing = exp(-pow((r - innerR) / 0.011, 2.0)) * 0.72;
    float crossX = exp(-pow(p.y / 0.012, 2.0)) * step(innerR * 0.3, abs(p.x)) * step(abs(p.x), targetR);
    float crossY = exp(-pow(p.x / 0.012, 2.0)) * step(innerR * 0.3, abs(p.y)) * step(abs(p.y), targetR);
    float crossDash = step(0.45, fract(r * 14.0));
    float vectorLines = max(outerLine, max(innerRing, max(crossX, crossY) * crossDash * 0.55));

    // Rotating ring of sharp cyan-white ASCII glyphs (- = / \ @ 0 [ ])
    float ringBandMin = targetR - 0.14;
    float ringBandMax = targetR - 0.03;
    float glyphInk = 0.0;
    if (r >= ringBandMin && r <= ringBandMax) {
      float normAng = fract(ang / 6.2831853 - uTime * 0.14);
      float segCount = 36.0;
      float segId = floor(normAng * segCount);
      vec2 cuv = vec2(fract(normAng * segCount), (r - ringBandMin) / max(0.001, ringBandMax - ringBandMin));
      float mod8 = mod(segId, 8.0);
      float gIdx = 1.0; // '-'
      if (mod8 < 1.0) gIdx = 1.0;       // '-'
      else if (mod8 < 2.0) gIdx = 2.0;  // '='
      else if (mod8 < 3.0) gIdx = 3.0;  // '/'
      else if (mod8 < 4.0) gIdx = 4.0;  // '\'
      else if (mod8 < 5.0) gIdx = 13.0; // '@'
      else if (mod8 < 6.0) gIdx = 9.0;  // '0'
      else if (mod8 < 7.0) gIdx = 7.0;  // '['
      else gIdx = 8.0;                  // ']'
      glyphInk = sampleSpellGlyph(uSpellAtlas, gIdx, cuv);
    }

    float alpha = max(vectorLines, glyphInk * 0.95) * uStrength;
    if (alpha < 0.03) discard;

    vec3 cyanCore = vec3(0.74, 1.38, 1.52);
    vec3 whiteHot = vec3(1.32, 1.46, 1.54);
    vec3 col = mix(cyanCore, whiteHot, clamp(glyphInk * 0.7 + outerLine * 0.4, 0.0, 1.0));
    gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.92));
  }
`;

const RUNE_DOME_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uSpellAtlas;
  uniform float uTime;
  uniform float uProgress;
  uniform float uStrength;

  varying vec2 vUv;

  ${SPELL_ATLAS_GLSL_HELPERS}

  void main() {
    // Crisp, thin tactical dashed wireframe latitude/longitude arcs
    float latLines = exp(-pow(abs(fract(vUv.y * 6.0) - 0.5) / 0.018, 2.0));
    float lonLines = exp(-pow(abs(fract(vUv.x * 20.0 + uTime * 0.10) - 0.5) / 0.016, 2.0));
    float dashLat = step(0.38, fract(vUv.x * 48.0 - uTime * 0.45));
    float dashLon = step(0.40, fract(vUv.y * 28.0));
    float wire = max(latLines * dashLat, lonLines * dashLon) * 0.62;

    // Fine high-density cyan-white tactical ASCII rune lattice (- = / \ @ 0 [ ])
    vec2 cell = vec2(vUv.x * 64.0 + uTime * 2.6, vUv.y * 22.0);
    vec2 cid = floor(cell);
    vec2 cuv = fract(cell);
    float r = hash21(cid);
    float m8 = mod(cid.x + cid.y * 3.0, 8.0);
    float gIdx = 1.0;
    if (m8 < 1.0) gIdx = 1.0;       // '-'
    else if (m8 < 2.0) gIdx = 2.0;  // '='
    else if (m8 < 3.0) gIdx = 3.0;  // '/'
    else if (m8 < 4.0) gIdx = 4.0;  // '\'
    else if (m8 < 5.0) gIdx = 13.0; // '@'
    else if (m8 < 6.0) gIdx = 9.0;  // '0'
    else if (m8 < 7.0) gIdx = 7.0;  // '['
    else gIdx = 8.0;                // ']'

    float bandMask = smoothstep(0.05, 0.22, vUv.y) * (1.0 - smoothstep(0.60, 0.88, vUv.y));
    float glyphInk = sampleSpellGlyph(uSpellAtlas, gIdx, cuv) * step(0.46, r) * bandMask;

    float alpha = max(wire, glyphInk * 0.90) * (1.0 - smoothstep(0.76, 1.0, vUv.y)) * uStrength;
    if (alpha < 0.025) discard;

    vec3 col = mix(vec3(0.48, 1.22, 1.50), vec3(1.26, 1.46, 1.54), glyphInk);
    gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.86));
  }
`;

const SPIRIT_PILLAR_VERT = /* glsl */ `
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

const SPIRIT_PILLAR_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uSpellAtlas;
  uniform float uTime;
  uniform float uProgress;
  uniform float uStrength;
  uniform float uPillarSeed;

  varying vec2 vUv;
  varying vec3 vNormalDir;
  varying vec3 vViewDir;

  ${SPELL_ATLAS_GLSL_HELPERS}

  void main() {
    // High-speed descending columns of vertical double-bars (|, I) and rune blocks ([ ] 0 @ #)
    vec2 grid = vec2(vUv.x * 16.0, vUv.y * 28.0 + uTime * 16.0 + uPillarSeed * 5.0);
    vec2 cid = floor(grid);
    vec2 cuv = fract(grid);

    float colHash = hash21(vec2(cid.x, uPillarSeed));
    float cellHash = hash21(cid + vec2(uPillarSeed * 1.7, floor(uTime * 12.0) * 0.04));

    // Alternate crisp vertical bar columns with dense stacked cyan/violet rune columns
    float isRuneCol = step(0.48, colHash);
    float glyphIdx = 5.0; // '|'
    if (isRuneCol < 0.5) {
      glyphIdx = cellHash < 0.65 ? 5.0 : 6.0; // '|', 'I'
    } else {
      if (cellHash < 0.20) glyphIdx = 7.0;      // '['
      else if (cellHash < 0.40) glyphIdx = 8.0; // ']'
      else if (cellHash < 0.62) glyphIdx = 9.0; // '0'
      else if (cellHash < 0.82) glyphIdx = 11.0;// '#'
      else glyphIdx = 13.0;                     // '@'
    }

    float ink = sampleSpellGlyph(uSpellAtlas, glyphIdx, cuv);

    // Subtle crisp vertical double-line beam rails framing the glyphs
    float rail = exp(-pow(abs(fract(vUv.x * 8.0) - 0.5) / 0.04, 2.0)) * 0.34;
    float heightFade = smoothstep(0.0, 0.06, vUv.y) * (1.0 - smoothstep(0.72, 1.0, vUv.y));
    float facing = 0.55 + 0.45 * abs(dot(normalize(vNormalDir), normalize(vViewDir)));

    float alpha = max(ink, rail) * heightFade * facing * uStrength;
    if (alpha < 0.03) discard;

    // Electric cyan-white core with deep celestial violet accents on rune blocks
    vec3 cyanWhite = vec3(1.06, 1.44, 1.56);
    vec3 pureCyan = vec3(0.32, 1.18, 1.50);
    vec3 violetEdge = vec3(0.78, 0.38, 1.48);

    float violetMix = isRuneCol * (0.35 + 0.45 * smoothstep(0.15, 0.85, vUv.y));
    vec3 col = mix(mix(pureCyan, cyanWhite, ink * facing), violetEdge, violetMix);
    // Impact flash near ground base
    float baseFlash = exp(-vUv.y * 8.5) * (1.0 - uProgress * 0.6);
    col += vec3(0.35, 0.45, 0.52) * baseFlash;

    gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.95));
  }
`;

const PILLAR_IMPACT_RING_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uSpellAtlas;
  uniform float uProgress;
  uniform float uStrength;

  varying vec2 vUv;

  ${SPELL_ATLAS_GLSL_HELPERS}

  void main() {
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    if (r > 1.0) discard;

    float waveR = mix(0.18, 0.90, pow(uProgress, 0.55));
    float bandWidth = 0.22;
    float dist = abs(r - waveR);
    if (dist > bandWidth) discard;

    float ang = atan(p.y, p.x);
    float normAng = fract(ang / 6.2831853);
    float segCount = 24.0;
    float segId = floor(normAng * segCount);
    vec2 cuv = vec2(fract(normAng * segCount), (r - (waveR - bandWidth)) / (bandWidth * 2.0));

    // Ground impact ring glyphs: 000000, #####, [ ]
    float m = mod(segId, 6.0);
    float gIdx = m < 2.0 ? 9.0 : (m < 4.0 ? 11.0 : (m < 5.0 ? 7.0 : 8.0));
    float ink = sampleSpellGlyph(uSpellAtlas, gIdx, cuv);
    float ringLine = exp(-pow((r - waveR) / 0.025, 2.0)) * 0.55;

    float alpha = max(ink, ringLine) * smoothstep(1.0, 0.82, r) * uStrength;
    if (alpha < 0.03) discard;

    vec3 col = mix(vec3(0.42, 1.24, 1.52), vec3(1.18, 1.44, 1.56), ink);
    gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.92));
  }
`;

// ============================================================================
// 3. RUNE NOVA SHADERS ([R] Selo de Impacto / Nova Rúnica)
// ============================================================================
const RUNE_SIGIL_GROUND_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uSpellAtlas;
  uniform float uTime;
  uniform float uProgress;
  uniform float uChargeProgress; // 0..1 during 0.35s charge, stays 1 during nova
  uniform float uNovaProgress;   // 0 during charge, 0..1 during detonation
  uniform float uStrength;

  varying vec2 vUv;

  ${SPELL_ATLAS_GLSL_HELPERS}

  // Signed distance to a regular N-gon inscribed in radius rad
  float sdRegularPolygon(vec2 p, float rad, float sides) {
    float a = atan(p.x, p.y) + 3.14159265;
    float r = 6.2831853 / sides;
    float d = cos(floor(0.5 + a / r) * r - a) * length(p) - rad;
    return d;
  }

  vec2 rot2(vec2 p, float a) {
    float c = cos(a);
    float s = sin(a);
    return vec2(c * p.x - s * p.y, s * p.x + c * p.y);
  }

  void main() {
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    if (r > 1.0) discard;

    float ang = atan(p.y, p.x);
    float outerR = mix(0.88, 0.74, uChargeProgress * 0.22) + uNovaProgress * 0.20;

    // 1. Razor-thin dashed outer seal circle + inner tactical circle
    float outerRing = exp(-pow((r - outerR) / 0.0085, 2.0)) * step(0.36, fract((ang / 6.2831853 + uTime * 0.16) * 44.0));
    float innerRing = exp(-pow((r - outerR * 0.44) / 0.0065, 2.0)) * step(0.42, fract((ang / 6.2831853 - uTime * 0.12) * 28.0)) * 0.72;

    // 2. Inscribed rotating triangle + counter-rotating dashed hexagon (razor-sharp tactical geometry)
    vec2 pTri = rot2(p, uTime * 1.15);
    vec2 pHex = rot2(p, -uTime * 0.72);
    float triDist = abs(sdRegularPolygon(pTri, outerR * 0.72, 3.0));
    float hexDist = abs(sdRegularPolygon(pHex, outerR * 0.80, 6.0));
    float triDash = step(0.28, fract((pTri.x * 16.0 - pTri.y * 16.0) + uTime * 1.8));
    float hexDash = step(0.38, fract((pHex.x + pHex.y) * 22.0));
    float triLine = exp(-pow(triDist / 0.008, 2.0)) * (0.45 + 0.55 * triDash);
    float hexLine = exp(-pow(hexDist / 0.007, 2.0)) * hexDash;

    // 3. Converging inward ASCII ticks & energy glyphs during charge phase (no foggy solid bands)
    float converge = 0.0;
    if (uNovaProgress <= 0.001) {
      float pullR = mix(0.86, 0.16, uChargeProgress);
      float radialTicks = exp(-pow(abs(fract(ang / 6.2831853 * 12.0) - 0.5) / 0.032, 2.0));
      float tickMask = smoothstep(pullR + 0.12, pullR + 0.02, r) * smoothstep(max(0.05, pullR - 0.14), pullR - 0.02, r);
      float tickDash = step(0.35, fract(r * 22.0 + uChargeProgress * 6.0));
      converge = radialTicks * tickMask * tickDash * 0.82;

      // Converging inner ASCII ring pulling toward center
      float cBand = 0.085;
      if (abs(r - pullR) < cBand) {
        float normA = fract(ang / 6.2831853 + uChargeProgress * 0.45);
        float segs = 24.0;
        float sid = floor(normA * segs);
        vec2 cuv = vec2(fract(normA * segs), (r - (pullR - cBand)) / (cBand * 2.0));
        float gIdx = mod(sid, 3.0) < 1.0 ? 14.0 : (mod(sid, 3.0) < 2.0 ? 3.0 : 4.0); // *, /, \
        converge = max(converge, sampleSpellGlyph(uSpellAtlas, gIdx, cuv) * 0.92);
      }
    }

    // 4. Expanding explosive shockwave ring of violet-silver ASCII glyphs (@, 0, =, /, \)
    float waveGlyphs = 0.0;
    if (uNovaProgress > 0.001) {
      float waveR = mix(0.12, 0.94, pow(uNovaProgress, 0.54));
      float band = 0.11;
      if (abs(r - waveR) < band) {
        float normAng = fract(ang / 6.2831853 + uNovaProgress * 0.35);
        float segs = 44.0;
        float sid = floor(normAng * segs);
        vec2 cuv = vec2(fract(normAng * segs), (r - (waveR - band)) / (band * 2.0));
        float m5 = mod(sid, 5.0);
        float gIdx = m5 < 1.0 ? 13.0 : (m5 < 2.0 ? 9.0 : (m5 < 3.0 ? 2.0 : (m5 < 4.0 ? 3.0 : 4.0)));
        waveGlyphs = sampleSpellGlyph(uSpellAtlas, gIdx, cuv);
      }
      // Crisp dashed trailing echo ring
      float echoR = max(0.05, waveR - 0.16);
      float echoDash = step(0.40, fract((ang / 6.2831853 - uNovaProgress * 0.2) * 40.0));
      waveGlyphs = max(waveGlyphs, exp(-pow((r - echoR) / 0.008, 2.0)) * echoDash * 0.68);
    } else {
      // Crisp perimeter rune glyphs along outer circle during charge
      float bandMin = outerR - 0.10;
      float bandMax = outerR - 0.02;
      if (r >= bandMin && r <= bandMax) {
        float normAng = fract(ang / 6.2831853 - uTime * 0.22);
        float segs = 36.0;
        float sid = floor(normAng * segs);
        vec2 cuv = vec2(fract(normAng * segs), (r - bandMin) / max(0.001, bandMax - bandMin));
        float m5 = mod(sid, 5.0);
        float gIdx = m5 < 1.0 ? 13.0 : (m5 < 2.0 ? 9.0 : (m5 < 3.0 ? 2.0 : (m5 < 4.0 ? 3.0 : 4.0)));
        waveGlyphs = sampleSpellGlyph(uSpellAtlas, gIdx, cuv);
      }
    }

    float geom = max(max(outerRing, innerRing), max(triLine * 0.94, hexLine * 0.80));
    float alpha = max(max(geom, converge), waveGlyphs) * uStrength;
    if (alpha < 0.03) discard;

    vec3 violetCore = vec3(0.92, 0.50, 1.52);
    vec3 silverWhite = vec3(1.36, 1.34, 1.54);
    vec3 cyanAccent = vec3(0.58, 1.24, 1.50);
    vec3 col = mix(violetCore, silverWhite, clamp(waveGlyphs * 0.72 + triLine * 0.50, 0.0, 1.0));
    col = mix(col, cyanAccent, outerRing * 0.48);

    gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.94));
  }
`;

const RUNE_NOVA_DOME_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uSpellAtlas;
  uniform float uTime;
  uniform float uProgress;
  uniform float uStrength;

  varying vec2 vUv;

  ${SPELL_ATLAS_GLSL_HELPERS}

  void main() {
    // High-density crisp violet-silver ASCII shockwave shell (@, 0, =, /, \)
    vec2 grid = vec2(vUv.x * 58.0 - uTime * 3.8, vUv.y * 18.0);
    vec2 cid = floor(grid);
    vec2 cuv = fract(grid);

    float r = hash21(cid);
    float m5 = mod(cid.x + cid.y, 5.0);
    float gIdx = m5 < 1.0 ? 13.0 : (m5 < 2.0 ? 9.0 : (m5 < 3.0 ? 2.0 : (m5 < 4.0 ? 3.0 : 4.0)));
    float ink = sampleSpellGlyph(uSpellAtlas, gIdx, cuv);

    float crestBand = smoothstep(0.02, 0.22, vUv.y) * (1.0 - smoothstep(0.56, 0.92, vUv.y));
    float pulseWave = 0.55 + 0.45 * sin(vUv.y * 22.0 - uProgress * 18.0);
    float thinArc = exp(-pow(abs(fract(vUv.y * 5.0 - uProgress * 1.4) - 0.5) / 0.016, 2.0)) * step(0.42, fract(vUv.x * 48.0)) * 0.48;
    float alpha = max(ink * (0.62 + 0.38 * step(0.32, r)) * pulseWave, thinArc) * crestBand * uStrength;
    if (alpha < 0.03) discard;

    vec3 violet = vec3(0.94, 0.46, 1.52);
    vec3 silver = vec3(1.38, 1.36, 1.56);
    vec3 col = mix(violet, silver, clamp(pulseWave * 0.72 + thinArc * 0.4, 0.0, 1.0));
    gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.90));
  }
`;

// ============================================================================
// 4. POOLED DIRECTIONAL ASCII SPARK BURSTS (InstancedMesh, 1 DC)
// ============================================================================
const ASCII_SPARK_VERT = /* glsl */ `
  attribute float aGlyphIdx;
  attribute float aAlpha;
  attribute vec3 aColor;

  varying vec2 vUv;
  varying float vGlyphIdx;
  varying float vAlpha;
  varying vec3 vColor;

  void main() {
    vUv = uv;
    vGlyphIdx = aGlyphIdx;
    vAlpha = aAlpha;
    vColor = aColor;

    // Extract instance translation & uniform scale from instanceMatrix, billboard toward camera
    vec3 instCenter = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
    float scale = length(vec3(instanceMatrix[0][0], instanceMatrix[0][1], instanceMatrix[0][2]));
    vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);

    vec3 worldPos = instCenter + (camRight * position.x + camUp * position.y) * scale;
    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
  }
`;

const ASCII_SPARK_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uSpellAtlas;

  varying vec2 vUv;
  varying float vGlyphIdx;
  varying float vAlpha;
  varying vec3 vColor;

  ${SPELL_ATLAS_GLSL_HELPERS}

  void main() {
    if (vAlpha <= 0.02) discard;
    float ink = sampleSpellGlyph(uSpellAtlas, vGlyphIdx, vUv);
    if (ink < 0.08) discard;
    gl_FragColor = vec4(vColor, ink * vAlpha);
  }
`;

/**
 * Builds a curved vertical arc curtain strip in local space centered on +Z.
 */
function createCurvedCurtainGeometry(
  radius: number,
  height: number,
  arcRadians: number,
  segX = 28,
  segY = 10
): THREE.BufferGeometry {
  const verts = (segX + 1) * (segY + 1);
  const positions = new Float32Array(verts * 3);
  const normals = new Float32Array(verts * 3);
  const uvs = new Float32Array(verts * 2);
  const indices: number[] = [];

  const startAng = -arcRadians * 0.5;
  let ptr = 0;
  let uvPtr = 0;
  for (let iy = 0; iy <= segY; iy++) {
    const v = iy / segY;
    const y = v * height;
    for (let ix = 0; ix <= segX; ix++) {
      const u = ix / segX;
      const ang = startAng + u * arcRadians;
      const sx = Math.sin(ang);
      const cz = Math.cos(ang);

      positions[ptr] = sx * radius;
      positions[ptr + 1] = y;
      positions[ptr + 2] = cz * radius;

      normals[ptr] = sx;
      normals[ptr + 1] = 0;
      normals[ptr + 2] = cz;

      uvs[uvPtr] = u;
      uvs[uvPtr + 1] = v;

      ptr += 3;
      uvPtr += 2;
    }
  }

  const stride = segX + 1;
  for (let iy = 0; iy < segY; iy++) {
    for (let ix = 0; ix < segX; ix++) {
      const a = iy * stride + ix;
      const b = a + 1;
      const c = (iy + 1) * stride + ix;
      const d = c + 1;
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

// ============================================================================
// 4b. DIMENSIONAL SLASH SHADER (Vídeo 1, 00:08-00:11 — Fenda Horizontal 7.4m)
// ============================================================================
const DIMENSIONAL_SLASH_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uSpellAtlas;
  uniform float uTime;
  uniform float uProgress;
  uniform float uStrength;

  varying vec2 vUv;

  ${SPELL_ATLAS_GLSL_HELPERS}

  void main() {
    // Centered normalized coordinates: x in [-1, 1] along 7.4m length, y in [-1, 1] across thin slit
    float nx = (vUv.x - 0.5) * 2.0;
    float ny = (vUv.y - 0.5) * 2.0;

    // Rapid slash sweep reveal from left to right across the 7.4m rift
    float sweepFront = mix(-1.05, 1.15, clamp(uProgress * 4.2, 0.0, 1.0));
    float sweepMask = 1.0 - smoothstep(sweepFront - 0.22, sweepFront + 0.04, nx);

    // Taper smoothly toward sharp razor tips at both ends
    float tipTaper = clamp(1.0 - pow(abs(nx), 2.3), 0.0, 1.0);
    float microWobble = sin(nx * 14.0 + uTime * 28.0) * 0.035 + sin(nx * 31.0 - uTime * 19.0) * 0.018;
    float distY = abs(ny + microWobble * tipTaper);

    // Razor-thin luminous blue-white core + magenta inner glow + vibrant orange outer flare
    float coreWidth = max(0.032, 0.115 * tipTaper * (1.0 - uProgress * 0.45));
    float auraWidth = max(0.09, 0.42 * tipTaper);
    float coreBand = exp(-pow(distY / coreWidth, 2.0));
    float magentaHalo = exp(-pow(distY / (auraWidth * 0.58), 2.0));
    float orangeRim = exp(-pow(distY / auraWidth, 1.7)) * smoothstep(coreWidth * 0.6, auraWidth * 0.72, distY);

    // Crisp ASCII fracture glyphs flickering along the dimensional rift
    vec2 cellCoord = vec2(vUv.x * 46.0 - uTime * 5.2, vUv.y * 5.0);
    vec2 cid = floor(cellCoord);
    vec2 cuv = fract(cellCoord);
    float r = hash21(cid + vec2(floor(uTime * 16.0) * 0.13, 3.7));
    float gIdx = r < 0.26 ? 1.0 : (r < 0.50 ? 2.0 : (r < 0.70 ? 3.0 : (r < 0.86 ? 14.0 : 11.0)));
    float glyphInk = sampleSpellGlyph(uSpellAtlas, gIdx, cuv);

    vec3 colBlueWhite = vec3(1.68, 1.92, 2.24);
    vec3 colMagenta = vec3(1.56, 0.16, 0.82);
    vec3 colOrange = vec3(1.62, 0.52, 0.12);

    vec3 col = colOrange * orangeRim * 0.95;
    col = mix(col, colMagenta, clamp(magentaHalo * 1.15, 0.0, 1.0));
    col = mix(col, colBlueWhite, clamp(coreBand * 1.12, 0.0, 1.0));
    col += mix(colMagenta, colBlueWhite, coreBand) * glyphInk * magentaHalo * 0.78;

    float combinedAlpha = max(coreBand * 1.15, max(magentaHalo * 0.82, orangeRim * 0.58 + glyphInk * magentaHalo * 0.72));
    float alpha = combinedAlpha * tipTaper * sweepMask * uStrength;
    if (alpha < 0.025) discard;

    gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.98));
  }
`;

// ============================================================================
// 4c. CRIMSON PORTAL SLIT SHADER (Vídeo 7, 00:09-00:12 — Fenda Rosa-Branco)
// ============================================================================
const CRIMSON_PORTAL_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uSpellAtlas;
  uniform float uTime;
  uniform float uProgress;
  uniform float uStrength;

  varying vec2 vUv;

  ${SPELL_ATLAS_GLSL_HELPERS}

  void main() {
    float nx = (vUv.x - 0.5) * 2.0;
    float ny = (vUv.y - 0.5) * 2.0;

    // Horizontal portal slit opens rapidly from center outward, holds, then seals cleanly
    float openFactor = smoothstep(0.0, 0.18, uProgress) * (1.0 - smoothstep(0.76, 1.0, uProgress));
    float activeHalfWidth = max(0.08, openFactor);
    float normSpan = abs(nx) / activeHalfWidth;
    if (normSpan > 1.0) discard;

    float slitTaper = clamp(1.0 - normSpan * normSpan, 0.0, 1.0);
    float ripple = sin(nx * 10.0 - uTime * 11.0) * 0.025 * slitTaper;
    float distY = abs(ny + ripple);

    float slitCore = exp(-pow(distY / max(0.038, 0.13 * slitTaper), 2.0));
    float roseGlow = exp(-pow(distY / max(0.11, 0.44 * slitTaper), 2.0));

    // Ascending luminous pink-white ASCII glyphs rising from the waist-height slit
    vec2 riseGrid = vec2(vUv.x * 24.0, vUv.y * 8.0 - uTime * 5.6);
    vec2 cid = floor(riseGrid);
    vec2 cuv = fract(riseGrid);
    float h = hash21(cid + vec2(floor(uTime * 11.0) * 0.09, 5.1));
    float gIdx = h < 0.25 ? 15.0 : (h < 0.50 ? 14.0 : (h < 0.72 ? 5.0 : (h < 0.88 ? 11.0 : 9.0)));
    float glyphInk = sampleSpellGlyph(uSpellAtlas, gIdx, cuv);
    float riseMask = smoothstep(-0.35, 0.05, ny) * (1.0 - smoothstep(0.15, 0.98, ny)) * slitTaper;

    vec3 colWhiteCore = vec3(1.96, 1.72, 1.88);
    vec3 colRosePink = vec3(1.58, 0.28, 0.66);
    vec3 colDeepCrimson = vec3(1.18, 0.10, 0.28);

    vec3 col = mix(colDeepCrimson, colRosePink, clamp(roseGlow * 1.1, 0.0, 1.0));
    col = mix(col, colWhiteCore, clamp(slitCore * 1.15, 0.0, 1.0));
    col += mix(colRosePink, colWhiteCore, 0.65) * glyphInk * riseMask * 0.95;

    float alpha = max(slitCore * 1.15, max(roseGlow * 0.78, glyphInk * riseMask * 0.95)) * slitTaper * uStrength;
    if (alpha < 0.025) discard;

    gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.98));
  }
`;

const FLAME_CURTAIN_LAYERS = 5;
const SPIRIT_PILLAR_COUNT = 6;
const SPARK_POOL_SIZE = 72;

const PILLAR_OFFSETS: ReadonlyArray<[number, number, number]> = [
  [0.0, 0.0, 0.0],
  [2.55, 0.65, 0.075],
  [-2.35, 1.25, 0.145],
  [1.45, -2.55, 0.215],
  [-1.95, -2.15, 0.285],
  [0.25, 3.05, 0.355],
];

interface SparkParticle {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  scale: number;
  glyphIdx: number;
  r: number;
  g: number;
  b: number;
}

export interface AsciiSpellVfxOptions {
  scene: THREE.Scene;
  lightRegistry: SceneLightRegistry;
  spellAtlas: GlyphAtlasGenerator;
  isSoftwareGl?: boolean;
  groundHeightSampler?: (x: number, z: number) => number;
  onNovaDetonate?: () => void;
  onPillarImpact?: (pillarIndex: number) => void;
}

const _sparkMat4 = new THREE.Matrix4();

/**
 * Pooled Monumental 3D-ASCII Spell VFX Engine (zero per-cast geometry allocation/disposal):
 * - `[Q]` Flame Curtain: 5 staggered curved vertical walls of rising golden-crimson ASCII glyphs (`| I # % 8 0`)
 * - `[E]` Rune Dome + 6 Celestial Pillars: tactical dashed ground circle + expanding dome -> 6 towering 12m cyan/violet glyph columns + ground impact rings
 * - `[R]` Impact Seal / Rune Nova: dashed geometric sigil with inscribed rotating triangle/hexagon converging -> explosive violet-silver ASCII shockwave dome
 * - Directional ASCII Spark Pool (`InstancedMesh`, 1 draw call) for flaming katana combos & spell impacts.
 */
export class AsciiSpellVfx {
  public readonly group = new THREE.Group();

  private readonly lightRegistry: SceneLightRegistry;
  private readonly groundHeightSampler?: (x: number, z: number) => number;
  private readonly onNovaDetonate?: () => void;
  private readonly onPillarImpact?: (pillarIndex: number) => void;
  private readonly isSoftwareGl: boolean;

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.ShaderMaterial[] = [];

  // 1. Flame Curtain Pool ([Q])
  private readonly flameRoot = new THREE.Group();
  private readonly flameLayers: Array<{ mesh: THREE.Mesh; mat: THREE.ShaderMaterial; baseScale: number }> = [];
  private readonly flameGroundGeo: THREE.PlaneGeometry;
  private readonly flameGroundBaseXZ: Float32Array;
  private readonly flameGroundMesh: THREE.Mesh;
  private readonly flameGroundMat: THREE.ShaderMaterial;
  private readonly flameThreeLight: THREE.PointLight;
  private readonly flameLightPos = new THREE.Vector3();
  private flameTimer = -1;
  private readonly flameDuration = 1.15;
  private flameOriginX = 0;
  private flameOriginY = 0;
  private flameOriginZ = 0;
  private flameYaw = 0;

  // 2. Rune Dome + Spirit Pillars Pool ([E])
  private readonly pillarRoot = new THREE.Group();
  private readonly runeCircleGeo: THREE.PlaneGeometry;
  private readonly runeCircleBaseXZ: Float32Array;
  private readonly runeCircleMesh: THREE.Mesh;
  private readonly runeCircleMat: THREE.ShaderMaterial;
  private readonly runeDomeMesh: THREE.Mesh;
  private readonly runeDomeMat: THREE.ShaderMaterial;
  private readonly pillars: Array<{
    mesh: THREE.Mesh;
    mat: THREE.ShaderMaterial;
    impactMesh: THREE.Mesh;
    impactMat: THREE.ShaderMaterial;
    offsetX: number;
    offsetZ: number;
    delay: number;
    impacted: boolean;
  }> = [];
  private readonly pillarThreeLight: THREE.PointLight;
  private readonly pillarLightPos = new THREE.Vector3();
  private pillarTimer = -1;
  private readonly pillarDuration = 1.28;
  private pillarTargetX = 0;
  private pillarTargetY = 0;
  private pillarTargetZ = 0;

  // 3. Impact Seal / Rune Nova Pool ([R])
  private readonly novaRoot = new THREE.Group();
  private readonly novaSigilGeo: THREE.PlaneGeometry;
  private readonly novaSigilBaseXZ: Float32Array;
  private readonly novaSigilMesh: THREE.Mesh;
  private readonly novaSigilMat: THREE.ShaderMaterial;
  private readonly novaDomeMesh: THREE.Mesh;
  private readonly novaDomeMat: THREE.ShaderMaterial;
  private readonly novaThreeLight: THREE.PointLight;
  private readonly novaLightPos = new THREE.Vector3();
  private novaTimer = -1;
  private readonly novaChargeDuration = 0.35;
  private readonly novaDuration = 1.18;
  private novaDetonated = false;

  // 4. Pooled Directional ASCII Spark Burst (InstancedMesh, 1 DC)
  private readonly sparkMesh: THREE.InstancedMesh;
  private readonly sparkMat: THREE.ShaderMaterial;
  private readonly sparks: SparkParticle[] = [];
  private readonly sparkGlyphAttr: THREE.InstancedBufferAttribute;
  private readonly sparkAlphaAttr: THREE.InstancedBufferAttribute;
  private readonly sparkColorAttr: THREE.InstancedBufferAttribute;

  // 5. Dimensional Slash Rift Pool (Vídeo 1, 00:08-00:11)
  private readonly sliceRoot = new THREE.Group();
  private readonly sliceMat: THREE.ShaderMaterial;
  private readonly sliceThreeLight: THREE.PointLight;
  private readonly sliceLightPos = new THREE.Vector3();
  private sliceTimer = -1;
  private readonly sliceDuration = 0.78;
  private sliceOriginX = 0;
  private sliceOriginY = 0;
  private sliceOriginZ = 0;
  private sliceYaw = 0;

  // 6. Crimson Summon Portal Pool (Vídeo 7, 00:09-00:12)
  private readonly portalRoot = new THREE.Group();
  private readonly portalMat: THREE.ShaderMaterial;
  private readonly portalThreeLight: THREE.PointLight;
  private readonly portalLightPos = new THREE.Vector3();
  private portalTimer = -1;
  private readonly portalDuration = 1.15;
  private portalEmitAccum = 0;
  private portalOriginX = 0;
  private portalOriginY = 0;
  private portalOriginZ = 0;
  private portalYaw = 0;
  private nextSparkSlot = 0;
  private activeSparkCount = 0;

  private lastActiveSpell: SpellType | null = null;
  private disposed = false;

  constructor(options: AsciiSpellVfxOptions) {
    this.lightRegistry = options.lightRegistry;
    this.groundHeightSampler = options.groundHeightSampler;
    this.onNovaDetonate = options.onNovaDetonate;
    this.onPillarImpact = options.onPillarImpact;
    this.isSoftwareGl = options.isSoftwareGl ?? false;

    const spellTex = options.spellAtlas.surfaceTexture;

    // ------------------------------------------------------------------------
    // 1. Pre-allocate [Q] Flame Curtain Pool
    // ------------------------------------------------------------------------
    this.flameRoot.visible = false;
    this.flameRoot.userData.skipWaterReflection = true;

    const sharedCurtainGeo = this.trackGeo(createCurvedCurtainGeometry(1.0, 3.65, Math.PI * 0.44, 28, 10));
    for (let i = 0; i < FLAME_CURTAIN_LAYERS; i++) {
      const mat = this.trackMat(
        new THREE.ShaderMaterial({
          vertexShader: FLAME_CURTAIN_VERT,
          fragmentShader: FLAME_CURTAIN_FRAG,
          transparent: true,
          depthWrite: false,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
          toneMapped: false,
          uniforms: {
            uSpellAtlas: { value: spellTex },
            uTime: { value: 0 },
            uProgress: { value: 0 },
            uStrength: { value: 0 },
            uLayerIndex: { value: i },
            uGridCount: { value: new THREE.Vector2(30 + i * 5, 13) },
          },
        })
      );
      const mesh = new THREE.Mesh(sharedCurtainGeo, mat);
      mesh.userData.skipNormalPass = true;
      mesh.renderOrder = 6;
      this.flameRoot.add(mesh);
      this.flameLayers.push({ mesh, mat, baseScale: 1.45 + i * 1.15 });
    }

    this.flameGroundGeo = this.trackGeo(new THREE.PlaneGeometry(11.0, 9.6, 12, 12));
    this.flameGroundGeo.rotateX(-Math.PI * 0.5);
    this.flameGroundGeo.translate(0, 0.12, 4.4);
    this.flameGroundBaseXZ = this.captureLocalXZ(this.flameGroundGeo);
    this.flameGroundMat = this.trackMat(
      new THREE.ShaderMaterial({
        vertexShader: BASIC_UV_VERT,
        fragmentShader: FLAME_GROUND_ARC_FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
        uniforms: {
          uSpellAtlas: { value: spellTex },
          uTime: { value: 0 },
          uProgress: { value: 0 },
          uStrength: { value: 0 },
        },
      })
    );
    this.flameGroundMesh = new THREE.Mesh(this.flameGroundGeo, this.flameGroundMat);
    this.flameGroundMesh.userData.skipNormalPass = true;
    this.flameGroundMesh.renderOrder = 5;
    this.flameRoot.add(this.flameGroundMesh);
    this.group.add(this.flameRoot);

    this.flameThreeLight = new THREE.PointLight(0xff7d1a, 0, 15.0, 1.5);
    options.scene.add(this.flameThreeLight);
    this.lightRegistry.registerPointLight({
      id: 'spellFlameLight',
      position: this.flameLightPos,
      color: 0xff7d1a,
      intensity: 0,
      distance: 14.5,
      decay: 1.5,
    });

    // ------------------------------------------------------------------------
    // 2. Pre-allocate [E] Rune Dome + 6 Celestial Pillars Pool
    // ------------------------------------------------------------------------
    this.pillarRoot.visible = false;
    this.pillarRoot.userData.skipWaterReflection = true;

    this.runeCircleGeo = this.trackGeo(new THREE.PlaneGeometry(10.6, 10.6, 12, 12));
    this.runeCircleGeo.rotateX(-Math.PI * 0.5);
    this.runeCircleBaseXZ = this.captureLocalXZ(this.runeCircleGeo);
    this.runeCircleMat = this.trackMat(
      new THREE.ShaderMaterial({
        vertexShader: BASIC_UV_VERT,
        fragmentShader: RUNE_GROUND_CIRCLE_FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
        uniforms: {
          uSpellAtlas: { value: spellTex },
          uTime: { value: 0 },
          uProgress: { value: 0 },
          uStrength: { value: 0 },
        },
      })
    );
    this.runeCircleMesh = new THREE.Mesh(this.runeCircleGeo, this.runeCircleMat);
    this.runeCircleMesh.userData.skipNormalPass = true;
    this.runeCircleMesh.renderOrder = 5;
    this.pillarRoot.add(this.runeCircleMesh);

    const domeGeo = this.trackGeo(
      new THREE.SphereGeometry(4.35, 36, 16, 0, Math.PI * 2, 0, Math.PI * 0.5)
    );
    this.runeDomeMat = this.trackMat(
      new THREE.ShaderMaterial({
        vertexShader: BASIC_UV_VERT,
        fragmentShader: RUNE_DOME_FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
        uniforms: {
          uSpellAtlas: { value: spellTex },
          uTime: { value: 0 },
          uProgress: { value: 0 },
          uStrength: { value: 0 },
        },
      })
    );
    this.runeDomeMesh = new THREE.Mesh(domeGeo, this.runeDomeMat);
    this.runeDomeMesh.userData.skipNormalPass = true;
    this.runeDomeMesh.renderOrder = 5;
    this.pillarRoot.add(this.runeDomeMesh);

    const sharedPillarGeo = this.trackGeo(new THREE.CylinderGeometry(0.50, 0.60, 13.2, 18, 1, true));
    sharedPillarGeo.translate(0, 6.6, 0);
    const sharedImpactGeo = this.trackGeo(new THREE.PlaneGeometry(3.8, 3.8, 1, 1));
    sharedImpactGeo.rotateX(-Math.PI * 0.5);

    for (let i = 0; i < SPIRIT_PILLAR_COUNT; i++) {
      const [ox, oz, delay] = PILLAR_OFFSETS[i];
      const pMat = this.trackMat(
        new THREE.ShaderMaterial({
          vertexShader: SPIRIT_PILLAR_VERT,
          fragmentShader: SPIRIT_PILLAR_FRAG,
          transparent: true,
          depthWrite: false,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
          toneMapped: false,
          uniforms: {
            uSpellAtlas: { value: spellTex },
            uTime: { value: 0 },
            uProgress: { value: 0 },
            uStrength: { value: 0 },
            uPillarSeed: { value: i * 1.93 + 0.7 },
          },
        })
      );
      const pMesh = new THREE.Mesh(sharedPillarGeo, pMat);
      pMesh.visible = false;
      pMesh.userData.skipNormalPass = true;
      pMesh.renderOrder = 6;
      this.pillarRoot.add(pMesh);

      const iMat = this.trackMat(
        new THREE.ShaderMaterial({
          vertexShader: BASIC_UV_VERT,
          fragmentShader: PILLAR_IMPACT_RING_FRAG,
          transparent: true,
          depthWrite: false,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
          toneMapped: false,
          uniforms: {
            uSpellAtlas: { value: spellTex },
            uProgress: { value: 0 },
            uStrength: { value: 0 },
          },
        })
      );
      const iMesh = new THREE.Mesh(sharedImpactGeo, iMat);
      iMesh.visible = false;
      iMesh.userData.skipNormalPass = true;
      iMesh.renderOrder = 5;
      this.pillarRoot.add(iMesh);

      this.pillars.push({
        mesh: pMesh,
        mat: pMat,
        impactMesh: iMesh,
        impactMat: iMat,
        offsetX: ox,
        offsetZ: oz,
        delay,
        impacted: false,
      });
    }
    this.group.add(this.pillarRoot);

    this.pillarThreeLight = new THREE.PointLight(0x52d6ff, 0, 17.0, 1.45);
    options.scene.add(this.pillarThreeLight);
    this.lightRegistry.registerPointLight({
      id: 'spellPillarLight',
      position: this.pillarLightPos,
      color: 0x52d6ff,
      intensity: 0,
      distance: 16.5,
      decay: 1.45,
    });

    // ------------------------------------------------------------------------
    // 3. Pre-allocate [R] Impact Seal / Rune Nova Pool
    // ------------------------------------------------------------------------
    this.novaRoot.visible = false;
    this.novaRoot.userData.skipWaterReflection = true;

    this.novaSigilGeo = this.trackGeo(new THREE.PlaneGeometry(11.2, 11.2, 16, 16));
    this.novaSigilGeo.rotateX(-Math.PI * 0.5);
    this.novaSigilBaseXZ = this.captureLocalXZ(this.novaSigilGeo);
    this.novaSigilMat = this.trackMat(
      new THREE.ShaderMaterial({
        vertexShader: BASIC_UV_VERT,
        fragmentShader: RUNE_SIGIL_GROUND_FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
        uniforms: {
          uSpellAtlas: { value: spellTex },
          uTime: { value: 0 },
          uProgress: { value: 0 },
          uChargeProgress: { value: 0 },
          uNovaProgress: { value: 0 },
          uStrength: { value: 0 },
        },
      })
    );
    this.novaSigilMesh = new THREE.Mesh(this.novaSigilGeo, this.novaSigilMat);
    this.novaSigilMesh.userData.skipNormalPass = true;
    this.novaSigilMesh.renderOrder = 5;
    this.novaRoot.add(this.novaSigilMesh);

    const novaDomeGeo = this.trackGeo(
      new THREE.SphereGeometry(1.0, 32, 16, 0, Math.PI * 2, 0, Math.PI * 0.5)
    );
    this.novaDomeMat = this.trackMat(
      new THREE.ShaderMaterial({
        vertexShader: BASIC_UV_VERT,
        fragmentShader: RUNE_NOVA_DOME_FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
        uniforms: {
          uSpellAtlas: { value: spellTex },
          uTime: { value: 0 },
          uProgress: { value: 0 },
          uStrength: { value: 0 },
        },
      })
    );
    this.novaDomeMesh = new THREE.Mesh(novaDomeGeo, this.novaDomeMat);
    this.novaDomeMesh.visible = false;
    this.novaDomeMesh.userData.skipNormalPass = true;
    this.novaDomeMesh.renderOrder = 6;
    this.novaRoot.add(this.novaDomeMesh);
    this.group.add(this.novaRoot);

    this.novaThreeLight = new THREE.PointLight(0xb278ff, 0, 18.0, 1.4);
    options.scene.add(this.novaThreeLight);
    this.lightRegistry.registerPointLight({
      id: 'spellNovaLight',
      position: this.novaLightPos,
      color: 0xb278ff,
      intensity: 0,
      distance: 17.5,
      decay: 1.4,
    });

    // ------------------------------------------------------------------------
    // 4. Pre-allocate Pooled Directional ASCII Spark Burst (InstancedMesh)
    // ------------------------------------------------------------------------
    const sparkQuad = this.trackGeo(new THREE.PlaneGeometry(0.32, 0.42, 1, 1));
    this.sparkGlyphAttr = new THREE.InstancedBufferAttribute(new Float32Array(SPARK_POOL_SIZE), 1);
    this.sparkAlphaAttr = new THREE.InstancedBufferAttribute(new Float32Array(SPARK_POOL_SIZE), 1);
    this.sparkColorAttr = new THREE.InstancedBufferAttribute(new Float32Array(SPARK_POOL_SIZE * 3), 3);
    sparkQuad.setAttribute('aGlyphIdx', this.sparkGlyphAttr);
    sparkQuad.setAttribute('aAlpha', this.sparkAlphaAttr);
    sparkQuad.setAttribute('aColor', this.sparkColorAttr);

    this.sparkMat = this.trackMat(
      new THREE.ShaderMaterial({
        vertexShader: ASCII_SPARK_VERT,
        fragmentShader: ASCII_SPARK_FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
        uniforms: {
          uSpellAtlas: { value: spellTex },
        },
      })
    );

    this.sparkMesh = new THREE.InstancedMesh(sparkQuad, this.sparkMat, SPARK_POOL_SIZE);
    this.sparkMesh.frustumCulled = false;
    this.sparkMesh.visible = false;
    this.sparkMesh.userData.skipNormalPass = true;
    this.sparkMesh.userData.skipWaterReflection = true;
    this.sparkMesh.renderOrder = 7;

    for (let i = 0; i < SPARK_POOL_SIZE; i++) {
      this.sparks.push({
        active: false,
        x: 0,
        y: -100,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        age: 0,
        life: 0.35,
        scale: 0.8,
        glyphIdx: 14,
        r: 1.4,
        g: 0.9,
        b: 0.3,
      });
      _sparkMat4.makeScale(0.0001, 0.0001, 0.0001);
      this.sparkMesh.setMatrixAt(i, _sparkMat4);
    }
    this.sparkMesh.instanceMatrix.needsUpdate = true;
    this.group.add(this.sparkMesh);

    // ------------------------------------------------------------------------
    // 5. Pre-allocate Dimensional Slash Horizontal Rift Pool (7.4m, 2 crossed ribbons)
    // ------------------------------------------------------------------------
    this.sliceRoot.visible = false;
    this.sliceRoot.userData.skipWaterReflection = true;

    this.sliceMat = this.trackMat(
      new THREE.ShaderMaterial({
        vertexShader: BASIC_UV_VERT,
        fragmentShader: DIMENSIONAL_SLASH_FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
        uniforms: {
          uSpellAtlas: { value: spellTex },
          uTime: { value: 0 },
          uProgress: { value: 0 },
          uStrength: { value: 0 },
        },
      })
    );
    const sliceVertGeo = this.trackGeo(new THREE.PlaneGeometry(7.4, 1.38, 1, 1));
    const sliceVertMesh = new THREE.Mesh(sliceVertGeo, this.sliceMat);
    sliceVertMesh.userData.skipNormalPass = true;
    sliceVertMesh.renderOrder = 8;
    this.sliceRoot.add(sliceVertMesh);

    const sliceHorizGeo = this.trackGeo(new THREE.PlaneGeometry(7.4, 0.86, 1, 1));
    sliceHorizGeo.rotateX(-Math.PI * 0.5);
    const sliceHorizMesh = new THREE.Mesh(sliceHorizGeo, this.sliceMat);
    sliceHorizMesh.userData.skipNormalPass = true;
    sliceHorizMesh.renderOrder = 8;
    this.sliceRoot.add(sliceHorizMesh);
    this.group.add(this.sliceRoot);

    this.sliceThreeLight = new THREE.PointLight(0xff3ea5, 0, 16.0, 1.45);
    options.scene.add(this.sliceThreeLight);
    this.lightRegistry.registerPointLight({
      id: 'spellSliceLight',
      position: this.sliceLightPos,
      color: 0xff3ea5,
      intensity: 0,
      distance: 15.5,
      decay: 1.45,
    });

    // ------------------------------------------------------------------------
    // 6. Pre-allocate Crimson Summon Portal Slit Pool (3.6m horizontal pink-white slit)
    // ------------------------------------------------------------------------
    this.portalRoot.visible = false;
    this.portalRoot.userData.skipWaterReflection = true;

    this.portalMat = this.trackMat(
      new THREE.ShaderMaterial({
        vertexShader: BASIC_UV_VERT,
        fragmentShader: CRIMSON_PORTAL_FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
        uniforms: {
          uSpellAtlas: { value: spellTex },
          uTime: { value: 0 },
          uProgress: { value: 0 },
          uStrength: { value: 0 },
        },
      })
    );
    const portalVertGeo = this.trackGeo(new THREE.PlaneGeometry(3.6, 1.42, 1, 1));
    const portalVertMesh = new THREE.Mesh(portalVertGeo, this.portalMat);
    portalVertMesh.userData.skipNormalPass = true;
    portalVertMesh.renderOrder = 8;
    this.portalRoot.add(portalVertMesh);

    const portalHorizGeo = this.trackGeo(new THREE.PlaneGeometry(3.6, 0.72, 1, 1));
    portalHorizGeo.rotateX(-Math.PI * 0.5);
    const portalHorizMesh = new THREE.Mesh(portalHorizGeo, this.portalMat);
    portalHorizMesh.userData.skipNormalPass = true;
    portalHorizMesh.renderOrder = 8;
    this.portalRoot.add(portalHorizMesh);
    this.group.add(this.portalRoot);

    this.portalThreeLight = new THREE.PointLight(0xff3b78, 0, 14.0, 1.45);
    options.scene.add(this.portalThreeLight);
    this.lightRegistry.registerPointLight({
      id: 'spellPortalLight',
      position: this.portalLightPos,
      color: 0xff3b78,
      intensity: 0,
      distance: 13.5,
      decay: 1.45,
    });
  }

  private trackGeo<T extends THREE.BufferGeometry>(geo: T): T {
    this.geometries.push(geo);
    return geo;
  }

  private trackMat<T extends THREE.ShaderMaterial>(mat: T): T {
    this.materials.push(mat);
    return mat;
  }

  /**
   * Captures a ground plane's local XZ vertices once at initialization so terrain conforming runs with zero heap allocations.
   */
  private captureLocalXZ(geo: THREE.PlaneGeometry): Float32Array {
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const count = pos.count;
    const xz = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      xz[i * 2] = pos.getX(i);
      xz[i * 2 + 1] = pos.getZ(i);
    }
    return xz;
  }

  /**
   * Drapes a pre-allocated subdivided ground plane over sloped terrain in-place (zero per-cast allocation).
   */
  private conformPlaneToTerrain(
    geo: THREE.PlaneGeometry,
    baseXZ: Float32Array,
    originX: number,
    originY: number,
    originZ: number,
    yOffset: number,
    yaw = 0
  ): void {
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const count = pos.count;
    const sampler = this.groundHeightSampler;
    if (!sampler) {
      for (let i = 0; i < count; i++) {
        pos.setY(i, yOffset);
      }
      pos.needsUpdate = true;
      return;
    }

    const cosY = yaw !== 0 ? Math.cos(yaw) : 1;
    const sinY = yaw !== 0 ? Math.sin(yaw) : 0;
    for (let i = 0; i < count; i++) {
      const lx = baseXZ[i * 2];
      const lz = baseXZ[i * 2 + 1];
      const wx = originX + lx * cosY + lz * sinY;
      const wz = originZ - lx * sinY + lz * cosY;
      const groundY = sampler(wx, wz);
      pos.setY(i, groundY - originY + yOffset);
    }
    pos.needsUpdate = true;
  }

  /**
   * [Q] Onda / Muralha de Chamas ASCII — sweeping vertical curtain of golden-crimson flame glyphs.
   */
  public castFlameCurtain(
    origin: { x: number; y: number; z: number },
    yaw: number
  ): void {
    if (this.disposed) return;
    this.flameOriginX = origin.x;
    this.flameOriginY = origin.y;
    this.flameOriginZ = origin.z;
    this.flameYaw = yaw;
    this.flameTimer = 0;
    this.lastActiveSpell = 'flame_curtain';

    this.flameRoot.position.set(origin.x, origin.y, origin.z);
    this.flameRoot.rotation.set(0, yaw, 0);
    this.flameRoot.visible = true;
    this.conformPlaneToTerrain(
      this.flameGroundGeo,
      this.flameGroundBaseXZ,
      origin.x,
      origin.y,
      origin.z,
      0.13,
      yaw
    );

    for (let i = 0; i < this.flameLayers.length; i++) {
      const layer = this.flameLayers[i];
      layer.mesh.scale.set(layer.baseScale * 0.45, 0.35, layer.baseScale * 0.45);
      layer.mat.uniforms.uProgress.value = 0;
      layer.mat.uniforms.uStrength.value = 1.0;
    }
    this.flameGroundMat.uniforms.uProgress.value = 0;
    this.flameGroundMat.uniforms.uStrength.value = 1.0;

    this.spawnDirectionalSparks(
      origin.x + Math.sin(yaw) * 1.4,
      origin.y + 1.25,
      origin.z + Math.cos(yaw) * 1.4,
      yaw,
      14,
      'flame'
    );
  }

  /**
   * [E] Domo de Runas + Pilares Celestes — tactical dashed ground dome followed by 6 towering 13m pillars.
   */
  public castSpiritPillars(target: { x: number; y: number; z: number }): void {
    if (this.disposed) return;
    this.pillarTargetX = target.x;
    this.pillarTargetY = target.y;
    this.pillarTargetZ = target.z;
    this.pillarTimer = 0;
    this.lastActiveSpell = 'spirit_pillars';

    this.pillarRoot.position.set(target.x, target.y, target.z);
    this.pillarRoot.visible = true;
    this.conformPlaneToTerrain(
      this.runeCircleGeo,
      this.runeCircleBaseXZ,
      target.x,
      target.y,
      target.z,
      0.14
    );

    this.runeDomeMesh.visible = true;
    this.runeDomeMesh.scale.set(0.25, 0.25, 0.25);

    this.runeCircleMat.uniforms.uProgress.value = 0;
    this.runeCircleMat.uniforms.uStrength.value = 1.0;
    this.runeDomeMat.uniforms.uProgress.value = 0;
    this.runeDomeMat.uniforms.uStrength.value = 1.0;

    for (let i = 0; i < this.pillars.length; i++) {
      const p = this.pillars[i];
      const wx = target.x + p.offsetX;
      const wz = target.z + p.offsetZ;
      const groundY = this.groundHeightSampler ? this.groundHeightSampler(wx, wz) : target.y;
      const localY = groundY - target.y;
      p.mesh.position.set(p.offsetX, localY + 12.0, p.offsetZ);
      p.mesh.visible = false;
      p.mat.uniforms.uProgress.value = 0;
      p.mat.uniforms.uStrength.value = 0;

      p.impactMesh.position.set(p.offsetX, localY + 0.14, p.offsetZ);
      p.impactMesh.visible = false;
      p.impactMat.uniforms.uProgress.value = 0;
      p.impactMat.uniforms.uStrength.value = 0;
      p.impacted = false;
    }
  }

  /**
   * [R] Selo de Impacto / Nova Rúnica — dashed geometric sigil charge -> explosive violet-silver ASCII dome.
   */
  public castRuneNova(origin: { x: number; y: number; z: number }): void {
    if (this.disposed) return;
    this.novaTimer = 0;
    this.novaDetonated = false;
    this.lastActiveSpell = 'rune_nova';

    this.novaRoot.position.set(origin.x, origin.y, origin.z);
    this.novaRoot.visible = true;
    this.conformPlaneToTerrain(
      this.novaSigilGeo,
      this.novaSigilBaseXZ,
      origin.x,
      origin.y,
      origin.z,
      0.15
    );

    this.novaDomeMesh.visible = false;
    this.novaDomeMesh.scale.set(0.5, 0.5, 0.5);

    this.novaSigilMat.uniforms.uProgress.value = 0;
    this.novaSigilMat.uniforms.uChargeProgress.value = 0;
    this.novaSigilMat.uniforms.uNovaProgress.value = 0;
    this.novaSigilMat.uniforms.uStrength.value = 1.0;
    this.novaDomeMat.uniforms.uProgress.value = 0;
    this.novaDomeMat.uniforms.uStrength.value = 0;

    this.novaLightPos.set(origin.x, origin.y + 1.4, origin.z);
  }

  /**
   * Dimensional Slash (Vídeo 1, 00:08-00:11) — 7.4m razor-thin horizontal rift with
   * blue-white luminous core, magenta/orange outer glow, and pink spark burst along the line.
   */
  public castDimensionalSlash(
    origin: { x: number; y: number; z: number },
    yaw: number
  ): void {
    if (this.disposed) return;
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);

    const centerX = origin.x + fx * 2.15;
    const centerY = origin.y + 1.18;
    const centerZ = origin.z + fz * 2.15;

    this.sliceOriginX = centerX;
    this.sliceOriginY = centerY;
    this.sliceOriginZ = centerZ;
    this.sliceYaw = yaw;
    this.sliceTimer = 0;
    this.lastActiveSpell = 'flame_curtain';

    this.sliceRoot.position.set(centerX, centerY, centerZ);
    this.sliceRoot.rotation.set(0, yaw, -0.05);
    this.sliceRoot.scale.set(1.0, 1.0, 1.0);
    this.sliceRoot.visible = true;
    this.sliceMat.uniforms.uProgress.value = 0;
    this.sliceMat.uniforms.uStrength.value = 1.0;

    this.sliceLightPos.set(centerX, centerY + 0.35, centerZ);
    this.sliceThreeLight.position.copy(this.sliceLightPos);
    this.sliceThreeLight.intensity = this.isSoftwareGl ? 0 : 28.0;
    this.lightRegistry.updatePointLight('spellSliceLight', this.sliceLightPos, 3.6);

    // Emit pink-magenta & orange sparks along the entire 7.4m slash tear
    const samples = 5;
    for (let s = 0; s < samples; s++) {
      const along = ((s / (samples - 1)) - 0.5) * 6.4;
      this.spawnDirectionalSparks(
        centerX + rx * along,
        centerY + (s % 2 === 0 ? 0.08 : -0.08),
        centerZ + rz * along,
        yaw,
        4,
        'magenta'
      );
    }
  }

  /**
   * Crimson Summon Portal (Vídeo 7, 00:09-00:12) — luminous pink-white horizontal waist-height slit
   * with ascending particles from which the 2 crimson samurai allies emerge.
   */
  public castCrimsonPortal(
    position: { x: number; y: number; z: number },
    yaw: number
  ): void {
    if (this.disposed) return;
    const portalY = position.y + 1.08;
    this.portalOriginX = position.x;
    this.portalOriginY = portalY;
    this.portalOriginZ = position.z;
    this.portalYaw = yaw;
    this.portalTimer = 0;
    this.portalEmitAccum = 0;
    this.lastActiveSpell = 'rune_nova';

    this.portalRoot.position.set(position.x, portalY, position.z);
    this.portalRoot.rotation.set(0, yaw, 0);
    this.portalRoot.scale.set(1.0, 1.0, 1.0);
    this.portalRoot.visible = true;
    this.portalMat.uniforms.uProgress.value = 0;
    this.portalMat.uniforms.uStrength.value = 1.0;

    this.portalLightPos.set(position.x, portalY + 0.25, position.z);
    this.portalThreeLight.position.copy(this.portalLightPos);
    this.portalThreeLight.intensity = this.isSoftwareGl ? 0 : 24.0;
    this.lightRegistry.updatePointLight('spellPortalLight', this.portalLightPos, 3.2);

    this.spawnDirectionalSparks(position.x, portalY, position.z, yaw, 14, 'magenta');
  }

  /**
   * Emits a pooled burst of razor-sharp directional ASCII sparks (`* + / \ # 0`) for katana combos or impacts.
   */
  public spawnDirectionalSparks(
    x: number,
    y: number,
    z: number,
    yaw: number,
    count = 10,
    palette: 'flame' | 'cyan' | 'violet' | 'magenta' = 'flame'
  ): void {
    if (this.disposed) return;
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);

    const sparkGlyphs =
      palette === 'flame'
        ? [14, 15, 3, 4, 11, 9]
        : palette === 'magenta'
          ? [14, 15, 11, 13, 9, 3]
          : [14, 15, 13, 9, 7, 8];

    for (let i = 0; i < count; i++) {
      const slot = this.sparks[this.nextSparkSlot];
      this.nextSparkSlot = (this.nextSparkSlot + 1) % SPARK_POOL_SIZE;

      const spread = ((i / Math.max(1, count - 1)) - 0.5) * 1.6 + (Math.random() - 0.5) * 0.45;
      const forwardSpd = 3.2 + Math.random() * 5.2;
      const sideSpd = spread * (2.6 + Math.random() * 2.4);

      slot.active = true;
      slot.x = x + (Math.random() - 0.5) * 0.55;
      slot.y = y + (Math.random() - 0.5) * 0.45;
      slot.z = z + (Math.random() - 0.5) * 0.55;
      slot.vx = fx * forwardSpd + rx * sideSpd;
      slot.vy = palette === 'magenta' ? 2.2 + Math.random() * 3.9 : 1.6 + Math.random() * 3.8;
      slot.vz = fz * forwardSpd + rz * sideSpd;
      slot.age = 0;
      slot.life = 0.28 + Math.random() * 0.32;
      slot.scale = 0.55 + Math.random() * 0.55;
      slot.glyphIdx = sparkGlyphs[i % sparkGlyphs.length];

      if (palette === 'flame') {
        const hot = i % 3 === 0;
        slot.r = hot ? 1.48 : 1.38;
        slot.g = hot ? 1.24 : 0.54;
        slot.b = hot ? 0.56 : 0.14;
      } else if (palette === 'cyan') {
        slot.r = 0.72;
        slot.g = 1.38;
        slot.b = 1.54;
      } else if (palette === 'magenta') {
        const whiteCore = i % 4 === 0;
        const orangeEdge = i % 4 === 3;
        slot.r = whiteCore ? 1.68 : orangeEdge ? 1.56 : 1.58;
        slot.g = whiteCore ? 1.52 : orangeEdge ? 0.58 : 0.28;
        slot.b = whiteCore ? 1.72 : orangeEdge ? 0.22 : 0.88;
      } else {
        slot.r = 1.18;
        slot.g = 0.78;
        slot.b = 1.54;
      }
    }
    this.sparkMesh.visible = true;
  }

  public isAnySpellActive(): boolean {
    return (
      this.flameTimer >= 0 ||
      this.pillarTimer >= 0 ||
      this.novaTimer >= 0 ||
      this.sliceTimer >= 0 ||
      this.portalTimer >= 0
    );
  }

  public getActiveSpellType(): SpellType | null {
    if (this.novaTimer >= 0 || this.portalTimer >= 0) return 'rune_nova';
    if (this.pillarTimer >= 0) return 'spirit_pillars';
    if (this.flameTimer >= 0 || this.sliceTimer >= 0) return 'flame_curtain';
    return null;
  }

  public getLastActiveSpell(): SpellType | null {
    return this.getActiveSpellType() ?? this.lastActiveSpell;
  }

  public setWireframe(wireframe: boolean): void {
    for (let i = 0; i < this.materials.length; i++) {
      this.materials[i].wireframe = wireframe;
    }
  }

  public update(dt: number, elapsedTime: number): void {
    if (this.disposed) return;
    const safeDt = Math.max(0.001, Math.min(dt, 0.05));

    // --- 1. Update [Q] Flame Curtain ---
    if (this.flameTimer >= 0) {
      this.flameTimer += safeDt;
      const t = Math.min(1.0, this.flameTimer / this.flameDuration);
      const envIn = Math.min(1.0, t / 0.12);
      const envOut = Math.pow(1.0 - t, 1.22);
      const strength = envIn * envOut;

      for (let i = 0; i < this.flameLayers.length; i++) {
        const layer = this.flameLayers[i];
        const staggerT = Math.max(0, Math.min(1, (t - i * 0.055) / 0.78));
        const reach = 1.35 + staggerT * (2.6 + i * 1.18);
        const hScale = (0.55 + 0.65 * Math.sin(Math.min(1.0, staggerT * 1.35) * Math.PI * 0.5)) * (1.0 - i * 0.06);
        layer.mesh.scale.set(reach, hScale, reach);
        layer.mat.uniforms.uTime.value = elapsedTime;
        layer.mat.uniforms.uProgress.value = staggerT;
        layer.mat.uniforms.uStrength.value = strength * (1.0 - i * 0.09);
      }

      this.flameGroundMat.uniforms.uTime.value = elapsedTime;
      this.flameGroundMat.uniforms.uProgress.value = t;
      this.flameGroundMat.uniforms.uStrength.value = strength * 0.9;

      // Advance warm PointLight along the expanding fire wave
      const lightReach = 1.6 + Math.pow(t, 0.65) * 5.8;
      this.flameLightPos.set(
        this.flameOriginX + Math.sin(this.flameYaw) * lightReach,
        this.flameOriginY + 1.8,
        this.flameOriginZ + Math.cos(this.flameYaw) * lightReach
      );
      const flicker = 0.90 + 0.18 * Math.sin(elapsedTime * 29.0);
      this.flameThreeLight.position.copy(this.flameLightPos);
      this.flameThreeLight.intensity = this.isSoftwareGl ? 0 : 24.0 * strength * flicker;
      this.lightRegistry.updatePointLight(
        'spellFlameLight',
        this.flameLightPos,
        3.2 * strength * flicker
      );

      if (this.flameTimer >= this.flameDuration) {
        this.flameTimer = -1;
        this.flameRoot.visible = false;
        this.flameThreeLight.intensity = 0;
        this.lightRegistry.updatePointLight('spellFlameLight', undefined, 0);
      }
    }

    // --- 2. Update [E] Rune Dome + 6 Celestial Pillars ---
    if (this.pillarTimer >= 0) {
      this.pillarTimer += safeDt;
      const t = Math.min(1.0, this.pillarTimer / this.pillarDuration);
      const circleFade = Math.min(1.0, t / 0.14) * Math.pow(1.0 - t, 0.85);
      this.runeCircleMat.uniforms.uTime.value = elapsedTime;
      this.runeCircleMat.uniforms.uProgress.value = t;
      this.runeCircleMat.uniforms.uStrength.value = circleFade;

      // Dome expands rapidly in Phase 1 (0..0.28s) and fades out by 0.58s
      const domeT = Math.min(1.0, this.pillarTimer / 0.58);
      if (domeT < 1.0) {
        const domeExpand = Math.sin(Math.min(1.0, this.pillarTimer / 0.26) * Math.PI * 0.5);
        const s = 0.25 + domeExpand * 0.78;
        this.runeDomeMesh.scale.set(s, s * 0.82, s);
        this.runeDomeMesh.visible = true;
        this.runeDomeMat.uniforms.uTime.value = elapsedTime;
        this.runeDomeMat.uniforms.uProgress.value = domeT;
        this.runeDomeMat.uniforms.uStrength.value = Math.sin(domeT * Math.PI) * 0.88;
      } else {
        this.runeDomeMesh.visible = false;
      }

      // Phase 2: 6 towering pillars crash down starting at 0.18s
      let peakPillarLight = 0;
      for (let i = 0; i < this.pillars.length; i++) {
        const p = this.pillars[i];
        const localElapsed = this.pillarTimer - (0.18 + p.delay);
        if (localElapsed < 0) {
          p.mesh.visible = false;
          p.impactMesh.visible = false;
          continue;
        }
        const pDur = 0.72;
        const pt = Math.min(1.0, localElapsed / pDur);
        if (pt >= 1.0) {
          p.mesh.visible = false;
          p.impactMesh.visible = false;
          continue;
        }

        const dropFrac = Math.min(1.0, localElapsed / 0.085);
        const wx = this.pillarTargetX + p.offsetX;
        const wz = this.pillarTargetZ + p.offsetZ;
        const groundY = this.groundHeightSampler ? this.groundHeightSampler(wx, wz) : this.pillarTargetY;
        const localBaseY = groundY - this.pillarTargetY;

        p.mesh.visible = true;
        p.mesh.position.y = localBaseY + (1.0 - dropFrac) * 11.5;
        const widthPulse = 0.85 + 0.35 * Math.sin(Math.min(1.0, pt * 2.2) * Math.PI * 0.5);
        p.mesh.scale.set(widthPulse, 1.0, widthPulse);

        const pStrength = Math.min(1.0, pt / 0.12) * Math.pow(1.0 - pt, 1.15);
        p.mat.uniforms.uTime.value = elapsedTime;
        p.mat.uniforms.uProgress.value = pt;
        p.mat.uniforms.uStrength.value = pStrength;
        peakPillarLight = Math.max(peakPillarLight, pStrength);

        if (dropFrac >= 0.98 && !p.impacted) {
          p.impacted = true;
          this.onPillarImpact?.(i);
          this.spawnDirectionalSparks(wx, groundY + 0.35, wz, i * 1.1, 5, 'cyan');
        }

        if (p.impacted) {
          p.impactMesh.visible = true;
          p.impactMat.uniforms.uProgress.value = pt;
          p.impactMat.uniforms.uStrength.value = Math.pow(1.0 - pt, 1.15);
        }
      }

      const lightStrength = Math.max(circleFade * 0.45, peakPillarLight);
      this.pillarLightPos.set(this.pillarTargetX, this.pillarTargetY + 3.2, this.pillarTargetZ);
      this.pillarThreeLight.position.copy(this.pillarLightPos);
      this.pillarThreeLight.intensity = this.isSoftwareGl ? 0 : 28.0 * lightStrength;
      this.lightRegistry.updatePointLight(
        'spellPillarLight',
        this.pillarLightPos,
        3.6 * lightStrength
      );

      if (this.pillarTimer >= this.pillarDuration) {
        this.pillarTimer = -1;
        this.pillarRoot.visible = false;
        this.pillarThreeLight.intensity = 0;
        this.lightRegistry.updatePointLight('spellPillarLight', undefined, 0);
      }
    }

    // --- 3. Update [R] Impact Seal / Rune Nova ---
    if (this.novaTimer >= 0) {
      this.novaTimer += safeDt;
      const totalT = Math.min(1.0, this.novaTimer / this.novaDuration);
      const chargeT = Math.min(1.0, this.novaTimer / this.novaChargeDuration);
      const novaElapsed = Math.max(0, this.novaTimer - this.novaChargeDuration);
      const novaDur = this.novaDuration - this.novaChargeDuration;
      const novaT = Math.min(1.0, novaElapsed / Math.max(0.1, novaDur));

      if (!this.novaDetonated && this.novaTimer >= this.novaChargeDuration) {
        this.novaDetonated = true;
        this.onNovaDetonate?.();
        this.spawnDirectionalSparks(
          this.novaRoot.position.x,
          this.novaRoot.position.y + 1.1,
          this.novaRoot.position.z,
          0,
          16,
          'violet'
        );
      }

      const sigilStrength = Math.min(1.0, totalT / 0.10) * Math.pow(1.0 - totalT, 0.85);
      this.novaSigilMat.uniforms.uTime.value = elapsedTime;
      this.novaSigilMat.uniforms.uProgress.value = totalT;
      this.novaSigilMat.uniforms.uChargeProgress.value = chargeT;
      this.novaSigilMat.uniforms.uNovaProgress.value = novaT;
      this.novaSigilMat.uniforms.uStrength.value = sigilStrength;

      let lightPower = 0.55 * chargeT;
      if (novaT > 0.001) {
        this.novaDomeMesh.visible = true;
        const radius = 0.85 + Math.pow(novaT, 0.55) * 6.45;
        this.novaDomeMesh.scale.set(radius, radius * 0.72, radius);
        const domeStrength = Math.min(1.0, novaT / 0.10) * Math.pow(1.0 - novaT, 1.35);
        this.novaDomeMat.uniforms.uTime.value = elapsedTime;
        this.novaDomeMat.uniforms.uProgress.value = novaT;
        this.novaDomeMat.uniforms.uStrength.value = domeStrength;
        lightPower = Math.max(lightPower, domeStrength * 1.35);
      } else {
        this.novaDomeMesh.visible = false;
      }

      this.novaThreeLight.position.copy(this.novaLightPos);
      this.novaThreeLight.intensity = this.isSoftwareGl ? 0 : 32.0 * lightPower;
      this.lightRegistry.updatePointLight('spellNovaLight', this.novaLightPos, 3.8 * lightPower);

      if (this.novaTimer >= this.novaDuration) {
        this.novaTimer = -1;
        this.novaRoot.visible = false;
        this.novaDomeMesh.visible = false;
        this.novaThreeLight.intensity = 0;
        this.lightRegistry.updatePointLight('spellNovaLight', undefined, 0);
      }
    }

    // --- 3b. Update Dimensional Slash Horizontal Rift ---
    if (this.sliceTimer >= 0) {
      this.sliceTimer += safeDt;
      const t = Math.min(1.0, this.sliceTimer / this.sliceDuration);
      const envIn = Math.min(1.0, t / 0.08);
      const envOut = Math.pow(1.0 - t, 1.35);
      const strength = envIn * envOut;

      this.sliceMat.uniforms.uTime.value = elapsedTime;
      this.sliceMat.uniforms.uProgress.value = t;
      this.sliceMat.uniforms.uStrength.value = strength;

      // Subtle expansion along width while tightening vertical thickness as it seals
      const lenScale = 0.88 + 0.24 * Math.sin(Math.min(1.0, t * 2.2) * Math.PI * 0.5);
      const thickScale = Math.max(0.22, 1.15 - t * 0.85);
      this.sliceRoot.scale.set(lenScale, thickScale, 1.0);

      const pulse = 0.92 + 0.14 * Math.sin(elapsedTime * 34.0);
      this.sliceLightPos.set(
        this.sliceOriginX + Math.sin(this.sliceYaw) * (t * 0.65),
        this.sliceOriginY + 0.35,
        this.sliceOriginZ + Math.cos(this.sliceYaw) * (t * 0.65)
      );
      this.sliceThreeLight.position.copy(this.sliceLightPos);
      this.sliceThreeLight.intensity = this.isSoftwareGl ? 0 : 28.0 * strength * pulse;
      this.lightRegistry.updatePointLight('spellSliceLight', this.sliceLightPos, 3.6 * strength * pulse);

      if (this.sliceTimer >= this.sliceDuration) {
        this.sliceTimer = -1;
        this.sliceRoot.visible = false;
        this.sliceThreeLight.intensity = 0;
        this.lightRegistry.updatePointLight('spellSliceLight', undefined, 0);
      }
    }

    // --- 3c. Update Crimson Summon Portal Slit ---
    if (this.portalTimer >= 0) {
      this.portalTimer += safeDt;
      const t = Math.min(1.0, this.portalTimer / this.portalDuration);
      const envIn = Math.min(1.0, t / 0.14);
      const envOut = Math.pow(1.0 - t, 1.18);
      const strength = envIn * envOut;

      this.portalMat.uniforms.uTime.value = elapsedTime;
      this.portalMat.uniforms.uProgress.value = t;
      this.portalMat.uniforms.uStrength.value = strength;

      const portalScaleY = 0.55 + 0.65 * Math.sin(Math.min(1.0, t * 1.6) * Math.PI * 0.5);
      this.portalRoot.scale.set(1.0, portalScaleY, 1.0);

      // Stream ascending rose/white ASCII sparks while portal is open
      if (t < 0.72) {
        this.portalEmitAccum += safeDt;
        if (this.portalEmitAccum >= 0.09) {
          this.portalEmitAccum = 0;
          const rx = Math.cos(this.portalYaw);
          const rz = -Math.sin(this.portalYaw);
          const side = (Math.random() - 0.5) * 2.6;
          this.spawnDirectionalSparks(
            this.portalOriginX + rx * side,
            this.portalOriginY,
            this.portalOriginZ + rz * side,
            this.portalYaw,
            2,
            'magenta'
          );
        }
      }

      const pPulse = 0.90 + 0.15 * Math.sin(elapsedTime * 24.0);
      this.portalLightPos.set(this.portalOriginX, this.portalOriginY + 0.25, this.portalOriginZ);
      this.portalThreeLight.position.copy(this.portalLightPos);
      this.portalThreeLight.intensity = this.isSoftwareGl ? 0 : 24.0 * strength * pPulse;
      this.lightRegistry.updatePointLight('spellPortalLight', this.portalLightPos, 3.2 * strength * pPulse);

      if (this.portalTimer >= this.portalDuration) {
        this.portalTimer = -1;
        this.portalRoot.visible = false;
        this.portalThreeLight.intensity = 0;
        this.lightRegistry.updatePointLight('spellPortalLight', undefined, 0);
      }
    }

    // --- 4. Update Pooled Directional ASCII Sparks ---
    let alive = 0;
    const glyphArr = this.sparkGlyphAttr.array as Float32Array;
    const alphaArr = this.sparkAlphaAttr.array as Float32Array;
    const colArr = this.sparkColorAttr.array as Float32Array;

    for (let i = 0; i < SPARK_POOL_SIZE; i++) {
      const s = this.sparks[i];
      if (!s.active) continue;
      s.age += safeDt;
      if (s.age >= s.life) {
        s.active = false;
        alphaArr[i] = 0;
        _sparkMat4.makeScale(0.0001, 0.0001, 0.0001);
        this.sparkMesh.setMatrixAt(i, _sparkMat4);
        continue;
      }

      alive++;
      s.vy -= 9.5 * safeDt;
      s.vx *= 1.0 - 1.8 * safeDt;
      s.vz *= 1.0 - 1.8 * safeDt;
      s.x += s.vx * safeDt;
      s.y += s.vy * safeDt;
      s.z += s.vz * safeDt;

      const t = s.age / s.life;
      const curScale = s.scale * (1.0 - t * 0.45);
      _sparkMat4.makeScale(curScale, curScale, curScale);
      _sparkMat4.setPosition(s.x, s.y, s.z);
      this.sparkMesh.setMatrixAt(i, _sparkMat4);

      glyphArr[i] = s.glyphIdx;
      alphaArr[i] = Math.pow(1.0 - t, 1.15);
      colArr[i * 3] = s.r;
      colArr[i * 3 + 1] = s.g;
      colArr[i * 3 + 2] = s.b;
    }

    if (alive > 0 || this.activeSparkCount > 0) {
      this.sparkMesh.instanceMatrix.needsUpdate = true;
      this.sparkGlyphAttr.needsUpdate = true;
      this.sparkAlphaAttr.needsUpdate = true;
      this.sparkColorAttr.needsUpdate = true;
      this.sparkMesh.visible = alive > 0;
    }
    this.activeSparkCount = alive;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.flameThreeLight.parent?.remove(this.flameThreeLight);
    this.pillarThreeLight.parent?.remove(this.pillarThreeLight);
    this.novaThreeLight.parent?.remove(this.novaThreeLight);
    this.sliceThreeLight.parent?.remove(this.sliceThreeLight);
    this.portalThreeLight.parent?.remove(this.portalThreeLight);
    this.lightRegistry.removePointLight('spellFlameLight');
    this.lightRegistry.removePointLight('spellPillarLight');
    this.lightRegistry.removePointLight('spellNovaLight');
    this.lightRegistry.removePointLight('spellSliceLight');
    this.lightRegistry.removePointLight('spellPortalLight');
    this.sparkMesh.dispose();
    for (let i = 0; i < this.geometries.length; i++) {
      this.geometries[i].dispose();
    }
    for (let i = 0; i < this.materials.length; i++) {
      this.materials[i].dispose();
    }
    this.geometries.length = 0;
    this.materials.length = 0;
  }
}
