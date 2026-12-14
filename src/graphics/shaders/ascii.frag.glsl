precision highp float;

uniform sampler2D uSceneTexture;
uniform sampler2D uDepthTexture;
uniform sampler2D uNormalTexture;
uniform sampler2D uGlyphAtlas;

uniform vec2 uResolution;
uniform vec2 uCellSize;
uniform float uGlyphCols;
uniform float uGlyphRows;
uniform float uGlyphSharpness;

uniform float uCameraNear;
uniform float uCameraFar;
uniform vec3 uViewUpNormal;

uniform vec3 uBackgroundColor;
uniform float uEmissiveBoost;
uniform float uBrightness;
uniform float uContrast;
uniform float uGamma;
uniform float uHighlightSoftClip;
uniform float uEdgeStrength;
uniform float uEdgeThreshold;

varying vec2 vUv;

float linearizeDepth(float depthSample) {
  float z = depthSample * 2.0 - 1.0;
  return (2.0 * uCameraNear * uCameraFar) /
    max(uCameraFar + uCameraNear - z * (uCameraFar - uCameraNear), 0.0001);
}

vec3 acesToneMap(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

vec3 linearToSrgb(vec3 linearColor) {
  return pow(max(linearColor, vec3(0.0)), vec3(1.0 / 2.2));
}

vec3 srgbToLinear(vec3 srgbColor) {
  return pow(max(srgbColor, vec3(0.0)), vec3(2.2));
}

const float BLACK_FLOOR = 0.035;

float applyHighlightSoftKnee(float luma, float knee) {
  float safeLuma = max(luma, 0.0);
  if (knee <= 0.0001) return clamp(safeLuma, 0.0, 1.0);
  // Extended Reinhard shoulder keeps moonlit roofs & stones in readable silver-slate mid-highs
  float k = knee * 1.15;
  float compressed = (safeLuma * (1.0 + safeLuma * 0.22)) / (1.0 + safeLuma * k);
  float normAtOne = (1.22) / (1.0 + k);
  return clamp(compressed / max(normAtOne * 1.10, 0.0001), 0.0, 1.0);
}

/**
 * Samples a glyph from the high-res 24x32 multi-semantic atlas with sharpness shaping
 * so even 2.5px-4.8px Ultra-HD Micro-ASCII cells stay razor-crisp without fusing into blocks.
 */
float sampleSemanticAtlas(float colIdx, float rowIdx, vec2 localUv) {
  vec2 safeUv = mix(vec2(0.04), vec2(0.96), localUv);
  float u = (floor(colIdx) + safeUv.x) / max(uGlyphCols, 1.0);
  float flippedRow = (uGlyphRows - 1.0) - floor(rowIdx);
  float v = (flippedRow + safeUv.y) / max(uGlyphRows, 1.0);
  float raw = texture2D(uGlyphAtlas, vec2(u, v)).r;

  // Higher center threshold (0.46) preserves clean open counters inside micro glyphs
  float halfBand = mix(0.24, 0.048, clamp(uGlyphSharpness, 0.0, 1.0));
  return smoothstep(0.46 - halfBand, 0.46 + halfBand, raw);
}

void main() {
  vec2 safeCell = max(uCellSize, vec2(2.0));
  vec2 pixelCoord = vUv * uResolution;
  vec2 cellCoord = floor(pixelCoord / safeCell);
  vec2 localUv = fract(pixelCoord / safeCell);
  vec2 cellOriginPx = cellCoord * safeCell;
  vec2 cellCenterUv = clamp((cellOriginPx + safeCell * 0.5) / uResolution, 0.001, 0.999);
  vec2 cellStepUv = safeCell / uResolution;

  // 1. Fast 2-tap diagonal HDR sampling + center depth (halves HDR texture bandwidth)
  vec2 uv00 = clamp((cellOriginPx + safeCell * vec2(0.28, 0.28)) / uResolution, 0.001, 0.999);
  vec2 uv11 = clamp((cellOriginPx + safeCell * vec2(0.72, 0.72)) / uResolution, 0.001, 0.999);

  vec3 s00 = texture2D(uSceneTexture, uv00).rgb;
  vec3 s11 = texture2D(uSceneTexture, uv11).rgb;
  float dC = texture2D(uDepthTexture, cellCenterUv).r;

  vec3 avgLinear = (s00 + s11) * 0.5;
  vec3 minLinear = min(s00, s11);
  vec3 peakLinear = max(s00, s11);
  vec3 hdrColor = mix(avgLinear, peakLinear, 0.12);
  float localDarkDrop = max(0.0, dot(avgLinear - minLinear, vec3(0.333)));

  // 2. Emissive HDR threshold isolation (> 0.95 linear) for lanterns, shoji, blade, aura & ability
  float peakChannel = max(hdrColor.r, max(hdrColor.g, hdrColor.b));
  float emissiveFactor = smoothstep(0.95, 2.25, peakChannel);

  // 3. Tone-map & Early Void Cutoff: eliminates 100% of grey sky noise & skips 9+ texture taps on empty sky
  vec3 mappedSrgb = linearToSrgb(acesToneMap(hdrColor * 1.06));
  float rawLuma = dot(mappedSrgb, vec3(0.2126, 0.7152, 0.0722));

  bool isEmptySky = (dC >= 0.9992 && rawLuma < BLACK_FLOOR && emissiveFactor < 0.02);
  if (isEmptySky) {
    gl_FragColor = vec4(uBackgroundColor, 1.0);
    return;
  }

  // Soft black-floor subtraction removes faint dark-fog speckle while preserving silhouettes
  float floorLuma = max(rawLuma - BLACK_FLOOR * 0.85, 0.0) / (1.0 - BLACK_FLOOR * 0.85);
  float shiftedLuma = max(floorLuma + uBrightness, 0.0);
  float curvedLuma = pow(shiftedLuma, max(uGamma, 0.1)) * max(uContrast, 0.1);
  float softLuma = applyHighlightSoftKnee(curvedLuma, uHighlightSoftClip);

  // Cap non-emissive surface luminance below 0.78 so roofs & stones keep visible glyph structure
  float nonEmissiveCeiling = mix(0.76, 0.985, emissiveFactor);
  float boostedLuma = clamp(
    min(softLuma, nonEmissiveCeiling) + emissiveFactor * 0.16 - localDarkDrop * 0.24,
    0.0,
    0.985
  );

  // 4. Clean Silhouette-Only Edge Detection (Depth Jumps + Sharp Normal Breaks > 45 deg)
  float linDC = linearizeDepth(dC);

  float linDL = linearizeDepth(texture2D(uDepthTexture, clamp(cellCenterUv + vec2(-cellStepUv.x, 0.0), 0.001, 0.999)).r);
  float linDR = linearizeDepth(texture2D(uDepthTexture, clamp(cellCenterUv + vec2( cellStepUv.x, 0.0), 0.001, 0.999)).r);
  float linDU = linearizeDepth(texture2D(uDepthTexture, clamp(cellCenterUv + vec2(0.0,  cellStepUv.y), 0.001, 0.999)).r);
  float linDD = linearizeDepth(texture2D(uDepthTexture, clamp(cellCenterUv + vec2(0.0, -cellStepUv.y), 0.001, 0.999)).r);

  float invDepth = 1.0 / max(linDC, 1.0);
  float dGx = (linDR - linDL) * invDepth;
  float dGy = (linDU - linDD) * invDepth;
  float depthEdge = length(vec2(dGx, dGy));

  vec3 nC = normalize(texture2D(uNormalTexture, cellCenterUv).rgb * 2.0 - 1.0 + vec3(0.0, 0.0, 0.0001));
  vec3 nL = normalize(texture2D(uNormalTexture, clamp(cellCenterUv + vec2(-cellStepUv.x, 0.0), 0.001, 0.999)).rgb * 2.0 - 1.0 + vec3(0.0, 0.0, 0.0001));
  vec3 nR = normalize(texture2D(uNormalTexture, clamp(cellCenterUv + vec2( cellStepUv.x, 0.0), 0.001, 0.999)).rgb * 2.0 - 1.0 + vec3(0.0, 0.0, 0.0001));
  vec3 nU = normalize(texture2D(uNormalTexture, clamp(cellCenterUv + vec2(0.0,  cellStepUv.y), 0.001, 0.999)).rgb * 2.0 - 1.0 + vec3(0.0, 0.0, 0.0001));
  vec3 nD = normalize(texture2D(uNormalTexture, clamp(cellCenterUv + vec2(0.0, -cellStepUv.y), 0.001, 0.999)).rgb * 2.0 - 1.0 + vec3(0.0, 0.0, 0.0001));

  float dotLR = 1.0 - clamp(dot(nL, nR), -1.0, 1.0);
  float dotUD = 1.0 - clamp(dot(nU, nD), -1.0, 1.0);
  float normalBreak = max(dotLR, dotUD);

  float depthSilhouette = smoothstep(0.15, 0.35, depthEdge);
  float normalCrease = smoothstep(0.35, 0.72, normalBreak);
  float edgeDistFade = 1.0 - smoothstep(22.0, 62.0, linDC);
  float upAlign = dot(nC, normalize(uViewUpNormal));
  float flatFloorSuppress = 1.0 - smoothstep(0.91, 0.98, upAlign) * (1.0 - depthSilhouette);

  float combinedEdge = max(depthSilhouette * 1.15, normalCrease * 0.82) * uEdgeStrength * edgeDistFade * flatFloorSuppress;

  vec2 gradDir = vec2(
    dGx * 3.0 + (dot(nR, nC) - dot(nL, nC)) * 0.65,
    dGy * 3.0 + (dot(nU, nC) - dot(nD, nC)) * 0.65
  );
  if (length(gradDir) < 0.0001) {
    gradDir = vec2(dotLR, dotUD);
  }

  // 5. Semantic Family Classification (Row 0..3)
  float maxRgb = max(mappedSrgb.r, max(mappedSrgb.g, mappedSrgb.b));
  float minRgb = min(mappedSrgb.r, min(mappedSrgb.g, mappedSrgb.b));
  float saturation = maxRgb > 0.001 ? (maxRgb - minRgb) / maxRgb : 0.0;

  float semanticRow = 0.0; // Row 0: Architecture / Stone / Roof / Terrain

  bool isVegetation =
    (mappedSrgb.g > mappedSrgb.r * 1.14 && mappedSrgb.g >= mappedSrgb.b * 0.90 && rawLuma > 0.048);

  bool isFlatWater =
    (upAlign > 0.955 && normalBreak < 0.08 && depthEdge < 0.08 &&
     ((mappedSrgb.b > mappedSrgb.r * 1.05 && rawLuma < 0.45) ||
      (rawLuma < 0.36 && mappedSrgb.b >= mappedSrgb.g * 0.92) ||
      (mappedSrgb.r > mappedSrgb.b * 1.18 && rawLuma > 0.10 && rawLuma < 0.66 && dC < 0.999)));

  bool isHeroOrEmissive =
    (emissiveFactor > 0.14) ||
    (mappedSrgb.r > mappedSrgb.g * 1.42 && mappedSrgb.b > mappedSrgb.g * 0.95 && rawLuma > 0.10) ||
    (rawLuma > 0.56 && saturation < 0.26 && upAlign < 0.78);

  if (isHeroOrEmissive) {
    semanticRow = 3.0;
  } else if (isVegetation) {
    semanticRow = 2.0;
  } else if (isFlatWater) {
    semanticRow = 1.0;
  }

  // 6. Select Glyph Column + Clean Silhouette Edge Override (Row 4)
  float glyphCol = floor(clamp(boostedLuma, 0.0, 0.9999) * uGlyphCols);
  float chosenRow = semanticRow;

  bool useEdgeGlyph =
    !isFlatWater &&
    combinedEdge > uEdgeThreshold &&
    emissiveFactor < 0.48 &&
    boostedLuma > 0.065;

  if (useEdgeGlyph) {
    float absAngleDeg = abs(atan(gradDir.y, gradDir.x)) * 57.2957795;
    float edgeIdx = 0.0; // '|'
    if (absAngleDeg < 22.5 || absAngleDeg >= 157.5) {
      edgeIdx = 0.0; // '|'
    } else if (absAngleDeg >= 67.5 && absAngleDeg < 112.5) {
      edgeIdx = 1.0; // '_'
    } else {
      edgeIdx = (gradDir.x * gradDir.y > 0.0) ? 3.0 : 2.0; // '\' or '/'
    }
    chosenRow = 4.0;
    glyphCol = edgeIdx;
  }

  // Skip atlas lookup completely for dark void cells below black floor
  if (rawLuma < BLACK_FLOOR && !useEdgeGlyph && emissiveFactor < 0.02) {
    gl_FragColor = vec4(uBackgroundColor, 1.0);
    return;
  }

  // 7. Sample Crisp High-Res Glyph Mask (pure character strokes only!)
  float glyphMask = sampleSemanticAtlas(glyphCol, chosenRow, localUv);

  float visibilityMask = smoothstep(0.045, 0.115, boostedLuma + (useEdgeGlyph ? 0.16 : 0.0));
  glyphMask *= visibilityMask;

  // 8. Cinematic True-Color Linear Character Output (controlled slate ceiling on roofs/stone)
  vec3 normalizedTint = maxRgb > 0.004 ? (mappedSrgb / maxRgb) : vec3(0.56, 0.72, 0.86);
  // Non-emissive ceiling keeps moonlit tiles/stone rich nocturnal blue-slate rather than flat white
  float strokeBrightness = clamp(0.16 + pow(boostedLuma, 0.90) * 0.78, 0.0, 0.88);
  vec3 glyphSrgb = mix(mappedSrgb * 1.04, normalizedTint * strokeBrightness, 0.50);

  if (useEdgeGlyph) {
    vec3 edgeAccent = mix(vec3(0.58, 0.76, 0.90), glyphSrgb, 0.52);
    glyphSrgb = mix(glyphSrgb, edgeAccent * (0.54 + boostedLuma * 0.52), 0.48);
  }

  // Keep non-emissive strokes strictly below Bloom threshold (0.92)
  vec3 glyphLinear = min(srgbToLinear(clamp(glyphSrgb, 0.0, 0.90)), vec3(0.76));

  // Emissive characters (> 0.95 HDR) push into HDR linear space for selective Post-ASCII Bloom
  if (emissiveFactor > 0.001) {
    vec3 hdrDir = peakChannel > 0.001 ? (hdrColor / peakChannel) : vec3(1.0);
    float hdrGain = mix(1.0, 1.42 + uEmissiveBoost * 0.80, emissiveFactor);
    vec3 emissiveLinear = hdrDir * clamp(peakChannel, 0.95, 2.35) * hdrGain * 0.60;
    glyphLinear = mix(glyphLinear, emissiveLinear, emissiveFactor);
  }

  vec3 finalLinear = mix(uBackgroundColor, glyphLinear, glyphMask);
  gl_FragColor = vec4(max(finalLinear, vec3(0.0)), 1.0);
}
