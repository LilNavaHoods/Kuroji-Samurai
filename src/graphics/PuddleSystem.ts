import * as THREE from 'three';
import { GlyphAtlasGenerator } from './GlyphAtlasGenerator';
import {
  OPEN_WORLD_CHUNK_SIZE,
  OPEN_WORLD_WATER_LEVEL,
  TerrainHeightfield,
  createTerrainSample,
} from '../world/TerrainHeightfield';
import { hash2DInt, mulberry32 } from '../world/WorldSeed';
import { createCityRoadSample } from '../world/city/CityRoadNetwork';

export interface PuddleSpotSpec {
  chunkKey: string;
  x: number;
  y: number;
  z: number;
  scaleX: number;
  scaleZ: number;
  rotationY: number;
  /** Organic shape perturbation seed `[0, 100)`. */
  shapeSeed: number;
  /** Local wetness threshold `[0, 0.65]` below which this shallower puddle dries first. */
  dryThreshold: number;
  /** True when placed on an urban asphalt street or rural trail depression. */
  isRoadSurface: boolean;
}

export interface PuddleSystemOptions {
  heightfield: TerrainHeightfield;
  waterAtlas?: GlyphAtlasGenerator;
  /** Max pooled puddle instances rendered simultaneously in 1 draw call. */
  maxVisiblePuddles?: number;
  /** Max deterministic chunk entries retained in the streaming cache. */
  maxCachedChunks?: number;
  /** Max puddles allowed per 48×48 m chunk. */
  maxPerChunk?: number;
  /** Optional predicate to exclude dynamic bridge decks. */
  isBridgeDeck?: (x: number, z: number) => boolean;
}

const PUDDLE_SAMPLE_SCRATCH = createTerrainSample();
const CITY_ROAD_SCRATCH = createCityRoadSample();
const _dummy = new THREE.Object3D();

