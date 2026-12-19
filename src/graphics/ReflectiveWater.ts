import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { GlyphAtlasGenerator } from './GlyphAtlasGenerator';
import {
  WaterRippleSlot,
  pushWaterRipple,
} from './asciiMath';

export type WaterReflectionQuality = 'high' | 'low' | 'ascii_only';

export interface ReflectiveWaterSkyState {
  sunDir: THREE.Vector3;
  moonDir: THREE.Vector3;
  dayFactor: number;
  starsVisibility: number;
  moonVisibility?: number;
  rainIntensity: number;
  windStrength?: number;
  skyTopColor: THREE.Color;
  skyHorizonColor: THREE.Color;
}

export interface ReflectiveWaterOptions {
  radius?: number;
  position?: THREE.Vector3;
  /** Optional custom organic XY-plane geometry (e.g. from `createOrganicLakeSurfaceGeometry`). */
  customGeometry?: THREE.BufferGeometry;
  fogColor?: number;
  fogDensity?: number;
  isSoftwareGl?: boolean;
  waterAtlas?: GlyphAtlasGenerator;
  maxAnisotropy?: number;
  /** Enables Sun (day) + Moon & twinkling starfield (night) ASCII reflections on the mirror surface. */
  enableCelestialReflections?: boolean;
  /** Skip N frames between planar reflection captures (e.g. 1 = every 2nd frame) for 60 FPS open-world budget. */
  reflectionFrameSkip?: number;
  /** Initial planar reflection quality tier (`'high' | 'low' | 'ascii_only'`). */
  reflectionQuality?: WaterReflectionQuality;
}

const WATER_MIRROR_ASCII_RAMP = ' .:-=+oOaeX8#HG@';

