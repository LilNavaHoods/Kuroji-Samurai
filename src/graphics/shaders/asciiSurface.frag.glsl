precision highp float;

#define MAX_POINT_LIGHTS 12

uniform sampler2D uGlyphAtlas;
uniform float uGlyphCount;

uniform vec2 uTileScale;
uniform float uDensityMultiplier;
uniform float uUseTriplanar;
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

uniform vec3 uBaseColor;
uniform vec3 uBgColor;
uniform vec3 uRimColor;
uniform float uRimStrength;
uniform float uRimPower;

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
varying vec3 vLocalPos;
varying vec3 vInstanceColor;
varying float vViewDist;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

vec2 computeSurfaceCoords(vec3 worldPos, vec3 worldNormal, vec2 uv) {
  if (uUseTriplanar < 0.5) {
    return uv * uTileScale * uDensityMultiplier;
  }

  vec3 absN = abs(worldNormal);
  float scale = uTriplanarScale * uDensityMultiplier;

  // Dominant-axis triplanar selection prevents ghosted overlapping glyphs on beveled edges
  if (absN.y >= absN.x && absN.y >= absN.z) {
    return worldPos.xz * scale;
  } else if (absN.x >= absN.z) {
    return vec2(worldPos.z, worldPos.y) * scale;
  }
  return vec2(worldPos.x, worldPos.y) * scale;
}

