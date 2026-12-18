import * as THREE from 'three';
import { GlyphAtlasGenerator } from './GlyphAtlasGenerator';

export type SparkPalette = 'gold' | 'flame' | 'cyan' | 'violet' | 'crimson' | 'steel';

export interface DustAndSparksOptions {
  atlas?: GlyphAtlasGenerator;
  dustCount?: number;
  dustHalfExtent?: number;
  dustHeightSpan?: number;
  maxSparks?: number;
  groundHeightSampler?: (x: number, z: number) => number;
  seed?: number;
  maxAnisotropy?: number;
}

export interface ImpactSparkOptions {
  count?: number;
  palette?: SparkPalette;
  directionYaw?: number;
  spread?: number;
  speedMin?: number;
  speedMax?: number;
  upwardBias?: number;
  gravity?: number;
  drag?: number;
  lifeMin?: number;
  lifeMax?: number;
  sizeMin?: number;
  sizeMax?: number;
  bounce?: number;
}

const SPARK_PALETTE_COLORS: Record<
  SparkPalette,
  { core: [number, number, number]; ember: [number, number, number] }
> = {
  gold: {
    core: [1.55, 1.32, 0.72],
    ember: [1.22, 0.56, 0.14],
  },
  flame: {
    core: [1.55, 1.24, 0.62],
    ember: [1.28, 0.34, 0.10],
  },
  cyan: {
    core: [0.95, 1.52, 1.65],
    ember: [0.22, 0.84, 1.32],
  },
  violet: {
    core: [1.38, 1.02, 1.65],
    ember: [0.68, 0.24, 1.28],
  },
  crimson: {
    core: [1.58, 0.72, 0.52],
    ember: [1.12, 0.14, 0.18],
  },
  steel: {
    core: [1.52, 1.56, 1.65],
    ember: [0.85, 0.96, 1.22],
  },
};

const DUST_PARTICLE_GLYPHS = " .',*+";
const SPARK_PARTICLE_GLYPHS = " *+/\\'#";

function createSeededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Wraps a world coordinate into `[focus - halfExtent, focus + halfExtent]` so floating dust
 * motes stream infinitely around a moving player with zero popping or allocations.
 */
export function wrapCoordRelativeToFocus(
  coord: number,
  focus: number,
  halfExtent: number
): number {
  if (halfExtent <= 0) return focus;
  const span = halfExtent * 2;
  const offset = coord - focus + halfExtent;
  const wrapped = ((offset % span) + span) % span;
  return focus - halfExtent + wrapped;
}

export interface SparkStepInput {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  maxLife: number;
  gravity: number;
  drag: number;
  bounce: number;
  groundY: number;
  dt: number;
}

/**
 * Pure zero-allocation ballistic integrator for a single spark particle (used both at runtime
 * and in unit tests). Mutates `state` in place and returns `true` while alive.
 */
export function stepSparkStateInPlace(state: SparkStepInput): boolean {
  const dt = Math.max(0, Math.min(state.dt, 0.05));
  state.age += dt;
  if (state.age >= state.maxLife) {
    return false;
  }

  const damp = Math.exp(-state.drag * dt);
  state.vx *= damp;
  state.vz *= damp;
  state.vy = state.vy * damp - state.gravity * dt;

  state.x += state.vx * dt;
  state.y += state.vy * dt;
  state.z += state.vz * dt;

  const floorY = state.groundY + 0.04;
  if (state.y < floorY) {
    state.y = floorY;
    if (state.vy < 0) {
      state.vy = -state.vy * state.bounce;
      state.vx *= 0.78;
      state.vz *= 0.78;
    }
  }
  return true;
}

