import * as THREE from 'three';
import { GlyphAtlasGenerator } from './GlyphAtlasGenerator';
import { AuraPreset } from './EmissiveFxBuilder';
import { FOLIAGE_GLYPH_CHARS } from './asciiMath';

export interface GlyphParticleSystemOptions {
  atlas: GlyphAtlasGenerator;
  anchorPosition: THREE.Vector3;
  robeParticleCount?: number;
  hatSparkCount?: number;
  seed?: number;
}

export interface AtmosphericParticlesOptions {
  foliageAtlas?: GlyphAtlasGenerator;
  rainCount?: number;
  rainAreaRadius?: number;
  rainHeight?: number;
  sporeCount?: number;
  sporeAnchor?: THREE.Vector3;
  sporeRadius?: number;
  seed?: number;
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

const PARTICLE_VERT = /* glsl */ `
  attribute vec3 aOrbitCenter;
  attribute vec4 aParams;     // x: radius, y: speed, z: phase, w: heightSpan
  attribute float aSize;
  attribute float aGlyphIdx;
  attribute float aGroupTag;  // 0.0 = coat embers, 1.0 = hat brim flame trail
  attribute float aColorTier; // 0.0 = #ffe082 gold, 1.0 = #ff8f1f amber, 2.0 = #c83e0b ember

  uniform float uTime;
  uniform vec3 uAnchorOffset;
  uniform vec3 uMoveVelocity;
  uniform vec3 uGoldColor;
  uniform vec3 uAmberColor;
  uniform vec3 uEmberColor;

  varying vec2 vUv;
  varying float vGlyphIdx;
  varying float vAlpha;
  varying vec3 vColor;

  void main() {
    vUv = uv;
    vGlyphIdx = aGlyphIdx;

    float radius = aParams.x;
    float speed = aParams.y;
    float phase = aParams.z;
    float heightSpan = aParams.w;

    float cycle = fract(uTime * speed * 0.32 + phase * 0.1591549);
    float angle = phase + uTime * speed * (aGroupTag < 0.5 ? 0.95 : 1.35);

    float radialExpand = aGroupTag < 0.5
      ? radius * (0.78 + cycle * 0.28)
      : radius * (0.88 - cycle * 0.18);

    float speedXZ = length(uMoveVelocity.xz);
    float trailWeight = (0.042 + min(0.055, speedXZ * 0.0055)) * cycle * cycle;

    vec3 worldCenter = aOrbitCenter + uAnchorOffset;
    worldCenter.x += cos(angle) * radialExpand - uMoveVelocity.x * trailWeight;
    worldCenter.z += sin(angle) * radialExpand - uMoveVelocity.z * trailWeight;
    worldCenter.y += cycle * heightSpan * (1.0 - min(0.28, speedXZ * 0.025));

    float fadeIn = smoothstep(0.0, 0.18, cycle);
    float fadeOut = 1.0 - smoothstep(0.54, 1.0, cycle);
    float env = fadeIn * (fadeOut * fadeOut);
    float shimmer = 0.78 + 0.22 * sin(uTime * 6.8 + phase * 3.1);
    vAlpha = env * shimmer;

    // Color cools smoothly from gold core (#ffe082) -> amber (#ff8f1f) -> ember (#c83e0b) over particle life
    vec3 baseTier = aColorTier < 0.5
      ? uGoldColor
      : (aColorTier < 1.5 ? uAmberColor : uEmberColor);
    vec3 lifeCool = mix(uGoldColor, uEmberColor, smoothstep(0.15, 0.88, cycle));
    vColor = mix(baseTier, lifeCool, 0.62);

    vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 camUp    = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);

    float dynSize = aSize * smoothstep(0.0, 0.14, cycle) * (1.05 - cycle * 0.45);
    vec3 billboardPos = worldCenter
      + camRight * (position.x * dynSize)
      + camUp * (position.y * dynSize);

    gl_Position = projectionMatrix * viewMatrix * vec4(billboardPos, 1.0);
  }
`;

const PARTICLE_FRAG = /* glsl */ `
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
    if (uUseExternalDepth > 0.5) {
      vec2 screenUv = gl_FragCoord.xy / max(uCompositeResolution, vec2(1.0));
      float sceneDepth = texture2D(uSceneDepthTexture, screenUv).r;
      if (gl_FragCoord.z > sceneDepth + 0.00025) discard;
    }

    vec2 safeUv = mix(vec2(0.06), vec2(0.94), vUv);
    vec2 atlasUv = vec2((floor(vGlyphIdx) + safeUv.x) / max(uGlyphCount, 1.0), safeUv.y);
    float raw = texture2D(uGlyphAtlas, atlasUv).r;
    float mask = smoothstep(0.28, 0.56, raw);

    float alpha = mask * vAlpha;
    if (alpha < 0.04) discard;

    gl_FragColor = vec4(vColor, alpha);
  }
`;

const RAIN_VERT = /* glsl */ `
  attribute vec3 aRainOrigin;
  attribute vec4 aRainParams; // x: speed, y: phase, z: length, w: widthScale

  uniform float uTime;
  uniform float uRainHeight;
  uniform vec2 uRainSlant;
  uniform float uRainIntensity;

  varying vec2 vUv;
  varying float vAlpha;

  void main() {
    vUv = uv;

    if (uRainIntensity <= 0.005) {
      vAlpha = 0.0;
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    float speedScale = mix(1.45, 2.15, clamp(uRainIntensity * 0.5, 0.0, 1.0));
    float fall = fract(aRainParams.y + uTime * aRainParams.x * speedScale);
    float y = uRainHeight * (1.0 - fall);

    vec3 worldCenter = vec3(
      aRainOrigin.x + (uRainHeight - y) * uRainSlant.x,
      y,
      aRainOrigin.z + (uRainHeight - y) * uRainSlant.y
    );

    float camDist = length(cameraPosition - worldCenter);
    float nearFade = smoothstep(2.4, 5.2, camDist);
    float farFade = 1.0 - smoothstep(14.0, 24.0, camDist);

    // Ultra-thin 1-1.5px visual width rain fillet aligned to diagonal fall vector
    vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 streakDir = normalize(vec3(-uRainSlant.x, 1.0, -uRainSlant.y));
    float thinWorldW = min(0.022, camDist * 0.0020) * aRainParams.w;
    float streakLen = aRainParams.z * (0.58 + clamp(uRainIntensity, 0.0, 1.5) * 0.22);

    vec3 worldPos = worldCenter
      + camRight * (position.x * thinWorldW)
      + streakDir * (position.y * streakLen);

    float topFade = smoothstep(0.0, 0.14, fall);
    float botFade = 1.0 - smoothstep(0.84, 1.0, fall);
    float intensityAlpha = clamp(uRainIntensity / 0.35, 0.0, 1.0) * (0.14 + clamp(uRainIntensity, 0.0, 2.0) * 0.05);
    vAlpha = min(0.22, topFade * botFade * nearFade * farFade * intensityAlpha);

    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
  }
`;

const RAIN_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uSceneDepthTexture;
  uniform vec2 uCompositeResolution;
  uniform float uUseExternalDepth;