void main() {
  vec3 N = normalize(vWorldNormal);
  if (!gl_FrontFacing) N = -N;
  vec3 V = normalize(cameraPosition - vWorldPos);

  // 1. Directional Moonlight (cool teal-blue key from upper-left quadrant)
  vec3 Ldir = normalize(uDirLightDir);
  float ndotl = max(dot(N, Ldir), 0.0);
  float wrappedNdotL = clamp(dot(N, Ldir) * 0.62 + 0.38, 0.0, 1.0);
  vec3 directLight = uDirLightColor * uDirLightIntensity * mix(ndotl, wrappedNdotL, 0.3);

  // Subtle wet nocturnal specular sheen on rain-damp roofs & stone pavers
  vec3 Hdir = normalize(Ldir + V);
  float specDir = pow(max(dot(N, Hdir), 0.0), 28.0) * uWetSpecularity;
  vec3 specLight = uDirLightColor * specDir * 0.45;

  // 2. Nocturnal Hemisphere Ambient Fill (teal sky over dark wet earth)
  float hemiMix = N.y * 0.5 + 0.5;
  vec3 ambientLight = mix(uHemiGroundColor, uHemiSkyColor, hemiMix) * uHemiIntensity;

  // 3. Up to 12 Dynamic Scene PointLights tracking warm vs cool temperature influence
  vec3 pointLightSum = vec3(0.0);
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
      float smoothFalloff = pow(1.0 - normDist * normDist, 2.0);
      float atten = smoothFalloff / (1.0 + pow(dist, max(uPointLightDecay[i], 1.0)) * 0.14);
      vec3 contrib = uPointLightColor[i] * (pNdotL * 0.8 + 0.2) * atten;
      pointLightSum += contrib;

      // Measure warmth (R > B) so lanterns increase glyph density and warm ink temperature
      float warmth = smoothstep(0.0, 0.35, uPointLightColor[i].r - uPointLightColor[i].b * 0.8);
      warmEnergy += dot(contrib, vec3(0.3, 0.59, 0.11)) * warmth;

      if (uWetSpecularity > 0.02) {
        vec3 Hp = normalize(Lp + V);
        float pSpec = pow(max(dot(N, Hp), 0.0), 22.0) * atten * uWetSpecularity;
        specLight += uPointLightColor[i] * pSpec * 0.32;
      }
    }
  }

  // 4. Relief & Edge Highlighting (Fresnel + screen-space normal curvature via fwidth)
  float fresnel = pow(1.0 - max(dot(N, V), 0.0), max(uRimPower, 1.0));
  float normalCurv = clamp(length(fwidth(N)) * 2.4, 0.0, 1.0);
  float edgeRelief = clamp(normalCurv * 0.82 + fresnel * 0.58, 0.0, 1.0) * uEdgeBoost;
  vec3 rimLight = uRimColor * fresnel * uRimStrength;

  vec3 totalLight = ambientLight + directLight + pointLightSum + specLight;
  vec3 tintedAlbedo = uBaseColor * vInstanceColor;

  // Clean 3D Lighting Input (used in PURE_ASCII, MATRIX, RAW_3D, WIREFRAME — zero double-ASCII!)
  if (uRawMode > 0.5) {
    float warmBoostRaw = clamp(warmEnergy * 0.22, 0.0, 0.28);
    vec3 edgeAccent = mix(uRimColor, vec3(1.0, 0.84, 0.58), clamp(warmEnergy * 0.95, 0.0, 1.0)) * (edgeRelief * 0.22);
    vec3 rawLit = mix(uBgColor, tintedAlbedo, 0.9) * (totalLight * (1.08 + warmBoostRaw)) + rimLight * 1.05 + edgeAccent;
    rawLit = min(rawLit, vec3(0.88));
    float rawFog = 1.0 - exp(-uFogDensity * uFogDensity * vViewDist * vViewDist);
    vec3 rawOut = mix(rawLit, uFogColor, clamp(rawFog, 0.0, 1.0));
    gl_FragColor = vec4(rawOut, 1.0);
    return;
  }

  // 5. Perspective Surface-Space ASCII Cell Projection
  vec2 surfCoord = computeSurfaceCoords(vWorldPos, N, vUv);
  vec2 cellId = floor(surfCoord);
  vec2 localUv = fract(surfCoord);

  // Distance comfort attenuation: smoothly soften contrast & detail in the far background
  float comfortFade = 1.0 - smoothstep(14.0, 38.0, vViewDist);

  // Deterministic micro-variation attenuated at distance to prevent shimmering
  float cellNoise = (hash21(cellId) - 0.5) * uCellJitter * (0.35 + 0.65 * comfortFade);

  // Rich shaded material underlay (preserves slate/wet-stone/wood/cloth color under glyphs)
  vec3 litSurface = tintedAlbedo * totalLight + rimLight;
  vec3 materialUnderlay =
    uBgColor * (0.48 + 0.65 * (ambientLight + directLight * 0.45 + pointLightSum * 0.55)) +
    litSurface * (0.28 * uUnderlayStrength) +
    specLight * 0.45;
  materialUnderlay = min(materialUnderlay, vec3(0.46));

  // Light-driven + relief-driven glyph luminance (warm lanterns & architectural edges push denser glyphs)
  float rawLuma = dot(litSurface, vec3(0.2126, 0.7152, 0.0722));
  float warmBoost = clamp(warmEnergy * 0.32, 0.0, 0.34);
  float reliefBoost = edgeRelief * 0.28 * (0.3 + 0.7 * comfortFade);
  float baseCalibrated = pow(max(rawLuma, 0.0), uGamma) * uContrast;
  float calibratedLuma = clamp(
    mix(baseCalibrated * 0.72, baseCalibrated + warmBoost + reliefBoost, 0.45 + 0.55 * comfortFade) + cellNoise,
    0.0,
    1.0
  );

  // Map luminance within material's configured glyph band [uMinGlyph, uMaxGlyph]
  float maxAllowedIdx = max(uGlyphCount - 1.0, 0.0);
  float minIdx = clamp(floor(uMinGlyph), 0.0, maxAllowedIdx);
  float maxIdx = clamp(floor(uMaxGlyph), minIdx, maxAllowedIdx);
  float bandSpan = max(maxIdx - minIdx + 1.0, 1.0);
  float glyphIndex = minIdx + floor(clamp(calibratedLuma, 0.0, 0.9999) * bandSpan);

  // Safe inner UV inset prevents mipmap bleeding across neighboring glyph cells in the strip
  vec2 safeLocalUv = mix(vec2(0.055), vec2(0.945), localUv);
  vec2 atlasUv = vec2((glyphIndex + safeLocalUv.x) / max(uGlyphCount, 1.0), safeLocalUv.y);

  float rawMask = texture2D(uGlyphAtlas, atlasUv).r;
  // Slightly softer edge in far distance eliminates moire & shimmer during movement
  float effSharpness = uGlyphSharpness * (0.45 + 0.55 * comfortFade);
  float edgeHalf = mix(0.29, 0.08, clamp(effSharpness, 0.0, 1.0));
  float glyphMask = smoothstep(0.5 - edgeHalf, 0.5 + edgeHalf, rawMask);

  // Temperature-tinted glyph ink: warmer amber near lanterns, cooler moonlight slate in shadow
  float warmMix = clamp(warmEnergy * 1.15, 0.0, 1.0);
  vec3 coolInkTint = vec3(0.88, 0.96, 1.07);
  vec3 warmInkTint = vec3(1.12, 0.95, 0.76);
  vec3 tempTint = mix(coolInkTint, warmInkTint, warmMix);

  // Architectural edges get crisp luminance accent; strictly capped below HDR bloom threshold (0.88)
  vec3 edgeInkLift = mix(uRimColor, vec3(1.0, 0.86, 0.64), warmMix * 0.65) * (edgeRelief * 0.24);
  vec3 inkColor = min((litSurface * 1.32 + tintedAlbedo * 0.14 + edgeInkLift) * tempTint, vec3(0.84));

  float inkPresence = smoothstep(0.02, 0.10, calibratedLuma) * (0.38 + 0.62 * comfortFade);
  vec3 composed = mix(materialUnderlay, inkColor, glyphMask * inkPresence);

  // 6. Native FogExp2 Distance Attenuation toward deep nocturnal petrol-blue #060E18
  float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vViewDist * vViewDist);
  vec3 finalColor = mix(composed, uFogColor, clamp(fogFactor, 0.0, 1.0));

  gl_FragColor = vec4(finalColor, 1.0);
}