const DUST_VERT = /* glsl */ `
  attribute vec3 aDustBase;
  attribute vec4 aDustMeta; // x: speed, y: phase, z: size, w: glyphIdx

  uniform float uTime;
  uniform vec3 uFocusPos;
  uniform float uHalfExtent;
  uniform float uHeightSpan;
  uniform vec3 uWindOffset;

  varying vec2 vUv;
  varying float vGlyphIdx;
  varying float vAlpha;
  varying float vWarmMix;

  void main() {
    vUv = uv;
    vGlyphIdx = aDustMeta.w;

    float spd = aDustMeta.x;
    float ph = aDustMeta.y;
    float spanXZ = max(uHalfExtent * 2.0, 1.0);

    float driftX = sin(uTime * 0.24 * spd + ph) * 1.15 + uWindOffset.x;
    float driftZ = cos(uTime * 0.21 * spd + ph * 1.37) * 1.15 + uWindOffset.z;
    float driftY = uTime * (0.14 * spd) + sin(uTime * 0.55 * spd + ph * 0.9) * 0.28;

    float localX = mod(aDustBase.x + driftX - uFocusPos.x + uHalfExtent, spanXZ) - uHalfExtent;
    float localZ = mod(aDustBase.z + driftZ - uFocusPos.z + uHalfExtent, spanXZ) - uHalfExtent;
    float localY = mod(aDustBase.y + driftY, max(uHeightSpan, 1.0));

    vec3 worldCenter = vec3(
      uFocusPos.x + localX,
      uFocusPos.y + localY + 0.18,
      uFocusPos.z + localZ
    );

    float camDist = length(cameraPosition - worldCenter);
    float nearFade = smoothstep(2.1, 4.6, camDist);
    float edgeRatio = max(abs(localX), abs(localZ)) / max(uHalfExtent, 1.0);
    float edgeFade = 1.0 - smoothstep(0.68, 1.0, edgeRatio);
    float vertFade =
      smoothstep(0.0, 0.85, localY) *
      (1.0 - smoothstep(max(1.0, uHeightSpan - 1.35), uHeightSpan, localY));

    float twinkle = 0.42 + 0.58 * (0.5 + 0.5 * sin(uTime * (1.35 + spd * 0.6) + ph * 3.1));
    vAlpha = nearFade * edgeFade * vertFade * twinkle * 0.34;
    vWarmMix = 0.5 + 0.5 * sin(ph * 2.7 + uTime * 0.35);

    if (vAlpha < 0.012) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    float sz = min(aDustMeta.z, camDist * 0.011);

    vec3 worldPos = worldCenter
      + camRight * (position.x * sz)
      + camUp * (position.y * sz);

    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
  }
`;

const DUST_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uGlyphAtlas;
  uniform float uGlyphCount;
  uniform sampler2D uSceneDepthTexture;
  uniform vec2 uCompositeResolution;
  uniform float uUseExternalDepth;

  varying vec2 vUv;
  varying float vGlyphIdx;
  varying float vAlpha;
  varying float vWarmMix;

  void main() {
    if (vAlpha < 0.01) discard;

    if (uUseExternalDepth > 0.5) {
      vec2 screenUv = gl_FragCoord.xy / max(uCompositeResolution, vec2(1.0));
      float sceneDepth = texture2D(uSceneDepthTexture, screenUv).r;
      if (gl_FragCoord.z > sceneDepth + 0.00025) discard;
    }

    vec2 safeUv = mix(vec2(0.06), vec2(0.94), vUv);
    float idx = floor(clamp(vGlyphIdx, 1.0, max(uGlyphCount - 1.0, 1.0)));
    vec2 atlasUv = vec2((idx + safeUv.x) / max(uGlyphCount, 1.0), safeUv.y);
    float raw = texture2D(uGlyphAtlas, atlasUv).r;
    float mask = smoothstep(0.28, 0.58, raw);
    float alpha = mask * vAlpha;
    if (alpha < 0.03) discard;

    // Moonlit slate-cyan dust with subtle warm amber motes
    vec3 moonDust = vec3(0.46, 0.68, 0.84);
    vec3 lanternDust = vec3(0.92, 0.72, 0.42);
    vec3 col = mix(moonDust, lanternDust, vWarmMix * 0.45);
    gl_FragColor = vec4(col, alpha);
  }
