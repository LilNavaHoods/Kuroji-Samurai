import * as THREE from 'three';
import { EventBus, KurojiEventMap } from '../core/EventBus';
import { SceneId } from '../core/GameConfig';
import { AuraPreset } from '../graphics/EmissiveFxBuilder';
import { RenderMode } from '../graphics/Renderer';
import { GrassGlyphMode, SpellKey } from '../graphics/asciiMath';
import type { PlayerModelMode, SkinnedGlbStatus } from '../gameplay/player/SkinnedAsciiCharacter';

/**
 * Common lifecycle contract implemented by every playable or inspection scene in Kuroji.
 */
export interface IGameScene {
  readonly id: SceneId;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  update: (dt: number, elapsedTime: number) => void;
  resize: (width: number, height: number) => void;
  dispose: () => void;

  // Optional shared inspection/calibration hooks supported by scenes
  setRenderMode?: (mode: RenderMode) => void;
  setTileDensity?: (multiplier: number) => void;
  setAsciiContrastGamma?: (contrast: number, gamma: number) => void;
  setWindIntensity?: (intensity: number) => void;
  setGrassGlyphMode?: (mode: GrassGlyphMode) => void;
  setGrassOverlapDensity?: (density: number) => void;
  setFoliageOverlapEnabled?: (enabled: boolean) => void;
  setRainIntensity?: (intensity: number) => void;
  setSceneryBrightness?: (brightness: number) => void;
  setCoatFoldContrast?: (contrast: number) => void;
  setCrimsonArmorGlow?: (glow: number) => void;
  setIndigoArmorGlow?: (glow: number) => void;
  setPlayerModelMode?: (mode: PlayerModelMode) => Promise<Readonly<SkinnedGlbStatus>>;
  uploadPlayerGlb?: (file: File) => Promise<Readonly<SkinnedGlbStatus>>;
  getPlayerModelMode?: () => PlayerModelMode;
  getPlayerGlbStatus?: () => Readonly<SkinnedGlbStatus>;
  setAuraPreset?: (preset: AuraPreset) => void;
  getAuraPreset?: () => AuraPreset;
  setFogDensity?: (density: number) => void;
  resetHeroCamera?: () => void;
  getFocusPosition?: (out: THREE.Vector3) => THREE.Vector3;
  triggerAbility?: () => void;
  castSpell?: (key: SpellKey) => boolean;
  spawnEnemyWave?: () => number;
  getZoomCellScale?: () => number;
  toggleHeroHat?: () => boolean;
  isHeroHatVisible?: () => boolean;
  setTimeScale?: (scale: number) => void;
  cycleWeather?: () => void;
  setHour?: (hour24: number) => void;
  advanceHour?: (deltaHours: number) => void;
}

export type SceneFactory = () => IGameScene;

/**
 * Manages registration, activation, per-frame updates, resizing, and deterministic WebGL
 * resource disposal for the active scene without duplicating Renderer or GameLoop instances.
 */
export class SceneManager {
  private readonly factories = new Map<SceneId, SceneFactory>();
  private readonly eventBus?: EventBus<KurojiEventMap>;
  private activeScene: IGameScene | null = null;
  private viewportWidth = 1;
  private viewportHeight = 1;
  private disposed = false;

  constructor(eventBus?: EventBus<KurojiEventMap>) {
    this.eventBus = eventBus;
  }

  public register(id: SceneId, factory: SceneFactory): void {
    this.factories.set(id, factory);
  }

  public hasScene(id: SceneId): boolean {
    return this.factories.has(id);
  }

  public getActiveScene(): IGameScene | null {
    return this.activeScene;
  }

  public getActiveSceneId(): SceneId | null {
    return this.activeScene?.id ?? null;
  }

  public load(id: SceneId): IGameScene {
    if (this.disposed) {
      throw new Error('SceneManager: cannot load scene after dispose().');
    }

    const factory = this.factories.get(id);
    if (!factory) {
      throw new Error(`SceneManager: scene "${id}" is not registered.`);
    }

    if (this.activeScene) {
      this.activeScene.dispose();
      this.activeScene = null;
    }

    const nextScene = factory();
    nextScene.resize(this.viewportWidth, this.viewportHeight);
    this.activeScene = nextScene;
    this.eventBus?.emit('scene:changed', { sceneId: id });
    return nextScene;
  }

  public update(dt: number, elapsedTime: number): void {
    if (this.disposed || !this.activeScene) return;
    this.activeScene.update(dt, elapsedTime);
  }

  public resize(width: number, height: number): void {
    this.viewportWidth = Math.max(1, width);
    this.viewportHeight = Math.max(1, height);
    this.activeScene?.resize(this.viewportWidth, this.viewportHeight);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.activeScene) {
      this.activeScene.dispose();
      this.activeScene = null;
    }
    this.factories.clear();
  }
}
