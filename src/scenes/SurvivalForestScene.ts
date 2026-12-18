import * as THREE from 'three';
import { createNoise2D } from 'simplex-noise';
import type { InteractionSfx } from '../audio/InteractionSfx';
import { EventBus, KurojiEventMap } from '../core/EventBus';
import { GAME_CONFIG, SceneId } from '../core/GameConfig';
import { InputManager } from '../engine/InputManager';
import { IGameScene } from '../engine/SceneManager';
import { ThirdPersonCamera } from '../engine/ThirdPersonCamera';
import { Player } from '../gameplay/player/Player';
import { PlayerController } from '../gameplay/player/PlayerController';
import { CylinderObstacle, PlayerMovement } from '../gameplay/player/PlayerMovement';
import { PlayerStateMachine } from '../gameplay/player/PlayerStateMachine';
import { SurvivalManager } from '../gameplay/survival/SurvivalManager';
import { AsciiMaterialFactory } from '../graphics/AsciiMaterialFactory';
import { AsciiSpellVfx } from '../graphics/AsciiSpellVfx';
import { AsciiSurfaceMaterial, SceneLightRegistry } from '../graphics/AsciiSurfaceMaterial';
import { DustAndSparksSystem } from '../graphics/DustAndSparksSystem';
import {
  AuraPreset,
  CrimsonAbilityHandle,
  EmissiveFxBuilder,
  MergeGeometryEntry,
  mergeNormalizedGeometries,
  SlashTrailHandle,
} from '../graphics/EmissiveFxBuilder';
import { GlyphAtlasGenerator, SurfaceAtlasBundle } from '../graphics/GlyphAtlasGenerator';
import { AtmosphericParticlesSystem, GlyphParticleSystem } from '../graphics/GlyphParticleSystem';
import {
  CanopyPadSpec,
  CharacterCanopyCloud,
  CharacterGrassField,
  PlayerFollowGrassCarpet,
} from '../graphics/OrganicFoliageSystem';
import { ProceduralTextureLibrary } from '../graphics/ProceduralTextureLibrary';
import { RenderMode } from '../graphics/Renderer';
import { CHUNK_SIZE } from '../graphics/TestSceneBuilder';
import { GrassGlyphMode, SpellKey } from '../graphics/asciiMath';

function createSeededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createFacetedRockGeometry(seed: number): THREE.BufferGeometry {
  const rng = createSeededRng(seed);
  const geo = new THREE.DodecahedronGeometry(1.0, 1);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);
    const wobble = 0.8 + (Math.sin(vx * 3.7 + vy * 2.3) * 0.12 + rng() * 0.12);
    const flattenY = vy < 0 ? 0.55 : 0.85;
    pos.setXYZ(i, vx * wobble, vy * wobble * flattenY, vz * wobble);
  }
  geo.computeVertexNormals();
  return geo;
}

// Pre-allocated scratch helpers (zero GC inside update loop)
const _dummy = new THREE.Object3D();
const _tmpColor = new THREE.Color();

export interface SurvivalForestSceneOptions {
  webglRenderer: THREE.WebGLRenderer;
  isSoftwareGl: boolean;
  input: InputManager;
  eventBus: EventBus<KurojiEventMap>;
  interactionSfx?: InteractionSfx;
}

/**
 * Nocturnal Micro-HD Pure-ASCII + Layer-2 3D Character Playable Survival Forest Scene (`/?scene=survival`).
 * Features 6,000+ overlapping 3D `I` grass characters reacting physically to the player's footsteps,
 * 3D overlapping pine canopy characters across 38 trees, and merged architecture (< 40 total draw calls).
 */
export class SurvivalForestScene implements IGameScene {
  public readonly id: SceneId = 'survival';
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  public readonly survivalManager: SurvivalManager;

  private readonly interactionSfx?: InteractionSfx;
  private readonly atlas: GlyphAtlasGenerator;
  private readonly foliageAtlas: GlyphAtlasGenerator;
  private readonly spellAtlas: GlyphAtlasGenerator;
  private readonly surfaceBundle: SurfaceAtlasBundle;
  private readonly pbrTextures: ProceduralTextureLibrary;
  private readonly lightRegistry: SceneLightRegistry;
  private readonly materialFactory: AsciiMaterialFactory;
  private readonly thirdPersonCamera: ThirdPersonCamera;
  private readonly player: Player;
  private readonly playerMovement: PlayerMovement;
  private readonly playerController: PlayerController;
  private readonly grassField: CharacterGrassField;
  private readonly grassCarpet: PlayerFollowGrassCarpet;
  private readonly canopyCloud: CharacterCanopyCloud;
  private readonly glyphParticles: GlyphParticleSystem;
  private readonly atmosphere: AtmosphericParticlesSystem;
  private readonly dustAndSparks: DustAndSparksSystem;
  private readonly emissiveFx: EmissiveFxBuilder;
  private readonly crimsonAbility: CrimsonAbilityHandle;
  private readonly slashFx: SlashTrailHandle;
  private readonly spellVfx: AsciiSpellVfx;
  private readonly debugGroup: THREE.Group;
  private readonly fog: THREE.FogExp2;

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly surfaceMaterials: AsciiSurfaceMaterial[] = [];
  private readonly instancedMeshes: THREE.InstancedMesh[] = [];
  private readonly debugDisposables: Array<{ dispose: () => void }> = [];
  private readonly lanternLights: Array<{
    id: string;
    baseIntensity: number;
    phase: number;
  }> = [];
  private readonly bladePosScratch = new THREE.Vector3();
  private readonly eventUnsubs: Array<() => void> = [];