`;

const SPARK_VERT = /* glsl */ `
  attribute vec4 aSparkPosStretch; // xyz: world position, w: velocity stretch factor
  attribute vec4 aSparkMeta;       // x: lifeNorm (0..1), y: size, z: glyphIdx, w: screenRollAngle
  attribute vec3 aSparkColor;      // RGB HDR color

  varying vec2 vUv;
  varying float vGlyphIdx;
  varying float vAlpha;
  varying vec3 vColor;

  void main() {
    vUv = uv;
    vGlyphIdx = aSparkMeta.z;

    float life = clamp(aSparkMeta.x, 0.0, 1.0);
    if (life >= 0.999) {
      vAlpha = 0.0;
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    float fadeIn = smoothstep(0.0, 0.08, life);
    float fadeOut = 1.0 - smoothstep(0.32, 1.0, life);
    vAlpha = fadeIn * fadeOut * 0.96;
    vColor = aSparkColor;

    vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);

    float angle = aSparkMeta.w;
    float c = cos(angle);
    float s = sin(angle);
    float sz = aSparkMeta.y * (1.05 - life * 0.52);
    float stretch = aSparkPosStretch.w;

    vec2 rotated = vec2(
      position.x * c - position.y * stretch * s,
      position.x * s + position.y * stretch * c
    );

    vec3 worldPos = aSparkPosStretch.xyz
      + camRight * (rotated.x * sz)
      + camUp * (rotated.y * sz);

    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
  }
`;

const SPARK_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uGlyphAtlas;
  uniform float uGlyphCount;
  uniform sampler2D uSceneDepthTexture;
  uniform vec2 uCompositeResolution;
  uniform float uUseExternalDepth;

  varying vec2 vUv;
  varying float vGlyphIdx;
  varying float vAlpha;
  varying vec3 vColor;

  void main() {
    if (vAlpha < 0.02) discard;

    if (uUseExternalDepth > 0.5) {
      vec2 screenUv = gl_FragCoord.xy / max(uCompositeResolution, vec2(1.0));
      float sceneDepth = texture2D(uSceneDepthTexture, screenUv).r;
      if (gl_FragCoord.z > sceneDepth + 0.00025) discard;
    }

    vec2 safeUv = mix(vec2(0.06), vec2(0.94), vUv);
    float idx = floor(clamp(vGlyphIdx, 1.0, max(uGlyphCount - 1.0, 1.0)));
    vec2 atlasUv = vec2((idx + safeUv.x) / max(uGlyphCount, 1.0), safeUv.y);
    float raw = texture2D(uGlyphAtlas, atlasUv).r;
    float mask = smoothstep(0.22, 0.54, raw);
    float alpha = mask * vAlpha;
    if (alpha < 0.04) discard;

    gl_FragColor = vec4(vColor, alpha);
  }
`;

/**
 * Layer-2 3D Floating Dust Motes + Pooled Ballistic Impact Sparks (2 InstancedMesh draw calls).
 * Integrates seamlessly with SURFACE_ASCII_3D, PURE_ASCII, and MATRIX post-processing passes via
 * `isAsciiOverlayLayer` + `usesSceneDepthOcclusion`, while maintaining zero per-frame allocations.
 */
export class DustAndSparksSystem {
  public readonly group = new THREE.Group();
  public readonly dustMesh: THREE.InstancedMesh;
  public readonly sparksMesh: THREE.InstancedMesh;

  private readonly ownsAtlas: boolean;
  private readonly atlas: GlyphAtlasGenerator;
  private readonly dustGeo: THREE.PlaneGeometry;
  private readonly dustMat: THREE.ShaderMaterial;
  private readonly sparksGeo: THREE.PlaneGeometry;
  private readonly sparksMat: THREE.ShaderMaterial;

  private readonly dustCount: number;
  private readonly dustHalfExtent: number;
  private readonly maxSparks: number;
  private readonly groundHeightSampler?: (x: number, z: number) => number;
  private readonly rng: () => number;

