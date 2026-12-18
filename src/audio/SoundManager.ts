import { SurfaceType } from '../world/TerrainHeightfield';
import { AmbientSoundscape, AmbientSoundscapeState } from './AmbientSoundscape';
import { InteractionSfx, UiClickVariant } from './InteractionSfx';
import { AudioMixState, ProceduralAudioEngine } from './ProceduralAudioEngine';

export interface SoundManagerOptions {
  autoBindGestureUnlock?: boolean;
  gestureTarget?: EventTarget;
}

/**
 * Unified Web Audio API SoundManager orchestrating:
 * - Lazy first-gesture `AudioContext` unlock & compressor/bus routing (`ProceduralAudioEngine`)
 * - Continuous nocturnal ambient hum, dynamic wind, rain, water murmur, crickets & chimes (`AmbientSoundscape`)
 * - Movement-synced surface footsteps, combat/spell SFX & tactile UI click sounds (`InteractionSfx`)
 */
export class SoundManager {
  public readonly engine: ProceduralAudioEngine;
  public readonly ambient: AmbientSoundscape;
  public readonly sfx: InteractionSfx;

  private uiClickRoot: EventTarget | null = null;
  private uiClickHandler: ((ev: Event) => void) | null = null;
  private disposed = false;

  constructor(options: SoundManagerOptions = {}) {
    this.engine = new ProceduralAudioEngine();
    this.ambient = new AmbientSoundscape(this.engine);
    this.sfx = new InteractionSfx(this.engine);

    if (options.autoBindGestureUnlock && typeof window !== 'undefined') {
      this.engine.bindUserGestureUnlock(options.gestureTarget ?? window);
    }
  }

  public bindUserGestureUnlock(target: EventTarget = window): void {
    if (this.disposed) return;
    this.engine.bindUserGestureUnlock(target);
  }

  public unlock(): boolean {
    if (this.disposed) return false;
    return this.engine.unlock();
  }

  public isReady(): boolean {
    return !this.disposed && this.engine.isReady();
  }

  public getState(): Readonly<AudioMixState> {
    return this.engine.getState();
  }

  public onStateChange(listener: (state: Readonly<AudioMixState>) => void): () => void {
    return this.engine.onStateChange(listener);
  }

  public setMasterVolume(value: number): void {
    this.engine.setMasterVolume(value);
  }

  public setAmbientVolume(value: number): void {
    this.engine.setAmbientVolume(value);
  }

  public setSfxVolume(value: number): void {
    this.engine.setSfxVolume(value);
  }

  public setMuted(muted: boolean): void {
    this.engine.setMuted(muted);
  }

  public toggleMute(): boolean {
    return this.engine.toggleMute();
  }

  public syncListener(
    posX: number,
    posY: number,
    posZ: number,
    fwdX: number,
    fwdY: number,
    fwdZ: number,
    upX = 0,
    upY = 1,
    upZ = 0
  ): void {
    if (this.disposed) return;
    this.engine.syncListener(posX, posY, posZ, fwdX, fwdY, fwdZ, upX, upY, upZ);
  }

  public updateAmbient(dt: number, elapsedTime: number, state: AmbientSoundscapeState): void {
    if (this.disposed) return;
    this.ambient.update(dt, elapsedTime, state);
  }

  public updateFootsteps(
    dt: number,
    horizontalSpeed: number,
    grounded: boolean,
    sprinting: boolean,
    surface: SurfaceType
  ): void {
    if (this.disposed) return;
    this.sfx.updateFootsteps(dt, horizontalSpeed, grounded, sprinting, surface);
  }

  public playFootstep(surface: SurfaceType, sprinting: boolean): void {
    if (this.disposed) return;
    this.sfx.playFootstep(surface, sprinting);
  }

  public playLanding(surface: SurfaceType, impactSpeed: number): void {
    if (this.disposed) return;
    this.sfx.playLanding(surface, impactSpeed);
  }

  public playDashWhoosh(): void {
    if (this.disposed) return;
    this.sfx.playDashWhoosh();
  }

  public playUiClick(variant: UiClickVariant = 'click'): void {
    if (this.disposed) return;
    this.sfx.playUiClick(variant);
  }

  /**
   * Binds delegated capture-phase UI click sound detection to `rootElement` so all DOM & React
   * buttons, toggles, checkboxes, radios, and selects trigger tactile click SFX automatically.
   */
  public bindUiClickSounds(rootElement: EventTarget): void {
    if (this.disposed) return;
    this.unbindUiClickSounds();

    const handler = (event: Event): void => {
      if (this.disposed) return;
      const target = event.target as HTMLElement | null;
      if (!target || typeof target.closest !== 'function') return;
      if (target.tagName === 'CANVAS') return;

      const interactive = target.closest(
        'button, [role="button"], input[type="checkbox"], input[type="radio"], select, a[href]'
      ) as HTMLElement | null;
      if (!interactive) return;
      if ((interactive as HTMLButtonElement).disabled) return;

      const variantAttr = interactive.dataset?.sfxVariant as UiClickVariant | undefined;
      if (variantAttr) {
        this.playUiClick(variantAttr);
        return;
      }

      const tag = interactive.tagName;
      if (
        tag === 'INPUT' ||
        interactive.getAttribute('role') === 'switch' ||
        interactive.getAttribute('aria-pressed') !== null
      ) {
        this.playUiClick('toggle');
      } else {
        this.playUiClick('click');
      }
    };

    this.uiClickRoot = rootElement;
    this.uiClickHandler = handler;
    rootElement.addEventListener('click', handler, true);
  }

  public unbindUiClickSounds(): void {
    if (!this.uiClickRoot || !this.uiClickHandler) return;
    this.uiClickRoot.removeEventListener('click', this.uiClickHandler, true);
    this.uiClickRoot = null;
    this.uiClickHandler = null;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unbindUiClickSounds();
    this.sfx.dispose();
    this.ambient.dispose();
    this.engine.dispose();
  }
}
