uniform float uTime;
uniform float uClothSway;
uniform float uClothFolds;
uniform float uMoveSpeed;
uniform vec3 uClothVelocity;
uniform float uStridePhase;
uniform float uClothFlare;
uniform float uAttackFlare;

varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vLocalPos;
varying vec3 vInstanceColor;
varying float vViewDist;
varying vec3 vVertColor;
varying float vFoldCrest;

#include <skinning_pars_vertex>

vec3 safeNormalize(vec3 v, vec3 fallback) {
  float lenSq = dot(v, v);
  return lenSq > 1e-8 ? v * inversesqrt(lenSq) : fallback;
}

void main() {
  vUv = uv;
  vFoldCrest = 0.0;

  #ifdef USE_COLOR
    vVertColor = color;
  #else
    vVertColor = vec3(1.0);
  #endif

  #include <beginnormal_vertex>
  #include <skinbase_vertex>
  #include <skinnormal_vertex>
  #include <begin_vertex>
  #include <skinning_vertex>

  vLocalPos = transformed;

  vec4 localPos = vec4(transformed, 1.0);
  vec3 localNormal = safeNormalize(objectNormal, vec3(0.0, 1.0, 0.0));
  vec3 instCol = vec3(1.0);

  // Articulated cloth billowing, sculpted vertical pleats, stride flutter & smooth bell flare
  // Strictly locked (0.0) at and above waist/shoulder caps so shoulders never break silhouette
  if (uClothSway > 0.0001 || uClothFolds > 0.0001) {
    float waistLock = smoothstep(-0.02, -0.78, position.y);
    float uvHem = clamp(1.0 - smoothstep(0.06, 0.92, uv.y), 0.0, 1.0);
    float hemWeight = waistLock * mix(0.65, 1.0, uvHem);

    float rXZ = length(position.xz);
    float safeRXZ = max(rXZ, 0.0001);
    bool hasRadialAxis = rXZ > 0.0001;
    vec2 radDir = hasRadialAxis ? (position.xz / safeRXZ) : vec2(0.0, 1.0);
    vec2 tangDir = vec2(-radDir.y, radDir.x);

    if (uClothFolds > 0.0001) {
      float radialMask = smoothstep(0.04, 0.14, rXZ);
      float theta = hasRadialAxis ? atan(position.z, position.x) : 0.0;
      float phaseA = theta * 7.0 - position.y * 1.45 + uStridePhase * 0.42;
      float phaseB = theta * 13.0 + position.y * 2.15 - uTime * 1.15;
      float foldWave = sin(phaseA) * 0.74 + cos(phaseB) * 0.26;
      float dFoldDTheta = cos(phaseA) * (0.74 * 7.0) - sin(phaseB) * (0.26 * 13.0);

      // Subtle sculpted vertical pleats on upper torso (normal-only above waist, radial below waist)
      float upperCrease = smoothstep(0.76, 0.14, position.y) * 0.34;
      float crestWeight = max(waistLock, upperCrease) * radialMask;
      float foldDisp = foldWave * uClothFolds * waistLock * radialMask;
      localPos.x += radDir.x * foldDisp;
      localPos.z += radDir.y * foldDisp;

      float slopeScale = clamp(uClothFolds * crestWeight / max(safeRXZ, 0.14), 0.0, 0.78);
      localNormal.xz -= tangDir * (dFoldDTheta * 0.30 * slopeScale);
      localNormal = safeNormalize(localNormal, vec3(0.0, 1.0, 0.0));
      vFoldCrest = clamp(foldWave * crestWeight, -1.0, 1.0);
    }

    if (uClothSway > 0.0001 && hemWeight > 0.0001) {
      float speedMag = length(uClothVelocity.xz);
      float speedBoost = 1.0 + clamp(max(uMoveSpeed, speedMag) * 0.26, 0.0, 2.0);

      float waveA = sin(uTime * (2.8 * speedBoost) + position.y * 4.4 + position.x * 5.0 + uStridePhase);
      float waveB = cos(uTime * (4.1 * speedBoost) - position.z * 5.2 + position.y * 2.6) * 0.45;
      float flutter = (waveA + waveB) * uClothSway * hemWeight * (0.62 + 0.38 * speedBoost);

      // Continuous radial bell flare & directional trailing lag below the waist on sprint/dash
      float swayRadialMask = smoothstep(0.005, 0.06, rXZ);
      float bellExpand = (0.024 + uClothFlare * 0.058) * waistLock * waistLock * swayRadialMask;
      float lagFactor = (0.042 + uClothFlare * 0.052) * hemWeight * hemWeight;
      localPos.x += radDir.x * bellExpand + flutter - clamp(uClothVelocity.x, -10.0, 10.0) * lagFactor * 0.34;
      localPos.z += radDir.y * bellExpand + flutter * 0.72 - clamp(uClothVelocity.z, -10.0, 10.0) * lagFactor;

      // Martial lunge / slash flare opens coat front slit cleanly to reveal hakama legs
      if (uAttackFlare > 0.001) {
        float burst = uAttackFlare * hemWeight * swayRadialMask * (0.15 + 0.05 * sin(uTime * 14.0 + position.x * 6.0));
        float frontSide = position.x > 0.0001 ? 1.0 : (position.x < -0.0001 ? -1.0 : 0.0);
        float frontOpen = smoothstep(-0.08, 0.18, position.z) * frontSide * uAttackFlare * hemWeight * 0.13;
        localPos.x += radDir.x * burst + frontOpen;
        localPos.z += radDir.y * burst;
        localPos.y += burst * 0.24;
      }
    }
  }

  #ifdef USE_INSTANCING
    localPos = instanceMatrix * localPos;
    localNormal = safeNormalize(mat3(instanceMatrix) * localNormal, vec3(0.0, 1.0, 0.0));
  #endif

  #ifdef USE_INSTANCING_COLOR
    instCol = instanceColor;
  #endif

  vec4 worldPosition = modelMatrix * localPos;
  vWorldPos = worldPosition.xyz;
  vWorldNormal = safeNormalize(mat3(modelMatrix) * localNormal, vec3(0.0, 1.0, 0.0));
  vInstanceColor = instCol;
  vViewDist = length(cameraPosition - worldPosition.xyz);

  gl_Position = projectionMatrix * viewMatrix * worldPosition;
}

