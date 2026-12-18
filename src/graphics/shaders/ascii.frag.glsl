precision highp float;

uniform sampler2D uSceneTexture;
uniform sampler2D uDepthTexture;
uniform sampler2D uNormalTexture;
uniform sampler2D uGlyphAtlas;
uniform sampler2D uGrainradAtlas;

uniform vec2 uResolution;
uniform vec2 uCellSize;
uniform float uGlyphCols;
uniform float uGlyphRows;
uniform float uGlyphSharpness;

uniform float uRampCount;
uniform float uTotalGlyphs;
uniform float uDitherIntensity;
uniform float uEdgeIntensity;
uniform float uBgIntensity;
uniform int uColorMode;
uniform int uRenderMode;
uniform int uDitherAlgo;
uniform vec3 uMonoTint;
uniform float uPixelSorting;
uniform float uMatrixRain;
uniform float uTime;

uniform float uCameraNear;
uniform float uCameraFar;
uniform float uIsOrtho;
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

const float BLACK_FLOOR = 0.036;

float hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i + vec2(0.0, 0.0)), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float bayer4x4(vec2 coord) {
  vec2 c = mod(floor(coord), 4.0);
  int x = int(c.x);
  int y = int(c.y);
  int idx = y * 4 + x;
  float v = 5.0;
  if (idx == 0) v = 0.0;
  else if (idx == 1) v = 8.0;
  else if (idx == 2) v = 2.0;
  else if (idx == 3) v = 10.0;
  else if (idx == 4) v = 12.0;
  else if (idx == 5) v = 4.0;
  else if (idx == 6) v = 14.0;
  else if (idx == 7) v = 6.0;
  else if (idx == 8) v = 3.0;
  else if (idx == 9) v = 11.0;
  else if (idx == 10) v = 1.0;
  else if (idx == 11) v = 9.0;
  else if (idx == 12) v = 15.0;
  else if (idx == 13) v = 7.0;
  else if (idx == 14) v = 13.0;
  return (v + 0.5) / 16.0 - 0.5;
}

float linearizeDepth(float depthSample) {
  if (uIsOrtho > 0.5) {
    return mix(uCameraNear, uCameraFar, depthSample);
  }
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
  return pow(max(linearColor, vec3(1e-5)), vec3(1.0 / 2.2)) * step(vec3(0.0002), linearColor);
}

vec3 srgbToLinear(vec3 srgbColor) {
  return pow(max(srgbColor, vec3(1e-5)), vec3(2.2)) * step(vec3(0.0002), srgbColor);
}

vec3 applyGrainradColorMode(vec3 col, float lum) {
  if (uColorMode == 0) {
    return clamp(col, 0.0, 1.0);
  }
  if (uColorMode == 1) {
    // dark_fantasy: twilight jade/silver shadows, boosted vivid chromas, bone/silver highlights
    vec3 twilightJade = vec3(0.56, 0.72, 0.66) * clamp(lum * 1.08, 0.0, 1.0);
    float maxC = max(col.r, max(col.g, col.b));
    float minC = min(col.r, min(col.g, col.b));
    float chroma = maxC - minC;
    vec3 vivid = clamp(col * 1.18, 0.0, 1.0);
    vec3 boneSilver = vec3(0.91, 0.89, 0.84) * clamp(lum * 1.12, 0.0, 1.0);
    vec3 base = mix(twilightJade, vivid, smoothstep(0.08, 0.34, chroma));
    return mix(base, boneSilver, smoothstep(0.68, 0.96, lum) * (1.0 - smoothstep(0.22, 0.55, chroma) * 0.62));
  }
  if (uColorMode == 2) {
    // monochrome
    return clamp(uMonoTint * clamp(lum * 1.25, 0.0, 1.0), 0.0, 1.0);
  }
  if (uColorMode == 3) {
    // grayscale
    return vec3(clamp(lum * 1.2, 0.0, 1.0));
  }
  // 4 (limited): 6-color woodcut palette quantized by minimum Euclidean distance
  vec3 p0 = vec3(0.05, 0.07, 0.08);
  vec3 p1 = vec3(0.24, 0.38, 0.31);
  vec3 p2 = vec3(0.32, 0.64, 0.95);
  vec3 p3 = vec3(0.92, 0.52, 0.22);
  vec3 p4 = vec3(0.92, 0.20, 0.34);
  vec3 p5 = vec3(0.91, 0.89, 0.84);

  vec3 bestCol = p0;
  float bestDist = dot(col - p0, col - p0);
  float d1 = dot(col - p1, col - p1);
  if (d1 < bestDist) { bestDist = d1; bestCol = p1; }
  float d2 = dot(col - p2, col - p2);
  if (d2 < bestDist) { bestDist = d2; bestCol = p2; }
  float d3 = dot(col - p3, col - p3);
  if (d3 < bestDist) { bestDist = d3; bestCol = p3; }
  float d4 = dot(col - p4, col - p4);
  if (d4 < bestDist) { bestDist = d4; bestCol = p4; }
  float d5 = dot(col - p5, col - p5);
  if (d5 < bestDist) { bestCol = p5; }
  return bestCol;
}