  varying vec2 vUv;
  varying float vAlpha;

  void main() {
    if (vAlpha < 0.005) discard;

    if (uUseExternalDepth > 0.5) {
      vec2 screenUv = gl_FragCoord.xy / max(uCompositeResolution, vec2(1.0));
      float sceneDepth = texture2D(uSceneDepthTexture, screenUv).r;
      if (gl_FragCoord.z > sceneDepth + 0.00025) discard;
    }

    // Smooth sub-pixel needle profile across X + tapered raindrop head/tail along Y
    float xDist = abs(vUv.x - 0.5) * 2.0;
    float radialNeedle = exp(-xDist * xDist * 5.2);
    float tailTaper = smoothstep(0.0, 0.22, vUv.y) * (1.0 - smoothstep(0.55, 1.0, vUv.y));
    float alpha = min(0.22, radialNeedle * tailTaper * vAlpha);
    if (alpha < 0.01) discard;

    // Cool silver-blue nocturnal rain streak (never blows out to thick white bars)
    gl_FragColor = vec4(0.46, 0.64, 0.82, alpha);
  }
`;

const SPORE_VERT = /* glsl */ `
  attribute vec3 aSporeOrigin;
  attribute vec4 aSporeParams; // x: driftRadius, y: speed, z: phase, w: size
  attribute float aSporeGlyph;

