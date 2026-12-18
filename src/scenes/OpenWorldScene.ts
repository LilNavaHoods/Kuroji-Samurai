import * as THREE from 'three';
import { AmbientSoundscape } from '../audio/AmbientSoundscape';
import { InteractionSfx } from '../audio/InteractionSfx';
import { ProceduralAudioEngine } from '../audio/ProceduralAudioEngine';
import {
  EventBus,
  KurojiEventMap,
  MinimapEntityPoint,
  MinimapEventPayload,
} from '../core/EventBus';
import { SceneId } from '../core/GameConfig';
import { InputManager } from '../engine/InputManager';
import { IGameScene } from '../engine/SceneManager';
import { ThirdPersonCamera } from '../engine/ThirdPersonCamera';
import { AllySummonSystem } from '../entities/AllySummonSystem';
import { BirdFlockingSystem } from '../entities/BirdFlockingSystem';
import { EnemySystem } from '../entities/EnemySystem';
import { NpcActionKind, NpcDialoguePayload, NpcSystem } from '../entities/NpcSystem';
import { WildlifeSystem } from '../entities/WildlifeSystem';
import { WolfPackSystem } from '../entities/WolfPackSystem';
import type { CombatCallbacks, CombatPlayerContext } from '../combat/CombatSystem';
import { InteractionSystem } from '../gameplay/InteractionSystem';
import { Player } from '../gameplay/player/Player';
import { PlayerController } from '../gameplay/player/PlayerController';
import { CylinderObstacle, PlayerMovement } from '../gameplay/player/PlayerMovement';
import { PlayerStateMachine } from '../gameplay/player/PlayerStateMachine';
import { SurvivalManager } from '../gameplay/survival/SurvivalManager';
import { AsciiMaterialFactory } from '../graphics/AsciiMaterialFactory';
import { AsciiSpellVfx } from '../graphics/AsciiSpellVfx';
import { SceneLightRegistry } from '../graphics/AsciiSurfaceMaterial';
import {
  AuraPreset,
  CrimsonAbilityHandle,
  EmissiveFxBuilder,
  SlashTrailHandle,
  getAuraPresetSpec,
  getAuraPrimaryColorHex,
  getNextAuraPreset,
} from '../graphics/EmissiveFxBuilder';
import { GlyphAtlasGenerator, SurfaceAtlasBundle } from '../graphics/GlyphAtlasGenerator';
import { DustAndSparksSystem } from '../graphics/DustAndSparksSystem';
import { FakeShadowCaster, FakeShadowMap } from '../graphics/FakeShadowMap';
import { AsciiWillOTheWisp, AtmosphericParticlesSystem } from '../graphics/GlyphParticleSystem';
import { PlayerFollowGrassCarpet } from '../graphics/OrganicFoliageSystem';
import { ProceduralTextureLibrary } from '../graphics/ProceduralTextureLibrary';
import { RenderMode } from '../graphics/Renderer';
import { GrassGlyphMode, SpellKey } from '../graphics/asciiMath';
import { BIOME_DEFINITIONS } from '../world/BiomeSystem';
import {
  ChunkLifecycleEvent,
  MinimapSnapshot,
  OpenWorldChunkManager,
} from '../world/OpenWorldChunkManager';
import {
  DEEP_WATER_MIN_DEPTH,
  OPEN_WORLD_WATER_LEVEL,
  SHALLOW_WATER_MAX_DEPTH,
  TerrainHeightfield,
  createTerrainSample,
} from '../world/TerrainHeightfield';
import { DEFAULT_WORLD_SEED } from '../world/WorldSeed';

export interface OpenWorldSceneOptions {
  webglRenderer: THREE.WebGLRenderer;
  isSoftwareGl: boolean;
  input: InputManager;
  eventBus: EventBus<KurojiEventMap>;
  seed?: string;
  audioEngine?: ProceduralAudioEngine;
  ambientSoundscape?: AmbientSoundscape;
  interactionSfx?: InteractionSfx;
}

interface DynamicLanternSlot {
  id: string;
  light: THREE.PointLight;
  baseIntensity: number;
  phase: number;
}

const MAX_DYNAMIC_LANTERN_LIGHTS = 5;
const _tmpVec = new THREE.Vector3();

/**
 * Procedural Infinite Open-World Scene (`/?scene=openworld`):
 * - Deterministic multi-octave terrain with elevation, ridges, valleys & water
 * - 4 coherent Kuroji nocturnal biomes with infinite 48×48 m chunk streaming
 * - Procedural NPCs (Monks, Guardians, Merchants, Hermits) & biome wildlife (Deer, Spirit Foxes, Crows, Fireflies/Koi)
 * - Unified `[F]` Interaction System (NPC dialogue + actions, toggleable lanterns, animated gates, swinging shrine bells)
 * - Spatial Web Audio API soundscape (wind, rain, biome crickets, water murmur, footsteps, 3D wildlife & interaction SFX)
 */
export class OpenWorldScene implements IGameScene {
  public readonly id: SceneId = 'openworld';
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  public readonly worldSeed: string;

  private readonly eventBus: EventBus<KurojiEventMap>;
  private readonly heightfield: TerrainHeightfield;
  private readonly atlas: GlyphAtlasGenerator;
  private readonly foliageAtlas: GlyphAtlasGenerator;
  private readonly spellAtlas: GlyphAtlasGenerator;
  private readonly surfaceBundle: SurfaceAtlasBundle;
  private readonly pbrTextures: ProceduralTextureLibrary;
  private readonly lightRegistry: SceneLightRegistry;
  private readonly materialFactory: AsciiMaterialFactory;
  private readonly chunkManager: OpenWorldChunkManager;
  private readonly npcSystem: NpcSystem;
  private readonly wildlifeSystem: WildlifeSystem;
  private readonly birdFlockingSystem: BirdFlockingSystem;
  private readonly wolfPackSystem: WolfPackSystem;
  private readonly enemySystem: EnemySystem;
  private readonly interactionSystem: InteractionSystem;

  private readonly audioEngine?: ProceduralAudioEngine;
  private readonly ambientSoundscape?: AmbientSoundscape;
  private readonly interactionSfx?: InteractionSfx;

  private readonly player: Player;
  private readonly movement: PlayerMovement;
  private readonly thirdPersonCamera: ThirdPersonCamera;
  private readonly survival: SurvivalManager;
  private readonly controller: PlayerController;
  private readonly emissiveFx: EmissiveFxBuilder;
  private readonly crimsonAbility: CrimsonAbilityHandle;
  private readonly slashFx: SlashTrailHandle;
  private readonly spellVfx: AsciiSpellVfx;
  private readonly allySummon: AllySummonSystem;
  private readonly grassCarpet: PlayerFollowGrassCarpet;
  private readonly atmosphere: AtmosphericParticlesSystem;
  private readonly dustAndSparks: DustAndSparksSystem;
  private readonly sanctuaryWisp: AsciiWillOTheWisp;
  private readonly companionWisp: AsciiWillOTheWisp;

  private readonly fog: THREE.FogExp2;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly moonLight: THREE.DirectionalLight;
  private readonly fakeShadowMap: FakeShadowMap;
  private readonly dynamicLanterns: DynamicLanternSlot[] = [];

  // Pre-allocated scratch buffers (zero per-frame GC)
  private readonly nearbyObstaclesScratch: CylinderObstacle[] = [];
  private readonly cameraObstaclesScratch: CylinderObstacle[] = [];
  private readonly fakeShadowCastersScratch: FakeShadowCaster[] = [];
  private readonly fakeShadowDynamicPool: FakeShadowCaster[] = [];
  private readonly fakeShadowAllyPosPool: Array<{ x: number; z: number }> = [];
  private readonly fakeShadowAllyPosOut: Array<{ x: number; z: number }> = [];
  private readonly fakeShadowPlayerCaster: FakeShadowCaster = {
    x: 0,
    z: 0,
    radius: 0.95,
    opacity: 0.65,
    height: 1.8,
  };
  private readonly moonDirNormalized = new THREE.Vector3(-22, 34, -18).normalize();
  private fakeShadowUpdateTimer = 0;
  private readonly nearbyLanternsScratch: Array<{
    x: number;
    y: number;
    z: number;
    distSq: number;
  }> = [];

