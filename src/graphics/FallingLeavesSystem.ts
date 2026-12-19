import * as THREE from 'three';
import { GlyphAtlasGenerator } from './GlyphAtlasGenerator';
import { BIOME_DEFINITIONS, BiomeId, sampleShadowForestVariant } from '../world/BiomeSystem';
import { OPEN_WORLD_CHUNK_SIZE } from '../world/TerrainHeightfield';
import {
  FOREST_LAKE_CENTER,
  FOREST_LAKE_RADIUS,
  TerrainHeightfield,
  createTerrainSample,
} from '../world/TerrainHeightfield';

const _dummy = new THREE.Object3D();
const _tmpColor = new THREE.Color();
const _sampleScratch = createTerrainSample();

interface LeafParticle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rotX: number;
  rotY: number;
  rotZ: number;
  spinY: number;
  spinZ: number;
  scale: number;
  glyphIdx: number;
  settled: boolean;
  settledChunkKey: string;
  settleTimer: number;
  isSnow: boolean;
  colorSeed: number;
}

export interface FallingLeavesOptions {
  /** Optional foliage glyph atlas for crisp ASCII leaf/flake cards (falls back cleanly when omitted). */
  foliageAtlas?: GlyphAtlasGenerator;
  /** Maximum settled decal leaves per 48×48 m chunk to prevent ground clutter. */
  maxSettledPerChunk?: number;
  /** Optional predicate returning true for paved urban concrete that shouldn't spawn forest leaves. */
  isUrbanConcrete?: (x: number, z: number) => boolean;
}

const LEAF_VERT = /* glsl */ `
  attribute float aGlyphIdx;

  varying vec2 vUv;
  varying float vGlyphIdx;
  varying vec3 vColor;
  varying float vViewDist;

  void main() {
    vUv = uv;
    vGlyphIdx = aGlyphIdx;
    #ifdef USE_INSTANCING_COLOR
      vColor = instanceColor;
    #else
      vColor = vec3(0.65, 0.78, 0.56);
    #endif
    vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
    vViewDist = length(cameraPosition - wp.xyz);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const LEAF_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uFoliageAtlas;
  uniform float uAtlasCount;
  uniform vec3 uFogColor;
  uniform float uFogDensity;

  varying vec2 vUv;
  varying float vGlyphIdx;
  varying vec3 vColor;
  varying float vViewDist;

  void main() {
    vec2 safeUv = mix(vec2(0.06), vec2(0.94), vUv);
    float u = (floor(vGlyphIdx) + safeUv.x) / max(uAtlasCount, 1.0);
    float raw = texture2D(uFoliageAtlas, vec2(u, safeUv.y)).r;
    float mask = smoothstep(0.24, 0.56, raw);
    if (mask < 0.24) discard;

    float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vViewDist * vViewDist);
    vec3 finalCol = mix(vColor * (0.72 + 0.36 * mask), uFogColor, clamp(fogFactor, 0.0, 0.92));
    gl_FragColor = vec4(finalCol, mask * 0.94);
  }
`;

/**
 * Pure habitat check: returns true only when a biome supports falling leaves or snow flurries.
 * Explicitly forbids leaves in `desert`, treeless `coastal_beach`, and non-park urban concrete.
 */
export function isValidLeafHabitat(biome: BiomeId): boolean {
  const def = BIOME_DEFINITIONS[biome];
  return def.hasFallingLeaves || def.hasSnowFlurries;
}

/**
 * 1-draw-call pooled `InstancedMesh` falling leaves & snow flurries system (Module 5):
 * - Spawns ONLY in valid habitats (woodlands, shadow forest, plains, wetlands, savanna, snowy highlands).
 * - Never spawns leaves in `desert`, `coastal_beach`, or paved non-park urban concrete.
 * - Varies ASCII glyph index, size, rotation, color, and fluttering wind-driven trajectory.
 * - Heavy rain modestly boosts leaf shedding while capping active density for readability.
 * - Accumulates settled leaves along road edges / trails with a strict per-chunk cap (zero GC).
 */