  uniform float uTime;

  varying vec2 vUv;
  varying float vGlyphIdx;
  varying float vAlpha;

  void main() {
    vUv = uv;
    vGlyphIdx = aSporeGlyph;

    float cycle = fract(uTime * aSporeParams.y * 0.14 + aSporeParams.z * 0.15915);
    float ang = aSporeParams.z + uTime * aSporeParams.y * 0.55;

    vec3 center = aSporeOrigin;
    center.x += cos(ang) * aSporeParams.x;
    center.z += sin(ang * 0.85) * aSporeParams.x;
    center.y += sin(uTime * aSporeParams.y * 0.9 + aSporeParams.z) * 0.45 + cycle * 1.4;

    float camDist = length(cameraPosition - center);
    float nearFade = smoothstep(3.6, 6.8, camDist);
    float fade = smoothstep(0.0, 0.25, cycle) * (1.0 - smoothstep(0.7, 1.0, cycle));
    float pulse = 0.65 + 0.35 * sin(uTime * 2.6 + aSporeParams.z * 2.3);
    vAlpha = fade * pulse * nearFade * 0.44;

    if (nearFade < 0.02) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    float maxWorldSz = min(aSporeParams.w * 0.72, camDist * 0.01);
    vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 camUp    = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    vec3 worldPos = center
      + camRight * (position.x * maxWorldSz * 1.15)
      + camUp * (position.y * maxWorldSz * 1.25);

    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
  }
`;

const SPORE_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uFoliageAtlas;
  uniform float uAtlasCount;
  uniform sampler2D uSceneDepthTexture;
  uniform vec2 uCompositeResolution;
  uniform float uUseExternalDepth;

  varying vec2 vUv;
  varying float vGlyphIdx;
  varying float vAlpha;

  void main() {
    if (uUseExternalDepth > 0.5) {
      vec2 screenUv = gl_FragCoord.xy / max(uCompositeResolution, vec2(1.0));
      float sceneDepth = texture2D(uSceneDepthTexture, screenUv).r;
      if (gl_FragCoord.z > sceneDepth + 0.00025) discard;
    }

    vec2 safeUv = mix(vec2(0.06), vec2(0.94), vUv);
    float u = (floor(vGlyphIdx) + safeUv.x) / max(uAtlasCount, 1.0);
    float rawInk = texture2D(uFoliageAtlas, vec2(u, safeUv.y)).r;
    float glyphMask = smoothstep(0.32, 0.56, rawInk);
    float alpha = glyphMask * vAlpha;
    if (alpha < 0.05) discard;

    // Subtle soft moonlit spirit spore specks near the pine tree
    vec3 col = vec3(0.44, 0.88, 0.96);
    gl_FragColor = vec4(col, alpha);
  }
`;

/**
 * Layer-2 Multi-Scale 3D Floating HDR Glyph Particle System (1 InstancedMesh draw call).
 * Renders crisp orbiting ASCII runes around the protagonist with exact Layer-1 depth occlusion.
 */
export class GlyphParticleSystem {
  public readonly mesh: THREE.InstancedMesh;

  private readonly geometry: THREE.PlaneGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly baseAnchor = new THREE.Vector3();
  private disposed = false;