  // Flat typed pools (zero GC during emit/update)
  private readonly sparkX: Float32Array;
  private readonly sparkY: Float32Array;
  private readonly sparkZ: Float32Array;
  private readonly sparkVx: Float32Array;
  private readonly sparkVy: Float32Array;
  private readonly sparkVz: Float32Array;
  private readonly sparkAge: Float32Array;
  private readonly sparkMaxLife: Float32Array;
  private readonly sparkGravity: Float32Array;
  private readonly sparkDrag: Float32Array;
  private readonly sparkBounce: Float32Array;
  private readonly sparkSize: Float32Array;
  private readonly sparkGlyph: Float32Array;
  private readonly sparkCoreRgb: Float32Array;
  private readonly sparkEmberRgb: Float32Array;

  private readonly gpuPosStretch: Float32Array;
  private readonly gpuMeta: Float32Array;
  private readonly gpuColor: Float32Array;
  private readonly posStretchAttr: THREE.InstancedBufferAttribute;
  private readonly metaAttr: THREE.InstancedBufferAttribute;
  private readonly colorAttr: THREE.InstancedBufferAttribute;

  private readonly focusPos = new THREE.Vector3(0, 0, 0);
  private readonly windVelocity = new THREE.Vector3(0.45, 0, 0.22);
  private readonly sparkStepScratch: SparkStepInput = {
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    age: 0,
    maxLife: 0.5,
    gravity: 12,
    drag: 2.2,
    bounce: 0.35,
    groundY: 0,
    dt: 0.016,
  };

  private activeSparks = 0;
  private prevActiveSparks = 0;
  private overwriteCursor = 0;
  private dustEnabled = true;
  private disposed = false;

