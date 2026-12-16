import * as THREE from 'three';
import { PlayerMovementState } from '../../core/EventBus';
import { AsciiMaterialFactory } from '../../graphics/AsciiMaterialFactory';
import { AsciiSurfaceMaterial, SceneLightRegistry } from '../../graphics/AsciiSurfaceMaterial';
import {
  getAuraPresetSpec,
  mergeNormalizedGeometries,
  type AuraPreset,
  type MergeGeometryEntry,
} from '../../graphics/EmissiveFxBuilder';
import { GlyphAtlasGenerator, type SamuraiArmorAtlasBundle } from '../../graphics/GlyphAtlasGenerator';
import type { ProceduralTextureLibrary } from '../../graphics/ProceduralTextureLibrary';
import {
  SURFACE_DASH_RAMP,
  SURFACE_FLAME_RAMP,
  SURFACE_HERO_RAMP,
} from '../../graphics/asciiMath';
import {
  stepWeaponCombatStance,
  WEAPON_COMBAT_HOLD_SECONDS,
  type ActionAnimationSnapshot,
} from './PlayerStateMachine';
import {
  SkinnedAsciiCharacter,
  type PlayerModelMode,
  type SkinnedGlbStatus,
} from './SkinnedAsciiCharacter';

export type { PlayerModelMode, SkinnedGlbStatus };

const DASH_AFTERIMAGE_POOL_SIZE = 5;
const RUN_AFTERIMAGE_LIFETIME = 0.24;
const DASH_AFTERIMAGE_LIFETIME = 0.35;
const RUN_AFTERIMAGE_INTERVAL = 0.085;
const DASH_AFTERIMAGE_INTERVAL = 0.036;

const AMBIENT_EMBER_COUNT = 42;
const BLADE_FLAME_COUNT = 34;
const DASH_Z_GLYPHS_PER_CLONE = 20;
const DASH_RING_Z_COUNT = DASH_AFTERIMAGE_POOL_SIZE * DASH_Z_GLYPHS_PER_CLONE;
const DASH_RING_DURATION = 0.35;

// Dedicated elemental aura glyph strip: 1:'#', 2:'*', 3:'+', 4:'^', 5:'|', 6:':', 7:'.', 8:'~', 9:'8'
const AURA_ELEMENTAL_RAMP = ' #*+^|:.~8';
const SPECTRAL_BLUE_GLYPHS: readonly number[] = [1, 2, 3];
const GOLDEN_FLAME_GLYPHS: readonly number[] = [1, 2, 4, 8, 3];
const LIGHTNING_ARC_GLYPHS: readonly number[] = [3, 2, 5, 1];
const FROST_CRYSTAL_GLYPHS: readonly number[] = [2, 3, 7, 9];
const CELESTIAL_GOLD_GLYPHS: readonly number[] = [3, 5, 6];
const BLADE_FLAME_GLYPHS: readonly number[] = [4, 3, 2, 5, 6];

const CONTACT_SHADOW_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const CONTACT_SHADOW_FRAG = /* glsl */ `
  precision highp float;
  uniform float uOpacity;
  varying vec2 vUv;

  void main() {
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    if (r > 1.0) discard;
    float core = exp(-r * r * 3.1);
    float subtleRing = exp(-pow((r - 0.72) / 0.10, 2.0)) * 0.12;
    vec3 col = mix(vec3(0.01, 0.014, 0.024), vec3(0.18, 0.32, 0.44), subtleRing);
    float alpha = clamp((core * 0.80 + subtleRing) * uOpacity, 0.0, 0.86);
    gl_FragColor = vec4(col, alpha);
  }
`;

const FOOTPRINT_AURA_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const FOOTPRINT_AURA_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uGlyphAtlas;
  uniform float uGlyphCount;
  uniform float uTime;
  uniform float uOpacity;
  uniform float uCombatIntensity;
  uniform float uMoveFactor;
  uniform vec3 uAuraOuterColor;
  uniform vec3 uAuraInnerColor;

  varying vec2 vUv;

  const float PI = 3.14159265359;
  const float TWO_PI = 6.28318530718;

  void main() {
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    if (r < 0.24 || r > 0.99) discard;

    float angle = atan(p.y, p.x);
    if (angle < 0.0) angle += TWO_PI;

    // Outer telemetry character ring (r ~ 0.78..0.95) & inner counter-rotating ring (r ~ 0.50..0.64)
    float outerBand = smoothstep(0.75, 0.79, r) * (1.0 - smoothstep(0.93, 0.97, r));
    float innerBand = smoothstep(0.48, 0.52, r) * (1.0 - smoothstep(0.62, 0.66, r));
    float ringMask = max(outerBand, innerBand * 0.84);
    if (ringMask < 0.02) discard;

    bool isOuter = outerBand >= innerBand;
    float segCount = isOuter ? 36.0 : 22.0;
    float rotSpeed = isOuter ? (0.24 + uMoveFactor * 0.35 + uCombatIntensity * 0.45) : -(0.38 + uCombatIntensity * 0.55);
    float spunAngle = mod(angle + uTime * rotSpeed + TWO_PI * 4.0, TWO_PI);

    float cellFloat = (spunAngle / TWO_PI) * segCount;
    float cellIndex = floor(cellFloat);
    float cellU = fract(cellFloat);
    float cellV = isOuter
      ? clamp((r - 0.76) / 0.20, 0.0, 1.0)
      : clamp((r - 0.49) / 0.16, 0.0, 1.0);

    // Deterministic telemetry glyph selection from ' -+=08$' (indices 1..6)
    float hash = fract(sin(cellIndex * 12.9898 + (isOuter ? 78.233 : 41.157)) * 43758.5453);
    float cycleShift = floor(uTime * (1.3 + uCombatIntensity * 2.5) + hash * 6.0);
    float glyphIdx = 1.0 + mod(floor(hash * 6.0) + cycleShift, max(1.0, uGlyphCount - 1.0));

    // Crisp padding inside each radial glyph cell
    if (cellU < 0.14 || cellU > 0.86 || cellV < 0.10 || cellV > 0.90) discard;
    vec2 localUv = vec2((cellU - 0.14) / 0.72, (cellV - 0.10) / 0.80);
    vec2 safeUv = mix(vec2(0.08), vec2(0.92), localUv);
    vec2 atlasUv = vec2((glyphIdx + safeUv.x) / max(uGlyphCount, 1.0), safeUv.y);
    float glyphMask = smoothstep(0.28, 0.66, texture2D(uGlyphAtlas, atlasUv).r);
    if (glyphMask < 0.04) discard;

    float pulse = 0.78 + 0.22 * sin(uTime * 2.5 + cellIndex * 0.55);
    vec3 combatCol = vec3(1.10, 0.40, 0.20);

    vec3 baseCol = isOuter ? uAuraOuterColor : uAuraInnerColor;
    vec3 finalCol = mix(baseCol, combatCol, uCombatIntensity * 0.55);
    float activity = max(uCombatIntensity, uMoveFactor);
    float idleDamp = mix(0.55, 1.0, smoothstep(0.08, 0.22, activity));
    float finalAlpha = glyphMask * ringMask * pulse * uOpacity * (isOuter ? 0.56 : 0.48) * idleDamp;
    gl_FragColor = vec4(finalCol, clamp(finalAlpha, 0.0, 0.78));
  }
`;

const RUNIC_SAYA_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const RUNIC_SAYA_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uGlyphAtlas;
  uniform float uGlyphCount;
  uniform float uTime;
  uniform float uCombatIntensity;

  varying vec2 vUv;

  void main() {
    float cols = 18.0;
    float scrollU = fract(vUv.x * cols - uTime * (0.45 + uCombatIntensity * 1.4));
    float cellId = floor(vUv.x * cols);

    float hash = fract(sin(cellId * 19.31 + 3.17) * 29481.73);
    float glyphIdx = 2.0 + mod(floor(hash * 8.0) + floor(uTime * 1.8 + cellId), max(1.0, uGlyphCount - 2.0));

    vec2 localUv = vec2(scrollU, vUv.y);
    if (localUv.x < 0.10 || localUv.x > 0.90 || localUv.y < 0.14 || localUv.y > 0.86) discard;
    vec2 safeUv = mix(vec2(0.08), vec2(0.92), vec2((localUv.x - 0.10) / 0.80, (localUv.y - 0.14) / 0.72));
    vec2 atlasUv = vec2((glyphIdx + safeUv.x) / max(uGlyphCount, 1.0), safeUv.y);
    float mask = smoothstep(0.24, 0.66, texture2D(uGlyphAtlas, atlasUv).r);
    if (mask < 0.05) discard;

    float shimmer = 0.75 + 0.25 * sin(uTime * 4.2 + cellId * 1.1);
    vec3 cyanRune = vec3(0.32, 0.92, 1.14);
    vec3 goldRune = vec3(1.18, 0.84, 0.30);
    float goldMix = clamp(step(0.68, hash) * 0.85 + uCombatIntensity * 0.45, 0.0, 1.0);
    vec3 col = mix(cyanRune, goldRune, goldMix) * shimmer;

    // Fade ends near koiguchi/kojiri collars
    float edgeFade = smoothstep(0.0, 0.08, vUv.x) * (1.0 - smoothstep(0.92, 1.0, vUv.x));
    gl_FragColor = vec4(col, mask * edgeFade * 0.92);
  }
`;

const GLYPH_BILLBOARD_VERT = /* glsl */ `
  attribute vec4 aGlyphMeta; // x = glyphIndex, y = scale, z = alpha, w = tiltZ
  attribute vec3 aGlyphColor;

  varying vec2 vUv;
  varying float vGlyphIdx;
  varying float vAlpha;
  varying vec3 vColor;

  void main() {
    vUv = uv;
    vGlyphIdx = aGlyphMeta.x;
    vAlpha = aGlyphMeta.z;
    vColor = aGlyphColor;

    vec3 localCenter = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
    vec3 worldCenter = (modelMatrix * vec4(localCenter, 1.0)).xyz;

    vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);

    float sz = aGlyphMeta.y;
    vec3 worldPos = worldCenter + (camRight * position.x + camUp * position.y) * sz;
    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
  }
`;

const GLYPH_BILLBOARD_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uGlyphAtlas;
  uniform float uGlyphCount;
  uniform float uGlobalOpacity;

  varying vec2 vUv;
  varying float vGlyphIdx;
  varying float vAlpha;
  varying vec3 vColor;

  void main() {
    vec2 safeUv = mix(vec2(0.07), vec2(0.93), vUv);
    float idx = floor(clamp(vGlyphIdx, 0.0, max(uGlyphCount - 1.0, 0.0)));
    vec2 atlasUv = vec2((idx + safeUv.x) / max(uGlyphCount, 1.0), safeUv.y);
    float mask = texture2D(uGlyphAtlas, atlasUv).r;
    float glyphAlpha = smoothstep(0.24, 0.66, mask) * vAlpha * uGlobalOpacity;
    if (glyphAlpha < 0.02) discard;
    gl_FragColor = vec4(vColor, glyphAlpha);
  }
