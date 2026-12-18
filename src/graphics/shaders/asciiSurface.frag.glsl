precision highp float;

// Color-Space Contract (Kuroji-Samurai):
// - Evaluates lighting and outputs linear HDR values (`toneMapped: false`).
// - Per-material `uGamma` and `uContrast` calibrate ASCII glyph-ramp selection luminance ONLY.
// - Final `uExposure`, `softHdrShoulder`, `uVignetteIntensity`, `uGrainIntensity`, and
//   linear->sRGB encoding (`pow(1/2.2)`) are applied once in `FinalAsciiOutputShader` (`Renderer.ts`).

#define MAX_POINT_LIGHTS 12

uniform sampler2D uGlyphAtlas;
uniform float uGlyphCount;

uniform vec2 uTileScale;
uniform float uDensityMultiplier;
uniform float uUseTriplanar;
uniform float uMappingMode; // 0.0 = UV, 1.0 = World Triplanar, 2.0 = Polar/Radial XZ (gat hat)
uniform float uTriplanarScale;
uniform float uMinGlyph;
uniform float uMaxGlyph;
uniform float uGlyphSharpness;
uniform float uCellJitter;
uniform float uContrast;
uniform float uGamma;
uniform float uRawMode;
uniform float uUnderlayStrength;
uniform float uEdgeBoost;
uniform float uWetSpecularity;
uniform float uWetPuddleReflect;
uniform float uLumScale;
uniform float uAlphaOpacity;

uniform float uHasMap;
uniform sampler2D uMap;
uniform float uHasNormalMap;
uniform sampler2D uNormalMap;
uniform float uNormalScale;
uniform float uHasRoughnessMap;
uniform sampler2D uRoughnessMap;

uniform float uClothFolds;
uniform float uFoldContrast;
uniform vec3 uBaseColor;
uniform vec3 uBgColor;
uniform vec3 uUnderlayColor;
uniform vec3 uRimColor;
uniform float uRimStrength;
uniform float uRimPower;
uniform vec3 uAccentColor;
uniform float uAccentStrength;

uniform float uAutoZoneFromAlbedo;
uniform float uArmorZoneId; // 0 = default, 1 = crimson, 2 = indigo, 3 = gold, 4 = iron
uniform float uCrimsonGlow;
uniform float uIndigoGlow;
uniform float uMetallicSheen;
uniform float uOdoshiBands;
uniform float uSelfEmissive;
uniform float uHitFlash;
uniform vec3 uHitFlashColor;
uniform float uDissolve;
uniform float uAsciiConvert;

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

uniform float uCameraFadeEnabled;
uniform vec3 uPlayerWorldPos;
uniform float uFadeRadius;

uniform sampler2D uFakeShadowMap;
uniform vec2 uFakeShadowCenter;
uniform float uFakeShadowExtent;

uniform sampler2D uSceneDepthTexture;
uniform vec2 uCompositeResolution;
uniform float uUseExternalDepth;

varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vLocalPos;
varying vec3 vInstanceColor;
varying float vViewDist;
varying vec3 vVertColor;
varying float vFoldCrest;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

// Ordered 4x4 Bayer dithering matrix centered in (0, 1) (mean = 0.5, zero bias on centered offset)
float bayer4x4(vec2 cell) {
  vec2 c = mod(floor(cell), 4.0);
  int x = int(c.x);
  int y = int(c.y);
  int idx = y * 4 + x;
  float v = 5.0;
  if (idx == 0)       v =  0.0;
  else if (idx == 1)  v =  8.0;
  else if (idx == 2)  v =  2.0;
  else if (idx == 3)  v = 10.0;
  else if (idx == 4)  v = 12.0;
  else if (idx == 5)  v =  4.0;
  else if (idx == 6)  v = 14.0;
  else if (idx == 7)  v =  6.0;
  else if (idx == 8)  v =  3.0;
  else if (idx == 9)  v = 11.0;
  else if (idx == 10) v =  1.0;
  else if (idx == 11) v =  9.0;
  else if (idx == 12) v = 15.0;
  else if (idx == 13) v =  7.0;
  else if (idx == 14) v = 13.0;
  return (v + 0.5) / 16.0;
}

vec3 safeNormalize(vec3 v, vec3 fallback) {
  float lenSq = dot(v, v);
  return lenSq > 1e-8 ? v * inversesqrt(lenSq) : fallback;
}

