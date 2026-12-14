uniform float uTime;
uniform float uClothSway;
uniform float uMoveSpeed;

varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vLocalPos;
varying vec3 vInstanceColor;
varying float vViewDist;

void main() {
  vUv = uv;
  vLocalPos = position;

  vec4 localPos = vec4(position, 1.0);
  vec3 localNormal = normal;
  vec3 instCol = vec3(1.0);

  // Subtle organic cloth wave deformation for character robes & sleeves (stronger near lower hem)
  if (uClothSway > 0.0001) {
    float hemWeight = clamp(1.0 - smoothstep(0.15, 2.25, position.y), 0.0, 1.0);
    float speedBoost = 1.0 + clamp(uMoveSpeed * 0.25, 0.0, 1.6);
    float waveA = sin(uTime * (2.6 * speedBoost) + position.y * 3.8 + position.x * 4.5);
    float waveB = cos(uTime * (4.1 * speedBoost) - position.z * 5.2 + position.y * 2.4) * 0.45;
    float flutter = (waveA + waveB) * uClothSway * hemWeight * (0.65 + 0.35 * speedBoost);
    localPos.x += flutter;
    localPos.z += flutter * 0.72;
  }

  #ifdef USE_INSTANCING
    localPos = instanceMatrix * localPos;
    localNormal = mat3(instanceMatrix) * localNormal;
  #endif

  #ifdef USE_INSTANCING_COLOR
    instCol = instanceColor;
  #endif

  vec4 worldPosition = modelMatrix * localPos;
  vWorldPos = worldPosition.xyz;
  vWorldNormal = normalize(mat3(modelMatrix) * localNormal);
  vInstanceColor = instCol;
  vViewDist = length(cameraPosition - worldPosition.xyz);

  gl_Position = projectionMatrix * viewMatrix * worldPosition;
}