  private readonly unsubscribers: Array<() => void> = [];
  private readonly onWindowKeyDown: (event: KeyboardEvent) => void;
  private readonly bladePosScratch = new THREE.Vector3();
  private readonly terrainSampleScratch = createTerrainSample();
  private readonly footstepSampleScratch = createTerrainSample();
  private readonly grassSampleScratch = createTerrainSample();
  private readonly combatPlayerScratch: CombatPlayerContext = {
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vz: 0,
    yaw: 0,
    isDashing: false,
    radius: 0.55,
  };
  private readonly combatCallbacks: CombatCallbacks;
  private readonly wildlifeStimulusScratch = {
    playerX: 0,
    playerY: 0,
    playerZ: 0,
    playerSprinting: false,
    playerSpeed: 0,
    abilityPulseActive: false,
  };
  private readonly soundscapeInputScratch: Parameters<AmbientSoundscape['update']>[2] = {
    windSpeed: 1.0,
    rainIntensity: 0.25,
    altitudeY: 0,
    biome: 'shadow_forest',
    nearProperty: false,
    nearestWater: null,
  };
  private readonly npcInteractionIdCache = new Map<string, string>();
  private readonly lastDatasetValues: Record<string, string> = {};
  private readonly minimapEnemyPool: MinimapEntityPoint[] = [];
  private readonly minimapEnemiesOut: MinimapEntityPoint[] = [];
  private readonly minimapAllyPool: MinimapEntityPoint[] = [];
  private readonly minimapAlliesOut: MinimapEntityPoint[] = [];
  private readonly minimapNpcPool: MinimapEntityPoint[] = [];
  private readonly minimapNpcsOut: MinimapEntityPoint[] = [];
  private minimapPayloadScratch: MinimapEventPayload | null = null;
  private minimapEmitTimer = 0;
  private datasetSyncTimer = 0;
  private auraPreset: AuraPreset = 'GOLDEN_FLAME';
  private activeDialogue: NpcDialoguePayload | null = null;
  private lastPromptKey = '';
  private currentWindSpeed = 1.0;
  private currentRainIntensity = 0.25;
  private abilityStimulusTimer = 0;
  private waterCheckTimer = 0;
  private wadeSplashCooldown = 0;
  private lastElapsedTime = 0;
  private cachedNearestWater: { dist: number; x: number; z: number } | null = null;
  private wasWolfStalking = false;
  private disposed = false;

  constructor(options: OpenWorldSceneOptions) {
    this.eventBus = options.eventBus;
    this.worldSeed = options.seed?.trim() || DEFAULT_WORLD_SEED;
    this.audioEngine = options.audioEngine;
    this.ambientSoundscape = options.ambientSoundscape;
    this.interactionSfx = options.interactionSfx;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x060d14);
    this.fog = new THREE.FogExp2(0x060d14, 0.0155);
    this.scene.fog = this.fog;

    // 1. Deterministic Heightfield
    this.heightfield = new TerrainHeightfield(this.worldSeed);

    // 2. Nocturnal Moonlight & Light Registry
    this.hemiLight = new THREE.HemisphereLight(0x7eb2dc, 0x1c2c26, 0.62);
    this.scene.add(this.hemiLight);

    this.moonLight = new THREE.DirectionalLight(0xd4ebff, 1.25);
    this.moonLight.position.set(-22, 34, -18);
    this.scene.add(this.moonLight);
    this.scene.add(this.moonLight.target);

    const maxAniso = options.isSoftwareGl
      ? 1
      : Math.min(4, options.webglRenderer.capabilities.getMaxAnisotropy());
    this.atlas = new GlyphAtlasGenerator({ maxAnisotropy: maxAniso });
    this.foliageAtlas = GlyphAtlasGenerator.createFoliageGlyphAtlas(maxAniso);
    this.spellAtlas = GlyphAtlasGenerator.createSpellGlyphAtlas(maxAniso);
    this.surfaceBundle = GlyphAtlasGenerator.createSurfaceAtlasBundle(maxAniso);
    this.pbrTextures = new ProceduralTextureLibrary({ maxAnisotropy: maxAniso, size: 512 });

    this.lightRegistry = new SceneLightRegistry();
    this.lightRegistry.setDirectionalLight(new THREE.Vector3(-22, 34, -18), 0xd4ebff, 1.25);
    this.lightRegistry.setHemisphereLight(0x7eb2dc, 0x1c2c26, 0.62);
    this.lightRegistry.setFog(0x060d14, 0.0155);

    this.fakeShadowMap = new FakeShadowMap(256, 64.0);
    this.lightRegistry.setFakeShadowMap(
      this.fakeShadowMap.texture,
      this.fakeShadowMap.center,
      this.fakeShadowMap.extent
    );

    // Dynamic warm lantern pool synced to both Three.js lights and SceneLightRegistry
    for (let i = 0; i < MAX_DYNAMIC_LANTERN_LIGHTS; i++) {
      const id = `owLantern_${i}`;
      const pt = new THREE.PointLight(0xffa442, 0, 15.0, 1.6);
      pt.position.set(0, -100, 0);
      this.scene.add(pt);
      this.lightRegistry.registerPointLight({
        id,
        position: new THREE.Vector3(0, -100, 0),
        color: 0xffa442,
        intensity: 0,
        distance: 15.0,
        decay: 1.6,
      });
      this.dynamicLanterns.push({
        id,
        light: pt,
        baseIntensity: 2.35,
        phase: i * 1.47 + 0.4,
      });
    }

    this.lightRegistry.registerPointLight({
      id: 'owPlayerCharm',
      position: new THREE.Vector3(0, 2.0, 2.0),
      color: 0xffb347,
      intensity: 1.38,
      distance: 9.2,
      decay: 1.55,
    });
    this.lightRegistry.registerPointLight({
      id: 'owBladeFlame',
      position: new THREE.Vector3(0.4, 1.6, 2.2),
      color: 0xff8e36,
      intensity: 0.0,
      distance: 9.5,
      decay: 1.55,
    });
    this.lightRegistry.packLights();

    this.materialFactory = new AsciiMaterialFactory(this.atlas, this.lightRegistry);

    // 3. Entity, Wildlife & Unified Interaction Systems
    this.npcSystem = new NpcSystem(this.heightfield, {
      atlas: this.surfaceBundle.heroAtlas,
      lightRegistry: this.lightRegistry,
      pbrTextures: this.pbrTextures,
    });
    this.scene.add(this.npcSystem.group);

    this.wildlifeSystem = new WildlifeSystem(this.heightfield, {
      atlas: this.surfaceBundle.heroAtlas,
      lightRegistry: this.lightRegistry,
      pbrTextures: this.pbrTextures,
      onSoundCue: (cue) => {
        this.interactionSfx?.playWildlifeSpatialCue(cue.species, cue.x, cue.y, cue.z);
      },
    });
    this.scene.add(this.wildlifeSystem.group);

    this.birdFlockingSystem = new BirdFlockingSystem(this.heightfield, {
      atlas: this.surfaceBundle.heroAtlas,
      lightRegistry: this.lightRegistry,
      pbrTextures: this.pbrTextures,
      onSoundCue: (cue) => {
        this.interactionSfx?.playWildlifeSpatialCue(cue.kind, cue.x, cue.y, cue.z);
      },
    });
    this.scene.add(this.birdFlockingSystem.group);

    this.wolfPackSystem = new WolfPackSystem(this.heightfield, {
      atlas: this.surfaceBundle.heroAtlas,
      lightRegistry: this.lightRegistry,
      pbrTextures: this.pbrTextures,
      onSoundCue: (cue) => {
        this.interactionSfx?.playWildlifeSpatialCue(cue.kind, cue.x, cue.y, cue.z);
      },
    });
    this.scene.add(this.wolfPackSystem.group);

    this.enemySystem = new EnemySystem({
      atlas: this.surfaceBundle.heroAtlas,
      spellAtlas: this.spellAtlas,
      lightRegistry: this.lightRegistry,
      pbrTextures: this.pbrTextures,
      groundHeightSampler: (x, z) => this.heightfield.getHeight(x, z),
      eventBus: this.eventBus,
      maxActiveEnemies: 10,
    });
    this.scene.add(this.enemySystem.group);