float valueNoise2D(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float terrainOrganicNoise(vec2 wp) {
  float n1 = valueNoise2D(wp * 0.34);
  float n2 = valueNoise2D(wp * 1.15 + vec2(13.7, 29.1));
  return n1 * 0.64 + n2 * 0.36;
}

float sampleFakeShadow(vec2 worldXZ) {
  vec2 rel = (worldXZ - uFakeShadowCenter) / max(uFakeShadowExtent, 0.001);
  vec2 suv = rel + 0.5;
  float edgeDist = max(abs(rel.x), abs(rel.y));
  float borderMask = 1.0 - smoothstep(0.42, 0.50, edgeDist);
  if (borderMask <= 0.001) return 1.0;
  float s = texture2D(uFakeShadowMap, clamp(suv, vec2(0.004), vec2(0.996))).r;
  return mix(1.0, s, borderMask);
}

// Analytic cotangent-frame normal perturbation via screen-space derivatives (seam-safe for .glb meshes)
vec3 perturbNormalScreenSpace(vec3 geomN, vec3 worldPos, vec2 texUv, vec3 mapNormal, float scale) {
  vec3 dPosX = dFdx(worldPos);
  vec3 dPosY = dFdy(worldPos);
  vec2 dUvX = dFdx(texUv);
  vec2 dUvY = dFdy(texUv);

  vec3 dp2perp = cross(dPosY, geomN);
  vec3 dp1perp = cross(geomN, dPosX);
  vec3 T = dp2perp * dUvX.x + dp1perp * dUvY.x;
  vec3 B = dp2perp * dUvX.y + dp1perp * dUvY.y;

  float maxTB = max(dot(T, T), dot(B, B));
  if (maxTB < 1e-8) return geomN;
  float invMax = inversesqrt(maxTB + 1e-6);
  vec3 nSample = mapNormal * 2.0 - 1.0;
  nSample.xy *= clamp(scale, 0.0, 2.5);
  return safeNormalize(geomN + (T * nSample.x + B * nSample.y) * invMax, geomN);
}

vec2 computeSurfaceCoords(
  vec3 worldPos,
  vec3 localPos,
  vec3 worldNormal,
  vec2 uv,
  out float footprintScale
) {
  // Polar/radial ASCII projection around local Y axis (circular kasa/gat hat)
  if (uMappingMode > 1.5) {
    float r = length(localPos.xz);
    float angle = atan(localPos.z, localPos.x) / 6.2831853 + 0.5;
    vec2 coord = vec2(angle * uTileScale.x, r * uTileScale.y) * uDensityMultiplier;
    vec2 dirXZ = localPos.xz / max(r, 0.001);
    float dAng = length(fwidth(dirXZ)) * uTileScale.x * uDensityMultiplier * 0.16;
    float dRad = length(fwidth(localPos.xz)) * uTileScale.y * uDensityMultiplier;
    footprintScale = max(dAng, dRad);
    return coord;
  }

  // World-space dominant-axis triplanar projection (stones, roofs, terrain)
  if (uMappingMode > 0.5 || uUseTriplanar > 0.5) {
    vec3 absN = abs(worldNormal);
    float scale = uTriplanarScale * uDensityMultiplier;
    vec2 coord;
    if (absN.y >= absN.x && absN.y >= absN.z) {
      coord = worldPos.xz * scale;
    } else if (absN.x >= absN.z) {
      coord = vec2(worldPos.z, worldPos.y) * scale;
    } else {
      coord = vec2(worldPos.x, worldPos.y) * scale;
    }
    vec2 dx = dFdx(coord);
    vec2 dy = dFdy(coord);
    footprintScale = max(length(dx), length(dy));
    return coord;
  }

  vec2 uvCoord = uv * uTileScale * uDensityMultiplier;
  footprintScale = max(length(dFdx(uvCoord)), length(dFdy(uvCoord)));
  return uvCoord;
}

void main() {
  if (uUseExternalDepth > 0.5) {
    vec2 screenUv = gl_FragCoord.xy / max(uCompositeResolution, vec2(1.0));
    float sceneDepth = texture2D(uSceneDepthTexture, screenUv).r;
    if (gl_FragCoord.z > sceneDepth + 0.00018) discard;
  }

  // ARPG Isometric Camera Occlusion Cutout (Bayer 4x4 ordered dither window around samurai)
  if (uCameraFadeEnabled > 0.5) {
    vec3 focusPos = uPlayerWorldPos + vec3(0.0, 1.2, 0.0);
    vec3 seg = focusPos - cameraPosition;
    float segLenSq = max(dot(seg, seg), 1e-4);
    float t = dot(vWorldPos - cameraPosition, seg) / segLenSq;
    if (t > 0.08 && t < 0.94) {
      vec3 closestPt = cameraPosition + seg * t;
      float perpDist = length(vWorldPos - closestPt);
      float radius = max(uFadeRadius, 0.05);
      if (perpDist < radius) {
        float fadeAmount = 1.0 - smoothstep(radius * 0.28, radius, perpDist);
        float segMask = smoothstep(0.08, 0.16, t) * (1.0 - smoothstep(0.86, 0.94, t));
        float cutoutStrength = fadeAmount * segMask;
        if (cutoutStrength > bayer4x4(gl_FragCoord.xy)) {
          discard;
        }
      }
    }
  }

  vec3 geomN = safeNormalize(vWorldNormal, vec3(0.0, 1.0, 0.0));
  if (!gl_FrontFacing) geomN = -geomN;

  vec2 texUv = uMappingMode > 0.5 && uMappingMode < 1.5
    ? (abs(geomN.y) >= abs(geomN.x) && abs(geomN.y) >= abs(geomN.z)
        ? vWorldPos.xz * 0.25
        : (abs(geomN.x) >= abs(geomN.z) ? vWorldPos.zy * 0.25 : vWorldPos.xy * 0.25))
    : vUv;

  vec3 N = geomN;
  if (uHasNormalMap > 0.5) {
    vec3 mapN = texture2D(uNormalMap, texUv).xyz;
    N = perturbNormalScreenSpace(geomN, vWorldPos, texUv, mapN, uNormalScale);
  }

  vec3 V = safeNormalize(cameraPosition - vWorldPos, vec3(0.0, 0.0, 1.0));

  float roughSample = 0.65;
  if (uHasRoughnessMap > 0.5) {
    roughSample = texture2D(uRoughnessMap, texUv).g;
  }
  float wetFactor = clamp((1.0 - roughSample * 0.65) * uWetSpecularity, 0.0, 1.0);

  vec3 mapAlbedo = vec3(1.0);
  if (uHasMap > 0.5) {
    mapAlbedo = texture2D(uMap, texUv).rgb;
  }

  // 1. Directional Moonlight (cool teal-blue key from upper-left quadrant)
  vec3 Ldir = safeNormalize(uDirLightDir, vec3(0.0, 1.0, 0.0));
  float ndotl = max(dot(N, Ldir), 0.0);
  float wrappedNdotL = clamp(dot(N, Ldir) * 0.62 + 0.38, 0.0, 1.0);
  vec3 directLight = uDirLightColor * uDirLightIntensity * mix(ndotl, wrappedNdotL, 0.3);

  vec3 Hdir = safeNormalize(Ldir + V, N);
  float specDir = pow(max(dot(N, Hdir), 0.0), mix(18.0, 38.0, 1.0 - roughSample)) * wetFactor;
  vec3 specLight = uDirLightColor * specDir * 0.52;

  // 2. Nocturnal Hemisphere Ambient Fill + Projected Fake Shadow Modulation (floor lifted to prevent pitch-black crush)
  float hemiMix = N.y * 0.5 + 0.5;
  vec3 ambientLight = mix(uHemiGroundColor, uHemiSkyColor, hemiMix) * uHemiIntensity;

  float fakeShadow = sampleFakeShadow(vWorldPos.xz);
  float shadowMul = mix(0.36, 1.0, fakeShadow);
  ambientLight *= shadowMul;
  directLight *= shadowMul;
  specLight *= shadowMul;

  // Wet reflective flagstone puddle mask (smooth wet pools catch warm braziers & cyan/violet spells)
  float puddleMask = 0.0;
  vec3 puddleReflectSum = vec3(0.0);
  if (uWetPuddleReflect > 0.01) {
    float upMask = smoothstep(0.55, 0.92, geomN.y);
    float puddleNoise = valueNoise2D(vWorldPos.xz * 0.42) * 0.65 + valueNoise2D(vWorldPos.xz * 1.35 + vec2(7.3, 19.1)) * 0.35;
    float mortarDry = smoothstep(0.18, 0.42, roughSample);
    puddleMask = smoothstep(0.40, 0.65, puddleNoise) * upMask * (1.0 - mortarDry * 0.45) * clamp(uWetPuddleReflect, 0.0, 1.5);
    if (puddleMask > 0.01) {
      vec3 puddleN = safeNormalize(mix(N, vec3(0.0, 1.0, 0.0), 0.78), vec3(0.0, 1.0, 0.0));
      vec3 puddleHdir = safeNormalize(Ldir + V, puddleN);
      float moonPuddleSpec = pow(max(dot(puddleN, puddleHdir), 1e-4), 76.0);
      puddleReflectSum += uDirLightColor * moonPuddleSpec * 0.38 * puddleMask * shadowMul;
    }
  }

  // 3. Up to 12 Dynamic Scene PointLights (continuous zero-cutoff radial falloff, organic halos)
  vec3 pointLightSum = vec3(0.0);
  float warmEnergy = 0.0;
  for (int i = 0; i < MAX_POINT_LIGHTS; i++) {
    if (i >= uPointLightCount) break;
    vec3 toLight = uPointLightPos[i] - vWorldPos;
    float maxDist = max(uPointLightDistance[i], 0.001);
    float distSq = dot(toLight, toLight);
    if (distSq >= maxDist * maxDist) continue;

    float dist = sqrt(distSq);
    float normDist = dist / maxDist;
    // Smooth window approaches 0 with zero slope at normDist = 1.0 (no abrupt bubble ring at maxDist)
    float w = 1.0 - normDist * normDist;
    float smoothFalloff = w * w;
    if (smoothFalloff <= 1e-4) continue;

    float atten = smoothFalloff / (1.0 + pow(max(dist, 0.001), max(uPointLightDecay[i], 1.0)) * 0.14);
    if (atten <= 1e-4) continue;

    vec3 Lp = toLight / max(dist, 0.0001);
    float pNdotL = max(dot(N, Lp), 0.0);
    vec3 contrib = uPointLightColor[i] * (pNdotL * 0.78 + 0.22) * atten;
    pointLightSum += contrib;

    float warmth = smoothstep(0.0, 0.35, uPointLightColor[i].r - uPointLightColor[i].b * 0.8);
    warmEnergy += dot(contrib, vec3(0.3, 0.59, 0.11)) * warmth;

    if (wetFactor > 0.02) {
      vec3 Hp = safeNormalize(Lp + V, N);
      float pSpec = pow(max(dot(N, Hp), 1e-4), 22.0) * atten * wetFactor;
      specLight += uPointLightColor[i] * pSpec * 0.36;
    }

    if (puddleMask > 0.01) {
      // Anisotropic wet-ground reflection weighted strictly by smoothFalloff so it fades to 0 before maxDist
      vec3 puddleN = safeNormalize(mix(N, vec3(0.0, 1.0, 0.0), 0.82), vec3(0.0, 1.0, 0.0));
      vec3 Rp = reflect(-V, puddleN);
      vec3 toFlat = safeNormalize(vec3(Lp.x, max(Lp.y, 0.08), Lp.z), vec3(0.0, 1.0, 0.0));
      float align = max(dot(Rp, toFlat), 0.0);
      float haloFalloff = smoothFalloff * smoothstep(1.0, 0.06, normDist);
      float streak = pow(max(align, 1e-4), 16.0) * haloFalloff * (0.55 + 0.45 * smoothFalloff);
      float closePool = haloFalloff * 0.28;
      puddleReflectSum += uPointLightColor[i] * (streak * 1.08 + closePool) * puddleMask;
    }
  }

  // Soft shoulder compression prevents multi-light overlaps from blooming into blocky cell bubbles
  vec3 softPointLight = pointLightSum / (vec3(1.0) + pointLightSum * 0.45);
  vec3 softPuddleReflect = puddleReflectSum / (vec3(1.0) + puddleReflectSum * 0.65);
  float softWarmEnergy = warmEnergy / (1.0 + warmEnergy * 0.75);

  // 4. Relief, Cloth Folds & Edge Highlighting (clamped against UV-seam normal spikes)
  float fresnel = pow(max(1.0 - max(dot(N, V), 0.0), 1e-4), max(uRimPower, 1.0));
  float geomCurv = min(length(fwidth(geomN)), 1.5);
  float normalMicroDelta = uHasNormalMap > 0.5 ? min(length(N - geomN) * 0.72, 0.85) : 0.0;
  float normalCurv = clamp(geomCurv * 2.4 + normalMicroDelta, 0.0, 1.0);
  float edgeRelief = clamp(normalCurv * 0.82 + fresnel * 0.58, 0.0, 1.0) * uEdgeBoost;

  vec3 totalLight = ambientLight + directLight + softPointLight + specLight + softPuddleReflect * 0.48;
  vec3 effBaseColor = uBaseColor;
  vec3 effBgColor = uBgColor;
  vec3 effUnderlayColor = uUnderlayColor;
  vec3 effRimColorBase = uRimColor;
  float effMetallic = uMetallicSheen;
  float effOdoshi = uOdoshiBands;
  float effEmissive = uSelfEmissive;
  float effZoneId = uArmorZoneId;

  // Automatic albedo-based zone classification for imported textured .glb SkinnedMeshes
  if (uAutoZoneFromAlbedo > 0.5) {
    vec3 a = mapAlbedo;
    bool isGold = a.r > 0.42 && a.g > 0.28 && a.b < a.g * 0.65 && (a.r - a.b) > 0.18 && a.g > a.r * 0.52;
    bool isCrimson = !isGold && a.r > a.g * 1.32 && a.r > a.b * 1.32 && a.r > 0.20;
    bool isIndigo = !isGold && !isCrimson && a.b > a.r * 1.30 && (a.b - a.r) > 0.10 && a.b > 0.18;
    if (isGold) {
      effZoneId = 3.0;
      effBaseColor = vec3(0.96, 0.77, 0.26);
      effBgColor = vec3(0.24, 0.15, 0.03);
      effUnderlayColor = vec3(0.22, 0.14, 0.03);
      effRimColorBase = vec3(1.0, 0.89, 0.52);
      effMetallic = 0.86;
      effOdoshi = 0.0;
      effEmissive = 0.18;
    } else if (isCrimson) {
      effZoneId = 1.0;
      effBaseColor = vec3(1.0, 0.28, 0.17);
      effBgColor = vec3(0.08, 0.015, 0.024);
      effUnderlayColor = vec3(0.06, 0.012, 0.02);
      effRimColorBase = vec3(1.0, 0.60, 0.25);
      effMetallic = 0.22;
      effOdoshi = 0.45;
      effEmissive = 0.34;
    } else if (isIndigo) {
      effZoneId = 2.0;
      effBaseColor = vec3(0.31, 0.82, 1.0);
      effBgColor = vec3(0.02, 0.04, 0.08);
      effUnderlayColor = vec3(0.018, 0.036, 0.075);
      effRimColorBase = vec3(0.55, 0.91, 1.0);
      effMetallic = 0.30;
      effOdoshi = 1.0;
      effEmissive = 0.28;
    } else {
      effZoneId = 4.0;
      effBaseColor = vec3(0.81, 0.89, 0.96);
      effBgColor = vec3(0.028, 0.038, 0.055);
      effUnderlayColor = vec3(0.022, 0.032, 0.048);
      effRimColorBase = vec3(0.92, 0.96, 1.0);
      effMetallic = 0.48;
      effOdoshi = 0.15;
      effEmissive = 0.14;
    }
  }

  float zoneGlowGain = effZoneId > 0.5 && effZoneId < 1.5
    ? uCrimsonGlow
    : (effZoneId > 1.5 && effZoneId < 2.5 ? uIndigoGlow : 1.0);

  vec3 tintedAlbedo = (uAutoZoneFromAlbedo > 0.5 ? effBaseColor * mix(vec3(1.0), mapAlbedo, 0.28) : effBaseColor * mapAlbedo) * vInstanceColor * vVertColor;
  float accentMask = 0.0;
  if (uAccentStrength > 0.01) {
    float hemBand = 1.0 - smoothstep(0.04, 0.27, vUv.y);
    float waistBand = exp(-pow((vUv.y - 0.50) / 0.042, 2.0)) * 0.78;
    float collarBand = smoothstep(0.90, 0.985, vUv.y) * 0.68;
    accentMask = clamp((hemBand + waistBand + collarBand) * uAccentStrength, 0.0, 1.0);
    tintedAlbedo = mix(tintedAlbedo, uAccentColor * vInstanceColor * vVertColor * mapAlbedo, accentMask);
  }

  float safeFoldCrest = clamp(vFoldCrest, -1.0, 1.0);
  float foldCrestPos = clamp(safeFoldCrest, 0.0, 1.0);
  float foldTrough = clamp(-safeFoldCrest, 0.0, 1.0);
  float safeFoldContrast = clamp(uFoldContrast, 0.0, 2.2);
  float foldAO = uClothFolds > 0.0001
    ? clamp(1.0 + (foldCrestPos * 0.34 - foldTrough * 0.78) * safeFoldContrast, 0.16, 1.44)
    : 1.0;

  vec3 effRimColor = mix(effRimColorBase, uAccentColor * 1.35 + vec3(0.18), accentMask * 0.55);
  vec3 rimLight = effRimColor * fresnel * uRimStrength * mix(1.0, foldAO, 0.45);

  // Clean 3D Lighting Input (used in PURE_ASCII, MATRIX, RAW_3D, WIREFRAME — zero double-ASCII!)
  if (uRawMode > 0.5) {
    float warmBoostRaw = clamp(softWarmEnergy * 0.22, 0.0, 0.28);
    vec3 edgeAccent = mix(effRimColor, vec3(1.0, 0.84, 0.58), clamp(softWarmEnergy * 0.95, 0.0, 1.0)) * (edgeRelief * 0.24);
    // Subtle nocturnal ambient floor preserves stone/ground readability against #030508 without washing out silhouettes
    vec3 nightReadFloor = tintedAlbedo * mix(0.04, 0.08, hemiMix) * shadowMul;
    vec3 rawLit = mix(effBgColor, tintedAlbedo, 0.92) * (totalLight * foldAO * (1.08 + warmBoostRaw) + effEmissive * 0.6 * zoneGlowGain) + nightReadFloor + rimLight * 1.08 + edgeAccent;
    rawLit = mix(rawLit, uHitFlashColor, clamp(uHitFlash * 0.85, 0.0, 0.9));
    rawLit = min(rawLit, vec3(1.18));
    float rawFog = 1.0 - exp(-uFogDensity * uFogDensity * vViewDist * vViewDist);
    vec3 rawOut = mix(rawLit, uFogColor, clamp(rawFog, 0.0, 1.0));
    gl_FragColor = vec4(rawOut, uAlphaOpacity);
    return;
  }

  // 5. Perspective 3D Surface-Space ASCII Cell Projection
  float cellFootprint = 0.0;
  vec2 surfCoord = computeSurfaceCoords(vWorldPos, vLocalPos, geomN, vUv, cellFootprint);
  vec2 cellId = floor(surfCoord);
  vec2 localUv = fract(surfCoord);

  // Distance comfort & derivative sub-pixel anti-shimmer blend
  float comfortFade = 1.0 - smoothstep(18.0, 48.0, vViewDist);
  float mipFade = 1.0 - smoothstep(0.68, 1.50, cellFootprint);
  float clarity = comfortFade * mipFade;

  float cellHash = hash21(cellId);
  float dissolveEdgeGlow = 0.0;
  if (uDissolve > 0.001) {
    if (cellHash < uDissolve) discard;
    dissolveEdgeGlow = 1.0 - smoothstep(uDissolve, min(1.0, uDissolve + 0.16), cellHash);
  }

  float cellNoise = (cellHash - 0.5) * uCellJitter * (0.35 + 0.65 * clarity);

  // Polar hat brim woven checkerboard modulation (matches iconic gat hat radial rings)
  float polarWeave = 0.0;
  if (uMappingMode > 1.5) {
    float checker = mod(cellId.x + cellId.y, 2.0);
    float radialRim = smoothstep(0.46, 0.57, length(vLocalPos.xz));
    polarWeave = (checker > 0.5 ? 0.14 : -0.28) + radialRim * 0.18;
  }

  // Horizontal odoshi lacing rhythm for Samurai armor plates (crimson lames & indigo steel rows)
  float odoshiMod = 0.0;
  if (effOdoshi > 0.01) {
    float rowParity = mod(cellId.y, 2.0);
    float seam = smoothstep(0.0, 0.18, localUv.y) * (1.0 - smoothstep(0.84, 1.0, localUv.y));
    odoshiMod = ((rowParity > 0.5 ? 0.13 : -0.09) + (seam - 0.5) * 0.10) * effOdoshi;
  }

  // Deep velvet ink-black solid volume underlay (linear 0.008 -> true dark charcoal in sRGB so ASCII typography pops like reference videos)
  vec3 litSurface = tintedAlbedo * (totalLight * foldAO + vec3(effEmissive * zoneGlowGain)) + rimLight;
  float solidSpec = pow(max(dot(N, Hdir), 1e-4), mix(22.0, 56.0, effMetallic)) * (0.24 + effMetallic * 0.68);
  vec3 metallicHighlight = mix(uDirLightColor, effRimColor, 0.45) * solidSpec * (0.28 + uWetSpecularity * 0.55);

  vec3 baseUnderlay = mix(effUnderlayColor, tintedAlbedo * 0.06, clamp(uUnderlayStrength, 0.0, 1.0));
  float solidFillWeight = effZoneId > 0.5 ? 0.18 : 0.14;
  vec3 materialUnderlay =
    baseUnderlay * (0.38 + 0.35 * (ambientLight + directLight * 0.25 + softPointLight * 0.32)) * mix(1.0, foldAO, 0.88) +
    litSurface * (solidFillWeight * clamp(uUnderlayStrength + 0.06, 0.04, 0.42) * clamp(uLumScale, 0.25, 1.15));

  if (effZoneId > 2.5 && effZoneId < 3.5) {
    // Aged Gold: burnished metallic lacquer with crisp specular crest (hat rim, obi sash)
    float metalSpec = pow(max(dot(N, Hdir), 1e-4), 32.0) * 0.92 + fresnel * 0.58;
    vec3 deepGold = vec3(0.42, 0.26, 0.04);
    vec3 midGold = vec3(0.90, 0.68, 0.16);
    vec3 brightGold = vec3(1.0, 0.92, 0.42);
    float goldShade = clamp(ndotl * 0.72 + hemiMix * 0.38 + metalSpec * 0.65 + effEmissive * 0.55, 0.0, 1.28);
    vec3 metalBase = mix(deepGold, midGold, clamp(goldShade, 0.0, 1.0));
    metalBase = mix(metalBase, brightGold, smoothstep(0.54, 1.08, goldShade));
    metalBase += effRimColor * fresnel * 0.36;
    materialUnderlay = min(metalBase, vec3(1.04));
  } else {
    float underlayCap = effZoneId > 0.5 ? 0.36 : 0.24;
    materialUnderlay = min(materialUnderlay, vec3(underlayCap));
  }

  // Continuous world-space ASCII terrain & stone texture with lifted nocturnal readability floor
  float terrainBreakup = 0.0;
  float terrainFloorLuma = 0.0;
  if (uMappingMode > 0.5 && uMappingMode < 1.5 && uLumScale < 0.45) {
    float org = terrainOrganicNoise(vWorldPos.xz);
    float micro = hash21(cellId + floor(vWorldPos.xz * 0.5));
    terrainBreakup = (org - 0.50) * 0.14 + (micro - 0.5) * 0.06;
    terrainFloorLuma = mix(0.11, 0.20, fakeShadow) * (0.72 + 0.28 * org);
  } else if (uMappingMode > 0.5 && uMappingMode < 1.5) {
    // Stone paths, ledges, and roof slates keep minimal separation from #030508 void in deep shadow
    terrainFloorLuma = mix(0.08, 0.14, fakeShadow);
  }

  // Calibrated luminance respects PBR albedo contrast + specular glint + soft highlight knee + fold relief
  vec3 glyphLitSurface = litSurface + metallicHighlight * 0.42 + specLight * 0.32;
  float rawLuma = dot(glyphLitSurface, vec3(0.2126, 0.7152, 0.0722));
  float kneeLuma = uClothFolds > 0.0001 ? rawLuma / (1.0 + rawLuma * 0.30) : rawLuma;
  float warmBoost = clamp(softWarmEnergy * 0.34, 0.0, 0.38);
  float reliefBoost = edgeRelief * 0.34 * (0.40 + 0.60 * clarity);
  float foldLumaShift = uClothFolds > 0.0001
    ? clamp((foldCrestPos * 0.22 - foldTrough * 0.44) * safeFoldContrast, -0.45, 0.35)
    : 0.0;
  float baseCalibrated = pow(max(kneeLuma, 1e-4), uGamma) * uContrast;
  float calibratedLuma = max(
    terrainFloorLuma,
    clamp(
      mix(baseCalibrated * 0.86, baseCalibrated + warmBoost + reliefBoost, 0.50 + 0.50 * clarity) +
        foldLumaShift +
        polarWeave +
        odoshiMod +
        terrainBreakup +
        cellNoise,
      0.0,
      1.0
    )
  );

  // Single ordered Bayer 4x4 dithering across glyph ramp [uMinGlyph, uMaxGlyph] (zero double-Bayer)
  float maxAllowedIdx = max(uGlyphCount - 1.0, 0.0);
  float minIdx = clamp(floor(uMinGlyph), 0.0, maxAllowedIdx);
  float maxIdx = clamp(floor(uMaxGlyph), minIdx, maxAllowedIdx);
  float bandSpan = max(maxIdx - minIdx + 1.0, 1.0);
  float bayerOffset = (bayer4x4(cellId) - 0.5) * (0.78 / bandSpan) * (0.40 + 0.60 * clarity);
  float ditheredLuma = clamp(calibratedLuma + bayerOffset, 0.0, 0.9999);
  float glyphIndex = minIdx + floor(ditheredLuma * bandSpan);

  // Safe inner UV inset prevents mipmap bleeding across neighboring glyphs + crisp terminal cell separation
  vec2 safeLocalUv = mix(vec2(0.05), vec2(0.95), localUv);
  vec2 atlasUv = vec2((glyphIndex + safeLocalUv.x) / max(uGlyphCount, 1.0), safeLocalUv.y);

  float rawMask = texture2D(uGlyphAtlas, atlasUv).r;
  float effSharpness = clamp(uGlyphSharpness * (0.66 + 0.34 * clarity), 0.0, 1.0);
  float aaMargin = clamp(cellFootprint * 0.10, 0.0, 0.14);
  float edgeHalf = mix(0.20, 0.036, effSharpness) + aaMargin;
  vec2 cellMargin = smoothstep(vec2(0.0), vec2(0.04), localUv) * smoothstep(vec2(0.0), vec2(0.04), 1.0 - localUv);
  float cellFrame = mix(1.0, cellMargin.x * cellMargin.y, smoothstep(0.60, 0.94, effSharpness) * 0.56);
  float glyphMask = smoothstep(0.45 - edgeHalf, 0.45 + edgeHalf, rawMask) * cellFrame;

  // Temperature-tinted glyph ink scaled by value hierarchy (uLumScale)
  float warmMix = clamp(softWarmEnergy * 0.92, 0.0, 1.0);
  vec3 coolInkTint = vec3(0.92, 0.97, 1.04);
  vec3 warmInkTint = vec3(1.12, 0.94, 0.72);
  vec3 tempTint = effZoneId > 0.5 ? mix(vec3(1.0), warmInkTint, warmMix * 0.32) : mix(coolInkTint, warmInkTint, warmMix);

  vec3 edgeInkLift = mix(effRimColor, vec3(1.0, 0.86, 0.64), warmMix * 0.52) * (edgeRelief * 0.30);
  vec3 inkRaw = ((litSurface * 1.62 + tintedAlbedo * (0.24 + effEmissive * 0.68 * zoneGlowGain) + edgeInkLift) * tempTint) * uLumScale;

  // Crimson Lacquer warm edge shift (deep scarlet core -> amber-orange highlight on plate edges)
  if (effZoneId > 0.5 && effZoneId < 1.5) {
    float plateEdge = clamp(edgeRelief * 0.85 + fresnel * 0.65, 0.0, 1.0);
    vec3 crimsonInk = mix(vec3(0.96, 0.22, 0.16), vec3(1.0, 0.62, 0.24), plateEdge);
    inkRaw = mix(inkRaw, crimsonInk * (0.72 + 0.42 * calibratedLuma) * zoneGlowGain, 0.62);
  } else if (effZoneId > 1.5 && effZoneId < 2.5) {
    // Indigo Steel metallic cyan-blue horizontal rows
    float rowShine = clamp(edgeRelief * 0.65 + fresnel * 0.55 + ndotl * 0.35, 0.0, 1.0);
    vec3 indigoInk = mix(vec3(0.24, 0.58, 0.94), vec3(0.50, 0.92, 1.0), rowShine);
    inkRaw = mix(inkRaw, indigoInk * (0.68 + 0.44 * calibratedLuma) * zoneGlowGain, 0.64);
  } else if (effZoneId > 3.5) {
    // Dark Iron crisp silver-white highlights on illuminated ridges
    float ridge = clamp(ndotl * 0.7 + fresnel * 0.75 + edgeRelief * 0.7, 0.0, 1.0);
    vec3 ironInk = mix(vec3(0.34, 0.42, 0.54), vec3(0.95, 0.98, 1.0), ridge);
    inkRaw = mix(inkRaw, ironInk * (0.62 + 0.48 * calibratedLuma), 0.52);
  }

  // Smoothly clamped point-light lift prevents lanterns/wisps from forming blocky cell bubbles
  vec3 localPointLift = min(
    softPointLight * mix(tintedAlbedo, vec3(1.0), 0.12) * (0.30 + 0.16 * warmMix),
    vec3(0.46)
  );
  float inkCap = effZoneId > 0.5 && effZoneId < 2.5 ? min(1.08, 0.96 + 0.08 * zoneGlowGain) : 1.04;
  vec3 inkColor = min(inkRaw + localPointLift, vec3(inkCap));

  vec3 composed;
  if (effZoneId > 2.5 && effZoneId < 3.5) {
    // Aged Gold: micro-glyphs (+:=.) etched subtly only in shadows so gold silhouette stays razor-clean
    float shadowMask = (1.0 - smoothstep(0.18, 0.68, ndotl + fresnel * 0.5)) * (0.35 + 0.65 * clarity);
    vec3 shadowGlyphInk = vec3(0.28, 0.16, 0.02);
    composed = mix(materialUnderlay, shadowGlyphInk, glyphMask * shadowMask * 0.52);
  } else {
    float inkPresence = smoothstep(0.012, 0.085, calibratedLuma + warmBoost * 0.35 + effEmissive * 0.25) * (0.62 + 0.38 * clarity);
    // Deep ink-black recess around glyph strokes so every ASCII letter reads with crisp terminal clarity
    vec3 recessedBase = materialUnderlay * mix(1.0, 0.42, (1.0 - glyphMask) * clarity * 0.78);
    // Subtle continuous point-light halo decouples lantern/wisp glow from hard binary cell edges
    vec3 organicPointHalo = softPointLight * tintedAlbedo * 0.09;
    float glyphBlend = clamp(glyphMask * inkPresence * 0.98, 0.0, 0.98);
    composed = mix(recessedBase + organicPointHalo, inkColor, glyphBlend);
    if (puddleMask > 0.01) {
      composed += softPuddleReflect * (0.14 + glyphMask * 0.32);
    }
  }

  if (uAsciiConvert < 0.999) {
    float convertT = clamp(uAsciiConvert, 0.0, 1.0);
    float diagCoord = clamp(
      0.5 + (vWorldPos.x * 0.045 - vWorldPos.z * 0.045 + vWorldPos.y * 0.065),
      0.02,
      0.98
    );
    float sweepFront = mix(-0.14, 1.14, convertT);
    float ditherWave = (bayer4x4(cellId) - 0.5) * 0.05;
    float asciiMask = 1.0 - smoothstep(sweepFront - 0.09, sweepFront + 0.09, diagCoord + ditherWave);
    float activeWindow = smoothstep(0.0, 0.035, convertT) * (1.0 - smoothstep(0.965, 1.0, convertT));
    float borderPulse = exp(-pow((diagCoord - sweepFront) / 0.042, 2.0)) * activeWindow;
    float colorShift = clamp(0.5 + 0.5 * sin(diagCoord * 16.0 + cellHash * 6.2831853), 0.0, 1.0);
    vec3 convertBorderColor = mix(vec3(1.18, 0.22, 0.34), vec3(0.26, 0.94, 1.16), colorShift);
    vec3 solidShaded = min(litSurface + metallicHighlight * 0.85, vec3(1.15));
    composed = mix(solidShaded, composed, asciiMask) + convertBorderColor * borderPulse * (0.62 + 0.58 * glyphMask);
  }

  if (dissolveEdgeGlow > 0.001) {
    vec3 dissolveColor = mix(vec3(1.15, 0.42, 0.22), vec3(1.3, 1.15, 0.85), glyphMask);
    composed = mix(composed, dissolveColor, clamp(dissolveEdgeGlow * (0.55 + 0.45 * glyphMask), 0.0, 1.0));
  }

  if (uHitFlash > 0.001) {
    vec3 flashInk = uHitFlashColor * (0.48 + 0.82 * glyphMask);
    composed = mix(composed, flashInk, clamp(uHitFlash * (0.65 + 0.35 * glyphMask), 0.0, 0.96));
  }

  // 6. Native FogExp2 Distance Attenuation
  float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vViewDist * vViewDist);
  vec3 finalColor = mix(composed, uFogColor, clamp(fogFactor, 0.0, 1.0));

  float outAlpha = uAlphaOpacity;
  if (uAlphaOpacity < 0.995) {
    outAlpha = clamp(uAlphaOpacity * (0.24 + glyphMask * 0.76), 0.0, 1.0);
    if (outAlpha < 0.025) discard;
  }

  gl_FragColor = vec4(finalColor, outAlpha);
}
