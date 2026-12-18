import * as THREE from 'three';
import asciiVertShader from './shaders/ascii.vert.glsl';
import asciiFragShader from './shaders/ascii.frag.glsl';
import { GlyphAtlasGenerator, GrainradStripAtlasResult } from './GlyphAtlasGenerator';
import {
  AsciiCalibrationConfig,
  AsciiCharsetId,
  AsciiColorMode,
  DEFAULT_ASCII_CALIBRATION,
  SEMANTIC_ATLAS_ROWS,
} from './asciiMath';
import {
  GRAINRAD_COLOR_MODE_INDEX,
  GRAINRAD_DITHER_ALGO_INDEX,
  GRAINRAD_MONO_TINT_RGB,
  GRAINRAD_RENDER_MODE_INDEX,
  GrainradCharsetId,
  GrainradSettings,
  computeGrainradCellSize,
  getGrainradPresetSettings,
  sanitizeGrainradSettings,
} from './grainradPresets';

export interface AsciiPostProcessOptions {
  width: number;
  height: number;
  pixelRatio: number;
  backgroundHex?: number;
  calibration?: Partial<AsciiCalibrationConfig>;
  useHalfFloat?: boolean;
  isSoftwareGl?: boolean;
}

// Pre-allocated scratch helpers (zero per-frame GC)
const _viewUpNormal = new THREE.Vector3();
const _worldUp = new THREE.Vector3(0, 1, 0);
const _normalMat3 = new THREE.Matrix3();
const _savedClearColor = new THREE.Color();
const _noOpRender = (): void => {};

function colorModeToInt(mode: AsciiColorMode): number {
  switch (mode) {
    case 'teal-amber':
      return 1;
    case 'matrix':
      return 2;
    case 'mono':
      return 3;
    case 'true-color':
    default:
      return 0;
  }
}

// ============================================================================
// COLOR-SPACE CONTRACT (Pass 2.5 — STABILIZE_GRADE_FRAG):
// - Input:  Linear HDR scene buffer (`sceneColorTarget`).
// - Applies: Pre-grid unsharp mask, HDR-only bloom (> 1.0), and perceptual
//            pre-grading (`uGamma`, `uContrast`, `uBrightness`, `uSaturation`,
//            `uHue`) with shadow-toe protection before converting back to
//            linear HDR for Pass 3 (`ascii.frag.glsl`) + temporal ping-pong.
// - Does NOT apply display `uExposure`, `softHdrShoulder`, `vignette`, or
//   `grain` (owned exclusively by `FinalAsciiOutputShader` in `Renderer.ts`).
// ============================================================================
const STABILIZE_GRADE_FRAG = /* glsl */ `
precision highp float;

uniform sampler2D uSceneTexture;
uniform sampler2D uPrevTexture;
uniform vec2 uSceneResolution;
uniform float uBrightness;
uniform float uContrast;
uniform float uSaturation;
uniform float uHue;
uniform float uSharpness;
uniform float uGamma;
uniform float uBloom;
uniform float uTemporalStability;
uniform float uHasHistory;

varying vec2 vUv;

vec3 rotateHue(vec3 col, float angleRad) {
  const vec3 k = vec3(0.57735);
  float cosAngle = cos(angleRad);
  return col * cosAngle + cross(k, col) * sin(angleRad) + k * dot(k, col) * (1.0 - cosAngle);
}

void main() {
  vec2 px = 1.0 / max(uSceneResolution, vec2(1.0));
  vec2 uvMin = vec2(0.001);
  vec2 uvMax = vec2(0.999);

  // 1. 4-Tap Unsharp Mask (preserves crisp edges prior to ASCII grid quantization)
  vec3 center = texture2D(uSceneTexture, vUv).rgb;
  vec3 n = texture2D(uSceneTexture, clamp(vUv + vec2(0.0, px.y), uvMin, uvMax)).rgb;
  vec3 s = texture2D(uSceneTexture, clamp(vUv - vec2(0.0, px.y), uvMin, uvMax)).rgb;
  vec3 w = texture2D(uSceneTexture, clamp(vUv - vec2(px.x, 0.0), uvMin, uvMax)).rgb;
  vec3 e = texture2D(uSceneTexture, clamp(vUv + vec2(px.x, 0.0), uvMin, uvMax)).rgb;
  vec3 blur4 = (n + s + w + e) * 0.25;
  vec3 c = max(center + (center - blur4) * (uSharpness * 0.75), vec3(0.0));

  // 2. Wide Pre-Grid Intermediate Bloom focused strictly on HDR emissives (> 1.0)
  //    Prevents SDR terrain/foliage midtones from blooming into a milky haze.
  vec2 bpx = px * 2.5;
  vec3 ne = texture2D(uSceneTexture, clamp(vUv + vec2(bpx.x, bpx.y), uvMin, uvMax)).rgb;
  vec3 nw = texture2D(uSceneTexture, clamp(vUv + vec2(-bpx.x, bpx.y), uvMin, uvMax)).rgb;
  vec3 se = texture2D(uSceneTexture, clamp(vUv + vec2(bpx.x, -bpx.y), uvMin, uvMax)).rgb;
  vec3 sw = texture2D(uSceneTexture, clamp(vUv + vec2(-bpx.x, -bpx.y), uvMin, uvMax)).rgb;
  vec3 glow = (blur4 + (ne + nw + se + sw) * 0.25) * 0.5;
  float glowPeak = max(glow.r, max(glow.g, glow.b));
  float hdrBloomMask = smoothstep(0.95, 1.35, glowPeak);
  c += max(glow - vec3(0.92), vec3(0.0)) * hdrBloomMask * (uBloom * 0.68);

  // 3. Separate HDR emissive headroom (> 1.0) so selective UnrealBloomPass keeps reacting to lanterns/spells
  vec3 hdrEnergy = max(c - vec3(1.0), vec3(0.0));
  vec3 ldrLinear = clamp(c, 0.0, 1.0);

  // 4. Shadow-Protected Tonality Curve in perceptual sRGB space:
  //    Gamma -> Toe-Protected Contrast/Brightness -> Saturation -> Hue Rotation
  //    Preserves nocturnal terrain/stone shadows while keeping the #030508 void untouched.
  vec3 srgb = pow(max(ldrLinear, vec3(1e-5)), vec3(1.0 / 2.2));
  float rawLuma = dot(srgb, vec3(0.2126, 0.7152, 0.0722));
  float shadowToeGuard = smoothstep(0.03, 0.24, rawLuma);

  float targetGamma = max(0.35, uGamma);
  float safeGamma = mix(min(targetGamma, 1.04), targetGamma, shadowToeGuard);
  srgb = pow(max(srgb, vec3(1e-5)), vec3(safeGamma));

  float effContrast = mix(1.0 + (uContrast - 1.0) * 0.42, uContrast, shadowToeGuard);
  float contrastPivot = 0.44;
  srgb = (srgb - contrastPivot) * effContrast + contrastPivot + uBrightness * mix(0.35, 1.0, shadowToeGuard);
  srgb = clamp(srgb, 0.0, 1.0);

  // Protect subtle dark detail on lit geometry without lifting #030508 void (rawLuma ~0.019)
  float nonVoidMask = smoothstep(0.035, 0.095, rawLuma);
  srgb = max(srgb, vec3(0.018, 0.024, 0.032) * nonVoidMask * step(0.01, uContrast));

  float luma = dot(srgb, vec3(0.2126, 0.7152, 0.0722));
  srgb = mix(vec3(luma), srgb, uSaturation);
  if (abs(uHue) > 0.001) {
    srgb = rotateHue(srgb, radians(uHue));
  }
  vec3 gradedSrgb = clamp(srgb, 0.0, 1.0);
  vec3 gradedLinear = pow(max(gradedSrgb, vec3(1e-5)), vec3(2.2)) * step(vec3(0.0005), gradedSrgb);
  vec3 gradedHdrEnergy = abs(uHue) > 0.001
    ? max(rotateHue(hdrEnergy, radians(uHue)), vec3(0.0))
    : hdrEnergy;
  vec3 graded = gradedLinear + gradedHdrEnergy * 0.92;

  // 5. Crisp Motion-Responsive Temporal Stabilization (smooths static sub-pixel shimmer with zero smear on movement)
  vec3 stabilized = graded;
  if (uHasHistory > 0.5) {
    vec3 prev = texture2D(uPrevTexture, vUv).rgb;
    vec3 currSrgb = pow(max(clamp(graded, 0.0, 1.0), vec3(1e-5)), vec3(1.0 / 2.2));
    vec3 prevSrgb = pow(max(clamp(prev, 0.0, 1.0), vec3(1e-5)), vec3(1.0 / 2.2));
    float diff = length(currSrgb - prevSrgb);
    float persist = uTemporalStability * uHasHistory * (1.0 - smoothstep(0.012, 0.075, diff));
    stabilized = mix(graded, prev, clamp(persist * 0.48, 0.0, 0.52));
  }

  gl_FragColor = vec4(max(stabilized, vec3(0.0)), 1.0);
}
`;