    this.combatCallbacks = {
      onEnemyHit: (ev) => {
        this.interactionSfx?.playBladeHitImpact(ev.heavy);
        const palette =
          ev.sourceType === 'spirit_pillars'
            ? 'cyan'
            : ev.sourceType === 'rune_nova'
              ? 'violet'
              : 'flame';
        this.spellVfx.spawnDirectionalSparks(
          ev.x,
          ev.y,
          ev.z,
          this.movement.yaw,
          ev.heavy ? 12 : 7,
          palette
        );
        this.dustAndSparks.emitImpactSparks(ev.x, ev.y + 0.9, ev.z, {
          count: ev.heavy ? 20 : 12,
          palette,
          directionYaw: this.movement.yaw,
          spread: 1.05,
          speedMin: ev.heavy ? 4.4 : 3.2,
          speedMax: ev.heavy ? 9.6 : 7.4,
        });
      },
      onEnemyKilled: (ev) => {
        this.interactionSfx?.playEnemyDissolveSfx();
        this.thirdPersonCamera.addShake(0.16, 0.22);
        this.dustAndSparks.emitImpactSparks(ev.x, ev.y + 0.85, ev.z, {
          count: 26,
          palette: 'crimson',
          speedMin: 3.4,
          speedMax: 8.8,
          upwardBias: 3.6,
        });
      },
      onEnemyAttackExecute: (enemy) => {
        if (enemy.archetype === 'iron_juggernaut') {
          this.interactionSfx?.playJuggernautSlamSfx();
          this.thirdPersonCamera.addShake(0.14, 0.2);
          this.dustAndSparks.emitImpactSparks(enemy.x, enemy.y + 0.2, enemy.z, {
            count: 24,
            palette: 'gold',
            speedMin: 4.5,
            speedMax: 9.8,
            upwardBias: 3.2,
          });
        } else if (enemy.archetype === 'void_channeler') {
          this.interactionSfx?.playChannelerCastSfx();
          this.dustAndSparks.emitImpactSparks(enemy.x, enemy.y + 1.1, enemy.z, {
            count: 14,
            palette: 'violet',
            speedMin: 2.8,
            speedMax: 6.4,
          });
        } else {
          this.interactionSfx?.playSwordSlash(2);
        }
      },
      onPlayerHit: (ev) => {
        if (ev.perfectDodge) {
          this.survival.rewardPerfectDodge(24);
          this.interactionSfx?.playPerfectDodgeSfx();
          this.dustAndSparks.emitImpactSparks(ev.x, ev.y + 1.0, ev.z, {
            count: 18,
            palette: 'steel',
            speedMin: 3.8,
            speedMax: 8.2,
          });
          this.eventBus.emit('interaction:feedback', {
            message: 'ESQUIVA PERFEITA · +24 STAMINA',
          });
          this.eventBus.emit('combat:playerDamaged', {
            amount: 0,
            source: ev.source,
            remainingHealth: this.survival.vitals.getHealth(),
            maxHealth: 100,
            perfectDodge: true,
            x: ev.x,
            y: ev.y,
            z: ev.z,
          });
          return;
        }
        const dealt = this.survival.applyDamage(ev.damage);
        if (dealt <= 0) return;
        this.interactionSfx?.playPlayerHurtSfx();
        this.thirdPersonCamera.addShake(0.16, 0.24);
        this.dustAndSparks.emitImpactSparks(ev.x, ev.y + 1.0, ev.z, {
          count: 14,
          palette: 'crimson',
          speedMin: 3.0,
          speedMax: 7.2,
        });
        const remaining = this.survival.vitals.getHealth();
        this.eventBus.emit('combat:playerDamaged', {
          amount: dealt,
          source: ev.source,
          remainingHealth: remaining,
          maxHealth: 100,
          perfectDodge: false,
          x: ev.x,
          y: ev.y,
          z: ev.z,
        });
        if (remaining <= 0) {
          this.survival.vitals.restoreHealth(100);
          this.survival.vitals.setStamina(100);
          this.eventBus.emit('interaction:feedback', {
            message: 'Sopro do Santuário — Vida restaurada!',
          });
        }
      },
      onHitstopTriggered: (_duration, shakeIntensity) => {
        this.thirdPersonCamera.addShake(shakeIntensity, 0.16);
      },
    };

    this.interactionSystem = new InteractionSystem(3.2);

    // 4. Infinite Chunk Streamer wired to NPCs, Wildlife & Interactive Property Objects (5×5 chunks on GPU)
    this.chunkManager = new OpenWorldChunkManager({
      heightfield: this.heightfield,
      lightRegistry: this.lightRegistry,
      foliageAtlas: this.foliageAtlas,
      surfaceBundle: this.surfaceBundle,
      pbrTextures: this.pbrTextures,
      maxAnisotropy: maxAniso,
      activeRadius: options.isSoftwareGl ? 1 : 2,
      isSoftwareGl: options.isSoftwareGl,
      onChunkLoaded: (ev) => this.handleChunkLoaded(ev),
      onChunkUnloaded: (key) => this.handleChunkUnloaded(key),
    });
    this.scene.add(this.chunkManager.group);

    // Spawn player on guaranteed dry firm ground overlooking the starter estate & connecting trail
    const safeSpawn = this.heightfield.getSafeSpawnPoint();
    const spawnX = safeSpawn.x;
    const spawnZ = safeSpawn.z;
    const spawnY = safeSpawn.y;
    this.chunkManager.warmInitialChunks(spawnX, spawnZ);