  constructor(options: DustAndSparksOptions = {}) {
    this.ownsAtlas = !options.atlas;
    this.atlas =
      options.atlas ??
      GlyphAtlasGenerator.createSurfaceStripAtlas(
        " .',*+/\\#",
        options.maxAnisotropy ?? 4,
        512,
        0.22,
        false
      );
    this.dustCount = Math.max(16, options.dustCount ?? 136);
    this.dustHalfExtent = Math.max(4, options.dustHalfExtent ?? 15.5);
    const dustHeightSpan = Math.max(2.5, options.dustHeightSpan ?? 6.8);
    this.maxSparks = Math.max(16, options.maxSparks ?? 180);
    this.groundHeightSampler = options.groundHeightSampler;
    this.rng = createSeededRng(options.seed ?? 8421);

    const dustIndices = this.resolveGlyphIndices(DUST_PARTICLE_GLYPHS.slice(1));
    const sparkIndices = this.resolveGlyphIndices(SPARK_PARTICLE_GLYPHS.slice(1));

    // --- 1. Floating Dust Motes ---
    this.dustGeo = new THREE.PlaneGeometry(1, 1);
    const dustBases = new Float32Array(this.dustCount * 3);
    const dustMeta = new Float32Array(this.dustCount * 4);
    for (let i = 0; i < this.dustCount; i++) {
      dustBases[i * 3 + 0] = (this.rng() * 2 - 1) * this.dustHalfExtent;
      dustBases[i * 3 + 1] = this.rng() * dustHeightSpan;
      dustBases[i * 3 + 2] = (this.rng() * 2 - 1) * this.dustHalfExtent;

      dustMeta[i * 4 + 0] = 0.55 + this.rng() * 0.95; // speed
      dustMeta[i * 4 + 1] = this.rng() * Math.PI * 2; // phase
      dustMeta[i * 4 + 2] = 0.055 + this.rng() * 0.075; // size
      dustMeta[i * 4 + 3] = dustIndices[i % dustIndices.length];
    }
    this.dustGeo.setAttribute('aDustBase', new THREE.InstancedBufferAttribute(dustBases, 3));
    this.dustGeo.setAttribute('aDustMeta', new THREE.InstancedBufferAttribute(dustMeta, 4));

    this.dustMat = new THREE.ShaderMaterial({
      vertexShader: DUST_VERT,
      fragmentShader: DUST_FRAG,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
      uniforms: {
        uTime: { value: 0 },
        uFocusPos: { value: this.focusPos },
        uHalfExtent: { value: this.dustHalfExtent },
        uHeightSpan: { value: dustHeightSpan },
        uWindOffset: { value: new THREE.Vector3(0, 0, 0) },
        uGlyphAtlas: { value: this.atlas.surfaceTexture },
        uGlyphCount: { value: this.atlas.glyphCount },
        uSceneDepthTexture: { value: null },
        uCompositeResolution: { value: new THREE.Vector2(1, 1) },
        uUseExternalDepth: { value: 0.0 },
      },
    });
    this.dustMat.userData.usesSceneDepthOcclusion = true;

    this.dustMesh = new THREE.InstancedMesh(this.dustGeo, this.dustMat, this.dustCount);
    this.dustMesh.frustumCulled = false;
    this.dustMesh.renderOrder = 3;
    this.dustMesh.userData.isAsciiOverlayLayer = true;
    this.dustMesh.userData.skipNormalPass = true;
    this.dustMesh.userData.skipWaterReflection = true;

    const identity = new THREE.Matrix4();
    for (let i = 0; i < this.dustCount; i++) {
      this.dustMesh.setMatrixAt(i, identity);
    }
    this.dustMesh.instanceMatrix.needsUpdate = true;
    this.group.add(this.dustMesh);

    // --- 2. Pooled Ballistic Impact Sparks ---
    this.sparkX = new Float32Array(this.maxSparks);
    this.sparkY = new Float32Array(this.maxSparks);
    this.sparkZ = new Float32Array(this.maxSparks);
    this.sparkVx = new Float32Array(this.maxSparks);
    this.sparkVy = new Float32Array(this.maxSparks);
    this.sparkVz = new Float32Array(this.maxSparks);
    this.sparkAge = new Float32Array(this.maxSparks);
    this.sparkMaxLife = new Float32Array(this.maxSparks);
    this.sparkGravity = new Float32Array(this.maxSparks);
    this.sparkDrag = new Float32Array(this.maxSparks);
    this.sparkBounce = new Float32Array(this.maxSparks);
    this.sparkSize = new Float32Array(this.maxSparks);
    this.sparkGlyph = new Float32Array(this.maxSparks);
    this.sparkCoreRgb = new Float32Array(this.maxSparks * 3);
    this.sparkEmberRgb = new Float32Array(this.maxSparks * 3);

    this.gpuPosStretch = new Float32Array(this.maxSparks * 4);
    this.gpuMeta = new Float32Array(this.maxSparks * 4);
    this.gpuColor = new Float32Array(this.maxSparks * 3);

    for (let i = 0; i < this.maxSparks; i++) {
      this.sparkGlyph[i] = sparkIndices[i % sparkIndices.length];
      this.gpuMeta[i * 4 + 0] = 1.0;
    }

    this.sparksGeo = new THREE.PlaneGeometry(1, 1);
    this.posStretchAttr = new THREE.InstancedBufferAttribute(this.gpuPosStretch, 4);
    this.posStretchAttr.setUsage(THREE.DynamicDrawUsage);
    this.metaAttr = new THREE.InstancedBufferAttribute(this.gpuMeta, 4);
    this.metaAttr.setUsage(THREE.DynamicDrawUsage);
    this.colorAttr = new THREE.InstancedBufferAttribute(this.gpuColor, 3);
    this.colorAttr.setUsage(THREE.DynamicDrawUsage);

    this.sparksGeo.setAttribute('aSparkPosStretch', this.posStretchAttr);
    this.sparksGeo.setAttribute('aSparkMeta', this.metaAttr);
    this.sparksGeo.setAttribute('aSparkColor', this.colorAttr);

    this.sparksMat = new THREE.ShaderMaterial({
      vertexShader: SPARK_VERT,
      fragmentShader: SPARK_FRAG,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
      uniforms: {
        uGlyphAtlas: { value: this.atlas.surfaceTexture },
        uGlyphCount: { value: this.atlas.glyphCount },
        uSceneDepthTexture: { value: null },
        uCompositeResolution: { value: new THREE.Vector2(1, 1) },
        uUseExternalDepth: { value: 0.0 },
      },
    });
    this.sparksMat.userData.usesSceneDepthOcclusion = true;

    this.sparksMesh = new THREE.InstancedMesh(this.sparksGeo, this.sparksMat, this.maxSparks);
    this.sparksMesh.frustumCulled = false;
    this.sparksMesh.renderOrder = 4;
    this.sparksMesh.count = 0;
    this.sparksMesh.userData.isAsciiOverlayLayer = true;
    this.sparksMesh.userData.skipNormalPass = true;
    this.sparksMesh.userData.skipWaterReflection = true;

    for (let i = 0; i < this.maxSparks; i++) {
      this.sparksMesh.setMatrixAt(i, identity);
    }
    this.sparksMesh.instanceMatrix.needsUpdate = true;
    this.group.add(this.sparksMesh);

    this.group.userData.skipWaterReflection = true;
  }

