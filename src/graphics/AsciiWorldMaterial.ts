import * as THREE from 'three';
import { MAX_SURFACE_POINT_LIGHTS, SceneLightRegistry } from './AsciiSurfaceMaterial';
import {
  AsciiWorldMaterialConfig,
  AsciiWorldSpaceMode,
} from './asciiWorldPresets';
import { GlyphAtlasGenerator } from './GlyphAtlasGenerator';

export type { AsciiWorldMaterialConfig, AsciiWorldSpaceMode };

export interface AsciiWorldMaterialOptions extends AsciiWorldMaterialConfig {
  atlas: GlyphAtlasGenerator;
  lightRegistry: SceneLightRegistry;
  side?: THREE.Side;
}

const ASCII_WORLD_VERT = /* glsl */ `
  uniform float uTime;
  uniform float uWindStrength;
  uniform float uWindSpeed;
  uniform float uWindGlobalMultiplier;
  uniform float uClothSway;
  uniform float uMoveSpeed;

  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying vec3 vStablePos;
  varying vec3 vStableNormal;
  varying vec3 vInstanceColor;
  varying float vViewDist;
  varying float vHeightT;

  void main() {
    vUv = uv;
    vHeightT = clamp(uv.y, 0.0, 1.0);

    vec4 restLocalPos = vec4(position, 1.0);
    vec3 restLocalNormal = normal;
    vec3 instCol = vec3(1.0);

    // Preserve pre-wind/pre-cloth coordinates so ASCII glyphs stay locked without shimmer
    vec3 stablePos = position;
    vec3 stableNormal = normal;

    vec4 animatedPos = restLocalPos;
    vec3 animatedNormal = restLocalNormal;

    if (uClothSway > 0.0001) {
      float hemWeight = clamp(1.0 - smoothstep(0.15, 2.0, position.y), 0.0, 1.0);
      float speedBoost = 1.0 + clamp(uMoveSpeed * 0.25, 0.0, 1.8);
      float waveA = sin(uTime * (2.6 * speedBoost) + position.y * 4.2 + position.x * 4.6);
      float waveB = cos(uTime * (4.0 * speedBoost) - position.z * 5.0 + position.y * 2.2) * 0.45;
      float flutter = (waveA + waveB) * uClothSway * hemWeight * (0.65 + 0.35 * speedBoost);
      animatedPos.x += flutter;
      animatedPos.z += flutter * 0.72;
    }

    #ifdef USE_INSTANCING
      vec3 instOrigin = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
      float effWind = uWindStrength * uWindGlobalMultiplier;
      if (effWind > 0.0001) {
        float bendWeight = vHeightT * vHeightT;
        float phaseA = uTime * uWindSpeed + instOrigin.x * 0.37 + instOrigin.z * 0.29;
        float phaseB = uTime * (uWindSpeed * 1.65) - instOrigin.x * 0.71 + instOrigin.z * 0.53;
        float gust = (sin(phaseA) + cos(phaseB) * 0.35) * effWind * bendWeight;
        animatedPos.x += gust;
        animatedPos.z += gust * 0.6;
        animatedPos.y -= abs(gust) * 0.18;
      }
      // Deterministic instance-stable offset so adjacent instanced trees/rocks vary organically
      stablePos = position + instOrigin * 0.17;
      animatedPos = instanceMatrix * animatedPos;
      animatedNormal = mat3(instanceMatrix) * animatedNormal;
    #else
      float effWind = uWindStrength * uWindGlobalMultiplier;
      if (effWind > 0.0001) {
        float bendWeight = vHeightT * vHeightT;
        float gust = sin(uTime * uWindSpeed + position.x * 0.8 + position.z * 0.8) * effWind * bendWeight;
        animatedPos.x += gust;
        animatedPos.z += gust * 0.55;
      }
    #endif

    #ifdef USE_INSTANCING_COLOR
      instCol = instanceColor;
    #endif

    vec4 worldPosition = modelMatrix * animatedPos;
    vWorldPos = worldPosition.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * animatedNormal);
    vStablePos = stablePos;
    vStableNormal = normalize(stableNormal);
    vInstanceColor = instCol;
    vViewDist = length(cameraPosition - worldPosition.xyz);

    gl_Position = projectionMatrix * viewMatrix * worldPosition;
  }
`;

