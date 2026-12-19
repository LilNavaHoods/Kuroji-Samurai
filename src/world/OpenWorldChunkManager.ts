import * as THREE from 'three';
import { AsciiSurfaceMaterial, SceneLightRegistry } from '../graphics/AsciiSurfaceMaterial';
import {
  BannerSpec,
  BrazierSpec,
  CinematicPropsSystem,
  FountainSpec,
} from '../graphics/CinematicPropsSystem';
import { EmissiveFxBuilder, mergeNormalizedGeometries } from '../graphics/EmissiveFxBuilder';
import { FakeShadowCaster } from '../graphics/FakeShadowMap';
import { GlyphAtlasGenerator, SurfaceAtlasBundle } from '../graphics/GlyphAtlasGenerator';
import {
  CanopyPadSpec,
  CharacterCanopyCloud,
  CharacterGrassField,
} from '../graphics/OrganicFoliageSystem';
import { ProceduralTextureLibrary } from '../graphics/ProceduralTextureLibrary';
import {
  SURFACE_WATER_RAMP,
  WaterRippleSlot,
  pushWaterRipple,
} from '../graphics/asciiMath';
import { CylinderObstacle } from '../gameplay/player/PlayerMovement';
import {
  ALL_BIOME_IDS,
  BIOME_DEFINITIONS,
  BiomeId,
  createBiomeWeights,
  sampleDesertOasisWeight,
  sampleShadowForestVariant,
} from './BiomeSystem';
import {
  BellSpec,
  GateSpec,
  LanternSpec,
  PropertyMetadata,
  buildChunkStructures,
} from './BuildingGenerator';
import {
  CONTINENT_PORTS,
  OPEN_WORLD_CHUNK_SIZE,
  OPEN_WORLD_WATER_LEVEL,
  TerrainHeightfield,
  createTerrainSample,
} from './TerrainHeightfield';
import { CITY_LANDMARKS } from './city/CityDistrictPlanner';
import { ImperialCityGenerator } from './city/ImperialCityGenerator';
import { hash2DInt, mulberry32 } from './WorldSeed';
import {
  collectBoundedChunkCoords,
  getCityReservationWeight,
  isInsideChunkBounds,
  worldToChunkIndex,
} from './WorldLayout';
import {
  MINIMAP_GRID_SIZE,
  clampOpenWorldActiveRadius,
  sampleMinimapTopographyInto,
} from './MinimapTopography';

const WATER_PROBE_RADII = [5, 11, 18] as const;

export interface InteractiveLanternHandle {
  spec: LanternSpec;
  chunkKey: string;
}

export interface InteractiveGateHandle {
  spec: GateSpec;
  isOpen: boolean;
  openProgress: number;
  leftPivot: THREE.Group;
  rightPivot: THREE.Group;
  closedObstacle: CylinderObstacle;
}

export interface InteractiveBellHandle {
  spec: BellSpec;
  pivot: THREE.Group;
  swingAmplitude: number;
  swingPhase: number;
}

export interface ChunkLifecycleEvent {
  key: string;
  chunkX: number;
  chunkZ: number;
  biome: BiomeId;
  property: PropertyMetadata | null;
  lanterns: readonly InteractiveLanternHandle[];
  gate: InteractiveGateHandle | null;
  bell: InteractiveBellHandle | null;
}

export interface MinimapStructureMarker {
  x: number;
  z: number;
  type: string;
  name: string;
}

export interface MinimapLandmarkMarker {
  x: number;
  z: number;
  kind: 'lantern' | 'campfire' | 'brazier' | 'marked';
}

export interface MinimapSnapshot {
  readonly gridSize: number;
  readonly radius: number;
  readonly centerX: number;
  readonly centerZ: number;
  /** 32x32 row-major topographic grid: 0 = grass, 1 = water, 2 = road, 3 = rock/cliff */
  readonly grid: Uint8Array;
  readonly structures: readonly MinimapStructureMarker[];
  readonly landmarks: readonly MinimapLandmarkMarker[];
}

export interface OpenWorldChunkManagerOptions {
  heightfield: TerrainHeightfield;
  lightRegistry: SceneLightRegistry;
  foliageAtlas: GlyphAtlasGenerator;
  surfaceBundle?: SurfaceAtlasBundle;
  pbrTextures?: ProceduralTextureLibrary;
  maxAnisotropy?: number;
  activeRadius?: number;
  isSoftwareGl?: boolean;
  onChunkLoaded?: (event: ChunkLifecycleEvent) => void;
  onChunkUnloaded?: (chunkKey: string) => void;
}

interface ChunkRoadsideMarker {
  x: number;
  z: number;
  kind: 'lantern' | 'campfire';
}

interface LoadedChunk {
  key: string;
  chunkX: number;
  chunkZ: number;
  biome: BiomeId;
  group: THREE.Group;
  disposableGeometries: THREE.BufferGeometry[];
  instancedMeshes: THREE.InstancedMesh[];
  litLanternInstanced: THREE.InstancedMesh | null;
  unlitLanternInstanced: THREE.InstancedMesh | null;
  grassField: CharacterGrassField | null;
  canopyCloud: CharacterCanopyCloud | null;
  obstacles: CylinderObstacle[];
  shadowCasters: FakeShadowCaster[];
  lanterns: InteractiveLanternHandle[];
  markers: ChunkRoadsideMarker[];
  fountains: FountainSpec[];
  braziers: BrazierSpec[];
  banners: BannerSpec[];
  gate: InteractiveGateHandle | null;
  bell: InteractiveBellHandle | null;
  property: PropertyMetadata | null;
}

const _dummy = new THREE.Object3D();
const _tmpColor = new THREE.Color();
const _upAxis = new THREE.Vector3(0, 1, 0);
const _alignQuat = new THREE.Quaternion();
const _yawQuat = new THREE.Quaternion();
const _sampleScratch = createTerrainSample();
const _weightsScratch = createBiomeWeights();

const REED_SHRUB_VERT = /* glsl */ `
  uniform float uTime;
  uniform float uWindStrength;

  varying vec2 vUv;
  varying vec3 vColor;
  varying float vFogDepth;
  varying float vHeightT;

  void main() {
    vUv = uv;
    vHeightT = clamp(position.y, 0.0, 1.0);
    #ifdef USE_INSTANCING_COLOR
      vColor = instanceColor;
    #else
      vColor = vec3(0.32, 0.56, 0.42);
    #endif

    vec3 localPos = position;
    vec4 worldOrigin = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
    float phase = worldOrigin.x * 0.47 + worldOrigin.z * 0.39;
    float bend = vHeightT * vHeightT;
    float sway = (sin(uTime * 2.15 + phase) + 0.42 * sin(uTime * 3.7 - phase * 1.4)) * 0.14 * uWindStrength * bend;
    localPos.x += sway;
    localPos.z += sway * 0.55;

    vec4 worldPos = modelMatrix * instanceMatrix * vec4(localPos, 1.0);
    vec4 mvPosition = viewMatrix * worldPos;
    vFogDepth = -mvPosition.z;
    gl_Position = projectionMatrix * mvPosition;
  }
`;

const REED_SHRUB_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uFoliageAtlas;
  uniform float uGlyphCols;
  uniform vec3 uFogColor;
  uniform float uFogDensity;

  varying vec2 vUv;
  varying vec3 vColor;
  varying float vFogDepth;
  varying float vHeightT;

  void main() {
    // Cluster 3x4 fine ASCII reed/shrub strokes across the crossed foliage quad
    vec2 tile = vec2(3.0, 4.0);
    vec2 cellId = floor(vUv * tile);
    vec2 cellUv = fract(vUv * tile);

    // Taper silhouette gently toward tips for natural reed/bush crowns
    float edgeFade = abs(vUv.x - 0.5) * 2.0;
    if (edgeFade > mix(0.95, 0.55, vHeightT)) discard;

    float glyphIdx = mod(cellId.x * 3.0 + cellId.y * 5.0 + 1.0, max(uGlyphCols, 1.0));
    vec2 atlasUv = vec2(
      (glyphIdx + mix(0.06, 0.94, cellUv.x)) / max(uGlyphCols, 1.0),
      mix(0.06, 0.94, cellUv.y)
    );
    float mask = smoothstep(0.24, 0.54, texture2D(uFoliageAtlas, atlasUv).r);
    if (mask < 0.28) discard;

    // Moonlit nocturnal attenuation matching CharacterGrassField (dark rooted base, crisp lit tips)
    vec3 baseCol = vColor * mix(0.28, 0.78, vHeightT);
    vec3 litCol = baseCol * (0.58 + 0.42 * mask);
    float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vFogDepth * vFogDepth);
    vec3 finalCol = mix(litCol, uFogColor, clamp(fogFactor, 0.0, 1.0));
    gl_FragColor = vec4(finalCol, 1.0);
  }