export class FallingLeavesSystem {
  public readonly mesh: THREE.InstancedMesh;
  private readonly geometry: THREE.PlaneGeometry;
  private readonly material: THREE.Material;
  private readonly shaderMaterial: THREE.ShaderMaterial | null;
  private readonly glyphArray: Float32Array;
  private readonly glyphAttr: THREE.InstancedBufferAttribute;
  private readonly particles: LeafParticle[] = [];
  private readonly heightfield: TerrainHeightfield;
  private readonly maxSettledPerChunk: number;
  private readonly settledCountByChunk = new Map<string, number>();
  private readonly isUrbanConcrete?: (x: number, z: number) => boolean;
  private readonly atlasCount: number;
  private activeCount = 0;
  private settledTotal = 0;
  private rng = 0x3b129c77;
  private disposed = false;

  constructor(heightfield: TerrainHeightfield, count = 170, options: FallingLeavesOptions = {}) {
    this.heightfield = heightfield;
    this.maxSettledPerChunk = Math.max(1, options.maxSettledPerChunk ?? 10);
    this.isUrbanConcrete = options.isUrbanConcrete;
    this.atlasCount = options.foliageAtlas ? options.foliageAtlas.glyphCount : 1;

    this.geometry = new THREE.PlaneGeometry(0.28, 0.22);
    this.glyphArray = new Float32Array(count);
    this.glyphAttr = new THREE.InstancedBufferAttribute(this.glyphArray, 1);
    this.geometry.setAttribute('aGlyphIdx', this.glyphAttr);

    if (options.foliageAtlas) {
      this.shaderMaterial = new THREE.ShaderMaterial({
        vertexShader: LEAF_VERT,
        fragmentShader: LEAF_FRAG,
        side: THREE.DoubleSide,
        transparent: true,
        depthWrite: false,
        toneMapped: false,
        uniforms: {
          uFoliageAtlas: { value: options.foliageAtlas.screenTexture },
          uAtlasCount: { value: this.atlasCount },
          uFogColor: { value: new THREE.Color(0x060e18) },
          uFogDensity: { value: 0.017 },
        },
      });
      this.material = this.shaderMaterial;
    } else {
      this.shaderMaterial = null;
      this.material = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.92,
        depthWrite: false,
        toneMapped: false,
      });
    }

    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, count);
    this.mesh.frustumCulled = false;
    this.mesh.userData.skipNormalPass = true;
    this.mesh.userData.skipWaterReflection = true;

    for (let i = 0; i < count; i++) {
      const p: LeafParticle = {
        x: 0,
        y: -200,
        z: 0,
        vx: 0,
        vy: -0.9,
        vz: 0,
        rotX: 0,
        rotY: 0,
        rotZ: 0,
        spinY: 1.5,
        spinZ: 1.2,
        scale: 1,
        glyphIdx: i % Math.max(1, this.atlasCount),
        settled: false,
        settledChunkKey: '',
        settleTimer: 0,
        isSnow: false,
        colorSeed: this.rand(),
      };
      this.particles.push(p);
      this.glyphArray[i] = p.glyphIdx;
    }
    this.glyphAttr.needsUpdate = true;
  }

  private rand(): number {
    let x = this.rng;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rng = x >>> 0;
    return this.rng / 4294967296;
  }

  private releaseSettled(p: LeafParticle): void {
    if (!p.settled) return;
    p.settled = false;
    this.settledTotal = Math.max(0, this.settledTotal - 1);
    if (p.settledChunkKey) {
      const prev = this.settledCountByChunk.get(p.settledChunkKey) ?? 0;
      if (prev <= 1) {
        this.settledCountByChunk.delete(p.settledChunkKey);
      } else {
        this.settledCountByChunk.set(p.settledChunkKey, prev - 1);
      }
      p.settledChunkKey = '';
    }
  }

  private trySettle(p: LeafParticle, groundY: number): boolean {
    const cx = Math.floor(p.x / OPEN_WORLD_CHUNK_SIZE);
    const cz = Math.floor(p.z / OPEN_WORLD_CHUNK_SIZE);
    const key = `${cx},${cz}`;
    const existing = this.settledCountByChunk.get(key) ?? 0;
    if (existing >= this.maxSettledPerChunk) {
      return false;
    }
    const sample = this.heightfield.sampleTerrainInto(p.x, p.z, _sampleScratch);
    if (sample.isWater) return false;

    // Bias settled persistence along road/trail margins and woodland floors
    p.y = groundY + 0.036;
    p.settled = true;
    p.settledChunkKey = key;
    p.settleTimer = sample.roadWeight > 0.25 ? 4.8 + this.rand() * 3.0 : 3.2 + this.rand() * 2.4;
    this.settledCountByChunk.set(key, existing + 1);
    this.settledTotal++;
    return true;
  }

  private respawnParticle(
    p: LeafParticle,
    centerX: number,
    centerZ: number,
    biome: BiomeId,
    rainIntensity: number,
    initialSpread = false
  ): void {
    this.releaseSettled(p);
    const def = BIOME_DEFINITIONS[biome];
    const allowLeaves = def.hasFallingLeaves;
    const allowSnow = def.hasSnowFlurries;

    if (!allowLeaves && !allowSnow) {
      p.y = -200;
      p.settleTimer = 1.5 + this.rand() * 2.0;
      return;
    }

    // Try up to 4 candidate spots so leaves stay off paved urban concrete & water
    let spawnX = centerX;
    let spawnZ = centerZ;
    let validSpot = false;
    for (let attempt = 0; attempt < 4; attempt++) {
      const r = Math.sqrt(this.rand()) * 26.0;
      const ang = this.rand() * Math.PI * 2;
      const tx = centerX + Math.cos(ang) * r;
      const tz = centerZ + Math.sin(ang) * r;
      if (this.isUrbanConcrete && this.isUrbanConcrete(tx, tz)) continue;
      spawnX = tx;
      spawnZ = tz;
      validSpot = true;
      break;
    }
    if (!validSpot) {
      p.y = -200;
      p.settleTimer = 1.0 + this.rand() * 1.5;
      return;
    }

    p.x = spawnX;
    p.z = spawnZ;
    const groundY = this.heightfield.getHeight(p.x, p.z);
    p.y = groundY + (initialSpread ? 0.6 + this.rand() * 8.5 : 5.2 + this.rand() * 6.2);
    p.vx = (this.rand() - 0.5) * 0.6;
    const rainFallBoost = 1.0 + Math.min(0.45, rainIntensity * 0.35);
    p.vy = (allowSnow ? -(1.1 + this.rand() * 0.85) : -(0.62 + this.rand() * 0.62)) * rainFallBoost;
    p.vz = (this.rand() - 0.5) * 0.6;
    p.rotX = this.rand() * Math.PI * 2;
    p.rotY = this.rand() * Math.PI * 2;
    p.rotZ = this.rand() * Math.PI * 2;
    p.spinY = (this.rand() - 0.5) * 4.4;
    p.spinZ = (this.rand() - 0.5) * 3.8;
    p.scale = allowSnow ? 0.58 + this.rand() * 0.42 : 0.82 + this.rand() * 0.66;
    p.glyphIdx = Math.floor(this.rand() * Math.max(1, this.atlasCount));
    p.isSnow = allowSnow;
    p.settleTimer = 0;
  }

  public setFog(fogColor: THREE.Color, fogDensity: number): void {
    if (!this.shaderMaterial) return;
    (this.shaderMaterial.uniforms.uFogColor.value as THREE.Color).copy(fogColor);
    this.shaderMaterial.uniforms.uFogDensity.value = Math.max(0, fogDensity);
  }

  public setWireframe(wireframe: boolean): void {
    if (this.shaderMaterial) this.shaderMaterial.wireframe = wireframe;
    else (this.material as THREE.MeshBasicMaterial).wireframe = wireframe;
  }

  public update(
    dt: number,
    elapsedTime: number,
    playerX: number,
    playerZ: number,
    biome: BiomeId,
    windDirX: number,
    windDirZ: number,
    windSpeed: number,
    rainIntensity = 0
  ): void {
    if (this.disposed) return;
    const safeDt = Math.max(0, Math.min(dt, 0.05));
    const clampedRain = Math.max(0, Math.min(1, rainIntensity));
    const def = BIOME_DEFINITIONS[biome];
    const activeBiome = def.hasFallingLeaves || def.hasSnowFlurries;

    // Rain modestly increases shedding fraction (capped at 100% pool so never visual noise)
    const densityCap = activeBiome
      ? Math.min(
          this.particles.length,
          Math.max(
            12,
            Math.round(this.particles.length * Math.min(1.0, 0.72 + clampedRain * 0.28))
          )
        )
      : 0;

    let liveNow = 0;

    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      const allowedByBudget = i < densityCap;

      if (p.y < -150) {
        if (activeBiome && allowedByBudget) {
          p.settleTimer -= safeDt * (1.0 + clampedRain * 0.65);
          if (p.settleTimer <= 0) {
            this.respawnParticle(p, playerX, playerZ, biome, clampedRain, false);
          }
        }
        _dummy.position.set(0, -200, 0);
        _dummy.scale.set(0.0001, 0.0001, 0.0001);
        _dummy.updateMatrix();
        this.mesh.setMatrixAt(i, _dummy.matrix);
        continue;
      }

      if (p.settled) {
        p.settleTimer -= safeDt;
        const dx = p.x - playerX;
        const dz = p.z - playerZ;
        if (p.settleTimer <= 0 || dx * dx + dz * dz > 34 * 34 || !activeBiome) {
          this.respawnParticle(p, playerX, playerZ, biome, clampedRain, false);
        }
        const fadeScale = Math.min(1, Math.max(0.01, p.settleTimer / 0.8)) * p.scale;
        _dummy.position.set(p.x, p.y, p.z);
        _dummy.rotation.set(-Math.PI * 0.5, p.rotY, 0);
        _dummy.scale.set(fadeScale, fadeScale, fadeScale);
        _dummy.updateMatrix();
        this.mesh.setMatrixAt(i, _dummy.matrix);
        this.glyphArray[i] = p.glyphIdx;
        if (p.y > -150) liveNow++;
        continue;
      }

      const flutter = Math.sin(elapsedTime * 3.1 + i * 0.73) * (0.48 + windSpeed * 0.14);
      p.x += (windDirX * windSpeed * 1.18 + flutter * 0.48 + p.vx) * safeDt;
      p.z += (windDirZ * windSpeed * 1.18 - flutter * 0.36 + p.vz) * safeDt;
      p.y += p.vy * safeDt;
      p.rotX += p.spinZ * safeDt;
      p.rotY += p.spinY * safeDt;
      p.rotZ += flutter * 1.8 * safeDt;

      const groundY = this.heightfield.getHeight(p.x, p.z);
      if (p.y <= groundY + 0.04) {
        if (p.isSnow || !allowedByBudget || !this.trySettle(p, groundY)) {
          this.respawnParticle(p, playerX, playerZ, biome, clampedRain, false);
        }
      } else {
        const dx = p.x - playerX;
        const dz = p.z - playerZ;
        if (dx * dx + dz * dz > 34 * 34) {
          this.respawnParticle(p, playerX, playerZ, biome, clampedRain, false);
        }
      }

      // Color tint by biome, ecological forest sub-variant, and snow vs. autumn/sakura/emerald leaves
      if (p.isSnow) {
        _tmpColor.setRGB(0.84, 0.92, 1.0);
      } else if (biome === 'shadow_forest') {
        const variant = sampleShadowForestVariant(p.x, p.z, this.heightfield.seed);
        if (variant === 'temperate_woodland') {
          if (p.colorSeed < 0.45) _tmpColor.setHex(0xe87b64);
          else if (p.colorSeed < 0.78) _tmpColor.setHex(0xd9a14a);
          else _tmpColor.setHex(0x63a672);
        } else if (variant === 'bamboo_grove') {
          _tmpColor.setHex(p.colorSeed < 0.65 ? 0x5ca874 : 0x8cc268);
        } else {
          _tmpColor.setHex(
            p.colorSeed < 0.55 ? 0x4e8c68 : p.colorSeed < 0.82 ? 0x86a85c : 0xc87d44
          );
        }
      } else if (biome === 'savanna') {
        _tmpColor.setHex(p.colorSeed < 0.55 ? 0xd4a448 : 0x9c823a);
      } else {
        _tmpColor.setHex(
          p.colorSeed < 0.5 ? 0x4e8c68 : p.colorSeed < 0.8 ? 0x86a85c : 0xc87d44
        );
      }
      this.mesh.setColorAt(i, _tmpColor);
      this.glyphArray[i] = p.glyphIdx;

      _dummy.position.set(p.x, p.y, p.z);
      _dummy.rotation.set(p.rotX, p.rotY, p.rotZ);
      _dummy.scale.set(p.scale, p.scale, p.scale);
      _dummy.updateMatrix();
      this.mesh.setMatrixAt(i, _dummy.matrix);
      if (p.y > -150) liveNow++;
    }

    this.activeCount = liveNow;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.glyphAttr.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  public getCount(): number {
    return this.particles.length;
  }

  public getActiveCount(): number {
    return this.activeCount;
  }

  public getSettledCount(): number {
    return this.settledTotal;
  }

  public getMaxSettledPerChunk(): number {
    return this.maxSettledPerChunk;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.settledCountByChunk.clear();
    this.settledTotal = 0;
    this.activeCount = 0;
    this.mesh.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }
}

