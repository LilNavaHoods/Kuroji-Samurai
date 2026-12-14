import { SurfaceType } from '../world/TerrainHeightfield';
import { ProceduralAudioEngine } from './ProceduralAudioEngine';

/**
 * Procedural Gameplay, Interaction, Footstep & 3D Wildlife SFX Synthesizer:
 * - Adaptive footsteps per `SurfaceType` (`grass`, `stone`, `wood`, `water`, `dirt`)
 * - Soft grass `I` rustle while walking/running through fields
 * - Lantern ignite/extinguish, wooden gate creak, inharmonic FM temple bell,
 *   NPC dialogue blips, Crimson ability `[E]`, Matrix glitch `[M]`,
 *   and 3D spatial wildlife cues (`crow`, `deer`, `fox`).
 */
export class InteractionSfx {
  private readonly engine: ProceduralAudioEngine;
  private stepAccum = 0;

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
    if (!grounded || horizontalSpeed < 0.55) {
      this.stepAccum = Math.min(this.stepAccum, 0.18);
      return;
    }

    const cadence = sprinting ? 0.30 : 0.46;
    this.stepAccum += dt;
    if (this.stepAccum >= cadence) {
      this.stepAccum -= cadence;
      this.playFootstep(surface, sprinting);
      if (surface === 'grass') {
        this.playGrassRustle(sprinting ? 0.95 : 0.55);
      }
    }
  }

  public playFootstep(surface: SurfaceType, sprinting: boolean): void {
    if (!this.engine.isReady()) return;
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
    if (!this.engine.isReady()) return;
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
    if (!this.engine.isReady()) return;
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
    if (!this.engine.isReady()) return;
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
    src.start(now, Math.random() * Math.max(0.1, src.buffer.duration - dur - 0.1), dur + 0.03);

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
    if (!this.engine.isReady()) return;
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
    src.start(now, Math.random() * Math.max(0.1, pink.duration - 0.35), 0.28);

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
    if (!this.engine.isReady()) return;
    const ctx = this.engine.getContext();
    const sfxBus = this.engine.getSfxBus();
    const pink = this.engine.getPinkNoiseBuffer();
    if (!ctx || !sfxBus || !pink) return;

    const now = ctx.currentTime;
    if (lit) {
      // Warm flame ignition whoosh + delicate crackle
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
      // Soft breath/extinguish hiss
      this.playNoiseBurst(ctx, sfxBus, pink, 1450, 1.5, 0.18, 0.14);
    }
  }

  public playGateSwing(opening: boolean): void {
    if (!this.engine.isReady()) return;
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
    if (!this.engine.isReady()) return;
    const ctx = this.engine.getContext();
    const sfxBus = this.engine.getSfxBus();
    if (!ctx || !sfxBus) return;

    const now = ctx.currentTime;
    const fundamental = 196.0; // G3 resonant bronze core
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
    if (!this.engine.isReady()) return;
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
    if (!this.engine.isReady()) return;
    const ctx = this.engine.getContext();
    const sfxBus = this.engine.getSfxBus();
    const pink = this.engine.getPinkNoiseBuffer();
    if (!ctx || !sfxBus || !pink) return;

    const now = ctx.currentTime;
    // Sub-bass impact drop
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

    // Ethereal upward spectral sweep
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

  public playMatrixGlitch(): void {
    if (!this.engine.isReady()) return;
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

  /**
   * 3D Spatial Wildlife Audio Cue (`PannerNode` positioned at the creature's world coords).
   */
  public playWildlifeSpatialCue(
    species: 'deer' | 'fox' | 'crow' | 'wolf_howl' | 'wolf_snarl' | 'flock_scatter',
    x: number,
    y: number,
    z: number
  ): void {
    if (!this.engine.isReady()) return;
    const ctx = this.engine.getContext();
    const maxDist = species === 'wolf_howl' ? 68.0 : 48.0;
    const panner = this.engine.createSpatialPanner(x, y, z, 3.8, maxDist, 'sfx');
    if (!ctx || !panner) return;

    const now = ctx.currentTime;

    if (species === 'wolf_howl') {
      // Haunting nocturnal wolf pack howl: resonant glide up -> vibrato sustain -> fading descent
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
      setTimeout(() => panner.disconnect(), 2650);
    } else if (species === 'wolf_snarl') {
      // Low guttural wolf pack warning growl / bark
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
      setTimeout(() => panner.disconnect(), 560);
    } else if (species === 'flock_scatter') {
      // Layered rapid wingbeat flutters + staggered nocturnal bird calls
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
          src.start(t, (i * 0.31) % Math.max(0.2, pink.duration - 0.15), 0.14);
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
      setTimeout(() => panner.disconnect(), 680);
    } else if (species === 'crow') {
      // Brief nocturnal crow caw (raspy formant sawtooth)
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
      setTimeout(() => panner.disconnect(), 360);
    } else if (species === 'deer') {
      // Quick bounding hoof cadence (3 muffled thuds)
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
      setTimeout(() => panner.disconnect(), 520);
    } else {
      // Spirit fox ethereal high bell-chime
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
      setTimeout(() => panner.disconnect(), 680);
    }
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
    src.start(now, Math.random() * Math.max(0.1, buffer.duration - duration - 0.1), duration + 0.02);
  }
}