`;

function buildCrossedReedShrubGeometry(): THREE.BufferGeometry {
  const entries: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
  for (let i = 0; i < 3; i++) {
    const plane = new THREE.PlaneGeometry(0.76, 0.92, 1, 2);
    plane.translate(0, 0.46, 0);
    const mat = new THREE.Matrix4().makeRotationY((i * Math.PI) / 3);
    entries.push({ geometry: plane, matrix: mat });
  }
  return mergeNormalizedGeometries(entries);
}

function buildSteppingStoneGeometry(): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(0.44, 0.52, 0.12, 7, 1);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const ang = Math.atan2(z, x);
    const wobble = 1.0 + Math.sin(ang * 3.0 + 0.7) * 0.11 + Math.cos(ang * 2.0 - 0.4) * 0.07;
    pos.setX(i, x * wobble);
    pos.setZ(i, z * wobble);
  }
  geo.translate(0, 0.06, 0);
  geo.computeVertexNormals();
  return geo;
}

function buildRoadLanternFrameGeometry(): THREE.BufferGeometry {
  const entries: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
  const addPart = (geometry: THREE.BufferGeometry, x: number, y: number, z: number): void => {
    const matrix = new THREE.Matrix4().makeTranslation(x, y, z);
    entries.push({ geometry, matrix });
  };

  // Stone base plinth, slender Toro post, firebox tray & flared pagoda cap (open firebox at y = 1.42)
  addPart(new THREE.BoxGeometry(0.58, 0.16, 0.58), 0, 0.08, 0);
  addPart(new THREE.CylinderGeometry(0.13, 0.19, 1.06, 6), 0, 0.69, 0);
  addPart(new THREE.BoxGeometry(0.46, 0.10, 0.46), 0, 1.24, 0);
  const strutOffset = 0.17;
  addPart(new THREE.BoxGeometry(0.055, 0.38, 0.055), -strutOffset, 1.45, -strutOffset);
  addPart(new THREE.BoxGeometry(0.055, 0.38, 0.055), strutOffset, 1.45, -strutOffset);
  addPart(new THREE.BoxGeometry(0.055, 0.38, 0.055), -strutOffset, 1.45, strutOffset);
  addPart(new THREE.BoxGeometry(0.055, 0.38, 0.055), strutOffset, 1.45, strutOffset);
  addPart(new THREE.ConeGeometry(0.46, 0.28, 4), 0, 1.76, 0);
  addPart(new THREE.SphereGeometry(0.075, 6, 5), 0, 1.94, 0);

  return mergeNormalizedGeometries(entries);
}

function buildCampfireRingGeometry(): THREE.BufferGeometry {
  const entries: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
  const stoneCount = 7;
  for (let i = 0; i < stoneCount; i++) {
    const a = (i / stoneCount) * Math.PI * 2;
    const r = 0.56 + (i % 2) * 0.05;
    const stone = new THREE.DodecahedronGeometry(0.17 + (i % 3) * 0.025, 0);
    const mat = new THREE.Matrix4();
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.15 * i, a, 0.12 * i));
    mat.compose(
      new THREE.Vector3(Math.cos(a) * r, 0.11, Math.sin(a) * r),
      q,
      new THREE.Vector3(1.15, 0.72, 0.95)
    );
    entries.push({ geometry: stone, matrix: mat });
  }
  // Three crossed hearth logs centered inside the stone ring
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI + 0.3;
    const log = new THREE.CylinderGeometry(0.055, 0.068, 0.84, 5);
    const mat = new THREE.Matrix4();
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.PI * 0.42, a, 0.22));
    mat.compose(new THREE.Vector3(0, 0.14 + i * 0.02, 0), q, new THREE.Vector3(1, 1, 1));
    entries.push({ geometry: log, matrix: mat });
  }
  return mergeNormalizedGeometries(entries);
}

const OPEN_WORLD_WATER_VERT = /* glsl */ `
  attribute float aWaterDepth;

  varying vec3 vWorldPos;
  varying float vWaterDepth;
  varying float vViewDist;

  void main() {
    vWaterDepth = aWaterDepth;
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;
    vViewDist = length(cameraPosition - worldPos.xyz);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const OPEN_WORLD_WATER_FRAG = /* glsl */ `
  precision highp float;

  uniform float uTime;
  uniform vec3 uFogColor;
  uniform float uFogDensity;
  uniform sampler2D uWaterAtlas;
  uniform float uWaterGlyphCount;
  uniform vec4 uRipples[8]; // x, z, startTime, strength
  uniform vec3 uPlayerPos;
  uniform vec2 uPlayerFacing;
  uniform float uPlayerSpeed;
  uniform float uPlayerGlow;
  uniform float uWindStrength;
  uniform float uDayFactor;
  uniform float uRainIntensity;
  uniform vec3 uSunDir;
  uniform vec3 uMoonDir;
  uniform vec3 uSkyTopColor;
  uniform vec3 uSkyHorizonColor;

  varying vec3 vWorldPos;
  varying float vWaterDepth;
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

  float evalRainRing(vec2 xz, float scale, float speed, float seed) {
    vec2 gv = xz * scale;
    vec2 cell = floor(gv);
    vec2 local = fract(gv);
    vec2 rnd = hash22(cell + seed);
    float life = fract(uTime * speed + rnd.x * 6.91 + rnd.y * 2.83);
    vec2 center = vec2(0.24) + rnd * 0.52;
    float d = length(local - center);
    float radius = life * 0.42;
    float width = 0.022 + life * 0.012;
    float diff = d - radius;
    float wave = exp(-(diff * diff) / (width * width));
    float isRingActive = step(0.46, hash21(cell + seed * 1.7));
    return wave * smoothstep(0.0, 0.08, life) * pow(1.0 - life, 1.75) * isRingActive;
  }

  float sampleWaterGlyph(float glyphIdx, vec2 localUv) {
    vec2 safeUv = mix(vec2(0.08), vec2(0.92), localUv);
    float clampedIdx = floor(clamp(glyphIdx, 0.0, max(uWaterGlyphCount - 1.0, 0.0)));
    float u = (clampedIdx + safeUv.x) / max(uWaterGlyphCount, 1.0);
    float raw = texture2D(uWaterAtlas, vec2(u, safeUv.y)).r;
    return smoothstep(0.28, 0.62, raw);
  }

  void main() {
    // Discard water pixels strictly under dry banks so shallow foam hugs true shoreline contour
    if (vWaterDepth < -0.06) discard;

    // 1. Strict Monospace Character Grid Quantization over Depth-Graded Obsidian Mirror
    vec2 cellScale = vec2(7.6, 5.1);
    vec2 charGrid = vWorldPos.xz * cellScale;
    vec2 cellId = floor(charGrid);
    vec2 cellUv = fract(charGrid);
    vec2 cellWorldXZ = (cellId + 0.5) / cellScale;

    float windFlow = clamp(0.6 + uWindStrength * 0.45, 0.4, 2.0);
    float w1 = vnoise(cellWorldXZ * 0.52 + vec2(uTime * 0.24 * windFlow, uTime * 0.18 * windFlow));
    float w2 = vnoise(cellWorldXZ * 1.25 - vec2(uTime * 0.18 * windFlow, -uTime * 0.26));

    // Economical depth tinting + Fresnel sky sheen (no planar Reflector cost on rivers/deltas/ocean)
    float depthT = smoothstep(0.02, 1.85, max(0.0, vWaterDepth));
    vec3 viewDir = normalize(cameraPosition - vWorldPos);
    float fresnel = pow(1.0 - clamp(viewDir.y, 0.0, 1.0), 2.6);
    vec3 shallowCol = vec3(0.04, 0.09, 0.11);
    vec3 deepCol = vec3(0.008, 0.022, 0.045);
    vec3 waterCol = mix(shallowCol, deepCol, depthT);

    vec3 approxSky = mix(uSkyHorizonColor, uSkyTopColor, 0.45);
    waterCol += approxSky * (0.14 + 0.30 * fresnel);

    // Subtle directional current & surface swell ASCII glyphs (':', '-', '=', '~')
    float flowWave = 0.5 + 0.5 * sin(cellId.x * 0.45 + cellId.y * 0.9 - uTime * (1.8 + windFlow * 0.7) + w1 * 4.5);
    float currentVis = smoothstep(0.62, 0.94, flowWave) * (0.18 + 0.24 * w2 + 0.16 * fresnel);
    if (currentVis > 0.08) {
      float curIdx = currentVis > 0.36 ? 3.0 : currentVis > 0.22 ? 2.0 : 1.0;
      float curMask = sampleWaterGlyph(curIdx, cellUv);
      vec3 curTint = mix(vec3(0.14, 0.30, 0.40), vec3(0.32, 0.56, 0.72), fresnel);
      waterCol = mix(waterCol, curTint, curMask * currentVis * 0.72);
    }

    // Approximate specular celestial shimmer (Sun during day, Moon at night)
    vec3 activeLightDir = normalize(uDayFactor > 0.35 ? uSunDir : uMoonDir);
    vec3 halfVec = normalize(activeLightDir + viewDir);
    float specWave = pow(max(dot(normalize(vec3((w1 - 0.5) * 0.16, 1.0, (w2 - 0.5) * 0.16)), halfVec), 0.0), 42.0);
    if (specWave > 0.14) {
      float sGlyph = sampleWaterGlyph(specWave > 0.55 ? 9.0 : 4.0, cellUv);
      vec3 sTint = uDayFactor > 0.35 ? vec3(1.0, 0.88, 0.58) : vec3(0.76, 0.90, 1.0);
      waterCol += sTint * sGlyph * specWave * 0.58;
    }

    // 1b. Inverted Vertical Character Reflection Directly Below Protagonist (H G X a e o + = - :)
    if (uPlayerPos.y > -50.0) {
      float footClearance = max(0.0, uPlayerPos.y - vWorldPos.y);
      float heightFade = 1.0 - smoothstep(0.55, 2.35, footClearance);
      if (heightFade > 0.01) {
        vec2 camDir = normalize(cameraPosition.xz - uPlayerPos.xz + vec2(0.0001, 0.0));
        vec2 sideDir = vec2(-camDir.y, camDir.x);
        vec2 delta = cellWorldXZ - uPlayerPos.xz;
        float along = dot(delta, camDir) - footClearance * 0.42;
        if (along >= -0.08 && along <= 2.45) {
          float bodyT = clamp(along / 2.30, 0.0, 1.0);
          float waveFreq = 3.6 + min(uPlayerSpeed, 9.0) * 0.34;
          float shimmer = sin(cellId.y * 1.48 - uTime * waveFreq + bodyT * 4.5) * (0.055 + 0.075 * bodyT);
          float side = dot(delta, sideDir) + shimmer;

          float coatW = mix(0.46, 0.28, smoothstep(0.0, 0.48, bodyT)) * (1.0 - smoothstep(0.68, 0.80, bodyT));
          float torsoW = smoothstep(0.40, 0.56, bodyT) * (1.0 - smoothstep(0.72, 0.80, bodyT)) * 0.31;
          float neckW = exp(-pow((bodyT - 0.79) / 0.045, 2.0)) * 0.14;
          float hatW = exp(-pow((bodyT - 0.89) / 0.058, 2.0)) * 0.58;
          float silHalfW = max(max(coatW, torsoW), max(neckW, hatW));

          float slitMask = (1.0 - smoothstep(0.0, 0.24, bodyT)) * (1.0 - smoothstep(0.02, 0.085, abs(side))) * min(1.0, uPlayerSpeed * 0.25);
          float coreProfile = (1.0 - smoothstep(silHalfW * 0.52, silHalfW * 1.04, abs(side))) * (1.0 - slitMask * 0.55);
          float endFade = smoothstep(-0.08, 0.12, along) * (1.0 - smoothstep(1.92, 2.45, along));
          float rowBand = 0.72 + 0.28 * sin(cellId.y * 2.15 - uTime * 2.8);
          float centerWeight = 0.62 + 0.38 * (1.0 - abs(side) / max(silHalfW, 0.02));
          float reflEnergy = coreProfile * endFade * heightFade * centerWeight * rowBand;

          if (reflEnergy > 0.07) {
            float glyphT = clamp(0.24 + reflEnergy * (0.64 + 0.16 * centerWeight), 0.0, 0.99);
            float reflIdx = 1.0 + floor(glyphT * 10.99);
            float reflMask = sampleWaterGlyph(reflIdx, cellUv);

            float obiBand = exp(-pow((bodyT - 0.46) / 0.055, 2.0));
            float hatRimBand = exp(-pow((bodyT - 0.89) / 0.042, 2.0)) * smoothstep(0.28, 0.56, abs(side));
            float bladeSide = smoothstep(0.14, 0.44, side) * smoothstep(0.24, 0.78, bodyT) * uPlayerGlow;
            float goldAcc = clamp(obiBand * 0.82 + hatRimBand * 0.90 + bladeSide * 0.75, 0.0, 0.92);
            vec3 coatCol = mix(vec3(0.76, 0.86, 0.96), vec3(0.95, 0.98, 1.0), centerWeight);
            vec3 warmCol = mix(vec3(1.0, 0.82, 0.42), vec3(1.0, 0.62, 0.22), bladeSide);
            vec3 reflInk = mix(coatCol, warmCol, goldAcc);
            waterCol = mix(waterCol, reflInk * clamp(0.38 + reflEnergy * 0.68, 0.0, 1.0), reflMask);
          }
        }
      }
    }

    // 2. Reactive Concentric Footstep/Wade ASCII Ripples (uRipples[8], 1.65s)
    float footRippleEnergy = 0.0;
    for (int i = 0; i < 8; i++) {
      vec4 rp = uRipples[i];
      if (rp.w > 0.01) {
        float age = uTime - rp.z;
        if (age >= 0.0 && age < 1.65) {
          float d = length(cellWorldXZ - rp.xy);
          float waveR = 0.28 + age * 2.55;
          float ringA = exp(-pow((d - waveR) / 0.115, 2.0));
          float ringB = exp(-pow((d - max(0.10, waveR - 0.52)) / 0.105, 2.0)) * 0.72 * smoothstep(0.14, 0.32, age);
          float ringC = exp(-pow((d - max(0.08, waveR - 0.98)) / 0.095, 2.0)) * 0.48 * smoothstep(0.32, 0.54, age);
          float fade = smoothstep(0.0, 0.035, age) * pow(max(1.0 - age / 1.65, 0.0), 1.18) * rp.w;
          footRippleEnergy += (ringA + ringB + ringC) * fade;
        }
      }
    }

    float rA = evalRainRing(cellWorldXZ, 0.34, 0.44, 3.1);
    float rB = evalRainRing(cellWorldXZ + vec2(4.2, -3.1), 0.56, 0.56, 17.7);
    float rainBoost = 0.22 + uRainIntensity * 0.78;
    float rainGlint = clamp((rA + rB * 0.75) * smoothstep(0.04, 0.35, vWaterDepth) * rainBoost, 0.0, 1.0);

    float combinedRipples = clamp(footRippleEnergy * 1.45 + rainGlint * 0.36, 0.0, 1.0);
    if (combinedRipples > 0.08) {
      float ripStep = floor(clamp(combinedRipples, 0.0, 0.99) * 5.0);
      float ripIdx = ripStep < 0.5 ? 1.0 : ripStep < 1.5 ? 2.0 : ripStep < 2.5 ? 3.0 : ripStep < 3.5 ? 9.0 : 10.0;
      float glyphMask = sampleWaterGlyph(ripIdx, cellUv);
      vec3 rippleInk = mix(vec3(0.76, 0.86, 0.96), vec3(0.94, 0.98, 1.0), combinedRipples);
      waterCol = mix(waterCol, rippleInk * (0.48 + combinedRipples * 0.62), glyphMask);
    }

    // 3. Narrow glyph-only shoreline edge where water meets terrain bank
    float shoreNoise = (w2 - 0.5) * 0.06;
    float shoreBand = (1.0 - smoothstep(0.0, 0.16, vWaterDepth + shoreNoise)) * smoothstep(-0.04, 0.02, vWaterDepth);
    float shoreWave = 0.5 + 0.5 * sin(vWaterDepth * 30.0 - uTime * 2.2 + w1 * 3.8);
    float foam = shoreBand * smoothstep(0.45, 0.88, shoreWave);
    if (foam > 0.10) {
      float foamGlyph = sampleWaterGlyph(foam > 0.58 ? 2.0 : 1.0, cellUv);
      waterCol = mix(waterCol, vec3(0.32, 0.50, 0.58), foam * foamGlyph * 0.52);
    }

    float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vViewDist * vViewDist);
    vec3 finalCol = mix(waterCol, uFogColor, clamp(fogFactor, 0.0, 0.95));
    gl_FragColor = vec4(finalCol, 1.0);
  }
`;

/**
 * Infinite Open-World Chunk Streaming Manager (48×48 m chunks, amortized max 1 build/frame):
 * - Zero-seam elevated terrain using exact `TerrainHeightfield` finite-difference normals + world UVs
 * - 3D Surface-Space ASCII materials (`terrainDark`, `stonePaver`, `darkTimber`, `roofSlate`, `bark`, `rock`)
 * - Obsidian `#020408` valley water with reactive concentric ASCII ripples & shoreline glyph contours
 * - Batched InstancedMesh lanterns + frustum-culled Layer-2 grass/canopy keeping OpenWorld strictly `< 110 DC`
 * - Strict GPU buffer disposal on chunk unload (zero VRAM leaks).
 */
export class OpenWorldChunkManager {
  public readonly group = new THREE.Group();
  public readonly heightfield: TerrainHeightfield;

  private readonly lightRegistry: SceneLightRegistry;
  private readonly foliageAtlas: GlyphAtlasGenerator;
  private readonly ownsSurfaceBundle: boolean;
  private readonly surfaceBundle: SurfaceAtlasBundle;
  private readonly ownsPbrTextures: boolean;
  private readonly pbrTextures: ProceduralTextureLibrary;
  private readonly activeRadius: number;
  private readonly isSoftwareGl: boolean;
  private readonly onChunkLoadedCb?: (event: ChunkLifecycleEvent) => void;
  private readonly onChunkUnloadedCb?: (chunkKey: string) => void;

  private readonly chunks = new Map<string, LoadedChunk>();
  private readonly discoveredProperties = new Map<string, PropertyMetadata>();
  private readonly pendingBuildQueue: Array<{ cx: number; cz: number; key: string }> = [];
  private readonly pendingKeys = new Set<string>();

  // Shared 3D Surface ASCII & shader materials across all chunks
  private readonly terrainMaterial: AsciiSurfaceMaterial;
  private readonly waterMaterial: THREE.ShaderMaterial;
  private readonly stoneMaterial: AsciiSurfaceMaterial;
  private readonly timberMaterial: AsciiSurfaceMaterial;
  private readonly roofSlateMaterial: AsciiSurfaceMaterial;
  private readonly emissiveFx: EmissiveFxBuilder;
  private readonly emissiveWarmMaterial: THREE.ShaderMaterial;
  private readonly lanternLitMaterial: THREE.MeshStandardMaterial;
  private readonly lanternUnlitMaterial: THREE.MeshStandardMaterial;
  private readonly bellBronzeMaterial: THREE.MeshStandardMaterial;
  private readonly barkMaterial: AsciiSurfaceMaterial;
  private readonly rockMaterial: AsciiSurfaceMaterial;
  private readonly reedShrubMaterial: THREE.ShaderMaterial;
  private readonly cinematicProps: CinematicPropsSystem;
  private readonly imperialCity: ImperialCityGenerator;
  private readonly pooledFountains: FountainSpec[] = [];
  private readonly pooledBraziers: BrazierSpec[] = [];
  private readonly pooledBanners: BannerSpec[] = [];

  // Shared instanced & interactive base geometries
  private readonly trunkGeo: THREE.CylinderGeometry;
  private readonly rockGeo: THREE.DodecahedronGeometry;
  private readonly lanternCoreGeo: THREE.BoxGeometry;
  private readonly gateDoorGeo: THREE.BoxGeometry;
  private readonly bellBodyGeo: THREE.CylinderGeometry;
  private readonly reedShrubGeo: THREE.BufferGeometry;
  private readonly steppingStoneGeo: THREE.BufferGeometry;
  private readonly roadLanternFrameGeo: THREE.BufferGeometry;
  private readonly campfireRingGeo: THREE.BufferGeometry;

  private readonly rippleSlots: WaterRippleSlot[] = Array.from({ length: 8 }, () => ({
    x: 0,
    z: 0,
    startTime: -100,
    strength: 0,
  }));
  private readonly rippleUniformVecs: THREE.Vector4[];
  private readonly terrainSampleScratch = createTerrainSample();
  private readonly nearestWaterScratch = { dist: 0, x: 0, z: 0 };
  private readonly lanternSlotPool: Array<{ x: number; y: number; z: number; distSq: number }> = [];
  private readonly minimapGrid = new Uint8Array(MINIMAP_GRID_SIZE * MINIMAP_GRID_SIZE);
  private readonly minimapStructuresPool: MinimapStructureMarker[] = [];
  private readonly minimapStructuresOut: MinimapStructureMarker[] = [];
  private readonly minimapLandmarksPool: MinimapLandmarkMarker[] = [];
  private readonly minimapLandmarksOut: MinimapLandmarkMarker[] = [];
  private readonly minimapSnapshotScratch: {
    gridSize: number;
    radius: number;
    centerX: number;
    centerZ: number;
    grid: Uint8Array;
    structures: MinimapStructureMarker[];
    landmarks: MinimapLandmarkMarker[];
  };
  private lastShojiFogHex = -1;
  private lastShojiFogDensity = -1;
  private nextRippleIdx = 0;
  private lastRippleTime = -10;

  private markedLandmark: { x: number; z: number } | null = null;
  private lastCenterCx = Number.NaN;
  private lastCenterCz = Number.NaN;
  private wireframeEnabled = false;
  private windIntensity = 1.0;
  private disposed = false;

  constructor(options: OpenWorldChunkManagerOptions) {
    this.heightfield = options.heightfield;
    this.lightRegistry = options.lightRegistry;
    this.foliageAtlas = options.foliageAtlas;
    const maxAniso = options.maxAnisotropy ?? 4;
    this.ownsSurfaceBundle = !options.surfaceBundle;
    this.surfaceBundle =
      options.surfaceBundle ?? GlyphAtlasGenerator.createSurfaceAtlasBundle(maxAniso);
    this.ownsPbrTextures = !options.pbrTextures;
    this.pbrTextures =
      options.pbrTextures ??
      new ProceduralTextureLibrary({ maxAnisotropy: maxAniso, size: 512 });
    this.activeRadius = clampOpenWorldActiveRadius(options.activeRadius);
    this.isSoftwareGl = options.isSoftwareGl ?? false;
    this.onChunkLoadedCb = options.onChunkLoaded;
    this.onChunkUnloadedCb = options.onChunkUnloaded;

    this.minimapSnapshotScratch = {
      gridSize: MINIMAP_GRID_SIZE,
      radius: 64,
      centerX: 0,
      centerZ: 0,
      grid: this.minimapGrid,
      structures: this.minimapStructuresOut,
      landmarks: this.minimapLandmarksOut,
    };

    const stoneAtlas = this.surfaceBundle.stoneAtlas;

    this.terrainMaterial = new AsciiSurfaceMaterial({
      atlas: stoneAtlas,
      lightRegistry: this.lightRegistry,
      preset: 'terrainDark',
      vertexColors: true,
      pbrSet: this.pbrTextures.terrainSoilMossRock,
      normalScale: 1.02,
      triplanarScale: 6.2,
    });

    this.waterMaterial = new THREE.ShaderMaterial({
      vertexShader: OPEN_WORLD_WATER_VERT,
      fragmentShader: OPEN_WORLD_WATER_FRAG,
      toneMapped: false,
      uniforms: {
        uTime: { value: 0 },
        uFogColor: { value: this.lightRegistry.fogColor.clone() },
        uFogDensity: { value: this.lightRegistry.fogDensity },
        uWaterAtlas: { value: this.surfaceBundle.waterAtlas.screenTexture },
        uWaterGlyphCount: { value: SURFACE_WATER_RAMP.length },
        uRipples: {
          value: Array.from({ length: 8 }, () => new THREE.Vector4(0, 0, -100, 0)),
        },
        uPlayerPos: { value: new THREE.Vector3(0, -100, 0) },
        uPlayerFacing: { value: new THREE.Vector2(0, 1) },
        uPlayerSpeed: { value: 0 },
        uPlayerGlow: { value: 0 },
        uWindStrength: { value: 1.0 },
        uDayFactor: { value: 0.0 },
        uRainIntensity: { value: 0.0 },
        uSunDir: { value: new THREE.Vector3(0.45, 0.65, -0.55).normalize() },
        uMoonDir: { value: new THREE.Vector3(-0.4, 0.68, 0.42).normalize() },
        uSkyTopColor: { value: new THREE.Color(0x040914) },
        uSkyHorizonColor: { value: new THREE.Color(0x0d1b2c) },
      },
    });
    this.rippleUniformVecs = this.waterMaterial.uniforms.uRipples.value as THREE.Vector4[];

    this.stoneMaterial = new AsciiSurfaceMaterial({
      atlas: stoneAtlas,
      lightRegistry: this.lightRegistry,
      preset: 'wetFlagstone',
      mappingMode: 'triplanar',
      triplanarScale: 4.8,
      lumScale: 0.39,
      wetSpecularity: 0.94,
      wetPuddleReflect: 1.05,
      pbrSet: this.pbrTextures.wetFlagstone,
      normalScale: 1.08,
    });

    this.timberMaterial = new AsciiSurfaceMaterial({
      atlas: stoneAtlas,
      lightRegistry: this.lightRegistry,
      preset: 'darkTimber',
      pbrSet: this.pbrTextures.darkTimber,
      normalScale: 0.95,
    });

    this.roofSlateMaterial = new AsciiSurfaceMaterial({
      atlas: stoneAtlas,
      lightRegistry: this.lightRegistry,
      preset: 'roofSlate',
      mappingMode: 'uv',
      tileScale: [3.4, 3.2],
      lumScale: 0.46,
      wetSpecularity: 0.62,
      side: THREE.DoubleSide,
      pbrSet: this.pbrTextures.roofTiles,
      normalScale: 1.08,
    });

    // Backlit gradient kumiko-latticed shoji windows (identical to TestScene pagoda)
    this.emissiveFx = new EmissiveFxBuilder(this.lightRegistry);
    this.emissiveWarmMaterial = this.emissiveFx.createShojiMaterial(
      3,
      4,
      this.lightRegistry.fogColor.getHex(),
      this.lightRegistry.fogDensity
    );

    this.lanternLitMaterial = new THREE.MeshStandardMaterial({
      color: 0xffd288,
      emissive: 0xff9a38,
      emissiveIntensity: 2.25,
      roughness: 0.35,
      metalness: 0.0,
    });

    this.lanternUnlitMaterial = new THREE.MeshStandardMaterial({
      color: 0x333c48,
      roughness: 0.85,
      metalness: 0.1,
    });

    this.bellBronzeMaterial = new THREE.MeshStandardMaterial({
      color: 0xc29a58,
      emissive: 0x38240c,
      emissiveIntensity: 0.55,
      roughness: 0.38,
      metalness: 0.55,
    });

    this.barkMaterial = new AsciiSurfaceMaterial({
      atlas: this.surfaceBundle.barkAtlas,
      lightRegistry: this.lightRegistry,
      preset: 'barkAscii',
      pbrSet: this.pbrTextures.bark,
      normalScale: 1.08,
      mappingMode: 'uv',
      tileScale: [8, 6],
    });

    this.rockMaterial = new AsciiSurfaceMaterial({
      atlas: stoneAtlas,
      lightRegistry: this.lightRegistry,
      preset: 'stonePaver',
      baseColor: 0x7b8ea0,
      lumScale: 0.42,
      wetSpecularity: 0.56,
      pbrSet: this.pbrTextures.wetCobbleStone,
      normalScale: 0.95,
    });

    this.reedShrubMaterial = new THREE.ShaderMaterial({
      vertexShader: REED_SHRUB_VERT,
      fragmentShader: REED_SHRUB_FRAG,
      side: THREE.DoubleSide,
      toneMapped: false,
      uniforms: {
        uTime: { value: 0 },
        uWindStrength: { value: 1.0 },
        uFoliageAtlas: { value: this.foliageAtlas.screenTexture },
        uGlyphCols: { value: this.foliageAtlas.glyphCount },
        uFogColor: { value: this.lightRegistry.fogColor.clone() },
        uFogDensity: { value: this.lightRegistry.fogDensity },
      },
    });

    this.trunkGeo = new THREE.CylinderGeometry(0.14, 0.28, 4.4, 6);
    this.trunkGeo.translate(0, 2.2, 0);

    this.rockGeo = new THREE.DodecahedronGeometry(0.85, 0);
    this.lanternCoreGeo = new THREE.BoxGeometry(0.32, 0.38, 0.32);
    this.gateDoorGeo = new THREE.BoxGeometry(1.78, 1.32, 0.14);
    this.bellBodyGeo = new THREE.CylinderGeometry(0.24, 0.42, 0.86, 10);
    this.reedShrubGeo = buildCrossedReedShrubGeometry();
    this.steppingStoneGeo = buildSteppingStoneGeometry();
    this.roadLanternFrameGeo = buildRoadLanternFrameGeometry();
    this.campfireRingGeo = buildCampfireRingGeometry();

    // Single shared pooled prop renderer across ALL loaded chunks (<= 5 DCs world-wide!)
    this.cinematicProps = new CinematicPropsSystem({
      lightRegistry: this.lightRegistry,
      stoneAtlas: this.surfaceBundle.stoneAtlas,
      flameAtlas: this.surfaceBundle.flameAtlas,
      waterAtlas: this.surfaceBundle.waterAtlas,
      stonePbr: this.pbrTextures.wetFlagstone,
      maxFountains: 12,
      maxBraziers: 36,
      maxBanners: 36,
      maxBrazierLights: 0,
    });
    this.group.add(this.cinematicProps.group);

    this.imperialCity = new ImperialCityGenerator({
      planner: this.heightfield.cityDistricts,
      roadNetwork: this.heightfield.cityRoads,
      lightRegistry: this.lightRegistry,
      surfaceBundle: this.surfaceBundle,
      pbrTextures: this.pbrTextures,
      isSoftwareGl: this.isSoftwareGl,
    });
  }

  private rebuildCinematicProps(): void {
    this.pooledFountains.length = 0;
    this.pooledBraziers.length = 0;
    this.pooledBanners.length = 0;
    for (const chunk of this.chunks.values()) {
      for (let i = 0; i < chunk.fountains.length; i++) this.pooledFountains.push(chunk.fountains[i]);
      for (let i = 0; i < chunk.braziers.length; i++) this.pooledBraziers.push(chunk.braziers[i]);
      for (let i = 0; i < chunk.banners.length; i++) this.pooledBanners.push(chunk.banners[i]);
    }
    this.cinematicProps.setProps(this.pooledFountains, this.pooledBraziers, this.pooledBanners);
  }

  /**
   * Synchronously builds the initial valid neighborhood around spawn (clamped to `[-48, 47]`)
   * so Frame 1 is complete without ever requesting chunks outside the finite continent.
   */
  public warmInitialChunks(worldX: number, worldZ: number): void {
    const cx = worldToChunkIndex(worldX);
    const cz = worldToChunkIndex(worldZ);
    this.lastCenterCx = cx;
    this.lastCenterCz = cz;

    const validWindow = collectBoundedChunkCoords(cx, cz, this.activeRadius);
    for (let i = 0; i < validWindow.length; i++) {
      const item = validWindow[i];
      if (!this.chunks.has(item.key)) {
        this.buildAndAttachChunk(item.cx, item.cz, item.key);
      }
    }
  }

  /**
   * Updates chunk streaming (amortized max 1 chunk build per frame), animated water,
   * foliage wind, and player grass deflection.
   */
  public update(
    dt: number,
    elapsedTime: number,
    playerX: number,
    playerY: number,
    playerZ: number,
    playerVx = 0,
    playerVz = 0
  ): void {
    if (this.disposed) return;

    this.waterMaterial.uniforms.uTime.value = elapsedTime;
    (this.waterMaterial.uniforms.uFogColor.value as THREE.Color).copy(this.lightRegistry.fogColor);
    this.waterMaterial.uniforms.uFogDensity.value = this.lightRegistry.fogDensity;
    this.reedShrubMaterial.uniforms.uTime.value = elapsedTime;
    (this.reedShrubMaterial.uniforms.uFogColor.value as THREE.Color).copy(
      this.lightRegistry.fogColor
    );
    this.reedShrubMaterial.uniforms.uFogDensity.value = this.lightRegistry.fogDensity;
    this.emissiveFx.update(dt, elapsedTime);
    const fogHex = this.lightRegistry.fogColor.getHex();
    const fogDensity = this.lightRegistry.fogDensity;
    if (fogHex !== this.lastShojiFogHex || Math.abs(fogDensity - this.lastShojiFogDensity) > 1e-6) {
      this.lastShojiFogHex = fogHex;
      this.lastShojiFogDensity = fogDensity;
      this.emissiveFx.setShojiFog(fogHex, fogDensity);
    }
    this.cinematicProps.update(dt, elapsedTime);

    const cx = worldToChunkIndex(playerX);
    const cz = worldToChunkIndex(playerZ);

    if (cx !== this.lastCenterCx || cz !== this.lastCenterCz) {
      this.lastCenterCx = cx;
      this.lastCenterCz = cz;
      this.reconcileChunkGrid(cx, cz);
    }

    // Amortized streaming: discard any invalid/out-of-bounds/stale queue entries cleanly
    // and build at most 1 valid in-bounds chunk per frame to guarantee 60 FPS smoothness
    let builtThisFrame = false;
    while (this.pendingBuildQueue.length > 0 && !builtThisFrame) {
      const next = this.pendingBuildQueue.shift();
      if (!next) break;
      this.pendingKeys.delete(next.key);
      if (
        !isInsideChunkBounds(next.cx, next.cz) ||
        Math.abs(next.cx - cx) > this.activeRadius ||
        Math.abs(next.cz - cz) > this.activeRadius ||
        this.chunks.has(next.key)
      ) {
        continue;
      }
      this.buildAndAttachChunk(next.cx, next.cz, next.key);
      builtThisFrame = true;
    }

    // Update Layer-2 foliage wind, animated property gates & swinging shrine bells
    for (const chunk of this.chunks.values()) {
      if (chunk.grassField) {
        chunk.grassField.setPlayerPosition(playerX, playerY, playerZ);
        chunk.grassField.setPlayerVelocity(playerVx, playerVz);
        chunk.grassField.update(dt, elapsedTime);
      }
      if (chunk.canopyCloud) {
        chunk.canopyCloud.update(dt, elapsedTime);
      }
      if (chunk.gate) {
        const target = chunk.gate.isOpen ? 1.0 : 0.0;
        if (Math.abs(chunk.gate.openProgress - target) > 0.002) {
          chunk.gate.openProgress += (target - chunk.gate.openProgress) * Math.min(1, dt * 6.5);
          const angle = chunk.gate.openProgress * 1.38;
          chunk.gate.leftPivot.rotation.y = -angle;
          chunk.gate.rightPivot.rotation.y = angle;
        }
      }
      if (chunk.bell && chunk.bell.swingAmplitude > 0.002) {
        chunk.bell.swingPhase += dt * 7.2;
        chunk.bell.swingAmplitude *= Math.exp(-dt * 1.15);
        chunk.bell.pivot.rotation.z = Math.sin(chunk.bell.swingPhase) * chunk.bell.swingAmplitude;
        if (chunk.bell.swingAmplitude <= 0.002) {
          chunk.bell.swingAmplitude = 0;
          chunk.bell.pivot.rotation.z = 0;
        }
      }
    }
  }

  private reconcileChunkGrid(centerCx: number, centerCz: number): void {
    // Unload chunks strictly beyond activeRadius or outside valid finite-world bounds [-48, 47]
    let unloadedAny = false;
    for (const [key, chunk] of this.chunks.entries()) {
      if (
        !isInsideChunkBounds(chunk.chunkX, chunk.chunkZ) ||
        Math.abs(chunk.chunkX - centerCx) > this.activeRadius ||
        Math.abs(chunk.chunkZ - centerCz) > this.activeRadius
      ) {
        this.unloadChunk(chunk);
        this.chunks.delete(key);
        unloadedAny = true;
      }
    }
    if (unloadedAny) {
      this.rebuildCinematicProps();
    }

    // Prune stale or out-of-bounds entries from pendingBuildQueue
    if (this.pendingBuildQueue.length > 0) {
      let writeIdx = 0;
      for (let i = 0; i < this.pendingBuildQueue.length; i++) {
        const entry = this.pendingBuildQueue[i];
        const stillValid =
          isInsideChunkBounds(entry.cx, entry.cz) &&
          Math.abs(entry.cx - centerCx) <= this.activeRadius &&
          Math.abs(entry.cz - centerCz) <= this.activeRadius &&
          !this.chunks.has(entry.key);
        if (stillValid) {
          this.pendingBuildQueue[writeIdx++] = entry;
        } else {
          this.pendingKeys.delete(entry.key);
        }
      }
      this.pendingBuildQueue.length = writeIdx;
    }

    // Enqueue missing valid in-bounds chunks sorted nearest-first around the player
    const validWindow = collectBoundedChunkCoords(centerCx, centerCz, this.activeRadius);
    for (let i = 0; i < validWindow.length; i++) {
      const item = validWindow[i];
      if (!this.chunks.has(item.key) && !this.pendingKeys.has(item.key)) {
        this.pendingKeys.add(item.key);
        this.pendingBuildQueue.push({ cx: item.cx, cz: item.cz, key: item.key });
      }
    }
  }

  private syncChunkLanternInstances(chunk: LoadedChunk): void {
    const litMesh = chunk.litLanternInstanced;
    const unlitMesh = chunk.unlitLanternInstanced;
    if (!litMesh || !unlitMesh) return;

    let litCount = 0;
    let unlitCount = 0;
    for (let i = 0; i < chunk.lanterns.length; i++) {
      const spec = chunk.lanterns[i].spec;
      _dummy.position.set(spec.x, spec.y, spec.z);
      _dummy.rotation.set(0, 0, 0);
      _dummy.scale.set(1, 1, 1);
      _dummy.updateMatrix();
      if (spec.lit) {
        litMesh.setMatrixAt(litCount++, _dummy.matrix);
      } else {
        unlitMesh.setMatrixAt(unlitCount++, _dummy.matrix);
      }
    }
    litMesh.count = litCount;
    litMesh.visible = litCount > 0;
    if (litCount > 0) litMesh.instanceMatrix.needsUpdate = true;

    unlitMesh.count = unlitCount;
    unlitMesh.visible = unlitCount > 0;
    if (unlitCount > 0) unlitMesh.instanceMatrix.needsUpdate = true;
  }

  private buildAndAttachChunk(chunkX: number, chunkZ: number, key: string): void {
    if (!isInsideChunkBounds(chunkX, chunkZ) || this.chunks.has(key)) {
      return;
    }
    const chunkGroup = new THREE.Group();
    const disposableGeometries: THREE.BufferGeometry[] = [];
    const instancedMeshes: THREE.InstancedMesh[] = [];
    const obstacles: CylinderObstacle[] = [];
    const shadowCasters: FakeShadowCaster[] = [];
    const lanterns: InteractiveLanternHandle[] = [];
    let gate: InteractiveGateHandle | null = null;
    let bell: InteractiveBellHandle | null = null;

    const size = OPEN_WORLD_CHUNK_SIZE;
    const minX = chunkX * size;
    const minZ = chunkZ * size;
    const maxX = minX + size;
    const maxZ = minZ + size;
    const centerX = minX + size * 0.5;
    const centerZ = minZ + size * 0.5;

    const centerSample = this.heightfield.sampleTerrain(centerX, centerZ);

    // 1. Zero-Seam Elevated PBR Terrain Mesh (24×24 subdivisions -> exact analytical world-space normals & UVs!)
    const segs = 24;
    const terrainGeo = new THREE.PlaneGeometry(size, size, segs, segs);
    terrainGeo.rotateX(-Math.PI * 0.5);
    terrainGeo.translate(centerX, 0, centerZ);

    const posAttr = terrainGeo.attributes.position as THREE.BufferAttribute;
    const normAttr = terrainGeo.attributes.normal as THREE.BufferAttribute;
    const uvAttr = terrainGeo.attributes.uv as THREE.BufferAttribute;
    const colorArray = new Float32Array(posAttr.count * 3);
    let hasWater = false;

    for (let i = 0; i < posAttr.count; i++) {
      const vx = posAttr.getX(i);
      const vz = posAttr.getZ(i);
      const sample = this.heightfield.sampleTerrainInto(vx, vz, _sampleScratch);
      this.heightfield.sampleBiomeWeightsInto(vx, vz, _weightsScratch);

      posAttr.setY(i, sample.height);
      normAttr.setXYZ(i, sample.normal.x, sample.normal.y, sample.normal.z);
      uvAttr.setXY(i, vx * 0.14, vz * 0.14);

      if (sample.height < OPEN_WORLD_WATER_LEVEL) hasWater = true;

      // Smooth continuous biome albedo blending across ALL 8 canonical continent biomes
      let r = 0;
      let g = 0;
      let b = 0;
      let rockR = 0;
      let rockG = 0;
      let rockB = 0;
      let accentR = 0;
      let accentG = 0;
      let accentB = 0;
      for (let bi = 0; bi < ALL_BIOME_IDS.length; bi++) {
        const bId = ALL_BIOME_IDS[bi];
        const w = _weightsScratch[bId];
        if (w <= 0.0005) continue;
        const bDef = BIOME_DEFINITIONS[bId];
        r += bDef.groundColor[0] * w;
        g += bDef.groundColor[1] * w;
        b += bDef.groundColor[2] * w;
        rockR += bDef.slopeRockColor[0] * w;
        rockG += bDef.slopeRockColor[1] * w;
        rockB += bDef.slopeRockColor[2] * w;
        accentR += bDef.surfaceAccentColor[0] * w;
        accentG += bDef.surfaceAccentColor[1] * w;
        accentB += bDef.surfaceAccentColor[2] * w;
      }
      r *= 1.15;
      g *= 1.15;
      b *= 1.15;
      rockR *= 1.2;
      rockG *= 1.2;
      rockB *= 1.2;

      const wCliffs = _weightsScratch.highland_cliffs + _weightsScratch.snowy_highlands * 0.35;
      const wSnow = _weightsScratch.snowy_highlands;
      const wForest = _weightsScratch.shadow_forest;
      const wSavanna = _weightsScratch.savanna;
      const wDesert = _weightsScratch.desert;
      const wWetlands = _weightsScratch.misty_wetlands;
      const wBeach = _weightsScratch.coastal_beach;
      const capReserve = getCityReservationWeight(vx, vz);
      const isCoreCapital =
        capReserve > 0.25 && this.heightfield.cityDistricts.isInsideCity(vx, vz, -6);

      if (sample.isWater) {
        const depthT = Math.min(1, sample.waterDepth / 1.4);
        r = 0.14 + (0.04 - 0.14) * depthT;
        g = 0.20 + (0.10 - 0.20) * depthT;
        b = 0.24 + (0.17 - 0.24) * depthT;
      } else if (sample.padBlend > 0.72) {
        const t = Math.min(1, (sample.padBlend - 0.72) / 0.24);
        r = r + (0.36 - r) * t;
        g = g + (0.41 - g) * t;
        b = b + (0.48 - b) * t;
      } else if (
        isCoreCapital &&
        this.heightfield.cityDistricts.sampleParkWeight(vx, vz) <= 0.35 &&
        !this.heightfield.isCapitalZenPark(vx, vz)
      ) {
        // Kuroji Imperial City urban ground tint beneath asphalt/sidewalks/buildings
        if (sample.roadWeight > 0.55) {
          const asphaltT = Math.min(1, (sample.roadWeight - 0.55) / 0.35) * capReserve;
          r = r + (0.10 - r) * asphaltT;
          g = g + (0.13 - g) * asphaltT;
          b = b + (0.18 - b) * asphaltT;
        } else if (sample.roadWeight > 0.18) {
          const curbT = capReserve * 0.85;
          r = r + (0.28 - r) * curbT;
          g = g + (0.33 - g) * curbT;
          b = b + (0.41 - b) * curbT;
        } else {
          r = r + (0.19 - r) * capReserve * 0.8;
          g = g + (0.23 - g) * capReserve * 0.8;
          b = b + (0.30 - b) * capReserve * 0.8;
        }
      } else {
        // Ecological sub-variant floor tint inside shadow_forest (bosques/bambuzais/clareiras)
        if (wForest > 0.25) {
          const variant = sampleShadowForestVariant(vx, vz, this.heightfield.seed);
          const vMix = Math.min(1, (wForest - 0.25) / 0.5);
          if (variant === 'bamboo_grove') {
            r = r + (0.13 - r) * vMix * 0.55;
            g = g + (0.27 - g) * vMix * 0.55;
            b = b + (0.17 - b) * vMix * 0.55;
          } else if (variant === 'temperate_woodland') {
            r = r + (0.23 - r) * vMix * 0.52;
            g = g + (0.22 - g) * vMix * 0.52;
            b = b + (0.15 - b) * vMix * 0.52;
          } else if (variant === 'sacred_clearing') {
            r = r + (0.19 - r) * vMix * 0.55;
            g = g + (0.31 - g) * vMix * 0.55;
            b = b + (0.22 - b) * vMix * 0.55;
          }
        }
        // Savanna reddish-ochre earth patches
        if (wSavanna > 0.2) {
          const soilPatch = 0.5 + 0.5 * Math.sin(vx * 0.055 + vz * 0.041);
          const savMix = wSavanna * soilPatch * 0.42;
          r = r + (accentR - r) * savMix;
          g = g + (accentG - g) * savMix;
          b = b + (accentB - b) * savMix;
        }
        // Desert sunlit dune crests & cool oasis moisture tint
        if (wDesert > 0.2) {
          const oasis = sampleDesertOasisWeight(vx, vz, this.heightfield.seed);
          if (oasis > 0.08) {
            const oMix = oasis * wDesert * 0.72;
            r = r + (0.18 - r) * oMix;
            g = g + (0.34 - g) * oMix;
            b = b + (0.22 - b) * oMix;
          } else {
            const crest = Math.min(1, Math.max(0, (sample.height - 1.4) * 0.22));
            const dMix = crest * wDesert * 0.55;
            r = r + (accentR - r) * dMix;
            g = g + (accentG - g) * dMix;
            b = b + (accentB - b) * dMix;
          }
        }
        // Accumulated snow on flatter slopes & higher elevations in snowy_highlands
        if (wSnow > 0.12) {
          const flatMask = Math.max(0, 1.0 - Math.max(0, sample.slope - 0.18) / 0.36);
          const altMask = Math.min(1, Math.max(0, (sample.height - 0.2) * 0.26 + 0.45));
          const snowCover = wSnow * flatMask * altMask;
          r = r + (accentR - r) * snowCover * 0.85;
          g = g + (accentG - g) * snowCover * 0.85;
          b = b + (accentB - b) * snowCover * 0.85;
        }
        // Shoreline wet/dry sand & stylized foam edge (strongest in coastal_beach & wetlands)
        const shoreDist = sample.height - OPEN_WORLD_WATER_LEVEL;
        if (shoreDist < 0.85) {
          const shoreT = 1.0 - Math.max(0, shoreDist / 0.85);
          if (shoreDist < 0.14 && wBeach > 0.25) {
            const foamT = (1.0 - Math.max(0, shoreDist / 0.14)) * wBeach * 0.58;
            r = r + (0.72 - r) * foamT;
            g = g + (0.80 - g) * foamT;
            b = b + (0.86 - b) * foamT;
          } else {
            const sandR = 0.20 + wBeach * 0.24 - wWetlands * 0.08;
            const sandG = 0.24 + wBeach * 0.15 - wWetlands * 0.06;
            const sandB = 0.26 + wBeach * 0.01 - wWetlands * 0.05;
            r = r + (sandR - r) * shoreT * 0.68;
            g = g + (sandG - g) * shoreT * 0.68;
            b = b + (sandB - b) * shoreT * 0.68;
          }
        }
        if (sample.roadWeight > 0.25 && shoreDist > 0.16) {
          const roadT = Math.min(1, (sample.roadWeight - 0.25) / 0.55);
          r = r + (0.44 - r) * roadT;
          g = g + (0.37 - g) * roadT;
          b = b + (0.30 - b) * roadT;
        }
        const rockSlopeThreshold = 0.28 - wCliffs * 0.08;
        if (sample.slope > rockSlopeThreshold) {
          const t = Math.min(1, (sample.slope - rockSlopeThreshold) / 0.30);
          r = r + (rockR - r) * t;
          g = g + (rockG - g) * t;
          b = b + (rockB - b) * t;
        }
      }

      colorArray[i * 3] = Math.min(1, Math.max(0, r));
      colorArray[i * 3 + 1] = Math.min(1, Math.max(0, g));
      colorArray[i * 3 + 2] = Math.min(1, Math.max(0, b));
    }

    posAttr.needsUpdate = true;
    normAttr.needsUpdate = true;
    uvAttr.needsUpdate = true;
    terrainGeo.setAttribute('color', new THREE.BufferAttribute(colorArray, 3));
    terrainGeo.computeBoundingSphere();
    disposableGeometries.push(terrainGeo);

    const terrainMesh = new THREE.Mesh(terrainGeo, this.terrainMaterial);
    terrainMesh.receiveShadow = true;
    chunkGroup.add(terrainMesh);

    // 2. Water Plane strictly instantiated ONLY on chunks containing submerged vertices (< waterLevel)
    // Exclude vertices inside the Forest Mirror Lake basin because `ReflectiveWater` renders the planar mirror lake there.
    if (hasWater) {
      const wSegs = 20;
      const waterGeo = new THREE.PlaneGeometry(size, size, wSegs, wSegs);
      waterGeo.rotateX(-Math.PI * 0.5);
      waterGeo.translate(centerX, OPEN_WORLD_WATER_LEVEL, centerZ);
      const wPos = waterGeo.attributes.position as THREE.BufferAttribute;
      const depthArray = new Float32Array(wPos.count);
      let anyWaterVertBelow = false;
      for (let i = 0; i < wPos.count; i++) {
        const wx = wPos.getX(i);
        const wz = wPos.getZ(i);
        if (this.heightfield.hydrology.isInsideMainLake(wx, wz, 0.6)) {
          depthArray[i] = -1.0; // Discarded in fragment shader so organic ReflectiveWater renders cleanly
          continue;
        }
        const depth = OPEN_WORLD_WATER_LEVEL - this.heightfield.getHeight(wx, wz);
        depthArray[i] = depth;
        if (depth > 0) anyWaterVertBelow = true;
      }
      if (anyWaterVertBelow) {
        waterGeo.setAttribute('aWaterDepth', new THREE.BufferAttribute(depthArray, 1));
        waterGeo.computeBoundingSphere();
        disposableGeometries.push(waterGeo);

        const waterMesh = new THREE.Mesh(waterGeo, this.waterMaterial);
        waterMesh.userData.skipNormalPass = true;
        chunkGroup.add(waterMesh);
      } else {
        waterGeo.dispose();
      }
    }

    // 3. Procedural Grounded Buildings, Stone Foundations, Timber, Slate Roofs & Kumiko Shoji
    const structures = buildChunkStructures(chunkX, chunkZ, this.heightfield);
    if (structures.stoneGeometry) {
      disposableGeometries.push(structures.stoneGeometry);
      const mesh = new THREE.Mesh(structures.stoneGeometry, this.stoneMaterial);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      chunkGroup.add(mesh);
    }
    if (structures.timberGeometry) {
      disposableGeometries.push(structures.timberGeometry);
      const mesh = new THREE.Mesh(structures.timberGeometry, this.timberMaterial);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.skipNormalPass = true;
      chunkGroup.add(mesh);
    }
    if (structures.roofSlateGeometry) {
      disposableGeometries.push(structures.roofSlateGeometry);
      const mesh = new THREE.Mesh(structures.roofSlateGeometry, this.roofSlateMaterial);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      chunkGroup.add(mesh);
    }
    if (structures.emissiveWarmGeometry) {
      disposableGeometries.push(structures.emissiveWarmGeometry);
      const mesh = new THREE.Mesh(structures.emissiveWarmGeometry, this.emissiveWarmMaterial);
      // Emissive HDR shoji never triggers Sobel edge lines -> skip Pass 2 normal draw call!
      mesh.userData.skipNormalPass = true;
      chunkGroup.add(mesh);
    }

    for (const obs of structures.obstacles) {
      obstacles.push(obs);
      if (obs.radius >= 1.1) {
        shadowCasters.push({
          x: obs.x,
          z: obs.z,
          radius: obs.radius * 1.45,
          opacity: 0.66,
          height: obs.radius > 2.8 ? 4.8 : 3.2,
        });
      }
    }

    const chunkRng = mulberry32(hash2DInt(chunkX, chunkZ, (this.heightfield.seed + 31337) | 0));
    const allLanternSpecs: LanternSpec[] = structures.lanternSpecs.slice();
    const markers: ChunkRoadsideMarker[] = [];

    // 3a. Kuroji Imperial City per-chunk urban geometry (roads, sidewalks, buildings, landmarks)
    const isCityChunk = this.heightfield.cityDistricts.intersectsChunk(chunkX, chunkZ);
    if (isCityChunk) {
      const cityResult = this.imperialCity.buildChunk(
        chunkX,
        chunkZ,
        (x, z) => this.heightfield.getHeight(x, z),
        'near'
      );
      if (cityResult) {
        chunkGroup.add(cityResult.group);
        for (let i = 0; i < cityResult.disposableGeometries.length; i++) {
          disposableGeometries.push(cityResult.disposableGeometries[i]);
        }
        for (let i = 0; i < cityResult.instancedMeshes.length; i++) {
          instancedMeshes.push(cityResult.instancedMeshes[i]);
        }
        for (let i = 0; i < cityResult.obstacles.length; i++) {
          obstacles.push(cityResult.obstacles[i]);
        }
        for (let i = 0; i < cityResult.shadowCasters.length; i++) {
          shadowCasters.push(cityResult.shadowCasters[i]);
        }
        for (let i = 0; i < cityResult.lanternPositions.length; i++) {
          const lp = cityResult.lanternPositions[i];
          allLanternSpecs.push({
            id: `city_lamp_${chunkX}_${chunkZ}_${i}`,
            x: lp.x,
            y: lp.y,
            z: lp.z,
            lit: true,
            propertyId: null,
          });
        }
      }
    }

    // 3a-extra. Layer-3 Roadside Guiding Landmarks (wilderness chunks outside Kuroji Imperial City)
    const roadLanternMatrices: THREE.Matrix4[] = [];
    const campfireMatrices: THREE.Matrix4[] = [];
    const targetMarkerCount = isCityChunk ? 0 : 1 + Math.floor(chunkRng() * 2);
    for (let attempt = 0; attempt < 36 && markers.length < targetMarkerCount; attempt++) {
      const mx = minX + 4.0 + chunkRng() * (size - 8.0);
      const mz = minZ + 4.0 + chunkRng() * (size - 8.0);
      if (Math.hypot(mx, mz - 3.5) < 9.0) continue;

      let tooClose = false;
      for (let m = 0; m < markers.length; m++) {
        if (Math.hypot(mx - markers[m].x, mz - markers[m].z) < 10.5) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;

      const sample = this.heightfield.sampleTerrainInto(mx, mz, _sampleScratch);
      if (
        sample.isWater ||
        sample.height < OPEN_WORLD_WATER_LEVEL + 0.25 ||
        sample.padBlend > 0.25 ||
        sample.propertyId !== null ||
        sample.slope > 0.36
      ) {
        continue;
      }

      // First 22 attempts strongly prefer road margins; later attempts allow open clearings
      const nearRoadMargin = sample.roadWeight >= 0.14 && sample.roadWeight <= 0.44;
      if (attempt < 22 && !nearRoadMargin) continue;
      if (attempt >= 22 && sample.roadWeight > 0.44) continue;

      const isLantern = nearRoadMargin ? chunkRng() < 0.65 : chunkRng() < 0.35;
      const markerIdx = markers.length;
      if (isLantern) {
        _dummy.position.set(mx, sample.height - 0.04, mz);
        _dummy.rotation.set(0, chunkRng() * Math.PI * 2, 0);
        _dummy.scale.set(1, 1, 1);
        _dummy.updateMatrix();
        roadLanternMatrices.push(_dummy.matrix.clone());
        obstacles.push({ x: mx, z: mz, radius: 0.42 });
        allLanternSpecs.push({
          id: `road_lantern_${chunkX}_${chunkZ}_${markerIdx}`,
          x: mx,
          y: sample.height + 1.42,
          z: mz,
          lit: true,
          propertyId: null,
        });
        markers.push({ x: mx, z: mz, kind: 'lantern' });
      } else {
        _dummy.position.set(mx, sample.height - 0.03, mz);
        _dummy.rotation.set(0, chunkRng() * Math.PI * 2, 0);
        _dummy.scale.set(1, 1, 1);
        _dummy.updateMatrix();
        campfireMatrices.push(_dummy.matrix.clone());
        obstacles.push({ x: mx, z: mz, radius: 0.65 });
        allLanternSpecs.push({
          id: `campfire_${chunkX}_${chunkZ}_${markerIdx}`,
          x: mx,
          y: sample.height + 0.36,
          z: mz,
          lit: true,
          propertyId: null,
        });
        markers.push({ x: mx, z: mz, kind: 'campfire' });
      }
    }

    if (roadLanternMatrices.length > 0) {
      const frameMesh = new THREE.InstancedMesh(
        this.roadLanternFrameGeo,
        this.stoneMaterial,
        roadLanternMatrices.length
      );
      frameMesh.castShadow = true;
      frameMesh.receiveShadow = true;
      for (let i = 0; i < roadLanternMatrices.length; i++) {
        frameMesh.setMatrixAt(i, roadLanternMatrices[i]);
      }
      frameMesh.instanceMatrix.needsUpdate = true;
      frameMesh.computeBoundingSphere();
      chunkGroup.add(frameMesh);
      instancedMeshes.push(frameMesh);
    }

    if (campfireMatrices.length > 0) {
      const campfireMesh = new THREE.InstancedMesh(
        this.campfireRingGeo,
        this.rockMaterial,
        campfireMatrices.length
      );
      campfireMesh.receiveShadow = true;
      campfireMesh.userData.skipNormalPass = true;
      for (let i = 0; i < campfireMatrices.length; i++) {
        campfireMesh.setMatrixAt(i, campfireMatrices[i]);
      }
      campfireMesh.instanceMatrix.needsUpdate = true;
      campfireMesh.computeBoundingSphere();
      chunkGroup.add(campfireMesh);
      instancedMeshes.push(campfireMesh);
    }

    // 3b. Batched Toggleable Lantern Cores (property lanterns + roadside lanterns & campfire embers)
    let litLanternInstanced: THREE.InstancedMesh | null = null;
    let unlitLanternInstanced: THREE.InstancedMesh | null = null;
    if (allLanternSpecs.length > 0) {
      const cap = allLanternSpecs.length;
      litLanternInstanced = new THREE.InstancedMesh(this.lanternCoreGeo, this.lanternLitMaterial, cap);
      unlitLanternInstanced = new THREE.InstancedMesh(
        this.lanternCoreGeo,
        this.lanternUnlitMaterial,
        cap
      );
      litLanternInstanced.userData.skipNormalPass = true;
      unlitLanternInstanced.userData.skipNormalPass = true;
      // Set bounding sphere around chunk center so frustum culling works accurately
      const chunkSphere = new THREE.Sphere(
        new THREE.Vector3(centerX, centerSample.height + 2, centerZ),
        size * 0.85
      );
      litLanternInstanced.boundingSphere = chunkSphere.clone();
      unlitLanternInstanced.boundingSphere = chunkSphere.clone();
      chunkGroup.add(litLanternInstanced, unlitLanternInstanced);
      instancedMeshes.push(litLanternInstanced, unlitLanternInstanced);

      for (let i = 0; i < cap; i++) {
        lanterns.push({ spec: allLanternSpecs[i], chunkKey: key });
      }
    }

    // 3c. Animated Double Wooden Property Gate (swings cleanly on [F])
    if (structures.gateSpec) {
      const gSpec = structures.gateSpec;
      const gateRoot = new THREE.Group();
      gateRoot.position.set(gSpec.x, gSpec.y, gSpec.z);
      gateRoot.rotation.y = gSpec.rotationY;

      const halfW = gSpec.width * 0.5;
      const leftPivot = new THREE.Group();
      leftPivot.position.set(-halfW, 0.68, 0);
      const leftDoor = new THREE.Mesh(this.gateDoorGeo, this.timberMaterial);
      leftDoor.position.set(halfW * 0.48, 0, 0);
      leftDoor.userData.skipNormalPass = true;
      leftPivot.add(leftDoor);

      const rightPivot = new THREE.Group();
      rightPivot.position.set(halfW, 0.68, 0);
      const rightDoor = new THREE.Mesh(this.gateDoorGeo, this.timberMaterial);
      rightDoor.position.set(-halfW * 0.48, 0, 0);
      rightDoor.userData.skipNormalPass = true;
      rightPivot.add(rightDoor);

      gateRoot.add(leftPivot, rightPivot);
      chunkGroup.add(gateRoot);

      gate = {
        spec: gSpec,
        isOpen: false,
        openProgress: 0,
        leftPivot,
        rightPivot,
        closedObstacle: { x: gSpec.x, z: gSpec.z, radius: 1.55 },
      };
    }

    // 3d. Swinging Bronze Shrine Bell
    if (structures.bellSpec) {
      const bSpec = structures.bellSpec;
      const pivot = new THREE.Group();
      pivot.position.set(bSpec.x, bSpec.y, bSpec.z);
      const bellMesh = new THREE.Mesh(this.bellBodyGeo, this.bellBronzeMaterial);
      bellMesh.position.y = -0.58;
      bellMesh.userData.skipNormalPass = true;
      pivot.add(bellMesh);
      chunkGroup.add(pivot);

      bell = {
        spec: bSpec,
        pivot,
        swingAmplitude: 0,
        swingPhase: 0,
      };
    }

    let property = structures.property;
    if (property) {
      const existing = this.discoveredProperties.get(property.id);
      if (existing) {
        property = existing;
      } else {
        this.discoveredProperties.set(property.id, property);
      }
    }

    // 4. Deterministic Natural Props: Smoothly Blended Per-Biome Trees, Rocks & Shallow-River Stepping Stones
    const canopyPads: CanopyPadSpec[] = [];
    const treeMatrices: THREE.Matrix4[] = [];
    const rockMatrices: THREE.Matrix4[] = [];
    const rockIsMossy: boolean[] = [];
    let minCanopyY = Infinity;
    let maxCanopyY = -Infinity;

    // Sample chunk center biome weights to compute blended prop budgets & foliage colors across all 8 biomes
    this.heightfield.sampleBiomeWeightsInto(centerX, centerZ, _weightsScratch);
    const chunkDesertWeight = _weightsScratch.desert;
    const chunkSavannaWeight = _weightsScratch.savanna;
    const chunkSnowWeight = _weightsScratch.snowy_highlands;
    let treeBudgetAcc = 0;
    let rockBudgetAcc = 0;
    let grassBudgetAcc = 0;
    let shrubDensityAcc = 0;
    let grassBaseR = 0;
    let grassBaseG = 0;
    let grassBaseB = 0;
    let grassTipR = 0;
    let grassTipG = 0;
    let grassTipB = 0;
    let canopyBaseR = 0;
    let canopyBaseG = 0;
    let canopyBaseB = 0;
    let canopyTipR = 0;
    let canopyTipG = 0;
    let canopyTipB = 0;
    let chunkShrubR = 0;
    let chunkShrubG = 0;
    let chunkShrubB = 0;
    for (let bi = 0; bi < ALL_BIOME_IDS.length; bi++) {
      const bId = ALL_BIOME_IDS[bi];
      const w = _weightsScratch[bId];
      if (w <= 0.0005) continue;
      const bDef = BIOME_DEFINITIONS[bId];
      treeBudgetAcc += bDef.treeCount * w;
      rockBudgetAcc += bDef.rockCount * w;
      grassBudgetAcc += bDef.grassTuftCount * w;
      shrubDensityAcc += bDef.shrubDensity * w;
      grassBaseR += ((bDef.grassBaseHex >> 16) & 255) * w;
      grassBaseG += ((bDef.grassBaseHex >> 8) & 255) * w;
      grassBaseB += (bDef.grassBaseHex & 255) * w;
      grassTipR += ((bDef.grassTipHex >> 16) & 255) * w;
      grassTipG += ((bDef.grassTipHex >> 8) & 255) * w;
      grassTipB += (bDef.grassTipHex & 255) * w;
      canopyBaseR += ((bDef.canopyBaseHex >> 16) & 255) * w;
      canopyBaseG += ((bDef.canopyBaseHex >> 8) & 255) * w;
      canopyBaseB += (bDef.canopyBaseHex & 255) * w;
      canopyTipR += ((bDef.canopyTipHex >> 16) & 255) * w;
      canopyTipG += ((bDef.canopyTipHex >> 8) & 255) * w;
      canopyTipB += (bDef.canopyTipHex & 255) * w;
      chunkShrubR += bDef.shrubColor[0] * w;
      chunkShrubG += bDef.shrubColor[1] * w;
      chunkShrubB += bDef.shrubColor[2] * w;
    }
    const blendedGrassBaseHex =
      ((Math.round(grassBaseR) & 255) << 16) |
      ((Math.round(grassBaseG) & 255) << 8) |
      (Math.round(grassBaseB) & 255);
    const blendedGrassTipHex =
      ((Math.round(grassTipR) & 255) << 16) |
      ((Math.round(grassTipG) & 255) << 8) |
      (Math.round(grassTipB) & 255);
    const blendedCanopyBaseHex =
      ((Math.round(canopyBaseR) & 255) << 16) |
      ((Math.round(canopyBaseG) & 255) << 8) |
      (Math.round(canopyBaseB) & 255);
    const blendedCanopyTipHex =
      ((Math.round(canopyTipR) & 255) << 16) |
      ((Math.round(canopyTipG) & 255) << 8) |
      (Math.round(canopyTipB) & 255);
    const blendedTreeBudget = Math.round(treeBudgetAcc);
    const blendedRockBudget = Math.round(rockBudgetAcc);
    const blendedGrassBudget = Math.round(grassBudgetAcc);
    const chunkForestVariant = sampleShadowForestVariant(centerX, centerZ, this.heightfield.seed);
    const hasWarmWoodlandTint =
      _weightsScratch.shadow_forest > 0.45 && chunkForestVariant === 'temperate_woodland';
    const finalCanopyTipHex = hasWarmWoodlandTint ? 0x9e6e58 : blendedCanopyTipHex;

    const maxTrees = Math.max(0, blendedTreeBudget);
    for (let i = 0; i < maxTrees * 3 && treeMatrices.length < maxTrees; i++) {
      const tx = minX + 2.5 + chunkRng() * (size - 5.0);
      const tz = minZ + 2.5 + chunkRng() * (size - 5.0);
      if (Math.hypot(tx, tz - 3.5) < 12.0) continue;
      if (Math.hypot(tx - 6.0, tz + 6.0) < 6.5) continue;
      // Inside Kuroji Imperial City only permit curated trees inside urban parks/gardens
      if (
        this.heightfield.cityDistricts.isInsideCity(tx, tz, -4) &&
        this.heightfield.cityDistricts.sampleParkWeight(tx, tz) <= 0.35 &&
        !this.heightfield.isCapitalZenPark(tx, tz)
      ) {
        continue;
      }

      const sample = this.heightfield.sampleTerrainInto(tx, tz, _sampleScratch);
      if (
        sample.isWater ||
        sample.height < OPEN_WORLD_WATER_LEVEL + 0.30 ||
        sample.padBlend > 0.25 ||
        sample.propertyId !== null ||
        sample.slope > 0.44 ||
        sample.roadWeight > 0.34
      ) {
        continue;
      }

      this.heightfield.sampleBiomeWeightsInto(tx, tz, _weightsScratch);
      let localTreeCount = 0;
      let trunkHeightBias = 0;
      let canopySpreadBias = 0;
      for (let bi = 0; bi < ALL_BIOME_IDS.length; bi++) {
        const bId = ALL_BIOME_IDS[bi];
        const w = _weightsScratch[bId];
        if (w <= 0.0005) continue;
        localTreeCount += BIOME_DEFINITIONS[bId].treeCount * w;
        trunkHeightBias += BIOME_DEFINITIONS[bId].trunkHeightScale * w;
        canopySpreadBias += BIOME_DEFINITIONS[bId].canopySpreadScale * w;
      }
      // Inside desert, only allow sparse trees inside oasis pockets
      if (_weightsScratch.desert > 0.55) {
        const oasisW = sampleDesertOasisWeight(tx, tz, this.heightfield.seed);
        if (oasisW < 0.25 && chunkRng() > 0.18) continue;
      }
      const localVariant =
        _weightsScratch.shadow_forest > 0.4
          ? sampleShadowForestVariant(tx, tz, this.heightfield.seed)
          : 'dense_forest';
      // Keep sunlit sacred clearings inside shadow_forest noticeably more open
      if (_weightsScratch.shadow_forest > 0.45 && localVariant === 'sacred_clearing' && chunkRng() > 0.28) {
        continue;
      }
      const localTreeAffinity = localTreeCount / 26.0;
      if (chunkRng() > Math.min(1, localTreeAffinity * 1.15 + 0.14)) continue;

      const isBambooLike =
        (_weightsScratch.shadow_forest > 0.45 && localVariant === 'bamboo_grove') ||
        (_weightsScratch.shadow_forest > 0.45 && chunkRng() < 0.35);
      const isConifer = _weightsScratch.snowy_highlands > 0.42;

      const scaleY =
        (0.78 + chunkRng() * 0.62) *
        trunkHeightBias *
        (isBambooLike ? 1.24 : isConifer ? 1.16 : 1.0);
      const scaleXZ =
        (0.78 + chunkRng() * 0.42) *
        (isBambooLike ? 0.58 : isConifer ? 0.82 : 1.0);
      _dummy.position.set(tx, sample.height - 0.16, tz);
      _dummy.rotation.set(
        (chunkRng() - 0.5) * 0.08,
        chunkRng() * Math.PI * 2,
        (chunkRng() - 0.5) * 0.08
      );
      _dummy.scale.set(scaleXZ, scaleY, scaleXZ);
      _dummy.updateMatrix();
      treeMatrices.push(_dummy.matrix.clone());

      obstacles.push({ x: tx, z: tz, radius: 0.42 * scaleXZ });
      shadowCasters.push({
        x: tx,
        z: tz,
        radius: 2.0 * Math.max(0.75, scaleXZ) * canopySpreadBias,
        opacity: 0.60,
        height: 4.35 * scaleY,
      });

      const topY = sample.height + 4.35 * scaleY;
      const midY = sample.height + 3.05 * scaleY;
      minCanopyY = Math.min(minCanopyY, midY - 0.45);
      maxCanopyY = Math.max(maxCanopyY, topY + 0.55);

      const spreadR = canopySpreadBias * (isBambooLike ? 0.72 : 1.0);
      canopyPads.push({
        x: tx,
        y: topY,
        z: tz,
        rx: (isConifer ? 0.85 : 1.48) * Math.max(0.75, scaleXZ) * spreadR,
        ry: (isConifer ? 0.72 : 0.48) * scaleY,
        rz: (isConifer ? 0.85 : 1.48) * Math.max(0.75, scaleXZ) * spreadR,
      });
      canopyPads.push({
        x: tx + (chunkRng() - 0.5) * (isConifer ? 0.25 : 1.15),
        y: midY,
        z: tz + (chunkRng() - 0.5) * (isConifer ? 0.25 : 1.15),
        rx: (isConifer ? 1.55 : 1.78) * Math.max(0.75, scaleXZ) * spreadR,
        ry: (isConifer ? 0.56 : 0.42) * scaleY,
        rz: (isConifer ? 1.55 : 1.78) * Math.max(0.75, scaleXZ) * spreadR,
      });
    }

    if (treeMatrices.length > 0) {
      const trunkMesh = new THREE.InstancedMesh(this.trunkGeo, this.barkMaterial, treeMatrices.length);
      trunkMesh.userData.skipNormalPass = true;
      for (let i = 0; i < treeMatrices.length; i++) {
        trunkMesh.setMatrixAt(i, treeMatrices[i]);
      }
      trunkMesh.instanceMatrix.needsUpdate = true;
      trunkMesh.computeBoundingSphere();
      chunkGroup.add(trunkMesh);
      instancedMeshes.push(trunkMesh);
    }

    // Biome rocks across all 10 biomes (skip inner capital street grid)
    const maxRocks = Math.max(2, blendedRockBudget);
    for (let i = 0; i < maxRocks * 2 && rockMatrices.length < maxRocks; i++) {
      const rx = minX + 2.0 + chunkRng() * (size - 4.0);
      const rz = minZ + 2.0 + chunkRng() * (size - 4.0);
      if (Math.hypot(rx, rz - 2) < 4.5) continue;
      if (
        this.heightfield.cityDistricts.isInsideCity(rx, rz, -4) &&
        this.heightfield.cityDistricts.sampleParkWeight(rx, rz) <= 0.4 &&
        !this.heightfield.isCapitalZenPark(rx, rz)
      ) {
        continue;
      }
      const sample = this.heightfield.sampleTerrainInto(rx, rz, _sampleScratch);
      if (
        sample.isDeepWater ||
        sample.padBlend > 0.32 ||
        sample.propertyId !== null ||
        sample.roadWeight > 0.34
      ) {
        continue;
      }

      this.heightfield.sampleBiomeWeightsInto(rx, rz, _weightsScratch);
      let rockBias = 0;
      for (let bi = 0; bi < ALL_BIOME_IDS.length; bi++) {
        const bId = ALL_BIOME_IDS[bi];
        const w = _weightsScratch[bId];
        if (w <= 0.0005) continue;
        rockBias += BIOME_DEFINITIONS[bId].rockScaleBias * w;
      }

      const isShallowSteppingStone = sample.isShallowWater && sample.waterDepth <= 0.55;
      if (isShallowSteppingStone) {
        const flatS = 0.65 + chunkRng() * 0.45;
        _dummy.position.set(rx, OPEN_WORLD_WATER_LEVEL - 0.04, rz);
        _dummy.rotation.set(0, chunkRng() * Math.PI * 2, 0);
        _dummy.scale.set(flatS * 1.15, 0.24, flatS * 0.95);
        _dummy.updateMatrix();
        rockMatrices.push(_dummy.matrix.clone());
        rockIsMossy.push(true);
      } else {
        const s = (0.55 + chunkRng() * 1.05) * rockBias;
        const heightScale =
          _weightsScratch.highland_cliffs > 0.35 || _weightsScratch.desert > 0.4 ? 1.18 : 0.68;
        _dummy.position.set(rx, sample.height + s * 0.14, rz);
        _dummy.rotation.set(chunkRng() * Math.PI, chunkRng() * Math.PI, chunkRng() * Math.PI);
        _dummy.scale.set(s * (0.9 + chunkRng() * 0.4), s * heightScale, s * (0.9 + chunkRng() * 0.4));
        _dummy.updateMatrix();
        rockMatrices.push(_dummy.matrix.clone());
        rockIsMossy.push(
          _weightsScratch.shadow_forest > 0.38 || _weightsScratch.misty_wetlands > 0.38
        );
        obstacles.push({ x: rx, z: rz, radius: s * 0.68 });
        if (s > 0.72) {
          shadowCasters.push({
            x: rx,
            z: rz,
            radius: s * 1.15,
            opacity: 0.44,
            height: s * heightScale * 1.2,
          });
        }
      }
    }

    // Extra flat stepping stones in shallow river chunks (misty_wetlands crossings)
    if (hasWater) {
      let placedStepping = 0;
      for (let i = 0; i < 24 && placedStepping < 6; i++) {
        const sx = minX + 3.0 + chunkRng() * (size - 6.0);
        const sz = minZ + 3.0 + chunkRng() * (size - 6.0);
        const s = this.heightfield.sampleTerrainInto(sx, sz, _sampleScratch);
        if (s.isShallowWater && s.waterDepth >= 0.08 && s.waterDepth <= 0.55 && s.padBlend < 0.2) {
          const flatS = 0.72 + chunkRng() * 0.38;
          _dummy.position.set(sx, OPEN_WORLD_WATER_LEVEL - 0.03, sz);
          _dummy.rotation.set(0, chunkRng() * Math.PI * 2, 0);
          _dummy.scale.set(flatS * 1.15, 0.22, flatS * 0.92);
          _dummy.updateMatrix();
          rockMatrices.push(_dummy.matrix.clone());
          rockIsMossy.push(true);
          placedStepping++;
        }
      }
    }

    if (rockMatrices.length > 0) {
      const rockMesh = new THREE.InstancedMesh(this.rockGeo, this.rockMaterial, rockMatrices.length);
      rockMesh.userData.skipNormalPass = true;
      const isWarmArid = chunkDesertWeight + chunkSavannaWeight > 0.48;
      const isFrosty = chunkSnowWeight > 0.42;
      for (let i = 0; i < rockMatrices.length; i++) {
        rockMesh.setMatrixAt(i, rockMatrices[i]);
        const shade = 0.78 + (i % 5) * 0.08;
        if (rockIsMossy[i]) {
          // Mossy forest / wetland stone tint
          _tmpColor.setRGB(shade * 0.86, shade * 1.06, shade * 0.98);
        } else if (isWarmArid) {
          // Warm terracotta / ochre desert & savanna rock tint
          _tmpColor.setRGB(shade * 1.12, shade * 0.88, shade * 0.72);
        } else if (isFrosty) {
          // Cold frosted alpine granite tint
          _tmpColor.setRGB(shade * 0.96, shade * 1.06, shade * 1.18);
        } else {
          // Crisp nocturnal highland granite tint
          _tmpColor.setRGB(shade * 0.96, shade * 1.02, shade * 1.12);
        }
        rockMesh.setColorAt(i, _tmpColor);
      }
      rockMesh.instanceMatrix.needsUpdate = true;
      if (rockMesh.instanceColor) rockMesh.instanceColor.needsUpdate = true;
      rockMesh.computeBoundingSphere();
      chunkGroup.add(rockMesh);
      instancedMeshes.push(rockMesh);
    }

    // 4b. Layer-2 Riverbank Reeds, Meadow Ferns & Wildflower Shrubs (1 batched InstancedMesh per chunk)
    const reedShrubMatrices: THREE.Matrix4[] = [];
    const reedShrubKind: number[] = []; // 0 = reed, 1 = fern/shrub, 2 = meadow wildflower cluster
    const maxReedShrubs = this.isSoftwareGl ? 110 : 240;
    const reedStep = 1.9;
    for (let gz = minZ + 1.0; gz < maxZ - 0.9 && reedShrubMatrices.length < maxReedShrubs; gz += reedStep) {
      for (let gx = minX + 1.0; gx < maxX - 0.9 && reedShrubMatrices.length < maxReedShrubs; gx += reedStep) {
        const jx = gx + (chunkRng() - 0.5) * 1.5;
        const jz = gz + (chunkRng() - 0.5) * 1.5;
        if (
          this.heightfield.cityDistricts.isInsideCity(jx, jz, -4) &&
          this.heightfield.cityDistricts.sampleParkWeight(jx, jz) <= 0.35 &&
          !this.heightfield.isCapitalZenPark(jx, jz)
        ) {
          continue;
        }
        const s = this.heightfield.sampleTerrainInto(jx, jz, _sampleScratch);
        if (s.padBlend > 0.35 || s.propertyId !== null) continue;

        const signedWaterDepth = OPEN_WORLD_WATER_LEVEL - s.height;
        const isRiverbankReed =
          signedWaterDepth >= -0.35 && signedWaterDepth <= 0.15 && s.slope < 0.65;
        const isRoadsideShrub =
          !isRiverbankReed &&
          !s.isWater &&
          s.roadWeight >= 0.18 &&
          s.roadWeight <= 0.36 &&
          s.slope < 0.52;
        const isMeadowFlora =
          !isRiverbankReed &&
          !isRoadsideShrub &&
          !s.isWater &&
          s.roadWeight < 0.24 &&
          s.slope < 0.42;

        if (!isRiverbankReed && !isRoadsideShrub && !isMeadowFlora) continue;
        const spawnProb = isRiverbankReed
          ? 0.78
          : isRoadsideShrub
            ? Math.min(0.85, 0.32 + shrubDensityAcc * 0.55)
            : Math.min(0.75, 0.14 + shrubDensityAcc * 0.65);
        if (chunkRng() > spawnProb) continue;

        const isBlossom = isMeadowFlora && chunkRng() > 0.46;
        const scaleY = isRiverbankReed
          ? 0.84 + chunkRng() * 0.64
          : isBlossom
            ? 0.46 + chunkRng() * 0.38
            : 0.56 + chunkRng() * 0.44;
        const scaleXZ = isRiverbankReed
          ? 0.68 + chunkRng() * 0.48
          : 0.82 + chunkRng() * 0.54;
        _dummy.position.set(jx, s.height - 0.05, jz);
        _dummy.rotation.set(0, chunkRng() * Math.PI * 2, 0);
        _dummy.scale.set(scaleXZ, scaleY, scaleXZ);
        _dummy.updateMatrix();
        reedShrubMatrices.push(_dummy.matrix.clone());
        reedShrubKind.push(isRiverbankReed ? 0 : isBlossom ? 2 : 1);
      }
    }

    if (reedShrubMatrices.length > 0) {
      const reedMesh = new THREE.InstancedMesh(
        this.reedShrubGeo,
        this.reedShrubMaterial,
        reedShrubMatrices.length
      );
      reedMesh.userData.skipNormalPass = true;
      for (let i = 0; i < reedShrubMatrices.length; i++) {
        reedMesh.setMatrixAt(i, reedShrubMatrices[i]);
        const v = 0.86 + (i % 5) * 0.07;
        const kind = reedShrubKind[i];
        if (kind === 0) {
          // Luminous river-bank jade/teal reeds
          _tmpColor.setRGB(0.24 * v, 0.56 * v, 0.48 * v);
        } else if (kind === 2) {
          // Vibrant wildflower cluster hues (muted slightly in arid/snowy biomes)
          const palettePick = i % 5;
          if (chunkDesertWeight > 0.45) {
            _tmpColor.setRGB(0.62 * v, 0.54 * v, 0.28 * v);
          } else if (chunkSnowWeight > 0.45) {
            _tmpColor.setRGB(0.72 * v, 0.84 * v, 0.94 * v);
          } else if (palettePick === 0) _tmpColor.setRGB(0.92 * v, 0.48 * v, 0.66 * v);
          else if (palettePick === 1) _tmpColor.setRGB(0.94 * v, 0.74 * v, 0.24 * v);
          else if (palettePick === 2) _tmpColor.setRGB(0.46 * v, 0.74 * v, 0.96 * v);
          else if (palettePick === 3) _tmpColor.setRGB(0.92 * v, 0.36 * v, 0.32 * v);
          else _tmpColor.setRGB(0.88 * v, 0.94 * v, 0.84 * v);
        } else {
          // Blended biome fern/shrub/xerophyte/coastal flora tint
          _tmpColor.setRGB(chunkShrubR * v, chunkShrubG * v, chunkShrubB * v);
        }
        reedMesh.setColorAt(i, _tmpColor);
      }
      reedMesh.instanceMatrix.needsUpdate = true;
      if (reedMesh.instanceColor) reedMesh.instanceColor.needsUpdate = true;
      reedMesh.computeBoundingSphere();
      chunkGroup.add(reedMesh);
      instancedMeshes.push(reedMesh);
    }

    // 4c. Layer-2 Trail Stepping Stones along rural road centerlines (skip urban city chunks)
    const trailStoneMatrices: THREE.Matrix4[] = [];
    const trailStep = 2.1;
    for (let gz = minZ + 1.0; !isCityChunk && gz < maxZ - 1.0; gz += trailStep) {
      for (let gx = minX + 1.0; gx < maxX - 1.0; gx += trailStep) {
        const jx = gx + (chunkRng() - 0.5) * 0.55;
        const jz = gz + (chunkRng() - 0.5) * 0.55;
        const s = this.heightfield.sampleTerrainInto(jx, jz, _sampleScratch);
        if (
          s.roadWeight <= 0.55 ||
          s.isWater ||
          s.padBlend > 0.45 ||
          s.propertyId !== null ||
          s.slope > 0.55
        ) {
          continue;
        }
        if (chunkRng() > 0.68) continue;

        _alignQuat.setFromUnitVectors(_upAxis, s.normal);
        _yawQuat.setFromAxisAngle(_upAxis, chunkRng() * Math.PI * 2);
        _dummy.quaternion.copy(_alignQuat).multiply(_yawQuat);
        _dummy.position.set(jx, s.height - 0.045, jz);
        _dummy.scale.set(
          0.88 + chunkRng() * 0.46,
          0.85 + chunkRng() * 0.25,
          0.74 + chunkRng() * 0.44
        );
        _dummy.updateMatrix();
        trailStoneMatrices.push(_dummy.matrix.clone());
      }
    }

    if (trailStoneMatrices.length > 0) {
      const trailStoneMesh = new THREE.InstancedMesh(
        this.steppingStoneGeo,
        this.stoneMaterial,
        trailStoneMatrices.length
      );
      trailStoneMesh.receiveShadow = true;
      trailStoneMesh.userData.skipNormalPass = true;
      for (let i = 0; i < trailStoneMatrices.length; i++) {
        trailStoneMesh.setMatrixAt(i, trailStoneMatrices[i]);
      }
      trailStoneMesh.instanceMatrix.needsUpdate = true;
      trailStoneMesh.computeBoundingSphere();
      chunkGroup.add(trailStoneMesh);
      instancedMeshes.push(trailStoneMesh);
    }

    // 5. Layer-1 Local Chunk 3D Overlapping `I` Grass Field strictly cleared of roads, courtyards, water & paved capital streets
    const chunkGrassCount = this.isSoftwareGl
      ? Math.round(blendedGrassBudget * 2.4)
      : Math.round(blendedGrassBudget * 5.0);
    const grassField = new CharacterGrassField({
      lightRegistry: this.lightRegistry,
      foliageAtlas: this.foliageAtlas,
      grassCount: chunkGrassCount,
      seed: hash2DInt(chunkX, chunkZ, (this.heightfield.seed + 5511) | 0),
      areaBounds: { minX: minX + 0.5, maxX: maxX - 0.5, minZ: minZ + 0.5, maxZ: maxZ - 0.5 },
      maxDrawDistance: 150.0,
      baseColorHex: blendedGrassBaseHex,
      tipColorHex: blendedGrassTipHex,
      getHeight: (x, z) => this.heightfield.getHeight(x, z),
      isExcluded: (x, z) => {
        if (
          this.heightfield.cityDistricts.isInsideCity(x, z, -4) &&
          this.heightfield.cityDistricts.sampleParkWeight(x, z) <= 0.35 &&
          !this.heightfield.isCapitalZenPark(x, z)
        ) {
          return true;
        }
        const s = this.heightfield.sampleTerrainInto(x, z, _sampleScratch);
        const minWaterClearance = s.biome === 'misty_wetlands' ? 0.04 : 0.18;
        return (
          s.isWater ||
          s.height < OPEN_WORLD_WATER_LEVEL + minWaterClearance ||
          s.padBlend > 0.58 ||
          s.slope > 0.42 ||
          s.roadWeight > 0.34
        );
      },
    });
    grassField.setWindIntensity(this.windIntensity);
    grassField.setWireframe(this.wireframeEnabled);
    chunkGroup.add(grassField.mesh);

    // 6. Layer-3 Local Chunk 3D Canopy Character Cloud (fuller crowns + 105m isometric draw distance)
    let canopyCloud: CharacterCanopyCloud | null = null;
    if (canopyPads.length > 0) {
      canopyCloud = new CharacterCanopyCloud({
        lightRegistry: this.lightRegistry,
        foliageAtlas: this.foliageAtlas,
        pads: canopyPads,
        count: Math.min(canopyPads.length * 18, 560),
        seed: hash2DInt(chunkX, chunkZ, (this.heightfield.seed + 9923) | 0),
        minHeightY: Number.isFinite(minCanopyY) ? minCanopyY : 2.0,
        heightSpanY: Math.max(1.5, maxCanopyY - minCanopyY),
        baseColorHex: blendedCanopyBaseHex,
        tipColorHex: finalCanopyTipHex,
        glyphScale: 0.42,
        maxDrawDistance: 105.0,
      });
      canopyCloud.setWindIntensity(this.windIntensity);
      canopyCloud.setWireframe(this.wireframeEnabled);
      chunkGroup.add(canopyCloud.mesh);
    }

    this.group.add(chunkGroup);
    const loaded: LoadedChunk = {
      key,
      chunkX,
      chunkZ,
      biome: centerSample.biome,
      group: chunkGroup,
      disposableGeometries,
      instancedMeshes,
      litLanternInstanced,
      unlitLanternInstanced,
      grassField,
      canopyCloud,
      obstacles,
      shadowCasters,
      lanterns,
      markers,
      fountains: structures.fountains,
      braziers: structures.braziers,
      banners: structures.banners,
      gate,
      bell,
      property,
    };
    this.syncChunkLanternInstances(loaded);
    this.chunks.set(key, loaded);
    if (structures.fountains.length > 0 || structures.braziers.length > 0 || structures.banners.length > 0) {
      this.rebuildCinematicProps();
    }

    this.onChunkLoadedCb?.({
      key,
      chunkX,
      chunkZ,
      biome: centerSample.biome,
      property,
      lanterns,
      gate,
      bell,
    });
  }

  private unloadChunk(chunk: LoadedChunk): void {
    this.onChunkUnloadedCb?.(chunk.key);
    this.group.remove(chunk.group);
    chunk.grassField?.dispose();
    chunk.canopyCloud?.dispose();
    for (let i = 0; i < chunk.instancedMeshes.length; i++) {
      chunk.instancedMeshes[i].dispose();
    }
    for (let i = 0; i < chunk.disposableGeometries.length; i++) {
      chunk.disposableGeometries[i].dispose();
    }
    chunk.group.clear();
  }

  /**
   * Zero-allocation obstacle lookup for the player's current chunk and immediate neighbors
   * (including closed property gates that open cleanly when toggled via `[F]`).
   */
  public collectNearbyObstacles(
    worldX: number,
    worldZ: number,
    out: CylinderObstacle[]
  ): readonly CylinderObstacle[] {
    out.length = 0;
    const cx = Math.floor(worldX / OPEN_WORLD_CHUNK_SIZE);
    const cz = Math.floor(worldZ / OPEN_WORLD_CHUNK_SIZE);

    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const chunk = this.chunks.get(`${cx + dx},${cz + dz}`);
        if (!chunk) continue;
        const list = chunk.obstacles;
        for (let i = 0; i < list.length; i++) {
          out.push(list[i]);
        }
        if (chunk.gate && !chunk.gate.isOpen) {
          out.push(chunk.gate.closedObstacle);
        }
      }
    }
    return out;
  }

  /**
   * Zero-allocation fake shadow caster lookup around (px, pz) within `radius`.
   * Reuses pre-allocated FakeShadowCaster objects stored on loaded chunks.
   */
  public collectFakeShadowCasters(
    px: number,
    pz: number,
    radius: number,
    out: FakeShadowCaster[]
  ): FakeShadowCaster[] {
    out.length = 0;
    const minCx = Math.floor((px - radius) / OPEN_WORLD_CHUNK_SIZE);
    const maxCx = Math.floor((px + radius) / OPEN_WORLD_CHUNK_SIZE);
    const minCz = Math.floor((pz - radius) / OPEN_WORLD_CHUNK_SIZE);
    const maxCz = Math.floor((pz + radius) / OPEN_WORLD_CHUNK_SIZE);

    for (let cz = minCz; cz <= maxCz; cz++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const chunk = this.chunks.get(`${cx},${cz}`);
        if (!chunk) continue;
        const casters = chunk.shadowCasters;
        for (let i = 0; i < casters.length; i++) {
          const c = casters[i];
          const maxDist = radius + c.radius;
          const dx = c.x - px;
          const dz = c.z - pz;
          if (dx * dx + dz * dz <= maxDist * maxDist) {
            out.push(c);
          }
        }
      }
    }
    return out;
  }

  /**
   * Collects the nearest N *currently lit* warm lantern positions around (worldX, worldZ)
   * using a pre-allocated top-K insertion buffer (zero per-frame allocations).
   */
  public collectNearestLanterns(
    worldX: number,
    worldZ: number,
    maxCount: number,
    out: Array<{ x: number; y: number; z: number; distSq: number }>
  ): void {
    out.length = 0;
    if (maxCount <= 0) return;

    while (this.lanternSlotPool.length < maxCount) {
      this.lanternSlotPool.push({ x: 0, y: 0, z: 0, distSq: 0 });
    }

    let count = 0;
    const maxDistSq = 42 * 42;

    const tryInsert = (x: number, y: number, z: number, distSq: number): void => {
      if (distSq > maxDistSq) return;
      if (count === maxCount && distSq >= out[count - 1].distSq) return;

      let slot: { x: number; y: number; z: number; distSq: number };
      if (count < maxCount) {
        slot = this.lanternSlotPool[count];
        out.push(slot);
        count++;
      } else {
        slot = out[count - 1];
      }

      let insertIdx = count - 1;
      while (insertIdx > 0 && out[insertIdx - 1].distSq > distSq) {
        out[insertIdx] = out[insertIdx - 1];
        insertIdx--;
      }
      slot.x = x;
      slot.y = y;
      slot.z = z;
      slot.distSq = distSq;
      out[insertIdx] = slot;
    };

    for (const chunk of this.chunks.values()) {
      for (let i = 0; i < chunk.lanterns.length; i++) {
        const l = chunk.lanterns[i];
        if (!l.spec.lit) continue;
        const dx = l.spec.x - worldX;
        const dz = l.spec.z - worldZ;
        tryInsert(l.spec.x, l.spec.y, l.spec.z, dx * dx + dz * dz);
      }
      // Include active Iron Braziers so flickering fire reflects dynamically onto wet flagstones
      for (let i = 0; i < chunk.braziers.length; i++) {
        const b = chunk.braziers[i];
        const dx = b.x - worldX;
        const dz = b.z - worldZ;
        tryInsert(b.x, b.y + 1.65 * (b.scale ?? 1.0), b.z, dx * dx + dz * dz);
      }
    }
  }

  public toggleLantern(lantern: InteractiveLanternHandle): boolean {
    lantern.spec.lit = !lantern.spec.lit;
    const chunk = this.chunks.get(lantern.chunkKey);
    if (chunk) {
      this.syncChunkLanternInstances(chunk);
    }
    return lantern.spec.lit;
  }

  public lightAllLanternsForProperty(propertyId: string): number {
    let litCount = 0;
    for (const chunk of this.chunks.values()) {
      let dirty = false;
      for (let i = 0; i < chunk.lanterns.length; i++) {
        const l = chunk.lanterns[i];
        if (l.spec.propertyId === propertyId && !l.spec.lit) {
          l.spec.lit = true;
          dirty = true;
          litCount++;
        }
      }
      if (dirty) {
        this.syncChunkLanternInstances(chunk);
      }
    }
    return litCount;
  }

  public toggleGate(gate: InteractiveGateHandle): boolean {
    gate.isOpen = !gate.isOpen;
    return gate.isOpen;
  }

  public ringBell(bell: InteractiveBellHandle): void {
    bell.swingAmplitude = 0.42;
    bell.swingPhase = 0;
  }

  public setMarkedLandmark(x: number, z: number): void {
    this.markedLandmark = { x, z };
  }

  public findNearestPropertyFrom(worldX: number, worldZ: number): PropertyMetadata | null {
    let best: PropertyMetadata | null = null;
    let bestDistSq = Number.POSITIVE_INFINITY;
    for (const chunk of this.chunks.values()) {
      const prop = chunk.property;
      if (!prop) continue;
      const dSq = (prop.centerX - worldX) ** 2 + (prop.centerZ - worldZ) ** 2;
      if (dSq > 16 && dSq < bestDistSq) {
        bestDistSq = dSq;
        best = prop;
      }
    }
    return best;
  }

  public getNearestWaterDistance(worldX: number, worldZ: number): { dist: number; x: number; z: number } | null {
    let bestDist = Number.POSITIVE_INFINITY;
    let bestX = worldX;
    let bestZ = worldZ;
    for (let rIdx = 0; rIdx < WATER_PROBE_RADII.length; rIdx++) {
      const r = WATER_PROBE_RADII[rIdx];
      for (let a = 0; a < 8; a++) {
        const ang = (a / 8) * Math.PI * 2;
        const sx = worldX + Math.cos(ang) * r;
        const sz = worldZ + Math.sin(ang) * r;
        if (this.heightfield.getHeight(sx, sz) <= OPEN_WORLD_WATER_LEVEL) {
          if (r < bestDist) {
            bestDist = r;
            bestX = sx;
            bestZ = sz;
          }
        }
      }
      if (bestDist < Number.POSITIVE_INFINITY) break;
    }
    if (bestDist < Number.POSITIVE_INFINITY) {
      this.nearestWaterScratch.dist = bestDist;
      this.nearestWaterScratch.x = bestX;
      this.nearestWaterScratch.z = bestZ;
      return this.nearestWaterScratch;
    }
    return null;
  }

  public getActivePropertyAt(worldX: number, worldZ: number): PropertyMetadata | null {
    for (const chunk of this.chunks.values()) {
      const prop = chunk.property;
      if (!prop) continue;
      const dist = Math.hypot(worldX - prop.centerX, worldZ - prop.centerZ);
      if (dist <= prop.radius + 1.8) {
        prop.discovered = true;
        return prop;
      }
    }
    return null;
  }

  public interactWithNearestProperty(worldX: number, worldZ: number): PropertyMetadata | null {
    const active = this.getActivePropertyAt(worldX, worldZ);
    if (!active) return null;
    active.visited = true;
    active.lanternsLit = true;
    return active;
  }

  public getLoadedChunkCount(): number {
    return this.chunks.size;
  }

  public getDiscoveredPropertyCount(): number {
    let count = 0;
    for (const prop of this.discoveredProperties.values()) {
      if (prop.discovered) count++;
    }
    return count;
  }

  public renderDynamicMinimap(worldX: number, worldZ: number, facingYaw: number): string {
    const cols = 13;
    const rows = 7;
    const step = 6.5;
    const halfCols = Math.floor(cols / 2);
    const halfRows = Math.floor(rows / 2);

    const normYaw = ((facingYaw % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    let playerArrow = '@';
    if (normYaw >= Math.PI * 0.75 && normYaw < Math.PI * 1.25) {
      playerArrow = '^';
    } else if (normYaw >= Math.PI * 0.25 && normYaw < Math.PI * 0.75) {
      playerArrow = '>';
    } else if (normYaw >= Math.PI * 1.25 && normYaw < Math.PI * 1.75) {
      playerArrow = '<';
    } else {
      playerArrow = 'v';
    }

    const lines: string[] = [];
    for (let r = -halfRows; r <= halfRows; r++) {
      let line = '';
      for (let c = -halfCols; c <= halfCols; c++) {
        if (r === 0 && c === 0) {
          line += playerArrow;
          continue;
        }
        const sx = worldX + c * step;
        const sz = worldZ + r * step;

        if (
          this.markedLandmark &&
          Math.abs(sx - this.markedLandmark.x) < step * 0.65 &&
          Math.abs(sz - this.markedLandmark.z) < step * 0.65
        ) {
          line += '*';
          continue;
        }

        const sample = this.heightfield.sampleTerrainInto(sx, sz, this.terrainSampleScratch);

        if (sample.propertyId) {
          const parts = sample.propertyId.split('_');
          const pCx = parts.length === 3 ? Number(parts[1]) : Math.floor(sx / OPEN_WORLD_CHUNK_SIZE);
          const pCz = parts.length === 3 ? Number(parts[2]) : Math.floor(sz / OPEN_WORLD_CHUNK_SIZE);
          const spec = this.heightfield.getChunkPropertySpec(pCx, pCz);
          const sym =
            spec?.archetype === 'grand_pagoda_shrine'
              ? 'P'
              : spec?.archetype === 'hamlet_village'
                ? 'V'
                : spec?.archetype === 'forest_hermit_hut'
                  ? 'C'
                  : spec?.archetype === 'ancient_ruins'
                    ? 'R'
                    : spec?.archetype === 'watchtower_outpost'
                      ? 'T'
                      : spec?.archetype === 'river_crossing'
                        ? 'B'
                        : 'H';
          line += sym;
        } else if (sample.isWater) {
          line += '~';
        } else if (sample.height > 4.2) {
          line += '^';
        } else if (sample.surfaceType === 'dirt') {
          line += ':';
        } else {
          line += BIOME_DEFINITIONS[sample.biome].minimapChar;
        }
      }
      lines.push(line);
    }

    return lines.join('\n');
  }

  public setGrassGlyphMode(mode: 'I' | 'I|i' | 'I|/\\'): void {
    for (const chunk of this.chunks.values()) {
      chunk.grassField?.setGlyphMode(mode);
    }
  }

  public setGrassOverlapDensity(density: number): void {
    for (const chunk of this.chunks.values()) {
      chunk.grassField?.setOverlapDensity(density);
    }
  }

  public setFoliageOverlapEnabled(enabled: boolean): void {
    for (const chunk of this.chunks.values()) {
      chunk.canopyCloud?.setVisible(enabled);
    }
  }

  /**
   * Zero-GC 32×32 topographic minimap snapshot around (playerX, playerZ):
   * - `grid`: 0 = grass, 1 = water, 2 = road, 3 = rock/cliff
   * - `structures`: loaded settlements / shrines / ruins within range
   * - `landmarks`: nearby roadside lanterns, campfires, braziers, and marked landmark
   */
  private pushMinimapStructure(x: number, z: number, type: string, name: string): void {
    const idx = this.minimapStructuresOut.length;
    let slot = this.minimapStructuresPool[idx];
    if (!slot) {
      slot = { x: 0, z: 0, type: '', name: '' };
      this.minimapStructuresPool.push(slot);
    }
    slot.x = x;
    slot.z = z;
    slot.type = type;
    slot.name = name;
    this.minimapStructuresOut.push(slot);
  }

  private pushMinimapLandmark(
    x: number,
    z: number,
    kind: MinimapLandmarkMarker['kind']
  ): void {
    const idx = this.minimapLandmarksOut.length;
    let slot = this.minimapLandmarksPool[idx];
    if (!slot) {
      slot = { x: 0, z: 0, kind: 'lantern' };
      this.minimapLandmarksPool.push(slot);
    }
    slot.x = x;
    slot.z = z;
    slot.kind = kind;
    this.minimapLandmarksOut.push(slot);
  }

  public getMinimapSnapshot(playerX: number, playerZ: number, radius = 64): MinimapSnapshot {
    const safeRadius = sampleMinimapTopographyInto(
      this.heightfield,
      playerX,
      playerZ,
      radius,
      this.minimapGrid,
      this.terrainSampleScratch,
      MINIMAP_GRID_SIZE
    );

    this.minimapStructuresOut.length = 0;
    this.minimapLandmarksOut.length = 0;

    const structLimitSq = (safeRadius * 1.35) ** 2;
    const landmarkLimitSq = (safeRadius * 1.15) ** 2;

    for (const chunk of this.chunks.values()) {
      const prop = chunk.property;
      if (prop) {
        const dx = prop.centerX - playerX;
        const dz = prop.centerZ - playerZ;
        if (dx * dx + dz * dz <= structLimitSq) {
          this.pushMinimapStructure(prop.centerX, prop.centerZ, prop.archetype, prop.name);
        }
      }
      for (let i = 0; i < chunk.markers.length; i++) {
        const m = chunk.markers[i];
        const dx = m.x - playerX;
        const dz = m.z - playerZ;
        if (dx * dx + dz * dz <= landmarkLimitSq) {
          this.pushMinimapLandmark(m.x, m.z, m.kind);
        }
      }
      for (let i = 0; i < chunk.braziers.length; i++) {
        const b = chunk.braziers[i];
        const dx = b.x - playerX;
        const dz = b.z - playerZ;
        if (dx * dx + dz * dz <= landmarkLimitSq) {
          this.pushMinimapLandmark(b.x, b.z, 'brazier');
        }
      }
    }

    // Continental landmarks: Kuroji Imperial City landmarks, Forest Mirror Lake, Ports & Bridges within view radius
    if (playerX * playerX + playerZ * playerZ <= structLimitSq) {
      this.pushMinimapStructure(0, 0, 'imperial_capital', 'Capital Imperial');
    }
    for (let i = 0; i < CITY_LANDMARKS.length; i++) {
      const lm = CITY_LANDMARKS[i];
      const dx = lm.x - playerX;
      const dz = lm.z - playerZ;
      if (dx * dx + dz * dz <= structLimitSq) {
        this.pushMinimapStructure(lm.x, lm.z, lm.id, lm.name);
      }
    }
    const mainLake = this.heightfield.hydrology.mainLake;
    const lakeDx = mainLake.centerX - playerX;
    const lakeDz = mainLake.centerZ - playerZ;
    if (lakeDx * lakeDx + lakeDz * lakeDz <= structLimitSq) {
      this.pushMinimapStructure(
        mainLake.centerX,
        mainLake.centerZ,
        'mirror_lake',
        'Lago Espelho'
      );
    }
    for (let i = 0; i < CONTINENT_PORTS.length; i++) {
      const p = CONTINENT_PORTS[i];
      const dx = p.x - playerX;
      const dz = p.z - playerZ;
      if (dx * dx + dz * dz <= structLimitSq) {
        this.pushMinimapStructure(p.x, p.z, 'harbor_port', p.name);
      }
    }
    const hydroBridges = this.heightfield.hydrology.getBridges();
    for (let i = 0; i < hydroBridges.length; i++) {
      const b = hydroBridges[i];
      const dx = b.x - playerX;
      const dz = b.z - playerZ;
      if (dx * dx + dz * dz <= structLimitSq) {
        this.pushMinimapStructure(b.x, b.z, 'river_crossing', b.name);
      }
    }

    if (this.markedLandmark) {
      this.pushMinimapLandmark(this.markedLandmark.x, this.markedLandmark.z, 'marked');
    }

    this.minimapSnapshotScratch.radius = safeRadius;
    this.minimapSnapshotScratch.centerX = playerX;
    this.minimapSnapshotScratch.centerZ = playerZ;
    return this.minimapSnapshotScratch;
  }

  public setWaterEnvironmentState(
    sunDir: THREE.Vector3,
    moonDir: THREE.Vector3,
    dayFactor: number,
    rainIntensity: number,
    skyTopColor: THREE.Color,
    skyHorizonColor: THREE.Color
  ): void {
    (this.waterMaterial.uniforms.uSunDir.value as THREE.Vector3).copy(sunDir);
    (this.waterMaterial.uniforms.uMoonDir.value as THREE.Vector3).copy(moonDir);
    this.waterMaterial.uniforms.uDayFactor.value = Math.max(0, Math.min(1, dayFactor));
    this.waterMaterial.uniforms.uRainIntensity.value = Math.max(0, Math.min(1, rainIntensity));
    (this.waterMaterial.uniforms.uSkyTopColor.value as THREE.Color).copy(skyTopColor);
    (this.waterMaterial.uniforms.uSkyHorizonColor.value as THREE.Color).copy(skyHorizonColor);
  }

  public setWindIntensity(intensity: number): void {
    this.windIntensity = Math.max(0, Math.min(3.0, intensity));
    this.waterMaterial.uniforms.uWindStrength.value = this.windIntensity;
    this.reedShrubMaterial.uniforms.uWindStrength.value = this.windIntensity;
    this.cinematicProps.setWindStrength(this.windIntensity * 0.72);
    for (const chunk of this.chunks.values()) {
      chunk.grassField?.setWindIntensity(this.windIntensity);
      chunk.canopyCloud?.setWindIntensity(this.windIntensity);
    }
  }

  public setCityArtificialLightLevel(level: number): void {
    this.imperialCity.setArtificialLightLevel(level);
  }

  public setWireframe(wireframe: boolean): void {
    this.wireframeEnabled = wireframe;
    this.terrainMaterial.wireframe = wireframe;
    this.waterMaterial.wireframe = wireframe;
    this.stoneMaterial.wireframe = wireframe;
    this.timberMaterial.wireframe = wireframe;
    this.roofSlateMaterial.wireframe = wireframe;
    this.emissiveFx.setWireframe(wireframe);
    this.cinematicProps.setWireframe(wireframe);
    this.imperialCity.setWireframe(wireframe);
    this.barkMaterial.wireframe = wireframe;
    this.rockMaterial.wireframe = wireframe;
    this.reedShrubMaterial.wireframe = wireframe;
    for (const chunk of this.chunks.values()) {
      chunk.grassField?.setWireframe(wireframe);
      chunk.canopyCloud?.setWireframe(wireframe);
    }
  }

  public getBiomeAt(worldX: number, worldZ: number): BiomeId {
    return this.heightfield.sampleTerrainInto(worldX, worldZ, this.terrainSampleScratch).biome;
  }

  public getLoadedChunkKeys(): string[] {
    return Array.from(this.chunks.keys());
  }

  public forEachLoadedChunk(
    cb: (key: string, chunkX: number, chunkZ: number) => void
  ): void {
    for (const chunk of this.chunks.values()) {
      cb(chunk.key, chunk.chunkX, chunk.chunkZ);
    }
  }

  public setLanternEmissiveFactor(factor: number): void {
    const clamped = Math.max(0, Math.min(1, factor));
    this.lanternLitMaterial.emissiveIntensity = 0.25 + clamped * 2.15;
  }

  public getPendingQueueLength(): number {
    return this.pendingBuildQueue.length;
  }

  public triggerWaterRipple(
    x: number,
    z: number,
    elapsedTime: number,
    strength = 1.0,
    minInterval = 0.14
  ): void {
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

  public setPlayerWaterState(
    x: number,
    y: number,
    z: number,
    yaw: number,
    speed: number,
    glow = 0
  ): void {
    if (this.disposed) return;
    (this.waterMaterial.uniforms.uPlayerPos.value as THREE.Vector3).set(x, y, z);
    (this.waterMaterial.uniforms.uPlayerFacing.value as THREE.Vector2).set(Math.sin(yaw), Math.cos(yaw));
    this.waterMaterial.uniforms.uPlayerSpeed.value = speed;
    this.waterMaterial.uniforms.uPlayerGlow.value = glow;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const chunk of this.chunks.values()) {
      this.unloadChunk(chunk);
    }
    this.chunks.clear();
    this.pendingBuildQueue.length = 0;
    this.pendingKeys.clear();
    this.discoveredProperties.clear();
    this.minimapStructuresOut.length = 0;
    this.minimapLandmarksOut.length = 0;

    this.trunkGeo.dispose();
    this.rockGeo.dispose();
    this.lanternCoreGeo.dispose();
    this.gateDoorGeo.dispose();
    this.bellBodyGeo.dispose();
    this.reedShrubGeo.dispose();
    this.steppingStoneGeo.dispose();
    this.roadLanternFrameGeo.dispose();
    this.campfireRingGeo.dispose();
    this.terrainMaterial.dispose();
    this.waterMaterial.dispose();
    this.stoneMaterial.dispose();
    this.timberMaterial.dispose();
    this.roofSlateMaterial.dispose();
    this.emissiveFx.dispose();
    this.cinematicProps.dispose();
    this.imperialCity.dispose();
    this.lanternLitMaterial.dispose();
    this.lanternUnlitMaterial.dispose();
    this.bellBronzeMaterial.dispose();
    this.barkMaterial.dispose();
    this.rockMaterial.dispose();
    this.reedShrubMaterial.dispose();
    if (this.ownsPbrTextures) {
      this.pbrTextures.dispose();
    }
    if (this.ownsSurfaceBundle) {
      this.surfaceBundle.dispose();
    }
    this.group.clear();
  }
}
