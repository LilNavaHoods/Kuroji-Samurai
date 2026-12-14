import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';

export interface ReflectiveWaterOptions {
  radius?: number;
  position?: THREE.Vector3;
  fogColor?: number;
  fogDensity?: number;
  isSoftwareGl?: boolean;
}

const DARK_WATER_REFLECTOR_SHADER = {
  uniforms: {
    color: { value: new THREE.Color(0x040b12) },
    tDiffuse: { value: null as THREE.Texture | null },
    textureMatrix: { value: new THREE.Matrix4() },
    uTime: { value: 0 },
    uFogColor: { value: new THREE.Color(0x060e18) },
    uFogDensity: { value: 0.022 },
  },
  vertexShader: /* glsl */ `
    uniform mat4 textureMatrix;
    varying vec4 vUvReflect;
    varying vec2 vLocalUv;
    varying vec3 vWorldPos;
    varying float vViewDist;

    void main() {
      vLocalUv = uv;
      vUvReflect = textureMatrix * vec4(position, 1.0);
      vec4 worldPos = modelMatrix * vec4(position, 1.0);
      vWorldPos = worldPos.xyz;
      vViewDist = length(cameraPosition - worldPos.xyz);
      gl_Position = projectionMatrix * viewMatrix * worldPos;
    }
  `,
  fragmentShader: /* glsl */ `
    precision highp float;

    uniform vec3 color;
    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform vec3 uFogColor;
    uniform float uFogDensity;

    varying vec4 vUvReflect;
    varying vec2 vLocalUv;
    varying vec3 vWorldPos;
    varying float vViewDist;

    float hash21(vec2 p) {
      p = fract(p * vec2(127.1, 311.7));
      p += dot(p, p + 34.43);
      return fract(p.x * p.y);
    }

    vec2 hash22(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.xx + p3.yz) * p3.zy);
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

    // Evaluates one tiled layer of expanding concentric raindrop rings, returning
    // (dx, dy, ringSpecularStrength)
    vec3 evalRainRingLayer(vec2 worldXZ, float scale, float speed, float seedOffset) {
      vec2 gv = worldXZ * scale;
      vec2 cell = floor(gv);
      vec2 local = fract(gv);

      vec2 rnd = hash22(cell + seedOffset);
      float life = fract(uTime * speed + rnd.x * 7.31 + rnd.y * 3.17);
      vec2 dropCenter = vec2(0.24, 0.24) + rnd * 0.52;
      vec2 delta = local - dropCenter;
      float d = length(delta);

      float ringRadius = life * 0.44;
      float ringWidth = 0.018 + life * 0.012;
      float ringDist = d - ringRadius;

      // Crisp delicate expanding crest + fine secondary concentric echo
      float wave1 = exp(-(ringDist * ringDist) / (ringWidth * ringWidth));
      float ringDist2 = d - max(0.0, ringRadius - 0.075);
      float wave2 = exp(-(ringDist2 * ringDist2) / (ringWidth * ringWidth * 0.55)) * 0.36 * smoothstep(0.2, 0.45, life);

      // Only spawn active ripples on ~55% of cells at a time so water stays serene and readable
      float activeMask = step(0.42, hash21(cell + seedOffset * 1.9));
      float fade = smoothstep(0.0, 0.06, life) * pow(1.0 - life, 1.85) * activeMask;
      float strength = (wave1 + wave2) * fade;
      vec2 dir = delta / max(d, 0.001);
      float slope = -sin(clamp(ringDist / max(ringWidth, 0.001), -1.5, 1.5) * 2.1) * strength;

      return vec3(dir * slope, strength);
    }

    void main() {
      // 1. Organic noisy shoreline alpha fade blending water gently into damp mossy soil
      vec2 centered = (vLocalUv - 0.5) * 2.0;
      float radial = length(centered);
      float shoreNoise =
        vnoise(vWorldPos.xz * 0.85) * 0.16 +
        vnoise(vWorldPos.xz * 2.1 + 4.3) * 0.07;
      float noisyEdge = radial + (shoreNoise - 0.11);
      float shoreMask = 1.0 - smoothstep(0.64, 0.98, noisyEdge);
      if (shoreMask < 0.01) discard;

      // Calm near the shore, gently deeper organic swells toward the center of the pond
      float centerWeight = smoothstep(0.95, 0.25, noisyEdge);

      // 2. Smooth low-frequency organic surface waves (no jagged high-frequency zig-zag)
      float w1 = vnoise(vWorldPos.xz * 0.95 + vec2(uTime * 0.22, uTime * 0.16));
      float w2 = vnoise(vWorldPos.xz * 1.85 - vec2(uTime * 0.18, -uTime * 0.24));
      vec2 organicSlope = vec2(w1 - 0.5, w2 - 0.5) * (0.003 + 0.007 * centerWeight);

      // 3. Multi-layer procedural concentric raindrop rings
      vec3 rainA = evalRainRingLayer(vWorldPos.xz, 0.58, 0.48, 1.7);
      vec3 rainB = evalRainRingLayer(vWorldPos.xz + vec2(3.7, -2.1), 0.88, 0.58, 19.3);
      vec3 rainC = evalRainRingLayer(vWorldPos.xz + vec2(-5.2, 4.4), 1.18, 0.66, 41.9);

      vec2 rainSlope = (rainA.xy + rainB.xy * 0.75 + rainC.xy * 0.55) * (0.004 + 0.0045 * centerWeight);
      float ringHighlight = clamp((rainA.z + rainB.z * 0.75 + rainC.z * 0.55) * (0.4 + 0.6 * shoreMask), 0.0, 1.0);

      // Sample planar reflection with smooth organic + raindrop refraction
      vec4 projUv = vUvReflect;
      projUv.x += (organicSlope.x + rainSlope.x) * projUv.w;
      projUv.y += (organicSlope.y + rainSlope.y) * projUv.w;
      vec3 reflected = texture2DProj(tDiffuse, projUv).rgb;

      // Fresnel grazing reflection over deep nocturnal petrol-blue ink water
      vec3 V = normalize(cameraPosition - vWorldPos);
      float fresnel = pow(1.0 - max(V.y, 0.0), 2.1);
      float reflStrength = mix(0.44, 0.84, fresnel) * (0.58 + 0.42 * shoreMask);

      float swellMod = 0.94 + 0.10 * (w1 + w2) * 0.5;
      vec3 waterCol = mix(color, reflected * swellMod * 1.18, reflStrength);

      // Delicate raindrop rings catch golden lantern reflections, crimson/magenta glint, and moonlight
      float warmRefl = clamp(reflected.r * 1.48 + reflected.g * 0.78, 0.0, 1.0);
      float magRefl = clamp((reflected.r + reflected.b) * 1.1 - reflected.g * 0.55, 0.0, 1.0);
      vec3 ringGold = vec3(1.0, 0.82, 0.44);
      vec3 ringMagenta = vec3(1.0, 0.34, 0.64);
      vec3 ringMoon = vec3(0.56, 0.82, 1.0);

      vec3 ringTint = mix(ringMoon, ringGold, clamp(0.28 + warmRefl * 0.72, 0.0, 1.0));
      ringTint = mix(ringTint, ringMagenta, clamp(magRefl * 0.75, 0.0, 0.65));
      float glintBoost = 0.20 + 0.30 * warmRefl + 0.24 * magRefl + 0.16 * fresnel;
      waterCol += ringTint * ringHighlight * glintBoost;

      // Allow brightest warm reflected lantern glints to lightly reach post-ASCII bloom threshold
      waterCol = min(waterCol, vec3(1.16));

      float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vViewDist * vViewDist);
      vec3 finalCol = mix(waterCol, uFogColor, clamp(fogFactor, 0.0, 1.0));

      gl_FragColor = vec4(finalCol, shoreMask * 0.95);
    }
  `,
};