const ASCII_WORLD_FRAG = /* glsl */ `
  precision highp float;

  #define MAX_POINT_LIGHTS ${MAX_SURFACE_POINT_LIGHTS}

  uniform sampler2D uGlyphAtlas;
  uniform float uGlyphCount;

  uniform float uDensity;
  uniform float uGlobalDensityMultiplier;
  uniform float uContrast;
  uniform float uGamma;
  uniform vec3 uPrimaryColor;
  uniform vec3 uSecondaryColor;
  uniform float uLightIntensity;
  uniform float uCharScale;
  uniform float uGlyphVariation;
  uniform float uLightResponse;
  uniform float uOpacity;
  uniform float uEmissiveLift;
  uniform float uUnderlayStrength;
  uniform float uEdgeBoost;
  uniform float uWetSpecularity;

  uniform vec3 uRimColor;
  uniform float uRimStrength;
  uniform float uRimPower;
  uniform float uMinGlyph;
  uniform float uMaxGlyph;
  uniform float uGlyphSharpness;
  uniform float uSpaceMode; // 0.0 = world triplanar, 1.0 = local triplanar, 2.0 = uv
  uniform vec2 uUvTileScale;
  uniform float uRawMode;

  uniform vec3 uDirLightDir;
  uniform vec3 uDirLightColor;
  uniform float uDirLightIntensity;

  uniform vec3 uHemiSkyColor;
  uniform vec3 uHemiGroundColor;
  uniform float uHemiIntensity;

  uniform int uPointLightCount;
  uniform vec3 uPointLightPos[MAX_POINT_LIGHTS];
  uniform vec3 uPointLightColor[MAX_POINT_LIGHTS];
  uniform float uPointLightDistance[MAX_POINT_LIGHTS];
  uniform float uPointLightDecay[MAX_POINT_LIGHTS];

  uniform vec3 uFogColor;
  uniform float uFogDensity;

  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying vec3 vStablePos;
  varying vec3 vStableNormal;
  varying vec3 vInstanceColor;
  varying float vViewDist;
  varying float vHeightT;

  // Pure deterministic spatial hash (zero time dependence -> zero flickering)
  float stableHash21(vec2 p) {
    vec2 q = fract(p * vec2(127.13, 311.71));
    q += dot(q, q + 34.47);
    return fract(q.x * q.y);
  }

  // Ordered 4x4 Bayer dithering matrix (Grainrad-style smooth tonal quantization without banding)
  float bayer4x4(vec2 cell) {
    vec2 c = mod(floor(cell), 4.0);
    int x = int(c.x);
    int y = int(c.y);
    int idx = y * 4 + x;
    if (idx == 0)  return  0.0 / 16.0;
    if (idx == 1)  return  8.0 / 16.0;
    if (idx == 2)  return  2.0 / 16.0;
    if (idx == 3)  return 10.0 / 16.0;
    if (idx == 4)  return 12.0 / 16.0;
    if (idx == 5)  return  4.0 / 16.0;
    if (idx == 6)  return 14.0 / 16.0;
    if (idx == 7)  return  6.0 / 16.0;
    if (idx == 8)  return  3.0 / 16.0;
    if (idx == 9)  return 11.0 / 16.0;
    if (idx == 10) return  1.0 / 16.0;
    if (idx == 11) return  9.0 / 16.0;
    if (idx == 12) return 15.0 / 16.0;
    if (idx == 13) return  7.0 / 16.0;
    if (idx == 14) return 13.0 / 16.0;
    return 5.0 / 16.0;
  }

  vec2 projectStableAsciiCoords(vec3 worldPos, vec3 worldNormal, vec3 stablePos, vec3 stableNormal, vec2 uv) {
    float effFreq = (uDensity * uGlobalDensityMultiplier) / max(uCharScale, 0.05);

    if (uSpaceMode > 1.5) {
      return uv * uUvTileScale * effFreq;
    }

    vec3 p = uSpaceMode > 0.5 ? stablePos : worldPos;
    vec3 n = abs(uSpaceMode > 0.5 ? stableNormal : worldNormal);

    // Dominant-axis triplanar prevents double-exposed ghost glyphs on slopes and bevels
    if (n.y >= n.x && n.y >= n.z) {
      return p.xz * effFreq;
    } else if (n.x >= n.z) {
      return vec2(p.z, p.y) * effFreq;
    }
    return vec2(p.x, p.y) * effFreq;
  }

  void main() {
    vec3 N = normalize(vWorldNormal);
    if (!gl_FrontFacing) N = -N;
    vec3 V = normalize(cameraPosition - vWorldPos);

    // 1. Directional Moonlight with subtle wrap so nocturnal 3D forms retain crisp silhouettes
    vec3 Ldir = normalize(uDirLightDir);
    float ndotl = max(dot(N, Ldir), 0.0);
    float wrapped = clamp(dot(N, Ldir) * 0.6 + 0.4, 0.0, 1.0);
    vec3 dirContrib = uDirLightColor * uDirLightIntensity * mix(ndotl, wrapped, 0.32);

    vec3 Hdir = normalize(Ldir + V);
    vec3 specLight = uDirLightColor * pow(max(dot(N, Hdir), 0.0), 26.0) * uWetSpecularity * 0.42;

    // 2. Hemisphere Night Sky / Ground Ambient Fill
    float hemiMix = N.y * 0.5 + 0.5;
    vec3 hemiContrib = mix(uHemiGroundColor, uHemiSkyColor, hemiMix) * uHemiIntensity;

    // 3. Up to 12 Dynamic Point Lights (Sanctuary Lanterns, Camp Beacons, Player Charm)
    vec3 pointContrib = vec3(0.0);
    float warmEnergy = 0.0;
    for (int i = 0; i < MAX_POINT_LIGHTS; i++) {
      if (i >= uPointLightCount) break;
      vec3 toLight = uPointLightPos[i] - vWorldPos;
      float dist = length(toLight);
      float maxDist = max(uPointLightDistance[i], 0.001);
      if (dist < maxDist) {
        vec3 Lp = toLight / max(dist, 0.0001);
        float pNdotL = max(dot(N, Lp), 0.0);
        float normDist = clamp(dist / maxDist, 0.0, 1.0);
        float falloff = pow(1.0 - normDist * normDist, 2.0);
        float atten = falloff / (1.0 + pow(dist, max(uPointLightDecay[i], 1.0)) * 0.14);
        vec3 contrib = uPointLightColor[i] * (pNdotL * 0.8 + 0.2) * atten;
        pointContrib += contrib;

        float warmth = smoothstep(0.0, 0.35, uPointLightColor[i].r - uPointLightColor[i].b * 0.8);
        warmEnergy += dot(contrib, vec3(0.3, 0.59, 0.11)) * warmth;

        if (uWetSpecularity > 0.02) {
          vec3 Hp = normalize(Lp + V);
          specLight += uPointLightColor[i] * pow(max(dot(N, Hp), 0.0), 22.0) * atten * uWetSpecularity * 0.28;
        }
      }
    }

    // 4. Fresnel Silhouette + Curvature Relief Highlight
    float fresnel = pow(1.0 - max(dot(N, V), 0.0), max(uRimPower, 1.0));
    float normalCurv = clamp(length(fwidth(N)) * 2.2, 0.0, 1.0);
    float edgeRelief = clamp(normalCurv * 0.78 + fresnel * 0.58, 0.0, 1.0) * uEdgeBoost;
    vec3 rimContrib = uRimColor * fresnel * uRimStrength;

    vec3 physicalLight = (hemiContrib + dirContrib + pointContrib + specLight) * uLightIntensity;
    vec3 effectiveLight = mix(vec3(uLightIntensity * 0.55), physicalLight, clamp(uLightResponse, 0.0, 1.0));
    vec3 tintedPrimary = uPrimaryColor * vInstanceColor;

    // Clean 3D Lighting Input (active in PURE_ASCII, MATRIX, RAW_3D, WIREFRAME — zero double-ASCII!)
    if (uRawMode > 0.5) {
      float warmBoostRaw = clamp(warmEnergy * 0.22, 0.0, 0.28);
      vec3 edgeAccent = mix(uRimColor, vec3(1.0, 0.86, 0.60), clamp(warmEnergy * 0.9, 0.0, 1.0)) * (edgeRelief * 0.22);
      vec3 rawCol =
        mix(uSecondaryColor, tintedPrimary, 0.92) * (effectiveLight * (1.1 + warmBoostRaw)) +
        rimContrib * 1.12 +
        edgeAccent;
      if (uEmissiveLift > 0.01) {
        rawCol += tintedPrimary * (uEmissiveLift * 1.25);
      } else {
        rawCol = min(rawCol, vec3(0.88));
      }
      float rawFog = 1.0 - exp(-uFogDensity * uFogDensity * vViewDist * vViewDist);
      gl_FragColor = vec4(mix(rawCol, uFogColor, clamp(rawFog, 0.0, 1.0)), uOpacity);
      return;
    }

    // 5. Stable Surface/World-Space ASCII Projection
    vec2 asciiCoord = projectStableAsciiCoords(vWorldPos, N, vStablePos, vStableNormal, vUv);
    vec2 cellId = floor(asciiCoord);
    vec2 localUv = fract(asciiCoord);

    // Distance comfort attenuation prevents shimmering and eye fatigue across open terrain
    float comfortFade = 1.0 - smoothstep(14.0, 40.0, vViewDist);

    // Multi-scale deterministic cell variation breaks repetitive tiling without temporal flicker
    float hFine = stableHash21(cellId);
    float hMid = stableHash21(floor(cellId * 0.5));
    float hCoarse = stableHash21(floor(cellId * 0.25));
    float spatialVar = ((hFine * 0.56 + hMid * 0.26 + hCoarse * 0.18) - 0.5) * uGlyphVariation * (0.35 + 0.65 * comfortFade);

    vec3 litSurface = tintedPrimary * effectiveLight + rimContrib + tintedPrimary * (uEmissiveLift * 0.55);
    vec3 materialUnderlay =
      uSecondaryColor * (0.58 + 0.62 * (hemiContrib + dirContrib * 0.55 + pointContrib * 0.62)) +
      litSurface * (0.48 * clamp(uUnderlayStrength + 0.18, 0.25, 1.0)) +
      specLight * 0.52;
    if (uEmissiveLift <= 0.01) {
      materialUnderlay = min(materialUnderlay, vec3(0.62));
    }

    float rawLuma = dot(litSurface, vec3(0.2126, 0.7152, 0.0722));
    float warmBoost = clamp(warmEnergy * 0.3, 0.0, 0.32);
    float reliefBoost = edgeRelief * 0.26 * (0.35 + 0.65 * comfortFade);
    float baseCalibrated = pow(max(rawLuma, 0.0), uGamma) * uContrast;
    float calibratedLuma = clamp(
      mix(baseCalibrated * 0.72, baseCalibrated + warmBoost + reliefBoost, 0.45 + 0.55 * comfortFade) + spatialVar,
      0.0,
      1.0
    );

    // Quantize luminance to glyph band [uMinGlyph, uMaxGlyph]
    float maxAllowed = max(uGlyphCount - 1.0, 0.0);
    float minIdx = clamp(floor(uMinGlyph), 0.0, maxAllowed);
    float maxIdx = clamp(floor(uMaxGlyph), minIdx, maxAllowed);
    float span = max(maxIdx - minIdx + 1.0, 1.0);
    float bayerBias = (bayer4x4(cellId) - 0.5) * (0.80 / span) * (0.45 + 0.55 * comfortFade);
    float glyphIdx = minIdx + floor(clamp(calibratedLuma + bayerBias, 0.0, 0.9999) * span);

    // Inset UV inside glyph cell + derivative-aware AA eliminates mip bleeding & motion shimmer
    vec2 safeUv = mix(vec2(0.05), vec2(0.95), localUv);
    vec2 atlasUv = vec2((glyphIdx + safeUv.x) / max(uGlyphCount, 1.0), safeUv.y);

    float atlasSample = texture2D(uGlyphAtlas, atlasUv).r;
    float glyphFootprint = max(length(dFdx(asciiCoord)), length(dFdy(asciiCoord)));
    float effSharpness = uGlyphSharpness * (0.50 + 0.50 * comfortFade);
    float halfEdge = clamp(mix(0.24, 0.06, clamp(effSharpness, 0.0, 1.0)) + glyphFootprint * 0.11, 0.045, 0.36);
    float glyphMask = smoothstep(0.5 - halfEdge, 0.5 + halfEdge, atlasSample);

    float warmMix = clamp(warmEnergy * 1.1, 0.0, 1.0);
    vec3 tempTint = mix(vec3(0.89, 0.96, 1.06), vec3(1.1, 0.95, 0.77), warmMix);
    vec3 edgeInkLift = mix(uRimColor, vec3(1.0, 0.86, 0.64), warmMix * 0.6) * (edgeRelief * 0.22);

    // Keep standard world materials strictly below selective bloom threshold (0.88),
    // while allowing EFFECT materials with uEmissiveLift > 0 to cross into HDR bloom cleanly.
    vec3 inkColor = (litSurface * 1.34 + tintedPrimary * 0.12 + edgeInkLift) * tempTint;
    if (uEmissiveLift > 0.01) {
      inkColor = inkColor + tintedPrimary * uEmissiveLift;
    } else {
      inkColor = min(inkColor, vec3(0.84));
    }

    float inkVisibility =
      smoothstep(0.015, 0.09, calibratedLuma + uEmissiveLift * 0.25) * (0.4 + 0.6 * comfortFade);
    vec3 solidBase = materialUnderlay * mix(1.0, 0.78, (1.0 - glyphMask) * comfortFade * 0.45);
    vec3 composed = mix(solidBase, inkColor, clamp(glyphMask * inkVisibility * 0.82, 0.0, 0.90));

    // 6. Native FogExp2 Distance Attenuation
    float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vViewDist * vViewDist);
    vec3 finalCol = mix(composed, uFogColor, clamp(fogFactor, 0.0, 1.0));

    float outAlpha = uOpacity;
    if (uOpacity < 0.99) {
      outAlpha = clamp(uOpacity * (0.35 + glyphMask * 0.65), 0.0, 1.0);
      if (outAlpha < 0.03) discard;
    }

    gl_FragColor = vec4(finalCol, outAlpha);
  }
`;