const DARK_WATER_REFLECTOR_SHADER = {
  uniforms: {
    color: { value: new THREE.Color(0x010204) },
    tDiffuse: { value: null as THREE.Texture | null },
    textureMatrix: { value: new THREE.Matrix4() },
    uPondCenter: { value: new THREE.Vector3(5.4, 0.025, 4.9) },
    uPondRadius: { value: 4.6 },
    uTime: { value: 0 },
    uFogColor: { value: new THREE.Color(0x060e18) },
    uFogDensity: { value: 0.022 },
    uAuraColor: { value: new THREE.Color(0x4fd2ff) },
    uWaterAtlas: { value: null as THREE.Texture | null },
    uWaterGlyphCount: { value: WATER_MIRROR_ASCII_RAMP.length },
    uRipples: {
      value: Array.from({ length: 8 }, () => new THREE.Vector4(0, 0, -100, 0)),
    },
    uReflectors: {
      value: Array.from({ length: 4 }, () => new THREE.Vector4(0, 0, 0, 0)),
    },
    uPlayerPos: { value: new THREE.Vector3(0, -100, 0) },
    uPlayerFacing: { value: new THREE.Vector2(0, 1) },
    uPlayerSpeed: { value: 0 },
    uPlayerGlow: { value: 0 },
    uCelestialEnabled: { value: 0.0 },
    uSunDir: { value: new THREE.Vector3(0.45, 0.65, -0.55).normalize() },
    uMoonDir: { value: new THREE.Vector3(-0.4, 0.68, 0.42).normalize() },
    uDayFactor: { value: 0.0 },
    uStarsVisibility: { value: 1.0 },
    uMoonVisibility: { value: 1.0 },
    uRainIntensity: { value: 0.0 },
    uWindStrength: { value: 1.0 },
    uPlanarEnabled: { value: 1.0 },
    uOrganicShape: { value: 0.0 },
    uSkyTopColor: { value: new THREE.Color(0x040914) },
    uSkyHorizonColor: { value: new THREE.Color(0x0d1b2c) },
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
    uniform mat4 textureMatrix;
    uniform vec3 uPondCenter;
    uniform float uPondRadius;
    uniform float uTime;
    uniform vec3 uFogColor;
    uniform float uFogDensity;
    uniform vec3 uAuraColor;
    uniform sampler2D uWaterAtlas;
    uniform float uWaterGlyphCount;
    uniform vec4 uRipples[8];     // x, z, startTime, strength
    uniform vec4 uReflectors[4];  // x, z, radius, yaw
    uniform vec3 uPlayerPos;
    uniform vec2 uPlayerFacing;
    uniform float uPlayerSpeed;
    uniform float uPlayerGlow;
    uniform float uCelestialEnabled;
    uniform vec3 uSunDir;
    uniform vec3 uMoonDir;
    uniform float uDayFactor;
    uniform float uStarsVisibility;
    uniform float uMoonVisibility;
    uniform float uRainIntensity;
    uniform float uWindStrength;
    uniform float uPlanarEnabled;
    uniform float uOrganicShape;
    uniform vec3 uSkyTopColor;
    uniform vec3 uSkyHorizonColor;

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

    float evalRainRingCell(vec2 worldXZ, float scale, float speed, float seedOffset) {
      vec2 gv = worldXZ * scale;
      vec2 cell = floor(gv);
      vec2 local = fract(gv);

      vec2 rnd = hash22(cell + seedOffset);
      float life = fract(uTime * speed + rnd.x * 7.31 + rnd.y * 3.17);
      vec2 dropCenter = vec2(0.24, 0.24) + rnd * 0.52;
      float d = length(local - dropCenter);

      float ringRadius = life * 0.44;
      float ringWidth = 0.024 + life * 0.012;
      float ringDist = d - ringRadius;

      float wave1 = exp(-(ringDist * ringDist) / (ringWidth * ringWidth));
      float ringDist2 = d - max(0.0, ringRadius - 0.085);
      float wave2 = exp(-(ringDist2 * ringDist2) / (ringWidth * ringWidth * 0.6)) * 0.42 * smoothstep(0.18, 0.44, life);

      float activeMask = step(0.54, hash21(cell + seedOffset * 1.9));
      float fade = smoothstep(0.0, 0.06, life) * pow(1.0 - life, 1.85) * activeMask;
      return (wave1 + wave2) * fade;
    }

    float sampleWaterGlyph(float glyphIdx, vec2 localUv) {
      vec2 safeUv = mix(vec2(0.05), vec2(0.95), localUv);
      float clampedIdx = floor(clamp(glyphIdx, 0.0, max(uWaterGlyphCount - 1.0, 0.0)));
      float u = (clampedIdx + safeUv.x) / max(uWaterGlyphCount, 1.0);
      float raw = texture2D(uWaterAtlas, vec2(u, safeUv.y)).r;
      return smoothstep(0.30, 0.54, raw);
    }

    // Maps concentric ripple intensity [0..1] onto crisp expanding characters: '.', 'o', 'O', '@'
    float selectRippleGlyphIndex(float intensity) {
      if (uWaterGlyphCount >= 15.5) {
        if (intensity >= 0.82) return 15.0; // '@' peak crest
        if (intensity >= 0.62) return 7.0;  // 'O' upper crown
        if (intensity >= 0.40) return 6.0;  // 'o' mid wave
        if (intensity >= 0.22) return 1.0;  // '.' leading/trailing shimmer
        return 1.0;                         // '.'
      }
      if (uWaterGlyphCount >= 14.5) {
        if (intensity >= 0.84) return 14.0;
        if (intensity >= 0.70) return 11.0;
        if (intensity >= 0.56) return 10.0;
        if (intensity >= 0.42) return 9.0;
        if (intensity >= 0.28) return 4.0;
        if (intensity >= 0.16) return 5.0;
        return 1.0;
      }
      // Fallback for shorter custom atlas strips
      float maxIdx = max(uWaterGlyphCount - 1.0, 1.0);
      return 1.0 + floor(clamp(intensity, 0.0, 0.999) * (maxIdx - 1.0));
    }

    void main() {
      // 1. Organic shoreline boundary fade
      vec2 centered = (vLocalUv - 0.5) * 2.0;
      float radial = length(centered);
      float shoreNoise =
        vnoise(vWorldPos.xz * 0.85) * 0.16 +
        vnoise(vWorldPos.xz * 2.1 + 4.3) * 0.07;
      float noisyEdge = radial + (shoreNoise - 0.11);
      float shoreMask = uOrganicShape > 0.5
        ? 1.0 - smoothstep(0.84, 1.02, noisyEdge)
        : 1.0 - smoothstep(0.68, 0.98, noisyEdge);
      if (shoreMask < 0.01) discard;

      // 2. Strict Monospace Character Grid Quantization over Deep Obsidian Mirror
      // WATER_MIRROR_ASCII_RAMP = ' .:-=+oOaeX8#HG@'
      vec2 cellScale = vec2(9.2, 6.2);
      vec2 charGrid = vWorldPos.xz * cellScale;
      vec2 cellId = floor(charGrid);
      vec2 cellUv = fract(charGrid);
      vec2 cellWorldXZ = (cellId + 0.5) / cellScale;

      // Wind-responsive horizontal water row oscillation (calm mirror current -> breezy ripples)
      float windAmp = clamp(0.65 + uWindStrength * 0.42, 0.45, 1.85);
      float rowOsc = sin(cellId.y * 1.15 - uTime * (1.85 + uWindStrength * 0.35) + vnoise(cellId * 0.24) * 3.14159) * (0.048 * windAmp);
      float swell = vnoise(cellWorldXZ * 0.92 + vec2(uTime * 0.22 * windAmp, uTime * 0.15));
      vec2 sampleXZ = cellWorldXZ + vec2(rowOsc + (swell - 0.5) * 0.036 * windAmp, (swell - 0.5) * 0.022 * windAmp);

      // Quantized projective planar reflection sample strictly at cell center (skipped cleanly in ascii_only fallback)
      vec3 reflected = vec3(0.0);
      if (uPlanarEnabled > 0.5) {
        vec3 localCell = vec3(sampleXZ.x - uPondCenter.x, uPondCenter.z - sampleXZ.y, 0.0);
        vec4 cellProjUv = textureMatrix * vec4(localCell, 1.0);
        reflected = cellProjUv.w > 0.0001 ? texture2DProj(tDiffuse, cellProjUv).rgb : vec3(0.0);
      }

      float reflLum = dot(reflected, vec3(0.24, 0.68, 0.16));
      float warmRefl = clamp((reflected.r - reflected.b) * 1.45 + reflected.r * 0.4, 0.0, 1.0);
      // Detect reflected shoreline trees & dark organic canopy contrast against lighter sky
      float treeSilContrast = uPlanarEnabled > 0.5 ? smoothstep(0.015, 0.18, reflLum) * (1.0 - smoothstep(0.28, 0.52, reflLum)) : 0.0;

      // 3. Inverted Vertical Character Reflection + Elemental Aura Reflection Directly Below Protagonist
      float actorEnergy = 0.0;
      float actorAuraEnergy = 0.0;
      float actorGlyphBias = 0.0;
      vec3 actorTint = vec3(0.88, 0.94, 1.0);

      if (uPlayerPos.y > -50.0) {
        float footClearance = max(0.0, uPlayerPos.y - uPondCenter.y);
        float heightFade = 1.0 - smoothstep(0.65, 2.95, footClearance);
        if (heightFade > 0.01) {
          vec2 camDir = normalize(cameraPosition.xz - uPlayerPos.xz + vec2(0.0001, 0.0));
          vec2 sideDir = vec2(-camDir.y, camDir.x);
          vec2 delta = cellWorldXZ - uPlayerPos.xz;
          float along = dot(delta, camDir) - footClearance * 0.40;
          if (along >= -0.14 && along <= 2.65) {
            float bodyT = clamp(along / 2.30, 0.0, 1.0);
            float waveFreq = 3.6 + min(uPlayerSpeed, 9.0) * 0.34;
            float shimmer = sin(cellId.y * 1.48 - uTime * waveFreq + bodyT * 4.5) * (0.052 + 0.070 * bodyT);
            float side = dot(delta, sideDir) + shimmer;

            // Layered inverted silhouette: flared armor hem -> golden obi -> torso -> neck -> kabuto/hat brim
            float coatW = mix(0.46, 0.28, smoothstep(0.0, 0.48, bodyT)) * (1.0 - smoothstep(0.68, 0.80, bodyT));
            float torsoW = smoothstep(0.40, 0.56, bodyT) * (1.0 - smoothstep(0.72, 0.80, bodyT)) * 0.31;
            float neckW = exp(-pow((bodyT - 0.79) / 0.045, 2.0)) * 0.14;
            float hatW = exp(-pow((bodyT - 0.89) / 0.058, 2.0)) * 0.58;
            float silHalfW = max(max(coatW, torsoW), max(neckW, hatW));

            float slitMask = (1.0 - smoothstep(0.0, 0.24, bodyT)) * (1.0 - smoothstep(0.02, 0.085, abs(side))) * min(1.0, uPlayerSpeed * 0.25);
            float coreProfile = (1.0 - smoothstep(silHalfW * 0.52, silHalfW * 1.04, abs(side))) * (1.0 - slitMask * 0.55);
            float endFade = smoothstep(-0.08, 0.12, along) * (1.0 - smoothstep(1.92, 2.48, along));

            float rowBand = 0.74 + 0.26 * sin(cellId.y * 2.15 - uTime * 2.8);
            float centerWeight = 0.62 + 0.38 * (1.0 - abs(side) / max(silHalfW, 0.02));
            float energy = coreProfile * endFade * heightFade * centerWeight * rowBand;

            // Luminous ASCII aura halo reflected around the protagonist silhouette (tinted by uAuraColor)
            float auraBandW = silHalfW + 0.36 + 0.14 * sin(bodyT * 9.0 - uTime * 4.4);
            float auraOuter = 1.0 - smoothstep(silHalfW * 0.72, auraBandW, abs(side));
            float auraHaloEdge = auraOuter * (1.0 - coreProfile * 0.55);
            float auraFlicker = 0.65 + 0.35 * sin(cellId.y * 2.4 - uTime * 5.2 + hash21(cellId) * 3.14);
            float auraEndFade = smoothstep(-0.14, 0.14, along) * (1.0 - smoothstep(2.05, 2.65, along));
            actorAuraEnergy = auraHaloEdge * auraEndFade * heightFade * auraFlicker * (0.72 + 0.28 * uPlayerGlow);

            if (energy > actorEnergy) {
              actorEnergy = energy;
              actorGlyphBias = centerWeight;
              float obiBand = exp(-pow((bodyT - 0.46) / 0.055, 2.0));
              float hatRimBand = exp(-pow((bodyT - 0.89) / 0.042, 2.0)) * smoothstep(0.28, 0.56, abs(side));
              float bladeSide = smoothstep(0.14, 0.44, side) * smoothstep(0.24, 0.78, bodyT) * uPlayerGlow;
              float rimEdge = smoothstep(silHalfW * 0.55, silHalfW * 0.98, abs(side));
              float goldAcc = clamp(obiBand * 0.76 + hatRimBand * 0.84 + bladeSide * 0.72, 0.0, 0.88);
              vec3 coatCol = mix(vec3(0.76, 0.86, 0.96), vec3(0.95, 0.98, 1.0), centerWeight);
              vec3 warmCol = mix(vec3(1.0, 0.82, 0.42), vec3(1.0, 0.62, 0.22), bladeSide);
              actorTint = mix(coatCol, warmCol, goldAcc);
              actorTint = mix(actorTint, uAuraColor * 1.15, clamp(rimEdge * 0.62 + uPlayerGlow * 0.22, 0.0, 0.78));
            }
          }
        }
      }

      // Secondary reflectors (NPCs / shrines)
      for (int i = 0; i < 4; i++) {
        vec4 rf = uReflectors[i];
        if (rf.z > 0.01) {
          vec2 camDir = normalize(cameraPosition.xz - rf.xy + vec2(0.0001, 0.0));
          vec2 sideDir = vec2(-camDir.y, camDir.x);
          vec2 delta = cellWorldXZ - rf.xy;
          float along = dot(delta, camDir);
          if (along >= -0.15 && along <= 2.35) {
            float bodyT = clamp(along / 2.25, 0.0, 1.0);
            float shimmer = sin(cellId.y * 1.35 - uTime * 3.8 + float(i) * 1.9) * 0.10 * (0.35 + bodyT * 0.65);
            float side = dot(delta, sideDir) + shimmer;
            float coatHalfW = mix(0.45, 0.25, smoothstep(0.0, 0.65, bodyT));
            float hatHalfW = exp(-pow((bodyT - 0.88) / 0.08, 2.0)) * 0.54;
            float silHalfW = max(coatHalfW, hatHalfW) * rf.z;
            float inside = 1.0 - smoothstep(silHalfW * 0.64, silHalfW * 1.04, abs(side));
            float taperFade = smoothstep(-0.1, 0.18, along) * (1.0 - smoothstep(1.65, 2.35, along));
            float energy = inside * taperFade * (0.64 + 0.36 * (1.0 - abs(side) / max(silHalfW, 0.01)));
            if (energy > actorEnergy) {
              actorEnergy = energy;
              actorGlyphBias = 0.72;
              float goldBand = exp(-pow((bodyT - 0.42) / 0.09, 2.0)) + exp(-pow((bodyT - 0.86) / 0.06, 2.0));
              actorTint = mix(vec3(0.84, 0.92, 1.0), vec3(1.0, 0.86, 0.52), clamp(goldBand * 0.72, 0.0, 0.82));
            }
          }
        }
      }

      // 4. Reinforced Concentric Step / Standing / Slash ASCII Ripples (uRipples[8])
      float footRippleEnergy = 0.0;
      for (int i = 0; i < 8; i++) {
        vec4 rp = uRipples[i];
        if (rp.w > 0.01) {
          float age = uTime - rp.z;
          if (age >= 0.0 && age < 1.95) {
            float d = length(cellWorldXZ - rp.xy);
            float waveR = 0.24 + age * 2.35;
            float ringA = exp(-pow((d - waveR) / 0.11, 2.0));
            float ringB = exp(-pow((d - max(0.10, waveR - 0.44)) / 0.10, 2.0)) * 0.80 * smoothstep(0.10, 0.26, age);
            float ringC = exp(-pow((d - max(0.08, waveR - 0.86)) / 0.095, 2.0)) * 0.56 * smoothstep(0.24, 0.44, age);
            float ringD = exp(-pow((d - max(0.06, waveR - 1.26)) / 0.09, 2.0)) * 0.36 * smoothstep(0.40, 0.62, age);
            float fade = smoothstep(0.0, 0.03, age) * pow(max(1.0 - age / 1.95, 0.0), 1.08) * rp.w;
            footRippleEnergy += (ringA + ringB + ringC + ringD) * fade;
          }
        }
      }

      // Continuous subtle concentric rings around feet while standing inside the water
      if (uPlayerPos.y > -50.0) {
        float footClearance = max(0.0, uPlayerPos.y - uPondCenter.y);
        float inPondDist = length(uPlayerPos.xz - uPondCenter.xz);
        float standingMask = (1.0 - smoothstep(0.08, 0.42, footClearance)) * (1.0 - smoothstep(uPondRadius * 0.82, uPondRadius * 0.98, inPondDist));
        if (standingMask > 0.01) {
          float footDist = length(cellWorldXZ - uPlayerPos.xz);
          if (footDist < 2.25) {
            float phaseA = fract(uTime * 0.62);
            float phaseB = fract(uTime * 0.62 + 0.5);
            float r1 = 0.18 + phaseA * 1.95;
            float r2 = 0.18 + phaseB * 1.95;
            float w1 = exp(-pow((footDist - r1) / 0.105, 2.0)) * (1.0 - phaseA) * smoothstep(0.0, 0.10, phaseA);
            float w2 = exp(-pow((footDist - r2) / 0.105, 2.0)) * (1.0 - phaseB) * smoothstep(0.0, 0.10, phaseB);
            float innerFootRing = exp(-pow((footDist - 0.34) / 0.09, 2.0)) * 0.58;
            footRippleEnergy += (w1 * 0.85 + w2 * 0.85 + innerFootRing) * standingMask;
          }
        }
      }

      float rA = evalRainRingCell(cellWorldXZ, 0.55, 0.46, 1.7);
      float rB = evalRainRingCell(cellWorldXZ + vec2(3.7, -2.1), 0.82, 0.56, 19.3);
      float rainBoost = 0.28 + uRainIntensity * 0.95;
      float rainRipple = clamp((rA + rB * 0.7) * (0.4 + 0.6 * shoreMask) * rainBoost, 0.0, 1.0);

      // 5. Quantize EVERYTHING onto Pure Obsidian Black Mirror (#010204) + Celestial Sky + Fresnel Planar ASCII
      vec3 waterCol = color;

      vec3 viewDir = normalize(cameraPosition - vWorldPos);
      float ndotv = clamp(viewDir.y, 0.0, 1.0);
      float fresnel = mix(0.28, 0.94, pow(1.0 - ndotv, 2.8));
      float closeDepthReveal = clamp(0.16 + 0.56 * exp(-vViewDist / 7.0), 0.12, 0.85);

      // Celestial Forest Mirror Lake reflections: Sun (day) + Moon & Twinkling ASCII Starfield (night)
      if (uCelestialEnabled > 0.5) {
        vec2 lakeNorm = (cellWorldXZ - uPondCenter.xz) / max(uPondRadius, 1.0);
        float skyGrad = clamp(0.5 - lakeNorm.y * 0.55, 0.0, 1.0);
        vec3 skyReflCol = mix(uSkyHorizonColor, uSkyTopColor, skyGrad);
        // Subtle sky gradient reflected across calm water mirror
        waterCol += skyReflCol * (0.18 + 0.22 * fresnel) * shoreMask;

        float wavePerturb = sin(cellId.y * 1.15 - uTime * 2.25) * 0.032 + (swell - 0.5) * 0.045;

        // Daytime Sun disk + golden shimmer column reflected across the lake
        if (uDayFactor > 0.04) {
          vec2 sunTarget = vec2(clamp(uSunDir.x * 0.42, -0.35, 0.35), -0.18 - clamp(uSunDir.y * 0.24, 0.0, 0.26));
          vec2 sunDelta = lakeNorm - sunTarget;
          sunDelta.x += wavePerturb * 0.85;
          float sunDist = length(sunDelta);
          float sunDisk = smoothstep(0.16, 0.045, sunDist);
          float sunColumn = exp(-pow(sunDelta.x / 0.11, 2.0)) * smoothstep(-0.55, 0.48, lakeNorm.y - sunTarget.y) * (1.0 - smoothstep(0.42, 0.82, lakeNorm.y - sunTarget.y));
          float sunShimmer = 0.65 + 0.35 * sin(cellId.y * 1.8 - uTime * 3.4 + hash21(cellId) * 2.5);
          float sunEnergy = clamp((sunDisk * 1.15 + sunColumn * 0.58 * sunShimmer) * uDayFactor, 0.0, 1.0);
          if (sunEnergy > 0.08) {
            float sIdx = selectRippleGlyphIndex(clamp(sunEnergy * 0.95, 0.15, 0.96));
            float sMask = sampleWaterGlyph(sIdx, cellUv);
            vec3 sunCol = mix(vec3(1.0, 0.78, 0.36), vec3(1.0, 0.96, 0.82), sunDisk);
            waterCol = mix(waterCol, sunCol * (0.58 + sunEnergy * 0.65), sMask * sunEnergy);
          }
        }

        // Nighttime Moon disk + silver shimmer (driven independently by moonVisibility)
        if (uMoonVisibility > 0.04) {
          vec2 moonTarget = vec2(clamp(uMoonDir.x * 0.40, -0.32, 0.32), -0.22);
          vec2 moonDelta = lakeNorm - moonTarget;
          moonDelta.x += wavePerturb * 0.75;
          float moonDist = length(moonDelta);
          float moonDisk = smoothstep(0.145, 0.04, moonDist);
          float moonColumn = exp(-pow(moonDelta.x / 0.095, 2.0)) * smoothstep(-0.35, 0.45, lakeNorm.y - moonTarget.y) * (1.0 - smoothstep(0.40, 0.80, lakeNorm.y - moonTarget.y));
          float moonShimmer = 0.65 + 0.35 * sin(cellId.y * 1.6 - uTime * 2.6 + hash21(cellId) * 2.1);
          float moonEnergy = clamp((moonDisk * 1.1 + moonColumn * 0.48 * moonShimmer) * uMoonVisibility, 0.0, 1.0);
          if (moonEnergy > 0.08) {
            float mIdx = selectRippleGlyphIndex(clamp(moonEnergy * 0.92, 0.18, 0.95));
            float mMask = sampleWaterGlyph(mIdx, cellUv);
            vec3 moonCol = mix(vec3(0.72, 0.86, 1.0), vec3(0.95, 0.98, 1.0), moonDisk);
            waterCol = mix(waterCol, moonCol * (0.55 + moonEnergy * 0.62), mMask * moonEnergy);
          }
        }

        // Twinkling mirrored ASCII starfield (driven independently by starsVisibility)
        if (uStarsVisibility > 0.04) {

          // Twinkling mirrored ASCII starfield across the dark lake cells
          vec2 starCell = floor(cellWorldXZ * vec2(1.45, 1.45));
          float starSeed = hash21(starCell + 41.3);
          if (starSeed > 0.84) {
            float twinkle = 0.42 + 0.58 * sin(uTime * (2.2 + starSeed * 3.5) + starSeed * 29.0);
            float starVis = smoothstep(0.84, 0.98, starSeed) * twinkle * uStarsVisibility * shoreMask;
            if (starVis > 0.14) {
              float starIdx = starSeed > 0.94 ? 6.0 : starSeed > 0.90 ? 4.0 : 1.0; // 'o' / '+' / '.'
              float starMask = sampleWaterGlyph(starIdx, cellUv);
              vec3 starTint = mix(vec3(0.74, 0.88, 1.0), vec3(1.0, 0.92, 0.78), fract(starSeed * 19.7));
              waterCol = mix(waterCol, starTint * (0.55 + starVis * 0.65), starMask * starVis);
            }
          }
        }
      }

      // Subtle dark slate/teal submerged riverbed ASCII stones visible near shore/close range
      float bedStone = vnoise(cellWorldXZ * 1.45 + 7.2) * 0.65 + vnoise(cellWorldXZ * 3.1 - 2.4) * 0.35;
      float bedDepthMask = mix(0.32, 0.88, smoothstep(0.42, 0.92, noisyEdge)) * closeDepthReveal * (1.0 - fresnel * 0.45);
      if (bedDepthMask > 0.10 && bedStone > 0.36) {
        float bedIdx = bedStone > 0.72 ? 2.0 : 1.0; // ':' or '.'
        float bedMask = sampleWaterGlyph(bedIdx, cellUv);
        vec3 bedTint = mix(vec3(0.03, 0.07, 0.09), vec3(0.07, 0.13, 0.16), bedStone);
        waterCol = mix(waterCol, bedTint, bedMask * bedDepthMask);
      }

      // Filter reflections so bright lights, skyline, shoreline trees, protagonist, and aura materialize as clean ASCII
      float brightRefl = smoothstep(0.05, 0.64, reflLum);
      float canopyRefl = treeSilContrast * (0.42 + 0.25 * fresnel);
      float reflStrength = clamp(max(brightRefl * (0.85 + 0.72 * fresnel), canopyRefl), 0.0, 1.0);
      float totalActorOrRefl = max(max(reflStrength, actorEnergy), actorAuraEnergy);

      if (totalActorOrRefl > 0.05) {
        float rowWave = 0.5 + 0.5 * sin(cellId.y * 0.9 - uTime * 2.4 + hash21(cellId) * 1.8);
        float isActor = step(reflStrength, actorEnergy);
        float isAuraOnly = step(max(reflStrength, actorEnergy), actorAuraEnergy);
        float maxGlyphIdx = max(uWaterGlyphCount - 1.0, 1.0);
        float glyphT = clamp(
          mix(
            totalActorOrRefl * (0.82 + 0.18 * rowWave),
            0.26 + actorEnergy * (0.62 + 0.16 * actorGlyphBias),
            isActor
          ),
          0.0,
          0.99
        );
        float reflIdx = 1.0 + floor(glyphT * (maxGlyphIdx - 1.0));
        float reflMask = sampleWaterGlyph(reflIdx, cellUv);

        vec3 canopyTint = mix(vec3(0.14, 0.30, 0.26), vec3(0.28, 0.52, 0.44), rowWave);
        vec3 baseEnvRefl = mix(
          mix(vec3(0.42, 0.68, 0.86), uAuraColor, 0.22),
          canopyTint,
          clamp(canopyRefl * 1.4 * (1.0 - brightRefl), 0.0, 0.78)
        );
        vec3 envReflCol = mix(
          baseEnvRefl,
          max(reflected * 1.48, vec3(0.98, 0.76, 0.38)),
          clamp(warmRefl * 0.82 + smoothstep(0.26, 0.78, reflLum) * 0.52, 0.0, 1.0)
        );
        vec3 glyphInk = mix(envReflCol, actorTint, isActor);
        glyphInk = mix(glyphInk, uAuraColor * 1.18, isAuraOnly);
        float fresnelVis = mix(0.68, 1.0, fresnel);
        float inkVis = clamp((0.36 + totalActorOrRefl * 0.72) * mix(fresnelVis, 1.0, max(isActor, isAuraOnly)), 0.0, 1.0);
        waterCol = mix(waterCol, glyphInk * inkVis, reflMask);
      }

      // Reinforced concentric ripple crown pass mapped across '.', 'o', 'O', '@', '.'
      float combinedRipples = clamp(footRippleEnergy * 1.38 + rainRipple * 0.42, 0.0, 1.0);
      if (combinedRipples > 0.08) {
        float ripIdx = selectRippleGlyphIndex(combinedRipples);
        float ripMask = sampleWaterGlyph(ripIdx, cellUv);
        vec3 baseRipInk = mix(vec3(0.74, 0.88, 0.96), vec3(0.96, 0.99, 1.0), smoothstep(0.28, 0.88, combinedRipples));
        vec3 auraTintedRip = mix(baseRipInk, mix(baseRipInk, uAuraColor * 1.12, 0.38), smoothstep(0.45, 0.95, combinedRipples));
        vec3 rippleInk = mix(auraTintedRip, vec3(1.0, 0.92, 0.76), warmRefl * 0.22);
        waterCol = mix(waterCol, rippleInk * (0.46 + combinedRipples * 0.68), ripMask);
      }

      // Quantized glyph-only shoreline fringe ('.', ':')
      float shoreCellEdge = length((cellWorldXZ - uPondCenter.xz) / max(uPondRadius, 1.0));
      float shoreBand = smoothstep(0.82, 0.91, noisyEdge) * (1.0 - smoothstep(0.91, 0.97, noisyEdge));
      float foamOsc = 0.5 + 0.5 * sin(shoreCellEdge * 22.0 - uTime * 2.0 + swell * 3.5);
      float foamMask = shoreBand * smoothstep(0.55, 0.92, foamOsc);
      if (foamMask > 0.1) {
        float shoreGlyph = sampleWaterGlyph(foamMask > 0.58 ? 2.0 : 1.0, cellUv);
        waterCol = mix(waterCol, vec3(0.24, 0.38, 0.46), shoreMask * foamMask * shoreGlyph * 0.42);
      }

      waterCol = min(waterCol, vec3(1.18));

      float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vViewDist * vViewDist);
      vec3 finalCol = mix(waterCol, uFogColor, clamp(fogFactor, 0.0, 1.0));

      gl_FragColor = vec4(finalCol, shoreMask * 0.98);
    }
  `,
};

/**
 * Layer 4b: 100% Character-Quantized Obsidian Mirror Pond (`0x010204`) with quantized ASCII
 * reflections of the protagonist, elemental aura (`uAuraColor`), nearby lights, and sharp concentric
 * ASCII ripple crowns (`@`, `#`, `8`, `X`, `=`, `+`, `.`) via `uRipples[8]`.
 */
export class ReflectiveWater {
  public readonly mesh: Reflector;

  private readonly geometry: THREE.BufferGeometry;
  private readonly ownsGeometry: boolean;
  private readonly material: THREE.ShaderMaterial;
  private readonly waterAtlas: GlyphAtlasGenerator;
  private readonly ownsAtlas: boolean;

  private readonly rippleSlots: WaterRippleSlot[] = Array.from({ length: 8 }, () => ({
    x: 0,
    z: 0,
    startTime: -100,
    strength: 0,
  }));
  private readonly rippleUniformVecs: THREE.Vector4[];
  private readonly reflectorUniformVecs: THREE.Vector4[];
  private readonly hiddenForReflection: THREE.Object3D[] = [];
  private reflectionFrameSkip: number;
  private reflectionQuality: WaterReflectionQuality;
  private reflectionFrameCounter = 0;
  private nextRippleIdx = 0;
  private lastRippleTime = -10;
  private disposed = false;

  constructor(options: ReflectiveWaterOptions = {}) {
    const radius = options.radius ?? 4.6;
    const isSoftwareGl = options.isSoftwareGl ?? false;
    const texSize = isSoftwareGl ? 256 : 512;
    this.reflectionQuality = options.reflectionQuality ?? (isSoftwareGl ? 'low' : 'high');
    this.reflectionFrameSkip = Math.max(
      0,
      options.reflectionFrameSkip ?? (this.reflectionQuality === 'low' ? 2 : 0)
    );

    const useExternalAtlas =
      Boolean(options.waterAtlas) && (options.waterAtlas?.glyphCount ?? 0) >= WATER_MIRROR_ASCII_RAMP.length;
    this.ownsAtlas = !useExternalAtlas;
    this.waterAtlas = useExternalAtlas
      ? options.waterAtlas!
      : GlyphAtlasGenerator.createSurfaceStripAtlas(
          WATER_MIRROR_ASCII_RAMP,
          options.maxAnisotropy ?? 4,
          700,
          0.22,
          false
        );

    const hasCustomGeo = Boolean(options.customGeometry);
    this.ownsGeometry = !hasCustomGeo;
    this.geometry = options.customGeometry ?? new THREE.CircleGeometry(radius, 52);
    this.mesh = new Reflector(this.geometry, {
      color: 0x010204,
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
    (this.material.uniforms.uPondCenter.value as THREE.Vector3).copy(this.mesh.position);
    this.material.uniforms.uPondRadius.value = radius;
    this.material.uniforms.uOrganicShape.value = hasCustomGeo ? 1.0 : 0.0;
    this.material.uniforms.uPlanarEnabled.value = this.reflectionQuality === 'ascii_only' ? 0.0 : 1.0;
    this.material.uniforms.uCelestialEnabled.value = options.enableCelestialReflections ? 1.0 : 0.0;
    this.material.uniforms.uWaterAtlas.value = this.waterAtlas.screenTexture;
    this.material.uniforms.uWaterGlyphCount.value = this.waterAtlas.glyphCount;
    this.rippleUniformVecs = this.material.uniforms.uRipples.value as THREE.Vector4[];
    this.reflectorUniformVecs = this.material.uniforms.uReflectors.value as THREE.Vector4[];

    this.mesh.userData.isReflector = true;

    const baseOnBeforeRender = this.mesh.onBeforeRender;
    this.mesh.onBeforeRender = (renderer, scene, camera, geometry, material, group) => {
      if (this.reflectionQuality === 'ascii_only') {
        return;
      }
      if (this.reflectionFrameSkip > 0) {
        const shouldCapture = this.reflectionFrameCounter % (this.reflectionFrameSkip + 1) === 0;
        this.reflectionFrameCounter++;
        if (!shouldCapture) return;
      }
      this.hiddenForReflection.length = 0;
      scene.traverse((obj) => {
        if (obj.visible && obj.userData.skipWaterReflection === true) {
          obj.visible = false;
          this.hiddenForReflection.push(obj);
        }
      });
      try {
        baseOnBeforeRender.call(this.mesh, renderer, scene, camera, geometry, material, group);
      } finally {
        for (let i = 0; i < this.hiddenForReflection.length; i++) {
          this.hiddenForReflection[i].visible = true;
        }
        this.hiddenForReflection.length = 0;
      }
    };

    if (typeof options.fogColor === 'number') {
      (this.material.uniforms.uFogColor.value as THREE.Color).setHex(options.fogColor);
    }
    if (typeof options.fogDensity === 'number') {
      this.material.uniforms.uFogDensity.value = options.fogDensity;
    }
  }

  public setReflectionQuality(quality: WaterReflectionQuality): void {
    if (this.disposed) return;
    this.reflectionQuality = quality;
    if (quality === 'ascii_only') {
      this.material.uniforms.uPlanarEnabled.value = 0.0;
    } else if (quality === 'low') {
      this.material.uniforms.uPlanarEnabled.value = 1.0;
      this.reflectionFrameSkip = Math.max(this.reflectionFrameSkip, 2);
    } else {
      this.material.uniforms.uPlanarEnabled.value = 1.0;
      this.reflectionFrameSkip = 0;
    }
  }

  public getReflectionQuality(): WaterReflectionQuality {
    return this.reflectionQuality;
  }

  public setWindStrength(strength: number): void {
    if (this.disposed) return;
    this.material.uniforms.uWindStrength.value = Math.max(0, Math.min(3.0, strength));
  }

  public setSkyState(state: ReflectiveWaterSkyState): void {
    this.setCelestialState(
      state.sunDir,
      state.moonDir,
      state.dayFactor,
      state.starsVisibility,
      state.rainIntensity,
      state.skyTopColor,
      state.skyHorizonColor,
      state.moonVisibility
    );
    if (typeof state.windStrength === 'number') {
      this.setWindStrength(state.windStrength);
    }
  }

  public setCelestialState(
    sunDir: THREE.Vector3,
    moonDir: THREE.Vector3,
    dayFactor: number,
    starsVisibility: number,
    rainIntensity: number,
    skyTopColor: THREE.Color,
    skyHorizonColor: THREE.Color,
    moonVisibility?: number
  ): void {
    if (this.disposed) return;
    (this.material.uniforms.uSunDir.value as THREE.Vector3).copy(sunDir);
    (this.material.uniforms.uMoonDir.value as THREE.Vector3).copy(moonDir);
    this.material.uniforms.uDayFactor.value = Math.max(0, Math.min(1, dayFactor));
    const stars = Math.max(0, Math.min(1, starsVisibility));
    this.material.uniforms.uStarsVisibility.value = stars;
    this.material.uniforms.uMoonVisibility.value =
      moonVisibility !== undefined ? Math.max(0, Math.min(1, moonVisibility)) : stars;
    this.material.uniforms.uRainIntensity.value = Math.max(0, Math.min(1, rainIntensity));
    (this.material.uniforms.uSkyTopColor.value as THREE.Color).copy(skyTopColor);
    (this.material.uniforms.uSkyHorizonColor.value as THREE.Color).copy(skyHorizonColor);
  }

  public setAuraColor(colorHex: number): void {
    if (this.disposed) return;
    (this.material.uniforms.uAuraColor.value as THREE.Color).setHex(colorHex);
  }

  public triggerRipple(x: number, z: number, elapsedTime: number, strength = 1.0, minInterval = 0.14): void {
    if (this.disposed) return;
    if (elapsedTime - this.lastRippleTime < minInterval) return;
    this.lastRippleTime = elapsedTime;
    this.nextRippleIdx = pushWaterRipple(
      this.rippleSlots,
      this.nextRippleIdx,
      x,
      z,
      elapsedTime,
      strength
    );
    for (let i = 0; i < this.rippleSlots.length; i++) {
      const s = this.rippleSlots[i];
      this.rippleUniformVecs[i].set(s.x, s.z, s.startTime, s.strength);
    }
  }

  public setReflector(index: number, x: number, z: number, radius: number, yaw = 0): void {
    if (this.disposed || index < 0 || index >= this.reflectorUniformVecs.length) return;
    this.reflectorUniformVecs[index].set(x, z, radius, yaw);
  }

  public setPlayerState(
    x: number,
    y: number,
    z: number,
    yaw: number,
    speed: number,
    glow = 0
  ): void {
    if (this.disposed) return;
    (this.material.uniforms.uPlayerPos.value as THREE.Vector3).set(x, y, z);
    (this.material.uniforms.uPlayerFacing.value as THREE.Vector2).set(Math.sin(yaw), Math.cos(yaw));
    this.material.uniforms.uPlayerSpeed.value = speed;
    this.material.uniforms.uPlayerGlow.value = glow;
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
    (this.material.uniforms.uPondCenter.value as THREE.Vector3).copy(this.mesh.position);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.mesh.dispose();
    if (this.ownsGeometry) {
      this.geometry.dispose();
    }
    this.material.dispose();
    if (this.ownsAtlas) {
      this.waterAtlas.dispose();
    }
  }
}