    // 5. Playable Character, Dynamic Terrain Movement, Survival & 3rd-Person Camera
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
      groundHeightSampler: (x, z) => this.heightfield.getHeight(x, z),
      onNovaDetonate: () => {
        this.thirdPersonCamera.addShake(0.28, 0.36);
        this.eventBus.emit('vfx:chromaticPulse', { strength: 0.015, duration: 0.34 });
        const p = this.movement.position;
        this.dustAndSparks.emitImpactSparks(p.x, p.y + 0.5, p.z, {
          count: 34,
          palette: 'violet',
          speedMin: 5.2,
          speedMax: 11.4,
          upwardBias: 4.2,
        });
      },
      onPillarImpact: () => {
        this.thirdPersonCamera.addShake(0.08, 0.11);
        const p = this.movement.position;
        this.dustAndSparks.emitImpactSparks(p.x + Math.sin(this.movement.yaw) * 3.0, p.y + 0.25, p.z + Math.cos(this.movement.yaw) * 3.0, {
          count: 14,
          palette: 'cyan',
          speedMin: 3.6,
          speedMax: 7.8,
          upwardBias: 3.6,
        });
      },
    });
    this.scene.add(this.spellVfx.group);

    this.allySummon = new AllySummonSystem({
      scene: this.scene,
      lightRegistry: this.lightRegistry,
      heroAtlas: this.surfaceBundle.heroAtlas,
      pbrTextures: this.pbrTextures,
      groundHeightSampler: (x, z) => this.heightfield.getHeight(x, z),
      spellVfx: this.spellVfx,
      enemySystem: this.enemySystem,
      combatCallbacks: this.combatCallbacks,
      eventBus: this.eventBus,
      onAllySlashSfx: () => this.interactionSfx?.playSwordSlash(2),
      isSoftwareGl: options.isSoftwareGl,
    });
    this.scene.add(this.allySummon.group);

    this.movement = new PlayerMovement(
      { x: spawnX, y: spawnY, z: spawnZ },
      (x, z) => this.heightfield.getHeight(x, z),
      [],
      { walkSpeed: 5.4, runSpeed: 9.2 },
      {
        obstaclesProvider: (x, z) =>
          this.chunkManager.collectNearbyObstacles(x, z, this.nearbyObstaclesScratch),
        infiniteWorld: true,
        maxClimbSlope: 1.05,
        waterLevel: OPEN_WORLD_WATER_LEVEL,
        maxShallowWaterDepth: SHALLOW_WATER_MAX_DEPTH,
        maxWadeableWaterDepth: DEEP_WATER_MIN_DEPTH,
        shallowWaterSpeedScale: 0.85,
        minWalkableHeight: OPEN_WORLD_WATER_LEVEL - DEEP_WATER_MIN_DEPTH,
      }
    );
    // Face north-northeast toward the starter estate & hills
    this.movement.yaw = Math.PI * 0.82;

    const stateMachine = new PlayerStateMachine(this.eventBus);
    this.thirdPersonCamera = new ThirdPersonCamera(
      16 / 9,
      (x, z) => this.heightfield.getHeight(x, z),
      [],
      options.isSoftwareGl,
      { orthographic: true },
      {
        obstaclesProvider: (x, z) =>
          this.chunkManager.collectNearbyObstacles(x, z, this.cameraObstaclesScratch),
      }
    );
    this.thirdPersonCamera.resetBehindYaw(this.movement.yaw);
    this.camera = this.thirdPersonCamera.camera;

    this.survival = new SurvivalManager(this.eventBus);

    this.controller = new PlayerController({
      input: options.input,
      player: this.player,
      movement: this.movement,
      stateMachine,
      camera: this.thirdPersonCamera,
      survival: this.survival,
      eventBus: this.eventBus,
      groundHeightSampler: (x, z) => this.heightfield.getHeight(x, z),
      slashFx: this.slashFx,
      spellVfx: this.spellVfx,
      allySummon: this.allySummon,
      zoneResolver: (x, z) => {
        const prop = this.chunkManager.getActivePropertyAt(x, z);
        if (prop) return prop.name.toUpperCase();
        return 'MUNDO ABERTO';
      },
      locationMetadataResolver: (x, _y, z, yaw) => {
        const biome = this.chunkManager.getBiomeAt(x, z);
        const prop = this.chunkManager.getActivePropertyAt(x, z);
        return {
          biomeName: BIOME_DEFINITIONS[biome].displayName,
          propertyName: prop ? prop.name : null,
          propertyType: prop ? prop.type : null,
          minimapAscii: this.chunkManager.renderDynamicMinimap(x, z, yaw),
          minimapLegend: 'P pagode · V vila · T torre · B ponte · ~ água',
        };
      },
    });

    // 5b. 1-DC Toroidal Player-Follow Dense Moss-Green Grass Carpet (~38×38m continuous carpet, zero circular bubble)
    this.grassCarpet = new PlayerFollowGrassCarpet({
      lightRegistry: this.lightRegistry,
      foliageAtlas: this.foliageAtlas,
      gridSide: options.isSoftwareGl ? 48 : 76,
      cellSpacing: 0.50,
      seed: this.heightfield.seed + 2311,
      baseColorHex: 0x172b1b,
      tipColorHex: 0x5f864c,
      getHeight: (x, z) => this.heightfield.getHeight(x, z),
      isExcluded: (x, z) => {
        const s = this.heightfield.sampleTerrainInto(x, z, this.grassSampleScratch);
        return (
          s.isWater ||
          s.height < OPEN_WORLD_WATER_LEVEL + 0.08 ||
          s.padBlend > 0.72 ||
          s.roadWeight > 0.35 ||
          s.slope > 0.62
        );
      },
    });
    this.grassCarpet.setPlayerPosition(spawnX, spawnY, spawnZ);
    this.lightRegistry.setPlayerWorldPosition(spawnX, spawnY, spawnZ);
    this.scene.add(this.grassCarpet.mesh);

    // 6. Subtle Slanted Character Rain, Spores & Floating Dust Motes / Impact Sparks following the player
    this.atmosphere = new AtmosphericParticlesSystem({
      foliageAtlas: this.foliageAtlas,
      rainCount: options.isSoftwareGl ? 160 : 320,
      rainAreaRadius: 24.0,
      rainHeight: 16.0,
      sporeCount: options.isSoftwareGl ? 24 : 48,
      sporeAnchor: new THREE.Vector3(0, 2.4, -4.0),
      sporeRadius: 10.0,
      seed: this.heightfield.seed + 1409,
    });
    this.atmosphere.group.position.set(spawnX, spawnY, spawnZ);
    this.atmosphere.setRainIntensity(0.25);
    this.scene.add(this.atmosphere.group);

    this.dustAndSparks = new DustAndSparksSystem({
      dustCount: options.isSoftwareGl ? 72 : 148,
      dustHalfExtent: 16.5,
      dustHeightSpan: 6.8,
      maxSparks: options.isSoftwareGl ? 96 : 192,
      groundHeightSampler: (x, z) => this.heightfield.getHeight(x, z),
      seed: this.heightfield.seed + 4409,
      maxAnisotropy: maxAniso,
    });
    this.dustAndSparks.setFocusPosition(spawnX, spawnY, spawnZ);
    this.scene.add(this.dustAndSparks.group);

    // 6b. Dynamic ASCII Will-o'-the-Wisps (sanctuary clearing + gentle player companion)
    this.sanctuaryWisp = new AsciiWillOTheWisp({
      lightRegistry: this.lightRegistry,
      scene: this.scene,
      lightId: 'wispLight',
      anchorPosition: new THREE.Vector3(spawnX + 3.2, spawnY + 2.25, spawnZ - 3.6),
      glyphCount: 28,
      orbitRadiusX: 2.85,
      orbitRadiusZ: 2.25,
      orbitSpeed: 0.54,
      verticalAmplitude: 0.44,
      colorHex: 0x52c8ff,
      lightDistance: 11.0,
      lightIntensity: 1.95,
      seed: this.heightfield.seed + 3107,
      maxAnisotropy: maxAniso,
      isSoftwareGl: options.isSoftwareGl,
    });
    this.scene.add(this.sanctuaryWisp.mesh);

    this.companionWisp = new AsciiWillOTheWisp({
      lightRegistry: this.lightRegistry,
      scene: this.scene,
      lightId: 'wispCompanionLight',
      anchorPosition: new THREE.Vector3(spawnX - 2.6, spawnY + 2.35, spawnZ + 1.8),
      glyphCount: 26,
      orbitRadiusX: 3.05,
      orbitRadiusZ: 2.55,
      orbitSpeed: 0.44,
      verticalAmplitude: 0.38,
      colorHex: 0x52c8ff,
      lightDistance: 11.0,
      lightIntensity: 1.95,
      followSmoothing: 1.45,
      seed: this.heightfield.seed + 6419,
      maxAnisotropy: maxAniso,
      isSoftwareGl: options.isSoftwareGl,
    });
    this.companionWisp.setFollowTarget(spawnX, spawnY + 2.35, spawnZ);
    this.scene.add(this.companionWisp.mesh);

    // 7. Wire Unified `[F]` Interactions, Dialogue Actions, Combat SFX & Monumental `[Q]/[E]/[R]` Spells
    this.unsubscribers.push(
      this.eventBus.on('combat:spellCast', (payload) => {
        if (payload.type === 'flame_curtain') {
          this.interactionSfx?.playFlameCurtainSfx();
          this.thirdPersonCamera.triggerSpellZoom(1.2, 0.12);
          this.abilityStimulusTimer = Math.max(this.abilityStimulusTimer, 1.8);
        } else if (payload.type === 'spirit_pillars') {
          this.interactionSfx?.playSpiritPillarsSfx();
          this.thirdPersonCamera.triggerSpellZoom(1.38, 0.12);
          this.abilityStimulusTimer = Math.max(this.abilityStimulusTimer, 2.0);
        } else if (payload.type === 'rune_nova') {
          this.interactionSfx?.playRuneNovaSfx();
          this.thirdPersonCamera.triggerSpellZoom(1.45, 0.12);
          this.abilityStimulusTimer = Math.max(this.abilityStimulusTimer, 2.2);
        }
        this.enemySystem.handlePlayerSpellCast(payload, this.combatCallbacks);
      }),
      this.eventBus.on('player:action', () => {
        this.handleContextInteract();
      }),
      this.eventBus.on('player:footstep', ({ x, y, z, isRunning }) => {
        const sample = this.heightfield.sampleTerrainInto(x, z, this.footstepSampleScratch);
        const inShallowOrWater = sample.waterDepth > 0.02 || y <= OPEN_WORLD_WATER_LEVEL + 0.14;
        const stepSurface = inShallowOrWater ? 'water' : sample.surfaceType;
        this.interactionSfx?.playFootstep(stepSurface, isRunning);
        if (stepSurface === 'grass') {
          this.interactionSfx?.playGrassRustle(isRunning ? 0.95 : 0.55);
        }
        if (inShallowOrWater) {
          this.chunkManager.triggerWaterRipple(
            x,
            z,
            this.lastElapsedTime,
            isRunning ? 1.28 : 0.85,
            0.05
          );
          this.wadeSplashCooldown = isRunning ? 0.24 : 0.36;
        }
      }),
      this.eventBus.on('player:landed', ({ x, y, z, impactSpeed }) => {
        const sample = this.heightfield.sampleTerrainInto(x, z, this.footstepSampleScratch);
        const inWater = sample.waterDepth > 0.02 || y <= OPEN_WORLD_WATER_LEVEL + 0.2;
        this.interactionSfx?.playLanding(inWater ? 'water' : sample.surfaceType, impactSpeed);
        if (inWater) {
          this.chunkManager.triggerWaterRipple(x, z, this.lastElapsedTime, 1.48, 0.03);
        } else if (impactSpeed > 4.2) {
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
      this.eventBus.on('player:attack', ({ step }) => {
        this.interactionSfx?.playSwordSlash(step);
        if (step === 3) {
          this.abilityStimulusTimer = Math.max(this.abilityStimulusTimer, 0.75);
        }
      }),
      this.eventBus.on('player:dash', ({ x, y, z, dirX, dirZ }) => {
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
      this.eventBus.on('dialogue:changed', ({ dialogue }) => {
        if (!dialogue && this.activeDialogue) {
          this.npcSystem.endConversation(this.activeDialogue.npcId);
        }
        this.activeDialogue = dialogue;
      }),
      this.eventBus.on('dialogue:actionRequested', ({ npcId, actionKind, propertyId }) => {
        this.executeNpcAction(npcId, actionKind, propertyId);
      })
    );

    this.onWindowKeyDown = (event: KeyboardEvent): void => {
      if (this.activeDialogue) {
        if (event.key === 'Escape') {
          this.closeDialogue();
        } else if (event.key === '1') {
          this.executeNpcAction(
            this.activeDialogue.npcId,
            this.activeDialogue.actionKind,
            this.activeDialogue.propertyId
          );
        }
        return;
      }

      if (event.defaultPrevented || event.repeat || event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      ) {
        return;
      }
      if (event.code === 'KeyG') {
        const nextAura = getNextAuraPreset(this.auraPreset);
        this.setAuraPreset(nextAura);
        this.interactionSfx?.playLanternToggle(true);
        const spec = getAuraPresetSpec(nextAura);
        this.eventBus.emit('interaction:feedback', {
          message: `Aura Elemental: ${spec.label}`,
        });
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', this.onWindowKeyDown);
    }

    this.setAuraPreset(this.auraPreset);
    this.player.syncTransform(
      this.movement.position,
      this.movement.yaw,
      'IDLE',
      0,
      0.016,
      0
    );
    this.thirdPersonCamera.update(0.016, this.movement.position);
    this.updateDynamicLanterns(spawnX, spawnZ, 0);
    this.setRenderMode('SURFACE_ASCII_3D');
  }

  private handleChunkLoaded(ev: ChunkLifecycleEvent): void {
    this.npcSystem.onChunkLoaded(ev.key, ev.chunkX, ev.chunkZ, ev.property);
    this.wildlifeSystem.onChunkLoaded(
      ev.key,
      ev.chunkX,
      ev.chunkZ,
      ev.biome,
      ev.property?.archetype ?? null
    );
    this.birdFlockingSystem.onChunkLoaded(ev.key, ev.chunkX, ev.chunkZ, ev.biome);
    this.wolfPackSystem.onChunkLoaded(ev.key, ev.chunkX, ev.chunkZ, ev.biome);
    this.enemySystem.onChunkLoaded(
      ev.key,
      ev.chunkX,
      ev.chunkZ,
      ev.biome,
      ev.property?.archetype ?? null,
      ev.property ? { x: ev.property.centerX, z: ev.property.centerZ } : undefined
    );

    // Register chunk NPCs into InteractionSystem
    const allNpcs = this.npcSystem.getAllNpcs();
    for (let i = 0; i < allNpcs.length; i++) {
      const npc = allNpcs[i];
      if (npc.chunkKey !== ev.key) continue;
      const targetId = `chunk:${ev.key}:npc:${npc.snapshot.id}`;
      this.npcInteractionIdCache.set(npc.snapshot.id, targetId);
      this.interactionSystem.register({
        id: targetId,
        kind: 'npc',
        x: npc.snapshot.x,
        y: npc.snapshot.y,
        z: npc.snapshot.z,
        radius: 3.4,
        getPromptLabel: () => `Conversar · ${npc.profile.name}`,
        onInteract: () => {
          const dlg = this.npcSystem.beginConversation(npc.snapshot.id);
          if (dlg) {
            this.activeDialogue = dlg;
            this.interactionSfx?.playNpcDialogueBlip();
            this.eventBus.emit('dialogue:changed', { dialogue: dlg });
          }
        },
      });
    }

    // Register toggleable lanterns
    for (let i = 0; i < ev.lanterns.length; i++) {
      const lantern = ev.lanterns[i];
      this.interactionSystem.register({
        id: `chunk:${ev.key}:lantern:${lantern.spec.id}`,
        kind: 'lantern',
        x: lantern.spec.x,
        y: lantern.spec.y,
        z: lantern.spec.z,
        radius: 3.0,
        getPromptLabel: () => (lantern.spec.lit ? 'Apagar Lanterna' : 'Acender Lanterna'),
        onInteract: () => {
          const nowLit = this.chunkManager.toggleLantern(lantern);
          this.interactionSfx?.playLanternToggle(nowLit);
          return nowLit ? 'Lanterna acesa — luz âmbar restaurada' : 'Lanterna apagada';
        },
      });
    }

    // Register animated double property gate
    if (ev.gate) {
      const gate = ev.gate;
      this.interactionSystem.register({
        id: `chunk:${ev.key}:gate:${gate.spec.id}`,
        kind: 'gate',
        x: gate.spec.x,
        y: gate.spec.y,
        z: gate.spec.z,
        radius: 3.3,
        getPromptLabel: () =>
          gate.isOpen ? `Fechar Portão · ${gate.spec.propertyName}` : `Abrir Portão · ${gate.spec.propertyName}`,
        onInteract: () => {
          const opened = this.chunkManager.toggleGate(gate);
          this.interactionSfx?.playGateSwing(opened);
          return opened ? `Portão de ${gate.spec.propertyName} aberto` : `Portão fechado`;
        },
      });
    }

    // Register swinging bronze shrine bell
    if (ev.bell) {
      const bell = ev.bell;
      this.interactionSystem.register({
        id: `chunk:${ev.key}:bell:${bell.spec.id}`,
        kind: 'bell',
        x: bell.spec.x,
        y: bell.spec.y,
        z: bell.spec.z,
        radius: 3.2,
        getPromptLabel: () => `Tocar Sino · ${bell.spec.propertyName}`,
        onInteract: () => {
          this.chunkManager.ringBell(bell);
          this.interactionSfx?.playTempleBell();
          this.crimsonAbility.trigger({
            x: bell.spec.x,
            y: bell.spec.y - 1.5,
            z: bell.spec.z,
          });
          this.abilityStimulusTimer = 1.6;
          this.survival.vitals.restoreHealth(25);
          this.survival.vitals.restoreHunger(20);
          this.survival.vitals.setStamina(100);
          this.survival.vitals.setEnergy(100);
          return `Sino de ${bell.spec.propertyName} ressoou — Vigor restaurado`;
        },
      });
    }
  }

  private handleChunkUnloaded(chunkKey: string): void {
    const chunkPrefix = `chunk:${chunkKey}:`;
    this.interactionSystem.unregisterByPrefix(chunkPrefix);
    for (const [npcId, cachedTargetId] of this.npcInteractionIdCache) {
      if (cachedTargetId.startsWith(chunkPrefix)) {
        this.npcInteractionIdCache.delete(npcId);
      }
    }
    this.npcSystem.onChunkUnloaded(chunkKey);
    this.wildlifeSystem.onChunkUnloaded(chunkKey);
    this.birdFlockingSystem.onChunkUnloaded(chunkKey);
    this.wolfPackSystem.onChunkUnloaded(chunkKey);
    this.enemySystem.onChunkUnloaded(chunkKey);
  }

  private closeDialogue(): void {
    if (!this.activeDialogue) return;
    this.npcSystem.endConversation(this.activeDialogue.npcId);
    this.activeDialogue = null;
    this.eventBus.emit('dialogue:changed', { dialogue: null });
  }

  private handleContextInteract(): void {
    if (this.activeDialogue) {
      this.closeDialogue();
      return;
    }

    const pos = this.controller.getPosition();
    const res = this.interactionSystem.triggerActive(pos.x, pos.z, this.movement.yaw);
    if (res) {
      if (res.feedback) {
        this.eventBus.emit('interaction:feedback', { message: res.feedback });
      }
      return;
    }

    // Fallback when nothing interactable is within 3.2m: cycle elemental hero aura
    const nextAura = getNextAuraPreset(this.auraPreset);
    this.setAuraPreset(nextAura);
    this.interactionSfx?.playLanternToggle(true);
    const spec = getAuraPresetSpec(nextAura);
    this.eventBus.emit('interaction:feedback', {
      message: `Aura Elemental: ${spec.label}`,
    });
  }

  private executeNpcAction(
    _npcId: string,
    actionKind: NpcActionKind,
    propertyId: string | null
  ): void {
    this.interactionSfx?.playNpcDialogueBlip();
    const pos = this.controller.getPosition();

    if (actionKind === 'bless_stamina') {
      this.survival.vitals.restoreHealth(30);
      this.survival.vitals.setStamina(100);
      this.survival.vitals.setEnergy(100);
      this.crimsonAbility.trigger({ x: pos.x, y: pos.y + 0.3, z: pos.z });
      this.eventBus.emit('interaction:feedback', {
        message: 'Bênção recebida — Vida, Stamina e Energia restauradas',
      });
    } else if (actionKind === 'light_lanterns') {
      const lit = propertyId ? this.chunkManager.lightAllLanternsForProperty(propertyId) : 0;
      this.interactionSfx?.playLanternToggle(true);
      this.eventBus.emit('interaction:feedback', {
        message:
          lit > 0
            ? `${lit} lanterna(s) da propriedade acesas`
            : 'Todas as lanternas da propriedade já brilham na noite',
      });
    } else {
      const nearest = this.chunkManager.findNearestPropertyFrom(pos.x, pos.z);
      this.survival.vitals.restoreHunger(25);
      if (nearest) {
        this.chunkManager.setMarkedLandmark(nearest.centerX, nearest.centerZ);
        this.eventBus.emit('interaction:feedback', {
          message: `Marcado [*] no minimapa: ${nearest.name} (+25 Fome)`,
        });
      } else {
        this.eventBus.emit('interaction:feedback', {
          message: 'Chá quente servido (+25 Fome)',
        });
      }
    }
    this.closeDialogue();
  }

  public getWorldSeed(): string {
    return this.worldSeed;
  }

  public getLoadedChunkCount(): number {
    return this.chunkManager.getLoadedChunkCount();
  }

  public getFocusPosition(out: THREE.Vector3): THREE.Vector3 {
    const p = this.controller.getPosition();
    return out.set(p.x, p.y, p.z);
  }

  public getAuraPreset(): AuraPreset {
    return this.auraPreset;
  }

  public setAuraPreset(preset: AuraPreset): void {
    this.auraPreset = preset;
    this.player.setAuraPreset(preset);
    this.emissiveFx.setAuraPreset(preset);
    const charmColor = getAuraPrimaryColorHex(preset);
    this.lightRegistry.updatePointLight('owPlayerCharm', undefined, undefined, charmColor);
    if (typeof document !== 'undefined') {
      document.body.dataset.auraPreset = preset;
    }
  }

  public setRenderMode(mode: RenderMode): void {
    const isWire = mode === 'WIREFRAME';
    const rawSurface = mode !== 'SURFACE_ASCII_3D' && mode !== 'LEGACY_SURFACE';
    this.lightRegistry.setGlobalRawMode(rawSurface);
    this.lightRegistry.setGlobalWireframe(isWire);
    this.materialFactory.setGlobalRawMode(rawSurface);
    this.materialFactory.setGlobalWireframe(isWire);
    this.chunkManager.setWireframe(isWire);
    this.npcSystem.setWireframe(isWire);
    this.wildlifeSystem.setWireframe(isWire);
    this.birdFlockingSystem.setWireframe(isWire);
    this.wolfPackSystem.setWireframe(isWire);
    this.enemySystem.setWireframe(isWire);
    this.allySummon.setWireframe(isWire);
    this.emissiveFx.setWireframe(isWire);
    this.spellVfx.setWireframe(isWire);
    this.grassCarpet.setWireframe(isWire);
    this.sanctuaryWisp.setWireframe(isWire);
    this.companionWisp.setWireframe(isWire);
    this.atmosphere.setWireframe(isWire);
    this.dustAndSparks.setWireframe(isWire);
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

  public setGrassGlyphMode(mode: GrassGlyphMode): void {
    this.chunkManager.setGrassGlyphMode(mode);
    this.grassCarpet.setGlyphMode(mode);
  }

  public setGrassOverlapDensity(density: number): void {
    this.chunkManager.setGrassOverlapDensity(density);
    this.grassCarpet.setOverlapDensity(density);
  }

  public setFoliageOverlapEnabled(enabled: boolean): void {
    this.chunkManager.setFoliageOverlapEnabled(enabled);
  }

  public setWindIntensity(intensity: number): void {
    this.currentWindSpeed = intensity;
    this.materialFactory.setGlobalWindMultiplier(intensity);
    this.chunkManager.setWindIntensity(intensity);
    this.grassCarpet.setWindIntensity(intensity);
  }

  public setRainIntensity(intensity: number): void {
    this.currentRainIntensity = intensity;
    this.atmosphere.setRainIntensity(intensity);
  }

  public setSceneryBrightness(brightness: number): void {
    this.lightRegistry.setGlobalSceneryBrightness(brightness);
  }

  public setCoatFoldContrast(contrast: number): void {
    this.lightRegistry.setGlobalFoldContrast(contrast);
  }

  public setFogDensity(density: number): void {
    const clamped = Math.max(0.002, Math.min(0.05, density));
    this.fog.density = clamped;
    this.lightRegistry.setFog(0x060d14, clamped);
  }

  public getMinimapSnapshot(radius = 64): MinimapSnapshot {
    const pos = this.controller.getPosition();
    return this.chunkManager.getMinimapSnapshot(pos.x, pos.z, radius);
  }

  public setTemperatureCycleEnabled(enabled: boolean): void {
    this.lightRegistry.setTemperatureCycleEnabled(enabled);
  }

  public castSpell(key: SpellKey): boolean {
    if (this.disposed) return false;
    return this.controller.triggerSpell(key);
  }

  public spawnEnemyWave(): number {
    if (this.disposed) return 0;
    const p = this.controller.getPosition();
    const spawned = this.enemySystem.spawnTestWave(p.x, p.z, this.movement.yaw);
    this.interactionSfx?.playChannelerCastSfx();
    this.thirdPersonCamera.addShake(0.1, 0.16);
    this.eventBus.emit('interaction:feedback', {
      message: `Onda Tática invocada (${spawned.length} inimigos)`,
    });
    return spawned.length;
  }

  public triggerAbility(): void {
    if (this.disposed) return;
    if (!this.controller.triggerSpell('spiritPillars', true)) {
      const p = this.controller.getPosition();
      this.spellVfx.castSpiritPillars({ x: p.x, y: p.y, z: p.z });
      this.abilityStimulusTimer = 2.0;
      this.interactionSfx?.playSpiritPillarsSfx();
    }
  }

  public resetHeroCamera(): void {
    this.controller.resetCameraBehindPlayer();
  }

  public getZoomCellScale(): number {
    const dist = this.thirdPersonCamera.getDistance();
    return THREE.MathUtils.clamp(0.84 + (dist / 9.2) * 0.22, 0.82, 1.12);
  }

  public resize(width: number, height: number): void {
    this.thirdPersonCamera.resize(width, height);
  }

  private updateDynamicLanterns(px: number, pz: number, elapsedTime: number): void {
    this.chunkManager.collectNearestLanterns(
      px,
      pz,
      MAX_DYNAMIC_LANTERN_LIGHTS,
      this.nearbyLanternsScratch
    );

    for (let i = 0; i < this.dynamicLanterns.length; i++) {
      const slot = this.dynamicLanterns[i];
      const target = this.nearbyLanternsScratch[i];
      if (target) {
        slot.light.position.set(target.x, target.y, target.z);
        const flicker =
          1.0 +
          Math.sin(elapsedTime * 5.2 + slot.phase) * 0.06 +
          Math.sin(elapsedTime * 11.4 + slot.phase * 1.7) * 0.03;
        const intensity = slot.baseIntensity * flicker;
        slot.light.intensity = intensity;
        _tmpVec.set(target.x, target.y, target.z);
        this.lightRegistry.updatePointLight(slot.id, _tmpVec, intensity);
      } else {
        slot.light.intensity = 0;
        this.lightRegistry.updatePointLight(slot.id, undefined, 0);
      }
    }

    const charmPos = this.player.getLanternLightPosition();
    const charmFlicker = 1.0 + Math.sin(elapsedTime * 5.8) * 0.045;
    this.lightRegistry.updatePointLight('owPlayerCharm', charmPos, 0.95 * charmFlicker);

    const bladeIgnite = this.player.getWeaponCombatIntensity();
    this.player.getBladeLightPosition(this.bladePosScratch);
    const bladeFlicker = 1.0 + Math.sin(elapsedTime * 11.2) * 0.08;
    this.lightRegistry.updatePointLight(
      'owBladeFlame',
      this.bladePosScratch,
      bladeIgnite > 0.02 ? 1.85 * bladeIgnite * bladeFlicker : 0
    );
  }

  private pushMinimapPoint(
    pool: MinimapEntityPoint[],
    out: MinimapEntityPoint[],
    x: number,
    z: number
  ): void {
    const idx = out.length;
    let slot = pool[idx];
    if (!slot) {
      slot = { x: 0, z: 0 };
      pool.push(slot);
    }
    slot.x = x;
    slot.z = z;
    out.push(slot);
  }

  private pushDynamicShadowCaster(
    x: number,
    z: number,
    radius: number,
    opacity: number,
    height: number,
    poolIdx: number
  ): number {
    let slot = this.fakeShadowDynamicPool[poolIdx];
    if (!slot) {
      slot = { x: 0, z: 0, radius: 1, opacity: 0.5, height: 1.7 };
      this.fakeShadowDynamicPool.push(slot);
    }
    slot.x = x;
    slot.z = z;
    slot.radius = radius;
    slot.opacity = opacity;
    slot.height = height;
    this.fakeShadowCastersScratch.push(slot);
    return poolIdx + 1;
  }

  private emitMinimapSnapshot(
    playerX: number,
    playerZ: number,
    playerYaw: number,
    biomeName: string
  ): void {
    const radius = 64;
    const maxDistSq = radius * radius;
    const snapshot = this.chunkManager.getMinimapSnapshot(playerX, playerZ, radius);

    this.minimapEnemiesOut.length = 0;
    const enemies = this.enemySystem.combat.enemies;
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (!e.active) continue;
      const dx = e.x - playerX;
      const dz = e.z - playerZ;
      if (dx * dx + dz * dz <= maxDistSq) {
        this.pushMinimapPoint(this.minimapEnemyPool, this.minimapEnemiesOut, e.x, e.z);
      }
    }

    this.allySummon.collectActivePositions(
      playerX,
      playerZ,
      maxDistSq,
      this.minimapAllyPool,
      this.minimapAlliesOut
    );

    this.minimapNpcsOut.length = 0;
    const npcs = this.npcSystem.getAllNpcs();
    for (let i = 0; i < npcs.length; i++) {
      const npc = npcs[i];
      const dx = npc.snapshot.x - playerX;
      const dz = npc.snapshot.z - playerZ;
      if (dx * dx + dz * dz <= maxDistSq) {
        this.pushMinimapPoint(
          this.minimapNpcPool,
          this.minimapNpcsOut,
          npc.snapshot.x,
          npc.snapshot.z
        );
      }
    }

    const activeProp = this.chunkManager.getActivePropertyAt(playerX, playerZ);
    const propertyName = activeProp ? activeProp.name : null;

    if (!this.minimapPayloadScratch) {
      this.minimapPayloadScratch = {
        snapshot,
        playerX,
        playerZ,
        playerYaw,
        biomeName,
        propertyName,
        enemies: this.minimapEnemiesOut,
        allies: this.minimapAlliesOut,
        npcs: this.minimapNpcsOut,
      };
    } else {
      this.minimapPayloadScratch.snapshot = snapshot;
      this.minimapPayloadScratch.playerX = playerX;
      this.minimapPayloadScratch.playerZ = playerZ;
      this.minimapPayloadScratch.playerYaw = playerYaw;
      this.minimapPayloadScratch.biomeName = biomeName;
      this.minimapPayloadScratch.propertyName = propertyName;
    }

    this.eventBus.emit('minimap:snapshot', this.minimapPayloadScratch);
  }

  public update(dt: number, elapsedTime: number): void {
    if (this.disposed) return;

    this.lastElapsedTime = elapsedTime;

    const prevPos = this.controller.getPosition();
    this.combatPlayerScratch.x = prevPos.x;
    this.combatPlayerScratch.y = prevPos.y;
    this.combatPlayerScratch.z = prevPos.z;
    this.combatPlayerScratch.vx = this.movement.velocity.x;
    this.combatPlayerScratch.vz = this.movement.velocity.z;
    this.combatPlayerScratch.yaw = this.movement.yaw;
    this.combatPlayerScratch.isDashing = this.movement.isDashing();
    const combatStep = this.enemySystem.update(
      dt,
      elapsedTime,
      this.camera,
      this.combatPlayerScratch,
      this.combatCallbacks
    );
    const simDt = combatStep.simDt;

    if (simDt > 0) {
      this.controller.update(simDt, elapsedTime);
    } else {
      // Keep camera shake ticking cleanly even during 0.04s hitstop freeze
      this.thirdPersonCamera.update(dt, this.movement.position);
    }
    const pos = this.controller.getPosition();
    this.lightRegistry.setPlayerWorldPosition(pos.x, pos.y, pos.z);
    const terrainSample = this.heightfield.sampleTerrainInto(pos.x, pos.z, this.terrainSampleScratch);

    const horizSpeedNow = Math.hypot(this.movement.velocity.x, this.movement.velocity.z);
    this.chunkManager.setPlayerWaterState(
      pos.x,
      pos.y,
      pos.z,
      this.movement.yaw,
      horizSpeedNow,
      this.player.getWeaponCombatIntensity()
    );
    this.chunkManager.update(
      dt,
      elapsedTime,
      pos.x,
      pos.y,
      pos.z,
      this.movement.velocity.x,
      this.movement.velocity.z
    );
    this.grassCarpet.setPlayerPosition(pos.x, pos.y, pos.z);
    this.grassCarpet.setPlayerVelocity(this.movement.velocity.x, this.movement.velocity.z);
    this.grassCarpet.update(dt, elapsedTime);
    this.wadeSplashCooldown = Math.max(0, this.wadeSplashCooldown - dt);
    if ((terrainSample.waterDepth > 0.02 || pos.y <= OPEN_WORLD_WATER_LEVEL + 0.12) && this.movement.grounded) {
      if (horizSpeedNow > 0.35) {
        const isFast = horizSpeedNow > 5.8;
        this.chunkManager.triggerWaterRipple(
          pos.x,
          pos.z,
          elapsedTime,
          isFast ? 1.18 : 0.78,
          isFast ? 0.12 : 0.18
        );
        if (this.wadeSplashCooldown <= 0) {
          this.interactionSfx?.playFootstep('water', isFast);
          this.wadeSplashCooldown = isFast ? 0.26 : 0.42;
        }
      }
    }
    this.updateDynamicLanterns(pos.x, pos.z, elapsedTime);

    // Update Procedural NPCs & sync their live patrolling positions in InteractionSystem (zero-alloc)
    this.npcSystem.update(dt, elapsedTime, pos.x, pos.z);
    const allNpcs = this.npcSystem.getAllNpcs();
    for (let i = 0; i < allNpcs.length; i++) {
      const npc = allNpcs[i];
      const dx = npc.snapshot.x - pos.x;
      const dz = npc.snapshot.z - pos.z;
      if (dx * dx + dz * dz < 64) {
        let targetId = this.npcInteractionIdCache.get(npc.snapshot.id);
        if (!targetId) {
          targetId = `chunk:${npc.chunkKey}:npc:${npc.snapshot.id}`;
          this.npcInteractionIdCache.set(npc.snapshot.id, targetId);
        }
        this.interactionSystem.updateTargetPosition(
          targetId,
          npc.snapshot.x,
          npc.snapshot.y,
          npc.snapshot.z
        );
      }
    }

    // Update Biome Wildlife AI (Deer graze/alert/flee, Foxes, Crows, Batched Fireflies/Koi)
    this.abilityStimulusTimer = Math.max(0, this.abilityStimulusTimer - dt);
    const playerState = this.controller.getState();
    const isSprinting = playerState === 'RUNNING';

    this.wildlifeStimulusScratch.playerX = pos.x;
    this.wildlifeStimulusScratch.playerY = pos.y;
    this.wildlifeStimulusScratch.playerZ = pos.z;
    this.wildlifeStimulusScratch.playerSprinting = isSprinting;
    this.wildlifeStimulusScratch.playerSpeed = horizSpeedNow;
    this.wildlifeStimulusScratch.abilityPulseActive = this.abilityStimulusTimer > 0;

    this.wildlifeSystem.update(dt, elapsedTime, this.wildlifeStimulusScratch);
    this.birdFlockingSystem.update(dt, this.wildlifeStimulusScratch);
    this.wolfPackSystem.update(dt, this.wildlifeStimulusScratch);

    const isStalked = this.wolfPackSystem.isPlayerBeingStalked();
    if (isStalked && !this.wasWolfStalking) {
      this.eventBus.emit('interaction:feedback', {
        message: 'Matilha de lobos à espreita — use [E] para dispersar',
      });
    }
    this.wasWolfStalking = isStalked;

    // Auto-close dialogue if player walks far away from the NPC
    if (this.activeDialogue) {
      const speaker = this.npcSystem.getNpcById(this.activeDialogue.npcId);
      if (
        !speaker ||
        Math.hypot(speaker.snapshot.x - pos.x, speaker.snapshot.z - pos.z) > 7.5
      ) {
        this.closeDialogue();
      }
    }

    // Evaluate Unified `[F]` Interaction Prompt & emit only on change
    const prompt = this.interactionSystem.evaluate(pos.x, pos.z, this.movement.yaw);
    const promptKey = prompt ? `${prompt.id}:${prompt.label}` : '';
    if (promptKey !== this.lastPromptKey) {
      this.lastPromptKey = promptKey;
      this.eventBus.emit('interaction:promptChanged', { prompt });
    }

    // Drive Dynamic Biome Soundscape (footsteps & landings are now phase-locked via EventBus)
    if (this.ambientSoundscape && this.audioEngine?.isReady()) {
      this.waterCheckTimer -= dt;
      if (this.waterCheckTimer <= 0) {
        this.waterCheckTimer = 0.65;
        this.cachedNearestWater = this.chunkManager.getNearestWaterDistance(pos.x, pos.z);
      }
      this.soundscapeInputScratch.windSpeed = this.currentWindSpeed;
      this.soundscapeInputScratch.rainIntensity = this.currentRainIntensity;
      this.soundscapeInputScratch.altitudeY = pos.y;
      this.soundscapeInputScratch.biome = terrainSample.biome;
      this.soundscapeInputScratch.nearProperty = terrainSample.propertyId !== null;
      this.soundscapeInputScratch.nearestWater = this.cachedNearestWater;
      this.ambientSoundscape.update(dt, elapsedTime, this.soundscapeInputScratch);
    }

    this.emissiveFx.update(dt, elapsedTime);
    this.spellVfx.update(dt, elapsedTime);
    this.allySummon.update(simDt, elapsedTime, pos, this.movement.yaw);
    this.companionWisp.setFollowTarget(pos.x, pos.y + 2.35, pos.z);
    this.sanctuaryWisp.update(dt, elapsedTime);
    this.companionWisp.update(dt, elapsedTime);

    this.fakeShadowUpdateTimer -= dt;
    if (this.fakeShadowUpdateTimer <= 0) {
      this.fakeShadowUpdateTimer = 0.066;
      const shadowRange = 34.0;
      const shadowRangeSq = shadowRange * shadowRange;
      this.chunkManager.collectFakeShadowCasters(
        pos.x,
        pos.z,
        shadowRange,
        this.fakeShadowCastersScratch
      );

      this.fakeShadowPlayerCaster.x = pos.x;
      this.fakeShadowPlayerCaster.z = pos.z;
      this.fakeShadowCastersScratch.push(this.fakeShadowPlayerCaster);

      let poolIdx = 0;
      this.allySummon.collectActivePositions(
        pos.x,
        pos.z,
        shadowRangeSq,
        this.fakeShadowAllyPosPool,
        this.fakeShadowAllyPosOut
      );
      for (let i = 0; i < this.fakeShadowAllyPosOut.length; i++) {
        const a = this.fakeShadowAllyPosOut[i];
        poolIdx = this.pushDynamicShadowCaster(a.x, a.z, 0.85, 0.55, 1.7, poolIdx);
      }

      const enemies = this.enemySystem.combat.enemies;
      for (let i = 0; i < enemies.length; i++) {
        const e = enemies[i];
        if (!e.active) continue;
        const dx = e.x - pos.x;
        const dz = e.z - pos.z;
        if (dx * dx + dz * dz <= shadowRangeSq) {
          poolIdx = this.pushDynamicShadowCaster(e.x, e.z, 0.85, 0.55, 1.75, poolIdx);
        }
      }

      for (let i = 0; i < allNpcs.length; i++) {
        const npc = allNpcs[i];
        const dx = npc.snapshot.x - pos.x;
        const dz = npc.snapshot.z - pos.z;
        if (dx * dx + dz * dz <= shadowRangeSq) {
          poolIdx = this.pushDynamicShadowCaster(
            npc.snapshot.x,
            npc.snapshot.z,
            0.78,
            0.50,
            1.7,
            poolIdx
          );
        }
      }

      this.fakeShadowMap.update(
        pos.x,
        pos.z,
        this.moonDirNormalized,
        this.fakeShadowCastersScratch
      );
      this.lightRegistry.setFakeShadowMap(
        this.fakeShadowMap.texture,
        this.fakeShadowMap.center,
        this.fakeShadowMap.extent
      );
    }

    this.lightRegistry.update(dt, elapsedTime);
    this.moonLight.color.copy(this.lightRegistry.dirLightColor);
    this.hemiLight.color.copy(this.lightRegistry.hemiSkyColor);
    this.hemiLight.groundColor.copy(this.lightRegistry.hemiGroundColor);
    this.materialFactory.update(dt, elapsedTime);

    this.atmosphere.group.position.set(pos.x, pos.y, pos.z);
    this.atmosphere.update(dt, elapsedTime);
    this.dustAndSparks.setFocusPosition(pos.x, pos.y, pos.z);
    this.dustAndSparks.setWindVelocity(
      this.currentWindSpeed * 0.6,
      this.currentWindSpeed * 0.28
    );
    this.dustAndSparks.update(dt, elapsedTime);

    // Emit topographic minimap snapshot at ~6.6 Hz (0.15s) with zero per-frame allocations
    this.minimapEmitTimer -= dt;
    if (this.minimapEmitTimer <= 0) {
      this.minimapEmitTimer = 0.15;
      this.emitMinimapSnapshot(
        pos.x,
        pos.z,
        this.movement.yaw,
        BIOME_DEFINITIONS[terrainSample.biome].displayName
      );
    }

    // Throttle DOM telemetry dataset writes to ~4Hz with change detection (eliminates 60Hz DOM thrashing)
    this.datasetSyncTimer -= dt;
    if (typeof document !== 'undefined' && this.datasetSyncTimer <= 0) {
      this.datasetSyncTimer = 0.25;
      const ds = document.body.dataset;
      const setDs = (key: string, val: string): void => {
        if (this.lastDatasetValues[key] !== val) {
          this.lastDatasetValues[key] = val;
          ds[key] = val;
        }
      };

      setDs('worldSeed', this.worldSeed);
      setDs('playerX', pos.x.toFixed(1));
      setDs('playerY', pos.y.toFixed(2));
      setDs('playerZ', pos.z.toFixed(1));
      setDs('loadedChunks', String(this.chunkManager.getLoadedChunkCount()));
      setDs('biome', terrainSample.biome);
      const activeProp = this.chunkManager.getActivePropertyAt(pos.x, pos.z);
      setDs(
        'nearbyStructure',
        activeProp ? `${activeProp.archetype}:${activeProp.name}` : 'wilderness'
      );
      setDs('waterDepth', terrainSample.waterDepth.toFixed(2));
      setDs('isShallowWater', terrainSample.isShallowWater ? 'true' : 'false');
      setDs('npcCount', String(allNpcs.length));
      setDs(
        'wildlifeCount',
        String(
          this.wildlifeSystem.getActiveCount() +
            this.birdFlockingSystem.getActiveBirdCount() +
            this.wolfPackSystem.getActiveWolfCount()
        )
      );
      setDs(
        'fleeingCount',
        String(this.wildlifeSystem.getFleeingCount() + this.wolfPackSystem.getFleeingWolfCount())
      );
      setDs('flockCount', String(this.birdFlockingSystem.getFlockCount()));
      setDs('flockBirdCount', String(this.birdFlockingSystem.getActiveBirdCount()));
      setDs('scatteringBirdCount', String(this.birdFlockingSystem.getScatteringBirdCount()));
      setDs('wolfPackCount', String(this.wolfPackSystem.getPackCount()));
      setDs('wolfCount', String(this.wolfPackSystem.getActiveWolfCount()));
      setDs('wolfStates', this.wolfPackSystem.getPackStateSummary());
      setDs('interactableCount', String(this.interactionSystem.getTargetCount()));
      setDs('comboStep', String(this.controller.getComboStep()));
      setDs('dashReady', this.controller.isDashReady() ? 'true' : 'false');
      setDs('cameraFov', this.thirdPersonCamera.getFov().toFixed(1));
      setDs('cameraDist', this.thirdPersonCamera.getActiveDistance().toFixed(2));
      setDs('weaponIgnite', this.player.getWeaponCombatIntensity().toFixed(2));
      setDs('activeSpell', this.spellVfx.getActiveSpellType() ?? 'none');
      const cds = this.controller.getSpellCooldowns();
      setDs('spellQReady', cds.flameCurtain.ready ? 'true' : 'false');
      setDs('spellEReady', cds.spiritPillars.ready ? 'true' : 'false');
      setDs('spellRReady', cds.runeNova.ready ? 'true' : 'false');
      setDs('enemyCount', String(combatStep.activeEnemies));
      setDs('enemiesDefeated', String(combatStep.defeatedEnemies));
      setDs('activeTelegraphs', String(combatStep.activeTelegraphs));
      setDs('lastDamageDealt', String(this.enemySystem.combat.getLastDamageDealt()));
      setDs('playerHealth', String(Math.round(this.survival.vitals.getHealth())));
      setDs('combatHitstop', combatStep.hitstopActive ? 'true' : 'false');
      setDs('activeAllies', String(this.allySummon.getActiveCount()));
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.npcInteractionIdCache.clear();

    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.onWindowKeyDown);
    }

    for (let i = 0; i < this.unsubscribers.length; i++) {
      this.unsubscribers[i]();
    }
    this.unsubscribers.length = 0;

    this.interactionSystem.clear();
    this.npcSystem.dispose();
    this.wildlifeSystem.dispose();
    this.birdFlockingSystem.dispose();
    this.wolfPackSystem.dispose();
    this.enemySystem.dispose();
    this.allySummon.dispose();
    this.controller.dispose();
    this.player.dispose();
    this.chunkManager.dispose();
    this.grassCarpet.dispose();
    this.spellVfx.dispose();
    this.emissiveFx.dispose();
    this.sanctuaryWisp.dispose();
    this.companionWisp.dispose();
    this.atmosphere.dispose();
    this.dustAndSparks.dispose();
    this.materialFactory.dispose();
    this.pbrTextures.dispose();
    this.surfaceBundle.dispose();
    this.spellAtlas.dispose();
    this.foliageAtlas.dispose();
    this.atlas.dispose();
    this.fakeShadowMap.dispose();
    this.lightRegistry.dispose();
    this.scene.clear();
  }
}