function spaceModeToFloat(mode: AsciiWorldSpaceMode | undefined): number {
  if (mode === 'local') return 1.0;
  if (mode === 'uv') return 2.0;
  return 0.0;
}

/**
 * Full-ASCII 3D World Material reusing GlyphAtlasGenerator and SceneLightRegistry.
 * Features light-guided glyph density/temperature, shaded material underlays, Fresnel +
 * curvature edge relief, distance comfort fade, wind/cloth vertex deformation, and instancing.
 */
export class AsciiWorldMaterial extends THREE.ShaderMaterial {
  private readonly lightRegistry: SceneLightRegistry;
  private disposed = false;

  constructor(options: AsciiWorldMaterialOptions) {
    const maxIndex = Math.max(0, options.atlas.glyphCount - 1);
    const uvScale = options.uvTileScale ?? [4, 4];
    const isTransparent = options.opacity < 0.999;

    const pointPos = Array.from({ length: MAX_SURFACE_POINT_LIGHTS }, () => new THREE.Vector3());
    const pointCol = Array.from({ length: MAX_SURFACE_POINT_LIGHTS }, () => new THREE.Color(0, 0, 0));
    const pointDist = new Float32Array(MAX_SURFACE_POINT_LIGHTS);
    const pointDecay = new Float32Array(MAX_SURFACE_POINT_LIGHTS);
    pointDecay.fill(1.5);

    super({
      vertexShader: ASCII_WORLD_VERT,
      fragmentShader: ASCII_WORLD_FRAG,
      side: options.side ?? (options.doubleSided ? THREE.DoubleSide : THREE.FrontSide),
      transparent: isTransparent,
      depthWrite: !isTransparent,
      toneMapped: false,
      uniforms: {
        uTime: { value: 0 },
        uWindStrength: { value: options.windStrength ?? 0.0 },
        uWindSpeed: { value: options.windSpeed ?? 1.85 },
        uWindGlobalMultiplier: { value: 1.0 },
        uClothSway: { value: options.clothSway ?? 0.0 },
        uMoveSpeed: { value: 0.0 },

        uGlyphAtlas: { value: options.atlas.surfaceTexture },
        uGlyphCount: { value: options.atlas.glyphCount },

        uDensity: { value: options.density },
        uGlobalDensityMultiplier: { value: 1.38 },
        uContrast: { value: options.contrast },
        uGamma: { value: options.gamma },
        uPrimaryColor: { value: new THREE.Color(options.primaryColor) },
        uSecondaryColor: { value: new THREE.Color(options.secondaryColor) },
        uLightIntensity: { value: options.lightIntensity },
        uCharScale: { value: Math.max(0.05, options.charScale) },
        uGlyphVariation: { value: options.glyphVariation },
        uLightResponse: { value: options.lightResponse },
        uOpacity: { value: options.opacity },
        uEmissiveLift: { value: options.emissiveLift ?? 0.0 },
        uUnderlayStrength: { value: options.underlayStrength ?? 0.72 },
        uEdgeBoost: { value: options.edgeBoost ?? 0.55 },
        uWetSpecularity: { value: options.wetSpecularity ?? 0.18 },

        uRimColor: { value: new THREE.Color(options.rimColor ?? options.primaryColor) },
        uRimStrength: { value: options.rimStrength ?? 0.28 },
        uRimPower: { value: options.rimPower ?? 2.8 },
        uMinGlyph: { value: Math.min(options.minGlyph ?? 2, maxIndex) },
        uMaxGlyph: { value: Math.min(options.maxGlyph ?? maxIndex, maxIndex) },
        uGlyphSharpness: { value: options.glyphSharpness ?? 0.68 },
        uSpaceMode: { value: spaceModeToFloat(options.spaceMode) },
        uUvTileScale: { value: new THREE.Vector2(uvScale[0], uvScale[1]) },
        uRawMode: { value: 1.0 },

        uDirLightDir: { value: options.lightRegistry.dirLightDir.clone() },
        uDirLightColor: { value: options.lightRegistry.dirLightColor.clone() },
        uDirLightIntensity: { value: options.lightRegistry.dirLightIntensity },

        uHemiSkyColor: { value: options.lightRegistry.hemiSkyColor.clone() },
        uHemiGroundColor: { value: options.lightRegistry.hemiGroundColor.clone() },
        uHemiIntensity: { value: options.lightRegistry.hemiIntensity },

        uPointLightCount: { value: 0 },
        uPointLightPos: { value: pointPos },
        uPointLightColor: { value: pointCol },
        uPointLightDistance: { value: pointDist },
        uPointLightDecay: { value: pointDecay },

        uFogColor: { value: options.lightRegistry.fogColor.clone() },
        uFogDensity: { value: options.lightRegistry.fogDensity },
      },
    });

    this.lightRegistry = options.lightRegistry;
    this.lightRegistry.applyToUniforms(this.uniforms);
  }

  public setMoveSpeed(speed: number): void {
    this.uniforms.uMoveSpeed.value = Math.max(0, speed);
  }

  public setGlobalDensityMultiplier(multiplier: number): void {
    this.uniforms.uGlobalDensityMultiplier.value = Math.max(0.25, Math.min(3.0, multiplier));
  }

  public setContrastGamma(contrast: number, gamma: number): void {
    this.uniforms.uContrast.value = Math.max(0.4, Math.min(3.0, contrast));
    this.uniforms.uGamma.value = Math.max(0.35, Math.min(2.2, gamma));
  }

  public setWindGlobalMultiplier(multiplier: number): void {
    this.uniforms.uWindGlobalMultiplier.value = Math.max(0.0, Math.min(3.0, multiplier));
  }

  public setRawMode(raw: boolean): void {
    this.uniforms.uRawMode.value = raw ? 1.0 : 0.0;
  }

  public update(_dt: number, elapsedTime: number): void {
    if (this.disposed) return;
    this.uniforms.uTime.value = elapsedTime;
    this.lightRegistry.applyToUniforms(this.uniforms);
  }

  public override dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    super.dispose();
  }
}
