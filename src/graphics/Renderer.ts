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
  DEFAULT_BLOOM_CONFIG,
  computeAsciiGridDimensions,
  computeChromaticPulseEnvelope,
  computeGlitchPulseEnvelope,
} from './asciiMath';

export type { BloomConfig };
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
}

export const DEFAULT_FINAL_GRADE_CONFIG: FinalGradeConfig = {
  vignetteIntensity: 0.16,
  grainIntensity: 0.018,
  exposure: 1.08,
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

/**
 * Post-ASCII Final Output Shader:
 * Preserves razor-sharp Micro-ASCII strokes & Layer-2 3D characters with exact #030508
 * (or #000402 Matrix) dark void, smoothly compresses post-ASCII bloomed HDR highlights,
 * and applies subtle edge vignette.
 */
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

    varying vec2 vUv;

    vec3 softHdrShoulder(vec3 x) {
      float peak = max(x.r, max(x.g, x.b));
      float knee = 0.76;
      if (peak <= knee) return x;
      float over = peak - knee;
      float compressedPeak = knee + (over / (1.0 + over * 1.15)) * 0.24;
      vec3 huePreserved = x * (compressedPeak / max(peak, 1e-4));
      return mix(huePreserved, vec3(compressedPeak), smoothstep(1.5, 3.2, peak) * 0.22);
    }

    void main() {
      vec2 centered = vUv - 0.5;
      vec3 rawSample;
      if (uChromaticAberration > 0.0001) {
        vec2 offset = centered * uChromaticAberration;
        float r = texture2D(tDiffuse, clamp(vUv + offset, 0.0, 1.0)).r;
        float g = texture2D(tDiffuse, vUv).g;
        float b = texture2D(tDiffuse, clamp(vUv - offset, 0.0, 1.0)).b;
        rawSample = vec3(r, g, b);
      } else {
        rawSample = texture2D(tDiffuse, vUv).rgb;
      }

      vec3 linearHdr = max(rawSample * uExposure, vec3(0.0));
      vec3 mapped = softHdrShoulder(linearHdr);
      vec3 srgb = pow(clamp(mapped, 0.0, 1.0), vec3(1.0 / 2.2));

      vec3 voidBg = mix(uBackgroundSrgb, uMatrixBgSrgb, uMatrixMix);

      float dist = length(centered * vec2(1.08, 1.0));
      float vig = smoothstep(0.48, 0.99, dist) * uVignetteIntensity;
      srgb = mix(srgb, voidBg, clamp(vig, 0.0, 0.72));

      // Subtle monochrome Grainrad film grain over illuminated areas post-tonemap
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
 *   -> Unified Color/Matrix/Glitch/Scanlines/Grain -> Selective Post-ASCII Bloom -> Crisp sRGB output.
 * - MATRIX: Same 100% character pipeline with unified neon-green phosphor + digital void rain + glitch burst.
 * - RAW_3D: Direct un-filtered 3D lighting & material inspection input.
 * - LEGACY_SURFACE: Legacy surface-projected 3D ASCII + bloom comparison mode.
 * - WIREFRAME: Direct wireframe geometry inspection mode.
 */
export class Renderer {
  public readonly webgl: THREE.WebGLRenderer;
  public readonly asciiPostProcess: AsciiPostProcess;
  public readonly isSoftwareGl: boolean;
  public readonly msaaSamples: number;

  private readonly asciiComposerTarget: THREE.WebGLRenderTarget;
  private readonly asciiComposer: EffectComposer;
  private readonly asciiScenePass: AsciiScenePass;
  private readonly asciiBloomPass: UnrealBloomPass;
  private readonly asciiFinalPass: ShaderPass;

  private readonly legacyComposerTarget: THREE.WebGLRenderTarget;
  private readonly legacyComposer: EffectComposer;
  private readonly legacyRenderPass: RenderPass;
  private readonly legacyBloomPass: UnrealBloomPass;
  private readonly legacyFinalPass: ShaderPass;

  private readonly backgroundHex: number;

  private renderMode: RenderMode = 'SURFACE_ASCII_3D';
  private lastNonMatrixMode: RenderMode = 'SURFACE_ASCII_3D';
  private bloomConfig: BloomConfig = { ...DEFAULT_BLOOM_CONFIG };
  private gradeConfig: FinalGradeConfig = { ...DEFAULT_FINAL_GRADE_CONFIG };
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
  private lastRenderTime = 0;

  private readonly onContextLostHandler: (e: Event) => void;
  private readonly onContextRestoredHandler: () => void;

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
    const supportsHalfFloatRT =
      isWebGL2 && Boolean(gl.getExtension('EXT_color_buffer_float'));

    const maxSamples = isWebGL2
      ? Number((gl as WebGL2RenderingContext).getParameter((gl as WebGL2RenderingContext).MAX_SAMPLES) || 0)
      : 0;
    this.msaaSamples = !this.isSoftwareGl && isWebGL2 ? Math.min(4, maxSamples) : 0;

    const targetW = Math.max(1, Math.floor(this.width * pixelRatio));
    const targetH = Math.max(1, Math.floor(this.height * pixelRatio));

    this.asciiPostProcess = new AsciiPostProcess({
      width: this.width,
      height: this.height,
      pixelRatio,
      backgroundHex: 0x030508,
      useHalfFloat: supportsHalfFloatRT,
      isSoftwareGl: this.isSoftwareGl,
    });

    this.asciiComposerTarget = new THREE.WebGLRenderTarget(targetW, targetH, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: supportsHalfFloatRT ? THREE.HalfFloatType : THREE.UnsignedByteType,
      depthBuffer: false,
      stencilBuffer: false,
    });

    const dummyScene = new THREE.Scene();
    const dummyCamera = new THREE.PerspectiveCamera();

    this.asciiComposer = new EffectComposer(this.webgl, this.asciiComposerTarget);
    this.asciiComposer.setPixelRatio(pixelRatio);
    this.asciiComposer.setSize(this.width, this.height);

    this.asciiScenePass = new AsciiScenePass(this.asciiPostProcess, dummyScene, dummyCamera);

    const bloomRes = new THREE.Vector2(
      Math.max(1, Math.floor(this.width * 0.5)),
      Math.max(1, Math.floor(this.height * 0.5))
    );
    const selectiveThreshold = Math.max(0.88, this.bloomConfig.threshold);
    this.asciiBloomPass = new UnrealBloomPass(
      bloomRes,
      this.bloomConfig.strength,
      this.bloomConfig.radius,
      selectiveThreshold
    );

    this.asciiFinalPass = new ShaderPass(FinalAsciiOutputShader);

    this.asciiComposer.addPass(this.asciiScenePass);
    this.asciiComposer.addPass(this.asciiBloomPass);
    this.asciiComposer.addPass(this.asciiFinalPass);

    this.legacyComposerTarget = new THREE.WebGLRenderTarget(targetW, targetH, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: supportsHalfFloatRT ? THREE.HalfFloatType : THREE.UnsignedByteType,
      samples: this.msaaSamples,
      depthBuffer: true,
      stencilBuffer: false,
    });

    this.legacyComposer = new EffectComposer(this.webgl, this.legacyComposerTarget);
    this.legacyComposer.setPixelRatio(pixelRatio);
    this.legacyComposer.setSize(this.width, this.height);

    this.legacyRenderPass = new RenderPass(dummyScene, dummyCamera);
    this.legacyBloomPass = new UnrealBloomPass(
      bloomRes.clone(),
      this.bloomConfig.strength,
      this.bloomConfig.radius,
      selectiveThreshold
    );
    this.legacyFinalPass = new ShaderPass(FinalAsciiOutputShader);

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

    dom.addEventListener('webglcontextlost', this.onContextLostHandler);
    dom.addEventListener('webglcontextrestored', this.onContextRestoredHandler);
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

    if (prevWasMatrix !== nextIsMatrix) {
      if (this.isSoftwareGl) {
        this.matrixCurrent = this.matrixTarget;
        this.asciiPostProcess.setMatrixMix(this.matrixCurrent);
        this.asciiFinalPass.uniforms.uMatrixMix.value = this.matrixCurrent;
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
    this.asciiPostProcess.setGlitchIntensity(peak);
  }

  public triggerChromaticPulse(strength = 0.012, duration = 0.30): void {
    this.chromaticPulseStrength = Math.max(0.0, Math.min(0.035, strength));
    this.chromaticPulseDuration = Math.max(0.08, duration);
    this.chromaticPulseTimer = 0.0;
    this.asciiFinalPass.uniforms.uChromaticAberration.value = this.chromaticPulseStrength;
    this.legacyFinalPass.uniforms.uChromaticAberration.value = this.chromaticPulseStrength;
  }

  public setManualGlitchIntensity(intensity: number): void {
    this.manualGlitchBase = Math.max(0, Math.min(1, intensity));
    if (this.glitchPulseTimer < 0) {
      this.asciiPostProcess.setGlitchIntensity(this.manualGlitchBase);
    }
  }

  public getManualGlitchIntensity(): number {
    return this.manualGlitchBase;
  }

  public setCharset(charset: AsciiCharsetId): void {
    this.asciiPostProcess.updateCalibration({ charset });
  }

  public setColorMode(colorMode: AsciiColorMode): void {
    this.asciiPostProcess.updateCalibration({ colorMode });
    if (colorMode === 'matrix') {
      if (this.renderMode !== 'MATRIX') {
        this.setRenderMode('MATRIX');
      }
    } else if (this.renderMode === 'MATRIX') {
      this.setRenderMode(this.lastNonMatrixMode);
    }
  }

  public setRenderScale(renderScale: number): void {
    this.asciiPostProcess.updateCalibration({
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
    this.asciiBloomPass.threshold = safeThreshold;
    this.asciiBloomPass.strength = this.bloomConfig.strength;
    this.asciiBloomPass.radius = this.bloomConfig.radius;

    this.legacyBloomPass.threshold = safeThreshold;
    this.legacyBloomPass.strength = this.bloomConfig.strength;
    this.legacyBloomPass.radius = this.bloomConfig.radius;
  }

  public getFinalGradeConfig(): FinalGradeConfig {
    return { ...this.gradeConfig };
  }

  public updateFinalGradeConfig(partial: Partial<FinalGradeConfig>): void {
    this.gradeConfig = { ...this.gradeConfig, ...partial };
    this.asciiFinalPass.uniforms.uVignetteIntensity.value = this.gradeConfig.vignetteIntensity;
    this.asciiFinalPass.uniforms.uExposure.value = this.gradeConfig.exposure;
    this.asciiFinalPass.uniforms.uGrainIntensity.value = this.gradeConfig.grainIntensity;
    this.legacyFinalPass.uniforms.uVignetteIntensity.value = this.gradeConfig.vignetteIntensity;
    this.legacyFinalPass.uniforms.uExposure.value = this.gradeConfig.exposure;
    this.legacyFinalPass.uniforms.uGrainIntensity.value = this.gradeConfig.grainIntensity;
    if (typeof partial.grainIntensity === 'number') {
      this.asciiPostProcess.updateCalibration({ grainIntensity: partial.grainIntensity });
    }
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
    return this.renderMode === 'MATRIX' || this.asciiPostProcess.getCalibration().colorMode === 'matrix';
  }

  public isWireframeEnabled(): boolean {
    return this.renderMode === 'WIREFRAME';
  }

  public updateCalibration(partial: Partial<AsciiCalibrationConfig>): void {
    this.asciiPostProcess.updateCalibration(partial);
  }

  public getCalibration(): AsciiCalibrationConfig {
    return this.asciiPostProcess.getCalibration();
  }

  public setZoomCellScale(scale: number): void {
    this.asciiPostProcess.setZoomCellScale(scale);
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

    this.asciiComposer.setPixelRatio(pixelRatio);
    this.asciiComposer.setSize(safeW, safeH);
    this.legacyComposer.setPixelRatio(pixelRatio);
    this.legacyComposer.setSize(safeW, safeH);

    const bw = Math.max(1, Math.floor(safeW * 0.5));
    const bh = Math.max(1, Math.floor(safeH * 0.5));
    this.asciiBloomPass.resolution.set(bw, bh);
    this.legacyBloomPass.resolution.set(bw, bh);

    this.asciiPostProcess.setSize(safeW, safeH, pixelRatio);
  }

  private updateEffectTransitions(elapsedTime: number): void {
    const dt = Math.max(0.001, Math.min(0.05, elapsedTime - this.lastRenderTime));
    this.lastRenderTime = elapsedTime;

    const effectiveTarget =
      this.renderMode === 'MATRIX' || this.asciiPostProcess.getCalibration().colorMode === 'matrix'
        ? 1.0
        : this.matrixTarget;

    const mixAlpha = this.isSoftwareGl ? 1.0 : 1.0 - Math.exp(-9.0 * dt);
    this.matrixCurrent += (effectiveTarget - this.matrixCurrent) * mixAlpha;
    if (Math.abs(effectiveTarget - this.matrixCurrent) < 0.003) {
      this.matrixCurrent = effectiveTarget;
    }
    this.asciiPostProcess.setMatrixMix(this.matrixCurrent);
    this.asciiFinalPass.uniforms.uMatrixMix.value = this.matrixCurrent;

    let pulseLevel = 0.0;
    if (this.glitchPulseTimer >= 0) {
      this.glitchPulseTimer += dt;
      pulseLevel = computeGlitchPulseEnvelope(this.glitchPulseTimer, this.glitchPulseDuration);
      if (this.glitchPulseTimer >= this.glitchPulseDuration) {
        this.glitchPulseTimer = -1;
        pulseLevel = 0.0;
      }
    }
    this.asciiPostProcess.setGlitchIntensity(Math.max(this.manualGlitchBase, pulseLevel));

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
    this.asciiFinalPass.uniforms.uChromaticAberration.value = chroma;
    this.legacyFinalPass.uniforms.uChromaticAberration.value = chroma;
  }

  public render(scene: THREE.Scene, camera: THREE.Camera, elapsedTime: number): void {
    if (this.contextLost || this.disposed) return;

    this.updateEffectTransitions(elapsedTime);
    this.asciiFinalPass.uniforms.uTime.value = elapsedTime;
    this.legacyFinalPass.uniforms.uTime.value = elapsedTime;

    if (this.renderMode === 'PURE_ASCII' || this.renderMode === 'MATRIX') {
      this.asciiScenePass.scene = scene;
      this.asciiScenePass.camera = camera;
      this.asciiScenePass.elapsedTime = elapsedTime;

      this.asciiBloomPass.enabled = this.bloomConfig.strength > 0.005;
      this.asciiComposer.render();

      this.lastDrawCalls = this.asciiScenePass.lastDrawCalls;
      this.lastTriangles = this.asciiScenePass.lastTriangles;
      return;
    }

    if (this.renderMode === 'SURFACE_ASCII_3D' || this.renderMode === 'LEGACY_SURFACE') {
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
    const cal = this.asciiPostProcess.getCalibration();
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

    this.asciiBloomPass.dispose();
    this.asciiFinalPass.dispose();
    this.asciiComposer.dispose();
    this.asciiComposerTarget.dispose();

    this.legacyBloomPass.dispose();
    this.legacyFinalPass.dispose();
    this.legacyComposer.dispose();
    this.legacyComposerTarget.dispose();

    this.asciiPostProcess.dispose();
    this.webgl.dispose();

    if (dom.parentElement) {
      dom.parentElement.removeChild(dom);
    }
  }
}