`;

interface DashAfterimageSlot {
  mesh: THREE.Mesh;
  material: AsciiSurfaceMaterial;
  age: number;
  lifetime: number;
  peakOpacity: number;
  isDash: boolean;
  activeSlot: boolean;
}

interface BillboardGlyphSystem {
  mesh: THREE.InstancedMesh;
  geometry: THREE.PlaneGeometry;
  material: THREE.ShaderMaterial;
  metaAttr: THREE.InstancedBufferAttribute;
  colorAttr: THREE.InstancedBufferAttribute;
  count: number;
}

interface KusazuriPanelSlot {
  pivot: THREE.Group;
  basePitch: number;
  baseRoll: number;
  role: 'frontLeft' | 'frontRight' | 'sideLeft' | 'sideRight' | 'backLeft' | 'backRight';
  pitch: number;
  roll: number;
}

export interface PlayerVisualOptions {
  lightRegistry?: SceneLightRegistry;
  heroAtlas?: GlyphAtlasGenerator;
  dashAtlas?: GlyphAtlasGenerator;
  flameAtlas?: GlyphAtlasGenerator;
  pbrTextures?: ProceduralTextureLibrary;
  scene?: THREE.Scene;
  hatVisible?: boolean;
}

export interface PlayerSyncExtras {
  verticalVelocity?: number;
  velocityX?: number;
  velocityZ?: number;
  grounded?: boolean;
  bankAngle?: number;
  slopePitch?: number;
  slopeRoll?: number;
  groundHeight?: number;
  action?: Readonly<ActionAnimationSnapshot>;
  onFootstep?: (foot: 'left' | 'right', isRunning: boolean) => void;
}

const _scratchMat = new THREE.Matrix4();
const _scratchWorldPos = new THREE.Vector3();
const _tmpDummy = new THREE.Object3D();

function damp(current: number, target: number, lambda: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-lambda * dt));
}

function makeMat(
  px: number,
  py: number,
  pz: number,
  rx = 0,
  ry = 0,
  rz = 0,
  sx = 1,
  sy = 1,
  sz = 1
): THREE.Matrix4 {
  _tmpDummy.position.set(px, py, pz);
  _tmpDummy.rotation.set(rx, ry, rz);
  _tmpDummy.scale.set(sx, sy, sz);
  _tmpDummy.updateMatrix();
  return _tmpDummy.matrix.clone();
}

/**
 * Curved lamellar armor plate segment (used for shikoro neck guard, sode pauldrons,
 * kusazuri tasset skirt panels, and armored chest ribs).
 */
function createCurvedArmorPlate(
  width: number,
  height: number,
  thickness: number,
  curveDepth: number,
  taperBottom = 1.0,
  segX = 8,
  segY = 4
): THREE.BufferGeometry {
  const geo = new THREE.BoxGeometry(width, height, thickness, segX, segY, 1);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  const halfW = Math.max(0.001, width * 0.5);
  const halfH = Math.max(0.001, height * 0.5);
  // World-proportional UV scale so every curved plate renders crisp, identical-size ASCII characters
  const uvScaleU = Math.max(0.18, width * 1.45);
  const uvScaleV = Math.max(0.14, height * 1.45);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const u = x / halfW; // -1..1
    const v = 0.5 - y / (2.0 * halfH); // 0 top .. 1 bottom
    const widthScale = THREE.MathUtils.lerp(1.0, taperBottom, v);
    const bendZ = -u * u * curveDepth;
    const flareZ = v * curveDepth * 0.35;
    pos.setXYZ(i, x * widthScale, y, z + bendZ + flareZ);
    if (uv) {
      uv.setXY(i, uv.getX(i) * uvScaleU, uv.getY(i) * uvScaleV);
    }
  }
  if (uv) uv.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

/**
 * Sculpted anatomical Samurai Dō (cuirass) with subtle V-taper and horizontal lamellar ridges.
 */
function createSamuraiDoCuirass(): THREE.BufferGeometry {
  const profile = [
    new THREE.Vector2(0.188, 0.0),
    new THREE.Vector2(0.198, 0.11),
    new THREE.Vector2(0.208, 0.14),
    new THREE.Vector2(0.202, 0.24),
    new THREE.Vector2(0.218, 0.27),
    new THREE.Vector2(0.215, 0.38),
    new THREE.Vector2(0.236, 0.42),
    new THREE.Vector2(0.242, 0.53),
    new THREE.Vector2(0.264, 0.58),
    new THREE.Vector2(0.258, 0.67),
    new THREE.Vector2(0.195, 0.74),
    new THREE.Vector2(0.125, 0.79),
  ];
  const geo = new THREE.LatheGeometry(profile, 24);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    // Flatten chest slightly front-to-back & give subtle sculptural breastplate relief
    const chestBoost = y > 0.36 && y < 0.68 && z > 0 ? 1.07 : 0.84;
    pos.setXYZ(i, x * 1.04, y, z * chestBoost);
    if (uv) {
      uv.setXY(i, uv.getX(i) * 1.25, THREE.MathUtils.clamp(y / 0.79, 0, 1));
    }
  }
  if (uv) uv.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

/**
 * Faceted Kabuto helmet bowl (Suji-Bachi) with brow visor (Mabizashi), fukigaeshi & radial iron ribs.
 */
function createKabutoDomeGeometry(): THREE.BufferGeometry {
  const entries: MergeGeometryEntry[] = [];

  const domeProfile = [
    new THREE.Vector2(0.194, 0.0),
    new THREE.Vector2(0.204, 0.045),
    new THREE.Vector2(0.196, 0.125),
    new THREE.Vector2(0.172, 0.195),
    new THREE.Vector2(0.125, 0.255),
    new THREE.Vector2(0.062, 0.292),
    new THREE.Vector2(0.0, 0.302),
  ];
  const dome = new THREE.LatheGeometry(domeProfile, 16);
  const dPos = dome.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < dPos.count; i++) {
    dPos.setZ(i, dPos.getZ(i) * 1.06);
  }
  dome.computeVertexNormals();
  entries.push({ geometry: dome, matrix: makeMat(0, 0.255, 0) });

  // 8 sculpted radial iron ridges (suji) hugging the kabuto dome
  for (let r = 0; r < 8; r++) {
    const theta = (r / 8) * Math.PI * 2;
    const rib = new THREE.TorusGeometry(0.198, 0.0085, 5, 14, Math.PI * 0.48);
    entries.push({
      geometry: rib,
      matrix: makeMat(0, 0.295, 0, 0, theta, 0, 1.0, 1.28, 1.05),
    });
  }

  // Forward-angled brow visor (mabizashi) casting fierce shadow over the eyes
  const visor = createCurvedArmorPlate(0.33, 0.092, 0.022, 0.098, 1.08, 10, 2);
  entries.push({
    geometry: visor,
    matrix: makeMat(0, 0.268, 0.208, -0.48, 0, 0),
  });

  // Curved fukigaeshi side turnbacks flanking the temples
  const turnbackL = createCurvedArmorPlate(0.098, 0.118, 0.018, 0.025, 0.92, 4, 2);
  const turnbackR = createCurvedArmorPlate(0.098, 0.118, 0.018, 0.025, 0.92, 4, 2);
  entries.push({
    geometry: turnbackL,
    matrix: makeMat(-0.208, 0.25, 0.085, -0.1, -1.18, 0.22),
  });
  entries.push({
    geometry: turnbackR,
    matrix: makeMat(0.208, 0.25, 0.085, -0.1, 1.18, -0.22),
  });

  return mergeNormalizedGeometries(entries, true);
}

/**
 * Multi-tier sweeping curved Shikoro lamellar neck guard in indigo odoshi steel wrapping sides & rear.
 */
function createShikoroIndigoGeometry(): THREE.BufferGeometry {
  const entries: MergeGeometryEntry[] = [];
  for (let tier = 0; tier < 3; tier++) {
    const radiusTop = 0.205 + tier * 0.032;
    const radiusBot = radiusTop + 0.042;
    const shikoro = new THREE.CylinderGeometry(
      radiusTop,
      radiusBot,
      0.072,
      18,
      1,
      true,
      Math.PI * 0.28,
      Math.PI * 1.44
    );
    const sUv = shikoro.attributes.uv as THREE.BufferAttribute;
    if (sUv) {
      for (let k = 0; k < sUv.count; k++) {
        sUv.setXY(k, sUv.getX(k) * 0.96, sUv.getY(k) * 0.24 + tier * 0.26);
      }
      sUv.needsUpdate = true;
    }
    entries.push({
      geometry: shikoro,
      matrix: makeMat(0, 0.24 - tier * 0.054, -0.015),
    });
  }
  return mergeNormalizedGeometries(entries, true);
}

/**
 * Lowest crimson-laced tier of the Shikoro neck guard framing the shoulders.
 */
function createShikoroCrimsonTrimGeometry(): THREE.BufferGeometry {
  const radiusTop = 0.205 + 3 * 0.030;
  const radiusBot = radiusTop + 0.046;
  const trim = new THREE.CylinderGeometry(
    radiusTop,
    radiusBot,
    0.058,
    18,
    1,
    true,
    Math.PI * 0.28,
    Math.PI * 1.44
  );
  const sUv = trim.attributes.uv as THREE.BufferAttribute;
  if (sUv) {
    for (let k = 0; k < sUv.count; k++) {
      sUv.setXY(k, sUv.getX(k) * 0.96, sUv.getY(k) * 0.22);
    }
    sUv.needsUpdate = true;
  }
  trim.translate(0, 0.078, -0.015);
  trim.computeVertexNormals();
  return trim;
}

/**
 * Sculpted Golden Crescent Kuwagata Crest + Central Maedate Boss + Fukigaeshi & Visor Trims.
 */
function createKuwagataCrestGeometry(): THREE.BufferGeometry {
  const entries: MergeGeometryEntry[] = [];

  // Sweeping notched golden crescent moon horns (matching reference silhouette)
  const crescent = new THREE.Shape();
  crescent.moveTo(0.0, -0.016);
  crescent.bezierCurveTo(0.115, -0.01, 0.26, 0.08, 0.325, 0.30);
  crescent.lineTo(0.285, 0.312);
  crescent.lineTo(0.265, 0.285);
  crescent.lineTo(0.242, 0.295);
  crescent.bezierCurveTo(0.19, 0.125, 0.095, 0.056, 0.0, 0.056);
  crescent.bezierCurveTo(-0.095, 0.056, -0.19, 0.125, -0.242, 0.295);
  crescent.lineTo(-0.265, 0.285);
  crescent.lineTo(-0.285, 0.312);
  crescent.lineTo(-0.325, 0.30);
  crescent.bezierCurveTo(-0.26, 0.08, -0.115, -0.01, 0.0, -0.016);

  const hornGeo = new THREE.ExtrudeGeometry(crescent, {
    depth: 0.022,
    bevelEnabled: true,
    bevelThickness: 0.009,
    bevelSize: 0.008,
    bevelSegments: 2,
    curveSegments: 16,
  });
  hornGeo.center();
  entries.push({
    geometry: hornGeo,
    matrix: makeMat(0, 0.445, 0.215, -0.15, 0, 0),
  });

  // Central sculpted Maedate sun/mon boss medallion & mounting bracket
  entries.push({
    geometry: new THREE.CylinderGeometry(0.058, 0.064, 0.034, 14),
    matrix: makeMat(0, 0.328, 0.228, Math.PI * 0.5 - 0.16, 0, 0),
  });
  entries.push({
    geometry: new THREE.TorusGeometry(0.058, 0.008, 6, 14),
    matrix: makeMat(0, 0.328, 0.242, -0.16, 0, 0),
  });

  // Top Tehen crown ring finial
  entries.push({
    geometry: new THREE.TorusGeometry(0.042, 0.012, 6, 14),
    matrix: makeMat(0, 0.562, 0, Math.PI * 0.5, 0, 0),
  });

  // Gold brow visor trim & fukigaeshi temple medallions
  entries.push({
    geometry: new THREE.TorusGeometry(0.17, 0.008, 5, 18, Math.PI * 0.86),
    matrix: makeMat(0, 0.264, 0.086, Math.PI * 0.5 - 0.36, 0, Math.PI * 0.07),
  });
  entries.push({
    geometry: new THREE.BoxGeometry(0.016, 0.092, 0.078),
    matrix: makeMat(-0.218, 0.255, 0.085, -0.1, 0.22, 0.2),
  });
  entries.push({
    geometry: new THREE.BoxGeometry(0.016, 0.092, 0.078),
    matrix: makeMat(0.218, 0.255, 0.085, -0.1, -0.22, -0.2),
  });

  return mergeNormalizedGeometries(entries, true);
}

/**
 * Two-strand helical twisted braided rope torus for the Samurai waist obi belt.
 */
function createTwistedObiRopeGeometry(
  majorRadiusX: number,
  majorRadiusZ: number,
  strandRadius: number,
  twists = 14,
  tubularSegs = 84,
  radialSegs = 6
): THREE.BufferGeometry {
  const entries: MergeGeometryEntry[] = [];
  for (let strand = 0; strand < 2; strand++) {
    const phase = strand * Math.PI;
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i < tubularSegs; i++) {
      const t = (i / tubularSegs) * Math.PI * 2;
      const helix = t * twists + phase;
      const rOff = Math.cos(helix) * strandRadius * 0.68;
      const yOff = Math.sin(helix) * strandRadius * 0.68;
      pts.push(
        new THREE.Vector3(
          Math.cos(t) * (majorRadiusX + rOff),
          yOff,
          Math.sin(t) * (majorRadiusZ + rOff)
        )
      );
    }
    const curve = new THREE.CatmullRomCurve3(pts, true);
    const tube = new THREE.TubeGeometry(curve, tubularSegs, strandRadius, radialSegs, true);
    const tUv = tube.attributes.uv as THREE.BufferAttribute;
    if (tUv) {
      for (let k = 0; k < tUv.count; k++) {
        tUv.setXY(k, tUv.getX(k) * 4.5, tUv.getY(k) * 0.5);
      }
      tUv.needsUpdate = true;
    }
    entries.push({ geometry: tube, matrix: makeMat(0, 0, 0) });
  }
  return mergeNormalizedGeometries(entries, true);
}

/**
 * U-shaped gold border frame hugging curved sode pauldrons or kusazuri tasset skirt panels.
 */
function createPlateGoldBorderFrame(
  width: number,
  height: number,
  curveDepth: number,
  taperBottom: number,
  barThick = 0.015
): THREE.BufferGeometry {
  const entries: MergeGeometryEntry[] = [];
  const halfW = width * 0.5;
  const sideH = height;

  // Left & right vertical bars following the plate taper & curvature
  const makeSideBar = (sideSign: -1 | 1): THREE.BufferGeometry => {
    const bar = new THREE.BoxGeometry(barThick, sideH, barThick * 1.4, 1, 6, 1);
    const pos = bar.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const v = 0.5 - y / sideH;
      const edgeX = sideSign * halfW * THREE.MathUtils.lerp(1.0, taperBottom, v);
      const bendZ = -curveDepth + v * curveDepth * 0.35;
      pos.setXYZ(i, x + edgeX, y, z + bendZ);
    }
    bar.computeVertexNormals();
    return bar;
  };

  entries.push({ geometry: makeSideBar(-1), matrix: makeMat(0, 0, 0) });
  entries.push({ geometry: makeSideBar(1), matrix: makeMat(0, 0, 0) });

  // Curved bottom horizontal bar
  const botBar = createCurvedArmorPlate(
    width * taperBottom + barThick,
    barThick * 1.15,
    barThick * 1.5,
    curveDepth,
    1.0,
    6,
    1
  );
  entries.push({
    geometry: botBar,
    matrix: makeMat(0, -height * 0.5 + barThick * 0.35, curveDepth * 0.35),
  });

  return mergeNormalizedGeometries(entries, true);
}

/**
 * Wide pleated Samurai Hakama trouser leg with front & side box-pleat ridges + knee tie cuff.
 */
function createPleatedHakamaThighGeometry(): THREE.BufferGeometry {
  const height = 0.46;
  const geo = new THREE.CylinderGeometry(0.158, 0.145, height, 18, 6);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const t = THREE.MathUtils.clamp(0.5 - y / height, 0, 1); // 0 top .. 1 bottom
    const angle = Math.atan2(z, x);
    // Crisp billowing hakama pleats widest at mid-thigh, gathered cleanly at knee binding
    const billow = t < 0.82 ? 1.0 + Math.sin((t / 0.82) * Math.PI) * 0.18 : 0.72;
    const pleatWave = 1.0 + Math.cos(angle * 6.0) * 0.085 * (1.0 - t * 0.35);
    pos.setXYZ(i, x * billow * pleatWave, y - 0.23, z * billow * pleatWave * 1.06);
    if (uv) {
      uv.setXY(i, uv.getX(i) * 1.35, uv.getY(i) * 1.2);
    }
  }
  if (uv) uv.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

/**
 * Curved Katana blade geometry along a graceful sori (curve) with tapered kissaki tip.
 */
function createCurvedKatanaBladeGeometry(length = 1.56): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(0, 0);
  shape.quadraticCurveTo(0.045, length * 0.52, 0.085, length * 0.92);
  shape.lineTo(0.068, length);
  shape.lineTo(0.048, length * 0.91);
  shape.quadraticCurveTo(0.012, length * 0.52, -0.024, 0);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.012,
    bevelEnabled: true,
    bevelThickness: 0.004,
    bevelSize: 0.004,
    bevelSegments: 1,
    curveSegments: 12,
  });
  geo.translate(0, 0, -0.006);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Curved Runic Ribbon Geometry hugging the outer spine of the left-hip Saya scabbard.
 */
function createRunicSayaRibbonGeometry(curve: THREE.CatmullRomCurve3): THREE.BufferGeometry {
  const segs = 28;
  const halfW = 0.020;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const pt = curve.getPoint(t);
    // Outward offset toward -X/+Z (visible from both front-left and rear-left views)
    const ox = -0.022;
    const oz = 0.014;
    positions.push(pt.x + ox, pt.y + halfW, pt.z + oz);
    positions.push(pt.x + ox, pt.y - halfW, pt.z + oz);
    uvs.push(t, 1.0);
    uvs.push(t, 0.0);

    if (i < segs) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function createBillboardGlyphSystem(
  count: number,
  atlas: GlyphAtlasGenerator,
  blending: THREE.Blending
): BillboardGlyphSystem {
  const geo = new THREE.PlaneGeometry(1, 1, 1, 1);
  const metaArray = new Float32Array(count * 4);
  const colorArray = new Float32Array(count * 3);
  const metaAttr = new THREE.InstancedBufferAttribute(metaArray, 4);
  const colorAttr = new THREE.InstancedBufferAttribute(colorArray, 3);
  metaAttr.setUsage(THREE.DynamicDrawUsage);
  colorAttr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('aGlyphMeta', metaAttr);
  geo.setAttribute('aGlyphColor', colorAttr);

  const mat = new THREE.ShaderMaterial({
    vertexShader: GLYPH_BILLBOARD_VERT,
    fragmentShader: GLYPH_BILLBOARD_FRAG,
    uniforms: {
      uGlyphAtlas: { value: atlas.surfaceTexture },
      uGlyphCount: { value: atlas.glyphCount },
      uGlobalOpacity: { value: 1.0 },
    },
    transparent: true,
    depthWrite: false,
    blending,
    toneMapped: false,
  });

  const mesh = new THREE.InstancedMesh(geo, mat, count);
  mesh.frustumCulled = false;
  mesh.userData.skipNormalPass = true;
  mesh.renderOrder = 4;
  for (let i = 0; i < count; i++) {
    _scratchMat.makeTranslation(0, 0, 0);
    mesh.setMatrixAt(i, _scratchMat);
    metaAttr.setXYZW(i, 0, 0.12, 0, 0);
    colorAttr.setXYZ(i, 1, 1, 1);
  }
  mesh.instanceMatrix.needsUpdate = true;

  return { mesh, geometry: geo, material: mat, metaAttr, colorAttr, count };
}

/**
 * Playable Third-Person Armored Samurai Protagonist (Module 1 — Multi-Zone ASCII + SkinnedMesh GLB):
 * - Faceted dark iron *kabuto* helmet `[H]` with sweeping beveled golden *kuwagata* crescent crest
 *   & multi-tier *shikoro* neck guard + sculpted crimson *menpō* mask with amber-gold glowing eyes
 * - Multi-zone laminated armor shader: crimson lacquer *dō* (`#%$860`), indigo *odoshi* steel (`X=%#01`),
 *   aged metallic gold *obi* / *kuwagata* (`+:=.`), dark iron gauntlets & war boots
 * - 6 physically swinging articulated *kusazuri* hip skirt panels + 4-tier curved *sode* pauldrons
 * - Curved left-hip *saya* with glowing cyan/gold runic ASCII strip + drawn flaming katana in combat
 * - Perspective ground character telemetry ring (`0 8 $ = + -`) + sparse amber ASCII embers
 * - Drop-in `SkinnedAsciiCharacter` support for loading external `.glb` characters with `USE_SKINNING`
 */