  private auraPreset: AuraPreset = 'GOLDEN_FLAME';
  private lastActiveSpellDataset = '';
  private lastSpellQReadyDataset = '';
  private lastSpellEReadyDataset = '';
  private lastSpellRReadyDataset = '';
  private disposed = false;

  constructor(options: SurvivalForestSceneOptions) {
    this.interactionSfx = options.interactionSfx;
    const cfg = GAME_CONFIG.forest;
    const rng = createSeededRng(cfg.seed);
    const terrainNoise = createNoise2D(createSeededRng(cfg.seed + 101));

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x030508);
    this.fog = new THREE.FogExp2(0x030508, cfg.fogDensity);
    this.scene.fog = this.fog;

    const hemiLight = new THREE.HemisphereLight(0x284e6c, 0x090c10, 0.58);
    this.scene.add(hemiLight);

    const moonLight = new THREE.DirectionalLight(0x9ec5e8, 1.24);
    moonLight.position.set(-14, 24, 11);
    this.scene.add(moonLight);

    const maxAnisotropy = Math.min(8, options.webglRenderer.capabilities.getMaxAnisotropy());
    this.atlas = new GlyphAtlasGenerator({ maxAnisotropy });
    this.foliageAtlas = GlyphAtlasGenerator.createFoliageGlyphAtlas(maxAnisotropy);
    this.spellAtlas = GlyphAtlasGenerator.createSpellGlyphAtlas(maxAnisotropy);
    this.surfaceBundle = GlyphAtlasGenerator.createSurfaceAtlasBundle(maxAnisotropy);
    this.pbrTextures = new ProceduralTextureLibrary({ maxAnisotropy, size: 512 });
    this.lightRegistry = new SceneLightRegistry();
    this.lightRegistry.setDirectionalLight(new THREE.Vector3(-14, 24, 11), 0x9ec5e8, 1.24);
    this.lightRegistry.setHemisphereLight(0x284e6c, 0x090c10, 0.58);
    this.lightRegistry.setFog(0x030508, cfg.fogDensity);

    this.materialFactory = new AsciiMaterialFactory(this.atlas, this.lightRegistry);

    const trackGeo = <T extends THREE.BufferGeometry>(geo: T): T => {
      this.geometries.push(geo);
      return geo;
    };
    const trackSurfaceMat = (mat: AsciiSurfaceMaterial): AsciiSurfaceMaterial => {
      this.surfaceMaterials.push(mat);
      return mat;
    };

    const getTerrainHeight = (x: number, z: number): number => {
      const dist = Math.hypot(x, z);
      const clearingBlend = THREE.MathUtils.smoothstep(dist, 4.5, 13.0);
      const rolling =
        terrainNoise(x * 0.055, z * 0.055) * 1.45 +
        terrainNoise(x * 0.14 + 7.1, z * 0.14 - 3.4) * 0.35;
      return rolling * clearingBlend;
    };

    const resolveZoneName = (x: number, z: number): string => {
      const dist = Math.hypot(x, z);
      if (dist <= cfg.sanctuaryRadius) return 'CLAREIRA DO SANTUÁRIO';
      if (z < -10) return 'BOSQUE NORTE';
      if (z > 10) return 'TRILHA SUL';
      if (x < -10) return 'MATA OCIDENTAL';
      if (x > 10) return 'PENHASCO ORIENTAL';
      return 'FLORESTA NOTURNA';
    };

    const obstacles: CylinderObstacle[] = [];

