import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { Pass } from 'three/addons/postprocessing/Pass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { AsciiPostProcess } from './AsciiPostProcess';
import {
  AsciiCalibrationConfig,
  AsciiCharsetId,
  AsciiColorMode,
  BloomConfig,
  DEFAULT_ASCII_CALIBRATION,
  DEFAULT_BLOOM_CONFIG,
  computeAsciiGridDimensions,
  computeChromaticPulseEnvelope,
  computeGlitchPulseEnvelope,
} from './asciiMath';
import {
  GrainradSettings,
  getGrainradPresetSettings,
  sanitizeGrainradSettings,
} from './grainradPresets';

export type { BloomConfig, GrainradSettings };
export { DEFAULT_BLOOM_CONFIG };

export type RenderMode =
  | 'SURFACE_ASCII_3D'
  | 'PURE_ASCII'
  | 'MATRIX'
  | 'RAW_3D'
  | 'LEGACY_SURFACE'
  | 'WIREFRAME';

export const RENDER_MODE_ORDER: readonly RenderMode[] = [
  'SURFACE_ASCII_3D',
  'PURE_ASCII',
  'MATRIX',
  'RAW_3D',
];

export interface FinalGradeConfig {
  vignetteIntensity: number;
  grainIntensity: number;
  exposure: number;
  dofStrength: number;
}

export const DEFAULT_FINAL_GRADE_CONFIG: FinalGradeConfig = {
  vignetteIntensity: 0.14,
  grainIntensity: 0.016,
  exposure: 1.10,
  dofStrength: 0.0,
};

export interface RenderStats {
  renderMode: RenderMode;
  asciiEnabled: boolean;
  matrixMode: boolean;
  wireframeEnabled: boolean;
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  pixelRatio: number;
  gridCols: number;
  gridRows: number;
  isSoftwareGl: boolean;
  msaaSamples: number;
}

const DIMENSIONAL_SLICE_EVENT = 'kuroji:dimensionalSlice';

/**
 * Fires the post-ASCII Dimensional Slash screen-slice glitch from any scene or controller
 * without coupling directly to the Renderer instance.
 */
export function requestDimensionalSlice(duration = 0.42): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<{ duration: number }>(DIMENSIONAL_SLICE_EVENT, {
      detail: { duration },
    })
  );
}

