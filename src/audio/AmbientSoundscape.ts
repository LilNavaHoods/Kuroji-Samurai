import { BiomeId } from '../world/BiomeSystem';
import { ProceduralAudioEngine } from './ProceduralAudioEngine';

export interface AmbientSoundscapeState {
  windSpeed: number;
  rainIntensity: number;
  altitudeY: number;
  biome: BiomeId;
  nearProperty: boolean;
  nearestWater: { dist: number; x: number; z: number } | null;
  dayFactor?: number;
  isStorming?: boolean;
  coastalProximity?: number;
  inCapital?: boolean;
}

const PENTATONIC_CHIME_HZ = [1046.5, 1174.66, 1318.51, 1567.98, 1760.0, 2093.0];

/**
 * Dynamic Biome & Weather Procedural Soundscape (100% Web Audio API):
 * - Ambient Background Hum: Warm nocturnal sub-harmonic drone bed (A1 55Hz + E2 82.4Hz + slow LFO)
 *   shifting seamlessly to subtle urban cyberpunk resonance inside the reserved capital (`inCapital`).
 * - Wind layer: Pink noise through a bandpass filter modulated by `windSpeed`, snow/desert biome & altitude `Y`.
 * - Rain & Storm layer: High-band filtered hiss, stochastic raindrop micro-clicks, and synthesized rolling thunderclaps.
 * - Spatial Water & Surf: Coastal wave swells at beaches/ports + spatial water murmur near Mirror Lake & streams.
 * - Biome ambience: Nocturnal crickets (hushed at bright noon / snow / desert / capital) + pentatonic *furin* chimes.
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

  // Nocturnal ambient / cyberpunk urban background hum bed
  private humOscLow: OscillatorNode | null = null;
  private humOscFifth: OscillatorNode | null = null;
  private humLfo: OscillatorNode | null = null;
  private humLfoGain: GainNode | null = null;
  private humFilter: BiquadFilterNode | null = null;
  private humGain: GainNode | null = null;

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

  public isInitialized(): boolean {
    return this.initialized;
  }

  /**
   * Triggers a synthesized rolling thunderclap (sharp initial crack + deep lowpass rumble decay).
   */
  public triggerThunderClap(intensity = 1.0): void {
    if (this.disposed || !this.engine.isReady()) return;
    const ctx = this.engine.getContext();
    const bus = this.engine.getAmbientBus();
    const pink = this.engine.getPinkNoiseBuffer();
    if (!ctx || !bus || !pink) return;

    const now = ctx.currentTime;
    const clamped = Math.max(0.25, Math.min(1.5, intensity));

    const noise = ctx.createBufferSource();
    noise.buffer = pink;
    noise.loop = true;

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(620, now);
    lp.frequency.exponentialRampToValueAtTime(95, now + 2.4);
    lp.Q.value = 1.1;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.26 * clamped, now + 0.06);
    gain.gain.exponentialRampToValueAtTime(0.11 * clamped, now + 0.55);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 2.9);

    noise.connect(lp);
    lp.connect(gain);
    gain.connect(bus);
    noise.onended = () => {
      noise.disconnect();
      lp.disconnect();
      gain.disconnect();
    };
    noise.start(now);
    noise.stop(now + 3.0);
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

    // 2. Rain / Storm Bed (High-bandpass filtered noise)
    this.rainSource = ctx.createBufferSource();
    this.rainSource.buffer = white;
    this.rainSource.loop = true;

    this.rainFilter = ctx.createBiquadFilter();
    this.rainFilter.type = 'bandpass';
    this.rainFilter.frequency.value = 2400;
    this.rainFilter.Q.value = 0.65;

    this.rainGain = ctx.createGain();
    this.rainGain.gain.value = 0.06;

    this.rainSource.connect(this.rainFilter);
    this.rainFilter.connect(this.rainGain);
    this.rainGain.connect(ambientBus);
    this.rainSource.start();

    // 3. Spatial Valley Water / Coastal Surf Murmur (Bandpass Pink Noise via 3D PannerNode)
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

    // 4. Nocturnal / Urban Cyberpunk Ambient Background Hum
    this.humOscLow = ctx.createOscillator();
    this.humOscLow.type = 'sine';
    this.humOscLow.frequency.value = 55.0; // A1 grounded shrine resonance

    this.humOscFifth = ctx.createOscillator();
    this.humOscFifth.type = 'triangle';
    this.humOscFifth.frequency.value = 82.41; // E2 soft fifth overtone

    this.humFilter = ctx.createBiquadFilter();
    this.humFilter.type = 'lowpass';
    this.humFilter.frequency.value = 165;
    this.humFilter.Q.value = 0.85;

    this.humGain = ctx.createGain();
    this.humGain.gain.value = 0.055;

    this.humLfo = ctx.createOscillator();
    this.humLfo.type = 'sine';
    this.humLfo.frequency.value = 0.14;
    this.humLfoGain = ctx.createGain();
    this.humLfoGain.gain.value = 28;
    this.humLfo.connect(this.humLfoGain);
    this.humLfoGain.connect(this.humFilter.frequency);

    this.humOscLow.connect(this.humFilter);
    this.humOscFifth.connect(this.humFilter);
    this.humFilter.connect(this.humGain);
    this.humGain.connect(ambientBus);

    this.humOscLow.start();
    this.humOscFifth.start();
    this.humLfo.start();
  }

  public update(dt: number, elapsedTime: number, state: AmbientSoundscapeState): void {
    if (this.disposed || !this.engine.isReady()) return;
    if (!this.initialized) {
      this.startBeds();
      if (!this.initialized) return;
    }
    const ctx = this.engine.getContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const isCapital = Boolean(state.inCapital);
    const isSnow = state.biome === 'snowy_highlands' || state.biome === 'highland_cliffs';
    const isDesert = state.biome === 'desert' || state.biome === 'savanna';
    const isBeach = state.biome === 'coastal_beach';
    const dayFactor = state.dayFactor ?? 0.25;

    // 1. Modulate Wind filter frequency & gain by windSpeed + biome + altitude Y + gust LFO
    const altBoost = Math.max(0, Math.min(1, state.altitudeY / 7.5));
    const gust = 0.85 + 0.25 * Math.sin(elapsedTime * 0.42) + 0.12 * Math.sin(elapsedTime * 1.17);
    const biomeFreqOffset = isSnow ? 140 : isDesert ? 85 : isCapital ? -40 : 0;
    const windFreq = 185 + state.windSpeed * 165 + altBoost * 190 + gust * 45 + biomeFreqOffset;
    const windVol = Math.min(
      0.46,
      (0.06 + state.windSpeed * 0.095 + altBoost * 0.08 + (state.isStorming ? 0.08 : 0)) * gust
    );
    this.windFilter?.frequency.setTargetAtTime(Math.max(110, windFreq), now, 0.14);
    this.windGain?.gain.setTargetAtTime(windVol, now, 0.14);

    // 2. Modulate Ambient Background Hum (shifts to cyberpunk synth-urban hum in Imperial Capital)
    const targetLowHz = isCapital ? 61.74 : 55.0; // B1 urban transformer hum vs A1 shrine
    const targetFifthHz = isCapital ? 92.5 : 82.41;
    this.humOscLow?.frequency.setTargetAtTime(targetLowHz, now, 0.6);
    this.humOscFifth?.frequency.setTargetAtTime(targetFifthHz, now, 0.6);

    const humBaseGain = isCapital
      ? 0.068
      : state.nearProperty
        ? 0.072
        : state.biome === 'shadow_forest'
          ? 0.062
          : 0.046;
    const humBreath = 0.9 + 0.1 * Math.sin(elapsedTime * (isCapital ? 0.62 : 0.31));
    const humTargetGain = Math.max(0.024, humBaseGain * (1.0 - altBoost * 0.2) * humBreath);
    const humTargetCutoff = isCapital
      ? 235
      : state.nearProperty
        ? 195
        : state.biome === 'shadow_forest'
          ? 148
          : 172;
    this.humGain?.gain.setTargetAtTime(humTargetGain, now, 0.35);
    this.humFilter?.frequency.setTargetAtTime(humTargetCutoff, now, 0.35);

    // 3. Modulate Rain / Torrential Storm bed & stochastic micro-droplets by rainIntensity
    const rainNorm = Math.max(0, Math.min(2.0, state.rainIntensity));
    this.rainFilter?.frequency.setTargetAtTime(state.isStorming ? 1850 : 2450, now, 0.25);
    this.rainGain?.gain.setTargetAtTime(rainNorm * (state.isStorming ? 0.115 : 0.075), now, 0.12);
    if (rainNorm > 0.15) {
      this.dropletCooldown -= dt * rainNorm;
      if (this.dropletCooldown <= 0) {
        this.dropletCooldown = 0.14 + Math.random() * 0.3;
        this.triggerRainDroplet(ctx, rainNorm);
      }
    }

    // 4. Modulate Spatial Water Murmur & Coastal Ocean Wave Surf Swells
    const coastalProx = Math.max(0, Math.min(1, state.coastalProximity ?? (isBeach ? 0.85 : 0)));
    const surfSwell = 0.58 + 0.42 * Math.sin(elapsedTime * 0.72);
    if (coastalProx > 0.08) {
      this.waterFilter?.frequency.setTargetAtTime(340 + surfSwell * 220, now, 0.25);
      this.waterGain?.gain.setTargetAtTime(coastalProx * 0.28 * surfSwell, now, 0.22);
    } else if (state.nearestWater && state.nearestWater.dist < 24) {
      const proximity = Math.max(0, 1 - state.nearestWater.dist / 24);
      this.waterFilter?.frequency.setTargetAtTime(540, now, 0.25);
      this.waterGain?.gain.setTargetAtTime(proximity * 0.24, now, 0.2);
      if (this.waterPanner?.positionX) {
        this.waterPanner.positionX.setTargetAtTime(state.nearestWater.x, now, 0.2);
        this.waterPanner.positionY.setTargetAtTime(-1.2, now, 0.2);
        this.waterPanner.positionZ.setTargetAtTime(state.nearestWater.z, now, 0.2);
      }
    } else {
      this.waterGain?.gain.setTargetAtTime(0.0, now, 0.25);
    }

    // 5. Nocturnal Crickets (forest/wetlands/groves/plains when dusk/night and not storming)
    const allowCrickets =
      !isSnow &&
      !isDesert &&
      !isCapital &&
      !isBeach &&
      !state.isStorming &&
      dayFactor < 0.65;
    if (allowCrickets) {
      this.cricketCooldown -= dt;
      if (this.cricketCooldown <= 0) {
        this.cricketCooldown =
          state.biome === 'shadow_forest' || state.biome === 'misty_wetlands'
            ? 1.8 + Math.random() * 2.4
            : 2.8 + Math.random() * 3.4;
        this.triggerCricketChirp(ctx);
      }
    }

    // 6. Sparse Pentatonic Wind Chimes (furin) near shrines, villages, forest clearings & highland cliffs
    if (state.nearProperty || state.biome === 'highland_cliffs' || state.biome === 'snowy_highlands') {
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
    osc.onended = () => {
      osc.disconnect();
      gain.disconnect();
    };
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
    osc.onended = () => {
      osc.disconnect();
      gain.disconnect();
    };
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

    osc1.onended = () => {
      osc1.disconnect();
      osc2.disconnect();
      overtoneGain.disconnect();
      gain.disconnect();
    };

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
      this.humOscLow?.stop();
      this.humOscFifth?.stop();
      this.humLfo?.stop();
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
    this.humOscLow?.disconnect();
    this.humOscFifth?.disconnect();
    this.humLfo?.disconnect();
    this.humLfoGain?.disconnect();
    this.humFilter?.disconnect();
    this.humGain?.disconnect();
  }
}