    // --- 1. Rolling Forest Terrain (1 DC) ---
    const groundGeo = trackGeo(
      new THREE.PlaneGeometry(
        cfg.terrainSize,
        cfg.terrainSize,
        cfg.terrainSegments,
        cfg.terrainSegments
      )
    );
    groundGeo.rotateX(-Math.PI * 0.5);
    const gPos = groundGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < gPos.count; i++) {
      const gx = gPos.getX(i);
      const gz = gPos.getZ(i);
      gPos.setY(i, getTerrainHeight(gx, gz));
    }
    groundGeo.computeVertexNormals();

    const groundMat = trackSurfaceMat(
      new AsciiSurfaceMaterial({
        atlas: this.surfaceBundle.stoneAtlas,
        lightRegistry: this.lightRegistry,
        preset: 'terrainDark',
        pbrSet: this.pbrTextures.terrainSoilMossRock,
        normalScale: 0.85,
        triplanarScale: 5.2,
      })
    );
    this.scene.add(new THREE.Mesh(groundGeo, groundMat));

    // --- 2. Batched Torii Archway + 5 Stone Lantern Beacons (2 DCs total instead of 25!) ---
    const structureMat = trackSurfaceMat(
      new AsciiSurfaceMaterial({
        atlas: this.surfaceBundle.stoneAtlas,
        lightRegistry: this.lightRegistry,
        preset: 'darkTimber',
        pbrSet: this.pbrTextures.darkTimber,
        normalScale: 0.92,
      })
    );
    const lanternCoreMat = this.materialFactory.getOrCreate('EFFECT', {
      primaryColor: 0xffc65e,
      emissiveLift: 1.35,
    });

    const structureEntries: MergeGeometryEntry[] = [];
    const emissiveEntries: MergeGeometryEntry[] = [];

    const toriiY = getTerrainHeight(0, -7.5);
    const toriiPillarGeo = new THREE.CylinderGeometry(0.24, 0.3, 4.6, 8);
    const topBeamGeo = new THREE.BoxGeometry(6.4, 0.42, 0.55);
    const lowerBeamGeo = new THREE.BoxGeometry(5.2, 0.26, 0.36);
    const tabletGeo = new THREE.BoxGeometry(0.55, 0.8, 0.22);

    structureEntries.push(
      { geometry: toriiPillarGeo, matrix: new THREE.Matrix4().makeTranslation(-2.3, toriiY + 2.3, -7.5) },
      { geometry: toriiPillarGeo, matrix: new THREE.Matrix4().makeTranslation(2.3, toriiY + 2.3, -7.5) },
      { geometry: topBeamGeo, matrix: new THREE.Matrix4().makeTranslation(0, toriiY + 4.55, -7.5) },
      { geometry: lowerBeamGeo, matrix: new THREE.Matrix4().makeTranslation(0, toriiY + 3.65, -7.5) }
    );
    emissiveEntries.push({
      geometry: tabletGeo,
      matrix: new THREE.Matrix4().makeTranslation(0, toriiY + 4.1, -7.5),
    });

    obstacles.push({ x: -2.3, z: -7.5, radius: 0.42 });
    obstacles.push({ x: 2.3, z: -7.5, radius: 0.42 });

    const lanternCoords: Array<{ id: string; x: number; z: number; color: number }> = [
      { id: 'forestLanternCenter', x: -3.2, z: -2.4, color: 0xffb347 },
      { id: 'forestLanternEast', x: 3.6, z: -3.2, color: 0xff9633 },
      { id: 'forestLanternNorth', x: 0.0, z: -11.5, color: 0xffb347 },
      { id: 'forestLanternWest', x: -11.5, z: 3.5, color: 0x74c8eb },
      { id: 'forestLanternSouth', x: 7.5, z: 9.2, color: 0xff9633 },
    ];

    const lBaseGeo = new THREE.CylinderGeometry(0.32, 0.42, 0.32, 6);
    const lShaftGeo = new THREE.CylinderGeometry(0.14, 0.18, 1.15, 6);
    const lCoreGeo = new THREE.BoxGeometry(0.36, 0.44, 0.36);
    const lRoofGeo = new THREE.ConeGeometry(0.58, 0.38, 6);

    for (let i = 0; i < lanternCoords.length; i++) {
      const spec = lanternCoords[i];
      const ly = getTerrainHeight(spec.x, spec.z);

      structureEntries.push(
        { geometry: lBaseGeo, matrix: new THREE.Matrix4().makeTranslation(spec.x, ly + 0.16, spec.z) },
        { geometry: lShaftGeo, matrix: new THREE.Matrix4().makeTranslation(spec.x, ly + 0.85, spec.z) },
        { geometry: lRoofGeo, matrix: new THREE.Matrix4().makeTranslation(spec.x, ly + 2.02, spec.z) }
      );
      emissiveEntries.push({
        geometry: lCoreGeo,
        matrix: new THREE.Matrix4().makeTranslation(spec.x, ly + 1.62, spec.z),
      });

      obstacles.push({ x: spec.x, z: spec.z, radius: 0.48 });

      const baseIntensity = i < 3 ? 2.15 : 1.75;
      this.lightRegistry.registerPointLight({
        id: spec.id,
        position: new THREE.Vector3(spec.x, ly + 1.72, spec.z),
        color: spec.color,
        intensity: baseIntensity,
        distance: 15.0,
        decay: 1.5,
      });
      this.lanternLights.push({
        id: spec.id,
        baseIntensity,
        phase: i * 1.9 + 0.3,
      });
    }

    const mergedStructures = trackGeo(mergeNormalizedGeometries(structureEntries, false));
    const mergedEmissives = trackGeo(mergeNormalizedGeometries(emissiveEntries, false));
    toriiPillarGeo.dispose();
    topBeamGeo.dispose();
    lowerBeamGeo.dispose();
    tabletGeo.dispose();
    lBaseGeo.dispose();
    lShaftGeo.dispose();
    lCoreGeo.dispose();
    lRoofGeo.dispose();

    this.scene.add(new THREE.Mesh(mergedStructures, structureMat));
    this.scene.add(new THREE.Mesh(mergedEmissives, lanternCoreMat));

    // --- 3. Forest Pine Trunks (1 InstancedMesh DC, Layer 1) + 3D Character Canopies (1 DC, Layer 2) ---
    const trunkMat = trackSurfaceMat(
      new AsciiSurfaceMaterial({
        atlas: this.surfaceBundle.barkAtlas,
        lightRegistry: this.lightRegistry,
        preset: 'barkAscii',
        pbrSet: this.pbrTextures.bark,
        normalScale: 1.08,
        mappingMode: 'uv',
        tileScale: [8, 6],
      })
    );
    const trunkGeo = trackGeo(new THREE.CylinderGeometry(0.18, 0.36, 4.4, 7));
    trunkGeo.translate(0, 2.2, 0);

    const treePositions: Array<{ x: number; y: number; z: number; scale: number; rotY: number }> = [];
    for (let attempt = 0; attempt < cfg.treeCount * 16 && treePositions.length < cfg.treeCount; attempt++) {
      const angle = rng() * Math.PI * 2;
      const radius = 7.2 + Math.sqrt(rng()) * 19.5;
      const tx = Math.cos(angle) * radius;
      const tz = Math.sin(angle) * radius;

      if (Math.hypot(tx, tz) < 6.8) continue;
      if (Math.abs(tx) < 3.4 && tz < 3.0 && tz > -14.5) continue;

      let tooClose = false;
      for (let j = 0; j < obstacles.length; j++) {
        if (Math.hypot(tx - obstacles[j].x, tz - obstacles[j].z) < 3.3) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;

      const scale = 0.82 + rng() * 0.72;
      const ty = getTerrainHeight(tx, tz);
      treePositions.push({ x: tx, y: ty, z: tz, scale, rotY: rng() * Math.PI * 2 });
      obstacles.push({ x: tx, z: tz, radius: 0.46 * scale });
    }

    const trunksMesh = new THREE.InstancedMesh(trunkGeo, trunkMat, treePositions.length);
    const canopyPads: CanopyPadSpec[] = [];

    for (let i = 0; i < treePositions.length; i++) {
      const tp = treePositions[i];
      _dummy.position.set(tp.x, tp.y - 0.15, tp.z);
      _dummy.rotation.set((rng() - 0.5) * 0.08, tp.rotY, (rng() - 0.5) * 0.08);
      _dummy.scale.set(tp.scale, tp.scale * (0.9 + rng() * 0.25), tp.scale);
      _dummy.updateMatrix();
      trunksMesh.setMatrixAt(i, _dummy.matrix);

      const barkShade = 0.8 + rng() * 0.35;
      _tmpColor.setRGB(barkShade, barkShade * 0.94, barkShade * 0.88);
      trunksMesh.setColorAt(i, _tmpColor);

      // 3 stacked organic canopy character pads per tree
      canopyPads.push(
        { x: tp.x, y: tp.y + 3.1 * tp.scale, z: tp.z, rx: 1.95 * tp.scale, ry: 0.75 * tp.scale, rz: 1.95 * tp.scale },
        { x: tp.x, y: tp.y + 4.45 * tp.scale, z: tp.z, rx: 1.48 * tp.scale, ry: 0.68 * tp.scale, rz: 1.48 * tp.scale },
        { x: tp.x, y: tp.y + 5.65 * tp.scale, z: tp.z, rx: 0.95 * tp.scale, ry: 0.58 * tp.scale, rz: 0.95 * tp.scale }
      );
    }
    trunksMesh.instanceMatrix.needsUpdate = true;
    if (trunksMesh.instanceColor) trunksMesh.instanceColor.needsUpdate = true;
    trunksMesh.computeBoundingSphere();
    this.scene.add(trunksMesh);
    this.instancedMeshes.push(trunksMesh);

    // --- 4. Instanced Faceted Rocks (1 DC) ---
    const rockGeo = trackGeo(createFacetedRockGeometry(cfg.seed + 511));
    const rockMat = trackSurfaceMat(
      new AsciiSurfaceMaterial({
        atlas: this.surfaceBundle.stoneAtlas,
        lightRegistry: this.lightRegistry,
        preset: 'stonePaver',
        baseColor: 0x7b8ea0,
        lumScale: 0.42,
        wetSpecularity: 0.56,
        pbrSet: this.pbrTextures.wetCobbleStone,
        normalScale: 0.95,
      })
    );
    const rockTransforms: Array<{
      x: number;
      y: number;
      z: number;
      sx: number;
      sy: number;
      sz: number;
      rotY: number;
    }> = [];

    for (let attempt = 0; attempt < cfg.rockCount * 14 && rockTransforms.length < cfg.rockCount; attempt++) {
      const angle = rng() * Math.PI * 2;
      const radius = 5.4 + Math.sqrt(rng()) * 21.5;
      const rx = Math.cos(angle) * radius;
      const rz = Math.sin(angle) * radius;

      if (Math.hypot(rx, rz) < 4.8) continue;
      if (Math.abs(rx) < 2.6 && rz < 2.5 && rz > -12.0) continue;

      let overlap = false;
      for (let j = 0; j < obstacles.length; j++) {
        if (Math.hypot(rx - obstacles[j].x, rz - obstacles[j].z) < 2.1) {
          overlap = true;
          break;
        }
      }
      if (overlap) continue;

      const baseScale = 0.55 + rng() * 0.95;
      const sx = baseScale * (0.85 + rng() * 0.45);
      const sy = baseScale * (0.55 + rng() * 0.45);
      const sz = baseScale * (0.85 + rng() * 0.45);
      const ry = getTerrainHeight(rx, rz);

      rockTransforms.push({ x: rx, y: ry, z: rz, sx, sy, sz, rotY: rng() * Math.PI * 2 });
      obstacles.push({ x: rx, z: rz, radius: Math.max(sx, sz) * 0.78 });
    }

    const rocksMesh = new THREE.InstancedMesh(rockGeo, rockMat, rockTransforms.length);
    for (let i = 0; i < rockTransforms.length; i++) {
      const r = rockTransforms[i];
      _dummy.position.set(r.x, r.y + r.sy * 0.28, r.z);
      _dummy.rotation.set((rng() - 0.5) * 0.35, r.rotY, (rng() - 0.5) * 0.35);
      _dummy.scale.set(r.sx, r.sy, r.sz);
      _dummy.updateMatrix();
      rocksMesh.setMatrixAt(i, _dummy.matrix);

      const shade = 0.74 + rng() * 0.36;
      _tmpColor.setRGB(shade * 0.94, shade * 0.98, shade * 1.05);
      rocksMesh.setColorAt(i, _tmpColor);
    }
    rocksMesh.instanceMatrix.needsUpdate = true;
    if (rocksMesh.instanceColor) rocksMesh.instanceColor.needsUpdate = true;
    rocksMesh.computeBoundingSphere();
    this.scene.add(rocksMesh);
    this.instancedMeshes.push(rocksMesh);

    // --- 5. Playable Third-Person Protagonist, Afterimage Trail, Camera & Survival Systems ---
    this.player = new Player(this.materialFactory, {
      lightRegistry: this.lightRegistry,
      heroAtlas: this.surfaceBundle.heroAtlas,
      dashAtlas: this.surfaceBundle.dashAtlas,
      flameAtlas: this.surfaceBundle.flameAtlas,
      pbrTextures: this.pbrTextures,
    });
    this.scene.add(this.player.group);
    this.scene.add(this.player.afterimageGroup);

    this.emissiveFx = new EmissiveFxBuilder(this.lightRegistry);
    this.crimsonAbility = this.emissiveFx.createCrimsonAbility(this.scene);
    this.scene.add(this.crimsonAbility.group);
    this.slashFx = this.emissiveFx.createSlashTrailFx(this.scene, this.spellAtlas);
    this.scene.add(this.slashFx.group);

    this.spellVfx = new AsciiSpellVfx({
      scene: this.scene,
      lightRegistry: this.lightRegistry,
      spellAtlas: this.spellAtlas,
      isSoftwareGl: options.isSoftwareGl,
      groundHeightSampler: getTerrainHeight,
      onNovaDetonate: () => {
        this.thirdPersonCamera.addShake(0.28, 0.36);
        options.eventBus.emit('vfx:chromaticPulse', { strength: 0.015, duration: 0.34 });
        const p = this.playerMovement.position;
        this.dustAndSparks.emitImpactSparks(p.x, p.y + 0.5, p.z, {
          count: 32,
          palette: 'violet',
          speedMin: 5.0,
          speedMax: 11.0,
          upwardBias: 4.0,
        });
      },
      onPillarImpact: () => {
        this.thirdPersonCamera.addShake(0.08, 0.11);
        const p = this.playerMovement.position;
        this.dustAndSparks.emitImpactSparks(
          p.x + Math.sin(this.playerMovement.yaw) * 2.8,
          p.y + 0.25,
          p.z + Math.cos(this.playerMovement.yaw) * 2.8,
          {
            count: 14,
            palette: 'cyan',
            speedMin: 3.4,
            speedMax: 7.4,
            upwardBias: 3.4,
          }
        );
      },
    });
    this.scene.add(this.spellVfx.group);

    this.lightRegistry.registerPointLight({
      id: 'playerCharmLight',
      position: new THREE.Vector3(0, 2.0, 0),
      color: 0xffc66e,
      intensity: 0.95,
      distance: 9.5,
      decay: 1.6,
    });
    this.lightRegistry.registerPointLight({
      id: 'heroBladeFlame',
      position: new THREE.Vector3(0.4, 1.6, 0.2),
      color: 0xff8e36,
      intensity: 0.0,
      distance: 9.5,
      decay: 1.55,
    });
    this.lightRegistry.packLights();

    // --- 6. Layer-2 3D Overlapping Character Grass (`I`s + wildflowers) covering the full map ---
    this.grassField = new CharacterGrassField({
      lightRegistry: this.lightRegistry,
      foliageAtlas: this.foliageAtlas,
      grassCount: options.isSoftwareGl ? 5600 : 12000,
      areaRadius: 31.5,
      maxDrawDistance: 135.0,
      seed: cfg.seed + 733,
      baseColorHex: 0x1a3019,
      tipColorHex: 0x729354,
      getHeight: getTerrainHeight,
      isExcluded: (x: number, z: number): boolean => {
        if (Math.hypot(x, z) < 2.0) return true;
        if (Math.abs(x) < 1.25 && z < 1.0 && z > -10.5) return true;
        return false;
      },
    });
    this.scene.add(this.grassField.mesh);

    this.grassCarpet = new PlayerFollowGrassCarpet({
      lightRegistry: this.lightRegistry,
      foliageAtlas: this.foliageAtlas,
      gridSide: options.isSoftwareGl ? 42 : 58,
      cellSpacing: 0.54,
      seed: cfg.seed + 1907,
      baseColorHex: 0x162b1c,
      tipColorHex: 0x568049,
      getHeight: getTerrainHeight,
      isExcluded: (x: number, z: number): boolean => {
        if (Math.hypot(x, z) < 1.8) return true;
        if (Math.abs(x) < 1.15 && z < 1.0 && z > -10.5) return true;
        return false;
      },
    });
    this.scene.add(this.grassCarpet.mesh);

    this.canopyCloud = new CharacterCanopyCloud({
      lightRegistry: this.lightRegistry,
      foliageAtlas: this.foliageAtlas,
      pads: canopyPads,
      count: options.isSoftwareGl ? 1100 : 1700,
      seed: cfg.seed + 811,
      minHeightY: 2.2,
      heightSpanY: 4.5,
      glyphScale: 0.56,
    });
    this.scene.add(this.canopyCloud.mesh);

    const spawnY = getTerrainHeight(0, 0);
    this.playerMovement = new PlayerMovement(
      { x: 0, y: spawnY, z: 0 },
      getTerrainHeight,
      obstacles
    );
    this.playerMovement.yaw = Math.PI;
    this.grassField.setPlayerPosition(0, spawnY, 0);
    this.grassCarpet.setPlayerPosition(0, spawnY, 0);
    this.lightRegistry.setPlayerWorldPosition(0, spawnY, 0);

    const stateMachine = new PlayerStateMachine(options.eventBus);
    this.thirdPersonCamera = new ThirdPersonCamera(
      16 / 9,
      getTerrainHeight,
      obstacles,
      options.isSoftwareGl,
      { orthographic: true }
    );
    this.thirdPersonCamera.update(0.016, this.playerMovement.position);
    this.camera = this.thirdPersonCamera.camera;

    this.survivalManager = new SurvivalManager(options.eventBus);
    this.playerController = new PlayerController({
      input: options.input,
      player: this.player,
      movement: this.playerMovement,
      stateMachine,
      camera: this.thirdPersonCamera,
      survival: this.survivalManager,
      eventBus: options.eventBus,
      groundHeightSampler: getTerrainHeight,
      slashFx: this.slashFx,
      spellVfx: this.spellVfx,
      zoneResolver: resolveZoneName,
    });

    this.eventUnsubs.push(
      options.eventBus.on('player:interact', ({ x, z }) => {
        if (Math.hypot(x, z) <= cfg.sanctuaryRadius + 2.5) {
          this.survivalManager.vitals.restoreHunger(12);
        }
      }),
      options.eventBus.on('player:footstep', ({ x, z, isRunning }) => {
        const onStonePath = Math.abs(x) < 1.25 && z < 1.0 && z > -10.5;
        const surface = onStonePath ? 'stone' : 'grass';
        this.interactionSfx?.playFootstep(surface, isRunning);
        if (surface === 'grass') {
          this.interactionSfx?.playGrassRustle(isRunning ? 0.95 : 0.55);
        }
      }),
      options.eventBus.on('player:landed', ({ x, y, z, impactSpeed }) => {
        const onStonePath = Math.abs(x) < 1.25 && z < 1.0 && z > -10.5;
        this.interactionSfx?.playLanding(onStonePath ? 'stone' : 'grass', impactSpeed);
        if (impactSpeed > 4.2) {
          this.dustAndSparks.emitImpactSparks(x, y + 0.08, z, {
            count: Math.min(16, Math.round(impactSpeed * 1.4)),
            palette: 'gold',
            speedMin: 1.8,
            speedMax: 4.8,
            upwardBias: 1.9,
            lifeMin: 0.18,
            lifeMax: 0.36,
          });
        }
      }),
      options.eventBus.on('player:attack', ({ step, x, y, z, yaw }) => {
        this.interactionSfx?.playSwordSlash(step);
        this.dustAndSparks.emitImpactSparks(
          x + Math.sin(yaw) * 1.15,
          y + 1.15,
          z + Math.cos(yaw) * 1.15,
          {
            count: step === 3 ? 16 : 9,
            palette: 'flame',
            directionYaw: yaw,
            spread: 0.95,
            speedMin: 3.0,
            speedMax: step === 3 ? 8.6 : 6.4,
          }
        );
      }),
      options.eventBus.on('player:dash', ({ x, y, z, dirX, dirZ }) => {
        this.interactionSfx?.playDashWhoosh();
        this.dustAndSparks.emitImpactSparks(x, y + 0.45, z, {
          count: 10,
          palette: 'steel',
          directionYaw: Math.atan2(-dirX, -dirZ),
          spread: 0.85,
          speedMin: 2.2,
          speedMax: 5.4,
          upwardBias: 1.6,
          lifeMin: 0.16,
          lifeMax: 0.32,
        });
      }),
      options.eventBus.on('combat:spellCast', (payload) => {
        if (payload.type === 'flame_curtain') {
          this.interactionSfx?.playFlameCurtainSfx();
          this.dustAndSparks.emitImpactSparks(
            payload.origin.x + payload.direction.x * 1.6,
            payload.origin.y + 0.9,
            payload.origin.z + payload.direction.z * 1.6,
            {
              count: 22,
              palette: 'flame',
              directionYaw: Math.atan2(payload.direction.x, payload.direction.z),
              spread: 1.1,
              speedMin: 3.8,
              speedMax: 9.2,
            }
          );
        } else if (payload.type === 'spirit_pillars') {
          this.interactionSfx?.playSpiritPillarsSfx();
        } else if (payload.type === 'rune_nova') {
          this.interactionSfx?.playRuneNovaSfx();
        }
      })
    );

    // --- 7. Layer-2 Floating ASCII Flame Particles + Slanted Character Rain & Cyan Spores ---
    this.glyphParticles = new GlyphParticleSystem({
      atlas: this.surfaceBundle.flameAtlas,
      anchorPosition: new THREE.Vector3(0, spawnY + 0.5, -4.5),
      robeParticleCount: 22,
      hatSparkCount: 12,
      seed: cfg.seed + 909,
    });
    this.scene.add(this.glyphParticles.mesh);

    this.atmosphere = new AtmosphericParticlesSystem({
      foliageAtlas: this.foliageAtlas,
      rainCount: options.isSoftwareGl ? 180 : 320,
      rainAreaRadius: 24.0,
      rainHeight: 16.0,
      sporeCount: options.isSoftwareGl ? 28 : 54,
      sporeAnchor: new THREE.Vector3(0, spawnY + 2.4, -6.5),
      sporeRadius: 8.5,
      seed: cfg.seed + 1409,
    });
    this.atmosphere.setRainIntensity(0.25);
    this.scene.add(this.atmosphere.group);

    this.dustAndSparks = new DustAndSparksSystem({
      dustCount: options.isSoftwareGl ? 72 : 140,
      dustHalfExtent: 16.0,
      dustHeightSpan: 6.6,
      maxSparks: options.isSoftwareGl ? 96 : 180,
      groundHeightSampler: getTerrainHeight,
      seed: cfg.seed + 4409,
      maxAnisotropy,
    });
    this.dustAndSparks.setFocusPosition(0, spawnY, 0);
    this.scene.add(this.dustAndSparks.group);

    // --- 8. F1 Debug Overlay Helpers ---
    this.debugGroup = new THREE.Group();
    this.debugGroup.visible = false;

    const grid = new THREE.GridHelper(cfg.terrainSize, 32, 0x38bdf8, 0x1e293b);
    grid.position.y = 0.08;
    this.debugGroup.add(grid);
    this.debugDisposables.push(grid);

    const axes = new THREE.AxesHelper(3.0);
    axes.position.set(0, 0.14, 0);
    this.debugGroup.add(axes);
    this.debugDisposables.push(axes);

    this.scene.add(this.debugGroup);

    this.player.syncTransform(
      this.playerMovement.position,
      this.playerMovement.yaw,
      'IDLE',
      0,
      0.016,
      0
    );
    this.thirdPersonCamera.update(0.016, this.playerMovement.position);
    this.setRenderMode('PURE_ASCII');
  }

  public update(dt: number, elapsedTime: number): void {
    if (this.disposed) return;

    this.playerController.update(dt, elapsedTime);

    // Live radial deflection of overlapping 3D `I` grass characters around the moving player
    const pPos = this.playerMovement.position;
    this.grassField.setPlayerPosition(pPos.x, pPos.y, pPos.z);
    this.grassField.setPlayerVelocity(
      this.playerMovement.velocity.x,
      this.playerMovement.velocity.z
    );
    this.grassCarpet.setPlayerPosition(pPos.x, pPos.y, pPos.z);
    this.grassCarpet.setPlayerVelocity(
      this.playerMovement.velocity.x,
      this.playerMovement.velocity.z
    );
    this.lightRegistry.setPlayerWorldPosition(pPos.x, pPos.y, pPos.z);

    const charmPos = this.player.getLanternLightPosition();
    const charmFlicker =
      1.0 +
      Math.sin(elapsedTime * 5.8) * 0.048 +
      Math.sin(elapsedTime * 13.4 + 0.7) * 0.024 +
      Math.sin(elapsedTime * 21.2) * 0.01;
    this.lightRegistry.updatePointLight('playerCharmLight', charmPos, 0.95 * charmFlicker);

    const bladeIgnite = this.player.getWeaponCombatIntensity();
    this.player.getBladeLightPosition(this.bladePosScratch);
    const bladeFlicker = 1.0 + Math.sin(elapsedTime * 11.2) * 0.08;
    this.lightRegistry.updatePointLight(
      'heroBladeFlame',
      this.bladePosScratch,
      bladeIgnite > 0.02 ? 1.85 * bladeIgnite * bladeFlicker : 0
    );

    for (let i = 0; i < this.lanternLights.length; i++) {
      const l = this.lanternLights[i];
      const f =
        1.0 +
        Math.sin(elapsedTime * 4.9 + l.phase) * 0.062 +
        Math.sin(elapsedTime * 11.4 + l.phase * 1.6) * 0.032 +
        Math.sin(elapsedTime * 19.3 + l.phase * 2.1) * 0.014;
      this.lightRegistry.updatePointLight(l.id, undefined, l.baseIntensity * f);
    }

    this.emissiveFx.update(dt, elapsedTime);
    this.spellVfx.update(dt, elapsedTime);
    this.lightRegistry.update(dt, elapsedTime);
    this.materialFactory.update(dt, elapsedTime);
    this.grassField.update(dt, elapsedTime);
    this.grassCarpet.update(dt, elapsedTime);
    this.canopyCloud.update(dt, elapsedTime);
    this.glyphParticles.setAnchorPosition(pPos.x, pPos.y, pPos.z);
    this.glyphParticles.setMoveVelocity(
      this.playerMovement.velocity.x,
      this.playerMovement.velocity.y,
      this.playerMovement.velocity.z
    );
    this.glyphParticles.update(dt, elapsedTime);
    this.atmosphere.update(dt, elapsedTime);
    this.dustAndSparks.setFocusPosition(pPos.x, pPos.y, pPos.z);
    this.dustAndSparks.update(dt, elapsedTime);

    if (typeof document !== 'undefined') {
      const ds = document.body.dataset;
      const activeSpell = this.spellVfx.getActiveSpellType() ?? 'none';
      if (activeSpell !== this.lastActiveSpellDataset) {
        this.lastActiveSpellDataset = activeSpell;
        ds.activeSpell = activeSpell;
      }
      const cds = this.playerController.getSpellCooldowns();
      const qReady = cds.flameCurtain.ready ? 'true' : 'false';
      if (qReady !== this.lastSpellQReadyDataset) {
        this.lastSpellQReadyDataset = qReady;
        ds.spellQReady = qReady;
      }
      const eReady = cds.spiritPillars.ready ? 'true' : 'false';
      if (eReady !== this.lastSpellEReadyDataset) {
        this.lastSpellEReadyDataset = eReady;
        ds.spellEReady = eReady;
      }
      const rReady = cds.runeNova.ready ? 'true' : 'false';
      if (rReady !== this.lastSpellRReadyDataset) {
        this.lastSpellRReadyDataset = rReady;
        ds.spellRReady = rReady;
      }
    }
  }

  public setRenderMode(mode: RenderMode): void {
    const isDebug = mode === 'RAW_3D' || mode === 'WIREFRAME';
    const isWire = mode === 'WIREFRAME';
    const isPureAscii =
      mode === 'SURFACE_ASCII_3D' || mode === 'PURE_ASCII' || mode === 'MATRIX';
    const rawSurface = mode !== 'SURFACE_ASCII_3D' && mode !== 'LEGACY_SURFACE';
    this.debugGroup.visible = isDebug;
    this.lightRegistry.setGlobalRawMode(rawSurface);
    this.lightRegistry.setGlobalWireframe(isWire);
    this.materialFactory.setGlobalRawMode(rawSurface);
    this.materialFactory.setGlobalWireframe(isWire);
    this.grassField.setWireframe(isWire);
    this.grassCarpet.setWireframe(isWire);
    this.canopyCloud.setWireframe(isWire);
    this.emissiveFx.setWireframe(isWire);
    this.spellVfx.setWireframe(isWire);
    this.glyphParticles.setPureAsciiMode(isPureAscii);
    this.glyphParticles.setWireframe(isWire);
    this.atmosphere.setWireframe(isWire);
    this.dustAndSparks.setWireframe(isWire);
  }

  public castSpell(key: SpellKey): boolean {
    if (this.disposed) return false;
    return this.playerController.triggerSpell(key);
  }

  public triggerAbility(): void {
    if (this.disposed) return;
    if (!this.playerController.triggerSpell('spiritPillars', true)) {
      const pos = this.playerMovement.position;
      this.spellVfx.castSpiritPillars({ x: pos.x, y: pos.y, z: pos.z });
    }
  }

  public setTileDensity(multiplier: number): void {
    this.lightRegistry.setGlobalDensityMultiplier(multiplier);
    this.materialFactory.setGlobalDensityMultiplier(multiplier);
  }

  public setAsciiContrastGamma(contrast: number, gamma: number): void {
    this.lightRegistry.setGlobalContrastGamma(contrast, gamma);
    this.materialFactory.setGlobalContrastGamma(contrast, gamma);
  }

  public toggleHeroHat(): boolean {
    return this.player.toggleHat();
  }

  public isHeroHatVisible(): boolean {
    return this.player.isHatVisible();
  }

  public setCrimsonArmorGlow(glow: number): void {
    this.lightRegistry.setGlobalCrimsonArmorGlow(glow);
  }

  public setIndigoArmorGlow(glow: number): void {
    this.lightRegistry.setGlobalIndigoArmorGlow(glow);
  }

  public setPlayerModelMode(mode: 'procedural' | 'glb') {
    return this.player.setModelMode(mode);
  }

  public uploadPlayerGlb(file: File) {
    return this.player.loadCustomGlbFile(file);
  }

  public getPlayerModelMode() {
    return this.player.getModelMode();
  }

  public getPlayerGlbStatus() {
    return this.player.getGlbStatus();
  }

  public setWindIntensity(intensity: number): void {
    this.materialFactory.setGlobalWindMultiplier(intensity);
    this.grassField.setWindIntensity(intensity);
    this.grassCarpet.setWindIntensity(intensity);
    this.canopyCloud.setWindIntensity(intensity);
    this.dustAndSparks.setWindVelocity(intensity * 0.55, intensity * 0.25);
  }

  public setGrassGlyphMode(mode: GrassGlyphMode): void {
    this.grassField.setGlyphMode(mode);
    this.grassCarpet.setGlyphMode(mode);
  }

  public setGrassOverlapDensity(density: number): void {
    this.grassField.setOverlapDensity(density);
    this.grassCarpet.setOverlapDensity(density);
  }

  public setFoliageOverlapEnabled(enabled: boolean): void {
    this.canopyCloud.setVisible(enabled);
  }

  public setRainIntensity(intensity: number): void {
    this.atmosphere.setRainIntensity(intensity);
  }

  public setSceneryBrightness(brightness: number): void {
    this.lightRegistry.setGlobalSceneryBrightness(brightness);
  }

  public setCoatFoldContrast(contrast: number): void {
    this.lightRegistry.setGlobalFoldContrast(contrast);
  }

  public setAuraPreset(preset: AuraPreset): void {
    this.auraPreset = preset;
    this.glyphParticles.setAuraPreset(preset);
    const charmColor = preset === 'GOLDEN_FLAME' ? 0xffc66e : 0x7dd3fc;
    this.lightRegistry.updatePointLight('playerCharmLight', undefined, undefined, charmColor);
  }

  public getAuraPreset(): AuraPreset {
    return this.auraPreset;
  }

  public setFogDensity(density: number): void {
    const clamped = Math.max(0.004, Math.min(0.08, density));
    this.fog.density = clamped;
    this.lightRegistry.setFog(0x030508, clamped);
  }

  public resetHeroCamera(): void {
    this.playerController.resetCameraBehindPlayer();
  }

  public getFocusPosition(out: THREE.Vector3): THREE.Vector3 {
    const pos = this.playerController.getPosition();
    return out.set(pos.x, pos.y, pos.z);
  }

  public getChunkSize(): number {
    return CHUNK_SIZE;
  }

  public resize(width: number, height: number): void {
    this.thirdPersonCamera.resize(width, height);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (let i = 0; i < this.eventUnsubs.length; i++) {
      this.eventUnsubs[i]();
    }
    this.eventUnsubs.length = 0;
    this.playerController.dispose();
    this.player.dispose();
    this.grassField.dispose();
    this.grassCarpet.dispose();
    this.canopyCloud.dispose();
    this.spellVfx.dispose();
    this.emissiveFx.dispose();
    this.glyphParticles.dispose();
    this.atmosphere.dispose();
    this.dustAndSparks.dispose();

    for (let i = 0; i < this.instancedMeshes.length; i++) {
      this.instancedMeshes[i].dispose();
    }
    this.instancedMeshes.length = 0;

    for (let i = 0; i < this.debugDisposables.length; i++) {
      this.debugDisposables[i].dispose();
    }
    this.debugDisposables.length = 0;

    for (let i = 0; i < this.geometries.length; i++) {
      this.geometries[i].dispose();
    }
    this.geometries.length = 0;

    for (let i = 0; i < this.surfaceMaterials.length; i++) {
      this.surfaceMaterials[i].dispose();
    }
    this.surfaceMaterials.length = 0;

    this.materialFactory.dispose();
    this.pbrTextures.dispose();
    this.surfaceBundle.dispose();
    this.spellAtlas.dispose();
    this.foliageAtlas.dispose();
    this.atlas.dispose();
    this.lightRegistry.dispose();
    this.scene.clear();
  }
}
