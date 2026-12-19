import { BIOME_DEFINITIONS, BiomeId } from './BiomeSystem';

export type WeatherStateId = 'clear' | 'cloudy' | 'rain' | 'heavy_rain' | 'thunderstorm';

export const WEATHER_STATE_ORDER: readonly WeatherStateId[] = [
  'clear',
  'cloudy',
  'rain',
  'heavy_rain',
  'thunderstorm',
];

export const WEATHER_STATE_LABELS_PT: Readonly<Record<WeatherStateId, string>> = {
  clear: 'CÉU LIMPO',
  cloudy: 'NUBLADO',
  rain: 'CHUVA',
  heavy_rain: 'CHUVA FORTE',
  thunderstorm: 'TEMPESTADE',
};

export interface WeatherProfile {
  cloudCover: number;
  rainIntensity: number;
  stormIntensity: number;
  windBase: number;
  gustAmp: number;
  lightningProbability: number;
  minDurationSec: number;
  maxDurationSec: number;
}

export const WEATHER_PROFILES: Readonly<Record<WeatherStateId, WeatherProfile>> = {
  clear: {
    cloudCover: 0.08,
    rainIntensity: 0.0,
    stormIntensity: 0.0,
    windBase: 0.72,
    gustAmp: 0.08,
    lightningProbability: 0.0,
    minDurationSec: 210,
    maxDurationSec: 360,
  },
  cloudy: {
    cloudCover: 0.68,
    rainIntensity: 0.0,
    stormIntensity: 0.0,
    windBase: 1.08,
    gustAmp: 0.16,
    lightningProbability: 0.0,
    minDurationSec: 55,
    maxDurationSec: 115,
  },
  rain: {
    cloudCover: 0.84,
    rainIntensity: 0.42,
    stormIntensity: 0.08,
    windBase: 1.38,
    gustAmp: 0.24,
    lightningProbability: 0.0,
    minDurationSec: 50,
    maxDurationSec: 105,
  },
  heavy_rain: {
    cloudCover: 0.94,
    rainIntensity: 0.78,
    stormIntensity: 0.34,
    windBase: 1.92,
    gustAmp: 0.38,
    lightningProbability: 0.15,
    minDurationSec: 45,
    maxDurationSec: 95,
  },
  thunderstorm: {
    cloudCover: 1.0,
    rainIntensity: 1.0,
    stormIntensity: 1.0,
    windBase: 2.55,
    gustAmp: 0.52,
    lightningProbability: 0.85,
    minDurationSec: 45,
    maxDurationSec: 85,
  },
};

export interface WeatherSnapshot {
  state: WeatherStateId;
  targetState: WeatherStateId;
  label: string;
  cloudCover: number;
  rainIntensity: number;
  stormIntensity: number;
  /** Persistent ground wetness / puddle accumulation `[0, 1]`. */
  soilMoisture: number;
  /** Mirror of `soilMoisture` kept for readability with puddle & wet material systems. */
  puddleLevel: number;
  windDirX: number;
  windDirZ: number;
  windSpeed: number;
  windGust: number;
  lightningProbability: number;
  /** Short controlled pulse `[0, 1]` that decays rapidly — never stuck white. */
  lightningFlash: number;
  /** True on the single frame a lightning bolt flashes. */
  lightningTriggered: boolean;
  /** True on the single frame the delayed thunderclap arrives. */
  thunderTriggered: boolean;
  /** Delay between the last flash and thunder arrival (distance-based, plausible seconds). */
  thunderDelaySeconds: number;
  isRaining: boolean;
  isStorming: boolean;
  /** Regional climate index / cell bias currently applied (0 = calm/arid, 1 = wet/stormy). */
  regionalBias: number;
}

export interface WeatherSystemExportState {
  state: WeatherStateId;
  stateTimer: number;
  simTimeSeconds: number;
  rngState: number;
  cloudCover: number;
  rainIntensity: number;
  stormIntensity: number;
  soilMoisture: number;
  windSpeed: number;
  lightningCooldown: number;
  pendingThunderTimer: number;
}

export interface RegionalWeatherSample {
  state: WeatherStateId;
  rainIntensity: number;
  cloudCover: number;
  stormIntensity: number;
  windSpeed: number;
}