  private resolveGlyphIndices(chars: string): number[] {
    const out: number[] = [];
    for (let i = 0; i < chars.length; i++) {
      const idx = this.atlas.ramp.indexOf(chars[i]);
      if (idx > 0) out.push(idx);
    }
    if (out.length === 0) {
      const fallback = Math.max(1, this.atlas.glyphCount - 1);
      out.push(fallback);
    }
    return out;
  }

  public setFocusPosition(x: number, y: number, z: number): void {
    this.focusPos.set(x, y, z);
  }

  public setWindVelocity(vx: number, vz: number): void {
    this.windVelocity.set(vx, 0, vz);
  }

  public setDustVisible(visible: boolean): void {
    this.dustEnabled = visible;
    this.dustMesh.visible = visible;
  }

  public getActiveSparkCount(): number {
    return this.activeSparks;
  }

  public getDustCount(): number {
    return this.dustCount;
  }

  public setWireframe(wireframe: boolean): void {
    this.dustMat.wireframe = wireframe;
    this.sparksMat.wireframe = wireframe;
  }

  /**
   * Emits a burst of ballistic ASCII impact sparks from `(x, y, z)` using the pre-allocated pool.
   */
  public emitImpactSparks(
    x: number,
    y: number,
    z: number,
    options: ImpactSparkOptions = {}
  ): void {
    if (this.disposed) return;

    const count = Math.max(1, Math.min(this.maxSparks, Math.round(options.count ?? 14)));
    const palette = SPARK_PALETTE_COLORS[options.palette ?? 'flame'];
    const hasDir = typeof options.directionYaw === 'number';
    const baseYaw = options.directionYaw ?? 0;
    const spread = options.spread ?? (hasDir ? 1.15 : Math.PI);
    const speedMin = options.speedMin ?? 3.2;
    const speedMax = options.speedMax ?? 8.4;
    const upwardBias = options.upwardBias ?? 2.8;
    const gravity = options.gravity ?? 14.5;
    const drag = options.drag ?? 2.4;
    const lifeMin = options.lifeMin ?? 0.22;
    const lifeMax = options.lifeMax ?? 0.56;
    const sizeMin = options.sizeMin ?? 0.08;
    const sizeMax = options.sizeMax ?? 0.17;
    const bounce = options.bounce ?? 0.36;

    for (let i = 0; i < count; i++) {
      let slot: number;
      if (this.activeSparks < this.maxSparks) {
        slot = this.activeSparks++;
      } else {
        slot = this.overwriteCursor;
        this.overwriteCursor = (this.overwriteCursor + 1) % this.maxSparks;
      }

      const yaw = hasDir
        ? baseYaw + (this.rng() * 2 - 1) * spread
        : this.rng() * Math.PI * 2;
      const speed = speedMin + this.rng() * (speedMax - speedMin);
      const lift = upwardBias * (0.45 + this.rng() * 0.95);

      this.sparkX[slot] = x + (this.rng() - 0.5) * 0.22;
      this.sparkY[slot] = y + (this.rng() - 0.5) * 0.18;
      this.sparkZ[slot] = z + (this.rng() - 0.5) * 0.22;
      this.sparkVx[slot] = Math.sin(yaw) * speed;
      this.sparkVy[slot] = lift + (this.rng() - 0.25) * speed * 0.42;
      this.sparkVz[slot] = Math.cos(yaw) * speed;
      this.sparkAge[slot] = 0;
      this.sparkMaxLife[slot] = lifeMin + this.rng() * (lifeMax - lifeMin);
      this.sparkGravity[slot] = gravity;
      this.sparkDrag[slot] = drag;
      this.sparkBounce[slot] = bounce;
      this.sparkSize[slot] = sizeMin + this.rng() * (sizeMax - sizeMin);

      const cBase = slot * 3;
      this.sparkCoreRgb[cBase + 0] = palette.core[0];
      this.sparkCoreRgb[cBase + 1] = palette.core[1];
      this.sparkCoreRgb[cBase + 2] = palette.core[2];
      this.sparkEmberRgb[cBase + 0] = palette.ember[0];
      this.sparkEmberRgb[cBase + 1] = palette.ember[1];
      this.sparkEmberRgb[cBase + 2] = palette.ember[2];
    }

    this.syncSparkGpuAttributes(true);
  }