// ============================================================================
// COLOR-SPACE CONTRACT (Single Final Display Grade — FinalAsciiOutputShader):
// - Input:  Linear HDR buffer from `EffectComposer` (post-ASCII + UnrealBloomPass).
// - Owns (SINGLE SOURCE OF TRUTH):
//     1. `uExposure` (default 1.10; linear display exposure)
//     2. `softHdrShoulder` (C1-continuous shoulder, knee = 0.82, h = 0.18)
//     3. Linear -> sRGB display encoding (`pow(..., 1.0 / 2.2)`)
//     4. `uVignetteIntensity` (default 0.14; smoothstep(0.54, 1.04), cap 0.58)
//     5. `uGrainIntensity` (default 0.016; sRGB monochrome grain, Pass 5 = 0.0)
// - Upstream shaders (`asciiSurface.frag.glsl`, `STABILIZE_GRADE_FRAG`) MUST NOT
//   duplicate display exposure, shoulder compression, vignette, or film grain.
// ============================================================================
const FinalAsciiOutputShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uBackgroundSrgb: { value: new THREE.Vector3(0.0118, 0.0196, 0.0314) }, // #030508
    uMatrixBgSrgb: { value: new THREE.Vector3(0.0, 0.0157, 0.0078) }, // #000402
    uMatrixMix: { value: 0.0 },
    uVignetteIntensity: { value: DEFAULT_FINAL_GRADE_CONFIG.vignetteIntensity },
    uGrainIntensity: { value: DEFAULT_FINAL_GRADE_CONFIG.grainIntensity },
    uExposure: { value: DEFAULT_FINAL_GRADE_CONFIG.exposure },
    uTime: { value: 0.0 },
    uChromaticAberration: { value: 0.0 },
    uSliceGlitch: { value: 0.0 },
    uSliceSeed: { value: 0.0 },
    uDofStrength: { value: DEFAULT_FINAL_GRADE_CONFIG.dofStrength },
    uDofFocusY: { value: 0.48 },
    uDofBandWidth: { value: 0.24 },
    uResolution: { value: new THREE.Vector2(1, 1) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    precision highp float;

    uniform sampler2D tDiffuse;
    uniform vec3 uBackgroundSrgb;
    uniform vec3 uMatrixBgSrgb;
    uniform float uMatrixMix;
    uniform float uVignetteIntensity;
    uniform float uGrainIntensity;
    uniform float uExposure;
    uniform float uTime;
    uniform float uChromaticAberration;
    uniform float uSliceGlitch;
    uniform float uSliceSeed;
    uniform float uDofStrength;
    uniform float uDofFocusY;
    uniform float uDofBandWidth;
    uniform vec2 uResolution;

    varying vec2 vUv;

    float sliceHash21(vec2 p) {
      p = fract(p * vec2(127.1, 311.7));
      p += dot(p, p + 34.43);
      return fract(p.x * p.y);
    }

    vec3 softHdrShoulder(vec3 x) {
      float peak = max(x.r, max(x.g, x.b));
      float knee = 0.82;
      if (peak <= knee) return x;
      float h = 1.0 - knee; // 0.18 -> C1-continuous derivative = 1.0 at peak == knee
      float over = peak - knee;
      float compressedPeak = knee + (h * over) / (h + over);
      vec3 huePreserved = x * (compressedPeak / max(peak, 1e-4));
      return mix(huePreserved, vec3(compressedPeak), smoothstep(1.75, 3.6, peak) * 0.18);
    }

    void main() {
      vec2 sampleUv = vUv;
      float sliceEdgeGlow = 0.0;
      float sliceChromaBoost = 0.0;
      float sliceBlockHue = 0.0;

      if (uSliceGlitch > 0.001) {
        // Irregular rectangular fracture grid (Video 1, 00:12): 7x9 primary tiles + staggered horizontal strips
        vec2 gridCoord = vUv * vec2(7.0, 9.0);
        float rowIdx = floor(gridCoord.y);
        float rowJitter = sliceHash21(vec2(rowIdx, uSliceSeed * 1.37)) * 1.45;
        vec2 irregularCoord = vec2(gridCoord.x + rowJitter, gridCoord.y);
        vec2 blockId = floor(irregularCoord);
        vec2 blockLocal = fract(irregularCoord);

        // Secondary wider horizontal slash strips for asymmetric fractured panels
        float stripScale = mix(2.5, 4.5, sliceHash21(vec2(rowIdx + 11.3, uSliceSeed)));
        vec2 wideBlockId = floor(vec2(vUv.x * stripScale + rowJitter * 0.5, rowIdx));

        float hSelect = sliceHash21(blockId + vec2(uSliceSeed * 3.1, uSliceSeed * 1.7));
        float hWide = sliceHash21(wideBlockId + vec2(uSliceSeed * 5.3, 2.9));
        float activeTile = step(0.48, hSelect);
        float activeWide = step(0.68, hWide);
        float activeMask = max(activeTile, activeWide);

        float dirX = sliceHash21(blockId + vec2(17.3, uSliceSeed * 2.1)) * 2.0 - 1.0;
        float dirY = sliceHash21(blockId + vec2(uSliceSeed * 4.7, 29.1)) * 2.0 - 1.0;
        float wideShiftX = (sliceHash21(wideBlockId + vec2(41.2, uSliceSeed)) * 2.0 - 1.0) * activeWide;

        vec2 displacement = vec2(
          (dirX * 0.072 * activeTile + wideShiftX * 0.095),
          dirY * 0.036 * activeTile
        ) * uSliceGlitch;

        sampleUv = clamp(vUv + displacement, 0.001, 0.999);

        // Razor-thin border seam & chromatic split along cut block edges
        float borderX = min(blockLocal.x, 1.0 - blockLocal.x);
        float borderY = min(blockLocal.y, 1.0 - blockLocal.y);
        float borderMask = (1.0 - smoothstep(0.0, 0.016, borderX)) + (1.0 - smoothstep(0.0, 0.018, borderY));
        sliceEdgeGlow = clamp(borderMask, 0.0, 1.0) * activeMask * uSliceGlitch;
        sliceChromaBoost = (0.006 * activeMask + 0.012 * sliceEdgeGlow) * uSliceGlitch;
        sliceBlockHue = hSelect;
      }

      vec2 centered = sampleUv - 0.5;
      float totalChroma = uChromaticAberration + sliceChromaBoost;
      vec3 rawSample;
      if (totalChroma > 0.0001) {
        vec2 chromaDir = uSliceGlitch > 0.001
          ? normalize(centered + vec2(0.35, 0.05)) * totalChroma
          : centered * totalChroma;
        float r = texture2D(tDiffuse, clamp(sampleUv + chromaDir, 0.0, 1.0)).r;
        float g = texture2D(tDiffuse, sampleUv).g;
        float b = texture2D(tDiffuse, clamp(sampleUv - chromaDir, 0.0, 1.0)).b;
        rawSample = vec3(r, g, b);
      } else {
        rawSample = texture2D(tDiffuse, sampleUv).rgb;
      }

      if (sliceEdgeGlow > 0.001) {
        // Subtle dimensional magenta/cyan edge highlight along fractured slice seams
        vec3 seamColor = mix(vec3(0.45, 1.05, 1.35), vec3(1.35, 0.24, 0.86), step(0.5, sliceBlockHue));
        rawSample += seamColor * sliceEdgeGlow * 0.18;
      }

      // Subtle 4-tap diagonal Tilt-Shift Depth of Field (keeps horizontal samurai band 100% sharp)
      float focusDist = max(0.0, abs(sampleUv.y - uDofFocusY) - uDofBandWidth);
      float coc = smoothstep(0.0, 0.34, focusDist) * uDofStrength;
      if (coc > 0.01) {
        vec2 px = (coc * 2.4) / max(uResolution, vec2(1.0));
        vec3 blurSum = rawSample * 0.40;
        blurSum += texture2D(tDiffuse, clamp(sampleUv + vec2( px.x,  px.y), 0.001, 0.999)).rgb * 0.15;
        blurSum += texture2D(tDiffuse, clamp(sampleUv + vec2(-px.x,  px.y), 0.001, 0.999)).rgb * 0.15;
        blurSum += texture2D(tDiffuse, clamp(sampleUv + vec2( px.x, -px.y), 0.001, 0.999)).rgb * 0.15;
        blurSum += texture2D(tDiffuse, clamp(sampleUv + vec2(-px.x, -px.y), 0.001, 0.999)).rgb * 0.15;
        rawSample = mix(rawSample, blurSum, clamp(coc * 1.4, 0.0, 0.85));
      }

      vec3 linearHdr = max(rawSample * uExposure, vec3(0.0));
      vec3 mapped = softHdrShoulder(linearHdr);
      vec3 srgb = pow(clamp(mapped, 0.0, 1.0), vec3(1.0 / 2.2));

      vec3 voidBg = mix(uBackgroundSrgb, uMatrixBgSrgb, uMatrixMix);

      float dist = length(centered * vec2(1.06, 1.0));
      float vig = smoothstep(0.54, 1.04, dist) * uVignetteIntensity;
      srgb = mix(srgb, voidBg, clamp(vig, 0.0, 0.58));

      // Single-owner monochrome Grainrad film grain over illuminated areas post-tonemap
      srgb += (fract(sin(dot(gl_FragCoord.xy + uTime * 37.0, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) * uGrainIntensity * smoothstep(0.04, 0.25, dot(srgb, vec3(0.299, 0.587, 0.114)));
      srgb = clamp(srgb, 0.0, 1.0);

      gl_FragColor = vec4(srgb, 1.0);
    }
  `,
};

class AsciiScenePass extends Pass {
  private readonly postProcess: AsciiPostProcess;
  public scene: THREE.Scene;
  public camera: THREE.Camera;
  public elapsedTime = 0;
  public lastDrawCalls = 0;
  public lastTriangles = 0;

  constructor(postProcess: AsciiPostProcess, scene: THREE.Scene, camera: THREE.Camera) {
    super();
    this.postProcess = postProcess;
    this.scene = scene;
    this.camera = camera;
    this.needsSwap = true;
  }

  public override render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget
  ): void {
    const target = this.renderToScreen ? null : writeBuffer;
    const stats = this.postProcess.renderToTarget(
      renderer,
      this.scene,
      this.camera,
      target,
      this.elapsedTime
    );
    this.lastDrawCalls = stats.drawCalls;
    this.lastTriangles = stats.triangles;
  }
}

export function detectSoftwareWebGL(): boolean {
  if (typeof document === 'undefined') return false;
  const probeCanvas = document.createElement('canvas');
  const gl = probeCanvas.getContext('webgl2');
  if (!gl) return true;
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
  const gpu = String(gl.getParameter(param) ?? '');
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
}

/**
 * WebGL2 Micro-HD Pure-ASCII + 3D Character Overlay Renderer:
 * - PURE_ASCII (default): 5-pass Layer-1 Micro-ASCII + Layer-2 depth-occluded 3D characters
 *   -> Unified Color/Matrix/Glitch/Scanlines -> Selective Post-ASCII Bloom -> FinalAsciiOutputShader
 *   (single-owner Exposure / C1 softHdrShoulder / sRGB / Vignette / Film Grain).
 * - MATRIX: Same 100% character pipeline with unified neon-green phosphor + digital void rain + glitch burst.
 * - RAW_3D: Direct un-filtered 3D lighting & material inspection input.
 * - LEGACY_SURFACE: Legacy surface-projected 3D ASCII + bloom comparison mode.
 * - WIREFRAME: Direct wireframe geometry inspection mode.
 */
export class Renderer {
  public readonly webgl: THREE.WebGLRenderer;
  public readonly isSoftwareGl: boolean;
  public readonly msaaSamples: number;

  private _asciiPostProcess: AsciiPostProcess | null = null;
  private asciiComposerTarget: THREE.WebGLRenderTarget | null = null;
  private asciiComposer: EffectComposer | null = null;
  private asciiScenePass: AsciiScenePass | null = null;
  private asciiBloomPass: UnrealBloomPass | null = null;
  private asciiFinalPass: ShaderPass | null = null;

  private readonly legacyComposerTarget: THREE.WebGLRenderTarget;
  private readonly legacyComposer: EffectComposer;
  private readonly legacyRenderPass: RenderPass;
  private readonly legacyBloomPass: UnrealBloomPass;
  private readonly legacyFinalPass: ShaderPass;

  private readonly backgroundHex: number;
  private readonly supportsHalfFloatRT: boolean;

  private renderMode: RenderMode = 'PURE_ASCII';
  private lastNonMatrixMode: RenderMode = 'PURE_ASCII';
  private bloomConfig: BloomConfig = { ...DEFAULT_BLOOM_CONFIG };
  private gradeConfig: FinalGradeConfig = { ...DEFAULT_FINAL_GRADE_CONFIG };
  private cachedCalibration: AsciiCalibrationConfig = { ...DEFAULT_ASCII_CALIBRATION };
  private cachedGrainradSettings: GrainradSettings = getGrainradPresetSettings('dark_fantasy');
  private cachedZoomCellScale = 1.0;
  private contextLost = false;
  private lastDrawCalls = 0;
  private lastTriangles = 0;
  private width = 1;
  private height = 1;
  private disposed = false;

  private matrixTarget = 0.0;
  private matrixCurrent = 0.0;
  private manualGlitchBase = 0.0;
  private glitchPulseTimer = -1;
  private glitchPulseDuration = 0.35;
  private chromaticPulseTimer = -1;
  private chromaticPulseDuration = 0.30;
  private chromaticPulseStrength = 0.0;
  private sliceGlitchTimer = -1;
  private sliceGlitchDuration = 0.42;
  private sliceGlitchSeed = 1.0;
  private lastRenderTime = 0;
  private lastSliceGlitchDataset = '0';

  private readonly onContextLostHandler: (e: Event) => void;
  private readonly onContextRestoredHandler: () => void;
  private readonly onDimensionalSliceHandler: (e: Event) => void;

  constructor(container: HTMLElement, backgroundHex: number = 0x030508) {
    this.backgroundHex = backgroundHex;
    this.isSoftwareGl = detectSoftwareWebGL();

    this.webgl = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
      alpha: false,
      stencil: false,
      preserveDrawingBuffer: this.isSoftwareGl,
    });

    this.webgl.outputColorSpace = THREE.SRGBColorSpace;
    this.webgl.toneMapping = THREE.ACESFilmicToneMapping;
    this.webgl.toneMappingExposure = 1.18;
    this.webgl.setClearColor(backgroundHex, 1);

    const pixelRatio = this.isSoftwareGl
      ? 1
      : Math.min(window.devicePixelRatio || 1, 2);
    this.webgl.setPixelRatio(pixelRatio);

    this.webgl.shadowMap.enabled = !this.isSoftwareGl;
    this.webgl.shadowMap.type = THREE.PCFSoftShadowMap;
    this.webgl.info.autoReset = false;

    this.width = Math.max(1, container.clientWidth || window.innerWidth);
    this.height = Math.max(1, container.clientHeight || window.innerHeight);
    this.webgl.setSize(this.width, this.height, false);

    const dom = this.webgl.domElement;
    dom.style.width = '100%';
    dom.style.height = '100%';
    dom.style.display = 'block';
    dom.setAttribute('data-testid', 'ascii-webgl-canvas');
    container.appendChild(dom);

    const gl = this.webgl.getContext();
    const isWebGL2 = this.webgl.capabilities.isWebGL2;
    this.supportsHalfFloatRT =
      isWebGL2 && Boolean(gl.getExtension('EXT_color_buffer_float'));

    let safeSamples = 0;
    if (!this.isSoftwareGl && isWebGL2) {
      const gl2 = gl as WebGL2RenderingContext;
      const maxSamples = Number(gl2.getParameter(gl2.MAX_SAMPLES) || 0);
      if (this.supportsHalfFloatRT && typeof gl2.getInternalformatParameter === 'function') {
        try {
          const supported = gl2.getInternalformatParameter(
            gl2.RENDERBUFFER,
            gl2.RGBA16F,
            gl2.SAMPLES
          ) as Int32Array | null;
          if (supported && supported.length > 0) {
            for (let i = 0; i < supported.length; i++) {
              const s = supported[i];
              if (s <= 4 && s > safeSamples) {
                safeSamples = s;
              }
            }
          }
        } catch {
          safeSamples = 0;
        }
      } else {
        safeSamples = Math.min(4, maxSamples);
      }
    }
    this.msaaSamples = safeSamples;

    const targetW = Math.max(1, Math.floor(this.width * pixelRatio));
    const targetH = Math.max(1, Math.floor(this.height * pixelRatio));

    const dummyScene = new THREE.Scene();
    const dummyCamera = new THREE.PerspectiveCamera();

    const bloomRes = new THREE.Vector2(
      Math.max(1, Math.floor(this.width * 0.5)),
      Math.max(1, Math.floor(this.height * 0.5))
    );
    const selectiveThreshold = Math.max(0.88, this.bloomConfig.threshold);

    // Note: MSAA render target intentionally has NO depthTexture attached (hardware resolve required in WebGL2).
    this.legacyComposerTarget = new THREE.WebGLRenderTarget(targetW, targetH, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: this.supportsHalfFloatRT ? THREE.HalfFloatType : THREE.UnsignedByteType,
      samples: this.msaaSamples,
      depthBuffer: true,
      stencilBuffer: false,
      generateMipmaps: false,
    });
    this.legacyComposerTarget.texture.generateMipmaps = false;

    this.legacyComposer = new EffectComposer(this.webgl, this.legacyComposerTarget);
    this.legacyComposer.setPixelRatio(pixelRatio);
    this.legacyComposer.setSize(this.width, this.height);

    this.legacyRenderPass = new RenderPass(dummyScene, dummyCamera);
    this.legacyBloomPass = new UnrealBloomPass(
      bloomRes,
      this.bloomConfig.strength,
      this.bloomConfig.radius,
      selectiveThreshold
    );
    this.legacyFinalPass = new ShaderPass(FinalAsciiOutputShader);
    (this.legacyFinalPass.uniforms.uResolution.value as THREE.Vector2).set(targetW, targetH);
    this.legacyFinalPass.uniforms.uVignetteIntensity.value = this.gradeConfig.vignetteIntensity;
    this.legacyFinalPass.uniforms.uExposure.value = this.gradeConfig.exposure;
    this.legacyFinalPass.uniforms.uGrainIntensity.value = this.gradeConfig.grainIntensity;
    this.legacyFinalPass.uniforms.uDofStrength.value = this.gradeConfig.dofStrength;

    this.legacyComposer.addPass(this.legacyRenderPass);
    this.legacyComposer.addPass(this.legacyBloomPass);
    this.legacyComposer.addPass(this.legacyFinalPass);

    this.onContextLostHandler = (event: Event) => {
      event.preventDefault();
      this.contextLost = true;
    };
    this.onContextRestoredHandler = () => {
      this.contextLost = false;
    };

    this.onDimensionalSliceHandler = (e: Event) => {
      const detail = (e as CustomEvent<{ duration?: number }>).detail;
      this.triggerDimensionalSlice(typeof detail?.duration === 'number' ? detail.duration : 0.42);
    };

    dom.addEventListener('webglcontextlost', this.onContextLostHandler);
    dom.addEventListener('webglcontextrestored', this.onContextRestoredHandler);
    if (typeof window !== 'undefined') {
      window.addEventListener(DIMENSIONAL_SLICE_EVENT, this.onDimensionalSliceHandler);
    }
  }

  public get asciiPostProcess(): AsciiPostProcess {
    return this.ensureAsciiPostProcess();
  }

  private ensureAsciiPostProcess(): AsciiPostProcess {
    if (this._asciiPostProcess) {
      return this._asciiPostProcess;
    }

    const pixelRatio = this.webgl.getPixelRatio();
    const targetW = Math.max(1, Math.floor(this.width * pixelRatio));
    const targetH = Math.max(1, Math.floor(this.height * pixelRatio));

    const effectiveMatrix =
      this.renderMode === 'MATRIX' || this.cachedCalibration.colorMode === 'matrix'
        ? this.isSoftwareGl
          ? 1.0
          : this.matrixCurrent
        : this.matrixCurrent;

    // Pass 5 grainIntensity is explicitly zeroed because FinalAsciiOutputShader owns film grain.
    const post = new AsciiPostProcess({
      width: this.width,
      height: this.height,
      pixelRatio,
      backgroundHex: 0x030508,
      calibration: {
        ...this.cachedCalibration,
        grainIntensity: 0,
      },
      useHalfFloat: this.supportsHalfFloatRT,
      isSoftwareGl: this.isSoftwareGl,
    });
    post.updateGrainradSettings(this.cachedGrainradSettings);
    post.setZoomCellScale(this.cachedZoomCellScale);
    post.setMatrixMix(effectiveMatrix);
    post.setGlitchIntensity(this.manualGlitchBase);

    const composerTarget = new THREE.WebGLRenderTarget(targetW, targetH, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: this.supportsHalfFloatRT ? THREE.HalfFloatType : THREE.UnsignedByteType,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    });
    composerTarget.texture.generateMipmaps = false;

    const dummyScene = new THREE.Scene();
    const dummyCamera = new THREE.PerspectiveCamera();

    const composer = new EffectComposer(this.webgl, composerTarget);
    composer.setPixelRatio(pixelRatio);
    composer.setSize(this.width, this.height);

    const scenePass = new AsciiScenePass(post, dummyScene, dummyCamera);

    const bloomRes = new THREE.Vector2(
      Math.max(1, Math.floor(this.width * 0.5)),
      Math.max(1, Math.floor(this.height * 0.5))
    );
    const selectiveThreshold = Math.max(0.88, this.bloomConfig.threshold);
    const bloomPass = new UnrealBloomPass(
      bloomRes,
      this.bloomConfig.strength,
      this.bloomConfig.radius,
      selectiveThreshold
    );
    bloomPass.enabled = this.bloomConfig.strength > 0.005;

    const finalPass = new ShaderPass(FinalAsciiOutputShader);
    (finalPass.uniforms.uResolution.value as THREE.Vector2).set(targetW, targetH);
    finalPass.uniforms.uVignetteIntensity.value = this.gradeConfig.vignetteIntensity;
    finalPass.uniforms.uExposure.value = this.gradeConfig.exposure;
    finalPass.uniforms.uGrainIntensity.value = this.gradeConfig.grainIntensity;
    finalPass.uniforms.uDofStrength.value = this.gradeConfig.dofStrength;
    finalPass.uniforms.uMatrixMix.value = effectiveMatrix;
    finalPass.uniforms.uChromaticAberration.value =
      this.legacyFinalPass.uniforms.uChromaticAberration.value;
    finalPass.uniforms.uSliceGlitch.value = this.legacyFinalPass.uniforms.uSliceGlitch.value;
    finalPass.uniforms.uSliceSeed.value = this.legacyFinalPass.uniforms.uSliceSeed.value;
    finalPass.uniforms.uTime.value = this.lastRenderTime;

    composer.addPass(scenePass);
    composer.addPass(bloomPass);
    composer.addPass(finalPass);

    this._asciiPostProcess = post;
    this.asciiComposerTarget = composerTarget;
    this.asciiComposer = composer;
    this.asciiScenePass = scenePass;
    this.asciiBloomPass = bloomPass;
    this.asciiFinalPass = finalPass;

    return post;
  }

  public getRenderMode(): RenderMode {
    return this.renderMode;
  }

  public setRenderMode(mode: RenderMode): void {
    const prevWasMatrix = this.renderMode === 'MATRIX';
    const nextIsMatrix = mode === 'MATRIX';
    if (!nextIsMatrix) {
      this.lastNonMatrixMode = mode;
    }
    this.renderMode = mode;
    this.matrixTarget = nextIsMatrix ? 1.0 : 0.0;

    if (prevWasMatrix !== nextIsMatrix && this.isSoftwareGl) {
      this.matrixCurrent = this.matrixTarget;
    }

    if (mode === 'PURE_ASCII' || nextIsMatrix) {
      this.ensureAsciiPostProcess();
    }

    if (prevWasMatrix !== nextIsMatrix) {
      if (this.isSoftwareGl) {
        this._asciiPostProcess?.setMatrixMix(this.matrixCurrent);
        if (this.asciiFinalPass) {
          this.asciiFinalPass.uniforms.uMatrixMix.value = this.matrixCurrent;
        }
        this.triggerGlitchPulse(0.08);
      } else {
        this.triggerGlitchPulse(0.35);
      }
    }
  }

  public toggleMatrixMode(): RenderMode {
    const next: RenderMode = this.renderMode === 'MATRIX' ? this.lastNonMatrixMode : 'MATRIX';
    this.setRenderMode(next);
    return next;
  }

  public triggerGlitchPulse(duration = 0.35): void {
    this.glitchPulseDuration = Math.max(0.08, duration);
    this.glitchPulseTimer = 0.0;
    const peak = Math.max(this.manualGlitchBase, 0.92);
    this._asciiPostProcess?.setGlitchIntensity(peak);
  }

  public triggerChromaticPulse(strength = 0.012, duration = 0.30): void {
    this.chromaticPulseStrength = Math.max(0.0, Math.min(0.035, strength));
    this.chromaticPulseDuration = Math.max(0.08, duration);
    this.chromaticPulseTimer = 0.0;
    if (this.asciiFinalPass) {
      this.asciiFinalPass.uniforms.uChromaticAberration.value = this.chromaticPulseStrength;
    }
    this.legacyFinalPass.uniforms.uChromaticAberration.value = this.chromaticPulseStrength;
  }

  public triggerDimensionalSlice(duration = 0.42): void {
    this.sliceGlitchDuration = Math.max(0.12, duration);
    this.sliceGlitchTimer = 0.0;
    this.sliceGlitchSeed = ((this.sliceGlitchSeed + 7.31) % 97.0) + 1.0;
    if (this.asciiFinalPass) {
      this.asciiFinalPass.uniforms.uSliceGlitch.value = 1.0;
      this.asciiFinalPass.uniforms.uSliceSeed.value = this.sliceGlitchSeed;
    }
    this.legacyFinalPass.uniforms.uSliceGlitch.value = 1.0;
    this.legacyFinalPass.uniforms.uSliceSeed.value = this.sliceGlitchSeed;
    if (typeof document !== 'undefined' && this.lastSliceGlitchDataset !== '1.00') {
      this.lastSliceGlitchDataset = '1.00';
      document.body.dataset.sliceGlitch = '1.00';
    }
  }

  public setManualGlitchIntensity(intensity: number): void {
    this.manualGlitchBase = Math.max(0, Math.min(1, intensity));
    if (this.glitchPulseTimer < 0) {
      this._asciiPostProcess?.setGlitchIntensity(this.manualGlitchBase);
    }
  }

  public getManualGlitchIntensity(): number {
    return this.manualGlitchBase;
  }

  public setCharset(charset: AsciiCharsetId): void {
    this.updateCalibration({ charset });
  }

  public setColorMode(colorMode: AsciiColorMode): void {
    this.updateCalibration({ colorMode });
    if (colorMode === 'matrix') {
      if (this.renderMode !== 'MATRIX') {
        this.setRenderMode('MATRIX');
      }
    } else if (this.renderMode === 'MATRIX') {
      this.setRenderMode(this.lastNonMatrixMode);
    }
  }

  public setRenderScale(renderScale: number): void {
    this.updateCalibration({
      renderScale: Math.max(0.5, Math.min(1.5, renderScale)),
    });
  }

  public cycleRenderMode(): RenderMode {
    const idx = RENDER_MODE_ORDER.indexOf(this.renderMode);
    const next = RENDER_MODE_ORDER[(idx + 1) % RENDER_MODE_ORDER.length];
    this.setRenderMode(next);
    return next;
  }

  public getBloomConfig(): BloomConfig {
    return { ...this.bloomConfig };
  }

  public updateBloomConfig(partial: Partial<BloomConfig>): void {
    this.bloomConfig = { ...this.bloomConfig, ...partial };
    const safeThreshold = Math.max(0.88, this.bloomConfig.threshold);
    this.bloomConfig.threshold = safeThreshold;
    if (this.asciiBloomPass) {
      this.asciiBloomPass.threshold = safeThreshold;
      this.asciiBloomPass.strength = this.bloomConfig.strength;
      this.asciiBloomPass.radius = this.bloomConfig.radius;
    }

    this.legacyBloomPass.threshold = safeThreshold;
    this.legacyBloomPass.strength = this.bloomConfig.strength;
    this.legacyBloomPass.radius = this.bloomConfig.radius;
  }

  public getFinalGradeConfig(): FinalGradeConfig {
    return { ...this.gradeConfig };
  }

  public updateFinalGradeConfig(partial: Partial<FinalGradeConfig>): void {
    this.gradeConfig = { ...this.gradeConfig, ...partial };
    if (this.asciiFinalPass) {
      this.asciiFinalPass.uniforms.uVignetteIntensity.value = this.gradeConfig.vignetteIntensity;
      this.asciiFinalPass.uniforms.uExposure.value = this.gradeConfig.exposure;
      this.asciiFinalPass.uniforms.uGrainIntensity.value = this.gradeConfig.grainIntensity;
      this.asciiFinalPass.uniforms.uDofStrength.value = this.gradeConfig.dofStrength;
    }
    this.legacyFinalPass.uniforms.uVignetteIntensity.value = this.gradeConfig.vignetteIntensity;
    this.legacyFinalPass.uniforms.uExposure.value = this.gradeConfig.exposure;
    this.legacyFinalPass.uniforms.uGrainIntensity.value = this.gradeConfig.grainIntensity;
    this.legacyFinalPass.uniforms.uDofStrength.value = this.gradeConfig.dofStrength;
  }

  public isAsciiEnabled(): boolean {
    return (
      this.renderMode === 'SURFACE_ASCII_3D' ||
      this.renderMode === 'PURE_ASCII' ||
      this.renderMode === 'MATRIX' ||
      this.renderMode === 'LEGACY_SURFACE'
    );
  }

  public isMatrixMode(): boolean {
    return this.renderMode === 'MATRIX' || this.getCalibration().colorMode === 'matrix';
  }

  public isWireframeEnabled(): boolean {
    return this.renderMode === 'WIREFRAME';
  }

  public updateCalibration(partial: Partial<AsciiCalibrationConfig>): void {
    this.cachedCalibration = { ...this.cachedCalibration, ...partial };
    if (this._asciiPostProcess) {
      // Keep Pass 5 film grain at 0 so FinalAsciiOutputShader remains the sole grain owner.
      this._asciiPostProcess.updateCalibration({
        ...partial,
        grainIntensity: 0,
      });
      this.cachedCalibration = {
        ...this._asciiPostProcess.getCalibration(),
        grainIntensity: this.cachedCalibration.grainIntensity,
      };
    }
  }

  public getCalibration(): AsciiCalibrationConfig {
    return this._asciiPostProcess
      ? {
          ...this._asciiPostProcess.getCalibration(),
          grainIntensity: this.cachedCalibration.grainIntensity,
        }
      : { ...this.cachedCalibration };
  }

  public getGrainradSettings(): GrainradSettings {
    return this._asciiPostProcess
      ? this._asciiPostProcess.getGrainradSettings()
      : { ...this.cachedGrainradSettings };
  }

  public updateGrainradSettings(
    partial: Partial<GrainradSettings>,
    autoActivateAscii = false
  ): void {
    const switchingPreset =
      partial.presetId !== undefined && partial.presetId !== this.cachedGrainradSettings.presetId;
    this.cachedGrainradSettings = switchingPreset
      ? sanitizeGrainradSettings(partial)
      : sanitizeGrainradSettings({
          ...this.cachedGrainradSettings,
          ...partial,
        });
    if (this._asciiPostProcess) {
      this._asciiPostProcess.updateGrainradSettings(partial);
      this.cachedGrainradSettings = this._asciiPostProcess.getGrainradSettings();
    }
    if (
      autoActivateAscii &&
      this.renderMode !== 'PURE_ASCII' &&
      this.renderMode !== 'MATRIX'
    ) {
      this.setRenderMode('PURE_ASCII');
    }
  }

  public resetTemporalHistory(): void {
    this._asciiPostProcess?.resetTemporalHistory();
  }

  public setZoomCellScale(scale: number): void {
    this.cachedZoomCellScale = Math.max(0.72, Math.min(1.65, scale));
    this._asciiPostProcess?.setZoomCellScale(this.cachedZoomCellScale);
  }

  public resize(width: number, height: number): void {
    const safeW = Math.max(1, Math.floor(width));
    const safeH = Math.max(1, Math.floor(height));
    const pixelRatio = this.isSoftwareGl
      ? 1
      : Math.min(window.devicePixelRatio || 1, 2);

    this.width = safeW;
    this.height = safeH;
    this.webgl.setPixelRatio(pixelRatio);
    this.webgl.setSize(safeW, safeH, false);

    this.legacyComposer.setPixelRatio(pixelRatio);
    this.legacyComposer.setSize(safeW, safeH);

    const bw = Math.max(1, Math.floor(safeW * 0.5));
    const bh = Math.max(1, Math.floor(safeH * 0.5));
    this.legacyBloomPass.resolution.set(bw, bh);

    const resW = Math.max(1, Math.floor(safeW * pixelRatio));
    const resH = Math.max(1, Math.floor(safeH * pixelRatio));
    (this.legacyFinalPass.uniforms.uResolution.value as THREE.Vector2).set(resW, resH);

    if (this._asciiPostProcess && this.asciiComposer && this.asciiBloomPass && this.asciiFinalPass) {
      this.asciiComposer.setPixelRatio(pixelRatio);
      this.asciiComposer.setSize(safeW, safeH);
      this.asciiBloomPass.resolution.set(bw, bh);
      (this.asciiFinalPass.uniforms.uResolution.value as THREE.Vector2).set(resW, resH);
      this._asciiPostProcess.setSize(safeW, safeH, pixelRatio);
    }
  }

  private updateEffectTransitions(elapsedTime: number): void {
    const dt = Math.max(0.001, Math.min(0.05, elapsedTime - this.lastRenderTime));
    this.lastRenderTime = elapsedTime;

    const effectiveTarget =
      this.renderMode === 'MATRIX' || this.getCalibration().colorMode === 'matrix'
        ? 1.0
        : this.matrixTarget;

    const mixAlpha = this.isSoftwareGl ? 1.0 : 1.0 - Math.exp(-9.0 * dt);
    this.matrixCurrent += (effectiveTarget - this.matrixCurrent) * mixAlpha;
    if (Math.abs(effectiveTarget - this.matrixCurrent) < 0.003) {
      this.matrixCurrent = effectiveTarget;
    }
    this._asciiPostProcess?.setMatrixMix(this.matrixCurrent);
    if (this.asciiFinalPass) {
      this.asciiFinalPass.uniforms.uMatrixMix.value = this.matrixCurrent;
    }

    let pulseLevel = 0.0;
    if (this.glitchPulseTimer >= 0) {
      this.glitchPulseTimer += dt;
      pulseLevel = computeGlitchPulseEnvelope(this.glitchPulseTimer, this.glitchPulseDuration);
      if (this.glitchPulseTimer >= this.glitchPulseDuration) {
        this.glitchPulseTimer = -1;
        pulseLevel = 0.0;
      }
    }
    this._asciiPostProcess?.setGlitchIntensity(Math.max(this.manualGlitchBase, pulseLevel));

    let chroma = 0.0;
    if (this.chromaticPulseTimer >= 0) {
      this.chromaticPulseTimer += dt;
      chroma =
        computeChromaticPulseEnvelope(this.chromaticPulseTimer, this.chromaticPulseDuration) *
        this.chromaticPulseStrength;
      if (this.chromaticPulseTimer >= this.chromaticPulseDuration) {
        this.chromaticPulseTimer = -1;
        chroma = 0.0;
      }
    }
    if (this.asciiFinalPass) {
      this.asciiFinalPass.uniforms.uChromaticAberration.value = chroma;
    }
    this.legacyFinalPass.uniforms.uChromaticAberration.value = chroma;

    let sliceLevel = 0.0;
    if (this.sliceGlitchTimer >= 0) {
      this.sliceGlitchTimer += dt;
      const t = Math.min(1.0, this.sliceGlitchTimer / this.sliceGlitchDuration);
      if (t >= 1.0) {
        this.sliceGlitchTimer = -1;
        sliceLevel = 0.0;
      } else {
        // Hold crisp fracture peak on initial slash frames then smoothly decay to 0.0
        const decay = Math.pow(1.0 - t, 1.45);
        const stepPulse = 0.86 + 0.14 * Math.sin(t * Math.PI * 5.0);
        sliceLevel = Math.max(0.0, Math.min(1.0, decay * stepPulse));
      }
      if (typeof document !== 'undefined') {
        const nextDataset = sliceLevel > 0.001 ? sliceLevel.toFixed(2) : '0';
        if (nextDataset !== this.lastSliceGlitchDataset) {
          this.lastSliceGlitchDataset = nextDataset;
          document.body.dataset.sliceGlitch = nextDataset;
        }
      }
    }
    if (this.asciiFinalPass) {
      this.asciiFinalPass.uniforms.uSliceGlitch.value = sliceLevel;
    }
    this.legacyFinalPass.uniforms.uSliceGlitch.value = sliceLevel;
  }

  public render(scene: THREE.Scene, camera: THREE.Camera, elapsedTime: number): void {
    if (this.contextLost || this.disposed) return;

    this.updateEffectTransitions(elapsedTime);
    if (this.asciiFinalPass) {
      this.asciiFinalPass.uniforms.uTime.value = elapsedTime;
    }
    this.legacyFinalPass.uniforms.uTime.value = elapsedTime;

    if (this.renderMode === 'PURE_ASCII' || this.renderMode === 'MATRIX') {
      this.ensureAsciiPostProcess();
      const scenePass = this.asciiScenePass!;
      const bloomPass = this.asciiBloomPass!;
      const composer = this.asciiComposer!;
      this.asciiFinalPass!.uniforms.uTime.value = elapsedTime;

      scenePass.scene = scene;
      scenePass.camera = camera;
      scenePass.elapsedTime = elapsedTime;

      bloomPass.enabled = this.bloomConfig.strength > 0.005;
      composer.render();

      this.lastDrawCalls = scenePass.lastDrawCalls;
      this.lastTriangles = scenePass.lastTriangles;
      return;
    }

    if (this.renderMode === 'SURFACE_ASCII_3D' || this.renderMode === 'LEGACY_SURFACE') {
      this.webgl.autoClear = true;
      this.webgl.setClearColor(this.backgroundHex, 1);
      this.legacyRenderPass.scene = scene;
      this.legacyRenderPass.camera = camera;
      this.legacyBloomPass.enabled = this.bloomConfig.strength > 0.005;
      this.legacyFinalPass.uniforms.uMatrixMix.value = 0.0;

      this.webgl.info.reset();
      this.legacyComposer.render();
      this.lastDrawCalls = this.webgl.info.render.calls;
      this.lastTriangles = this.webgl.info.render.triangles;
      return;
    }

    // RAW_3D and WIREFRAME direct rendering of clean underlying 3D input
    this.webgl.autoClear = true;
    this.webgl.setClearColor(this.backgroundHex, 1);
    this.webgl.info.reset();
    this.webgl.setRenderTarget(null);
    this.webgl.clear();
    this.webgl.render(scene, camera);
    this.lastDrawCalls = this.webgl.info.render.calls;
    this.lastTriangles = this.webgl.info.render.triangles;
  }

  public getStats(): RenderStats {
    const pr = this.webgl.getPixelRatio();
    const cal = this.getCalibration();
    const grid = computeAsciiGridDimensions(
      this.width,
      this.height,
      cal.cellWidth,
      cal.cellHeight
    );

    return {
      renderMode: this.renderMode,
      asciiEnabled: this.isAsciiEnabled(),
      matrixMode: this.isMatrixMode(),
      wireframeEnabled: this.renderMode === 'WIREFRAME',
      drawCalls: this.lastDrawCalls,
      triangles: this.lastTriangles,
      geometries: this.webgl.info.memory.geometries,
      textures: this.webgl.info.memory.textures,
      pixelRatio: pr,
      gridCols: grid.cols,
      gridRows: grid.rows,
      isSoftwareGl: this.isSoftwareGl,
      msaaSamples: this.msaaSamples,
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    const dom = this.webgl.domElement;
    dom.removeEventListener('webglcontextlost', this.onContextLostHandler);
    dom.removeEventListener('webglcontextrestored', this.onContextRestoredHandler);
    if (typeof window !== 'undefined') {
      window.removeEventListener(DIMENSIONAL_SLICE_EVENT, this.onDimensionalSliceHandler);
    }

    this.asciiBloomPass?.dispose();
    this.asciiFinalPass?.dispose();
    this.asciiComposer?.dispose();
    this.asciiComposerTarget?.dispose();
    this._asciiPostProcess?.dispose();

    this.legacyBloomPass.dispose();
    this.legacyFinalPass.dispose();
    this.legacyComposer.dispose();
    this.legacyComposerTarget.dispose();

    this.webgl.dispose();

    if (dom.parentElement) {
      dom.parentElement.removeChild(dom);
    }
  }
}