/**
 * Layer 4b: Nocturnal Reflective Pond with smooth shore-calm organic waves,
 * procedural noisy shoreline fade, and multi-layer concentric raindrop rings catching
 * warm golden/magenta reflection glints.
 */
export class ReflectiveWater {
  public readonly mesh: Reflector;

  private readonly geometry: THREE.CircleGeometry;
  private readonly material: THREE.ShaderMaterial;
  private disposed = false;

  constructor(options: ReflectiveWaterOptions = {}) {
    const radius = options.radius ?? 4.6;
    const isSoftwareGl = options.isSoftwareGl ?? false;
    const texSize = isSoftwareGl ? 256 : 512;

    this.geometry = new THREE.CircleGeometry(radius, 44);
    this.mesh = new Reflector(this.geometry, {
      color: 0x040b12,
      textureWidth: texSize,
      textureHeight: texSize,
      clipBias: 0.004,
      shader: DARK_WATER_REFLECTOR_SHADER,
    });

    this.mesh.rotation.x = -Math.PI * 0.5;
    if (options.position) {
      this.mesh.position.copy(options.position);
    } else {
      this.mesh.position.set(5.4, 0.025, 4.9);
    }

    this.material = this.mesh.material as THREE.ShaderMaterial;
    this.material.transparent = true;
    this.material.depthWrite = false;
    this.material.toneMapped = false;
    // Allow AsciiPostProcess normal pass to skip recursive Reflector rendering
    this.mesh.userData.isReflector = true;

    if (typeof options.fogColor === 'number') {
      (this.material.uniforms.uFogColor.value as THREE.Color).setHex(options.fogColor);
    }
    if (typeof options.fogDensity === 'number') {
      this.material.uniforms.uFogDensity.value = options.fogDensity;
    }
  }

  public setFog(color: THREE.Color | number, density: number): void {
    const uCol = this.material.uniforms.uFogColor.value as THREE.Color;
    if (typeof color === 'number') uCol.setHex(color);
    else uCol.copy(color);
    this.material.uniforms.uFogDensity.value = Math.max(0, density);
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
    this.mesh.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }
}
