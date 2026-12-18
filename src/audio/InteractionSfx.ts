import { SurfaceType } from '../world/TerrainHeightfield';
import { ProceduralAudioEngine } from './ProceduralAudioEngine';

export type UiClickVariant = 'click' | 'confirm' | 'toggle' | 'close';

/**
 * Computes footstep stride interval (seconds) synced to movement speed & sprint state.
 */
export function computeFootstepCadence(sprinting: boolean, horizontalSpeed: number): number {
  if (sprinting) {
    const speedNorm = Math.max(0.75, Math.min(1.25, horizontalSpeed / 8.8));
    return 0.30 / speedNorm;
  }
  const walkNorm = Math.max(0.7, Math.min(1.18, horizontalSpeed / 5.2));
  return 0.46 / walkNorm;
}

/**
 * Clamps a random start offset within `[0, max(0, bufferDuration - playDuration - 0.05)]`
 * so `AudioBufferSourceNode.start(when, offset, duration)` never overruns buffer length.
 */
export function computeSafeBufferOffset(
  bufferDuration: number,
  playDuration: number,
  rand01 = Math.random()
): number {
  const maxOffset = Math.max(0, bufferDuration - playDuration - 0.05);
  return Math.max(0, Math.min(maxOffset, rand01 * maxOffset));
}

/**
 * Procedural Gameplay, Interaction, UI Click, Footstep & 3D Wildlife SFX Synthesizer:
 * - Adaptive footsteps per `SurfaceType` (`grass`, `stone`, `wood`, `water`, `dirt`)
 * - Tactile UI click/toggle/confirm SFX routed to `uiGain`
 * - Soft grass `I` rustle while walking/running through fields
 * - Lantern ignite/extinguish, wooden gate creak, inharmonic FM temple bell,
 *   NPC dialogue blips, Crimson ability `[E]`, Matrix glitch `[M]`,
 *   and 3D spatial wildlife cues (`crow`, `deer`, `fox`, `wolf_*`, `flock_scatter`).
 */
export class InteractionSfx {
  private readonly engine: ProceduralAudioEngine;
  private readonly pendingTimers = new Set<ReturnType<typeof setTimeout>>();
  private stepAccum = 0;
  private disposed = false;

  constructor(engine: ProceduralAudioEngine) {
    this.engine = engine;
  }

  /**
   * Advances stride cadence and triggers surface-matched footsteps + grass rustle.
   */
  public updateFootsteps(
    dt: number,
    horizontalSpeed: number,
    grounded: boolean,
    sprinting: boolean,
    surface: SurfaceType
  ): void {
    if (this.disposed) return;
    if (!grounded || horizontalSpeed < 0.55) {
      this.stepAccum = Math.min(this.stepAccum, 0.18);
      return;
    }

    const cadence = computeFootstepCadence(sprinting, horizontalSpeed);
    this.stepAccum += Math.max(0, dt);
    if (this.stepAccum >= cadence) {
      this.stepAccum %= cadence;
      this.playFootstep(surface, sprinting);
      if (surface === 'grass') {
        this.playGrassRustle(sprinting ? 0.95 : 0.55);
      }
    }
  }