  constructor(options: GlyphParticleSystemOptions) {
    this.baseAnchor.copy(options.anchorPosition);
    const robeCount = options.robeParticleCount ?? 140;
    const sparkCount = options.hatSparkCount ?? 42;
    const totalCount = robeCount + sparkCount;
    const rng = createSeededRng(options.seed ?? 9941);

    const preferredGlyphs = ['*', '#', '^', '+', '~'];
    const glyphIndices: number[] = [];
    for (const ch of preferredGlyphs) {
      const idx = options.atlas.ramp.indexOf(ch);
      if (idx > 0) glyphIndices.push(idx);
    }
    if (glyphIndices.length === 0) {
      glyphIndices.push(Math.min(2, Math.max(1, options.atlas.glyphCount - 1)));
    }

    this.geometry = new THREE.PlaneGeometry(1, 1);

    const orbitCenters = new Float32Array(totalCount * 3);
    const params = new Float32Array(totalCount * 4);
    const sizes = new Float32Array(totalCount);
    const glyphAttr = new Float32Array(totalCount);
    const groupTags = new Float32Array(totalCount);
    const colorTiers = new Float32Array(totalCount);

    const ax = options.anchorPosition.x;
    const ay = options.anchorPosition.y;
    const az = options.anchorPosition.z;

    for (let i = 0; i < robeCount; i++) {
      const tierRoll = rng();
      let size: number;
      let speed: number;
      let span: number;

      if (tierRoll < 0.45) {
        size = 0.09 + rng() * 0.04;
        speed = 0.72 + rng() * 0.42;
        span = 0.95 + rng() * 0.75;
      } else if (tierRoll < 0.82) {
        size = 0.135 + rng() * 0.05;
        speed = 0.52 + rng() * 0.34;
        span = 0.78 + rng() * 0.62;
      } else {
        size = 0.175 + rng() * 0.055;
        speed = 0.36 + rng() * 0.24;
        span = 0.65 + rng() * 0.55;
      }

      orbitCenters[i * 3 + 0] = ax;
      orbitCenters[i * 3 + 1] = ay + 0.16 + rng() * 0.58;
      orbitCenters[i * 3 + 2] = az;

      params[i * 4 + 0] = 0.38 + rng() * 0.46;
      params[i * 4 + 1] = speed;
      params[i * 4 + 2] = rng() * Math.PI * 2;
      params[i * 4 + 3] = span;

      sizes[i] = size;
      glyphAttr[i] = glyphIndices[Math.floor(rng() * glyphIndices.length)];
      groupTags[i] = 0.0;

      const cRoll = rng();
      colorTiers[i] = cRoll < 0.38 ? 0.0 : cRoll < 0.76 ? 1.0 : 2.0;
    }

    for (let j = 0; j < sparkCount; j++) {
      const i = robeCount + j;
      orbitCenters[i * 3 + 0] = ax;
      orbitCenters[i * 3 + 1] = ay + 2.48 + rng() * 0.14;
      orbitCenters[i * 3 + 2] = az;

      params[i * 4 + 0] = 0.48 + rng() * 0.16;
      params[i * 4 + 1] = 0.65 + rng() * 0.55;
      params[i * 4 + 2] = rng() * Math.PI * 2;
      params[i * 4 + 3] = 0.46 + rng() * 0.52;

      sizes[i] = j % 3 === 0 ? 0.10 + rng() * 0.04 : 0.14 + rng() * 0.055;
      glyphAttr[i] = glyphIndices[Math.floor(rng() * glyphIndices.length)];
      groupTags[i] = 1.0;
      colorTiers[i] = rng() < 0.55 ? 0.0 : 1.0;
    }

    this.geometry.setAttribute('aOrbitCenter', new THREE.InstancedBufferAttribute(orbitCenters, 3));
    this.geometry.setAttribute('aParams', new THREE.InstancedBufferAttribute(params, 4));
    this.geometry.setAttribute('aSize', new THREE.InstancedBufferAttribute(sizes, 1));
    this.geometry.setAttribute('aGlyphIdx', new THREE.InstancedBufferAttribute(glyphAttr, 1));
    this.geometry.setAttribute('aGroupTag', new THREE.InstancedBufferAttribute(groupTags, 1));
    this.geometry.setAttribute('aColorTier', new THREE.InstancedBufferAttribute(colorTiers, 1));

    this.material = new THREE.ShaderMaterial({
      vertexShader: PARTICLE_VERT,
      fragmentShader: PARTICLE_FRAG,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
      uniforms: {
        uTime: { value: 0 },
        uAnchorOffset: { value: new THREE.Vector3(0, 0, 0) },
        uMoveVelocity: { value: new THREE.Vector3(0, 0, 0) },
        uGlyphAtlas: { value: options.atlas.surfaceTexture },
        uGlyphCount: { value: options.atlas.glyphCount },
        uSceneDepthTexture: { value: null },
        uCompositeResolution: { value: new THREE.Vector2(1, 1) },
        uUseExternalDepth: { value: 0.0 },
        uGoldColor: { value: new THREE.Color(1.24, 0.94, 0.34) },
        uAmberColor: { value: new THREE.Color(1.16, 0.56, 0.12) },
        uEmberColor: { value: new THREE.Color(0.92, 0.28, 0.06) },
      },
    });
    this.material.userData.usesSceneDepthOcclusion = true;

    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, totalCount);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    this.mesh.userData.isAsciiOverlayLayer = true;
    this.mesh.userData.skipNormalPass = true;