// ============================================================================
// COLOR-SPACE CONTRACT (Pass 5 — COMPOSITE_GRADE_FRAG):
// - Input/Output: Linear HDR (`compositeTarget` -> `EffectComposer` buffer).
// - Applies: Color Mode grading, Matrix Vision, Glitch tearing, CRT Scanlines.
// - Note: `uGrainIntensity` is locked to `0.0` in Pass 5 so film grain is
//         applied ONCE in sRGB space inside `FinalAsciiOutputShader`.
// ============================================================================

const COMPOSITE_GRADE_FRAG = /* glsl */ `
precision highp float;

uniform sampler2D uCompositeTexture;
uniform sampler2D uGlyphAtlas;
uniform vec2 uResolution;
uniform vec2 uCellSize;
uniform float uGlyphCols;
uniform float uGlyphRows;
uniform vec3 uBackgroundColor;
uniform float uColorMode;
uniform float uSaturation;
uniform float uMatrixMix;
uniform float uGlitchIntensity;
uniform float uScanlineIntensity;
uniform float uGrainIntensity;
uniform float uTime;

varying vec2 vUv;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec3 linearToSrgb(vec3 c) {
  return pow(max(c, vec3(0.0)), vec3(1.0 / 2.2));
}

vec3 srgbToLinear(vec3 c) {
  return pow(max(c, vec3(0.0)), vec3(2.2));
}

float sampleMatrixGlyph(float colIdx, float rowIdx, vec2 localUv) {
  vec2 safeUv = mix(vec2(0.04), vec2(0.96), localUv);
  float u = (floor(colIdx) + safeUv.x) / max(uGlyphCols, 1.0);
  float flippedRow = (uGlyphRows - 1.0) - floor(rowIdx);
  float v = (flippedRow + safeUv.y) / max(uGlyphRows, 1.0);
  float raw = texture2D(uGlyphAtlas, vec2(u, v)).r;
  return smoothstep(0.30, 0.56, raw);
}

void main() {
  vec2 sampleUv = vUv;
  float glitchSplit = 0.0;

  // 1. Unified Glitch / Matrix Transition Tearing across Layer 1 + Layer 2
  if (uGlitchIntensity > 0.001) {
    float sliceRow = floor(vUv.y * 28.0);
    float sliceRand = hash12(vec2(sliceRow, floor(uTime * 30.0)));
    float sliceActive = step(1.0 - uGlitchIntensity * 0.65, sliceRand);
    float sliceShift = (sliceRand - 0.5) * 0.075 * uGlitchIntensity * sliceActive;
    sampleUv.x = clamp(sampleUv.x + sliceShift, 0.001, 0.999);
    glitchSplit = (0.0025 + 0.009 * sliceActive) * uGlitchIntensity;
  }

  vec3 linearHdr = texture2D(uCompositeTexture, sampleUv).rgb;
  if (glitchSplit > 0.0001) {
    float rCh = texture2D(uCompositeTexture, clamp(sampleUv + vec2(glitchSplit, 0.0), 0.001, 0.999)).r;
    float bCh = texture2D(uCompositeTexture, clamp(sampleUv - vec2(glitchSplit, 0.0), 0.001, 0.999)).b;
    linearHdr = vec3(rCh, linearHdr.g, bCh);
  }

  // Separate base sRGB tone from HDR emissive energy so Bloom stays accurate in every Color Mode
  float peakHdr = max(linearHdr.r, max(linearHdr.g, linearHdr.b));
  float hdrScale = peakHdr > 1.0 ? peakHdr : 1.0;
  vec3 normLinear = linearHdr / hdrScale;
  vec3 srgb = linearToSrgb(clamp(normLinear, 0.0, 1.0));
  float luma = dot(srgb, vec3(0.2126, 0.7152, 0.0722));

  // Void mask distinguishes illuminated characters (Layer 1 & 2) from dark background
  vec3 aboveBgLinear = max(linearHdr - uBackgroundColor, vec3(0.0));
  float aboveBgPeak = max(aboveBgLinear.r, max(aboveBgLinear.g, aboveBgLinear.b));
  float inkPresence = smoothstep(0.0025, 0.012, aboveBgPeak);

  // 2. Saturation adjustment (preserving void purity)
  vec3 satSrgb = mix(vec3(luma), srgb, mix(1.0, uSaturation, inkPresence));
  satSrgb = clamp(satSrgb, 0.0, 1.0);

  // 3. Color Mode Grading (0: True Color, 1: Teal & Amber, 2: Matrix, 3: Mono)
  vec3 gradedSrgb = satSrgb;

  if (uColorMode > 0.5 && uColorMode < 1.5) {
    // Teal & Amber cinematic dual-tone (warm lanterns/shoji/crimson stay glowing amber/red)
    float warmth = clamp((satSrgb.r - satSrgb.b) * 1.65 + (hdrScale - 1.0) * 0.45, 0.0, 1.0);
    vec3 tealTone = vec3(0.16, 0.76, 0.84) * (0.28 + luma * 0.92);
    vec3 amberTone = vec3(1.0, 0.68, 0.28) * (0.36 + luma * 0.82);
    vec3 dualTone = mix(tealTone, amberTone, smoothstep(0.14, 0.62, warmth));
    gradedSrgb = mix(satSrgb, clamp(dualTone, 0.0, 1.0), inkPresence * 0.90);
  } else if (uColorMode > 2.5) {
    // Crisp high-contrast monochrome silver-ice phosphor
    vec3 monoTone = vec3(0.84, 0.91, 0.98) * pow(luma, 0.92);
    gradedSrgb = mix(satSrgb, clamp(monoTone, 0.0, 1.0), inkPresence);
  }

  vec3 gradedLinear = srgbToLinear(gradedSrgb) * hdrScale;

  // 4. Unified Matrix Vision (applies to Layer 1 + Layer 2 + digital void rain)
  float effectiveMatrix = max(uMatrixMix, (uColorMode > 1.5 && uColorMode < 2.5) ? 1.0 : 0.0);
  if (effectiveMatrix > 0.001) {
    vec3 matrixVoidLinear = vec3(0.0, 0.00045, 0.00018); // #000402
    vec3 matrixDarkGreen = vec3(0.039, 0.302, 0.118);   // #0a4d1e
    vec3 matrixBrightGreen = vec3(0.176, 1.0, 0.431);   // #2dff6e

    vec3 matrixCharSrgb = mix(matrixDarkGreen, matrixBrightGreen, clamp(pow(luma, 0.78) * 1.15, 0.0, 1.0));
    float emissiveLift = smoothstep(0.95, 1.9, peakHdr);
    vec3 matrixCharLinear = srgbToLinear(matrixCharSrgb) * mix(1.0, 1.65, emissiveLift);
    matrixCharLinear = mix(matrixVoidLinear, matrixCharLinear, inkPresence);

    // Subtle animated digital rain ONLY in empty dark void regions
    vec2 safeCell = max(uCellSize, vec2(4.0, 5.5));
    vec2 rainCellSize = max(safeCell * 1.4, vec2(7.0, 10.0));
    vec2 pixelCoord = vUv * uResolution;
    vec2 rainCell = floor(pixelCoord / rainCellSize);
    vec2 rainLocalUv = fract(pixelCoord / rainCellSize);

    float colSeed = hash12(vec2(rainCell.x, 19.7));
    float colSpeed = 4.2 + colSeed * 9.5;
    float headPos = fract(colSeed * 7.13 + uTime * colSpeed * 0.055) * 44.0;
    float trailDist = mod(headPos - rainCell.y, 44.0);
    float trailMask = exp(-trailDist * 0.24) * step(trailDist, 14.0) * step(0.42, colSeed);

    if (trailMask > 0.05 && inkPresence < 0.25) {
      float rainColIdx = floor(hash12(rainCell + floor(uTime * 6.5)) * (uGlyphCols - 1.0)) + 1.0;
      float rainGlyph = sampleMatrixGlyph(rainColIdx, 3.0, rainLocalUv);
      float isHead = step(trailDist, 1.2);
      vec3 rainColor = mix(srgbToLinear(matrixDarkGreen) * 0.65, srgbToLinear(matrixBrightGreen) * 1.08, isHead);
      matrixCharLinear = mix(matrixCharLinear, rainColor, rainGlyph * trailMask * (1.0 - inkPresence) * 0.42);
    }

    gradedLinear = mix(gradedLinear, matrixCharLinear, effectiveMatrix);
  }

  // 5. Optional CRT Scanlines (gentle, crisp on illuminated strokes)
  if (uScanlineIntensity > 0.001) {
    float scanWave = 0.5 + 0.5 * sin(gl_FragCoord.y * 3.14159265);
    float scanFactor = 1.0 - uScanlineIntensity * 0.42 * scanWave * (0.25 + 0.75 * inkPresence);
    gradedLinear *= scanFactor;
  }

  // 6. Optional Fine Film Grain (strictly over illuminated characters so void remains clean)
  if (uGrainIntensity > 0.001) {
    float n = (hash12(gl_FragCoord.xy + fract(uTime * 19.7) * 100.0) - 0.5) * uGrainIntensity * 0.85;
    gradedLinear = max(gradedLinear + vec3(n) * inkPresence, vec3(0.0));
  }

  gl_FragColor = vec4(max(gradedLinear, vec3(0.0)), 1.0);
}
`;