  /**
   * Tactile obsidian/bamboo UI click sound for buttons, toggles, presets, and drawers.
   * Automatically unlocks audio inside the user click gesture so the first click always sounds.
   */
  public playUiClick(variant: UiClickVariant = 'click'): void {
    if (this.disposed) return;
    if (!this.engine.canPlaySfx()) {
      this.engine.unlock();
    }
    if (!this.engine.canPlaySfx()) return;
    const ctx = this.engine.getContext();
    const uiBus = this.engine.getUiBus();
    const white = this.engine.getWhiteNoiseBuffer();
    if (!ctx || !uiBus) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    if (variant === 'confirm') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(660, now);
      osc.frequency.exponentialRampToValueAtTime(990, now + 0.055);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.11, now + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0003, now + 0.09);
    } else if (variant === 'toggle') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(520, now);
      osc.frequency.exponentialRampToValueAtTime(760, now + 0.045);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.095, now + 0.005);
      gain.gain.exponentialRampToValueAtTime(0.0003, now + 0.07);
    } else if (variant === 'close') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(540, now);
      osc.frequency.exponentialRampToValueAtTime(320, now + 0.055);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.085, now + 0.005);
      gain.gain.exponentialRampToValueAtTime(0.0003, now + 0.07);
    } else {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(740, now);
      osc.frequency.exponentialRampToValueAtTime(420, now + 0.036);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.09, now + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0003, now + 0.048);
    }

    osc.connect(gain);
    gain.connect(uiBus);
    osc.onended = () => {
      osc.disconnect();
      gain.disconnect();
    };
    osc.start(now);
    osc.stop(now + 0.095);

    if (white) {
      this.playNoiseBurst(ctx, uiBus, white, 3400, 3.2, 0.024, 0.042);
    }
  }

  public playFootstep(surface: SurfaceType, sprinting: boolean): void {
    if (this.disposed || !this.engine.canPlaySfx()) return;
    const ctx = this.engine.getContext();
    const sfxBus = this.engine.getSfxBus();
    const pink = this.engine.getPinkNoiseBuffer();
    if (!ctx || !sfxBus || !pink) return;

    const now = ctx.currentTime;
    const volScale = sprinting ? 1.18 : 0.78;
    const pitchJitter = 0.92 + Math.random() * 0.16;

    if (surface === 'stone') {
      // Crisp dry stone clack
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(165 * pitchJitter, now);
      osc.frequency.exponentialRampToValueAtTime(52, now + 0.065);

      gain.gain.setValueAtTime(0.14 * volScale, now);
      gain.gain.exponentialRampToValueAtTime(0.0005, now + 0.07);
      osc.connect(gain);
      gain.connect(sfxBus);
      osc.start(now);
      osc.stop(now + 0.075);

      this.playNoiseBurst(ctx, sfxBus, pink, 1900 * pitchJitter, 1.8, 0.045, 0.08 * volScale);
    } else if (surface === 'wood') {
      // Hollow resonant wooden bridge/veranda thud
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(140 * pitchJitter, now);
      osc.frequency.exponentialRampToValueAtTime(64, now + 0.11);

      gain.gain.setValueAtTime(0.20 * volScale, now);
      gain.gain.exponentialRampToValueAtTime(0.0005, now + 0.12);
      osc.connect(gain);
      gain.connect(sfxBus);
      osc.start(now);
      osc.stop(now + 0.13);
    } else if (surface === 'water') {
      // Filtered shallow water splash
      this.playNoiseBurst(ctx, sfxBus, pink, 920 * pitchJitter, 1.1, 0.18, 0.16 * volScale);
      this.playNoiseBurst(ctx, sfxBus, pink, 2400 * pitchJitter, 0.9, 0.12, 0.09 * volScale);
    } else {
      // Grass / Dirt organic soft swish + low earth thump
      this.playNoiseBurst(ctx, sfxBus, pink, 1180 * pitchJitter, 1.2, 0.09, 0.095 * volScale);
      const thump = ctx.createOscillator();
      const tGain = ctx.createGain();
      thump.type = 'sine';
      thump.frequency.setValueAtTime(88 * pitchJitter, now);
      thump.frequency.exponentialRampToValueAtTime(38, now + 0.06);
      tGain.gain.setValueAtTime(0.08 * volScale, now);
      tGain.gain.exponentialRampToValueAtTime(0.0005, now + 0.065);
      thump.connect(tGain);
      tGain.connect(sfxBus);
      thump.start(now);
      thump.stop(now + 0.07);
    }
  }

  public playGrassRustle(intensity = 0.65): void {
    if (this.disposed || !this.engine.canPlaySfx()) return;
    const ctx = this.engine.getContext();
    const sfxBus = this.engine.getSfxBus();
    const white = this.engine.getWhiteNoiseBuffer();
    if (!ctx || !sfxBus || !white) return;

    this.playNoiseBurst(
      ctx,
      sfxBus,
      white,
      2600 + Math.random() * 600,
      2.2,
      0.13,
      0.045 * Math.min(1.4, intensity)
    );
  }

  /**
   * Weighted surface-aware landing impact SFX scaled by fall velocity.
   */
  public playLanding(surface: SurfaceType, impactSpeed: number): void {
    if (this.disposed || !this.engine.canPlaySfx()) return;
    const ctx = this.engine.getContext();
    const sfxBus = this.engine.getSfxBus();
    const pink = this.engine.getPinkNoiseBuffer();
    if (!ctx || !sfxBus || !pink) return;

    const now = ctx.currentTime;
    const power = Math.max(0.35, Math.min(1.5, impactSpeed / 9.0));

    // Deep earth/body impact thud
    const thump = ctx.createOscillator();
    const thumpGain = ctx.createGain();
    thump.type = 'sine';
    thump.frequency.setValueAtTime((surface === 'wood' ? 128 : 96) * (0.9 + power * 0.15), now);
    thump.frequency.exponentialRampToValueAtTime(34, now + 0.14);
    thumpGain.gain.setValueAtTime(0.22 * power, now);
    thumpGain.gain.exponentialRampToValueAtTime(0.0005, now + 0.16);
    thump.connect(thumpGain);
    thumpGain.connect(sfxBus);
    thump.start(now);
    thump.stop(now + 0.17);

    // Surface-matched impact burst
    if (surface === 'water') {
      this.playNoiseBurst(ctx, sfxBus, pink, 960, 0.9, 0.24, 0.22 * power);
      this.playNoiseBurst(ctx, sfxBus, pink, 2200, 1.1, 0.16, 0.12 * power);
    } else if (surface === 'stone') {
      this.playNoiseBurst(ctx, sfxBus, pink, 1750, 1.6, 0.09, 0.14 * power);
    } else {
      this.playNoiseBurst(ctx, sfxBus, pink, 1080, 1.2, 0.14, 0.15 * power);
      if (surface === 'grass') {
        this.playGrassRustle(0.9 * power);
      }
    }
  }

  /**
   * Synthesizes distinct katana slash air-cut + metallic shimmer per combo step (1, 2, 3).
   */
  public playSwordSlash(step: 1 | 2 | 3): void {
    if (this.disposed || !this.engine.canPlaySfx()) return;
    const ctx = this.engine.getContext();
    const sfxBus = this.engine.getSfxBus();
    const white = this.engine.getWhiteNoiseBuffer();
    const pink = this.engine.getPinkNoiseBuffer();
    if (!ctx || !sfxBus || !white || !pink) return;

    const now = ctx.currentTime;
    const dur = step === 3 ? 0.34 : 0.22;

    // Sweeping filtered air-cut whoosh
    const src = ctx.createBufferSource();
    src.buffer = step === 3 ? pink : white;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    const startFreq = step === 1 ? 2600 : step === 2 ? 1700 : 3200;
    const endFreq = step === 1 ? 680 : step === 2 ? 2900 : 420;
    filter.frequency.setValueAtTime(startFreq, now);
    filter.frequency.exponentialRampToValueAtTime(endFreq, now + dur);
    filter.Q.value = step === 3 ? 1.8 : 2.4;

    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.001, now);
    noiseGain.gain.linearRampToValueAtTime(step === 3 ? 0.26 : 0.18, now + 0.028);
    noiseGain.gain.exponentialRampToValueAtTime(0.0004, now + dur);

    src.connect(filter);
    filter.connect(noiseGain);
    noiseGain.connect(sfxBus);
    src.start(now, computeSafeBufferOffset(src.buffer.duration, dur + 0.03), dur + 0.03);

    // Subtle steel katana resonance shimmer
    const ring = ctx.createOscillator();
    const ringGain = ctx.createGain();
    ring.type = 'triangle';
    const basePitch = step === 1 ? 820 : step === 2 ? 980 : 620;
    ring.frequency.setValueAtTime(basePitch, now);
    ring.frequency.exponentialRampToValueAtTime(basePitch * (step === 3 ? 1.48 : 0.72), now + dur * 0.9);
    ringGain.gain.setValueAtTime(0.0005, now);
    ringGain.gain.linearRampToValueAtTime(step === 3 ? 0.11 : 0.065, now + 0.015);
    ringGain.gain.exponentialRampToValueAtTime(0.0003, now + dur * 1.15);
    ring.connect(ringGain);
    ringGain.connect(sfxBus);
    ring.start(now);
    ring.stop(now + dur * 1.2);
  }

  /**
   * Directional dash / agility dodge air burst.
   */
  public playDashWhoosh(): void {
    if (this.disposed || !this.engine.canPlaySfx()) return;
    const ctx = this.engine.getContext();
    const sfxBus = this.engine.getSfxBus();
    const pink = this.engine.getPinkNoiseBuffer();
    if (!ctx || !sfxBus || !pink) return;

    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = pink;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(520, now);
    filter.frequency.exponentialRampToValueAtTime(2150, now + 0.09);
    filter.frequency.exponentialRampToValueAtTime(480, now + 0.24);
    filter.Q.value = 1.5;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.24, now + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.0004, now + 0.26);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(sfxBus);
    src.start(now, computeSafeBufferOffset(pink.duration, 0.28), 0.28);

    // Subtle low kinetic punch
    const punch = ctx.createOscillator();
    const pGain = ctx.createGain();
    punch.type = 'sine';
    punch.frequency.setValueAtTime(145, now);
    punch.frequency.exponentialRampToValueAtTime(52, now + 0.12);
    pGain.gain.setValueAtTime(0.14, now);
    pGain.gain.exponentialRampToValueAtTime(0.0004, now + 0.13);
    punch.connect(pGain);
    pGain.connect(sfxBus);
    punch.start(now);
    punch.stop(now + 0.14);
  }

  public playLanternToggle(lit: boolean): void {
    if (this.disposed || !this.engine.canPlaySfx()) return;
    const ctx = this.engine.getContext();
    const sfxBus = this.engine.getSfxBus();
    const pink = this.engine.getPinkNoiseBuffer();
    if (!ctx || !sfxBus || !pink) return;

    const now = ctx.currentTime;
    if (lit) {
      this.playNoiseBurst(ctx, sfxBus, pink, 680, 0.9, 0.28, 0.22);
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(320, now);
      osc.frequency.exponentialRampToValueAtTime(640, now + 0.14);
      gain.gain.setValueAtTime(0.06, now);
      gain.gain.exponentialRampToValueAtTime(0.0005, now + 0.18);
      osc.connect(gain);
      gain.connect(sfxBus);
      osc.start(now);
      osc.stop(now + 0.19);
    } else {
      this.playNoiseBurst(ctx, sfxBus, pink, 1450, 1.5, 0.18, 0.14);
    }
  }

  public playGateSwing(opening: boolean): void {
    if (this.disposed || !this.engine.canPlaySfx()) return;
    const ctx = this.engine.getContext();
    const sfxBus = this.engine.getSfxBus();
    if (!ctx || !sfxBus) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(opening ? 115 : 172, now);
    osc.frequency.exponentialRampToValueAtTime(opening ? 178 : 98, now + 0.42);

    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(420, now);
    filter.Q.value = 5.5;

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.14, now + 0.06);
    gain.gain.exponentialRampToValueAtTime(0.0005, now + 0.46);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(sfxBus);
    osc.start(now);
    osc.stop(now + 0.48);
  }

  /**
   * Rich additive/FM bronze shrine bell (*bonsho*) with inharmonic overtones & long decay.
   */
  public playTempleBell(): void {
    if (this.disposed || !this.engine.canPlaySfx()) return;
    const ctx = this.engine.getContext();
    const sfxBus = this.engine.getSfxBus();
    if (!ctx || !sfxBus) return;

    const now = ctx.currentTime;
    const fundamental = 196.0;
    const partials: Array<[number, number, number]> = [
      [1.0, 0.24, 4.2],
      [2.01, 0.14, 3.1],
      [2.98, 0.08, 2.4],
      [4.12, 0.045, 1.6],
    ];

    for (let i = 0; i < partials.length; i++) {
      const [ratio, amp, decay] = partials[i];
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(fundamental * ratio, now);

      gain.gain.setValueAtTime(0.0005, now);
      gain.gain.linearRampToValueAtTime(amp, now + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0002, now + decay);

      osc.connect(gain);
      gain.connect(sfxBus);
      osc.start(now);
      osc.stop(now + decay + 0.05);
    }
  }

  public playNpcDialogueBlip(): void {
    if (this.disposed || !this.engine.canPlaySfx()) return;
    const ctx = this.engine.getContext();
    const uiBus = this.engine.getUiBus();
    if (!ctx || !uiBus) return;

    const now = ctx.currentTime;
    const notes = [523.25, 587.33, 659.25, 783.99];
    const f0 = notes[Math.floor(Math.random() * notes.length)];

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f0, now);
    osc.frequency.exponentialRampToValueAtTime(f0 * 1.12, now + 0.075);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.09, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0003, now + 0.14);

    osc.connect(gain);
    gain.connect(uiBus);
    osc.start(now);
    osc.stop(now + 0.16);
  }

  public playAbilityPulse(): void {
    if (this.disposed || !this.engine.canPlaySfx()) return;
    const ctx = this.engine.getContext();
    const sfxBus = this.engine.getSfxBus();
    const pink = this.engine.getPinkNoiseBuffer();
    if (!ctx || !sfxBus || !pink) return;

    const now = ctx.currentTime;
    const sub = ctx.createOscillator();
    const subGain = ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(118, now);
    sub.frequency.exponentialRampToValueAtTime(34, now + 0.55);
    subGain.gain.setValueAtTime(0.32, now);
    subGain.gain.exponentialRampToValueAtTime(0.0004, now + 0.65);
    sub.connect(subGain);
    subGain.connect(sfxBus);
    sub.start(now);
    sub.stop(now + 0.68);

    const shimmer = ctx.createOscillator();
    const shimmerGain = ctx.createGain();
    shimmer.type = 'triangle';
    shimmer.frequency.setValueAtTime(280, now);
    shimmer.frequency.exponentialRampToValueAtTime(1120, now + 0.42);
    shimmerGain.gain.setValueAtTime(0.001, now);
    shimmerGain.gain.linearRampToValueAtTime(0.11, now + 0.08);
    shimmerGain.gain.exponentialRampToValueAtTime(0.0004, now + 0.52);
    shimmer.connect(shimmerGain);
    shimmerGain.connect(sfxBus);
    shimmer.start(now);
    shimmer.stop(now + 0.55);

    this.playNoiseBurst(ctx, sfxBus, pink, 1300, 1.4, 0.36, 0.15);
  }

  /**
   * [Q] Onda / Muralha de Chamas ASCII:
   */
  public playFlameCurtainSfx(): void {
    if (this.disposed || !this.engine.canPlaySfx()) return;
    const ctx = this.engine.getContext();
    const sfxBus = this.engine.getSfxBus();
    const pink = this.engine.getPinkNoiseBuffer();
    const white = this.engine.getWhiteNoiseBuffer();
    if (!ctx || !sfxBus || !pink || !white) return;

    const now = ctx.currentTime;

    const roarSrc = ctx.createBufferSource();
    roarSrc.buffer = pink;
    const roarFilter = ctx.createBiquadFilter();
    roarFilter.type = 'bandpass';
    roarFilter.frequency.setValueAtTime(190, now);
    roarFilter.frequency.exponentialRampToValueAtTime(920, now + 0.22);
    roarFilter.frequency.exponentialRampToValueAtTime(240, now + 0.92);
    roarFilter.Q.value = 1.15;

    const roarGain = ctx.createGain();
    roarGain.gain.setValueAtTime(0.001, now);
    roarGain.gain.linearRampToValueAtTime(0.32, now + 0.08);
    roarGain.gain.exponentialRampToValueAtTime(0.0004, now + 0.98);

    roarSrc.connect(roarFilter);
    roarFilter.connect(roarGain);
    roarGain.connect(sfxBus);
    roarSrc.start(now, computeSafeBufferOffset(pink.duration, 1.02), 1.02);

    const sub = ctx.createOscillator();
    const subGain = ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(132, now);
    sub.frequency.exponentialRampToValueAtTime(44, now + 0.36);
    subGain.gain.setValueAtTime(0.24, now);
    subGain.gain.exponentialRampToValueAtTime(0.0004, now + 0.42);
    sub.connect(subGain);
    subGain.connect(sfxBus);
    sub.start(now);
    sub.stop(now + 0.44);

    for (let i = 0; i < 5; i++) {
      const t = now + i * 0.095;
      const src = ctx.createBufferSource();
      src.buffer = white;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(2300 + i * 420 + Math.random() * 300, t);
      bp.Q.value = 3.2;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0005, t);
      g.gain.linearRampToValueAtTime(0.11, t + 0.014);
      g.gain.exponentialRampToValueAtTime(0.0004, t + 0.14);
      src.connect(bp);
      bp.connect(g);
      g.connect(sfxBus);
      src.start(t, computeSafeBufferOffset(white.duration, 0.16), 0.16);
    }
  }

  /**
   * [E] Domo de Runas + Pilares Celestes:
   */
  public playSpiritPillarsSfx(): void {
    if (this.disposed || !this.engine.canPlaySfx()) return;
    const ctx = this.engine.getContext();
    const sfxBus = this.engine.getSfxBus();
    const white = this.engine.getWhiteNoiseBuffer();
    if (!ctx || !sfxBus || !white) return;

    const now = ctx.currentTime;

    const hum1 = ctx.createOscillator();
    const hum2 = ctx.createOscillator();
    const humGain = ctx.createGain();
    hum1.type = 'triangle';
    hum2.type = 'sine';
    hum1.frequency.setValueAtTime(112, now);
    hum1.frequency.exponentialRampToValueAtTime(168, now + 0.28);
    hum2.frequency.setValueAtTime(336, now);
    hum2.frequency.exponentialRampToValueAtTime(504, now + 0.28);
    humGain.gain.setValueAtTime(0.001, now);
    humGain.gain.linearRampToValueAtTime(0.16, now + 0.06);
    humGain.gain.exponentialRampToValueAtTime(0.0004, now + 0.46);
    hum1.connect(humGain);
    hum2.connect(humGain);
    humGain.connect(sfxBus);
    hum1.start(now);
    hum2.start(now);
    hum1.stop(now + 0.48);
    hum2.stop(now + 0.48);

    const chimeNotes = [1174.66, 1046.5, 1318.51, 987.77, 1396.91, 880.0];
    for (let i = 0; i < 6; i++) {
      const t = now + 0.24 + i * 0.078;

      const drop = ctx.createOscillator();
      const dGain = ctx.createGain();
      drop.type = 'sine';
      drop.frequency.setValueAtTime(190 - i * 10, t);
      drop.frequency.exponentialRampToValueAtTime(42, t + 0.22);
      dGain.gain.setValueAtTime(0.0005, t);
      dGain.gain.linearRampToValueAtTime(0.19, t + 0.012);
      dGain.gain.exponentialRampToValueAtTime(0.0004, t + 0.26);
      drop.connect(dGain);
      dGain.connect(sfxBus);
      drop.start(t);
      drop.stop(t + 0.28);

      const chime = ctx.createOscillator();
      const cGain = ctx.createGain();
      chime.type = 'triangle';
      const f = chimeNotes[i];
      chime.frequency.setValueAtTime(f * 1.12, t);
      chime.frequency.exponentialRampToValueAtTime(f * 0.68, t + 0.32);
      cGain.gain.setValueAtTime(0.0005, t);
      cGain.gain.linearRampToValueAtTime(0.085, t + 0.01);
      cGain.gain.exponentialRampToValueAtTime(0.0003, t + 0.36);
      chime.connect(cGain);
      cGain.connect(sfxBus);
      chime.start(t);
      chime.stop(t + 0.38);

      const spark = ctx.createBufferSource();
      spark.buffer = white;
      const hp = ctx.createBiquadFilter();
      hp.type = 'bandpass';
      hp.frequency.setValueAtTime(3600 + i * 240, t);
      hp.Q.value = 2.4;
      const sGain = ctx.createGain();
      sGain.gain.setValueAtTime(0.0005, t);
      sGain.gain.linearRampToValueAtTime(0.08, t + 0.008);
      sGain.gain.exponentialRampToValueAtTime(0.0004, t + 0.09);
      spark.connect(hp);
      hp.connect(sGain);
      sGain.connect(sfxBus);
      spark.start(t, computeSafeBufferOffset(white.duration, 0.11), 0.11);
    }
  }

  /**
   * [R] Selo de Impacto / Nova Rúnica:
   */
  public playRuneNovaSfx(): void {
    if (this.disposed || !this.engine.canPlaySfx()) return;
    const ctx = this.engine.getContext();
    const sfxBus = this.engine.getSfxBus();
    const pink = this.engine.getPinkNoiseBuffer();
    if (!ctx || !sfxBus || !pink) return;

    const now = ctx.currentTime;
    const detonateAt = now + 0.35;

    const charge1 = ctx.createOscillator();
    const charge2 = ctx.createOscillator();
    const chargeGain = ctx.createGain();
    charge1.type = 'sine';
    charge2.type = 'triangle';
    charge1.frequency.setValueAtTime(220, now);
    charge1.frequency.exponentialRampToValueAtTime(880, detonateAt);
    charge2.frequency.setValueAtTime(330, now);
    charge2.frequency.exponentialRampToValueAtTime(1320, detonateAt);
    chargeGain.gain.setValueAtTime(0.001, now);
    chargeGain.gain.linearRampToValueAtTime(0.16, detonateAt - 0.02);
    chargeGain.gain.exponentialRampToValueAtTime(0.0004, detonateAt + 0.05);
    charge1.connect(chargeGain);
    charge2.connect(chargeGain);
    chargeGain.connect(sfxBus);
    charge1.start(now);
    charge2.start(now);
    charge1.stop(detonateAt + 0.06);
    charge2.stop(detonateAt + 0.06);

    const boom = ctx.createOscillator();
    const boomGain = ctx.createGain();
    boom.type = 'sine';
    boom.frequency.setValueAtTime(135, detonateAt);
    boom.frequency.exponentialRampToValueAtTime(28, detonateAt + 0.65);
    boomGain.gain.setValueAtTime(0.001, detonateAt);
    boomGain.gain.linearRampToValueAtTime(0.36, detonateAt + 0.015);
    boomGain.gain.exponentialRampToValueAtTime(0.0003, detonateAt + 0.72);
    boom.connect(boomGain);
    boomGain.connect(sfxBus);
    boom.start(detonateAt);
    boom.stop(detonateAt + 0.75);

    const ring = ctx.createOscillator();
    const ringGain = ctx.createGain();
    ring.type = 'triangle';
    ring.frequency.setValueAtTime(620, detonateAt);
    ring.frequency.exponentialRampToValueAtTime(210, detonateAt + 0.55);
    ringGain.gain.setValueAtTime(0.001, detonateAt);
    ringGain.gain.linearRampToValueAtTime(0.13, detonateAt + 0.02);
    ringGain.gain.exponentialRampToValueAtTime(0.0003, detonateAt + 0.62);
    ring.connect(ringGain);
    ringGain.connect(sfxBus);
    ring.start(detonateAt);
    ring.stop(detonateAt + 0.65);

    const blast = ctx.createBufferSource();
    blast.buffer = pink;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(2800, detonateAt);
    lp.frequency.exponentialRampToValueAtTime(320, detonateAt + 0.62);
    const bGain = ctx.createGain();
    bGain.gain.setValueAtTime(0.001, detonateAt);
    bGain.gain.linearRampToValueAtTime(0.28, detonateAt + 0.02);
    bGain.gain.exponentialRampToValueAtTime(0.0004, detonateAt + 0.68);
    blast.connect(lp);
    lp.connect(bGain);
    bGain.connect(sfxBus);
    blast.start(detonateAt, computeSafeBufferOffset(pink.duration, 0.72), 0.72);
  }

  public playBladeHitImpact(heavy = false): void {
    if (this.disposed || !this.engine.canPlaySfx()) return;
    const ctx = this.engine.getContext();
    const sfxBus = this.engine.getSfxBus();
    const white = this.engine.getWhiteNoiseBuffer();
    if (!ctx || !sfxBus || !white) return;

    const now = ctx.currentTime;
    const punch = ctx.createOscillator();
    const pGain = ctx.createGain();
    punch.type = heavy ? 'sawtooth' : 'triangle';
    punch.frequency.setValueAtTime(heavy ? 185 : 240, now);
    punch.frequency.exponentialRampToValueAtTime(heavy ? 46 : 72, now + (heavy ? 0.16 : 0.1));
    pGain.gain.setValueAtTime(heavy ? 0.28 : 0.19, now);
    pGain.gain.exponentialRampToValueAtTime(0.0004, now + (heavy ? 0.18 : 0.11));
    punch.connect(pGain);
    pGain.connect(sfxBus);
    punch.start(now);
    punch.stop(now + (heavy ? 0.19 : 0.12));

    const clang = ctx.createOscillator();
    const cGain = ctx.createGain();
    clang.type = 'sine';
    clang.frequency.setValueAtTime(heavy ? 1480 : 1860, now);
    clang.frequency.exponentialRampToValueAtTime(heavy ? 620 : 940, now + 0.14);
    cGain.gain.setValueAtTime(heavy ? 0.12 : 0.08, now);
    cGain.gain.exponentialRampToValueAtTime(0.0004, now + 0.16);
    clang.connect(cGain);
    cGain.connect(sfxBus);
    clang.start(now);
    clang.stop(now + 0.17);

    this.playNoiseBurst(
      ctx,
      sfxBus,
      white,
      heavy ? 2200 : 3100,
      2.0,
      heavy ? 0.11 : 0.07,
      heavy ? 0.18 : 0.12
    );
  }

  public playJuggernautSlamSfx(): void {
    if (this.disposed || !this.engine.canPlaySfx()) return;
    const ctx = this.engine.getContext();
    const sfxBus = this.engine.getSfxBus();
    const pink = this.engine.getPinkNoiseBuffer();
    if (!ctx || !sfxBus || !pink) return;

    const now = ctx.currentTime;
    const sub = ctx.createOscillator();
    const sGain = ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(112, now);
    sub.frequency.exponentialRampToValueAtTime(29, now + 0.38);
    sGain.gain.setValueAtTime(0.36, now);
    sGain.gain.exponentialRampToValueAtTime(0.0004, now + 0.44);
    sub.connect(sGain);
    sGain.connect(sfxBus);
    sub.start(now);
    sub.stop(now + 0.46);

    const iron = ctx.createOscillator();
    const iGain = ctx.createGain();
    iron.type = 'triangle';
    iron.frequency.setValueAtTime(420, now);
    iron.frequency.exponentialRampToValueAtTime(155, now + 0.28);
    iGain.gain.setValueAtTime(0.14, now);
    iGain.gain.exponentialRampToValueAtTime(0.0004, now + 0.31);
    iron.connect(iGain);
    iGain.connect(sfxBus);
    iron.start(now);
    iron.stop(now + 0.33);

    this.playNoiseBurst(ctx, sfxBus, pink, 540, 1.1, 0.34, 0.26);
  }

  public playChannelerCastSfx(): void {
    if (this.disposed || !this.engine.canPlaySfx()) return;
    const ctx = this.engine.getContext();
    const sfxBus = this.engine.getSfxBus();
    if (!ctx || !sfxBus) return;

    const now = ctx.currentTime;
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const gain = ctx.createGain();
    osc1.type = 'triangle';
    osc2.type = 'sine';
    osc1.frequency.setValueAtTime(340, now);
    osc1.frequency.exponentialRampToValueAtTime(760, now + 0.14);
    osc1.frequency.exponentialRampToValueAtTime(260, now + 0.32);
    osc2.frequency.setValueAtTime(680, now);
    osc2.frequency.exponentialRampToValueAtTime(1140, now + 0.16);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.16, now + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.0004, now + 0.34);
    osc1.connect(gain);
    osc2.connect(gain);
    gain.connect(sfxBus);
    osc1.start(now);
    osc2.start(now);
    osc1.stop(now + 0.36);
    osc2.stop(now + 0.36);
  }

  public playPerfectDodgeSfx(): void {
    if (this.disposed || !this.engine.canPlaySfx()) return;
    const ctx = this.engine.getContext();
    const uiBus = this.engine.getUiBus();
    if (!ctx || !uiBus) return;

    const now = ctx.currentTime;
    const notes = [880, 1318.5, 1760];
    for (let i = 0; i < notes.length; i++) {
      const t = now + i * 0.032;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(notes[i], t);
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.11, t + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0003, t + 0.22);
      osc.connect(gain);
      gain.connect(uiBus);
      osc.start(t);
      osc.stop(t + 0.24);
    }
  }

  public playEnemyDissolveSfx(): void {
    if (this.disposed || !this.engine.canPlaySfx()) return;
    const ctx = this.engine.getContext();
    const sfxBus = this.engine.getSfxBus();
    const white = this.engine.getWhiteNoiseBuffer();
    if (!ctx || !sfxBus || !white) return;

    const now = ctx.currentTime;
    const freqs = [320, 480, 640, 960, 1440];
    for (let i = 0; i < freqs.length; i++) {
      const t = now + i * 0.055;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(freqs[i], t);
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.075, t + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0004, t + 0.14);
      osc.connect(gain);
      gain.connect(sfxBus);
      osc.start(t);
      osc.stop(t + 0.16);
    }
    this.playNoiseBurst(ctx, sfxBus, white, 2800, 1.8, 0.36, 0.14);
  }

  public playPlayerHurtSfx(): void {
    if (this.disposed || !this.engine.canPlaySfx()) return;
    const ctx = this.engine.getContext();
    const sfxBus = this.engine.getSfxBus();
    const pink = this.engine.getPinkNoiseBuffer();
    if (!ctx || !sfxBus || !pink) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(145, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.22);
    gain.gain.setValueAtTime(0.24, now);
    gain.gain.exponentialRampToValueAtTime(0.0004, now + 0.25);
    osc.connect(gain);
    gain.connect(sfxBus);
    osc.start(now);
    osc.stop(now + 0.27);

    this.playNoiseBurst(ctx, sfxBus, pink, 780, 1.4, 0.16, 0.18);
  }

  public playMatrixGlitch(): void {
    if (this.disposed || !this.engine.canPlaySfx()) return;
    const ctx = this.engine.getContext();
    const uiBus = this.engine.getUiBus();
    if (!ctx || !uiBus) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(980, now);
    osc.frequency.setValueAtTime(420, now + 0.04);
    osc.frequency.setValueAtTime(1440, now + 0.08);
    osc.frequency.setValueAtTime(310, now + 0.12);

    gain.gain.setValueAtTime(0.075, now);
    gain.gain.exponentialRampToValueAtTime(0.0004, now + 0.18);

    osc.connect(gain);
    gain.connect(uiBus);
    osc.start(now);
    osc.stop(now + 0.19);
  }

  public playWildlifeSpatialCue(
    species: 'deer' | 'fox' | 'crow' | 'wolf_howl' | 'wolf_snarl' | 'flock_scatter',
    x: number,
    y: number,
    z: number
  ): void {
    if (this.disposed || !this.engine.canPlaySfx()) return;
    const ctx = this.engine.getContext();
    const maxDist = species === 'wolf_howl' ? 68.0 : 48.0;
    const panner = this.engine.createSpatialPanner(x, y, z, 3.8, maxDist, 'sfx');
    if (!ctx || !panner) return;

    const now = ctx.currentTime;

    if (species === 'wolf_howl') {
      const osc1 = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      const lfo = ctx.createOscillator();
      const lfoGain = ctx.createGain();
      const formant = ctx.createBiquadFilter();
      const gain = ctx.createGain();

      osc1.type = 'sawtooth';
      osc2.type = 'triangle';
      osc1.frequency.setValueAtTime(215, now);
      osc1.frequency.exponentialRampToValueAtTime(425, now + 0.55);
      osc1.frequency.exponentialRampToValueAtTime(392, now + 1.45);
      osc1.frequency.exponentialRampToValueAtTime(255, now + 2.35);

      osc2.frequency.setValueAtTime(217, now);
      osc2.frequency.exponentialRampToValueAtTime(429, now + 0.55);
      osc2.frequency.exponentialRampToValueAtTime(396, now + 1.45);
      osc2.frequency.exponentialRampToValueAtTime(258, now + 2.35);

      lfo.type = 'sine';
      lfo.frequency.setValueAtTime(5.2, now);
      lfoGain.gain.setValueAtTime(6.5, now);
      lfo.connect(lfoGain);
      lfoGain.connect(osc1.frequency);

      formant.type = 'bandpass';
      formant.frequency.setValueAtTime(520, now);
      formant.frequency.exponentialRampToValueAtTime(760, now + 0.65);
      formant.frequency.exponentialRampToValueAtTime(480, now + 2.35);
      formant.Q.value = 3.8;

      gain.gain.setValueAtTime(0.0005, now);
      gain.gain.linearRampToValueAtTime(0.16, now + 0.35);
      gain.gain.setValueAtTime(0.15, now + 1.4);
      gain.gain.exponentialRampToValueAtTime(0.0003, now + 2.45);

      osc1.connect(formant);
      osc2.connect(formant);
      formant.connect(gain);
      gain.connect(panner);

      osc1.start(now);
      osc2.start(now);
      lfo.start(now);
      osc1.stop(now + 2.5);
      osc2.stop(now + 2.5);
      lfo.stop(now + 2.5);
      this.schedulePannerCleanup(panner, 2650);
    } else if (species === 'wolf_snarl') {
      const osc = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(118, now);
      osc.frequency.exponentialRampToValueAtTime(76, now + 0.38);

      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(360, now);
      filter.Q.value = 2.6;

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.19, now + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.0004, now + 0.44);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(panner);
      osc.start(now);
      osc.stop(now + 0.46);

      const pink = this.engine.getPinkNoiseBuffer();
      if (pink) {
        this.playNoiseBurst(ctx, panner, pink, 540, 1.8, 0.34, 0.14);
      }
      this.schedulePannerCleanup(panner, 560);
    } else if (species === 'flock_scatter') {
      const pink = this.engine.getPinkNoiseBuffer();
      if (pink) {
        for (let i = 0; i < 4; i++) {
          const t = now + i * 0.085;
          const src = ctx.createBufferSource();
          src.buffer = pink;
          const filter = ctx.createBiquadFilter();
          filter.type = 'bandpass';
          filter.frequency.setValueAtTime(980 + i * 160, t);
          filter.Q.value = 1.6;
          const gain = ctx.createGain();
          gain.gain.setValueAtTime(0.0005, t);
          gain.gain.linearRampToValueAtTime(0.13, t + 0.025);
          gain.gain.exponentialRampToValueAtTime(0.0004, t + 0.12);
          src.connect(filter);
          filter.connect(gain);
          gain.connect(panner);
          src.start(t, computeSafeBufferOffset(pink.duration, 0.14, (i * 0.23) % 1), 0.14);
        }
      }
      for (let c = 0; c < 2; c++) {
        const t = now + c * 0.14;
        const osc = ctx.createOscillator();
        const filter = ctx.createBiquadFilter();
        const gain = ctx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(720 - c * 90, t);
        osc.frequency.exponentialRampToValueAtTime(450 - c * 50, t + 0.18);
        filter.type = 'bandpass';
        filter.frequency.setValueAtTime(1450, t);
        filter.Q.value = 3.0;
        gain.gain.setValueAtTime(0.001, t);
        gain.gain.linearRampToValueAtTime(0.11, t + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0004, t + 0.21);
        osc.connect(filter);
        filter.connect(gain);
        gain.connect(panner);
        osc.start(t);
        osc.stop(t + 0.23);
      }
      this.schedulePannerCleanup(panner, 680);
    } else if (species === 'crow') {
      const osc = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(640, now);
      osc.frequency.exponentialRampToValueAtTime(410, now + 0.22);

      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(1350, now);
      filter.Q.value = 3.2;

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.16, now + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0004, now + 0.26);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(panner);
      osc.start(now);
      osc.stop(now + 0.28);
      this.schedulePannerCleanup(panner, 360);
    } else if (species === 'deer') {
      for (let i = 0; i < 3; i++) {
        const t = now + i * 0.12;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(115 - i * 8, t);
        osc.frequency.exponentialRampToValueAtTime(42, t + 0.075);
        gain.gain.setValueAtTime(0.18, t);
        gain.gain.exponentialRampToValueAtTime(0.0005, t + 0.08);
        osc.connect(gain);
        gain.connect(panner);
        osc.start(t);
        osc.stop(t + 0.09);
      }
      this.schedulePannerCleanup(panner, 520);
    } else {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1318.5, now);
      osc.frequency.exponentialRampToValueAtTime(1760.0, now + 0.16);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.085, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0003, now + 0.55);
      osc.connect(gain);
      gain.connect(panner);
      osc.start(now);
      osc.stop(now + 0.58);
      this.schedulePannerCleanup(panner, 680);
    }
  }

  private schedulePannerCleanup(panner: PannerNode, delayMs: number): void {
    const timer = setTimeout(() => {
      this.pendingTimers.delete(timer);
      if (this.disposed) return;
      try {
        panner.disconnect();
      } catch {
        // Ignore already disconnected nodes
      }
    }, delayMs);
    this.pendingTimers.add(timer);
  }

  private playNoiseBurst(
    ctx: AudioContext,
    dest: AudioNode,
    buffer: AudioBuffer,
    freq: number,
    q: number,
    duration: number,
    peakGain: number
  ): void {
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(freq, now);
    filter.Q.value = q;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0005, now);
    gain.gain.linearRampToValueAtTime(peakGain, now + Math.min(0.015, duration * 0.2));
    gain.gain.exponentialRampToValueAtTime(0.0004, now + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(dest);
    src.onended = () => {
      src.disconnect();
      filter.disconnect();
      gain.disconnect();
    };
    const playDur = duration + 0.02;
    src.start(now, computeSafeBufferOffset(buffer.duration, playDur), playDur);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.pendingTimers.forEach((t) => clearTimeout(t));
    this.pendingTimers.clear();
  }
}