    const identity = new THREE.Matrix4();
    for (let i = 0; i < totalCount; i++) {
      this.mesh.setMatrixAt(i, identity);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  public setAnchorPosition(x: number, y: number, z: number): void {
    (this.material.uniforms.uAnchorOffset.value as THREE.Vector3).set(
      x - this.baseAnchor.x,
      y - this.baseAnchor.y,
      z - this.baseAnchor.z
    );
  }

  public setMoveVelocity(vx: number, vy: number, vz: number): void {
    (this.material.uniforms.uMoveVelocity.value as THREE.Vector3).set(vx, vy, vz);
  }

  public setPureAsciiMode(_pure: boolean): void {
    // Layer-2 always draws crisp typographic characters directly with depth occlusion
  }

  public setAuraPreset(preset: AuraPreset): void {
    const gold = this.material.uniforms.uGoldColor.value as THREE.Color;
    const amber = this.material.uniforms.uAmberColor.value as THREE.Color;
    const ember = this.material.uniforms.uEmberColor.value as THREE.Color;
    if (preset === 'GOLDEN_FLAME') {
      gold.setRGB(1.24, 0.94, 0.34);
      amber.setRGB(1.16, 0.56, 0.12);
      ember.setRGB(0.92, 0.28, 0.06);
    } else {
      gold.setRGB(0.86, 1.18, 1.32);
      amber.setRGB(0.38, 0.92, 1.24);
      ember.setRGB(0.18, 0.54, 1.08);
    }
  }

  public setWireframe(wireframe: boolean): void {
    this.material.wireframe = wireframe;
  }

  public update(_dt: number, elapsedTime: number): void {
    if (this.disposed) return;
    this.material.uniforms.uTime.value = elapsedTime;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.geometry.dispose();
    this.material.dispose();
  }
}

/**
 * Layer-2 Character-Based Night Rain (`|`, `:`, `'`) + Floating Cyan Spores (`*`, `+`, `'`).
 * 2 InstancedMesh draw calls, zero solid polygons, exact 3D depth occlusion, live Rain Intensity control.
 */
export class AtmosphericParticlesSystem {
  public readonly group = new THREE.Group();

