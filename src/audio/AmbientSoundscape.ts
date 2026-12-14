import { BiomeId } from '../world/BiomeSystem';
import { ProceduralAudioEngine } from './ProceduralAudioEngine';

export interface AmbientSoundscapeState {
  windSpeed: number;
  rainIntensity: number;
  altitudeY: number;
  biome: BiomeId;
  nearProperty: boolean;
  nearestWater: { dist: number; x: number; z: number } | null;
}

const PENTATONIC_CHIME_HZ = [1046.5, 1174.66, 1318.51, 1567.98, 1760.0, 2093.0];

/**
 * Dynamic Biome & Weather Procedural Soundscape (100% Web Audio API):
 * - Wind layer: Pink noise through a bandpass filter modulated by `windSpeed` & altitude `Y`.
 * - Rain layer: High-band filtered hiss + subtle stochastic raindrop micro-clicks tracking `rainIntensity`.
 * - Biome ambience: Pulsing nocturnal crickets (forest/valley), spatial water murmur (`PannerNode`)
 *   near valley lakes/rivers, and sparse pentatonic *furin* wind chimes near shrines/properties.
 */
export class AmbientSoundscape {
  private readonly engine: ProceduralAudioEngine;
  private initialized = false;
  private disposed = false;

  // Continuous looped bed nodes
  private windSource: AudioBufferSourceNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;

  private rainSource: AudioBufferSourceNode | null = null;
  private rainFilter: BiquadFilterNode | null = null;
  private rainGain: GainNode | null = null;

  private waterSource: AudioBufferSourceNode | null = null;
  private waterFilter: BiquadFilterNode | null = null;
  private waterPanner: PannerNode | null = null;
  private waterGain: GainNode | null = null;

  private cricketCooldown = 1.6;
  private chimeCooldown = 3.8;
  private dropletCooldown = 0.25;
  private unsubUnlock: (() => void) | null = null;

  constructor(engine: ProceduralAudioEngine) {
    this.engine = engine;
    this.unsubUnlock = this.engine.onUnlocked(() => {
      this.startBeds();
    });
  }

  private startBeds(): void {
    if (this.initialized || this.disposed) return;
    const ctx = this.engine.getContext();
    const ambientBus = this.engine.getAmbientBus();
    const pink = this.engine.getPinkNoiseBuffer();
    const white = this.engine.getWhiteNoiseBuffer();
    if (!ctx || !ambientBus || !pink || !white) return;

    this.initialized = true;

    // 1. Dynamic Wind Bed (Bandpass Pink Noise)
    this.windSource = ctx.createBufferSource();
    this.windSource.buffer = pink;
    this.windSource.loop = true;

    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.frequency.value = 260;
    this.windFilter.Q.value = 2.1;

    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0.14;

    this.windSource.connect(this.windFilter);
    this.windFilter.connect(this.windGain);
    this.windGain.connect(ambientBus);
    this.windSource.start();

    // 2. Nocturnal Rain Bed (High-bandpass filtered noise)
    this.rainSource = ctx.createBufferSource();
    this.rainSource.buffer = white;
    this.rainSource.loop = true;

    this.rainFilter = ctx.createBiquadFilter();
    this.rainFilter.type = 'bandpass';
    this.rainFilter.frequency.value = 2400;
    this.rainFilter.Q.value = 0.65;

    this.rainGain = ctx.createGain();
    this.rainGain.gain.value = 0.08;

    this.rainSource.connect(this.rainFilter);
    this.rainFilter.connect(this.rainGain);
    this.rainGain.connect(ambientBus);
    this.rainSource.start();

    // 3. Spatial Valley Water Murmur (Low-pass Pink Noise via 3D PannerNode)
    this.waterSource = ctx.createBufferSource();
    this.waterSource.buffer = pink;
    this.waterSource.loop = true;

    this.waterFilter = ctx.createBiquadFilter();
    this.waterFilter.type = 'bandpass';
    this.waterFilter.frequency.value = 540;
    this.waterFilter.Q.value = 1.4;

    this.waterGain = ctx.createGain();
    this.waterGain.gain.value = 0.0;

    this.waterPanner = this.engine.createSpatialPanner(0, -1, 0, 4.0, 26.0, 'ambient');
    this.waterSource.connect(this.waterFilter);
    this.waterFilter.connect(this.waterGain);
    if (this.waterPanner) {
      this.waterGain.connect(this.waterPanner);
    } else {
      this.waterGain.connect(ambientBus);
    }
    this.waterSource.start();
  }