  public update(dt: number, elapsedTime: number): void {
    if (this.disposed) return;

    const safeDt = Math.max(0.0, Math.min(dt, 0.05));
    if (this.dustEnabled) {
      this.dustMat.uniforms.uTime.value = elapsedTime;
      const windOff = this.dustMat.uniforms.uWindOffset.value as THREE.Vector3;
      windOff.x += this.windVelocity.x * safeDt * 0.55;
      windOff.z += this.windVelocity.z * safeDt * 0.55;
    }

    let i = 0;
    while (i < this.activeSparks) {
      this.sparkStepScratch.x = this.sparkX[i];
      this.sparkStepScratch.y = this.sparkY[i];
      this.sparkStepScratch.z = this.sparkZ[i];
      this.sparkStepScratch.vx = this.sparkVx[i];
      this.sparkStepScratch.vy = this.sparkVy[i];
      this.sparkStepScratch.vz = this.sparkVz[i];
      this.sparkStepScratch.age = this.sparkAge[i];
      this.sparkStepScratch.maxLife = this.sparkMaxLife[i];
      this.sparkStepScratch.gravity = this.sparkGravity[i];
      this.sparkStepScratch.drag = this.sparkDrag[i];
      this.sparkStepScratch.bounce = this.sparkBounce[i];
      this.sparkStepScratch.groundY = this.groundHeightSampler
        ? this.groundHeightSampler(this.sparkX[i], this.sparkZ[i])
        : 0;
      this.sparkStepScratch.dt = safeDt;

      const alive = stepSparkStateInPlace(this.sparkStepScratch);
      if (!alive) {
        const last = this.activeSparks - 1;
        if (i !== last) {
          this.copySparkSlot(last, i);
        }
        this.activeSparks = last;
        continue;
      }

      this.sparkX[i] = this.sparkStepScratch.x;
      this.sparkY[i] = this.sparkStepScratch.y;
      this.sparkZ[i] = this.sparkStepScratch.z;
      this.sparkVx[i] = this.sparkStepScratch.vx;
      this.sparkVy[i] = this.sparkStepScratch.vy;
      this.sparkVz[i] = this.sparkStepScratch.vz;
      this.sparkAge[i] = this.sparkStepScratch.age;
      i++;
    }

    if (this.activeSparks > 0 || this.prevActiveSparks > 0) {
      this.syncSparkGpuAttributes(false);
    }
    this.prevActiveSparks = this.activeSparks;
  }

