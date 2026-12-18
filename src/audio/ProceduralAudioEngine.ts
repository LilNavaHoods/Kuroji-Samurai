export interface AudioMixState {
  masterVolume: number;
  ambientVolume: number;
  sfxVolume: number;
  muted: boolean;
  unlocked: boolean;
}

export const DEFAULT_AUDIO_MIX: AudioMixState = {
  masterVolume: 0.72,
  ambientVolume: 0.68,
  sfxVolume: 0.82,
  muted: false,
  unlocked: false,
};

type AudioStateListener = (state: Readonly<AudioMixState>) => void;

type AudioContextConstructorLike = new () => AudioContext;

function resolveAudioContextConstructor(): AudioContextConstructorLike | null {
  if (typeof window !== 'undefined') {
    const win = window as unknown as {
      AudioContext?: AudioContextConstructorLike;
      webkitAudioContext?: AudioContextConstructorLike;
    };
    if (win.AudioContext) return win.AudioContext;
    if (win.webkitAudioContext) return win.webkitAudioContext;
  }
  const g = globalThis as unknown as {
    AudioContext?: AudioContextConstructorLike;
    webkitAudioContext?: AudioContextConstructorLike;
  };
  return g.AudioContext ?? g.webkitAudioContext ?? null;
}

/**
 * 100% Procedural Web Audio API Engine (Zero external audio files):
 * - Lazily creates & unlocks `AudioContext` strictly on the first user gesture
 *   to maintain 0 browser autoplay console errors/warnings.
 * - Provides dedicated `ambientGain`, `sfxGain`, and `uiGain` buses routed through
 *   a `masterGain` and protective `DynamicsCompressorNode`.
 * - Pre-generates reusable looped Pink & White Noise `AudioBuffer`s (zero GC during play).
 * - Syncs 3D `AudioListener` position & orientation every frame from the active camera.
 */