const PUDDLE_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vWorldPos;
  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const PUDDLE_FRAG = /* glsl */ `
  precision highp float;

  uniform float uTime;
  uniform float uPuddleLevel;
  uniform float uRainIntensity;
  uniform vec3 uSkyColor;
  uniform vec3 uAccentColor;
  uniform vec3 uFogColor;
  uniform float uFogDensity;

  varying vec2 vUv;
  varying vec3 vWorldPos;

  float hash21(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.43);
    return fract(p.x * p.y);
  }

  void main() {
    if (uPuddleLevel < 0.04) discard;
    vec2 centered = (vUv - 0.5) * 2.0;
    float ang = atan(centered.y, centered.x);
    float wobble = sin(ang * 3.0 + vWorldPos.x * 0.7) * 0.12 + cos(ang * 2.0 - vWorldPos.z * 0.6) * 0.09;
    float radial = length(centered) + wobble;
    float radiusCut = mix(0.28, 0.96, uPuddleLevel);
    float mask = 1.0 - smoothstep(radiusCut * 0.62, radiusCut, radial);
    if (mask < 0.02) discard;

    float ripple = 0.0;
    if (uRainIntensity > 0.08) {
      float life = fract(uTime * 0.82 + hash21(floor(vWorldPos.xz * 0.45)) * 5.7);
      float ringR = life * 0.72;
      float ring = exp(-pow((length(centered) - ringR) / 0.055, 2.0)) * (1.0 - life) * smoothstep(0.0, 0.08, life);
      ripple = ring * uRainIntensity;
    }

    vec3 mirrorBase = mix(vec3(0.02, 0.04, 0.07), uSkyColor * 0.58 + uAccentColor * 0.24, 0.52);
    vec3 col = mirrorBase + vec3(0.55, 0.74, 0.92) * ripple * 0.65;

    float vDist = length(cameraPosition - vWorldPos);
    float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vDist * vDist);
    col = mix(col, uFogColor, clamp(fogFactor, 0.0, 0.92));

    gl_FragColor = vec4(col, mask * uPuddleLevel * 0.72);
  }
`;

