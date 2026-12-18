import * as THREE from 'three';
import type { InteractionSfx } from '../audio/InteractionSfx';
import type { EventBus, KurojiEventMap } from '../core/EventBus';
import { SceneId } from '../core/GameConfig';
import { InputManager } from '../engine/InputManager';
import { IGameScene } from '../engine/SceneManager';
import { AuraPreset } from '../graphics/EmissiveFxBuilder';
import { RenderMode } from '../graphics/Renderer';
import { GrassGlyphMode, SpellKey } from '../graphics/asciiMath';
import { buildTestScene, TestSceneHandle } from '../graphics/TestSceneBuilder';
import type { PlayerModelMode, SkinnedGlbStatus } from '../gameplay/player/Player';

/**
 * Non-invasive IGameScene adapter wrapping the Shrine Courtyard diorama.
 */
export class TestScene implements IGameScene {
  public readonly id: SceneId = 'test';
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;

  private readonly handle: TestSceneHandle;

  constructor(
    webglRenderer: THREE.WebGLRenderer,
    isSoftwareGl: boolean,
    input?: InputManager,
    eventBus?: EventBus<KurojiEventMap>,
    interactionSfx?: InteractionSfx
  ) {
    this.handle = buildTestScene(webglRenderer, isSoftwareGl, input, eventBus, interactionSfx);
    this.scene = this.handle.scene;
    this.camera = this.handle.camera;
  }

  public update(dt: number, elapsedTime: number): void {
    this.handle.update(dt, elapsedTime);
  }

  public resize(width: number, height: number): void {
    this.handle.resize(width, height);
  }

  public setRenderMode(mode: RenderMode): void {
    this.handle.setRenderMode(mode);
  }

  public setTileDensity(multiplier: number): void {
    this.handle.setTileDensity(multiplier);
  }

  public setAsciiContrastGamma(contrast: number, gamma: number): void {
    this.handle.setAsciiContrastGamma(contrast, gamma);
  }

  public setWindIntensity(intensity: number): void {
    this.handle.setWindIntensity(intensity);
  }

  public setGrassGlyphMode(mode: GrassGlyphMode): void {
    this.handle.setGrassGlyphMode(mode);
  }

  public setGrassOverlapDensity(density: number): void {
    this.handle.setGrassOverlapDensity(density);
  }

  public setFoliageOverlapEnabled(enabled: boolean): void {
    this.handle.setFoliageOverlapEnabled(enabled);
  }

  public setRainIntensity(intensity: number): void {
    this.handle.setRainIntensity(intensity);
  }

  public setSceneryBrightness(brightness: number): void {
    this.handle.setSceneryBrightness(brightness);
  }

  public setCoatFoldContrast(contrast: number): void {
    this.handle.setCoatFoldContrast(contrast);
  }

  public setCrimsonArmorGlow(glow: number): void {
    this.handle.setCrimsonArmorGlow(glow);
  }

  public setIndigoArmorGlow(glow: number): void {
    this.handle.setIndigoArmorGlow(glow);
  }

  public setPlayerModelMode(mode: PlayerModelMode): Promise<Readonly<SkinnedGlbStatus>> {
    return this.handle.setPlayerModelMode(mode);
  }

  public uploadPlayerGlb(file: File): Promise<Readonly<SkinnedGlbStatus>> {
    return this.handle.uploadPlayerGlb(file);
  }

  public getPlayerModelMode(): PlayerModelMode {
    return this.handle.getPlayerModelMode();
  }

  public getPlayerGlbStatus(): Readonly<SkinnedGlbStatus> {
    return this.handle.getPlayerGlbStatus();
  }

  public setAuraPreset(preset: AuraPreset): void {
    this.handle.setAuraPreset(preset);
  }

  public getAuraPreset(): AuraPreset {
    return this.handle.getAuraPreset();
  }

  public setFogDensity(density: number): void {
    this.handle.setFogDensity(density);
  }

  public resetHeroCamera(): void {
    this.handle.resetHeroCamera();
  }

  public getFocusPosition(out: THREE.Vector3): THREE.Vector3 {
    return this.handle.getHeroPosition(out);
  }

  public triggerAbility(): void {
    this.handle.triggerAbility();
  }

  public castSpell(key: SpellKey): boolean {
    return this.handle.castSpell(key);
  }

  public spawnEnemyWave(): number {
    return this.handle.spawnEnemyWave();
  }

  public getZoomCellScale(): number {
    return this.handle.getCameraZoomScale();
  }

  public toggleHeroHat(): boolean {
    return this.handle.toggleHeroHat();
  }

  public isHeroHatVisible(): boolean {
    return this.handle.isHeroHatVisible();
  }

  public dispose(): void {
    this.handle.dispose();
  }
}