export class ProceduralAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private ambientGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private uiGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;

  private pinkNoiseBuffer: AudioBuffer | null = null;
  private whiteNoiseBuffer: AudioBuffer | null = null;

  private state: AudioMixState = { ...DEFAULT_AUDIO_MIX };
  private readonly listeners = new Set<AudioStateListener>();
  private readonly unlockCallbacks = new Set<() => void>();
  private gestureBound = false;
  private gestureTarget: EventTarget | null = null;
  private gestureHandler: (() => void) | null = null;
  private disposed = false;

  public getState(): Readonly<AudioMixState> {
    return this.state;
  }

  public isReady(): boolean {
    return Boolean(this.ctx && this.ctx.state === 'running' && !this.disposed);
  }

  /**
   * Returns true once unlocked and the context is open (including while an async `resume()`
   * triggered inside a user gesture is settling so first-click UI sounds are never dropped).
   */
  public canPlaySfx(): boolean {
    return Boolean(this.ctx && this.ctx.state !== 'closed' && this.state.unlocked && !this.disposed);
  }

  public getContext(): AudioContext | null {
    return this.ctx;
  }

  public getAmbientBus(): GainNode | null {
    return this.ambientGain;
  }

  public getSfxBus(): GainNode | null {
    return this.sfxGain;
  }

  public getUiBus(): GainNode | null {
    return this.uiGain;
  }

  public getPinkNoiseBuffer(): AudioBuffer | null {
    return this.pinkNoiseBuffer;
  }

  public getWhiteNoiseBuffer(): AudioBuffer | null {
    return this.whiteNoiseBuffer;
  }

  public onStateChange(listener: AudioStateListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public onUnlocked(cb: () => void): () => void {
    if (this.state.unlocked && this.ctx) {
      cb();
    } else {
      this.unlockCallbacks.add(cb);
    }
    return () => this.unlockCallbacks.delete(cb);
  }

  /**
   * Attaches lightweight gesture listeners so audio wakes cleanly on the
   * user's first click, touch, or keypress without triggering autoplay warnings.
   */
  public bindUserGestureUnlock(target: EventTarget = window): void {
    if (this.gestureBound || this.disposed) return;
    this.gestureBound = true;
    this.gestureTarget = target;

    const unlockHandler = (): void => {
      this.unlock();
      if (this.state.unlocked && this.ctx && this.ctx.state === 'running') {
        this.unbindUserGestureUnlock();
      }
    };
    this.gestureHandler = unlockHandler;

    target.addEventListener('pointerdown', unlockHandler, true);
    target.addEventListener('keydown', unlockHandler, true);
  }

  private unbindUserGestureUnlock(): void {
    if (!this.gestureBound || !this.gestureTarget || !this.gestureHandler) return;
    this.gestureTarget.removeEventListener('pointerdown', this.gestureHandler, true);
    this.gestureTarget.removeEventListener('keydown', this.gestureHandler, true);
    this.gestureBound = false;
    this.gestureTarget = null;
    this.gestureHandler = null;
  }

  /**
   * Lazily initializes and resumes the Web Audio graph inside a user gesture.
   */
  public unlock(): boolean {
    if (this.disposed) return false;

    const AudioCtxCtor = resolveAudioContextConstructor();
    if (!AudioCtxCtor) return false;

    if (!this.ctx) {
      try {
        const ctx = new AudioCtxCtor();
        this.ctx = ctx;

        this.compressor = ctx.createDynamicsCompressor();
        this.compressor.threshold.value = -14;
        this.compressor.knee.value = 18;
        this.compressor.ratio.value = 6;
        this.compressor.attack.value = 0.008;
        this.compressor.release.value = 0.16;
        this.compressor.connect(ctx.destination);

        this.masterGain = ctx.createGain();
        this.masterGain.connect(this.compressor);

        this.ambientGain = ctx.createGain();
        this.ambientGain.connect(this.masterGain);

        this.sfxGain = ctx.createGain();
        this.sfxGain.connect(this.masterGain);

        this.uiGain = ctx.createGain();
        this.uiGain.connect(this.masterGain);

        this.pinkNoiseBuffer = this.createPinkNoiseBuffer(ctx, 3.0);
        this.whiteNoiseBuffer = this.createWhiteNoiseBuffer(ctx, 2.0);
        this.applyGainTargets(true);
      } catch {
        return false;
      }
    }

    if (this.ctx.state === 'suspended' && typeof this.ctx.resume === 'function') {
      void Promise.resolve(this.ctx.resume())
        .then(() => {
          if (this.disposed) return;
          if (this.ctx?.state === 'running') {
            this.unbindUserGestureUnlock();
            this.emitState();
          }
        })
        .catch(() => {
          // Ignore resume rejection if triggered outside a trusted gesture
        });
    } else if (this.ctx.state === 'running') {
      this.unbindUserGestureUnlock();
    }

    if (!this.state.unlocked) {
      this.state = { ...this.state, unlocked: true };
      this.emitState();
      this.unlockCallbacks.forEach((cb) => cb());
      this.unlockCallbacks.clear();
    }
    return true;
  }

  public setMasterVolume(value: number): void {
    const v = Math.max(0, Math.min(1, value));
    if (Math.abs(v - this.state.masterVolume) < 0.001) return;
    this.state = { ...this.state, masterVolume: v };
    this.applyGainTargets(false);
    this.emitState();
  }

  public setAmbientVolume(value: number): void {
    const v = Math.max(0, Math.min(1, value));
    if (Math.abs(v - this.state.ambientVolume) < 0.001) return;
    this.state = { ...this.state, ambientVolume: v };
    this.applyGainTargets(false);
    this.emitState();
  }

  public setSfxVolume(value: number): void {
    const v = Math.max(0, Math.min(1, value));
    if (Math.abs(v - this.state.sfxVolume) < 0.001) return;
    this.state = { ...this.state, sfxVolume: v };
    this.applyGainTargets(false);
    this.emitState();
  }

  public setMuted(muted: boolean): void {
    if (this.state.muted === muted) return;
    this.state = { ...this.state, muted };
    this.applyGainTargets(false);
    this.emitState();
  }

  public toggleMute(): boolean {
    this.setMuted(!this.state.muted);
    return this.state.muted;
  }

  /**
   * Syncs Web Audio 3D `AudioListener` to camera world position & forward/up vectors.
   */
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
    if (!this.ctx || this.ctx.state !== 'running') return;
    const listener = this.ctx.listener;
    if (!listener) return;
    const now = this.ctx.currentTime;

    if (listener.positionX) {
      listener.positionX.setTargetAtTime(posX, now, 0.02);
      listener.positionY.setTargetAtTime(posY, now, 0.02);
      listener.positionZ.setTargetAtTime(posZ, now, 0.02);
      listener.forwardX.setTargetAtTime(fwdX, now, 0.02);
      listener.forwardY.setTargetAtTime(fwdY, now, 0.02);
      listener.forwardZ.setTargetAtTime(fwdZ, now, 0.02);
      listener.upX.setTargetAtTime(upX, now, 0.02);
      listener.upY.setTargetAtTime(upY, now, 0.02);
      listener.upZ.setTargetAtTime(upZ, now, 0.02);
    } else if (typeof listener.setPosition === 'function') {
      listener.setPosition(posX, posY, posZ);
      if (typeof listener.setOrientation === 'function') {
        listener.setOrientation(fwdX, fwdY, fwdZ, upX, upY, upZ);
      }
    }
  }

  /**
   * Creates a 3D equalpower PannerNode positioned in world space and routed to `sfxGain` (or `ambientGain`).
   */
  public createSpatialPanner(
    x: number,
    y: number,
    z: number,
    refDistance = 3.2,
    maxDistance = 42.0,
    bus: 'sfx' | 'ambient' = 'sfx'
  ): PannerNode | null {
    if (!this.ctx || typeof this.ctx.createPanner !== 'function') return null;
    const targetBus = bus === 'ambient' ? this.ambientGain : this.sfxGain;
    if (!targetBus) return null;

    const panner = this.ctx.createPanner();
    panner.panningModel = 'equalpower';
    panner.distanceModel = 'inverse';
    panner.refDistance = refDistance;
    panner.maxDistance = maxDistance;
    panner.rolloffFactor = 1.2;

    if (panner.positionX) {
      panner.positionX.value = x;
      panner.positionY.value = y;
      panner.positionZ.value = z;
    } else if (typeof panner.setPosition === 'function') {
      panner.setPosition(x, y, z);
    }

    panner.connect(targetBus);
    return panner;
  }

  private applyGainTargets(immediate: boolean): void {
    if (!this.ctx || !this.masterGain || !this.ambientGain || !this.sfxGain || !this.uiGain) return;
    const now = this.ctx.currentTime;
    const masterVal = this.state.muted ? 0.0 : this.state.masterVolume;

    if (immediate) {
      this.masterGain.gain.setValueAtTime(masterVal, now);
      this.ambientGain.gain.setValueAtTime(this.state.ambientVolume, now);
      this.sfxGain.gain.setValueAtTime(this.state.sfxVolume, now);
      this.uiGain.gain.setValueAtTime(this.state.sfxVolume * 0.72, now);
    } else {
      this.masterGain.gain.setTargetAtTime(masterVal, now, 0.03);
      this.ambientGain.gain.setTargetAtTime(this.state.ambientVolume, now, 0.03);
      this.sfxGain.gain.setTargetAtTime(this.state.sfxVolume, now, 0.03);
      this.uiGain.gain.setTargetAtTime(this.state.sfxVolume * 0.72, now, 0.03);
    }
  }

  private createPinkNoiseBuffer(ctx: AudioContext, seconds: number): AudioBuffer {
    const length = Math.max(1, Math.floor(ctx.sampleRate * seconds));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    // Paul Kellet's refined pink-noise filter coefficients
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.095;
      b6 = white * 0.115926;
    }
    return buffer;
  }

  private createWhiteNoiseBuffer(ctx: AudioContext, seconds: number): AudioBuffer {
    const length = Math.max(1, Math.floor(ctx.sampleRate * seconds));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = (Math.random() * 2 - 1) * 0.45;
    }
    return buffer;
  }

  private emitState(): void {
    this.listeners.forEach((l) => l(this.state));
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unbindUserGestureUnlock();
    this.listeners.clear();
    this.unlockCallbacks.clear();
    if (this.ctx) {
      if (typeof this.ctx.close === 'function') {
        void Promise.resolve(this.ctx.close()).catch(() => {});
      }
      this.ctx = null;
    }
    this.masterGain = null;
    this.ambientGain = null;
    this.sfxGain = null;
    this.uiGain = null;
    this.compressor = null;
    this.pinkNoiseBuffer = null;
    this.whiteNoiseBuffer = null;
  }
}