const PUDDLE_ASCII_VERT = /* glsl */ `
  attribute vec2 aPuddleMeta; // x: shapeSeed, y: dryThreshold

  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec2 vPuddleMeta;
  varying float vViewDist;

  void main() {
    vUv = uv;
    vPuddleMeta = aPuddleMeta;
    vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vViewDist = length(cameraPosition - wp.xyz);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const PUDDLE_ASCII_FRAG = /* glsl */ `
  precision highp float;

  uniform float uTime;
  uniform float uPuddleLevel;
  uniform float uRainIntensity;
  uniform vec3 uSkyColor;
  uniform vec3 uAccentColor;
  uniform vec3 uLightDir;
  uniform vec3 uFogColor;
  uniform float uFogDensity;
  uniform sampler2D uWaterAtlas;
  uniform float uWaterGlyphCount;
  uniform float uHasWaterAtlas;

  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec2 vPuddleMeta;
  varying float vViewDist;

  float hash21(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.43);
    return fract(p.x * p.y);
  }

  float sampleAsciiGlyph(float glyphIdx, vec2 cellUv) {
    if (uHasWaterAtlas < 0.5) return 0.5;
    vec2 safeUv = mix(vec2(0.08), vec2(0.92), cellUv);
    float clamped = floor(clamp(glyphIdx, 0.0, max(uWaterGlyphCount - 1.0, 0.0)));
    float u = (clamped + safeUv.x) / max(uWaterGlyphCount, 1.0);
    return smoothstep(0.26, 0.56, texture2D(uWaterAtlas, vec2(u, safeUv.y)).r);
  }

  void main() {
    // Each puddle dries/fills smoothly relative to its own local dryThreshold
    float localWet = smoothstep(vPuddleMeta.y, min(1.0, vPuddleMeta.y + 0.38), uPuddleLevel);
    if (localWet < 0.03) discard;

    // Multi-lobe organic contour (never uniform circles)
    vec2 centered = (vUv - 0.5) * 2.0;
    float ang = atan(centered.y, centered.x);
    float sd = vPuddleMeta.x;
    float wobble =
      sin(ang * 3.0 + sd * 1.7) * 0.14 +
      cos(ang * 2.0 - sd * 2.3) * 0.11 +
      sin(ang * 5.0 + sd * 0.9) * 0.055;
    float radial = length(centered) + wobble;
    float radiusCut = mix(0.22, 0.95, localWet);
    float mask = 1.0 - smoothstep(radiusCut * 0.58, radiusCut, radial);
    if (mask < 0.02) discard;

    // ASCII cell quantization aligned to world XZ
    vec2 cellScale = vec2(8.4, 5.8);
    vec2 cellGrid = vWorldPos.xz * cellScale;
    vec2 cellId = floor(cellGrid);
    vec2 cellUv = fract(cellGrid);

    // Subtle raindrop concentric ring response inside puddle
    float ripple = 0.0;
    if (uRainIntensity > 0.06) {
      vec2 dropCell = floor(vWorldPos.xz * 0.95 + sd * 0.1);
      vec2 dropLocal = fract(vWorldPos.xz * 0.95 + sd * 0.1) - 0.5;
      float dropPhase = fract(uTime * (0.72 + uRainIntensity * 0.48) + hash21(dropCell) * 7.31);
      float ringR = dropPhase * 0.44;
      float d = length(dropLocal);
      float ring = exp(-pow((d - ringR) / 0.045, 2.0)) * (1.0 - dropPhase) * smoothstep(0.0, 0.08, dropPhase);
      float activeDrop = step(mix(0.68, 0.22, clamp(uRainIntensity, 0.0, 1.0)), hash21(dropCell + 11.7));
      ripple = ring * uRainIntensity * activeDrop;
    }

    // Approximate Fresnel sky reflection + directional sun/moon specular glint
    vec3 viewDir = normalize(cameraPosition - vWorldPos);
    float fresnel = pow(1.0 - clamp(viewDir.y, 0.0, 1.0), 2.4);
    vec3 lightDir = normalize(uLightDir);
    vec3 halfVec = normalize(lightDir + viewDir);
    float waveJitter = sin(cellId.x * 0.8 + cellId.y * 1.1 - uTime * 2.2) * 0.045;
    vec3 puddleNormal = normalize(vec3(waveJitter, 1.0, waveJitter * 0.7));
    float spec = pow(max(dot(puddleNormal, halfVec), 0.0), 48.0);

    vec3 baseWater = vec3(0.015, 0.032, 0.058);
    vec3 reflectedEnv = uSkyColor * (0.42 + 0.36 * fresnel) + uAccentColor * (0.16 + 0.18 * fresnel);
    vec3 col = mix(baseWater, reflectedEnv, 0.54);

    // Subtle ASCII shimmer & ripple glyphs (keeps Kuroji surface-space aesthetic readable!)
    float glyphEnergy = clamp(fresnel * 0.45 + spec * 0.95 + ripple * 0.85, 0.0, 1.0);
    if (glyphEnergy > 0.14) {
      float maxIdx = max(uWaterGlyphCount - 1.0, 1.0);
      float gIdx = 1.0 + floor(clamp(glyphEnergy, 0.0, 0.98) * min(maxIdx - 1.0, 6.0));
      float gMask = sampleAsciiGlyph(gIdx, cellUv);
      vec3 gTint = mix(uAccentColor * 0.85 + vec3(0.25, 0.35, 0.45), vec3(0.92, 0.97, 1.0), clamp(spec + ripple * 0.6, 0.0, 1.0));
      col = mix(col, gTint, gMask * glyphEnergy * 0.72);
    }

    float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vViewDist * vViewDist);
    col = mix(col, uFogColor, clamp(fogFactor, 0.0, 0.94));

    gl_FragColor = vec4(col, mask * localWet * 0.74);
  }
