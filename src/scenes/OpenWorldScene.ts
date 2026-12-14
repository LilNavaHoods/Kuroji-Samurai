import * as THREE from 'three';
import { AmbientSoundscape } from '../audio/AmbientSoundscape';
import { InteractionSfx } from '../audio/InteractionSfx';
import { ProceduralAudioEngine } from '../audio/ProceduralAudioEngine';
import { EventBus, KurojiEventMap } from '../core/EventBus';
import { SceneId } from '../core/GameConfig';
import { InputManager } from '../engine/InputManager';
import { IGameScene } from '../engine/SceneManager';
import { ThirdPersonCamera } from '../engine/ThirdPersonCamera';
import { BirdFlockingSystem } from '../entities/BirdFlockingSystem';
import { NpcActionKind, NpcDialoguePayload, NpcSystem } from '../entities/NpcSystem';
import { WildlifeSystem } from '../entities/WildlifeSystem';
import { WolfPackSystem } from '../entities/WolfPackSystem';
import { InteractionSystem } from '../gameplay/InteractionSystem';
import { Player } from '../gameplay/player/Player';
import { PlayerController } from '../gameplay/player/PlayerController';
import { CylinderObstacle, PlayerMovement } from '../gameplay/player/PlayerMovement';
import { PlayerStateMachine } from '../gameplay/player/PlayerStateMachine';
import { SurvivalManager } from '../gameplay/survival/SurvivalManager';
import { AsciiMaterialFactory } from '../graphics/AsciiMaterialFactory';
import { SceneLightRegistry } from '../graphics/AsciiSurfaceMaterial';
import {
  AuraPreset,
  CrimsonAbilityHandle,
  EmissiveFxBuilder,
  SlashTrailHandle,
} from '../graphics/EmissiveFxBuilder';
import { GlyphAtlasGenerator } from '../graphics/GlyphAtlasGenerator';
import { AtmosphericParticlesSystem } from '../graphics/GlyphParticleSystem';
import { RenderMode } from '../graphics/Renderer';
import { GrassGlyphMode } from '../graphics/asciiMath';
import { BIOME_DEFINITIONS } from '../world/BiomeSystem';
import {
  ChunkLifecycleEvent,
  OpenWorldChunkManager,
} from '../world/OpenWorldChunkManager';
import {
  OPEN_WORLD_WATER_LEVEL,
  TerrainHeightfield,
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
  public readonly camera: THREE.PerspectiveCamera;
  public readonly worldSeed: string;

  private readonly eventBus: EventBus<KurojiEventMap>;
  private readonly heightfield: TerrainHeightfield;
  private readonly atlas: GlyphAtlasGenerator;
  private readonly foliageAtlas: GlyphAtlasGenerator;
  private readonly lightRegistry: SceneLightRegistry;
  private readonly materialFactory: AsciiMaterialFactory;
  private readonly chunkManager: OpenWorldChunkManager;
  private readonly npcSystem: NpcSystem;
  private readonly wildlifeSystem: WildlifeSystem;
  private readonly birdFlockingSystem: BirdFlockingSystem;
  private readonly wolfPackSystem: WolfPackSystem;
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
  private readonly atmosphere: AtmosphericParticlesSystem;

  private readonly fog: THREE.FogExp2;
  private readonly moonLight: THREE.DirectionalLight;
  private readonly dynamicLanterns: DynamicLanternSlot[] = [];

  // Pre-allocated scratch buffers (zero per-frame GC)
  private readonly nearbyObstaclesScratch: CylinderObstacle[] = [];
  private readonly cameraObstaclesScratch: CylinderObstacle[] = [];
  private readonly nearbyLanternsScratch: Array<{
    x: number;
    y: number;
    z: number;
    distSq: number;
  }> = [];

  private readonly unsubscribers: Array<() => void> = [];
  private readonly onWindowKeyDown: (event: KeyboardEvent) => void;
  private auraPreset: AuraPreset = 'GOLDEN_FLAME';
  private activeDialogue: NpcDialoguePayload | null = null;
  private lastPromptKey = '';
  private currentWindSpeed = 1.0;
  private currentRainIntensity = 1.0;
  private abilityStimulusTimer = 0;
  private waterCheckTimer = 0;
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
    this.scene.background = new THREE.Color(0x030508);
    this.fog = new THREE.FogExp2(0x030508, 0.0112);
    this.scene.fog = this.fog;

    // 1. Deterministic Heightfield
    this.heightfield = new TerrainHeightfield(this.worldSeed);

    // 2. Nocturnal Moonlight & Light Registry
    const hemiLight = new THREE.HemisphereLight(0x6492ba, 0x162430, 0.96);
    this.scene.add(hemiLight);

    this.moonLight = new THREE.DirectionalLight(0xb8d8f8, 1.88);
    this.moonLight.position.set(-22, 34, -18);
    if (!options.isSoftwareGl) {
      this.moonLight.castShadow = true;
      this.moonLight.shadow.mapSize.set(1024, 1024);
      this.moonLight.shadow.camera.near = 2;
      this.moonLight.shadow.camera.far = 96;
      const d = 32;
      this.moonLight.shadow.camera.left = -d;
      this.moonLight.shadow.camera.right = d;
      this.moonLight.shadow.camera.top = d;
      this.moonLight.shadow.camera.bottom = -d;
      this.moonLight.shadow.bias = -0.0007;
    }
    this.scene.add(this.moonLight);
    this.scene.add(this.moonLight.target);

    const maxAniso = options.isSoftwareGl
      ? 1
      : Math.min(4, options.webglRenderer.capabilities.getMaxAnisotropy());
    this.atlas = new GlyphAtlasGenerator({ maxAnisotropy: maxAniso });
    this.foliageAtlas = GlyphAtlasGenerator.createFoliageGlyphAtlas(maxAniso);

    this.lightRegistry = new SceneLightRegistry();
    this.lightRegistry.setDirectionalLight(new THREE.Vector3(-22, 34, -18), 0xb8d8f8, 1.88);
    this.lightRegistry.setHemisphereLight(0x6492ba, 0x162430, 0.96);
    this.lightRegistry.setFog(0x030508, this.fog.density);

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
      color: 0xffc66e,
      intensity: 1.55,
      distance: 10.5,
      decay: 1.55,
    });
    this.lightRegistry.packLights();

    this.materialFactory = new AsciiMaterialFactory(this.atlas, this.lightRegistry);

    // 3. Entity, Wildlife & Unified Interaction Systems
    this.npcSystem = new NpcSystem(this.heightfield);
    this.scene.add(this.npcSystem.group);

    this.wildlifeSystem = new WildlifeSystem(this.heightfield, (cue) => {
      this.interactionSfx?.playWildlifeSpatialCue(cue.species, cue.x, cue.y, cue.z);
    });
    this.scene.add(this.wildlifeSystem.group);

    this.birdFlockingSystem = new BirdFlockingSystem(this.heightfield, (cue) => {
      this.interactionSfx?.playWildlifeSpatialCue(cue.kind, cue.x, cue.y, cue.z);
    });
    this.scene.add(this.birdFlockingSystem.group);

    this.wolfPackSystem = new WolfPackSystem(this.heightfield, (cue) => {
      this.interactionSfx?.playWildlifeSpatialCue(cue.kind, cue.x, cue.y, cue.z);
    });
    this.scene.add(this.wolfPackSystem.group);

    this.interactionSystem = new InteractionSystem(3.2);

    // 4. Infinite Chunk Streamer wired to NPCs, Wildlife & Interactive Property Objects
    this.chunkManager = new OpenWorldChunkManager({
      heightfield: this.heightfield,
      lightRegistry: this.lightRegistry,
      foliageAtlas: this.foliageAtlas,
      activeRadius: 1,
      onChunkLoaded: (ev) => this.handleChunkLoaded(ev),
      onChunkUnloaded: (key) => this.handleChunkUnloaded(key),
    });
    this.scene.add(this.chunkManager.group);

    // Spawn player at (0, groundY, 2.0) overlooking the starter estate at (11.5, -13.5)
    const spawnX = 0;
    const spawnZ = 2.0;
    const spawnY = this.heightfield.getHeight(spawnX, spawnZ);
    this.chunkManager.warmInitialChunks(spawnX, spawnZ);

    // 5. Playable Character, Dynamic Terrain Movement, Survival & 3rd-Person Camera
    this.player = new Player(this.materialFactory);
    this.scene.add(this.player.group);
    this.scene.add(this.player.afterimageGroup);

    this.emissiveFx = new EmissiveFxBuilder(this.lightRegistry);
    this.crimsonAbility = this.emissiveFx.createCrimsonAbility(this.scene);
    this.scene.add(this.crimsonAbility.group);
    this.slashFx = this.emissiveFx.createSlashTrailFx(this.scene);
    this.scene.add(this.slashFx.group);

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
        minWalkableHeight: OPEN_WORLD_WATER_LEVEL - 0.35,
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
      { distance: 8.6, maxDistance: 15.0 },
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
          minimapLegend: 'S templo · H vila · ~ água',
        };
      },
    });

    // 6. Subtle Slanted Character Rain & Spores following the player
    this.atmosphere = new AtmosphericParticlesSystem({
      foliageAtlas: this.foliageAtlas,
      rainCount: options.isSoftwareGl ? 160 : 320,
      rainAreaRadius: 24.0,
      rainHeight: 16.0,
      sporeCount: options.isSoftwareGl ? 24 : 48,
      sporeAnchor: new THREE.Vector3(spawnX, spawnY + 2.4, spawnZ - 4.0),
      sporeRadius: 10.0,
      seed: this.heightfield.seed + 1409,
    });
    this.scene.add(this.atmosphere.group);

    // 7. Wire Unified `[F]` Interactions, Dialogue Actions, Combat SFX & `[E]` Crimson Ability
    this.unsubscribers.push(
      this.eventBus.on('player:interact', () => {
        this.triggerAbility();
      }),
      this.eventBus.on('player:action', () => {
        this.handleContextInteract();
      }),
      this.eventBus.on('player:footstep', ({ x, z, isRunning }) => {
        const surface = this.heightfield.sampleTerrain(x, z).surfaceType;
        this.interactionSfx?.playFootstep(surface, isRunning);
        if (surface === 'grass') {
          this.interactionSfx?.playGrassRustle(isRunning ? 0.95 : 0.55);
        }
      }),
      this.eventBus.on('player:landed', ({ x, z, impactSpeed }) => {
        const surface = this.heightfield.sampleTerrain(x, z).surfaceType;
        this.interactionSfx?.playLanding(surface, impactSpeed);
      }),
      this.eventBus.on('player:attack', ({ step }) => {
        this.interactionSfx?.playSwordSlash(step);
        if (step === 3) {
          this.abilityStimulusTimer = Math.max(this.abilityStimulusTimer, 0.75);
        }
      }),
      this.eventBus.on('player:dash', () => {
        this.interactionSfx?.playDashWhoosh();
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
      if (!this.activeDialogue) return;
      if (event.key === 'Escape') {
        this.closeDialogue();
      } else if (event.key === '1') {
        this.executeNpcAction(
          this.activeDialogue.npcId,
          this.activeDialogue.actionKind,
          this.activeDialogue.propertyId
        );
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', this.onWindowKeyDown);
    }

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
    this.setRenderMode('PURE_ASCII');
  }

  private handleChunkLoaded(ev: ChunkLifecycleEvent): void {
    this.npcSystem.onChunkLoaded(ev.key, ev.chunkX, ev.chunkZ, ev.property);
    this.wildlifeSystem.onChunkLoaded(ev.key, ev.chunkX, ev.chunkZ, ev.biome);
    this.birdFlockingSystem.onChunkLoaded(ev.key, ev.chunkX, ev.chunkZ, ev.biome);
    this.wolfPackSystem.onChunkLoaded(ev.key, ev.chunkX, ev.chunkZ, ev.biome);

    // Register chunk NPCs into InteractionSystem
    const allNpcs = this.npcSystem.getAllNpcs();
    for (let i = 0; i < allNpcs.length; i++) {
      const npc = allNpcs[i];
      if (npc.chunkKey !== ev.key) continue;
      this.interactionSystem.register({
        id: `chunk:${ev.key}:npc:${npc.snapshot.id}`,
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
    this.interactionSystem.unregisterByPrefix(`chunk:${chunkKey}:`);
    this.npcSystem.onChunkUnloaded(chunkKey);
    this.wildlifeSystem.onChunkUnloaded(chunkKey);
    this.birdFlockingSystem.onChunkUnloaded(chunkKey);
    this.wolfPackSystem.onChunkUnloaded(chunkKey);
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

    // Fallback when nothing interactable is within 3.2m: cycle hero lantern aura
    const nextAura: AuraPreset =
      this.auraPreset === 'GOLDEN_FLAME' ? 'SPECTRAL_BLUE' : 'GOLDEN_FLAME';
    this.setAuraPreset(nextAura);
    this.interactionSfx?.playLanternToggle(true);
    this.eventBus.emit('interaction:feedback', {
      message:
        nextAura === 'GOLDEN_FLAME' ? 'Aura da Lanterna: Chama Dourada' : 'Aura da Lanterna: Azul Espectral',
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
    const charmColor = preset === 'GOLDEN_FLAME' ? 0xffc66e : 0x7dd3fc;
    this.lightRegistry.updatePointLight('owPlayerCharm', undefined, undefined, charmColor);
  }

  public setRenderMode(mode: RenderMode): void {
    const isWire = mode === 'WIREFRAME';
    this.materialFactory.setGlobalRawMode(mode !== 'LEGACY_SURFACE');
    this.materialFactory.setGlobalWireframe(isWire);
    this.chunkManager.setWireframe(isWire);
    this.npcSystem.setWireframe(isWire);
    this.wildlifeSystem.setWireframe(isWire);
    this.birdFlockingSystem.setWireframe(isWire);
    this.wolfPackSystem.setWireframe(isWire);
    this.emissiveFx.setWireframe(isWire);
    this.atmosphere.setWireframe(isWire);
  }

  public setAsciiContrastGamma(contrast: number, gamma: number): void {
    this.materialFactory.setGlobalContrastGamma(contrast, gamma);
  }

  public setGrassGlyphMode(mode: GrassGlyphMode): void {
    this.chunkManager.setGrassGlyphMode(mode);
  }

  public setGrassOverlapDensity(density: number): void {
    this.chunkManager.setGrassOverlapDensity(density);
  }

  public setFoliageOverlapEnabled(enabled: boolean): void {
    this.chunkManager.setFoliageOverlapEnabled(enabled);
  }

  public setWindIntensity(intensity: number): void {
    this.currentWindSpeed = intensity;
    this.materialFactory.setGlobalWindMultiplier(intensity);
    this.chunkManager.setWindIntensity(intensity);
  }

  public setRainIntensity(intensity: number): void {
    this.currentRainIntensity = intensity;
    this.atmosphere.setRainIntensity(intensity);
  }

  public setFogDensity(density: number): void {
    const clamped = Math.max(0.004, Math.min(0.05, density));
    this.fog.density = clamped;
    this.lightRegistry.setFog(0x030508, clamped);
  }

  public triggerAbility(): void {
    if (this.disposed) return;
    const p = this.controller.getPosition();
    this.crimsonAbility.trigger({ x: p.x, y: p.y, z: p.z });
    this.abilityStimulusTimer = 1.8;
    this.interactionSfx?.playAbilityPulse();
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
    this.lightRegistry.updatePointLight('owPlayerCharm', charmPos, 1.55 * charmFlicker);
    this.lightRegistry.packLights();
  }

  public update(dt: number, elapsedTime: number): void {
    if (this.disposed) return;

    this.controller.update(dt, elapsedTime);
    const pos = this.controller.getPosition();
    const terrainSample = this.heightfield.sampleTerrain(pos.x, pos.z);

    // Keep moonlight shadow frustum centered on the moving player
    this.moonLight.position.set(pos.x - 22, pos.y + 34, pos.z - 18);
    this.moonLight.target.position.set(pos.x, pos.y, pos.z);
    this.moonLight.target.updateMatrixWorld();

    this.chunkManager.update(dt, elapsedTime, pos.x, pos.y, pos.z);
    this.updateDynamicLanterns(pos.x, pos.z, elapsedTime);

    // Update Procedural NPCs & sync their live patrolling positions in InteractionSystem (zero-alloc)
    this.npcSystem.update(dt, elapsedTime, pos.x, pos.z);
    const allNpcs = this.npcSystem.getAllNpcs();
    for (let i = 0; i < allNpcs.length; i++) {
      const npc = allNpcs[i];
      const dSq = (npc.snapshot.x - pos.x) ** 2 + (npc.snapshot.z - pos.z) ** 2;
      if (dSq < 64) {
        this.interactionSystem.updateTargetPosition(
          `chunk:${npc.chunkKey}:npc:${npc.snapshot.id}`,
          npc.snapshot.x,
          npc.snapshot.y,
          npc.snapshot.z
        );
      }
    }

    // Update Biome Wildlife AI (Deer graze/alert/flee, Foxes, Crows, Batched Fireflies/Koi)
    this.abilityStimulusTimer = Math.max(0, this.abilityStimulusTimer - dt);
    const horizSpeed = Math.hypot(this.movement.velocity.x, this.movement.velocity.z);
    const playerState = this.controller.getState();
    const isSprinting = playerState === 'RUNNING';

    const wildlifeStimulus = {
      playerX: pos.x,
      playerY: pos.y,
      playerZ: pos.z,
      playerSprinting: isSprinting,
      playerSpeed: horizSpeed,
      abilityPulseActive: this.abilityStimulusTimer > 0,
    };

    this.wildlifeSystem.update(dt, elapsedTime, wildlifeStimulus);
    this.birdFlockingSystem.update(dt, wildlifeStimulus);
    this.wolfPackSystem.update(dt, wildlifeStimulus);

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
      this.ambientSoundscape.update(dt, elapsedTime, {
        windSpeed: this.currentWindSpeed,
        rainIntensity: this.currentRainIntensity,
        altitudeY: pos.y,
        biome: terrainSample.biome,
        nearProperty: terrainSample.propertyId !== null,
        nearestWater: this.cachedNearestWater,
      });
    }

    this.emissiveFx.update(dt, elapsedTime);
    this.materialFactory.update(dt, elapsedTime);

    this.atmosphere.group.position.set(pos.x, pos.y, pos.z);
    this.atmosphere.update(dt, elapsedTime);

    if (typeof document !== 'undefined') {
      document.body.dataset.worldSeed = this.worldSeed;
      document.body.dataset.playerX = pos.x.toFixed(1);
      document.body.dataset.playerY = pos.y.toFixed(2);
      document.body.dataset.playerZ = pos.z.toFixed(1);
      document.body.dataset.loadedChunks = String(this.chunkManager.getLoadedChunkCount());
      document.body.dataset.biome = terrainSample.biome;
      document.body.dataset.npcCount = String(allNpcs.length);
      document.body.dataset.wildlifeCount = String(
        this.wildlifeSystem.getActiveCount() +
          this.birdFlockingSystem.getActiveBirdCount() +
          this.wolfPackSystem.getActiveWolfCount()
      );
      document.body.dataset.fleeingCount = String(
        this.wildlifeSystem.getFleeingCount() + this.wolfPackSystem.getFleeingWolfCount()
      );
      document.body.dataset.flockCount = String(this.birdFlockingSystem.getFlockCount());
      document.body.dataset.flockBirdCount = String(this.birdFlockingSystem.getActiveBirdCount());
      document.body.dataset.scatteringBirdCount = String(this.birdFlockingSystem.getScatteringBirdCount());
      document.body.dataset.wolfPackCount = String(this.wolfPackSystem.getPackCount());
      document.body.dataset.wolfCount = String(this.wolfPackSystem.getActiveWolfCount());
      document.body.dataset.wolfStates = this.wolfPackSystem.getPackStateSummary();
      document.body.dataset.interactableCount = String(this.interactionSystem.getTargetCount());
      document.body.dataset.comboStep = String(this.controller.getComboStep());
      document.body.dataset.dashReady = this.controller.isDashReady() ? 'true' : 'false';
      document.body.dataset.cameraFov = this.thirdPersonCamera.getFov().toFixed(1);
      document.body.dataset.cameraDist = this.thirdPersonCamera.getActiveDistance().toFixed(2);
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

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
    this.controller.dispose();
    this.player.dispose();
    this.chunkManager.dispose();
    this.emissiveFx.dispose();
    this.atmosphere.dispose();
    this.materialFactory.dispose();
    this.foliageAtlas.dispose();
    this.atlas.dispose();
    this.lightRegistry.dispose();
    this.scene.clear();
  }
}