float sampleGrainradAtlas(float glyphIdx, vec2 localUv, float clarity) {
  float safeTotal = max(uTotalGlyphs, 1.0);
  float clampedIdx = clamp(floor(glyphIdx + 0.5), 0.0, safeTotal - 1.0);
  vec2 atlasUv = vec2(
    (clampedIdx + clamp(localUv.x, 0.03, 0.97)) / safeTotal,
    clamp(localUv.y, 0.03, 0.97)
  );
  // Negative LOD bias prevents GPU 2x2 quad fract() derivative spikes at cell seams from pulling blurry mip levels
  float raw = texture2D(uGrainradAtlas, atlasUv, -4.5).r;
  float sharpness = clamp(uGlyphSharpness * (0.68 + 0.32 * clarity), 0.0, 1.0);
  float aaPad = clamp(length(fwidth(localUv)) * 0.06, 0.0, 0.07);
  float halfBand = mix(0.20, 0.055, sharpness) + aaPad;
  float stroke = smoothstep(0.37 - halfBand, 0.37 + halfBand, raw);
  vec2 cellMargin =
    smoothstep(vec2(0.0), vec2(0.038), localUv) *
    smoothstep(vec2(0.0), vec2(0.038), 1.0 - localUv);
  float frameMask = mix(1.0, cellMargin.x * cellMargin.y, clamp(sharpness * 0.50, 0.0, 0.50));
  return stroke * frameMask;
}