`;

/**
 * Deterministic per-chunk puddle placement helper (pure, zero WebGL dependency so unit tests can
 * validate terrain depression, shoreline, slope, building-pad, sidewalk & lake exclusions directly).
 */
export function computeChunkPuddleSpecs(
  chunkX: number,
  chunkZ: number,
  heightfield: TerrainHeightfield,
  maxPerChunk = 12,
  isBridgeDeck?: (x: number, z: number) => boolean
): PuddleSpotSpec[] {
  const key = `${chunkX},${chunkZ}`;
  const rng = mulberry32(hash2DInt(chunkX, chunkZ, (heightfield.seed ^ 0x51a9d317) | 0));
  const minX = chunkX * OPEN_WORLD_CHUNK_SIZE;
  const minZ = chunkZ * OPEN_WORLD_CHUNK_SIZE;
  const results: PuddleSpotSpec[] = [];

  // Candidate grid jittered deterministically inside the 48×48 m chunk
  const gridSteps = 6;
  const stepSize = OPEN_WORLD_CHUNK_SIZE / gridSteps;

  for (let gz = 0; gz < gridSteps && results.length < maxPerChunk; gz++) {
    for (let gx = 0; gx < gridSteps && results.length < maxPerChunk; gx++) {
      const wx = minX + (gx + 0.2 + rng() * 0.6) * stepSize;
      const wz = minZ + (gz + 0.2 + rng() * 0.6) * stepSize;

      // Never overlap the Forest Mirror Lake basin or dynamic bridge decks
      if (heightfield.hydrology.isInsideMainLake(wx, wz, 3.0)) continue;
      if (isBridgeDeck && isBridgeDeck(wx, wz)) continue;

      const s = heightfield.sampleTerrainInto(wx, wz, PUDDLE_SAMPLE_SCRATCH);
      if (s.isWater || s.height <= OPEN_WORLD_WATER_LEVEL + 0.06) continue;
      if (s.slope > 0.22) continue;
      if (s.padBlend > 0.28) continue;

      // Inside Kuroji Imperial City: allow puddles ONLY on asphalt roads & open parks;
      // strictly exclude raised sidewalks and building lots!
      let isCityRoad = false;
      const inCity = heightfield.cityDistricts.isInsideCity(wx, wz, -2);
      if (inCity) {
        const road = heightfield.cityRoads.sampleCityRoadInto(wx, wz, CITY_ROAD_SCRATCH);
        const parkW = heightfield.cityDistricts.sampleParkWeight(wx, wz);
        if (road.sidewalkMask > 0.2) continue;
        if (road.carriagewayMask > 0.6) {
          isCityRoad = true;
        } else if (parkW > 0.45) {
          // Open park grass/basin ok if flat
          if (s.slope > 0.14) continue;
        } else {
          // Exclude building lots & hard courtyards
          continue;
        }
      }

      // Compute local depression score by comparing center against 4 cardinal neighbors (2.8m)
      const avgNeighborH =
        (heightfield.getHeight(wx + 2.8, wz) +
          heightfield.getHeight(wx - 2.8, wz) +
          heightfield.getHeight(wx, wz + 2.8) +
          heightfield.getHeight(wx, wz - 2.8)) *
        0.25;
      const isDepression = avgNeighborH - s.height > 0.015;
      const nearWaterMargin = s.height < OPEN_WORLD_WATER_LEVEL + 0.95;
      const isRoadSurface = isCityRoad || s.roadWeight > 0.55;

      // Only spawn puddles where water naturally accumulates
      const eligible = isDepression || nearWaterMargin || isRoadSurface || s.slope <= 0.11;
      if (!eligible) continue;

      const chance = isDepression
        ? 0.72
        : isRoadSurface
          ? 0.58
          : nearWaterMargin
            ? 0.62
            : 0.26;
      if (rng() > chance) continue;

      const scaleX = isRoadSurface ? 1.15 + rng() * 0.95 : 1.0 + rng() * 1.45;
      const scaleZ = isRoadSurface ? 0.85 + rng() * 0.85 : 0.92 + rng() * 1.35;
      // Deeper depressions / road gutters form earlier and evaporate last
      const dryThreshold = isDepression
        ? 0.04 + rng() * 0.18
        : isRoadSurface
          ? 0.10 + rng() * 0.22
          : nearWaterMargin
            ? 0.08 + rng() * 0.22
            : 0.24 + rng() * 0.34;

      results.push({
        chunkKey: key,
        x: wx,
        y: s.height + (isCityRoad ? 0.072 : 0.032),
        z: wz,
        scaleX,
        scaleZ,
        rotationY: rng() * Math.PI * 2,
        shapeSeed: rng() * 97.3,
        dryThreshold,
        isRoadSurface,
      });
    }
  }

  return results;
}

/**
 * Chunk-streamed, single-draw-call ASCII Post-Rain Puddle System (Module 5).
 * - Deterministic per chunk `(chunkX, chunkZ)` and world seed.
 * - Bounded LRU-like chunk cache ensures unloading frees slots with zero VRAM/heap leaks.
 * - Updates strictly via uniforms (zero shader recompilation across weather changes).
 */
export class PuddleSystem {
  public readonly mesh: THREE.InstancedMesh;

  private readonly heightfield: TerrainHeightfield;
  private readonly geometry: THREE.PlaneGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly metaArray: Float32Array;
  private readonly metaAttr: THREE.InstancedBufferAttribute;
  private readonly maxVisible: number;
  private readonly maxCachedChunks: number;
  private readonly maxPerChunk: number;
  private readonly isBridgeDeck?: (x: number, z: number) => boolean;

  private readonly chunkCache = new Map<string, PuddleSpotSpec[]>();
  private readonly activeChunks = new Set<string>();
  private readonly visiblePool: PuddleSpotSpec[] = [];
  private lastRebuildX = Number.NaN;
  private lastRebuildZ = Number.NaN;
  private dirty = true;
  private disposed = false;

  constructor(options: PuddleSystemOptions) {
    this.heightfield = options.heightfield;
    this.maxVisible = Math.max(8, options.maxVisiblePuddles ?? 120);
    this.maxCachedChunks = Math.max(1, options.maxCachedChunks ?? 48);
    this.maxPerChunk = Math.max(2, options.maxPerChunk ?? 12);
    this.isBridgeDeck = options.isBridgeDeck;

    this.geometry = new THREE.PlaneGeometry(2.8, 2.8);
    this.geometry.rotateX(-Math.PI * 0.5);

    this.metaArray = new Float32Array(this.maxVisible * 2);
    this.metaAttr = new THREE.InstancedBufferAttribute(this.metaArray, 2);
    this.geometry.setAttribute('aPuddleMeta', this.metaAttr);

    const hasAtlas = Boolean(options.waterAtlas);
    this.material = new THREE.ShaderMaterial({
      vertexShader: PUDDLE_ASCII_VERT,
      fragmentShader: PUDDLE_ASCII_FRAG,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
      toneMapped: false,
      uniforms: {
        uTime: { value: 0 },
        uPuddleLevel: { value: 0 },
        uRainIntensity: { value: 0 },
        uSkyColor: { value: new THREE.Color(0x1f3d56) },
        uAccentColor: { value: new THREE.Color(0x38bdf8) },
        uLightDir: { value: new THREE.Vector3(0.4, 0.7, -0.5).normalize() },
        uFogColor: { value: new THREE.Color(0x060e18) },
        uFogDensity: { value: 0.017 },
        uWaterAtlas: { value: options.waterAtlas?.screenTexture ?? null },
        uWaterGlyphCount: { value: options.waterAtlas?.glyphCount ?? 1 },
        uHasWaterAtlas: { value: hasAtlas ? 1.0 : 0.0 },
      },
    });

    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, this.maxVisible);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.mesh.userData.skipNormalPass = true;
    this.mesh.userData.skipWaterReflection = true;
  }

  public onChunkLoaded(chunkKey: string, chunkX: number, chunkZ: number): void {
    if (this.disposed) return;
    let list = this.chunkCache.get(chunkKey);
    if (!list) {
      list = computeChunkPuddleSpecs(
        chunkX,
        chunkZ,
        this.heightfield,
        this.maxPerChunk,
        this.isBridgeDeck
      );
      if (this.chunkCache.size >= this.maxCachedChunks) {
        let evictKey: string | undefined;
        for (const cachedKey of this.chunkCache.keys()) {
          if (!this.activeChunks.has(cachedKey)) {
            evictKey = cachedKey;
            break;
          }
        }
        if (evictKey === undefined) {
          evictKey = this.chunkCache.keys().next().value;
        }
        if (evictKey !== undefined) {
          this.chunkCache.delete(evictKey);
        }
      }
      this.chunkCache.set(chunkKey, list);
    } else {
      // Refresh insertion order for simple LRU eviction
      this.chunkCache.delete(chunkKey);
      this.chunkCache.set(chunkKey, list);
    }
    this.activeChunks.add(chunkKey);
    this.dirty = true;
  }

  public onChunkUnloaded(chunkKey: string): void {
    if (this.disposed) return;
    if (this.activeChunks.delete(chunkKey)) {
      this.dirty = true;
    }
  }

  private rebuildInstanceBuffer(focusX: number, focusZ: number): void {
    this.visiblePool.length = 0;
    const maxDistSq = 92 * 92;

    for (const key of this.activeChunks) {
      const spots = this.chunkCache.get(key);
      if (!spots) continue;
      for (let i = 0; i < spots.length; i++) {
        const sp = spots[i];
        const dx = sp.x - focusX;
        const dz = sp.z - focusZ;
        if (dx * dx + dz * dz <= maxDistSq) {
          this.visiblePool.push(sp);
        }
      }
    }

    if (this.visiblePool.length > this.maxVisible) {
      this.visiblePool.sort((a, b) => {
        const da = (a.x - focusX) * (a.x - focusX) + (a.z - focusZ) * (a.z - focusZ);
        const db = (b.x - focusX) * (b.x - focusX) + (b.z - focusZ) * (b.z - focusZ);
        return da - db;
      });
    }

    const count = Math.min(this.maxVisible, this.visiblePool.length);
    for (let i = 0; i < count; i++) {
      const sp = this.visiblePool[i];
      _dummy.position.set(sp.x, sp.y, sp.z);
      _dummy.rotation.set(0, sp.rotationY, 0);
      _dummy.scale.set(sp.scaleX, 1, sp.scaleZ);
      _dummy.updateMatrix();
      this.mesh.setMatrixAt(i, _dummy.matrix);
      this.metaArray[i * 2 + 0] = sp.shapeSeed;
      this.metaArray[i * 2 + 1] = sp.dryThreshold;
    }

    this.mesh.count = count;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.metaAttr.needsUpdate = true;
    this.lastRebuildX = focusX;
    this.lastRebuildZ = focusZ;
    this.dirty = false;
  }

  public update(
    elapsedTime: number,
    playerX: number,
    playerZ: number,
    puddleLevel: number,
    rainIntensity: number,
    skyColor: THREE.Color,
    accentColor: THREE.Color,
    lightDir: THREE.Vector3,
    fogColor: THREE.Color,
    fogDensity: number
  ): void {
    if (this.disposed) return;

    const clampedWet = Math.max(0, Math.min(1, puddleLevel));
    this.material.uniforms.uTime.value = elapsedTime;
    this.material.uniforms.uPuddleLevel.value = clampedWet;
    this.material.uniforms.uRainIntensity.value = Math.max(0, Math.min(1, rainIntensity));
    (this.material.uniforms.uSkyColor.value as THREE.Color).copy(skyColor);
    (this.material.uniforms.uAccentColor.value as THREE.Color).copy(accentColor);
    (this.material.uniforms.uLightDir.value as THREE.Vector3).copy(lightDir);
    (this.material.uniforms.uFogColor.value as THREE.Color).copy(fogColor);
    this.material.uniforms.uFogDensity.value = Math.max(0, fogDensity);

    if (clampedWet < 0.04) {
      this.mesh.visible = false;
      return;
    }

    const movedFar =
      !Number.isFinite(this.lastRebuildX) ||
      (playerX - this.lastRebuildX) * (playerX - this.lastRebuildX) +
        (playerZ - this.lastRebuildZ) * (playerZ - this.lastRebuildZ) >
        24 * 24;
    if (this.dirty || movedFar) {
      this.rebuildInstanceBuffer(playerX, playerZ);
    }
    this.mesh.visible = this.mesh.count > 0;
  }

  public setWireframe(wireframe: boolean): void {
    this.material.wireframe = wireframe;
  }

  public getActiveChunkCount(): number {
    return this.activeChunks.size;
  }

  public getCachedChunkCount(): number {
    return this.chunkCache.size;
  }

  public getVisiblePuddleCount(): number {
    return this.mesh.count;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.activeChunks.clear();
    this.chunkCache.clear();
    this.visiblePool.length = 0;
    this.mesh.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }
}