  private readonly ownsAtlas: boolean;
  private readonly foliageAtlas: GlyphAtlasGenerator;
  private readonly rainGeo: THREE.PlaneGeometry;
  private readonly rainMat: THREE.ShaderMaterial;
  private readonly rainMesh: THREE.InstancedMesh;
  private readonly maxRainCount: number;
  private readonly sporeGeo: THREE.PlaneGeometry;
  private readonly sporeMat: THREE.ShaderMaterial;
  private disposed = false;

  constructor(options: AtmosphericParticlesOptions = {}) {
    this.ownsAtlas = !options.foliageAtlas;
    this.foliageAtlas = options.foliageAtlas ?? GlyphAtlasGenerator.createFoliageGlyphAtlas(4);

    const rainCount = options.rainCount ?? 360;
    this.maxRainCount = rainCount;
    const rainRadius = options.rainAreaRadius ?? 17.5;
    const rainHeight = options.rainHeight ?? 15.0;
    const sporeCount = options.sporeCount ?? 52;
    const sporeAnchor = options.sporeAnchor ?? new THREE.Vector3(-6.4, 2.8, -0.4);
    const sporeRadius = options.sporeRadius ?? 3.6;
    const rng = createSeededRng(options.seed ?? 5219);

    this.rainGeo = new THREE.PlaneGeometry(1, 1);
    const rainOrigins = new Float32Array(rainCount * 3);
    const rainParams = new Float32Array(rainCount * 4);

    for (let i = 0; i < rainCount; i++) {
      const angle = rng() * Math.PI * 2;
      const r = Math.sqrt(rng()) * rainRadius;
      rainOrigins[i * 3 + 0] = Math.cos(angle) * r;
      rainOrigins[i * 3 + 1] = 0;
      rainOrigins[i * 3 + 2] = Math.sin(angle) * r;

      rainParams[i * 4 + 0] = 0.85 + rng() * 0.65;
      rainParams[i * 4 + 1] = rng();
      rainParams[i * 4 + 2] = 0.72 + rng() * 0.68;
      rainParams[i * 4 + 3] = 0.82 + rng() * 0.36;
    }

    this.rainGeo.setAttribute('aRainOrigin', new THREE.InstancedBufferAttribute(rainOrigins, 3));
    this.rainGeo.setAttribute('aRainParams', new THREE.InstancedBufferAttribute(rainParams, 4));

    this.rainMat = new THREE.ShaderMaterial({
      vertexShader: RAIN_VERT,
      fragmentShader: RAIN_FRAG,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      toneMapped: false,
      uniforms: {
        uTime: { value: 0 },
        uRainHeight: { value: rainHeight },
        uRainSlant: { value: new THREE.Vector2(-0.16, 0.06) },
        uRainIntensity: { value: 0.25 },
        uSceneDepthTexture: { value: null },
        uCompositeResolution: { value: new THREE.Vector2(1, 1) },
        uUseExternalDepth: { value: 0.0 },
      },
    });
    this.rainMat.userData.usesSceneDepthOcclusion = true;

    this.rainMesh = new THREE.InstancedMesh(this.rainGeo, this.rainMat, rainCount);
    this.rainMesh.frustumCulled = false;
    this.rainMesh.renderOrder = 3;
    this.rainMesh.userData.isAsciiOverlayLayer = true;
    this.rainMesh.userData.skipNormalPass = true;

    const identity = new THREE.Matrix4();
    for (let i = 0; i < rainCount; i++) {
      this.rainMesh.setMatrixAt(i, identity);
    }
    this.rainMesh.instanceMatrix.needsUpdate = true;
    this.rainMesh.count = Math.round(rainCount * 0.25);
    this.group.add(this.rainMesh);

    // 2. Floating cyan character spores (*, +, ') near the Hero Pine Tree
    const sporeGlyphPool = [6, 9, 11];
    this.sporeGeo = new THREE.PlaneGeometry(1, 1);
    const sporeOrigins = new Float32Array(sporeCount * 3);
    const sporeParams = new Float32Array(sporeCount * 4);
    const sporeGlyphs = new Float32Array(sporeCount);

    for (let i = 0; i < sporeCount; i++) {
      const a = rng() * Math.PI * 2;
      const r = Math.sqrt(rng()) * sporeRadius;
      sporeOrigins[i * 3 + 0] = sporeAnchor.x + Math.cos(a) * r;
      sporeOrigins[i * 3 + 1] = sporeAnchor.y + (rng() - 0.35) * 3.2;
      sporeOrigins[i * 3 + 2] = sporeAnchor.z + Math.sin(a) * r;

      sporeParams[i * 4 + 0] = 0.25 + rng() * 0.65;
      sporeParams[i * 4 + 1] = 0.32 + rng() * 0.45;
      sporeParams[i * 4 + 2] = rng() * Math.PI * 2;
      sporeParams[i * 4 + 3] = 0.09 + rng() * 0.13;
      sporeGlyphs[i] = sporeGlyphPool[Math.floor(rng() * sporeGlyphPool.length)];
    }

    this.sporeGeo.setAttribute('aSporeOrigin', new THREE.InstancedBufferAttribute(sporeOrigins, 3));
    this.sporeGeo.setAttribute('aSporeParams', new THREE.InstancedBufferAttribute(sporeParams, 4));
    this.sporeGeo.setAttribute('aSporeGlyph', new THREE.InstancedBufferAttribute(sporeGlyphs, 1));

    this.sporeMat = new THREE.ShaderMaterial({
      vertexShader: SPORE_VERT,
      fragmentShader: SPORE_FRAG,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
      uniforms: {
        uTime: { value: 0 },
        uFoliageAtlas: { value: this.foliageAtlas.screenTexture },
        uAtlasCount: { value: FOLIAGE_GLYPH_CHARS.length },
        uSceneDepthTexture: { value: null },
        uCompositeResolution: { value: new THREE.Vector2(1, 1) },
        uUseExternalDepth: { value: 0.0 },
      },
    });
    this.sporeMat.userData.usesSceneDepthOcclusion = true;

    const sporeMesh = new THREE.InstancedMesh(this.sporeGeo, this.sporeMat, sporeCount);
    sporeMesh.frustumCulled = false;
    sporeMesh.renderOrder = 3;
    sporeMesh.userData.isAsciiOverlayLayer = true;
    sporeMesh.userData.skipNormalPass = true;
    for (let i = 0; i < sporeCount; i++) {
      sporeMesh.setMatrixAt(i, identity);
    }
    sporeMesh.instanceMatrix.needsUpdate = true;
    this.group.add(sporeMesh);
  }

  public setRainIntensity(intensity: number): void {
    const clamped = Math.max(0, Math.min(2.0, intensity));
    if (clamped <= 0.005) {
      this.rainMat.uniforms.uRainIntensity.value = 0.0;
      this.rainMesh.visible = false;
      this.rainMesh.count = 0;
      return;
    }
    this.rainMat.uniforms.uRainIntensity.value = clamped;
    this.rainMesh.visible = true;
    this.rainMesh.count = Math.min(
      this.maxRainCount,
      Math.max(1, Math.round(this.maxRainCount * Math.min(1.0, clamped * 0.85)))
    );
  }

  public setWireframe(wireframe: boolean): void {
    this.rainMat.wireframe = wireframe;
    this.sporeMat.wireframe = wireframe;
  }

  public update(_dt: number, elapsedTime: number): void {
    if (this.disposed) return;
    this.rainMat.uniforms.uTime.value = elapsedTime;
    this.sporeMat.uniforms.uTime.value = elapsedTime;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.rainGeo.dispose();
    this.rainMat.dispose();
    this.sporeGeo.dispose();
    this.sporeMat.dispose();
    if (this.ownsAtlas) {
      this.foliageAtlas.dispose();
    }
    this.group.clear();
  }
}