/**
 * Legacy fallback puddle overlay retained for compatibility; `OpenWorldScene` uses the new
 * chunk-streamed ASCII `PuddleSystem` (`src/graphics/PuddleSystem.ts`).
 */
export class RainPuddlesOverlay {
  public readonly mesh: THREE.InstancedMesh;
  private readonly geometry: THREE.PlaneGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly heightfield: TerrainHeightfield;
  private readonly capacity: number;
  private lastAnchorX = Number.NaN;
  private lastAnchorZ = Number.NaN;
  private disposed = false;

  constructor(heightfield: TerrainHeightfield, capacity = 48) {
    this.heightfield = heightfield;
    this.capacity = capacity;
    this.geometry = new THREE.PlaneGeometry(3.4, 3.4);
    this.geometry.rotateX(-Math.PI * 0.5);

    this.material = new THREE.ShaderMaterial({
      vertexShader: PUDDLE_VERT,
      fragmentShader: PUDDLE_FRAG,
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
        uFogColor: { value: new THREE.Color(0x060e18) },
        uFogDensity: { value: 0.017 },
      },
    });

    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, capacity);
    this.mesh.frustumCulled = false;
    this.mesh.userData.skipNormalPass = true;
    this.mesh.userData.skipWaterReflection = true;
  }

  private rebuildAround(anchorX: number, anchorZ: number): void {
    const cellStep = 6.5;
    const baseCellX = Math.floor(anchorX / cellStep);
    const baseCellZ = Math.floor(anchorZ / cellStep);
    let idx = 0;

    for (let dz = -4; dz <= 4 && idx < this.capacity; dz++) {
      for (let dx = -4; dx <= 4 && idx < this.capacity; dx++) {
        const cx = baseCellX + dx;
        const cz = baseCellZ + dz;
        const h = Math.sin(cx * 127.1 + cz * 311.7) * 43758.5453;
        const frac = h - Math.floor(h);
        if (frac < 0.34) continue;

        const wx = (cx + 0.25 + (frac - 0.34) * 0.7) * cellStep;
        const wz = (cz + 0.25 + ((frac * 3.7) % 0.5)) * cellStep;
        if (
          Math.hypot(wx - FOREST_LAKE_CENTER.x, wz - FOREST_LAKE_CENTER.z) <
          FOREST_LAKE_RADIUS + 3.5
        ) {
          continue;
        }
        const s = this.heightfield.sampleTerrainInto(wx, wz, _sampleScratch);
        if (s.isWater || s.slope > 0.24) continue;

        const scaleX = 0.72 + ((frac * 1.1) % 0.85);
        const scaleZ = 0.65 + ((frac * 1.7) % 0.75);
        _dummy.position.set(wx, s.height + 0.035, wz);
        _dummy.rotation.set(0, frac * Math.PI * 2, 0);
        _dummy.scale.set(scaleX, 1, scaleZ);
        _dummy.updateMatrix();
        this.mesh.setMatrixAt(idx++, _dummy.matrix);
      }
    }

    for (let i = idx; i < this.capacity; i++) {
      _dummy.position.set(0, -200, 0);
      _dummy.scale.set(0.0001, 0.0001, 0.0001);
      _dummy.updateMatrix();
      this.mesh.setMatrixAt(i, _dummy.matrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  public update(
    elapsedTime: number,
    playerX: number,
    playerZ: number,
    puddleLevel: number,
    rainIntensity: number,
    skyColor: THREE.Color,
    accentColor: THREE.Color,
    fogColor: THREE.Color,
    fogDensity: number
  ): void {
    if (this.disposed) return;
    this.mesh.visible = puddleLevel >= 0.04;
    if (!this.mesh.visible) return;

    this.material.uniforms.uTime.value = elapsedTime;
    this.material.uniforms.uPuddleLevel.value = puddleLevel;
    this.material.uniforms.uRainIntensity.value = rainIntensity;
    (this.material.uniforms.uSkyColor.value as THREE.Color).copy(skyColor);
    (this.material.uniforms.uAccentColor.value as THREE.Color).copy(accentColor);
    (this.material.uniforms.uFogColor.value as THREE.Color).copy(fogColor);
    this.material.uniforms.uFogDensity.value = fogDensity;

    if (
      !Number.isFinite(this.lastAnchorX) ||
      Math.hypot(playerX - this.lastAnchorX, playerZ - this.lastAnchorZ) > 9.5
    ) {
      this.lastAnchorX = playerX;
      this.lastAnchorZ = playerZ;
      this.rebuildAround(playerX, playerZ);
    }
  }

  public getCapacity(): number {
    return this.capacity;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.mesh.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }
}