function isRenderableLeaf(obj: THREE.Object3D): boolean {
  const anyObj = obj as {
    isMesh?: boolean;
    isPoints?: boolean;
    isLine?: boolean;
    isSprite?: boolean;
  };
  return Boolean(anyObj.isMesh || anyObj.isPoints || anyObj.isLine || anyObj.isSprite);
}

/**
 * 5-Pass Micro-HD Pure-ASCII + Layer-2 Depth-Occluded 3D Character Pipeline:
 * 1. `sceneColorTarget` (HalfFloat HDR + Hardware DepthTexture, scaled by `renderScale`): Layer-1 structural scene.
 * 2. `normalTarget` (view-space normals): Layer-1 geometric folds & silhouettes only.
 * 3. `ascii.frag.glsl` -> `compositeTarget` (full display resolution HalfFloat HDR + depth): Layer-1 Micro-ASCII.
 * 4. Layer-2 Pass (`compositeTarget`, depth cleared only): Renders 3D overlapping characters (`I` grass, canopy,
 *    rain, glyph particles) with exact 3D occlusion against `sceneColorTarget`'s `depthTexture`.
 * 5. `compositeGradeMaterial` -> `outputTarget`: Unified Color Mode, Saturation, Matrix Vision, Glitch & Scanlines (grain delegated to FinalAsciiOutputShader).
 */
export class AsciiPostProcess {
  public readonly sceneColorTarget: THREE.WebGLRenderTarget;
  public readonly depthTexture: THREE.DepthTexture;
  public readonly normalTarget: THREE.WebGLRenderTarget;
  public readonly compositeTarget: THREE.WebGLRenderTarget;
  public atlas: GlyphAtlasGenerator;

  private readonly atlasCache = new Map<AsciiCharsetId, GlyphAtlasGenerator>();
  private readonly grainradAtlasCache = new Map<GrainradCharsetId, GrainradStripAtlasResult>();
  private grainradSettings: GrainradSettings = getGrainradPresetSettings('dark_fantasy');
  private grainradAtlas: GrainradStripAtlasResult;
  private readonly normalOverrideMaterial: THREE.MeshNormalMaterial;