export class Player {
  public readonly group = new THREE.Group();
  public readonly visualPivot = new THREE.Group();
  public readonly afterimageGroup = new THREE.Group();

  private readonly proceduralRigRoot = new THREE.Group();
  private readonly skinnedGlb: SkinnedAsciiCharacter;
  private modelMode: PlayerModelMode = 'procedural';

  private readonly lightRegistry: SceneLightRegistry;
  private readonly ownsLightRegistry: boolean;
  private readonly ownedAtlases: GlyphAtlasGenerator[] = [];
  private readonly armorAtlases: SamuraiArmorAtlasBundle;

  // 5 Multi-Zone Samurai ASCII Surface Materials
  private readonly crimsonMat: AsciiSurfaceMaterial;
  private readonly indigoMat: AsciiSurfaceMaterial;
  private readonly hakamaMat: AsciiSurfaceMaterial;
  private readonly goldMat: AsciiSurfaceMaterial;
  private readonly ironMat: AsciiSurfaceMaterial;
  private readonly bladeEdgeMat: THREE.MeshBasicMaterial;
  private readonly runicSayaMat: THREE.ShaderMaterial;

  // Hierarchical articulated rig pivots
  private readonly pelvis = new THREE.Group();
  private readonly torso = new THREE.Group();
  private readonly sashRibbonsPivot = new THREE.Group();
  private readonly scabbardGroup = new THREE.Group();
  private readonly scabbardKatanaHilt = new THREE.Group();
  private readonly headGroup = new THREE.Group();
  private readonly hatGroup = new THREE.Group();
  private readonly leftShoulder = new THREE.Group();
  private readonly leftArm = new THREE.Group();
  private readonly rightShoulder = new THREE.Group();
  private readonly rightArm = new THREE.Group();
  private readonly swordPivot = new THREE.Group();

  private readonly leftHip = new THREE.Group();
  private readonly leftLeg = new THREE.Group();
  private readonly leftKnee = new THREE.Group();
  private readonly rightHip = new THREE.Group();
  private readonly rightLeg = new THREE.Group();
  private readonly rightKnee = new THREE.Group();

  private readonly kusazuriPanels: KusazuriPanelSlot[] = [];

  private readonly ambientEmbers: BillboardGlyphSystem;
  private readonly bladeFlames: BillboardGlyphSystem;
  private readonly dashRing: BillboardGlyphSystem;

  private readonly contactShadowMesh: THREE.Mesh;
  private readonly contactShadowMat: THREE.ShaderMaterial;
  private readonly footprintAuraMesh: THREE.Mesh;
  private readonly footprintAuraMat: THREE.ShaderMaterial;