  public update(dt: number, elapsedTime: number, state: AmbientSoundscapeState): void {
    if (this.disposed || !this.initialized || !this.engine.isReady()) return;
    const ctx = this.engine.getContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    // 1. Modulate Wind filter frequency & gain by windSpeed + player altitude Y + gentle gust LFO
    const altBoost = Math.max(0, Math.min(1, state.altitudeY / 7.5));
    const gust = 0.85 + 0.25 * Math.sin(elapsedTime * 0.42) + 0.12 * Math.sin(elapsedTime * 1.17);
    const windFreq = 185 + state.windSpeed * 165 + altBoost * 190 + gust * 45;
    const windVol = Math.min(0.42, (0.06 + state.windSpeed * 0.095 + altBoost * 0.08) * gust);
    this.windFilter?.frequency.setTargetAtTime(windFreq, now, 0.14);
    this.windGain?.gain.setTargetAtTime(windVol, now, 0.14);

    // 2. Modulate Rain bed & stochastic micro-droplets by rainIntensity
    const rainNorm = Math.max(0, Math.min(2.0, state.rainIntensity));
    this.rainGain?.gain.setTargetAtTime(rainNorm * 0.075, now, 0.12);
    if (rainNorm > 0.15) {
      this.dropletCooldown -= dt * rainNorm;
      if (this.dropletCooldown <= 0) {
        this.dropletCooldown = 0.16 + Math.random() * 0.32;
        this.triggerRainDroplet(ctx, rainNorm);
      }
    }

    // 3. Modulate Spatial Water Murmur near valleys/lakes
    if (state.nearestWater && state.nearestWater.dist < 22) {
      const proximity = Math.max(0, 1 - state.nearestWater.dist / 22);
      this.waterGain?.gain.setTargetAtTime(proximity * 0.24, now, 0.2);
      if (this.waterPanner?.positionX) {
        this.waterPanner.positionX.setTargetAtTime(state.nearestWater.x, now, 0.2);
        this.waterPanner.positionY.setTargetAtTime(-1.2, now, 0.2);
        this.waterPanner.positionZ.setTargetAtTime(state.nearestWater.z, now, 0.2);
      }
    } else {
      this.waterGain?.gain.setTargetAtTime(0.0, now, 0.25);
    }

    // 4. Nocturnal Crickets in bamboo_forest / misty_valley / settlement_plains
    if (state.biome !== 'highland_shrine') {
      this.cricketCooldown -= dt;
      if (this.cricketCooldown <= 0) {
        this.cricketCooldown =
          state.biome === 'bamboo_forest' ? 1.8 + Math.random() * 2.4 : 2.8 + Math.random() * 3.4;
        this.triggerCricketChirp(ctx);
      }
    }

    // 5. Sparse Pentatonic Wind Chimes (furin) near shrines, highland shrines & properties
    if (state.nearProperty || state.biome === 'highland_shrine') {
      this.chimeCooldown -= dt * (0.7 + state.windSpeed * 0.5);
      if (this.chimeCooldown <= 0) {
        this.chimeCooldown = 4.2 + Math.random() * 5.2;
        this.triggerWindChime(ctx);
      }
    }
  }

  private triggerRainDroplet(ctx: AudioContext, intensity: number): void {
    const bus = this.engine.getAmbientBus();
    if (!bus) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const startFreq = 1600 + Math.random() * 2200;
    osc.type = 'sine';
    osc.frequency.setValueAtTime(startFreq, now);
    osc.frequency.exponentialRampToValueAtTime(startFreq * 0.55, now + 0.025);

    const amp = 0.012 * Math.min(1.5, intensity);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(amp, now + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.028);

    osc.connect(gain);
    gain.connect(bus);
    osc.start(now);
    osc.stop(now + 0.032);
  }

  private triggerCricketChirp(ctx: AudioContext): void {
    const bus = this.engine.getAmbientBus();
    if (!bus) return;
    const now = ctx.currentTime;

    const baseFreq = 4150 + Math.random() * 520;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(baseFreq, now);

    // 3 quick nocturnal pulses
    gain.gain.setValueAtTime(0.0001, now);
    for (let p = 0; p < 3; p++) {
      const t0 = now + p * 0.068;
      gain.gain.linearRampToValueAtTime(0.016, t0 + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0002, t0 + 0.052);
    }

    osc.connect(gain);
    gain.connect(bus);
    osc.start(now);
    osc.stop(now + 0.24);
  }

  private triggerWindChime(ctx: AudioContext): void {
    const bus = this.engine.getAmbientBus();
    if (!bus) return;
    const now = ctx.currentTime;

    const freq = PENTATONIC_CHIME_HZ[Math.floor(Math.random() * PENTATONIC_CHIME_HZ.length)];
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const gain = ctx.createGain();

    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(freq, now);
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(freq * 2.756, now); // Delicate metallic overtone

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.036, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 2.1);

    const overtoneGain = ctx.createGain();
    overtoneGain.gain.value = 0.22;

    osc1.connect(gain);
    osc2.connect(overtoneGain);
    overtoneGain.connect(gain);
    gain.connect(bus);

    osc1.start(now);
    osc2.start(now);
    osc1.stop(now + 2.2);
    osc2.stop(now + 2.2);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubUnlock?.();
    this.unsubUnlock = null;

    try {
      this.windSource?.stop();
      this.rainSource?.stop();
      this.waterSource?.stop();
    } catch {
      // Ignore already-stopped source errors
    }
    this.windSource?.disconnect();
    this.rainSource?.disconnect();
    this.waterSource?.disconnect();
    this.windFilter?.disconnect();
    this.rainFilter?.disconnect();
    this.waterFilter?.disconnect();
    this.waterPanner?.disconnect();
    this.windGain?.disconnect();
    this.rainGain?.disconnect();
    this.waterGain?.disconnect();
  }
}