  private stabilizePingTarget: THREE.WebGLRenderTarget;
  private stabilizePongTarget: THREE.WebGLRenderTarget;
  private stabilizeToggle = 0;
  private hasStabilizeHistory = false;
  private needsStabilizeClear = true;

  private readonly stabilizeScene: THREE.Scene;
  private readonly asciiScene: THREE.Scene;
  private readonly gradeScene: THREE.Scene;
  private readonly postCamera: THREE.OrthographicCamera;
  private readonly quadGeometry: THREE.PlaneGeometry;
  private readonly stabilizeGradeMaterial: THREE.ShaderMaterial;
  private readonly material: THREE.ShaderMaterial;
  private readonly compositeGradeMaterial: THREE.ShaderMaterial;
  private readonly stabilizeQuadMesh: THREE.Mesh;
  private readonly asciiQuadMesh: THREE.Mesh;
  private readonly gradeQuadMesh: THREE.Mesh;

  // Pre-allocated scratch buffers (zero per-frame GC)
  private readonly layer2Objects: THREE.Object3D[] = [];
  private readonly hiddenLayer1Objects: THREE.Object3D[] = [];
  private readonly hiddenNormalPassObjects: THREE.Object3D[] = [];
  private readonly mutedReflectorObjs: THREE.Object3D[] = [];
  private readonly mutedReflectorHandlers: Array<THREE.Object3D['onBeforeRender']> = [];
  private readonly depthOccludedMaterials: THREE.ShaderMaterial[] = [];
  private readonly renderStatsScratch = { drawCalls: 0, triangles: 0 };

  private readonly collectDepthOccludedMaterials = (obj: THREE.Object3D): void => {
    const mesh = obj as THREE.Mesh;
    const mat = mesh.material;
    if (Array.isArray(mat)) {
      for (let i = 0; i < mat.length; i++) {
        const m = mat[i];
        if (m instanceof THREE.ShaderMaterial && m.userData?.usesSceneDepthOcclusion) {
          this.depthOccludedMaterials.push(m);
        }
      }
    } else if (mat instanceof THREE.ShaderMaterial && mat.userData?.usesSceneDepthOcclusion) {
      this.depthOccludedMaterials.push(mat);
    }
    const children = obj.children;
    for (let i = 0; i < children.length; i++) {
      this.collectDepthOccludedMaterials(children[i]);
    }
  };

  private readonly partitionObject = (obj: THREE.Object3D): void => {
    if (!obj.visible) return;
    if (obj.userData.isAsciiOverlayLayer) {
      this.layer2Objects.push(obj);
      obj.visible = false;
      this.collectDepthOccludedMaterials(obj);
      return;
    }
    if (isRenderableLeaf(obj)) {
      this.hiddenLayer1Objects.push(obj);
    }
    const children = obj.children;
    for (let i = 0; i < children.length; i++) {
      this.partitionObject(children[i]);
    }
  };

  private calibration: AsciiCalibrationConfig;
  private pixelRatio: number;
  private logicalWidth: number;
  private logicalHeight: number;
  private readonly isSoftwareGl: boolean;
  private zoomCellScale = 1.0;
  private matrixMix = 0.0;
  private glitchIntensity = 0.0;
  private disposed = false;

  constructor(options: AsciiPostProcessOptions) {
    this.logicalWidth = Math.max(1, Math.floor(options.width));
    this.logicalHeight = Math.max(1, Math.floor(options.height));
    this.pixelRatio = Math.max(1, options.pixelRatio);
    this.isSoftwareGl = options.isSoftwareGl ?? false;

    this.calibration = {
      ...DEFAULT_ASCII_CALIBRATION,
      ...(options.calibration ?? {}),
    };

    const targetW = Math.max(1, Math.floor(this.logicalWidth * this.pixelRatio));
    const targetH = Math.max(1, Math.floor(this.logicalHeight * this.pixelRatio));
    const sceneW = Math.max(1, Math.floor(targetW * this.calibration.renderScale));
    const sceneH = Math.max(1, Math.floor(targetH * this.calibration.renderScale));
    const rtType = options.useHalfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType;

    // Pass 1: HDR Color + Hardware DepthTexture
    this.depthTexture = new THREE.DepthTexture(sceneW, sceneH);
    this.depthTexture.format = THREE.DepthFormat;
    this.depthTexture.type = THREE.UnsignedIntType;
    this.depthTexture.minFilter = THREE.NearestFilter;
    this.depthTexture.magFilter = THREE.NearestFilter;

    this.sceneColorTarget = new THREE.WebGLRenderTarget(sceneW, sceneH, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: rtType,
      depthBuffer: true,
      stencilBuffer: false,
      depthTexture: this.depthTexture,
    });
    this.sceneColorTarget.texture.generateMipmaps = false;

    // Pass 2: View-Space Normals Target (0.85× resolution for crisp micro-crease contour detection)
    const normalScale = 0.85;
    this.normalTarget = new THREE.WebGLRenderTarget(
      Math.max(1, Math.floor(sceneW * normalScale)),
      Math.max(1, Math.floor(sceneH * normalScale)),
      {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat,
        type: THREE.UnsignedByteType,
        depthBuffer: true,
        stencilBuffer: false,
      }
    );
    this.normalTarget.texture.generateMipmaps = false;

    this.normalOverrideMaterial = new THREE.MeshNormalMaterial({
      side: THREE.DoubleSide,
    });

    // Pass 2.5: Grainrad Temporal Stabilization & Pre-Grading Ping-Pong Targets (same size as sceneColorTarget)
    const stabilizeRtOptions: THREE.RenderTargetOptions = {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: rtType,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    };
    this.stabilizePingTarget = new THREE.WebGLRenderTarget(sceneW, sceneH, stabilizeRtOptions);
    this.stabilizePingTarget.texture.generateMipmaps = false;
    this.stabilizePongTarget = new THREE.WebGLRenderTarget(sceneW, sceneH, stabilizeRtOptions);
    this.stabilizePongTarget.texture.generateMipmaps = false;