  private copySparkSlot(src: number, dst: number): void {
    this.sparkX[dst] = this.sparkX[src];
    this.sparkY[dst] = this.sparkY[src];
    this.sparkZ[dst] = this.sparkZ[src];
    this.sparkVx[dst] = this.sparkVx[src];
    this.sparkVy[dst] = this.sparkVy[src];
    this.sparkVz[dst] = this.sparkVz[src];
    this.sparkAge[dst] = this.sparkAge[src];
    this.sparkMaxLife[dst] = this.sparkMaxLife[src];
    this.sparkGravity[dst] = this.sparkGravity[src];
    this.sparkDrag[dst] = this.sparkDrag[src];
    this.sparkBounce[dst] = this.sparkBounce[src];
    this.sparkSize[dst] = this.sparkSize[src];
    this.sparkGlyph[dst] = this.sparkGlyph[src];

    const s3 = src * 3;
    const d3 = dst * 3;
    this.sparkCoreRgb[d3 + 0] = this.sparkCoreRgb[s3 + 0];
    this.sparkCoreRgb[d3 + 1] = this.sparkCoreRgb[s3 + 1];
    this.sparkCoreRgb[d3 + 2] = this.sparkCoreRgb[s3 + 2];
    this.sparkEmberRgb[d3 + 0] = this.sparkEmberRgb[s3 + 0];
    this.sparkEmberRgb[d3 + 1] = this.sparkEmberRgb[s3 + 1];
    this.sparkEmberRgb[d3 + 2] = this.sparkEmberRgb[s3 + 2];
  }

  private syncSparkGpuAttributes(force: boolean): void {
    for (let i = 0; i < this.activeSparks; i++) {
      const lifeNorm = Math.min(1, this.sparkAge[i] / Math.max(0.001, this.sparkMaxLife[i]));
      const vx = this.sparkVx[i];
      const vy = this.sparkVy[i];
      const vz = this.sparkVz[i];
      const speed = Math.hypot(vx, vy, vz);
      const stretch = 1.0 + Math.min(1.45, speed * 0.14);
      const roll = Math.atan2(vx + vz * 0.4, vy + 0.001);

      const i4 = i * 4;
      this.gpuPosStretch[i4 + 0] = this.sparkX[i];
      this.gpuPosStretch[i4 + 1] = this.sparkY[i];
      this.gpuPosStretch[i4 + 2] = this.sparkZ[i];
      this.gpuPosStretch[i4 + 3] = stretch;

      this.gpuMeta[i4 + 0] = lifeNorm;
      this.gpuMeta[i4 + 1] = this.sparkSize[i];
      this.gpuMeta[i4 + 2] = this.sparkGlyph[i];
      this.gpuMeta[i4 + 3] = roll;

      const i3 = i * 3;
      const coolT = Math.min(1, lifeNorm * 1.25);
      this.gpuColor[i3 + 0] =
        this.sparkCoreRgb[i3 + 0] + (this.sparkEmberRgb[i3 + 0] - this.sparkCoreRgb[i3 + 0]) * coolT;
      this.gpuColor[i3 + 1] =
        this.sparkCoreRgb[i3 + 1] + (this.sparkEmberRgb[i3 + 1] - this.sparkCoreRgb[i3 + 1]) * coolT;
      this.gpuColor[i3 + 2] =
        this.sparkCoreRgb[i3 + 2] + (this.sparkEmberRgb[i3 + 2] - this.sparkCoreRgb[i3 + 2]) * coolT;
    }

    this.sparksMesh.count = this.activeSparks;
    if (this.activeSparks > 0 || force) {
      this.posStretchAttr.needsUpdate = true;
      this.metaAttr.needsUpdate = true;
      this.colorAttr.needsUpdate = true;
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.dustGeo.dispose();
    this.dustMat.dispose();
    this.sparksGeo.dispose();
    this.sparksMat.dispose();
    if (this.ownsAtlas) {
      this.atlas.dispose();
    }
    this.group.clear();
  }
}