export interface WeatherSystemOptions {
  seed?: number;
  initialState?: WeatherStateId;
  /** Optional starting soil moisture / puddle level `[0, 1]`. */
  initialMoisture?: number;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function hash2D(ix: number, iz: number, seed: number): number {
  let h = (Math.imul(ix, 374761393) + Math.imul(iz, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * Smooth, deterministic, zero-GC regional weather engine (Module 5).
 *
 * - Exact typed states: `'clear' | 'cloudy' | 'rain' | 'heavy_rain' | 'thunderstorm'`.
 * - Smooth exponential interpolation — never jumps instantaneously in one frame unless
 *   explicitly forced via `setState(state, true)`.
 * - Deterministic regional climate sampling (`sampleRegionalWeatherAt(x, z, biome)`) allows
 *   distant continental zones to experience distinct weather simultaneously without per-cell update cost.
 * - Realistic short lightning flashes paired with distance-delayed thunderclap triggers.
 */
export class WeatherSystem {
  public readonly seed: number;

  private state: WeatherStateId = 'clear';
  private stateTimer = 95;
  private simTimeSeconds = 0;
  private rngState: number;
  private lightningCooldown = 7.5;
  private pendingThunderTimer = -1;
  private lastThunderDelay = 1.4;

  // Pre-allocated reused snapshot objects (zero GC)
  public readonly snapshot: WeatherSnapshot;
  private readonly regionalScratch: RegionalWeatherSample = {
    state: 'clear',
    rainIntensity: 0,
    cloudCover: 0.08,
    stormIntensity: 0,
    windSpeed: 0.72,
  };

  constructor(options: WeatherSystemOptions = {}) {
    this.seed = (options.seed ?? 7713) | 0;
    this.rngState = (this.seed ^ 0x9e3779b9) >>> 0 || 1;

    const initMoisture = clamp01(options.initialMoisture ?? 0.06);
    this.snapshot = {
      state: 'clear',
      targetState: 'clear',
      label: WEATHER_STATE_LABELS_PT.clear,
      cloudCover: WEATHER_PROFILES.clear.cloudCover,
      rainIntensity: 0,
      stormIntensity: 0,
      soilMoisture: initMoisture,
      puddleLevel: initMoisture,
      windDirX: 0.78,
      windDirZ: 0.62,
      windSpeed: WEATHER_PROFILES.clear.windBase,
      windGust: 0,
      lightningProbability: 0,
      lightningFlash: 0,
      lightningTriggered: false,
      thunderTriggered: false,
      thunderDelaySeconds: 1.4,
      isRaining: false,
      isStorming: false,
      regionalBias: 0.5,
    };

    if (options.initialState) {
      this.setState(options.initialState, true);
    } else {
      this.stateTimer = this.rollDuration('clear');
    }
  }

  private nextRand(): number {
    let x = this.rngState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x >>> 0;
    return this.rngState / 4294967296;
  }

  private rollDuration(state: WeatherStateId): number {
    const prof = WEATHER_PROFILES[state];
    return prof.minDurationSec + this.nextRand() * (prof.maxDurationSec - prof.minDurationSec);
  }

  /**
   * Deterministic macro-region weather offset (`~768 m` synoptic climate cells) so north mountains,
   * west forest, south wetlands, and east desert can hold different conditions simultaneously
   * at O(1) cost (zero simulation arrays or per-cell ticks).
   */
  public sampleRegionalWeatherAt(
    worldX: number,
    worldZ: number,
    biome: BiomeId,
    out: RegionalWeatherSample = this.regionalScratch
  ): RegionalWeatherSample {
    const biomeDef = BIOME_DEFINITIONS[biome];
    const cellX = Math.floor(worldX / 768);
    const cellZ = Math.floor(worldZ / 768);
    const macroWave = Math.sin(this.simTimeSeconds * 0.0042 + cellX * 1.7 + cellZ * 2.3) * 0.5 + 0.5;
    const cellSeed = hash2D(cellX, cellZ, this.seed);
    const regionalPressure = clamp01(
      (macroWave * 0.55 + cellSeed * 0.45) * (0.45 + 0.55 * biomeDef.rainBias)
    );

    const baseRain = this.snapshot.rainIntensity;
    const localRain = clamp01(baseRain * (0.55 + 0.9 * regionalPressure) * (biome === 'desert' ? 0.25 : 1.0));
    const localCloud = clamp01(this.snapshot.cloudCover * 0.65 + regionalPressure * 0.35);
    const localStorm = clamp01(
      this.snapshot.stormIntensity * (biome === 'desert' ? 0.3 : 0.65 + 0.7 * regionalPressure)
    );

    let localState: WeatherStateId = 'clear';
    if (localStorm > 0.58 && localRain > 0.68) localState = 'thunderstorm';
    else if (localRain > 0.56) localState = 'heavy_rain';
    else if (localRain > 0.20) localState = 'rain';
    else if (localCloud > 0.46) localState = 'cloudy';

    out.state = localState;
    out.rainIntensity = localRain;
    out.cloudCover = localCloud;
    out.stormIntensity = localStorm;
    out.windSpeed = Math.max(
      0.35,
      this.snapshot.windSpeed * (0.82 + 0.36 * regionalPressure)
    );
    return out;
  }

  public getState(): WeatherStateId {
    return this.state;
  }

  public setState(state: WeatherStateId, instant = false): void {
    this.state = state;
    this.stateTimer = this.rollDuration(state);
    this.snapshot.targetState = state;
    this.snapshot.label = WEATHER_STATE_LABELS_PT[state];

    if (instant) {
      const prof = WEATHER_PROFILES[state];
      this.snapshot.state = state;
      this.snapshot.cloudCover = prof.cloudCover;
      this.snapshot.rainIntensity = prof.rainIntensity;
      this.snapshot.stormIntensity = prof.stormIntensity;
      this.snapshot.windSpeed = prof.windBase;
      this.snapshot.lightningProbability = prof.lightningProbability;
      this.snapshot.isRaining = prof.rainIntensity > 0.12;
      this.snapshot.isStorming = prof.stormIntensity > 0.48;
      if (state === 'thunderstorm') {
        this.snapshot.soilMoisture = 0.96;
        this.lightningCooldown = 2.0 + this.nextRand() * 3.5;
      } else if (state === 'heavy_rain') {
        this.snapshot.soilMoisture = Math.max(this.snapshot.soilMoisture, 0.78);
      } else if (state === 'rain') {
        this.snapshot.soilMoisture = Math.max(this.snapshot.soilMoisture, 0.52);
      } else if (state === 'clear') {
        this.snapshot.soilMoisture = 0.06;
        this.snapshot.lightningFlash = 0;
        this.pendingThunderTimer = -1;
      }
      this.snapshot.puddleLevel = this.snapshot.soilMoisture;
    }
  }

  public cycleState(): WeatherStateId {
    const idx = WEATHER_STATE_ORDER.indexOf(this.state);
    const next = WEATHER_STATE_ORDER[(idx + 1) % WEATHER_STATE_ORDER.length];
    this.setState(next, false);
    return next;
  }

  /**
   * Advances weather state machine, continuous transitions, wind gusts, soil moisture/puddles,
   * lightning flashes, and distance-delayed thunderclap timing.
   *
   * @param dt GameLoop delta seconds (clamped for stability, never mutates WorldClock).
   * @param biome Active regional biome for precipitation/evaporation bias.
   * @param worldX Optional player X coordinate for deterministic synoptic regional bias.
   * @param worldZ Optional player Z coordinate for deterministic synoptic regional bias.
   * @param dayFactor Optional sunlight factor `[0, 1]` accelerating post-rain evaporation.
   */
  public update(
    dt: number,
    biome: BiomeId = 'moonlit_plains',
    worldX = 0,
    worldZ = 0,
    dayFactor = 0.35
  ): WeatherSnapshot {
    const safeDt = !Number.isFinite(dt) || dt <= 0 ? 0 : Math.min(dt, 0.25);
    this.simTimeSeconds += safeDt;

    const biomeDef = BIOME_DEFINITIONS[biome];
    const cellX = Math.floor(worldX / 768);
    const cellZ = Math.floor(worldZ / 768);
    const cellHash = hash2D(cellX, cellZ, this.seed);
    const regionalBias = clamp01(0.32 + 0.38 * biomeDef.rainBias + 0.30 * cellHash);
    this.snapshot.regionalBias = regionalBias;

    // Deterministic weather state progression
    this.stateTimer -= safeDt;
    if (this.stateTimer <= 0) {
      this.advanceWeatherState(biomeDef.rainBias, cellHash);
    }

    const prof = WEATHER_PROFILES[this.state];
    const rainBiomeScale = biome === 'desert' ? 0.22 : 0.55 + 0.45 * biomeDef.rainBias;
    const stormBiomeScale = biome === 'desert' ? 0.28 : 1.0;

    const targetCloud = clamp01(prof.cloudCover * (0.78 + 0.22 * regionalBias));
    const targetRain = clamp01(prof.rainIntensity * rainBiomeScale);
    const targetStorm = clamp01(prof.stormIntensity * stormBiomeScale);
    const targetLightningProb = clamp01(prof.lightningProbability * stormBiomeScale);

    // Smooth interpolated transitions (~3–8s fade between states, never instant 1-frame snap)
    const blendRate = 1.0 - Math.exp(-safeDt * 0.32);
    this.snapshot.cloudCover = clamp01(
      this.snapshot.cloudCover + (targetCloud - this.snapshot.cloudCover) * blendRate
    );
    this.snapshot.rainIntensity = clamp01(
      this.snapshot.rainIntensity + (targetRain - this.snapshot.rainIntensity) * blendRate
    );
    this.snapshot.stormIntensity = clamp01(
      this.snapshot.stormIntensity + (targetStorm - this.snapshot.stormIntensity) * blendRate
    );
    this.snapshot.lightningProbability = clamp01(
      this.snapshot.lightningProbability +
        (targetLightningProb - this.snapshot.lightningProbability) * blendRate
    );

    // Slowly varying directional wind + storm gusts
    const windAngle = 0.68 + Math.sin(this.simTimeSeconds * 0.015) * 0.36;
    this.snapshot.windDirX = Math.cos(windAngle);
    this.snapshot.windDirZ = Math.sin(windAngle);
    const gustWave =
      Math.sin(this.simTimeSeconds * 0.72) * 0.65 +
      Math.sin(this.simTimeSeconds * 1.93 + 1.1) * 0.35;
    const gustStrength = clamp01(0.5 + 0.5 * gustWave) * prof.gustAmp;
    this.snapshot.windGust = gustStrength;
    const targetWind = prof.windBase * (1.0 + gustStrength);
    this.snapshot.windSpeed +=
      (targetWind - this.snapshot.windSpeed) * (1.0 - Math.exp(-safeDt * 0.75));
    this.snapshot.windSpeed = Math.max(0.25, Math.min(4.2, this.snapshot.windSpeed));

    // Soil moisture / persistent post-rain puddle accumulation & gradual evaporation
    const rainNow = this.snapshot.rainIntensity;
    if (rainNow > 0.12) {
      const accumRate = (0.042 + rainNow * 0.088) * safeDt;
      this.snapshot.soilMoisture = clamp01(this.snapshot.soilMoisture + accumRate);
    } else {
      const evapEnv =
        0.45 + clamp01(dayFactor) * 0.8 + (1.0 - biomeDef.rainBias) * 0.38;
      const drainRate = 0.0048 * Math.max(0.25, evapEnv) * safeDt;
      this.snapshot.soilMoisture = clamp01(this.snapshot.soilMoisture - drainRate);
    }
    this.snapshot.puddleLevel = this.snapshot.soilMoisture;

    // Controlled short lightning pulse + distance-delayed thunderclap
    this.snapshot.lightningTriggered = false;
    this.snapshot.thunderTriggered = false;

    if (this.snapshot.lightningFlash > 0.001) {
      // Fast exponential decay keeps lightning brief and prevents whiteout
      this.snapshot.lightningFlash = Math.max(
        0,
        this.snapshot.lightningFlash - safeDt * 4.6
      );
    }

    if (this.pendingThunderTimer >= 0) {
      this.pendingThunderTimer -= safeDt;
      if (this.pendingThunderTimer <= 0) {
        this.pendingThunderTimer = -1;
        this.snapshot.thunderTriggered = true;
      }
    }

    if (this.snapshot.lightningProbability > 0.25 && this.snapshot.stormIntensity > 0.42) {
      this.lightningCooldown -= safeDt * (0.6 + this.snapshot.lightningProbability * 0.65);
      if (this.lightningCooldown <= 0) {
        this.snapshot.lightningFlash = clamp01(0.72 + this.nextRand() * 0.28);
        this.snapshot.lightningTriggered = true;
        // Distance-derived realistic thunder delay (0.45 s close .. 3.1 s distant)
        const delay = 0.45 + this.nextRand() * 2.65;
        this.lastThunderDelay = delay;
        this.pendingThunderTimer = delay;
        this.snapshot.thunderDelaySeconds = delay;
        this.lightningCooldown = 6.0 + this.nextRand() * 11.0;
      }
    } else {
      this.snapshot.thunderDelaySeconds = this.lastThunderDelay;
    }

    // Derive smoothed reported state label so UI reflects transition accurately
    this.snapshot.isRaining = this.snapshot.rainIntensity > 0.12;
    this.snapshot.isStorming = this.snapshot.stormIntensity > 0.48;
    if (this.snapshot.stormIntensity > 0.62 && this.snapshot.rainIntensity > 0.72) {
      this.snapshot.state = 'thunderstorm';
    } else if (this.snapshot.rainIntensity > 0.56) {
      this.snapshot.state = 'heavy_rain';
    } else if (this.snapshot.rainIntensity > 0.16) {
      this.snapshot.state = 'rain';
    } else if (this.snapshot.cloudCover > 0.44) {
      this.snapshot.state = 'cloudy';
    } else {
      this.snapshot.state = 'clear';
    }
    this.snapshot.label = WEATHER_STATE_LABELS_PT[this.snapshot.state];
    return this.snapshot;
  }

  private advanceWeatherState(rainBias: number, cellHash: number): void {
    const r = this.nextRand();
    const wetChance = clamp01(rainBias * (0.8 + 0.4 * cellHash));

    switch (this.state) {
      case 'clear':
        if (r < clamp01(0.46 * wetChance)) this.setState('cloudy', false);
        else this.setState('clear', false);
        break;
      case 'cloudy':
        if (r < clamp01(0.54 * wetChance)) this.setState('rain', false);
        else if (r < clamp01(0.68 * wetChance)) this.setState('heavy_rain', false);
        else this.setState('clear', false);
        break;
      case 'rain':
        if (r < clamp01(0.48 * wetChance)) this.setState('heavy_rain', false);
        else if (r < 0.76) this.setState('cloudy', false);
        else this.setState('clear', false);
        break;
      case 'heavy_rain':
        if (r < clamp01(0.46 * wetChance)) this.setState('thunderstorm', false);
        else if (r < 0.85) this.setState('rain', false);
        else this.setState('cloudy', false);
        break;
      case 'thunderstorm':
        if (r < 0.72) this.setState('heavy_rain', false);
        else this.setState('rain', false);
        break;
    }
  }

  public exportState(): WeatherSystemExportState {
    return {
      state: this.state,
      stateTimer: this.stateTimer,
      simTimeSeconds: this.simTimeSeconds,
      rngState: this.rngState,
      cloudCover: this.snapshot.cloudCover,
      rainIntensity: this.snapshot.rainIntensity,
      stormIntensity: this.snapshot.stormIntensity,
      soilMoisture: this.snapshot.soilMoisture,
      windSpeed: this.snapshot.windSpeed,
      lightningCooldown: this.lightningCooldown,
      pendingThunderTimer: this.pendingThunderTimer,
    };
  }

  public importState(saved: Partial<WeatherSystemExportState>): void {
    if (saved.state && WEATHER_STATE_ORDER.includes(saved.state)) {
      this.state = saved.state;
      this.snapshot.targetState = saved.state;
    }
    if (typeof saved.stateTimer === 'number' && Number.isFinite(saved.stateTimer)) {
      this.stateTimer = Math.max(1, saved.stateTimer);
    }
    if (typeof saved.simTimeSeconds === 'number' && Number.isFinite(saved.simTimeSeconds)) {
      this.simTimeSeconds = Math.max(0, saved.simTimeSeconds);
    }
    if (typeof saved.rngState === 'number' && Number.isFinite(saved.rngState)) {
      this.rngState = (saved.rngState >>> 0) || 1;
    }
    if (typeof saved.cloudCover === 'number') this.snapshot.cloudCover = clamp01(saved.cloudCover);
    if (typeof saved.rainIntensity === 'number') this.snapshot.rainIntensity = clamp01(saved.rainIntensity);
    if (typeof saved.stormIntensity === 'number') this.snapshot.stormIntensity = clamp01(saved.stormIntensity);
    if (typeof saved.soilMoisture === 'number') {
      this.snapshot.soilMoisture = clamp01(saved.soilMoisture);
      this.snapshot.puddleLevel = this.snapshot.soilMoisture;
    }
    if (typeof saved.windSpeed === 'number') {
      this.snapshot.windSpeed = Math.max(0.25, Math.min(4.2, saved.windSpeed));
    }
    if (typeof saved.lightningCooldown === 'number') {
      this.lightningCooldown = Math.max(0.5, saved.lightningCooldown);
    }
    if (typeof saved.pendingThunderTimer === 'number') {
      this.pendingThunderTimer = saved.pendingThunderTimer;
    }

    const prof = WEATHER_PROFILES[this.state];
    this.snapshot.lightningProbability = prof.lightningProbability;
    this.snapshot.isRaining = this.snapshot.rainIntensity > 0.12;
    this.snapshot.isStorming = this.snapshot.stormIntensity > 0.48;
    if (this.snapshot.stormIntensity > 0.62 && this.snapshot.rainIntensity > 0.72) {
      this.snapshot.state = 'thunderstorm';
    } else if (this.snapshot.rainIntensity > 0.56) {
      this.snapshot.state = 'heavy_rain';
    } else if (this.snapshot.rainIntensity > 0.16) {
      this.snapshot.state = 'rain';
    } else if (this.snapshot.cloudCover > 0.44) {
      this.snapshot.state = 'cloudy';
    } else {
      this.snapshot.state = 'clear';
    }
    this.snapshot.label = WEATHER_STATE_LABELS_PT[this.snapshot.state];
  }
}