    // Pass 3 & 4: Full-Resolution HDR Composite Target (Layer-1 Micro-ASCII + Layer-2 3D Characters)
    this.compositeTarget = new THREE.WebGLRenderTarget(targetW, targetH, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: rtType,
      depthBuffer: true,
      stencilBuffer: false,
    });
    this.compositeTarget.texture.generateMipmaps = false;

    // Active Multi-Semantic High-Res Glyph Atlas & Calibrated Grainrad Strip Atlas
    this.atlas = this.getOrCreateAtlas(this.calibration.charset);
    this.grainradAtlas = this.getOrCreateGrainradAtlas(this.grainradSettings.characterSetId);

    const bgColor = new THREE.Color(options.backgroundHex ?? 0x030508);
    const initialGrainradCell = computeGrainradCellSize(
      targetW,
      this.logicalWidth,
      this.grainradSettings
    );
    const initialMonoTint = GRAINRAD_MONO_TINT_RGB[this.grainradSettings.monochromeTint];

    // Pass 2.5 Material: Grainrad Motion-Aware Temporal Stabilization + Pre-Grading
    this.stabilizeGradeMaterial = new THREE.ShaderMaterial({
      vertexShader: asciiVertShader,
      fragmentShader: STABILIZE_GRADE_FRAG,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      uniforms: {
        uSceneTexture: { value: this.sceneColorTarget.texture },
        uPrevTexture: { value: this.stabilizePingTarget.texture },
        uSceneResolution: { value: new THREE.Vector2(sceneW, sceneH) },
        uBrightness: { value: this.grainradSettings.brightness },
        uContrast: { value: this.grainradSettings.contrast },
        uSaturation: { value: this.grainradSettings.saturation },
        uHue: { value: this.grainradSettings.hue },
        uSharpness: { value: this.grainradSettings.sharpness },
        uGamma: { value: this.grainradSettings.gamma },
        uBloom: { value: this.grainradSettings.bloomIntensity },
        uTemporalStability: { value: this.grainradSettings.temporalStability },
        uHasHistory: { value: 0.0 },
      },
    });

    // Pass 3 Material: Layer-1 Modular Grainrad + Hybrid 3D ASCII Rasterizer
    this.material = new THREE.ShaderMaterial({
      vertexShader: asciiVertShader,
      fragmentShader: asciiFragShader,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      uniforms: {
        uSceneTexture: { value: this.stabilizePongTarget.texture },
        uDepthTexture: { value: this.depthTexture },
        uNormalTexture: { value: this.normalTarget.texture },
        uGlyphAtlas: { value: this.atlas.screenTexture },
        uGrainradAtlas: { value: this.grainradAtlas.texture },
        uResolution: { value: new THREE.Vector2(targetW, targetH) },
        uCellSize: {
          value: new THREE.Vector2(initialGrainradCell.cellW, initialGrainradCell.cellH),
        },
        uGlyphCols: { value: this.atlas.glyphCount },
        uGlyphRows: { value: SEMANTIC_ATLAS_ROWS },
        uGlyphSharpness: { value: this.calibration.glyphSharpness },
        uRampCount: { value: this.grainradAtlas.rampCount },
        uTotalGlyphs: { value: this.grainradAtlas.totalGlyphs },
        uDitherIntensity: { value: this.grainradSettings.ditheringIntensity },
        uEdgeIntensity: { value: this.grainradSettings.edgeDetectionIntensity },
        uBgIntensity: { value: this.grainradSettings.backgroundIntensity },
        uColorMode: {
          value: GRAINRAD_COLOR_MODE_INDEX[this.grainradSettings.colorMode],
        },
        uRenderMode: {
          value: GRAINRAD_RENDER_MODE_INDEX[this.grainradSettings.renderMode],
        },
        uDitherAlgo: {
          value: GRAINRAD_DITHER_ALGO_INDEX[this.grainradSettings.ditherAlgorithm],
        },
        uMonoTint: {
          value: new THREE.Vector3(initialMonoTint[0], initialMonoTint[1], initialMonoTint[2]),
        },
        uPixelSorting: { value: this.grainradSettings.pixelSorting ? 1.0 : 0.0 },
        uMatrixRain: { value: this.grainradSettings.matrixRain ? 1.0 : 0.0 },
        uTime: { value: 0.0 },
        uCameraNear: { value: 0.5 },
        uCameraFar: { value: 140.0 },
        uIsOrtho: { value: 0.0 },
        uViewUpNormal: { value: new THREE.Vector3(0, 1, 0) },
        uBackgroundColor: { value: new THREE.Vector3(bgColor.r, bgColor.g, bgColor.b) },
        uEmissiveBoost: { value: this.calibration.emissiveBoost },
        uBrightness: { value: this.calibration.brightness },
        uContrast: { value: this.calibration.contrast },
        uGamma: { value: this.calibration.gamma },
        uHighlightSoftClip: { value: this.calibration.highlightSoftClip },
        uEdgeStrength: { value: this.calibration.edgeStrength },
        uEdgeThreshold: { value: this.calibration.edgeThreshold },
      },
    });

    // Pass 5 Material: Unified Color Mode / Matrix / Glitch / Scanlines over Layer 1 + Layer 2
    // (uGrainIntensity locked to 0.0; film grain is owned exclusively by FinalAsciiOutputShader)
    this.compositeGradeMaterial = new THREE.ShaderMaterial({
      vertexShader: asciiVertShader,
      fragmentShader: COMPOSITE_GRADE_FRAG,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      uniforms: {
        uCompositeTexture: { value: this.compositeTarget.texture },
        uGlyphAtlas: { value: this.atlas.screenTexture },
        uResolution: { value: new THREE.Vector2(targetW, targetH) },
        uCellSize: {
          value: new THREE.Vector2(
            Math.max(2.0, initialGrainradCell.cellW),
            Math.max(3.0, initialGrainradCell.cellH)
          ),
        },
        uGlyphCols: { value: this.atlas.glyphCount },
        uGlyphRows: { value: SEMANTIC_ATLAS_ROWS },
        uBackgroundColor: { value: new THREE.Vector3(bgColor.r, bgColor.g, bgColor.b) },
        uColorMode: { value: colorModeToInt(this.calibration.colorMode) },
        uSaturation: { value: this.calibration.saturation },
        uMatrixMix: { value: 0.0 },
        uGlitchIntensity: { value: 0.0 },
        uScanlineIntensity: { value: this.calibration.scanlineIntensity },
        uGrainIntensity: { value: 0.0 },
        uTime: { value: 0.0 },
      },
    });

    this.postCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.quadGeometry = new THREE.PlaneGeometry(2, 2);

    this.stabilizeScene = new THREE.Scene();
    this.stabilizeQuadMesh = new THREE.Mesh(this.quadGeometry, this.stabilizeGradeMaterial);
    this.stabilizeQuadMesh.frustumCulled = false;
    this.stabilizeScene.add(this.stabilizeQuadMesh);

    this.asciiScene = new THREE.Scene();
    this.asciiQuadMesh = new THREE.Mesh(this.quadGeometry, this.material);
    this.asciiQuadMesh.frustumCulled = false;
    this.asciiScene.add(this.asciiQuadMesh);

    this.gradeScene = new THREE.Scene();
    this.gradeQuadMesh = new THREE.Mesh(this.quadGeometry, this.compositeGradeMaterial);
    this.gradeQuadMesh.frustumCulled = false;
    this.gradeScene.add(this.gradeQuadMesh);
  }

  private getOrCreateAtlas(charset: AsciiCharsetId): GlyphAtlasGenerator {
    let cached = this.atlasCache.get(charset);
    if (!cached) {
      cached = GlyphAtlasGenerator.createCharsetAtlas(charset);
      this.atlasCache.set(charset, cached);
    }
    return cached;
  }

  private getOrCreateGrainradAtlas(charsetId: GrainradCharsetId): GrainradStripAtlasResult {
    let cached = this.grainradAtlasCache.get(charsetId);
    if (!cached) {
      cached = GlyphAtlasGenerator.createGrainradStripAtlas(charsetId);
      this.grainradAtlasCache.set(charsetId, cached);
    }
    return cached;
  }

  public getGrainradSettings(): GrainradSettings {
    return { ...this.grainradSettings };
  }

  public updateGrainradSettings(partial: Partial<GrainradSettings>): void {
    const prevCharset = this.grainradSettings.characterSetId;
    const switchingPreset =
      partial.presetId !== undefined && partial.presetId !== this.grainradSettings.presetId;

    this.grainradSettings = switchingPreset
      ? sanitizeGrainradSettings(partial)
      : sanitizeGrainradSettings({
          ...this.grainradSettings,
          ...partial,
        });

    if (this.grainradSettings.characterSetId !== prevCharset) {
      this.grainradAtlas = this.getOrCreateGrainradAtlas(this.grainradSettings.characterSetId);
    }

    this.syncGrainradUniforms();
  }

  public resetTemporalHistory(): void {
    this.hasStabilizeHistory = false;
    this.stabilizeToggle = 0;
    this.needsStabilizeClear = true;
  }

  private syncGrainradUniforms(): void {
    const gs = this.grainradSettings;
    const su = this.stabilizeGradeMaterial.uniforms;
    su.uBrightness.value = gs.brightness;
    su.uContrast.value = gs.contrast;
    su.uSaturation.value = gs.saturation;
    su.uHue.value = gs.hue;
    su.uSharpness.value = gs.sharpness;
    su.uGamma.value = gs.gamma;
    su.uBloom.value = gs.bloomIntensity;
    su.uTemporalStability.value = gs.temporalStability;

    const monoTint = GRAINRAD_MONO_TINT_RGB[gs.monochromeTint];

    const u = this.material.uniforms;
    u.uGrainradAtlas.value = this.grainradAtlas.texture;
    u.uRampCount.value = this.grainradAtlas.rampCount;
    u.uTotalGlyphs.value = this.grainradAtlas.totalGlyphs;
    u.uDitherIntensity.value = gs.ditheringIntensity;
    u.uDitherAlgo.value = GRAINRAD_DITHER_ALGO_INDEX[gs.ditherAlgorithm];
    u.uEdgeIntensity.value = gs.edgeDetectionIntensity;
    u.uColorMode.value = GRAINRAD_COLOR_MODE_INDEX[gs.colorMode];
    u.uRenderMode.value = GRAINRAD_RENDER_MODE_INDEX[gs.renderMode];
    u.uBgIntensity.value = gs.backgroundIntensity;
    (u.uMonoTint.value as THREE.Vector3).set(monoTint[0], monoTint[1], monoTint[2]);
    u.uPixelSorting.value = gs.pixelSorting ? 1.0 : 0.0;
    u.uMatrixRain.value = gs.matrixRain ? 1.0 : 0.0;

    this.syncCellUniforms();
  }

  public getCalibration(): AsciiCalibrationConfig {
    return { ...this.calibration };
  }

  public getColorMode(): AsciiColorMode {
    return this.calibration.colorMode;
  }

  public updateCalibration(partial: Partial<AsciiCalibrationConfig>): void {
    const prevCharset = this.calibration.charset;
    const prevScale = this.calibration.renderScale;

    this.calibration = {
      ...this.calibration,
      ...partial,
    };

    if (this.calibration.charset !== prevCharset) {
      this.atlas = this.getOrCreateAtlas(this.calibration.charset);
      this.material.uniforms.uGlyphAtlas.value = this.atlas.screenTexture;
      this.material.uniforms.uGlyphCols.value = this.atlas.glyphCount;
      this.material.uniforms.uGlyphRows.value = this.atlas.rowCount;
      this.compositeGradeMaterial.uniforms.uGlyphAtlas.value = this.atlas.screenTexture;
      this.compositeGradeMaterial.uniforms.uGlyphCols.value = this.atlas.glyphCount;
      this.compositeGradeMaterial.uniforms.uGlyphRows.value = this.atlas.rowCount;
    }

    if (Math.abs(this.calibration.renderScale - prevScale) > 0.005) {
      this.resizeSceneTargets();
    }

    this.syncCellUniforms();

    const u = this.material.uniforms;
    u.uGlyphSharpness.value = this.calibration.glyphSharpness;
    u.uEmissiveBoost.value = this.calibration.emissiveBoost;
    u.uBrightness.value = this.calibration.brightness;
    u.uContrast.value = this.calibration.contrast;
    u.uGamma.value = this.calibration.gamma;
    u.uHighlightSoftClip.value = this.calibration.highlightSoftClip;
    u.uEdgeStrength.value = this.calibration.edgeStrength;
    u.uEdgeThreshold.value = this.calibration.edgeThreshold;

    const g = this.compositeGradeMaterial.uniforms;
    g.uColorMode.value = colorModeToInt(this.calibration.colorMode);
    g.uSaturation.value = this.calibration.saturation;
    g.uScanlineIntensity.value = this.calibration.scanlineIntensity;
    // Film grain is delegated exclusively to FinalAsciiOutputShader (Renderer.ts)
    g.uGrainIntensity.value = 0.0;
  }

  public setZoomCellScale(scale: number): void {
    const clamped = Math.max(0.72, Math.min(1.65, scale));
    if (Math.abs(clamped - this.zoomCellScale) > 0.002) {
      this.zoomCellScale = clamped;
      this.syncCellUniforms();
    }
  }

  public setMatrixMix(mix: number): void {
    this.matrixMix = Math.max(0, Math.min(1, mix));
    this.compositeGradeMaterial.uniforms.uMatrixMix.value = this.matrixMix;
  }

  public getMatrixMix(): number {
    return this.matrixMix;
  }

  public setGlitchIntensity(intensity: number): void {
    this.glitchIntensity = Math.max(0, Math.min(1, intensity));
    this.compositeGradeMaterial.uniforms.uGlitchIntensity.value = this.glitchIntensity;
  }

  public getGlitchIntensity(): number {
    return this.glitchIntensity;
  }

  private syncCellUniforms(): void {
    const targetW = Math.max(1, Math.floor(this.logicalWidth * this.pixelRatio));
    const grainradCell = computeGrainradCellSize(targetW, this.logicalWidth, this.grainradSettings);
    const calibRatio = Math.max(
      0.78,
      Math.min(2.6, this.calibration.cellWidth / Math.max(1.0, DEFAULT_ASCII_CALIBRATION.cellWidth))
    );
    const cw = Math.max(2.0, grainradCell.cellW * calibRatio * this.zoomCellScale);
    const ch = Math.max(2.7, grainradCell.cellH * calibRatio * this.zoomCellScale);
    (this.material.uniforms.uCellSize.value as THREE.Vector2).set(cw, ch);
    (this.compositeGradeMaterial.uniforms.uCellSize.value as THREE.Vector2).set(cw, ch);
  }

  private resizeSceneTargets(): void {
    const targetW = Math.max(1, Math.floor(this.logicalWidth * this.pixelRatio));
    const targetH = Math.max(1, Math.floor(this.logicalHeight * this.pixelRatio));
    const scale = Math.max(0.5, Math.min(1.5, this.calibration.renderScale));
    const sceneW = Math.max(1, Math.floor(targetW * scale));
    const sceneH = Math.max(1, Math.floor(targetH * scale));

    this.sceneColorTarget.setSize(sceneW, sceneH);
    this.stabilizePingTarget.setSize(sceneW, sceneH);
    this.stabilizePongTarget.setSize(sceneW, sceneH);
    (this.stabilizeGradeMaterial.uniforms.uSceneResolution.value as THREE.Vector2).set(
      sceneW,
      sceneH
    );
    this.hasStabilizeHistory = false;
    this.stabilizeToggle = 0;
    this.needsStabilizeClear = true;

    const normalScale = 0.85;
    this.normalTarget.setSize(
      Math.max(1, Math.floor(sceneW * normalScale)),
      Math.max(1, Math.floor(sceneH * normalScale))
    );
  }

  public setSize(width: number, height: number, pixelRatio: number): void {
    this.logicalWidth = Math.max(1, Math.floor(width));
    this.logicalHeight = Math.max(1, Math.floor(height));
    this.pixelRatio = Math.max(1, pixelRatio);

    const targetW = Math.max(1, Math.floor(this.logicalWidth * this.pixelRatio));
    const targetH = Math.max(1, Math.floor(this.logicalHeight * this.pixelRatio));

    this.resizeSceneTargets();
    this.compositeTarget.setSize(targetW, targetH);

    (this.material.uniforms.uResolution.value as THREE.Vector2).set(targetW, targetH);
    (this.compositeGradeMaterial.uniforms.uResolution.value as THREE.Vector2).set(targetW, targetH);
    this.syncCellUniforms();
  }

  /**
   * Executes the 5-Pass Micro-ASCII + Layer-2 3D Character Occlusion Pipeline:
   * - Pass 1: Layer 1 -> `sceneColorTarget` + `depthTexture`
   * - Pass 2: Layer 1 normals -> `normalTarget`
   * - Pass 3: `ascii.frag.glsl` -> `compositeTarget`
   * - Pass 4: Layer 2 (3D overlapping grass `I`, canopy, rain, glyph VFX) -> `compositeTarget` with exact 3D occlusion
   * - Pass 5: Unified `compositeGradeMaterial` -> `outputTarget`
   * Returns honest total GPU drawCalls and triangles across the scene passes.
   */
  public renderToTarget(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    outputTarget: THREE.WebGLRenderTarget | null,
    elapsedTime: number
  ): { drawCalls: number; triangles: number } {
    this.layer2Objects.length = 0;
    this.hiddenLayer1Objects.length = 0;
    this.hiddenNormalPassObjects.length = 0;
    this.mutedReflectorObjs.length = 0;
    this.mutedReflectorHandlers.length = 0;
    this.depthOccludedMaterials.length = 0;

    // Save all mutated renderer/scene state before entering try/finally
    const prevShadowAutoUpdate = renderer.shadowMap.autoUpdate;
    const prevOverrideMaterial = scene.overrideMaterial;
    const prevSceneBackground = scene.background;
    const prevAutoClear = renderer.autoClear;
    renderer.getClearColor(_savedClearColor);
    const prevClearAlpha = renderer.getClearAlpha();

    try {
      // Partition visible renderable leaves into Layer 1 (structural) and Layer 2 (3D overlapping characters)
      this.partitionObject(scene);

      // Pass 1: Clean Layer-1 3D HDR Color + Hardware DepthTexture (updates shadowMap once if enabled)
      renderer.info.reset();
      renderer.setRenderTarget(this.sceneColorTarget);
      renderer.setClearColor(0x030508, 1);
      renderer.clear(true, true, false);
      renderer.render(scene, camera);

      // Prevent Pass 2 (normals) and Pass 4 (Layer-2 characters with Layer-1 hidden) from
      // redundantly re-rendering or wiping the shadow map on hardware GPUs.
      renderer.shadowMap.autoUpdate = false;

      // Pass 2: Layer-1 View-Space Normals (skip transparent particles & mute recursive Reflectors)
      for (let i = 0; i < this.hiddenLayer1Objects.length; i++) {
        const obj = this.hiddenLayer1Objects[i];
        if (obj.userData.skipNormalPass) {
          obj.visible = false;
          this.hiddenNormalPassObjects.push(obj);
        } else if (obj.userData.isReflector) {
          this.mutedReflectorObjs.push(obj);
          this.mutedReflectorHandlers.push(obj.onBeforeRender);
          obj.onBeforeRender = _noOpRender;
        }
      }

      scene.overrideMaterial = this.normalOverrideMaterial;
      scene.background = null;

      renderer.setRenderTarget(this.normalTarget);
      renderer.setClearColor(0x8080ff, 1);
      renderer.clear(true, true, false);
      renderer.render(scene, camera);

      scene.overrideMaterial = prevOverrideMaterial;
      scene.background = prevSceneBackground;

      for (let i = 0; i < this.hiddenNormalPassObjects.length; i++) {
        this.hiddenNormalPassObjects[i].visible = true;
      }
      this.hiddenNormalPassObjects.length = 0;

      for (let i = 0; i < this.mutedReflectorObjs.length; i++) {
        this.mutedReflectorObjs[i].onBeforeRender = this.mutedReflectorHandlers[i];
      }
      this.mutedReflectorObjs.length = 0;
      this.mutedReflectorHandlers.length = 0;

      // Pass 2.5: Explicit ping-pong clear after boot / resize / temporal reset (zero stale VRAM reads)
      if (this.needsStabilizeClear) {
        renderer.setRenderTarget(this.stabilizePingTarget);
        renderer.setClearColor(0x030508, 1);
        renderer.clear(true, false, false);
        renderer.setRenderTarget(this.stabilizePongTarget);
        renderer.setClearColor(0x030508, 1);
        renderer.clear(true, false, false);
        this.hasStabilizeHistory = false;
        this.stabilizeToggle = 0;
        this.needsStabilizeClear = false;
      }

      // Pass 2.5: Grainrad Motion-Aware Temporal Stabilization & Pre-Grading (Ping-Pong)
      const readTarget =
        this.stabilizeToggle === 0 ? this.stabilizePingTarget : this.stabilizePongTarget;
      const writeTarget =
        this.stabilizeToggle === 0 ? this.stabilizePongTarget : this.stabilizePingTarget;

      const stabilizeUniforms = this.stabilizeGradeMaterial.uniforms;
      stabilizeUniforms.uSceneTexture.value = this.sceneColorTarget.texture;
      stabilizeUniforms.uPrevTexture.value = readTarget.texture;
      stabilizeUniforms.uHasHistory.value = this.hasStabilizeHistory ? 1.0 : 0.0;

      renderer.setRenderTarget(writeTarget);
      renderer.setClearColor(0x030508, 1);
      renderer.clear(true, false, false);
      renderer.render(this.stabilizeScene, this.postCamera);

      this.material.uniforms.uSceneTexture.value = writeTarget.texture;
      this.material.uniforms.uTime.value = elapsedTime;
      this.stabilizeToggle = 1 - this.stabilizeToggle;
      this.hasStabilizeHistory = true;

      // Sync camera near/far, orthographic flag, and view-space up vector for Pass 3
      if (camera instanceof THREE.PerspectiveCamera || camera instanceof THREE.OrthographicCamera) {
        this.material.uniforms.uCameraNear.value = camera.near;
        this.material.uniforms.uCameraFar.value = camera.far;
      }
      this.material.uniforms.uIsOrtho.value = camera instanceof THREE.OrthographicCamera ? 1.0 : 0.0;
      _normalMat3.getNormalMatrix(camera.matrixWorldInverse);
      _viewUpNormal.copy(_worldUp).applyMatrix3(_normalMat3).normalize();
      (this.material.uniforms.uViewUpNormal.value as THREE.Vector3).copy(_viewUpNormal);

      // Pass 3: Layer-1 Micro-ASCII GPU Rasterization -> `compositeTarget`
      renderer.setRenderTarget(this.compositeTarget);
      renderer.setClearColor(0x030508, 1);
      renderer.clear(true, true, false);
      renderer.render(this.asciiScene, this.postCamera);

      // Pass 4: Layer-2 3D Overlapping Characters with Exact Hardware Depth Occlusion against Layer 1
      if (this.layer2Objects.length > 0) {
        // Hide Layer-1 leaf meshes, reveal ONLY Layer-2 3D character meshes
        for (let i = 0; i < this.hiddenLayer1Objects.length; i++) {
          this.hiddenLayer1Objects[i].visible = false;
        }
        for (let i = 0; i < this.layer2Objects.length; i++) {
          this.layer2Objects[i].visible = true;
        }

        const compW = this.compositeTarget.width;
        const compH = this.compositeTarget.height;
        for (let i = 0; i < this.depthOccludedMaterials.length; i++) {
          const u = this.depthOccludedMaterials[i].uniforms;
          if (u.uSceneDepthTexture) u.uSceneDepthTexture.value = this.depthTexture;
          if (u.uCompositeResolution) (u.uCompositeResolution.value as THREE.Vector2).set(compW, compH);
          if (u.uUseExternalDepth) u.uUseExternalDepth.value = 1.0;
        }

        scene.background = null;
        renderer.autoClear = false;
        renderer.setRenderTarget(this.compositeTarget);
        // Clear depth buffer ONLY so Layer-2 self-sorts while preserving Layer-1 Micro-ASCII color!
        renderer.clear(false, true, false);
        renderer.render(scene, camera);

        renderer.autoClear = prevAutoClear;
        scene.background = prevSceneBackground;
      }

      // Pass 5: Unified Color Mode / Matrix / Glitch / Scanlines -> `outputTarget`
      this.compositeGradeMaterial.uniforms.uTime.value = elapsedTime;
      renderer.setRenderTarget(outputTarget);
      renderer.setClearColor(0x030508, 1);
      renderer.clear(true, false, false);
      renderer.render(this.gradeScene, this.postCamera);

      this.renderStatsScratch.drawCalls = renderer.info.render.calls;
      this.renderStatsScratch.triangles = renderer.info.render.triangles;
    } finally {
      // Unconditionally restore all mutated WebGL2/scene states & depth-occlusion flags
      renderer.shadowMap.autoUpdate = prevShadowAutoUpdate;
      renderer.autoClear = prevAutoClear;
      scene.overrideMaterial = prevOverrideMaterial;
      scene.background = prevSceneBackground;
      renderer.setClearColor(_savedClearColor, prevClearAlpha);

      for (let i = 0; i < this.depthOccludedMaterials.length; i++) {
        const u = this.depthOccludedMaterials[i].uniforms;
        if (u.uUseExternalDepth) u.uUseExternalDepth.value = 0.0;
      }
      for (let i = 0; i < this.hiddenNormalPassObjects.length; i++) {
        this.hiddenNormalPassObjects[i].visible = true;
      }
      for (let i = 0; i < this.mutedReflectorObjs.length; i++) {
        this.mutedReflectorObjs[i].onBeforeRender = this.mutedReflectorHandlers[i];
      }
      for (let i = 0; i < this.hiddenLayer1Objects.length; i++) {
        this.hiddenLayer1Objects[i].visible = true;
      }
      for (let i = 0; i < this.layer2Objects.length; i++) {
        this.layer2Objects[i].visible = true;
      }
      this.hiddenNormalPassObjects.length = 0;
      this.mutedReflectorObjs.length = 0;
      this.mutedReflectorHandlers.length = 0;
      this.layer2Objects.length = 0;
      this.hiddenLayer1Objects.length = 0;
      this.depthOccludedMaterials.length = 0;
    }

    return this.renderStatsScratch;
  }

  public render(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    elapsedTime: number
  ): { drawCalls: number; triangles: number } {
    return this.renderToTarget(renderer, scene, camera, null, elapsedTime);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.depthTexture.dispose();
    this.sceneColorTarget.dispose();
    this.normalTarget.dispose();
    this.stabilizePingTarget.dispose();
    this.stabilizePongTarget.dispose();
    this.compositeTarget.dispose();
    this.normalOverrideMaterial.dispose();
    this.quadGeometry.dispose();
    this.stabilizeGradeMaterial.dispose();
    this.material.dispose();
    this.compositeGradeMaterial.dispose();
    for (const cachedAtlas of this.atlasCache.values()) {
      cachedAtlas.dispose();
    }
    this.atlasCache.clear();
    for (const cachedGrainradAtlas of this.grainradAtlasCache.values()) {
      cachedGrainradAtlas.dispose();
    }
    this.grainradAtlasCache.clear();
  }
}