void main() {
  vec2 safeRes = max(uResolution, vec2(1.0));
  vec2 safeCell = max(uCellSize, vec2(2.0));
  vec2 pixelCoord = vUv * safeRes;
  vec2 cellCoord = floor(pixelCoord / safeCell);
  vec2 localUv = fract(pixelCoord / safeCell);
  vec2 cellOriginPx = cellCoord * safeCell;
  vec2 cellCenterUv = clamp((cellOriginPx + safeCell * 0.5) / safeRes, 0.001, 0.999);
  vec2 cellStepUv = safeCell / safeRes;

  // 1. Optional Pixel Sorting displacement along luminance mid-bands (0.28 < pLum < 0.86)
  vec2 sampleUv = cellCenterUv;
  vec2 subUv = clamp(vUv, 0.001, 0.999);
  if (uPixelSorting > 0.5) {
    vec3 preCol = texture2D(uSceneTexture, cellCenterUv).rgb;
    float pLum = dot(linearToSrgb(acesToneMap(preCol)), vec3(0.2126, 0.7152, 0.0722));
    if (pLum > 0.28 && pLum < 0.86) {
      float colNoise = hash21(vec2(cellCoord.x, floor(uTime * 12.0)));
      float sortShift = (pLum - 0.5) * (0.045 + colNoise * 0.075);
      sampleUv.y = clamp(cellCenterUv.y + sortShift, 0.001, 0.999);
      subUv.y = clamp(subUv.y + sortShift, 0.001, 0.999);
    }
  }

  // 2. 5-Tap Cell Sampling + Sub-Pixel Continuity + Peak Chroma Preservation
  vec2 stepUv = (safeCell * 0.42) / safeRes;
  vec3 cCenter = texture2D(uSceneTexture, clamp(sampleUv, 0.001, 0.999)).rgb;
  vec3 cTL = texture2D(uSceneTexture, clamp(sampleUv + vec2(-stepUv.x,  stepUv.y), 0.001, 0.999)).rgb;
  vec3 cTR = texture2D(uSceneTexture, clamp(sampleUv + vec2( stepUv.x,  stepUv.y), 0.001, 0.999)).rgb;
  vec3 cBL = texture2D(uSceneTexture, clamp(sampleUv + vec2(-stepUv.x, -stepUv.y), 0.001, 0.999)).rgb;
  vec3 cBR = texture2D(uSceneTexture, clamp(sampleUv + vec2( stepUv.x, -stepUv.y), 0.001, 0.999)).rgb;
  vec3 subPixelHdr = texture2D(uSceneTexture, subUv).rgb;

  vec3 avgCol = (cCenter * 2.0 + cTL + cTR + cBL + cBR) / 6.0;
  vec3 peakCol = max(cCenter, max(max(cTL, cTR), max(cBL, cBR)));
  float peakMaxC = max(peakCol.r, max(peakCol.g, peakCol.b));
  float peakMinC = min(peakCol.r, min(peakCol.g, peakCol.b));
  float peakChroma = peakMaxC - peakMinC;
  vec3 hdrColor = mix(avgCol, peakCol, smoothstep(0.18, 0.55, peakChroma) * 0.65);

  // 3. Emissive HDR Detection & Clean Sky Cutoff via DepthTexture
  float dC = texture2D(uDepthTexture, cellCenterUv).r;
  float peakChannel = max(hdrColor.r, max(hdrColor.g, hdrColor.b));
  float emissiveFactor = smoothstep(0.95, 2.25, peakChannel);

  vec3 mappedSrgb = linearToSrgb(acesToneMap(hdrColor * 1.05));
  float rawLuma = dot(mappedSrgb, vec3(0.2126, 0.7152, 0.0722));

  vec3 subMappedSrgb = linearToSrgb(acesToneMap(subPixelHdr * 1.05));
  float subRawLuma = dot(subMappedSrgb, vec3(0.2126, 0.7152, 0.0722));

  bool isEmptySky = (dC >= 0.9988 && rawLuma < 0.048 && subRawLuma < 0.048 && emissiveFactor < 0.02);
  if (isEmptySky && uMatrixRain < 0.5) {
    gl_FragColor = vec4(uBackgroundColor, 1.0);
    return;
  }

  // 4. Hybrid 8-Neighbor Contour Detection (Cardinal + Diagonal Sobel + 3D Depth & Normal Break)
  vec3 sL = texture2D(uSceneTexture, clamp(sampleUv + vec2(-cellStepUv.x, 0.0), 0.001, 0.999)).rgb;
  vec3 sR = texture2D(uSceneTexture, clamp(sampleUv + vec2( cellStepUv.x, 0.0), 0.001, 0.999)).rgb;
  vec3 sU = texture2D(uSceneTexture, clamp(sampleUv + vec2(0.0,  cellStepUv.y), 0.001, 0.999)).rgb;
  vec3 sD = texture2D(uSceneTexture, clamp(sampleUv + vec2(0.0, -cellStepUv.y), 0.001, 0.999)).rgb;

  float lL = dot(linearToSrgb(acesToneMap(sL)), vec3(0.2126, 0.7152, 0.0722));
  float lR = dot(linearToSrgb(acesToneMap(sR)), vec3(0.2126, 0.7152, 0.0722));
  float lU = dot(linearToSrgb(acesToneMap(sU)), vec3(0.2126, 0.7152, 0.0722));
  float lD = dot(linearToSrgb(acesToneMap(sD)), vec3(0.2126, 0.7152, 0.0722));
  float lTL = dot(linearToSrgb(acesToneMap(cTL)), vec3(0.2126, 0.7152, 0.0722));
  float lTR = dot(linearToSrgb(acesToneMap(cTR)), vec3(0.2126, 0.7152, 0.0722));
  float lBL = dot(linearToSrgb(acesToneMap(cBL)), vec3(0.2126, 0.7152, 0.0722));
  float lBR = dot(linearToSrgb(acesToneMap(cBR)), vec3(0.2126, 0.7152, 0.0722));

  float gx = (lR - lL) * 0.72 + ((lTR + lBR) - (lTL + lBL)) * 0.28;
  float gy = (lU - lD) * 0.72 + ((lTL + lTR) - (lBL + lBR)) * 0.28;
  float sobel2D = length(vec2(gx, gy));

  float linDC = linearizeDepth(dC);
  float linDL = linearizeDepth(texture2D(uDepthTexture, clamp(cellCenterUv + vec2(-cellStepUv.x, 0.0), 0.001, 0.999)).r);
  float linDR = linearizeDepth(texture2D(uDepthTexture, clamp(cellCenterUv + vec2( cellStepUv.x, 0.0), 0.001, 0.999)).r);
  float linDU = linearizeDepth(texture2D(uDepthTexture, clamp(cellCenterUv + vec2(0.0,  cellStepUv.y), 0.001, 0.999)).r);
  float linDD = linearizeDepth(texture2D(uDepthTexture, clamp(cellCenterUv + vec2(0.0, -cellStepUv.y), 0.001, 0.999)).r);

  float invDepth = uIsOrtho > 0.5 ? (1.0 / 28.0) : (1.0 / max(linDC, 1.0));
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

  float depthSilhouette = smoothstep(0.10, 0.30, depthEdge);
  float normalCrease = smoothstep(0.24, 0.58, normalBreak);
  float horizonFade = uIsOrtho > 0.5 ? 0.0 : smoothstep(24.0, 78.0, linDC);
  float edgeDistFade = 1.0 - horizonFade;
  float upAlign = dot(nC, normalize(uViewUpNormal));
  float flatFloorSuppress = 1.0 - smoothstep(0.90, 0.98, upAlign) * (1.0 - depthSilhouette);

  float edge3D = max(depthSilhouette * 1.18, normalCrease * 0.90) * edgeDistFade;
  float effectiveEdgeGain = uEdgeIntensity * (0.65 + 0.50 * clamp(uEdgeStrength, 0.0, 1.5));
  float hybridEdge = max(sobel2D * 1.10, edge3D) * flatFloorSuppress * effectiveEdgeGain;

  vec2 gradDir = vec2(gx, gy) + vec2(dGx * 3.0 + (dot(nR, nC) - dot(nL, nC)) * 0.65, dGy * 3.0 + (dot(nU, nC) - dot(nD, nC)) * 0.65) * flatFloorSuppress;
  if (length(gradDir) < 0.0001) {
    gradDir = vec2(dotLR, dotUD);
  }

  // 5. Luminance Calibration & Dithering (Bayer / Noise / Hybrid)
  float floorLuma = max(rawLuma - BLACK_FLOOR * 0.65, 0.0) / (1.0 - BLACK_FLOOR * 0.65);
  float lum = clamp(mix(rawLuma, floorLuma, 0.72), 0.0, 1.0);

  // Subtle sub-pixel luminance blend smooths moving edges across adjacent ASCII cells
  float subFloorLuma = max(subRawLuma - BLACK_FLOOR * 0.65, 0.0) / (1.0 - BLACK_FLOOR * 0.65);
  float subLum = clamp(mix(subRawLuma, subFloorLuma, 0.72), 0.0, 1.0);
  float fluidLum = mix(lum, subLum, 0.28);

  float bayerVal = bayer4x4(cellCoord);
  float noiseVal = hash21(cellCoord) - 0.5;
  float dither = bayerVal;
  if (uDitherAlgo == 1) {
    dither = noiseVal;
  } else if (uDitherAlgo == 2) {
    dither = mix(bayerVal, noiseVal, 0.4);
  }
  float ditheredLum = clamp(lum + dither * uDitherIntensity * 0.28, 0.0, 1.0);

  // 6. Edge Override Decision & Glyph Index Selection
  float safeRamp = max(uRampCount, 1.0);
  float glyphIdx = floor(ditheredLum * max(safeRamp - 1.0, 0.0) + 0.5);
  if (uRenderMode == 4) {
    // noise_field animated field perturbation
    float fieldWave = valueNoise(cellCoord * 0.28 + vec2(uTime * 0.85, -uTime * 0.60));
    float fieldLum = clamp(mix(ditheredLum, fieldWave, 0.36 + 0.24 * (1.0 - ditheredLum)), 0.0, 1.0);
    glyphIdx = floor(fieldLum * max(safeRamp - 1.0, 0.0) + 0.5);
  }

  bool isEdgeGlyph =
    !isEmptySky &&
    effectiveEdgeGain > 0.08 &&
    hybridEdge > max(0.22, uEdgeThreshold) &&
    emissiveFactor < 0.55 &&
    lum > 0.045;

  if (isEdgeGlyph) {
    float absAngleDeg = abs(atan(gradDir.y, gradDir.x)) * 57.2957795;
    float dirOffset = 1.0; // '|'
    if (absAngleDeg >= 67.5 && absAngleDeg < 112.5) {
      dirOffset = 0.0; // '-'
    } else if (absAngleDeg < 22.5 || absAngleDeg >= 157.5) {
      dirOffset = 1.0; // '|'
    } else {
      dirOffset = (gradDir.x * gradDir.y < 0.0) ? 2.0 : 3.0; // '/' or '\'
    }
    glyphIdx = safeRamp + dirOffset;
  }

  // 7. 6 Modular Render Modes
  float patternAlpha = 0.0;
  float clarity = 1.0 - horizonFade * 0.65;

  if (uRenderMode == 0 || uRenderMode == 4) {
    // ascii / noise_field
    patternAlpha = sampleGrainradAtlas(glyphIdx, localUv, clarity);
  } else if (uRenderMode == 1) {
    // halftone radial dot
    float dist = length(localUv - vec2(0.5));
    float radius = sqrt(ditheredLum) * 0.52;
    patternAlpha = 1.0 - smoothstep(radius - 0.06, radius + 0.06, dist);
  } else if (uRenderMode == 2) {
    // crosshatch (3 diagonal/horizontal layers across 0.14 / 0.38 / 0.65 / 0.86)
    float diagA = abs(fract((localUv.x + localUv.y) * 2.0) - 0.5);
    float diagB = abs(fract((localUv.x - localUv.y + 1.0) * 2.0) - 0.5);
    float horiz = abs(fract(localUv.y * 3.0) - 0.5);
    float h1 = (1.0 - smoothstep(0.08, 0.19, diagA)) * step(0.14, ditheredLum);
    float h2 = (1.0 - smoothstep(0.08, 0.19, diagB)) * step(0.38, ditheredLum);
    float h3 = (1.0 - smoothstep(0.08, 0.18, horiz)) * step(0.65, ditheredLum);
    float dense = smoothstep(0.86, 0.98, ditheredLum) * 0.45;
    patternAlpha = clamp(max(max(h1, h2), h3) + dense, 0.0, 1.0);
  } else if (uRenderMode == 3) {
    // contour-only over atlas
    patternAlpha = isEdgeGlyph ? sampleGrainradAtlas(glyphIdx, localUv, clarity) : 0.0;
  } else {
    // 5: threshold binary lithograph
    patternAlpha = smoothstep(0.42, 0.50, ditheredLum);
  }

  if (isEmptySky) {
    patternAlpha = 0.0;
  }

  // Modulate pattern stroke intensity gently by sub-pixel luminance ratio for fluid motion across cells
  float subRatio = clamp((subLum + 0.04) / (lum + 0.04), 0.72, 1.28);
  patternAlpha = clamp(mix(patternAlpha, patternAlpha * subRatio, 0.32), 0.0, 1.0);

  // 8. Grainrad Color Modes + Sub-Pixel Ink Continuity + Cell Underlay Composition
  vec3 blendedSrgb = mix(mappedSrgb, subMappedSrgb, 0.34);
  vec3 gradedInkSrgb = applyGrainradColorMode(blendedSrgb, fluidLum);
  if (isEdgeGlyph) {
    gradedInkSrgb = min(gradedInkSrgb * (1.16 + effectiveEdgeGain * 0.22), vec3(1.0));
  }

  vec3 inkLinear = srgbToLinear(clamp(gradedInkSrgb, 0.0, 1.0));

  // Preserve HDR emissive energy (> 0.95) for selective UnrealBloomPass
  if (emissiveFactor > 0.001) {
    vec3 hdrDir = peakChannel > 0.001 ? (hdrColor / peakChannel) : vec3(1.0);
    float hdrGain = mix(1.0, 1.40 + uEmissiveBoost * 0.78, emissiveFactor);
    vec3 emissiveLinear = hdrDir * clamp(peakChannel, 0.95, 2.35) * hdrGain * 0.62;
    if (uColorMode == 2) {
      emissiveLinear = srgbToLinear(uMonoTint) * clamp(peakChannel, 0.95, 2.35) * hdrGain * 0.62;
    } else if (uColorMode == 3) {
      emissiveLinear = vec3(clamp(peakChannel, 0.95, 2.35) * hdrGain * 0.55);
    }
    inkLinear = mix(inkLinear, emissiveLinear, emissiveFactor);
  }

  vec3 bgCol = uBackgroundColor + inkLinear * uBgIntensity;
  vec3 finalLinear = mix(bgCol, inkLinear, patternAlpha);

  // 9. Optional Digital Matrix Rain Veil ONLY in dark areas
  if (uMatrixRain > 0.5) {
    float darkMask = 1.0 - smoothstep(0.25, 0.72, lum);
    if (darkMask > 0.01) {
      float colSeed = hash21(vec2(cellCoord.x, 19.7));
      float colSpeed = 4.5 + colSeed * 8.5;
      float headY = fract(colSeed * 7.13 + uTime * colSpeed * 0.055) * 44.0;
      float trailDist = mod(headY - cellCoord.y, 44.0);
      float trailMask = exp(-trailDist * 0.24) * step(trailDist, 14.0) * step(0.42, colSeed);
      if (trailMask > 0.03) {
        float rainGlyph = floor(hash21(cellCoord + floor(uTime * 6.5)) * max(safeRamp - 1.0, 1.0)) + 1.0;
        float rainAlpha = sampleGrainradAtlas(rainGlyph, localUv, 1.0);
        float isHead = step(trailDist, 1.2);
        vec3 rainGreen = mix(vec3(0.03, 0.26, 0.09), vec3(0.18, 0.96, 0.42), isHead);
        finalLinear += rainGreen * rainAlpha * trailMask * darkMask * 0.55;
      }
    }
  }

  gl_FragColor = vec4(max(finalLinear, vec3(0.0)), 1.0);
}