  private readonly charmLightPos = new THREE.Vector3();
  private readonly bladeLightPos = new THREE.Vector3();
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];
  private readonly afterimageSlots: DashAfterimageSlot[] = [];

  // Procedural animation & spring state (zero heap allocations)
  private hatVisible = true;
  private animPhase = 0;
  private prevStrideSign = 1;
  private stepCooldown = 0;
  private squashY = 1.0;
  private squashVel = 0;
  private sashPitch = 0.08;
  private sashRoll = 0.0;
  private prevYaw = 0;
  private prevState: PlayerMovementState = 'IDLE';

  // Weapon sheathed-vs-combat state (sheathed in casual travel; drawn & ignited on attack/cast for 2.5s)
  private weaponCombatTimer = 0;
  private weaponIgnite = 0;

  private dashRingTimer = -1;
  private dashRingX = 0;
  private dashRingY = 0;
  private dashRingZ = 0;

  private nextAfterimageIdx = 0;
  private afterimageCooldown = 0;
  private lastGhostX = Number.NaN;
  private lastGhostY = Number.NaN;
  private lastGhostZ = Number.NaN;
  private auraPreset: AuraPreset = 'GOLDEN_FLAME';
  private disposed = false;

  constructor(materialFactory: AsciiMaterialFactory, options: PlayerVisualOptions = {}) {
    if (options.lightRegistry) {
      this.lightRegistry = options.lightRegistry;
      this.ownsLightRegistry = false;
    } else if (typeof materialFactory.getLightRegistry === 'function') {
      this.lightRegistry = materialFactory.getLightRegistry();
      this.ownsLightRegistry = false;
    } else {
      this.lightRegistry = new SceneLightRegistry();
      this.ownsLightRegistry = true;
    }

    const heroAtlas =
      options.heroAtlas ??
      (() => {
        const a = GlyphAtlasGenerator.createSurfaceStripAtlas(SURFACE_HERO_RAMP, 4);
        this.ownedAtlases.push(a);
        return a;
      })();

    const dashAtlas =
      options.dashAtlas ??
      (() => {
        const a = GlyphAtlasGenerator.createSurfaceStripAtlas(SURFACE_DASH_RAMP, 4, 800, 0.45, false);
        this.ownedAtlases.push(a);
        return a;
      })();

    const flameAtlas =
      options.flameAtlas ??
      (() => {
        const a = GlyphAtlasGenerator.createSurfaceStripAtlas(SURFACE_FLAME_RAMP, 4);
        this.ownedAtlases.push(a);
        return a;
      })();

    const auraAtlas = GlyphAtlasGenerator.createSurfaceStripAtlas(AURA_ELEMENTAL_RAMP, 4, 700, 0.24, false);
    this.ownedAtlases.push(auraAtlas);

    this.armorAtlases = GlyphAtlasGenerator.createSamuraiArmorAtlasBundle(4);

    const trackGeo = <T extends THREE.BufferGeometry>(geo: T): T => {
      this.geometries.push(geo);
      return geo;
    };
    const trackMat = <T extends THREE.Material>(mat: T): T => {
      this.ownedMaterials.push(mat);
      return mat;
    };

    // --- 5 Multi-Zone Armored Samurai Surface ASCII Materials (with 512×512 PBR relief) ---
    const armorPbr = options.pbrTextures?.samuraiArmorPlates;
    const clothPbr = options.pbrTextures?.wovenHakamaCloth;

    this.crimsonMat = trackMat(
      new AsciiSurfaceMaterial({
        atlas: this.armorAtlases.crimsonAtlas,
        lightRegistry: this.lightRegistry,
        preset: 'samuraiCrimsonLacquer',
        pbrSet: armorPbr,
        normalScale: 1.15,
        tileScale: [13, 12],
        side: THREE.DoubleSide,
      })
    );

    this.indigoMat = trackMat(
      new AsciiSurfaceMaterial({
        atlas: this.armorAtlases.indigoAtlas,
        lightRegistry: this.lightRegistry,
        preset: 'samuraiIndigoSteel',
        pbrSet: armorPbr,
        normalScale: 1.05,
        tileScale: [13, 12],
        side: THREE.DoubleSide,
      })
    );

    this.hakamaMat = trackMat(
      new AsciiSurfaceMaterial({
        atlas: this.armorAtlases.indigoAtlas,
        lightRegistry: this.lightRegistry,
        preset: 'samuraiIndigoSteel',
        pbrSet: clothPbr ?? armorPbr,
        normalScale: 1.1,
        tileScale: [14, 14],
        lumScale: 0.72,
        side: THREE.DoubleSide,
      })
    );

    this.goldMat = trackMat(
      new AsciiSurfaceMaterial({
        atlas: this.armorAtlases.goldAtlas,
        lightRegistry: this.lightRegistry,
        preset: 'samuraiAgedGold',
        pbrSet: armorPbr,
        normalScale: 0.45,
        tileScale: [10, 10],
        side: THREE.DoubleSide,
      })
    );

    this.ironMat = trackMat(
      new AsciiSurfaceMaterial({
        atlas: heroAtlas,
        lightRegistry: this.lightRegistry,
        preset: 'samuraiDarkIron',
        pbrSet: armorPbr,
        normalScale: 0.95,
        tileScale: [13, 12],
        side: THREE.DoubleSide,
      })
    );

    // --- 1. Grounded Contact Shadow Disc + Perspective Character Telemetry Aura ---
    const shadowGeo = trackGeo(new THREE.PlaneGeometry(1.75, 1.75, 1, 1));
    shadowGeo.rotateX(-Math.PI * 0.5);
    this.contactShadowMat = trackMat(
      new THREE.ShaderMaterial({
        vertexShader: CONTACT_SHADOW_VERT,
        fragmentShader: CONTACT_SHADOW_FRAG,
        transparent: true,
        depthWrite: false,
        uniforms: {
          uOpacity: { value: 0.85 },
        },
      })
    );
    this.contactShadowMesh = new THREE.Mesh(shadowGeo, this.contactShadowMat);
    this.contactShadowMesh.position.y = 0.032;
    this.contactShadowMesh.userData.skipNormalPass = true;
    this.contactShadowMesh.userData.skipWaterReflection = true;
    this.contactShadowMesh.renderOrder = 1;
    this.group.add(this.contactShadowMesh);

    const auraGeo = trackGeo(new THREE.PlaneGeometry(2.15, 2.15, 1, 1));
    auraGeo.rotateX(-Math.PI * 0.5);
    this.footprintAuraMat = trackMat(
      new THREE.ShaderMaterial({
        vertexShader: FOOTPRINT_AURA_VERT,
        fragmentShader: FOOTPRINT_AURA_FRAG,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
        toneMapped: false,
        uniforms: {
          uGlyphAtlas: { value: this.armorAtlases.footprintAtlas.surfaceTexture },
          uGlyphCount: { value: this.armorAtlases.footprintAtlas.glyphCount },
          uTime: { value: 0 },
          uOpacity: { value: 0.82 },
          uCombatIntensity: { value: 0 },
          uMoveFactor: { value: 0 },
          uAuraOuterColor: { value: new THREE.Color(1.08, 0.56, 0.16) },
          uAuraInnerColor: { value: new THREE.Color(1.32, 1.06, 0.52) },
        },
      })
    );
    this.footprintAuraMesh = new THREE.Mesh(auraGeo, this.footprintAuraMat);
    this.footprintAuraMesh.position.y = 0.044;
    this.footprintAuraMesh.userData.skipNormalPass = true;
    this.footprintAuraMesh.userData.skipWaterReflection = true;
    this.footprintAuraMesh.renderOrder = 2;
    this.group.add(this.footprintAuraMesh);

    // --- 2. Pelvis, Pleated Indigo Hakama, Crimson Suneate Shin Guards, Indigo Tabi & Waraji Sandals ---
    this.pelvis.position.set(0, 0.96, 0);
    this.proceduralRigRoot.add(this.pelvis);

    const pelvisUnderGeo = trackGeo(new THREE.CylinderGeometry(0.205, 0.245, 0.24, 14, 2));
    const pelvisMesh = new THREE.Mesh(pelvisUnderGeo, this.hakamaMat);
    pelvisMesh.position.y = -0.02;
    pelvisMesh.userData.skipNormalPass = true;
    this.pelvis.add(pelvisMesh);

    // Wide Pleated Indigo Hakama Trousers (`wovenHakamaCloth`) + Knee Tie Band
    const hakamaThighGeo = trackGeo(
      mergeNormalizedGeometries(
        [
          {
            geometry: createPleatedHakamaThighGeometry(),
            matrix: makeMat(0, 0, 0),
          },
          {
            geometry: createCurvedArmorPlate(0.145, 0.115, 0.026, 0.044, 0.86, 6, 2),
            matrix: makeMat(0, -0.44, 0.112),
          },
        ],
        true
      )
    );

    // Crimson Suneate Shin Splints + Indigo Knee Binding Cords & Dark Tabi Sock
    const suneateCrimsonGeo = trackGeo(
      mergeNormalizedGeometries(
        [
          {
            geometry: createCurvedArmorPlate(0.172, 0.315, 0.024, 0.046, 0.82, 7, 3),
            matrix: makeMat(0, -0.20, 0.072),
          },
          // Outer & inner side shin splints
          {
            geometry: createCurvedArmorPlate(0.088, 0.285, 0.020, 0.022, 0.85, 4, 2),
            matrix: makeMat(-0.078, -0.20, 0.012, 0, -Math.PI * 0.45, 0),
          },
          {
            geometry: createCurvedArmorPlate(0.088, 0.285, 0.020, 0.022, 0.85, 4, 2),
            matrix: makeMat(0.078, -0.20, 0.012, 0, Math.PI * 0.45, 0),
          },
        ],
        true
      )
    );

    const shinIndigoGeo = trackGeo(
      mergeNormalizedGeometries(
        [
          // Calf & ankle dark cloth
          {
            geometry: new THREE.CylinderGeometry(0.104, 0.078, 0.36, 12),
            matrix: makeMat(0, -0.18, 0),
          },
          // Indigo knee binding wrap + front knot just below knee
          {
            geometry: new THREE.TorusGeometry(0.098, 0.018, 6, 14),
            matrix: makeMat(0, -0.055, 0.008, Math.PI * 0.5, 0, 0),
          },
          {
            geometry: new THREE.SphereGeometry(0.026, 7, 6),
            matrix: makeMat(0, -0.055, 0.106, 0, 0, 0, 1.15, 0.85, 0.85),
          },
          // Dark Tabi sock contour (bottom above sandal sole)
          {
            geometry: new THREE.CylinderGeometry(0.074, 0.078, 0.095, 10),
            matrix: makeMat(0, -0.375, 0.006),
          },
          {
            geometry: new THREE.BoxGeometry(0.128, 0.068, 0.245),
            matrix: makeMat(0, -0.408, 0.056),
          },
          {
            geometry: new THREE.SphereGeometry(0.064, 8, 6),
            matrix: makeMat(0, -0.412, 0.172, 0, 0, 0, 1.0, 0.58, 1.05),
          },
        ],
        true
      )
    );

    // Woven Gold/Hemp Waraji Straw Sandals grounded cleanly at y = -0.462 (world y = 0.0)
    const sandalGoldGeo = trackGeo(
      mergeNormalizedGeometries(
        [
          // Flat straw sole
          {
            geometry: new THREE.BoxGeometry(0.146, 0.024, 0.288),
            matrix: makeMat(0, -0.450, 0.058),
          },
          // Rounded front sole toe pad
          {
            geometry: new THREE.CylinderGeometry(0.072, 0.074, 0.024, 10),
            matrix: makeMat(0, -0.450, 0.185, 0, 0, 0, 1.0, 1.0, 0.68),
          },
          // Crossed toe thong & ankle waraji straps
          {
            geometry: new THREE.TorusGeometry(0.064, 0.011, 5, 10, Math.PI),
            matrix: makeMat(0, -0.422, 0.125, -0.45, 0, 0),
          },
          {
            geometry: new THREE.TorusGeometry(0.076, 0.012, 5, 12),
            matrix: makeMat(0, -0.398, 0.012, Math.PI * 0.5 + 0.16, 0, 0),
          },
        ],
        true
      )
    );

    const buildLeg = (hip: THREE.Group, leg: THREE.Group, knee: THREE.Group, xOff: number): void => {
      hip.position.set(xOff, -0.04, 0);
      const thighMesh = new THREE.Mesh(hakamaThighGeo, this.hakamaMat);
      thighMesh.userData.skipNormalPass = true;
      leg.add(thighMesh);

      knee.position.set(0, -0.46, 0);
      const suneateMesh = new THREE.Mesh(suneateCrimsonGeo, this.crimsonMat);
      suneateMesh.userData.skipNormalPass = true;
      const shinMesh = new THREE.Mesh(shinIndigoGeo, this.indigoMat);
      shinMesh.userData.skipNormalPass = true;
      const sandalMesh = new THREE.Mesh(sandalGoldGeo, this.goldMat);
      sandalMesh.userData.skipNormalPass = true;
      knee.add(suneateMesh, shinMesh, sandalMesh);

      leg.add(knee);
      hip.add(leg);
      this.pelvis.add(hip);
    };
    buildLeg(this.leftHip, this.leftLeg, this.leftKnee, -0.152);
    buildLeg(this.rightHip, this.rightLeg, this.rightKnee, 0.152);

    // --- 2b. 6 Articulated Kusazuri Armor Skirt Panels (Crimson + Indigo lames + Gold U-Border Frame) ---
    const kusazuriCrimsonGeo = trackGeo(
      mergeNormalizedGeometries(
        [
          {
            geometry: createCurvedArmorPlate(0.246, 0.118, 0.022, 0.048, 1.04, 6, 2),
            matrix: makeMat(0, -0.065, 0.015),
          },
          {
            geometry: createCurvedArmorPlate(0.262, 0.118, 0.022, 0.052, 1.05, 6, 2),
            matrix: makeMat(0, -0.178, 0.028),
          },
          {
            geometry: createCurvedArmorPlate(0.278, 0.116, 0.022, 0.056, 1.05, 6, 2),
            matrix: makeMat(0, -0.290, 0.042),
          },
        ],
        true
      )
    );

    const kusazuriIndigoGeo = trackGeo(
      mergeNormalizedGeometries(
        [
          {
            geometry: createCurvedArmorPlate(0.294, 0.112, 0.022, 0.060, 1.05, 6, 2),
            matrix: makeMat(0, -0.400, 0.056),
          },
          {
            geometry: createCurvedArmorPlate(0.308, 0.104, 0.022, 0.064, 1.04, 6, 2),
            matrix: makeMat(0, -0.502, 0.070),
          },
        ],
        true
      )
    );

    const kusazuriGoldGeo = trackGeo(
      createPlateGoldBorderFrame(0.266, 0.545, 0.058, 1.16, 0.014)
    );
    kusazuriGoldGeo.translate(0, -0.285, 0.066);

    const kusazuriSpecs: Array<{
      role: KusazuriPanelSlot['role'];
      angleY: number;
      radiusX: number;
      radiusZ: number;
      basePitch: number;
    }> = [
      { role: 'frontLeft', angleY: -0.44, radiusX: 0.215, radiusZ: 0.195, basePitch: -0.12 },
      { role: 'frontRight', angleY: 0.44, radiusX: 0.215, radiusZ: 0.195, basePitch: -0.12 },
      { role: 'sideLeft', angleY: -Math.PI * 0.5, radiusX: 0.238, radiusZ: 0.19, basePitch: -0.16 },
      { role: 'sideRight', angleY: Math.PI * 0.5, radiusX: 0.238, radiusZ: 0.19, basePitch: -0.16 },
      { role: 'backLeft', angleY: -Math.PI + 0.44, radiusX: 0.215, radiusZ: 0.195, basePitch: -0.14 },
      { role: 'backRight', angleY: Math.PI - 0.44, radiusX: 0.215, radiusZ: 0.195, basePitch: -0.14 },
    ];

    for (let i = 0; i < kusazuriSpecs.length; i++) {
      const spec = kusazuriSpecs[i];
      const mount = new THREE.Group();
      mount.position.set(
        Math.sin(spec.angleY) * spec.radiusX,
        0.055,
        Math.cos(spec.angleY) * spec.radiusZ
      );
      mount.rotation.y = spec.angleY;

      const panelPivot = new THREE.Group();
      panelPivot.rotation.x = spec.basePitch;
      panelPivot.add(
        new THREE.Mesh(kusazuriCrimsonGeo, this.crimsonMat),
        new THREE.Mesh(kusazuriIndigoGeo, this.indigoMat),
        new THREE.Mesh(kusazuriGoldGeo, this.goldMat)
      );
      mount.add(panelPivot);
      this.pelvis.add(mount);

      this.kusazuriPanels.push({
        pivot: panelPivot,
        basePitch: spec.basePitch,
        baseRoll: 0,
        role: spec.role,
        pitch: spec.basePitch,
        roll: 0,
      });
    }

    // --- 3. Sculpted Crimson Lacquer Torso (Dō) + Indigo Odoshi Flanking + Twisted Rope Obi & Bow ---
    this.torso.position.set(0, 0.11, 0);
    this.pelvis.add(this.torso);

    const cuirassCrimsonGeo = trackGeo(
      mergeNormalizedGeometries(
        [
          {
            geometry: createSamuraiDoCuirass(),
            matrix: makeMat(0, 0, 0),
          },
          // Sculpted front chest placard (muna-ita) & back plate (oshitsuke)
          {
            geometry: createCurvedArmorPlate(0.32, 0.22, 0.032, 0.068, 0.92, 8, 3),
            matrix: makeMat(0, 0.54, 0.214),
          },
          {
            geometry: createCurvedArmorPlate(0.34, 0.34, 0.032, 0.065, 0.88, 8, 4),
            matrix: makeMat(0, 0.46, -0.195, 0, Math.PI, 0),
          },
          // Stepped crimson lamellar abdomen bands
          {
            geometry: createCurvedArmorPlate(0.34, 0.11, 0.026, 0.072, 0.96, 8, 2),
            matrix: makeMat(0, 0.34, 0.205),
          },
          {
            geometry: createCurvedArmorPlate(0.32, 0.10, 0.026, 0.070, 0.96, 8, 2),
            matrix: makeMat(0, 0.22, 0.196),
          },
        ],
        true
      )
    );
    this.torso.add(new THREE.Mesh(cuirassCrimsonGeo, this.crimsonMat));

    // Indigo odoshi chest-side woven bands & under-yoke (matches reference shoulder/side trim)
    const torsoIndigoGeo = trackGeo(
      mergeNormalizedGeometries(
        [
          {
            geometry: createCurvedArmorPlate(0.115, 0.25, 0.028, 0.026, 0.94, 4, 2),
            matrix: makeMat(-0.205, 0.48, 0.145, 0, -0.58, 0),
          },
          {
            geometry: createCurvedArmorPlate(0.115, 0.25, 0.028, 0.026, 0.94, 4, 2),
            matrix: makeMat(0.205, 0.48, 0.145, 0, 0.58, 0),
          },
          {
            geometry: new THREE.CylinderGeometry(0.198, 0.214, 0.10, 18),
            matrix: makeMat(0, 0.14, 0, 0, 0, 0, 1.04, 1.0, 0.86),
          },
        ],
        true
      )
    );
    this.torso.add(new THREE.Mesh(torsoIndigoGeo, this.indigoMat));

    // Dark iron upper shoulder yoke & collar gorget
    const torsoIronGeo = trackGeo(
      mergeNormalizedGeometries(
        [
          {
            geometry: new THREE.TorusGeometry(0.152, 0.036, 7, 18),
            matrix: makeMat(0, 0.74, 0.005, Math.PI * 0.5, 0, 0, 1.12, 0.96, 1.0),
          },
          {
            geometry: createCurvedArmorPlate(0.095, 0.22, 0.026, 0.024, 1.0, 4, 2),
            matrix: makeMat(-0.155, 0.72, 0.0, 0.12, 0, 0.24),
          },
          {
            geometry: createCurvedArmorPlate(0.095, 0.22, 0.026, 0.024, 1.0, 4, 2),
            matrix: makeMat(0.155, 0.72, 0.0, 0.12, 0, -0.24),
          },
        ],
        true
      )
    );
    this.torso.add(new THREE.Mesh(torsoIronGeo, this.ironMat));

    // Thick 2-Strand Helical Twisted Rope Obi Belt + 2-Loop Bow + Golden Chest Clasps
    const torsoGoldGeo = trackGeo(
      mergeNormalizedGeometries(
        [
          {
            geometry: createTwistedObiRopeGeometry(0.242, 0.208, 0.017, 14, 72, 6),
            matrix: makeMat(0, 0.088, 0.0),
          },
          {
            geometry: createTwistedObiRopeGeometry(0.238, 0.204, 0.015, 14, 72, 6),
            matrix: makeMat(0, 0.048, 0.0),
          },
          // Sculpted front obi center wrap knot + left/right bow loops
          {
            geometry: new THREE.CylinderGeometry(0.032, 0.034, 0.056, 10),
            matrix: makeMat(0.0, 0.072, 0.214, Math.PI * 0.5, 0, Math.PI * 0.5, 1.0, 1.1, 1.25),
          },
          {
            geometry: new THREE.TorusGeometry(0.044, 0.015, 7, 14),
            matrix: makeMat(-0.058, 0.082, 0.212, 0.18, -0.26, 0.28, 1.22, 0.78, 0.85),
          },
          {
            geometry: new THREE.TorusGeometry(0.044, 0.015, 7, 14),
            matrix: makeMat(0.058, 0.082, 0.212, 0.18, 0.26, -0.28, 1.22, 0.78, 0.85),
          },
          // Left & right golden chest clasp medallions (gyōyō) + gold upper chest trim strip
          {
            geometry: new THREE.CylinderGeometry(0.036, 0.040, 0.020, 8),
            matrix: makeMat(-0.135, 0.625, 0.222, Math.PI * 0.5, 0, 0),
          },
          {
            geometry: new THREE.CylinderGeometry(0.036, 0.040, 0.020, 8),
            matrix: makeMat(0.135, 0.625, 0.222, Math.PI * 0.5, 0, 0),
          },
          {
            geometry: createCurvedArmorPlate(0.325, 0.024, 0.022, 0.068, 1.0, 8, 1),
            matrix: makeMat(0, 0.652, 0.218),
          },
          // Rear agemaki golden decorative cord knot on upper back
          {
            geometry: new THREE.TorusGeometry(0.048, 0.013, 6, 12),
            matrix: makeMat(-0.046, 0.58, -0.218),
          },
          {
            geometry: new THREE.TorusGeometry(0.048, 0.013, 6, 12),
            matrix: makeMat(0.046, 0.58, -0.218),
          },
        ],
        true
      )
    );
    this.torso.add(new THREE.Mesh(torsoGoldGeo, this.goldMat));

    // Articulated Braided Obi Rope Tails & Weighted Fringes draping over front kusazuri
    const sashLeftCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.018, 0.0, 0.008),
      new THREE.Vector3(-0.055, -0.14, 0.022),
      new THREE.Vector3(-0.072, -0.32, 0.015),
    ]);
    const sashRightCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0.018, 0.0, 0.006),
      new THREE.Vector3(0.058, -0.13, 0.018),
      new THREE.Vector3(0.078, -0.28, 0.010),
    ]);
    const sashRibbonsGeo = trackGeo(
      mergeNormalizedGeometries(
        [
          {
            geometry: new THREE.TubeGeometry(sashLeftCurve, 12, 0.017, 7, false),
            matrix: makeMat(0, 0, 0),
          },
          {
            geometry: new THREE.ConeGeometry(0.028, 0.075, 7),
            matrix: makeMat(-0.074, -0.35, 0.015, 0, 0, -0.08),
          },
          {
            geometry: new THREE.TubeGeometry(sashRightCurve, 12, 0.016, 7, false),
            matrix: makeMat(0, 0, 0),
          },
          {
            geometry: new THREE.ConeGeometry(0.026, 0.072, 7),
            matrix: makeMat(0.080, -0.31, 0.010, 0, 0, 0.12),
          },
        ],
        true
      )
    );
    this.sashRibbonsPivot.position.set(0.0, 0.065, 0.218);
    this.sashRibbonsPivot.add(new THREE.Mesh(sashRibbonsGeo, this.goldMat));
    this.torso.add(this.sashRibbonsPivot);

    // --- 4. Head, Sculpted Iron Menpō Face Mask, Crimson Shinobi-o Chin Tie Bow & Toggleable Kabuto `[H]` ---
    this.headGroup.position.set(0, 0.79, 0);
    this.torso.add(this.headGroup);

    const headIronGeo = trackGeo(
      mergeNormalizedGeometries(
        [
          {
            geometry: new THREE.CylinderGeometry(0.074, 0.092, 0.16, 12),
            matrix: makeMat(0, 0.08, 0),
          },
          {
            geometry: new THREE.SphereGeometry(0.152, 14, 12),
            matrix: makeMat(0, 0.24, 0.008, 0, 0, 0, 0.94, 1.06, 0.98),
          },
          // Sculpted iron Menpō cheek guards, fierce mustache ridge & chin plate
          {
            geometry: createCurvedArmorPlate(0.216, 0.118, 0.032, 0.068, 0.74, 8, 3),
            matrix: makeMat(0, 0.185, 0.132, 0.12, 0, 0),
          },
          {
            geometry: new THREE.BoxGeometry(0.044, 0.056, 0.050),
            matrix: makeMat(0, 0.232, 0.154, -0.18, 0, 0),
          },
          {
            geometry: new THREE.BoxGeometry(0.145, 0.022, 0.032),
            matrix: makeMat(0, 0.182, 0.166, 0.08, 0, 0),
          },
        ],
        true
      )
    );
    this.headGroup.add(new THREE.Mesh(headIronGeo, this.ironMat));

    // Crimson Menpō mouth grimace, throat guard (Nodowa) & prominent Shinobi-o chin tie knot + bow tails
    const menpoCrimsonGeo = trackGeo(
      mergeNormalizedGeometries(
        [
          // Fierce crimson grimace / jaw accent
          {
            geometry: new THREE.BoxGeometry(0.095, 0.026, 0.026),
            matrix: makeMat(0, 0.162, 0.164, 0.10, 0, 0),
          },
          // Crimson throat guard (nodowa)
          {
            geometry: createCurvedArmorPlate(0.172, 0.068, 0.022, 0.048, 0.85, 6, 2),
            matrix: makeMat(0, 0.068, 0.105, -0.22, 0, 0),
          },
          // Prominent crimson shinobi-o chin tie knot + 2 bow loops + 2 hanging ribbon tails
          {
            geometry: new THREE.SphereGeometry(0.024, 8, 6),
            matrix: makeMat(0, 0.102, 0.152),
          },
          {
            geometry: new THREE.TorusGeometry(0.032, 0.010, 6, 12),
            matrix: makeMat(-0.036, 0.108, 0.150, 0.18, -0.28, 0.25, 1.15, 0.72, 0.85),
          },
          {
            geometry: new THREE.TorusGeometry(0.032, 0.010, 6, 12),
            matrix: makeMat(0.036, 0.108, 0.150, 0.18, 0.28, -0.25, 1.15, 0.72, 0.85),
          },
          {
            geometry: new THREE.BoxGeometry(0.018, 0.115, 0.010),
            matrix: makeMat(-0.026, 0.042, 0.156, -0.24, 0, -0.22),
          },
          {
            geometry: new THREE.BoxGeometry(0.018, 0.105, 0.010),
            matrix: makeMat(0.028, 0.046, 0.156, -0.24, 0, 0.24),
          },
        ],
        true
      )
    );
    this.headGroup.add(new THREE.Mesh(menpoCrimsonGeo, this.crimsonMat));

    // Controlled luminous amber-gold Samurai eyes gleaming under the Kabuto visor
    const eyeSlitMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(1.22, 0.88, 0.34),
        toneMapped: false,
      })
    );
    const eyeSlitGeo = trackGeo(new THREE.PlaneGeometry(0.048, 0.018));
    const leftEyeSlit = new THREE.Mesh(eyeSlitGeo, eyeSlitMat);
    leftEyeSlit.position.set(-0.046, 0.248, 0.152);
    leftEyeSlit.rotation.set(-0.04, -0.18, -0.14);
    leftEyeSlit.userData.skipNormalPass = true;
    const rightEyeSlit = new THREE.Mesh(eyeSlitGeo, eyeSlitMat);
    rightEyeSlit.position.set(0.046, 0.248, 0.152);
    rightEyeSlit.rotation.set(-0.04, 0.18, 0.14);
    rightEyeSlit.userData.skipNormalPass = true;
    this.headGroup.add(leftEyeSlit, rightEyeSlit);

    // Toggleable Kabuto Helmet (`hatGroup` toggled via `[H]`): Dark Iron Dome + Indigo Shikoro + Crimson Edge + Gold Kuwagata
    const kabutoIronGeo = trackGeo(createKabutoDomeGeometry());
    const shikoroIndigoGeo = trackGeo(createShikoroIndigoGeometry());
    const shikoroCrimsonGeo = trackGeo(createShikoroCrimsonTrimGeometry());
    const kuwagataGoldGeo = trackGeo(createKuwagataCrestGeometry());
    this.hatGroup.add(
      new THREE.Mesh(kabutoIronGeo, this.ironMat),
      new THREE.Mesh(shikoroIndigoGeo, this.indigoMat),
      new THREE.Mesh(shikoroCrimsonGeo, this.crimsonMat),
      new THREE.Mesh(kuwagataGoldGeo, this.goldMat)
    );

    this.hatGroup.visible = options.hatVisible ?? true;
    this.hatVisible = this.hatGroup.visible;
    this.headGroup.add(this.hatGroup);

    // --- 5. Gold-Trimmed 4-Tier Curved Sode Pauldrons, Indigo Sleeves, Crimson Kote & Articulated Gauntlets ---
    const sodeCrimsonGeo = trackGeo(
      mergeNormalizedGeometries(
        [
          {
            geometry: createCurvedArmorPlate(0.31, 0.098, 0.026, 0.058, 1.02, 6, 2),
            matrix: makeMat(0.045, 0.042, 0, 0, Math.PI * 0.5, -0.22),
          },
          {
            geometry: createCurvedArmorPlate(0.33, 0.098, 0.026, 0.062, 1.03, 6, 2),
            matrix: makeMat(0.072, -0.048, 0, 0, Math.PI * 0.5, -0.26),
          },
          {
            geometry: createCurvedArmorPlate(0.345, 0.096, 0.026, 0.065, 1.03, 6, 2),
            matrix: makeMat(0.098, -0.138, 0, 0, Math.PI * 0.5, -0.30),
          },
          // Crimson-laced Kote forearm vambrace plates
          {
            geometry: createCurvedArmorPlate(0.145, 0.25, 0.026, 0.044, 0.84, 6, 3),
            matrix: makeMat(0.064, -0.49, 0.018, 0, Math.PI * 0.5, 0),
          },
          {
            geometry: createCurvedArmorPlate(0.115, 0.22, 0.022, 0.032, 0.86, 5, 2),
            matrix: makeMat(0.0, -0.49, 0.074),
          },
          // Sculpted crimson gauntlet backplate (tekko)
          {
            geometry: createCurvedArmorPlate(0.092, 0.092, 0.022, 0.018, 0.90, 4, 2),
            matrix: makeMat(0.042, -0.665, 0.034, 0, Math.PI * 0.5, 0),
          },
        ],
        true
      )
    );

    const sodeIndigoGeo = trackGeo(
      mergeNormalizedGeometries(
        [
          {
            geometry: createCurvedArmorPlate(0.358, 0.094, 0.026, 0.068, 1.02, 6, 2),
            matrix: makeMat(0.122, -0.228, 0, 0, Math.PI * 0.5, -0.32),
          },
          // Woven indigo upper-arm sleeve underneath the sode
          {
            geometry: new THREE.CylinderGeometry(0.094, 0.084, 0.34, 10),
            matrix: makeMat(0, -0.17, 0),
          },
        ],
        true
      )
    );

    const sodeGoldGeo = trackGeo(
      mergeNormalizedGeometries(
        [
          // Outer U-shaped gold border frame hugging the 4-tier sode pauldron
          {
            geometry: createPlateGoldBorderFrame(0.345, 0.35, 0.062, 1.05, 0.013),
            matrix: makeMat(0.096, -0.095, 0.0, 0, Math.PI * 0.5, -0.28),
          },
          // Gold wrist cuff ring & knuckle stud accent
          {
            geometry: new THREE.CylinderGeometry(0.068, 0.066, 0.024, 12),
            matrix: makeMat(0, -0.618, 0.026),
          },
          {
            geometry: new THREE.BoxGeometry(0.024, 0.024, 0.078),
            matrix: makeMat(0.048, -0.695, 0.036),
          },
        ],
        true
      )
    );

    const forearmIronGeo = trackGeo(
      mergeNormalizedGeometries(
        [
          // Inner forearm sleeve / elbow cap
          {
            geometry: new THREE.CylinderGeometry(0.078, 0.064, 0.34, 10),
            matrix: makeMat(0, -0.49, 0.018),
          },
          {
            geometry: new THREE.SphereGeometry(0.076, 8, 6),
            matrix: makeMat(0, -0.34, 0.010, 0, 0, 0, 1.0, 0.88, 1.0),
          },
          // Articulated gauntlet palm, thumb & 4 curved armored fingers
          {
            geometry: new THREE.BoxGeometry(0.072, 0.086, 0.084),
            matrix: makeMat(0, -0.665, 0.032),
          },
          {
            geometry: new THREE.CylinderGeometry(0.016, 0.014, 0.068, 6),
            matrix: makeMat(-0.028, -0.695, 0.072, 0.42, 0, 0.25),
          },
          {
            geometry: new THREE.BoxGeometry(0.056, 0.064, 0.020),
            matrix: makeMat(0.016, -0.734, 0.044, -0.22, 0, 0),
          },
          {
            geometry: new THREE.BoxGeometry(0.054, 0.060, 0.020),
            matrix: makeMat(0.014, -0.734, 0.020, -0.22, 0, 0),
          },
        ],
        true
      )
    );

    const buildArm = (shoulder: THREE.Group, arm: THREE.Group, sideSign: -1 | 1): void => {
      shoulder.position.set(sideSign * 0.305, 0.655, 0.005);
      const mirrorGroup = new THREE.Group();
      mirrorGroup.scale.x = sideSign;
      mirrorGroup.add(
        new THREE.Mesh(sodeCrimsonGeo, this.crimsonMat),
        new THREE.Mesh(sodeIndigoGeo, this.hakamaMat),
        new THREE.Mesh(sodeGoldGeo, this.goldMat),
        new THREE.Mesh(forearmIronGeo, this.ironMat)
      );
      arm.add(mirrorGroup);
      shoulder.add(arm);
      this.torso.add(shoulder);
    };
    buildArm(this.leftShoulder, this.leftArm, -1);
    buildArm(this.rightShoulder, this.rightArm, 1);

    // --- 6. Curved Katana & Glowing Runic Saya (Scabbard) ---
    const sayaCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0.0, 0.06, 0.0),
      new THREE.Vector3(0.015, -0.34, -0.02),
      new THREE.Vector3(0.042, -0.78, -0.05),
      new THREE.Vector3(0.075, -1.24, -0.09),
    ]);
    const sayaGeo = trackGeo(new THREE.TubeGeometry(sayaCurve, 22, 0.024, 8, false));
    const sayaMesh = new THREE.Mesh(sayaGeo, this.indigoMat);
    sayaMesh.userData.skipNormalPass = true;

    const sayaGoldGeo = trackGeo(
      mergeNormalizedGeometries(
        [
          // Koiguchi mouth collar
          {
            geometry: new THREE.CylinderGeometry(0.029, 0.029, 0.055, 10),
            matrix: makeMat(0.0, 0.055, 0.0),
          },
          // Kurikata cord knob
          {
            geometry: new THREE.TorusGeometry(0.026, 0.008, 6, 10),
            matrix: makeMat(-0.018, -0.18, 0.015, 0, Math.PI * 0.5, 0),
          },
          // Kojiri endcap
          {
            geometry: new THREE.CylinderGeometry(0.027, 0.021, 0.065, 10),
            matrix: makeMat(0.075, -1.24, -0.09, 0.06, 0, 0.08),
          },
        ],
        true
      )
    );
    const sayaGoldMesh = new THREE.Mesh(sayaGoldGeo, this.goldMat);
    sayaGoldMesh.userData.skipNormalPass = true;

    // Glowing Cyan/Gold Runic ASCII Strip hugging the curved Saya spine
    const runicStripGeo = trackGeo(createRunicSayaRibbonGeometry(sayaCurve));
    this.runicSayaMat = trackMat(
      new THREE.ShaderMaterial({
        vertexShader: RUNIC_SAYA_VERT,
        fragmentShader: RUNIC_SAYA_FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
        uniforms: {
          uGlyphAtlas: { value: this.armorAtlases.indigoAtlas.surfaceTexture },
          uGlyphCount: { value: this.armorAtlases.indigoAtlas.glyphCount },
          uTime: { value: 0 },
          uCombatIntensity: { value: 0 },
        },
      })
    );
    const runicStripMesh = new THREE.Mesh(runicStripGeo, this.runicSayaMat);
    runicStripMesh.userData.skipNormalPass = true;
    runicStripMesh.renderOrder = 3;

    // Katana hilt components (shared between stowed scabbard hilt & drawn hand katana)
    const hiltWrapGeo = trackGeo(new THREE.CylinderGeometry(0.019, 0.022, 0.34, 8));
    hiltWrapGeo.translate(0, -0.17, 0);

    const hiltGoldGeo = trackGeo(
      mergeNormalizedGeometries(
        [
          // Beveled oval golden Tsuba handguard
          {
            geometry: new THREE.CylinderGeometry(0.068, 0.068, 0.016, 14),
            matrix: makeMat(0, 0.01, 0, 0, 0, 0, 1.12, 1.0, 0.86),
          },
          // Golden Fuchi collar & Kashira pommel
          {
            geometry: new THREE.CylinderGeometry(0.025, 0.024, 0.028, 10),
            matrix: makeMat(0, -0.014, 0),
          },
          {
            geometry: new THREE.CylinderGeometry(0.023, 0.020, 0.032, 10),
            matrix: makeMat(0, -0.345, 0),
          },
        ],
        true
      )
    );

    // Stowed katana hilt protruding from left-hip saya when sheathed
    const stowedWrap = new THREE.Mesh(hiltWrapGeo, this.ironMat);
    const stowedGold = new THREE.Mesh(hiltGoldGeo, this.goldMat);
    stowedWrap.userData.skipNormalPass = true;
    stowedGold.userData.skipNormalPass = true;
    this.scabbardKatanaHilt.add(stowedWrap, stowedGold);
    this.scabbardKatanaHilt.position.set(0, 0.085, 0);
    this.scabbardKatanaHilt.rotation.z = Math.PI;

    this.scabbardGroup.position.set(-0.265, 0.04, 0.04);
    this.scabbardGroup.rotation.set(1.26, -0.22, 0.16);
    this.scabbardGroup.add(sayaMesh, sayaGoldMesh, runicStripMesh, this.scabbardKatanaHilt);
    this.torso.add(this.scabbardGroup);

    // Drawn Katana (in right hand during combat/cast)
    const drawnWrap = new THREE.Mesh(hiltWrapGeo, this.ironMat);
    const drawnGold = new THREE.Mesh(hiltGoldGeo, this.goldMat);
    drawnWrap.userData.skipNormalPass = true;
    drawnGold.userData.skipNormalPass = true;
    this.swordPivot.add(drawnWrap, drawnGold);

    const bladeGeo = trackGeo(createCurvedKatanaBladeGeometry(1.58));
    const bladeBodyMesh = new THREE.Mesh(bladeGeo, this.ironMat);
    bladeBodyMesh.position.y = 0.02;
    bladeBodyMesh.userData.skipNormalPass = true;
    this.swordPivot.add(bladeBodyMesh);

    this.bladeEdgeMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0.32, 0.36, 0.42),
        toneMapped: false,
      })
    );
    const edgeSpineGeo = trackGeo(createCurvedKatanaBladeGeometry(1.58));
    edgeSpineGeo.scale(1.04, 1.005, 0.55);
    edgeSpineGeo.translate(0.008, 0.02, 0);
    const bladeEdgeMesh = new THREE.Mesh(edgeSpineGeo, this.bladeEdgeMat);
    bladeEdgeMesh.userData.skipNormalPass = true;
    this.swordPivot.add(bladeEdgeMesh);

    this.bladeFlames = createBillboardGlyphSystem(BLADE_FLAME_COUNT, flameAtlas, THREE.AdditiveBlending);
    this.bladeFlames.mesh.userData.skipWaterReflection = true;
    this.bladeFlames.mesh.visible = false;
    this.bladeFlames.material.uniforms.uGlobalOpacity.value = 0.0;
    this.swordPivot.add(this.bladeFlames.mesh);

    this.swordPivot.position.set(0.02, -0.71, 0.06);
    this.swordPivot.visible = false;
    this.rightArm.add(this.swordPivot);

    // Elemental ASCII aura glyphs wrapping the Samurai silhouette (5 presets)
    this.ambientEmbers = createBillboardGlyphSystem(AMBIENT_EMBER_COUNT, auraAtlas, THREE.AdditiveBlending);
    this.ambientEmbers.mesh.userData.skipWaterReflection = true;
    this.visualPivot.add(this.ambientEmbers.mesh);
    this.setAuraPreset(this.auraPreset);

    // Mount procedural rig + drop-in SkinnedMesh GLB loader inside visualPivot
    this.visualPivot.add(this.proceduralRigRoot);
    this.skinnedGlb = new SkinnedAsciiCharacter({
      lightRegistry: this.lightRegistry,
      atlas: this.armorAtlases.crimsonAtlas,
      targetHeight: 1.85,
      crossfadeDuration: 0.15,
    });
    this.visualPivot.add(this.skinnedGlb.group);
    this.group.add(this.visualPivot);

    // --- 7. Zero-GC 3-Slot Typographic `Z S M N` Armored Samurai Dash Clones + `ZZZZZZ` Ring ---
    const ghostGeo = trackGeo(
      mergeNormalizedGeometries(
        [
          {
            geometry: createSamuraiDoCuirass(),
            matrix: makeMat(0, 1.07, 0),
          },
          {
            geometry: createKabutoDomeGeometry(),
            matrix: makeMat(0, 1.86, 0),
          },
          {
            geometry: createShikoroIndigoGeometry(),
            matrix: makeMat(0, 1.86, 0),
          },
          {
            geometry: createKuwagataCrestGeometry(),
            matrix: makeMat(0, 1.86, 0),
          },
          {
            geometry: new THREE.CylinderGeometry(0.24, 0.38, 0.64, 12, 2, true),
            matrix: makeMat(0, 0.72, 0),
          },
        ],
        true
      )
    );

    for (let i = 0; i < DASH_AFTERIMAGE_POOL_SIZE; i++) {
      const ghostMat = trackMat(
        new AsciiSurfaceMaterial({
          atlas: dashAtlas,
          lightRegistry: this.lightRegistry,
          preset: 'dashGlyph',
          transparent: true,
          opacity: 0.0,
          depthWrite: false,
          side: THREE.DoubleSide,
        })
      );
      const ghostMesh = new THREE.Mesh(ghostGeo, ghostMat);
      ghostMesh.visible = false;
      ghostMesh.userData.skipNormalPass = true;
      ghostMesh.renderOrder = 3;

      this.afterimageGroup.add(ghostMesh);
      this.afterimageSlots.push({
        mesh: ghostMesh,
        material: ghostMat,
        age: RUN_AFTERIMAGE_LIFETIME,
        lifetime: RUN_AFTERIMAGE_LIFETIME,
        peakOpacity: 0.58,
        isDash: false,
        activeSlot: false,
      });
    }

    this.dashRing = createBillboardGlyphSystem(DASH_RING_Z_COUNT, dashAtlas, THREE.AdditiveBlending);
    this.dashRing.mesh.visible = false;
    this.afterimageGroup.userData.skipWaterReflection = true;
    this.afterimageGroup.add(this.dashRing.mesh);

    if (options.scene) {
      options.scene.add(this.group);
      options.scene.add(this.afterimageGroup);
    }
  }

  public isHatVisible(): boolean {
    return this.hatVisible;
  }

  public setHatVisible(visible: boolean): void {
    this.hatVisible = visible;
    this.hatGroup.visible = visible;
  }

  public toggleHat(): boolean {
    this.setHatVisible(!this.hatVisible);
    return this.hatVisible;
  }

  public getModelMode(): PlayerModelMode {
    return this.modelMode;
  }

  public getGlbStatus(): Readonly<SkinnedGlbStatus> {
    return this.skinnedGlb.getStatus();
  }

  public async setModelMode(mode: PlayerModelMode): Promise<Readonly<SkinnedGlbStatus>> {
    this.modelMode = mode;
    if (mode === 'glb' && !this.skinnedGlb.isLoaded()) {
      await this.skinnedGlb.tryLoadDefaultModel();
    }
    this.syncActiveModelVisibility();
    return this.skinnedGlb.getStatus();
  }

  public async loadCustomGlbFile(file: File): Promise<Readonly<SkinnedGlbStatus>> {
    const ok = await this.skinnedGlb.loadFromFile(file);
    if (ok) {
      this.modelMode = 'glb';
    }
    this.syncActiveModelVisibility();
    return this.skinnedGlb.getStatus();
  }

  private syncActiveModelVisibility(): void {
    const useGlb = this.modelMode === 'glb' && this.skinnedGlb.isLoaded();
    this.proceduralRigRoot.visible = !useGlb;
    this.skinnedGlb.group.visible = useGlb;
  }

  public getWeaponCombatIntensity(): number {
    return this.weaponIgnite;
  }

  public triggerCombatStance(duration = WEAPON_COMBAT_HOLD_SECONDS): void {
    this.weaponCombatTimer = Math.max(this.weaponCombatTimer, duration);
  }

  public triggerSquash(impulse: number): void {
    this.squashVel -= Math.max(0.2, Math.min(2.6, impulse));
  }

  public triggerDashRing(x?: number, y?: number, z?: number): void {
    this.dashRingTimer = 0;
    this.dashRingX = x ?? this.group.position.x;
    this.dashRingY = (y ?? this.group.position.y) + 2.28;
    this.dashRingZ = z ?? this.group.position.z;
    this.dashRing.mesh.visible = true;
  }

  public spawnAfterimage(isDash: boolean, force = false): void {
    if (this.disposed) return;

    const px = this.group.position.x;
    const py = this.group.position.y + this.visualPivot.position.y;
    const pz = this.group.position.z;
    if (!force && Number.isFinite(this.lastGhostX)) {
      const movedSq =
        (px - this.lastGhostX) ** 2 +
        (py - this.lastGhostY) ** 2 +
        (pz - this.lastGhostZ) ** 2;
      if (movedSq < (isDash ? 0.26 * 0.26 : 0.68 * 0.68)) {
        return;
      }
    }
    this.lastGhostX = px;
    this.lastGhostY = py;
    this.lastGhostZ = pz;

    const slot = this.afterimageSlots[this.nextAfterimageIdx];
    this.nextAfterimageIdx = (this.nextAfterimageIdx + 1) % DASH_AFTERIMAGE_POOL_SIZE;

    slot.mesh.position.set(px, py, pz);
    slot.mesh.rotation.set(
      this.visualPivot.rotation.x + (isDash ? 0.24 : 0.08),
      this.group.rotation.y,
      this.visualPivot.rotation.z
    );
    slot.mesh.scale.set(0.99, 1.0, 0.99);
    slot.age = 0;
    slot.lifetime = isDash ? DASH_AFTERIMAGE_LIFETIME : RUN_AFTERIMAGE_LIFETIME;
    slot.peakOpacity = isDash ? 0.78 : 0.34;
    slot.isDash = isDash;
    slot.material.setAlphaOpacity(slot.peakOpacity);
    slot.activeSlot = true;
    slot.mesh.visible = true;

    if (isDash) {
      this.dashRing.mesh.visible = true;
      if (force) {
        this.triggerDashRing(px, py, pz);
      }
    }
  }

  public setAuraPreset(preset: AuraPreset): void {
    this.auraPreset = preset;
    const spec = getAuraPresetSpec(preset);
    (this.footprintAuraMat.uniforms.uAuraOuterColor.value as THREE.Color).setRGB(
      spec.midRgb[0],
      spec.midRgb[1],
      spec.midRgb[2]
    );
    (this.footprintAuraMat.uniforms.uAuraInnerColor.value as THREE.Color).setRGB(
      spec.coreRgb[0],
      spec.coreRgb[1],
      spec.coreRgb[2]
    );
  }

  public getAuraPreset(): AuraPreset {
    return this.auraPreset;
  }

  private updateParticles(
    elapsedTime: number,
    localVx: number,
    localVz: number,
    horizontalSpeed: number,
    isDash: boolean,
    isAttacking: boolean
  ): void {
    const speedRatio = Math.min(1.25, horizontalSpeed / 8.5);
    const spec = getAuraPresetSpec(this.auraPreset);
    const coreR = spec.coreRgb[0];
    const coreG = spec.coreRgb[1];
    const coreB = spec.coreRgb[2];
    const midR = spec.midRgb[0];
    const midG = spec.midRgb[1];
    const midB = spec.midRgb[2];
    const outR = spec.outerRgb[0];
    const outG = spec.outerRgb[1];
    const outB = spec.outerRgb[2];

    // 1. 5 Elemental ASCII Auras wrapping the Samurai (zero-GC)
    const eCount = this.ambientEmbers.count;
    const eMeta = this.ambientEmbers.metaAttr;
    const eCol = this.ambientEmbers.colorAttr;
    const trailX = -localVx * 0.08;
    const trailZ = -localVz * 0.08;
    const preset = this.auraPreset;

    for (let i = 0; i < eCount; i++) {
      const phaseOff = (i * 0.6180339) % 1.0;
      let px = 0;
      let py = 0;
      let pz = 0;
      let glyphIdx = 1;
      let sz = 0.07;
      let alpha = 0.65;
      let cr = coreR;
      let cg = coreG;
      let cb = coreB;

      if (preset === 'SPECTRAL_BLUE') {
        // Electric blue rising flames (#, *, +)
        const life = (elapsedTime * (0.64 + speedRatio * 0.35) + phaseOff) % 1.0;
        const theta = i * 2.39996 + elapsedTime * 1.15 + life * 1.4;
        const rad = 0.36 + (i % 4) * 0.12 + Math.sin(life * Math.PI) * 0.14;
        py = 0.24 + life * 2.25;
        px = Math.cos(theta) * rad + trailX * life * 0.9;
        pz = Math.sin(theta) * rad + trailZ * life * 0.9;
        const env = Math.sin(life * Math.PI);
        glyphIdx = SPECTRAL_BLUE_GLYPHS[(i + Math.floor(elapsedTime * 5.0 + life * 3.0)) % SPECTRAL_BLUE_GLYPHS.length];
        sz = 0.105 + (1.0 - life) * 0.068;
        alpha = env * (0.82 + this.weaponIgnite * 0.18);
        const mixCore = Math.max(0, 1.0 - life * 1.35);
        cr = THREE.MathUtils.lerp(outR, coreR, mixCore);
        cg = THREE.MathUtils.lerp(outG, coreG, mixCore);
        cb = THREE.MathUtils.lerp(outB, coreB, mixCore);
      } else if (preset === 'GOLDEN_FLAME') {
        // Amber-orange fire wrapping kabuto/hat and both forearms
        const life = (elapsedTime * (0.68 + speedRatio * 0.3) + phaseOff) % 1.0;
        const env = Math.sin(life * Math.PI);
        const zone = i % 3;
        if (zone === 0) {
          // Kabuto brim flame crown
          const theta = (i * 1.618) + elapsedTime * 1.25 + life * 0.85;
          const rad = 0.32 + (i % 3) * 0.06 - life * 0.06;
          px = Math.cos(theta) * rad + trailX * life * 0.7;
          pz = Math.sin(theta) * rad + trailZ * life * 0.7;
          py = 1.72 + life * 0.68;
          sz = 0.098 + (1.0 - life) * 0.058;
        } else {
          // Left & right forearms fiery sleeves
          const side = zone === 1 ? -1 : 1;
          const wrapAng = elapsedTime * 2.6 + i * 1.7 + life * 2.4;
          const armRad = 0.14 + life * 0.08;
          px = side * 0.40 + Math.cos(wrapAng) * armRad + trailX * life * 0.6;
          pz = 0.06 + Math.sin(wrapAng) * armRad + trailZ * life * 0.6;
          py = 0.86 + life * 0.62 + Math.sin(elapsedTime * 2.4 + side) * 0.04;
          sz = 0.090 + (1.0 - life) * 0.052;
        }
        glyphIdx = GOLDEN_FLAME_GLYPHS[(i + Math.floor(life * 5.0)) % GOLDEN_FLAME_GLYPHS.length];
        alpha = env * (0.80 + this.weaponIgnite * 0.18);
        const mixCore = Math.max(0, 1.0 - life * 1.25);
        cr = THREE.MathUtils.lerp(outR, coreR, mixCore);
        cg = THREE.MathUtils.lerp(outG, coreG, mixCore);
        cb = THREE.MathUtils.lerp(outB, coreB, mixCore);
      } else if (preset === 'LIGHTNING_ARC') {
        // Rapid lime-yellow zigzag electric arcs with crisp stepped pulses
        const snap = Math.floor(elapsedTime * 15.0 + (i % 5));
        const boltIdx = i % 6;
        const segT = Math.floor(i / 6) / Math.max(1, Math.floor(eCount / 6));
        const baseAngle = (boltIdx / 6) * Math.PI * 2 + (snap * 0.43);
        const zig = Math.sin(snap * 12.7 + i * 4.3) * 0.24;
        const rad = 0.44 + Math.cos(segT * Math.PI) * 0.16 + zig * 0.48;
        px = Math.cos(baseAngle + zig) * rad + trailX * 0.35;
        pz = Math.sin(baseAngle + zig) * rad + trailZ * 0.35;
        py = 0.28 + segT * 2.02 + Math.sin(snap * 7.1 + i * 3.1) * 0.08;
        const strobe = ((snap + boltIdx * 3) % 4) === 0 ? 0.32 : 1.0;
        glyphIdx = LIGHTNING_ARC_GLYPHS[(i + snap) % LIGHTNING_ARC_GLYPHS.length];
        sz = 0.112 + (i % 3) * 0.030;
        alpha = strobe * (0.86 + this.weaponIgnite * 0.14);
        const hot = (i + snap) % 3 === 0 ? 1.0 : 0.38;
        cr = THREE.MathUtils.lerp(midR, coreR, hot);
        cg = THREE.MathUtils.lerp(midG, coreG, hot);
        cb = THREE.MathUtils.lerp(midB, coreB, hot);
      } else if (preset === 'FROST_CRYSTAL') {
        // Softly orbiting ice-blue crystal stars in 3 tilted orbital rings
        const ring = i % 3;
        const speed = ring === 0 ? 0.72 : ring === 1 ? -0.58 : 0.46;
        const orbitAng = (i / eCount) * Math.PI * 2 * 3.0 + elapsedTime * speed;
        const rad = 0.54 + ring * 0.16 + Math.sin(elapsedTime * 1.6 + i) * 0.05;
        const tilt = ring === 0 ? 0.22 : ring === 1 ? -0.26 : 0.14;
        px = Math.cos(orbitAng) * rad + trailX * 0.45;
        pz = Math.sin(orbitAng) * rad + trailZ * 0.45;
        py = 0.62 + ring * 0.58 + Math.sin(orbitAng) * rad * tilt + Math.sin(elapsedTime * 2.1 + i * 0.9) * 0.08;
        const twinkle = 0.55 + 0.45 * Math.sin(elapsedTime * 3.8 + i * 1.9);
        glyphIdx = FROST_CRYSTAL_GLYPHS[i % FROST_CRYSTAL_GLYPHS.length];
        sz = (i % 4 === 0 ? 0.128 : 0.092) * (0.88 + 0.18 * twinkle);
        alpha = (0.72 + 0.26 * twinkle) * (0.88 + this.weaponIgnite * 0.12);
        cr = THREE.MathUtils.lerp(outR, coreR, twinkle);
        cg = THREE.MathUtils.lerp(outG, coreG, twinkle);
        cb = THREE.MathUtils.lerp(outB, coreB, twinkle);
      } else {
        // CELESTIAL_GOLD: slender vertical golden shafts (+, |, :) rising cleanly in columns
        const colIdx = i % 7;
        const rank = Math.floor(i / 7) / Math.max(1, Math.ceil(eCount / 7));
        const life = (elapsedTime * 0.52 + rank + colIdx * 0.13) % 1.0;
        const colAng = (colIdx / 7) * Math.PI * 2 + elapsedTime * 0.14;
        const rad = 0.48 + (colIdx % 2) * 0.15;
        px = Math.cos(colAng) * rad + trailX * 0.35;
        pz = Math.sin(colAng) * rad + trailZ * 0.35;
        py = 0.18 + life * 2.58;
        const env = Math.sin(life * Math.PI);
        glyphIdx = CELESTIAL_GOLD_GLYPHS[(i + Math.floor(life * 3.0)) % CELESTIAL_GOLD_GLYPHS.length];
        sz = glyphIdx === 5 ? 0.138 : 0.102;
        alpha = env * (0.84 + this.weaponIgnite * 0.16);
        const coreMix = 0.38 + 0.62 * Math.sin(life * Math.PI);
        cr = THREE.MathUtils.lerp(midR, coreR, coreMix);
        cg = THREE.MathUtils.lerp(midG, coreG, coreMix);
        cb = THREE.MathUtils.lerp(midB, coreB, coreMix);
      }

      _scratchMat.makeTranslation(px, py, pz);
      this.ambientEmbers.mesh.setMatrixAt(i, _scratchMat);
      eMeta.setXYZW(i, glyphIdx, sz, alpha, 0);
      eCol.setXYZ(i, cr, cg, cb);
    }
    this.ambientEmbers.mesh.instanceMatrix.needsUpdate = true;
    eMeta.needsUpdate = true;
    eCol.needsUpdate = true;

    // 2. Flaming Katana Edge ASCII Flames — strictly active during combat stance / attacks / casts
    if (this.weaponIgnite > 0.04) {
      const bCount = this.bladeFlames.count;
      const bMeta = this.bladeFlames.metaAttr;
      const bCol = this.bladeFlames.colorAttr;
      const slashBoost = (isAttacking ? 1.28 : isDash ? 1.12 : 1.0) * (0.7 + 0.3 * this.weaponIgnite);
      for (let i = 0; i < bCount; i++) {
        const baseFrac = i / Math.max(1, bCount - 1);
        const life = (elapsedTime * (2.05 + (isAttacking ? 1.0 : 0.0)) + baseFrac) % 1.0;
        const spineT = baseFrac * 0.88 + life * 0.12;
        const curveX = 0.085 * spineT * spineT;
        const swayX = Math.cos(elapsedTime * 11.5 + i * 2.1) * 0.022 * slashBoost;
        const swayZ = Math.sin(elapsedTime * 12.8 + i * 1.6) * 0.020 * slashBoost - (isAttacking ? life * 0.10 : 0);
        const py = 0.12 + spineT * 1.48;

        _scratchMat.makeTranslation(curveX + 0.015 + swayX, py, swayZ);
        this.bladeFlames.mesh.setMatrixAt(i, _scratchMat);

        const env = Math.sin(life * Math.PI);
        const glyphIdx = BLADE_FLAME_GLYPHS[(i + Math.floor(elapsedTime * 8.0)) % BLADE_FLAME_GLYPHS.length];
        const sz = (0.072 + spineT * 0.036) * (0.82 + 0.28 * env) * slashBoost;
        bMeta.setXYZW(i, glyphIdx, sz, (0.54 + 0.38 * env) * 0.84, 0);

        if (life < 0.42) {
          const u = life / 0.42;
          bCol.setXYZ(i, THREE.MathUtils.lerp(coreR, midR, u), THREE.MathUtils.lerp(coreG, midG, u), THREE.MathUtils.lerp(coreB, midB, u));
        } else {
          const u = (life - 0.42) / 0.58;
          bCol.setXYZ(i, THREE.MathUtils.lerp(midR, outR, u), THREE.MathUtils.lerp(midG, outG, u), THREE.MathUtils.lerp(midB, outB, u));
        }
      }
      this.bladeFlames.mesh.instanceMatrix.needsUpdate = true;
      bMeta.needsUpdate = true;
      bCol.needsUpdate = true;
    }
  }

  public syncTransform(
    position: { x: number; y: number; z: number },
    yaw: number,
    state: PlayerMovementState,
    horizontalSpeed: number,
    dt: number,
    elapsedTime: number,
    extras?: PlayerSyncExtras
  ): void {
    if (this.disposed) return;
    const safeDt = Math.max(0.0001, Math.min(dt, 0.05));

    this.group.position.set(position.x, position.y, position.z);
    this.group.rotation.y = yaw;
    this.crimsonMat.setMoveSpeed(horizontalSpeed);
    this.indigoMat.setMoveSpeed(horizontalSpeed);
    this.hakamaMat.setMoveSpeed(horizontalSpeed);
    this.goldMat.setMoveSpeed(horizontalSpeed);
    this.ironMat.setMoveSpeed(horizontalSpeed);

    if (this.ownsLightRegistry) {
      this.lightRegistry.update(safeDt, elapsedTime);
    }

    const worldVx = extras?.velocityX ?? Math.sin(yaw) * horizontalSpeed;
    const worldVz = extras?.velocityZ ?? Math.cos(yaw) * horizontalSpeed;
    const vy = extras?.verticalVelocity ?? 0;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const localVx = worldVx * cosY - worldVz * sinY;
    const localVz = worldVx * sinY + worldVz * cosY;

    const isDash = state === 'DASHING';
    const isAttacking = state === 'ATTACK_1' || state === 'ATTACK_2' || state === 'ATTACK_3';
    const isCombatActive = isAttacking || state === 'CAST_ABILITY';

    // Update automatic sheathed-vs-combat katana stance (2.5s auto-sheathe decay)
    const stance = stepWeaponCombatStance(
      this.weaponCombatTimer,
      this.weaponIgnite,
      isCombatActive,
      safeDt,
      WEAPON_COMBAT_HOLD_SECONDS
    );
    this.weaponCombatTimer = stance.timer;
    this.weaponIgnite = stance.ignite;

    this.scabbardKatanaHilt.visible = this.weaponIgnite < 0.10;
    this.swordPivot.visible = this.weaponIgnite >= 0.04;
    this.bladeFlames.mesh.visible = this.weaponIgnite > 0.04;
    this.bladeFlames.material.uniforms.uGlobalOpacity.value = this.weaponIgnite;
    this.bladeEdgeMat.color.setRGB(
      THREE.MathUtils.lerp(0.28, 1.28, this.weaponIgnite),
      THREE.MathUtils.lerp(0.32, 0.70, this.weaponIgnite),
      THREE.MathUtils.lerp(0.38, 0.18, this.weaponIgnite)
    );
    this.runicSayaMat.uniforms.uTime.value = elapsedTime;
    this.runicSayaMat.uniforms.uCombatIntensity.value = this.weaponIgnite;

    // 1. Contact shadow & Ground Character Telemetry Aura stay flush on terrain & tilt with slope
    const groundY = extras?.groundHeight ?? position.y;
    const heightAboveGround = Math.max(0, position.y - groundY);
    const bankAngle = extras?.bankAngle ?? 0;
    const slopePitch = extras?.slopePitch ?? 0;
    const slopeRoll = extras?.slopeRoll ?? 0;

    this.contactShadowMesh.position.y = Math.max(-heightAboveGround + 0.032, -3.5);
    const shadowScale = 1.0 + Math.min(0.65, heightAboveGround * 0.22);
    this.contactShadowMesh.scale.set(shadowScale, 1, shadowScale);
    this.contactShadowMesh.rotation.set(slopePitch, 0, slopeRoll);
    this.contactShadowMat.uniforms.uOpacity.value = Math.max(
      0.18,
      0.86 * (1.0 - heightAboveGround * 0.26)
    );

    this.footprintAuraMesh.position.y = Math.max(-heightAboveGround + 0.044, -3.48);
    this.footprintAuraMesh.rotation.set(slopePitch, 0, slopeRoll);
    const auraScale = 1.0 + this.weaponIgnite * 0.12;
    this.footprintAuraMesh.scale.set(auraScale, 1, auraScale);
    this.footprintAuraMat.uniforms.uTime.value = elapsedTime;
    this.footprintAuraMat.uniforms.uCombatIntensity.value = this.weaponIgnite;
    this.footprintAuraMat.uniforms.uMoveFactor.value = Math.min(1.0, horizontalSpeed / 8.5);
    this.footprintAuraMat.uniforms.uOpacity.value = Math.max(
      0.16,
      0.86 * (1.0 - heightAboveGround * 0.38)
    );

    // 2. Spring squash & stretch
    const springK = 165.0;
    const springDamp = 16.5;
    const accel = (1.0 - this.squashY) * springK - this.squashVel * springDamp;
    this.squashVel += accel * safeDt;
    this.squashY = THREE.MathUtils.clamp(this.squashY + this.squashVel * safeDt, 0.72, 1.2);
    const invXZ = 1.0 / Math.sqrt(Math.max(0.5, this.squashY));
    this.visualPivot.scale.set(invXZ, this.squashY, invXZ);

    // 3. Drive SkinnedMesh GLB mixer if active, otherwise animate procedural Samurai rig
    this.syncActiveModelVisibility();
    if (this.modelMode === 'glb' && this.skinnedGlb.isLoaded()) {
      this.skinnedGlb.update(safeDt, state);
    }

    const action = extras?.action;

    let pelvisY = 0.96;
    let pelvisPitch = 0;
    let pelvisYaw = 0;
    let torsoPitch = 0;
    let torsoYaw = 0;
    let torsoRoll = 0;
    let headPitch = 0;
    let headYaw = 0;
    let headRoll = 0;

    let lHipX = 0;
    let lKneeX = 0;
    let rHipX = 0;
    let rKneeX = 0;

    let lShX = 0.08;
    let lShZ = -0.18;
    let lArmX = -0.14;
    let lArmY = 0.0;
    let rShX = 0.12;
    let rShZ = 0.18;
    let rArmX = -0.16;
    let rArmY = 0;

    let swordX = 1.25;
    let swordY = 0.18;
    let swordZ = -0.35;

    let blendLambda = 15.0;
    this.stepCooldown = Math.max(0, this.stepCooldown - safeDt);

    if (state === 'WALKING' || state === 'RUNNING') {
      const isRun = state === 'RUNNING';
      const speedNorm = THREE.MathUtils.clamp(horizontalSpeed / (isRun ? 8.5 : 4.8), 0.35, 1.35);
      const freq = isRun ? 11.4 * Math.min(1.2, speedNorm) : 7.8 * Math.min(1.25, speedNorm);
      this.animPhase += safeDt * freq;

      const sinP = Math.sin(this.animPhase);
      const cosP = Math.cos(this.animPhase);

      const curSign = sinP >= 0 ? 1 : -1;
      if (curSign !== this.prevStrideSign && this.stepCooldown <= 0) {
        this.prevStrideSign = curSign;
        this.stepCooldown = isRun ? 0.18 : 0.28;
        extras?.onFootstep?.(curSign > 0 ? 'right' : 'left', isRun);
      }

      const strideAmp = isRun ? 0.8 : 0.48;
      const kneeAmp = isRun ? 0.96 : 0.5;
      const bobAmp = isRun ? 0.095 : 0.048;

      pelvisY = 0.94 + Math.abs(sinP) * bobAmp - (isRun ? 0.05 : 0.01);
      pelvisPitch = isRun ? 0.16 : 0.06;
      pelvisYaw = -sinP * (isRun ? 0.18 : 0.1);
      torsoPitch = isRun ? 0.18 : 0.06;
      torsoYaw = sinP * (isRun ? 0.24 : 0.13);
      torsoRoll = -sinP * (isRun ? 0.06 : 0.03);
      headPitch = -(pelvisPitch + torsoPitch) * 0.75;
      headRoll = sinP * 0.04;

      lHipX = sinP * strideAmp;
      rHipX = -sinP * strideAmp;
      lKneeX = Math.max(0, -cosP) * kneeAmp + 0.08;
      rKneeX = Math.max(0, cosP) * kneeAmp + 0.08;

      lShX = -sinP * (isRun ? 0.66 : 0.34) + (isRun ? 0.16 : 0.06);
      lShZ = isRun ? -0.26 : -0.18;
      rShX = sinP * (isRun ? 0.36 : 0.22) + (isRun ? 0.26 : 0.14);
      rShZ = isRun ? 0.28 : 0.20;
      rArmX = isRun ? -0.34 : -0.18;
      swordX = isRun ? 1.62 : 1.32;
      swordZ = isRun ? -0.52 : -0.36;
    } else if (state === 'JUMPING' || state === 'FALLING') {
      const isAscent = state === 'JUMPING' || vy > 0.2;
      blendLambda = 18.0;

      pelvisY = isAscent ? 1.02 : 0.98;
      pelvisPitch = isAscent ? -0.1 : 0.12;
      torsoPitch = isAscent ? -0.08 : 0.14;
      headPitch = isAscent ? -0.12 : 0.18;

      lHipX = isAscent ? -0.58 : -0.34;
      lKneeX = isAscent ? 0.92 : 0.56;
      rHipX = isAscent ? 0.32 : 0.22;
      rKneeX = isAscent ? 0.38 : 0.44;

      lShX = isAscent ? -0.52 : -0.78;
      lShZ = -0.48;
      rShX = isAscent ? -0.30 : -0.52;
      rShZ = 0.44;
      swordX = 1.48;
      swordZ = -0.45;
    } else if (state === 'LANDING') {
      const p = action?.landingProgress ?? 0.5;
      const impact = action?.landingImpact ?? 0.6;
      const crouch = Math.sin(p * Math.PI) * (0.18 + 0.18 * impact);
      blendLambda = 24.0;

      pelvisY = 0.96 - crouch;
      pelvisPitch = 0.22 * impact;
      torsoPitch = 0.28 * impact;
      headPitch = -0.25 * impact;
      lHipX = -0.52 * impact;
      lKneeX = 0.98 * impact;
      rHipX = -0.36 * impact;
      rKneeX = 0.82 * impact;
      lShX = 0.32;
      lShZ = -0.38;
      rShX = 0.28;
      rShZ = 0.36;
      swordX = 1.55;
    } else if (state === 'DASHING') {
      blendLambda = 28.0;
      pelvisY = 0.78;
      pelvisPitch = 0.38;
      torsoPitch = 0.34;
      torsoYaw = -0.32;
      headPitch = -0.42;
      headYaw = 0.26;
      lHipX = -0.68;
      lKneeX = 0.84;
      rHipX = 0.62;
      rKneeX = 0.38;
      lShX = 0.64;
      lShZ = -0.34;
      rShX = 0.76;
      rShZ = 0.32;
      swordX = 1.85;
      swordZ = -0.25;
    } else if (isAttacking) {
      const t = action?.attackProgress ?? 0.5;
      const swing =
        t < 0.2
          ? -(t / 0.2) * 0.24
          : t < 0.68
            ? -0.24 + ((t - 0.2) / 0.48) * 1.24
            : 1.0;
      blendLambda = 32.0;

      if (state === 'ATTACK_1') {
        pelvisY = 0.74;
        pelvisPitch = 0.34;
        pelvisYaw = THREE.MathUtils.lerp(-0.48, 0.66, Math.max(0, swing));
        torsoPitch = 0.38;
        torsoYaw = THREE.MathUtils.lerp(-0.76, 0.96, Math.max(0, swing));
        headPitch = -0.30;
        headYaw = -torsoYaw * 0.7;
        lHipX = -0.88;
        lKneeX = 1.04;
        rHipX = 0.74;
        rKneeX = 0.24;
        lShX = 0.44;
        lShZ = -0.58;
        rShX = THREE.MathUtils.lerp(-2.32, 0.98, Math.max(0, swing));
        rShZ = THREE.MathUtils.lerp(-0.88, 0.48, Math.max(0, swing));
        rArmX = -0.4;
        swordX = 0.48;
        swordY = 0.16;
        swordZ = THREE.MathUtils.lerp(-0.42, 0.58, Math.max(0, swing));
      } else if (state === 'ATTACK_2') {
        pelvisY = 0.74;
        pelvisPitch = 0.36;
        pelvisYaw = THREE.MathUtils.lerp(0.68, -0.64, Math.max(0, swing));
        torsoPitch = 0.34;
        torsoYaw = THREE.MathUtils.lerp(0.90, -0.88, Math.max(0, swing));
        headPitch = -0.28;
        headYaw = -torsoYaw * 0.72;
        lHipX = 0.74;
        lKneeX = 0.24;
        rHipX = -0.86;
        rKneeX = 1.02;
        lShX = 0.52;
        lShZ = -0.64;
        rShX = THREE.MathUtils.lerp(1.02, -2.14, Math.max(0, swing));
        rShZ = THREE.MathUtils.lerp(0.62, -0.96, Math.max(0, swing));
        rArmX = -0.28;
        swordX = 0.6;
        swordY = -0.24;
        swordZ = THREE.MathUtils.lerp(0.58, -0.68, Math.max(0, swing));
      } else {
        const spin = Math.max(0, swing) * Math.PI * 2.0;
        pelvisY = 0.79;
        pelvisPitch = 0.28;
        pelvisYaw = -spin * 0.55;
        torsoPitch = 0.28;
        torsoYaw = -spin * 0.45;
        headPitch = -0.2;
        headYaw = 0;
        lHipX = -0.64;
        lKneeX = 0.78;
        rHipX = 0.58;
        rKneeX = 0.38;
        lShX = -0.44;
        lShZ = -0.86;
        rShX = -1.32;
        rShZ = 1.05;
        rArmY = 0.42;
        swordX = 0.14;
        swordZ = -0.9;
      }
    } else if (state === 'CAST_ABILITY') {
      const t = action?.castProgress ?? 0.5;
      const lift = Math.sin(Math.min(1, t * 1.45) * Math.PI * 0.5) * (1.0 - Math.max(0, t - 0.72) * 2.5);
      blendLambda = 22.0;
      pelvisY = 0.86 + lift * 0.04;
      pelvisPitch = 0.16 * lift;
      torsoPitch = 0.28 * lift;
      headPitch = -0.24 * lift;
      lHipX = -0.42;
      lKneeX = 0.54;
      rHipX = 0.44;
      rKneeX = 0.32;
      lShX = -1.55 * lift;
      lShZ = -0.26 * lift - 0.15;
      rShX = -1.68 * lift;
      rShZ = 0.24 * lift + 0.15;
      swordX = 0.18;
      swordZ = -0.1;
    } else if (state === 'INTERACT') {
      const t = action?.interactProgress ?? 0.5;
      const bow = Math.sin(t * Math.PI);
      blendLambda = 18.0;
      pelvisY = 0.95 - bow * 0.04;
      torsoPitch = bow * 0.26;
      headPitch = bow * 0.18;
      lShX = -bow * 0.58;
      lShZ = -0.18;
      rShX = 0.14;
      rShZ = 0.20;
    } else {
      // Heroic grounded Samurai ready stance (matching reference: left arm poised by katana hilt)
      const breath = Math.sin(elapsedTime * 2.15);
      const sway = Math.sin(elapsedTime * 1.15);
      blendLambda = 12.0;

      pelvisY = 0.96 + breath * 0.014;
      torsoPitch = 0.02 + breath * 0.016;
      torsoYaw = sway * 0.035;
      headPitch = -breath * 0.014;
      headYaw = -sway * 0.04;
      lHipX = -0.05;
      lKneeX = 0.09;
      rHipX = 0.06;
      rKneeX = 0.08;
      lShX = 0.06 + breath * 0.018;
      lShZ = -0.22 - breath * 0.014;
      lArmX = -0.46 + breath * 0.025;
      lArmY = 0.24;
      rShX = 0.06 - breath * 0.018;
      rShZ = 0.22 + breath * 0.014;
      rArmX = -0.20;
      swordX = 1.28 + breath * 0.03;
      swordZ = -0.34;
    }

    // 4. Smoothly damp all articulated pivots toward target pose
    this.visualPivot.rotation.x = damp(this.visualPivot.rotation.x, slopePitch, 12.0, safeDt);
    this.visualPivot.rotation.z = damp(
      this.visualPivot.rotation.z,
      bankAngle + slopeRoll,
      12.0,
      safeDt
    );

    this.pelvis.position.y = damp(this.pelvis.position.y, pelvisY, blendLambda, safeDt);
    this.pelvis.rotation.x = damp(this.pelvis.rotation.x, pelvisPitch, blendLambda, safeDt);
    this.pelvis.rotation.y = damp(this.pelvis.rotation.y, pelvisYaw, blendLambda, safeDt);

    this.torso.rotation.x = damp(this.torso.rotation.x, torsoPitch, blendLambda, safeDt);
    this.torso.rotation.y = damp(this.torso.rotation.y, torsoYaw, blendLambda, safeDt);
    this.torso.rotation.z = damp(this.torso.rotation.z, torsoRoll, blendLambda, safeDt);

    this.headGroup.rotation.x = damp(this.headGroup.rotation.x, headPitch, blendLambda, safeDt);
    this.headGroup.rotation.y = damp(this.headGroup.rotation.y, headYaw, blendLambda, safeDt);
    this.headGroup.rotation.z = damp(this.headGroup.rotation.z, headRoll, blendLambda, safeDt);

    this.leftHip.rotation.x = damp(this.leftHip.rotation.x, lHipX, blendLambda, safeDt);
    this.leftKnee.rotation.x = damp(this.leftKnee.rotation.x, lKneeX, blendLambda, safeDt);
    this.rightHip.rotation.x = damp(this.rightHip.rotation.x, rHipX, blendLambda, safeDt);
    this.rightKnee.rotation.x = damp(this.rightKnee.rotation.x, rKneeX, blendLambda, safeDt);

    this.leftShoulder.rotation.x = damp(this.leftShoulder.rotation.x, lShX, blendLambda, safeDt);
    this.leftShoulder.rotation.z = damp(this.leftShoulder.rotation.z, lShZ, blendLambda, safeDt);
    this.leftArm.rotation.x = damp(this.leftArm.rotation.x, lArmX, blendLambda, safeDt);
    this.leftArm.rotation.y = damp(this.leftArm.rotation.y, lArmY, blendLambda, safeDt);
    this.rightShoulder.rotation.x = damp(this.rightShoulder.rotation.x, rShX, blendLambda, safeDt);
    this.rightShoulder.rotation.z = damp(this.rightShoulder.rotation.z, rShZ, blendLambda, safeDt);
    this.rightArm.rotation.x = damp(this.rightArm.rotation.x, rArmX, blendLambda, safeDt);
    this.rightArm.rotation.y = damp(this.rightArm.rotation.y, rArmY, blendLambda, safeDt);

    this.swordPivot.rotation.x = damp(this.swordPivot.rotation.x, swordX, blendLambda, safeDt);
    this.swordPivot.rotation.y = damp(this.swordPivot.rotation.y, swordY, blendLambda, safeDt);
    this.swordPivot.rotation.z = damp(this.swordPivot.rotation.z, swordZ, blendLambda, safeDt);

    // 5. Dynamic Physical Articulation of the 6 Kusazuri Hip Skirt Panels + Golden Obi Tassels
    let yawDelta = yaw - this.prevYaw;
    while (yawDelta > Math.PI) yawDelta -= Math.PI * 2;
    while (yawDelta < -Math.PI) yawDelta += Math.PI * 2;
    this.prevYaw = yaw;
    const turnVel = THREE.MathUtils.clamp(yawDelta / safeDt, -8, 8);

    const speedLift = THREE.MathUtils.clamp(horizontalSpeed * 0.055, 0, 0.56);
    const dashLift = isDash ? 0.34 : 0;
    const combatFlare = isAttacking ? 0.24 : state === 'CAST_ABILITY' ? 0.16 : 0;
    const airFlare = vy < -0.5 ? Math.min(0.42, Math.abs(vy) * 0.045) : 0;

    for (let i = 0; i < this.kusazuriPanels.length; i++) {
      const k = this.kusazuriPanels[i];
      let targetPitch = k.basePitch - combatFlare - airFlare;
      let targetRoll = THREE.MathUtils.clamp(-turnVel * 0.045, -0.22, 0.22);

      if (k.role === 'frontLeft') {
        targetPitch -= Math.max(0, -lHipX) * 0.68 + dashLift * 0.45;
        targetRoll += lHipX * 0.12;
      } else if (k.role === 'frontRight') {
        targetPitch -= Math.max(0, -rHipX) * 0.68 + dashLift * 0.45;
        targetRoll -= rHipX * 0.12;
      } else if (k.role === 'backLeft') {
        targetPitch -= Math.max(0, lHipX) * 0.65 + speedLift * 0.55 + dashLift * 0.72;
      } else if (k.role === 'backRight') {
        targetPitch -= Math.max(0, rHipX) * 0.65 + speedLift * 0.55 + dashLift * 0.72;
      } else if (k.role === 'sideLeft') {
        targetPitch -= (Math.abs(lHipX) * 0.28 + speedLift * 0.30 + dashLift * 0.38);
      } else {
        targetPitch -= (Math.abs(rHipX) * 0.28 + speedLift * 0.30 + dashLift * 0.38);
      }

      k.pitch = damp(k.pitch, targetPitch, 14.0, safeDt);
      k.roll = damp(k.roll, targetRoll, 12.0, safeDt);
      k.pivot.rotation.set(k.pitch, 0, k.roll);
    }

    const targetSashPitch =
      0.06 + speedLift * 0.52 + dashLift * 0.60 + Math.sin(elapsedTime * 3.8 + this.animPhase * 0.5) * (0.04 + speedLift * 0.09);
    const targetSashRoll = THREE.MathUtils.clamp(-turnVel * 0.08 + Math.cos(elapsedTime * 3.1) * 0.04, -0.38, 0.38);
    this.sashPitch = damp(this.sashPitch, targetSashPitch, 11.0, safeDt);
    this.sashRoll = damp(this.sashRoll, targetSashRoll, 10.0, safeDt);
    this.sashRibbonsPivot.rotation.set(this.sashPitch, 0, this.sashRoll);

    // 6. Sparse Amber ASCII Embers & Flaming Katana Ribbon
    this.updateParticles(elapsedTime, localVx, localVz, horizontalSpeed, isDash, isAttacking);

    // 7. Zero-GC `Z S M N` Dash Clone Pool + Per-Clone `ZZZZZZ` Rings (0.35s)
    if (isDash && this.prevState !== 'DASHING') {
      this.spawnAfterimage(true, true);
    }
    this.prevState = state;

    const shouldTrail = isDash || state === 'RUNNING' || horizontalSpeed > 6.2;
    if (shouldTrail) {
      this.afterimageCooldown -= safeDt;
      if (this.afterimageCooldown <= 0) {
        this.afterimageCooldown = isDash ? DASH_AFTERIMAGE_INTERVAL : RUN_AFTERIMAGE_INTERVAL;
        this.spawnAfterimage(isDash);
      }
    } else {
      this.afterimageCooldown = 0;
    }

    let anyDashRingVisible = false;
    const meta = this.dashRing.metaAttr;
    const col = this.dashRing.colorAttr;

    for (let sIdx = 0; sIdx < this.afterimageSlots.length; sIdx++) {
      const slot = this.afterimageSlots[sIdx];
      let slotRingActive = false;
      let ringT = 0;

      if (slot.activeSlot) {
        slot.age += safeDt;
        if (slot.age >= slot.lifetime) {
          slot.activeSlot = false;
          slot.isDash = false;
          slot.mesh.visible = false;
          slot.material.setAlphaOpacity(0);
        } else {
          const lifeT = slot.age / slot.lifetime;
          const opacity = slot.peakOpacity * (1.0 - lifeT) * (1.0 - lifeT * 0.3);
          slot.material.setAlphaOpacity(opacity);
          const expand = 1.0 + lifeT * 0.08;
          slot.mesh.scale.set(expand, 1.0 + lifeT * 0.03, expand);
          if (slot.isDash) {
            slotRingActive = true;
            anyDashRingVisible = true;
            ringT = lifeT;
          }
        }
      }

      const ringRadius = 0.54 + ringT * 0.16;
      const ringFade = slotRingActive ? (1.0 - ringT) * (1.0 - ringT * 0.2) : 0.0;
      const cx = slot.mesh.position.x;
      const cy = slot.mesh.position.y + 2.22 + ringT * 0.04;
      const cz = slot.mesh.position.z;

      for (let zIdx = 0; zIdx < DASH_Z_GLYPHS_PER_CLONE; zIdx++) {
        const instIdx = sIdx * DASH_Z_GLYPHS_PER_CLONE + zIdx;
        if (slotRingActive) {
          const angle = (zIdx / DASH_Z_GLYPHS_PER_CLONE) * Math.PI * 2 + ringT * 0.45 + sIdx * 0.35;
          const rx = cx + Math.cos(angle) * ringRadius;
          const rz = cz + Math.sin(angle) * ringRadius;
          _scratchMat.makeTranslation(rx, cy, rz);
          this.dashRing.mesh.setMatrixAt(instIdx, _scratchMat);
          meta.setXYZW(instIdx, 1, 0.22 + (1.0 - ringT) * 0.06, ringFade, 0);
          col.setXYZ(instIdx, 1.06, 1.24, 1.42);
        } else {
          _scratchMat.makeTranslation(0, -100, 0);
          this.dashRing.mesh.setMatrixAt(instIdx, _scratchMat);
          meta.setXYZW(instIdx, 1, 0, 0, 0);
        }
      }
    }

    if (anyDashRingVisible) {
      this.dashRing.mesh.visible = true;
      this.dashRing.mesh.instanceMatrix.needsUpdate = true;
      meta.needsUpdate = true;
      col.needsUpdate = true;
    } else if (this.dashRingTimer >= 0) {
      this.dashRingTimer += safeDt;
      if (this.dashRingTimer >= DASH_RING_DURATION) {
        this.dashRingTimer = -1;
        this.dashRing.mesh.visible = false;
      }
    } else {
      this.dashRing.mesh.visible = false;
    }
  }

  public getLanternLightPosition(): THREE.Vector3 {
    this.charmLightPos.set(
      this.group.position.x,
      this.group.position.y + 1.85,
      this.group.position.z
    );
    return this.charmLightPos;
  }

  public getBladeLightPosition(out?: THREE.Vector3): THREE.Vector3 {
    this.swordPivot.updateWorldMatrix(true, false);
    _scratchWorldPos.set(0, 0.95, 0).applyMatrix4(this.swordPivot.matrixWorld);
    const target = out ?? this.bladeLightPos;
    target.copy(_scratchWorldPos);
    return target;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.skinnedGlb.dispose();
    for (let i = 0; i < this.geometries.length; i++) {
      this.geometries[i].dispose();
    }
    this.geometries.length = 0;
    for (let i = 0; i < this.ownedMaterials.length; i++) {
      this.ownedMaterials[i].dispose();
    }
    this.ownedMaterials.length = 0;
    this.ambientEmbers.geometry.dispose();
    this.ambientEmbers.material.dispose();
    this.bladeFlames.geometry.dispose();
    this.bladeFlames.material.dispose();
    this.dashRing.geometry.dispose();
    this.dashRing.material.dispose();
    this.armorAtlases.dispose();
    for (let i = 0; i < this.ownedAtlases.length; i++) {
      this.ownedAtlases[i].dispose();
    }
    this.ownedAtlases.length = 0;
    if (this.ownsLightRegistry) {
      this.lightRegistry.dispose();
    }
    this.afterimageSlots.length = 0;
    this.kusazuriPanels.length = 0;
    this.afterimageGroup.clear();
    this.group.clear();
  }
}
