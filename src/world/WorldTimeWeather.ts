import * as THREE from 'three';
import { BIOME_DEFINITIONS, BiomeId } from './BiomeSystem';
import { REALTIME_DAY_NIGHT_PERIOD_SECONDS, WORLD_CYCLE_DEFAULTS } from '../core/GameConfig';
import { DayNightController } from './DayNightController';
import { WEATHER_STATE_LABELS_PT, WeatherStateId, WeatherSystem } from './WeatherSystem';
import { WorldClock } from './WorldClock';

export type WeatherState = 'clear' | 'overcast' | 'drizzle' | 'rain' | 'storm' | 'clearing';

export const WEATHER_LABELS_PT: Readonly<Record<WeatherState, string>> = {
  clear: 'CÉU LIMPO',
  overcast: 'NUBLADO',
  drizzle: 'GAROA',
  rain: 'CHUVA',
  storm: 'TEMPESTADE',
  clearing: 'ESTIANDO',
};

export interface WorldTimeWeatherSnapshot {
  hour24: number;
  clockLabel: string;
  timeScale: number;
  dayFactor: number;
  twilightFactor: number;
  nightFactor: number;
  starsVisibility: number;
  artificialLightFactor: number;
  sunDir: THREE.Vector3;
  moonDir: THREE.Vector3;
  sunElevation: number;
  weather: WeatherState;
  weatherLabel: string;
  cloudCover: number;
  rainIntensity: number;
  stormIntensity: number;
  puddleLevel: number;
  lightningFlash: number;
  thunderTriggered: boolean;
  windDirX: number;
  windDirZ: number;
  windSpeed: number;
  dirLightDir: THREE.Vector3;
  dirLightColor: THREE.Color;
  dirLightIntensity: number;
  hemiSkyColor: THREE.Color;
  hemiGroundColor: THREE.Color;
  hemiIntensity: number;
  fogColor: THREE.Color;
  fogDensity: number;
  skyTopColor: THREE.Color;
  skyHorizonColor: THREE.Color;
}

function legacyToWeatherId(state: WeatherState): WeatherStateId {
  switch (state) {
    case 'clear':
      return 'clear';
    case 'overcast':
      return 'cloudy';
    case 'drizzle':
      return 'rain';
    case 'rain':
      return 'heavy_rain';
    case 'storm':
      return 'thunderstorm';
    case 'clearing':
      return 'cloudy';
  }
}

function weatherIdToLegacy(id: WeatherStateId): WeatherState {
  switch (id) {
    case 'clear':
      return 'clear';
    case 'cloudy':
      return 'overcast';
    case 'rain':
      return 'drizzle';
    case 'heavy_rain':
      return 'rain';
    case 'thunderstorm':
      return 'storm';
  }
}

/**
 * Backward-compatible façade wrapping the authoritative Module 5 triad:
 * `WorldClock` + `DayNightController` + `WeatherSystem` (zero duplicate clocks).
 */
export class WorldTimeWeatherController {
  public readonly periodSeconds: number;
  public readonly clock: WorldClock;
  public readonly dayNight: DayNightController;
  public readonly weatherSystem: WeatherSystem;
  public readonly snapshot: WorldTimeWeatherSnapshot;

  constructor(options?: {
    periodSeconds?: number;
    initialHour?: number;
    timeScale?: number;
    initialWeather?: WeatherState;
    seed?: number;
  }) {
    const period = Math.max(60, options?.periodSeconds ?? REALTIME_DAY_NIGHT_PERIOD_SECONDS);
    this.periodSeconds = period;

    this.clock = new WorldClock({
      cycleDurationSeconds: period,
      initialHour: options?.initialHour ?? WORLD_CYCLE_DEFAULTS.initialHour,
      timeScale: options?.timeScale ?? WORLD_CYCLE_DEFAULTS.defaultTimeScale,
    });
    this.dayNight = new DayNightController();
    this.weatherSystem = new WeatherSystem({
      seed: options?.seed ?? 7713,
      initialState: options?.initialWeather ? legacyToWeatherId(options.initialWeather) : 'clear',
      initialMoisture: options?.initialWeather === 'storm' ? 0.96 : 0.24,
    });

    const dn = this.dayNight.update(this.clock.getPhase(), {
      cloudCover: this.weatherSystem.snapshot.cloudCover,
      rainIntensity: this.weatherSystem.snapshot.rainIntensity,
      stormIntensity: this.weatherSystem.snapshot.stormIntensity,
      lightningFlash: this.weatherSystem.snapshot.lightningFlash,
      fogBias: BIOME_DEFINITIONS.moonlit_plains.fogBias,
    });
    const ws = this.weatherSystem.snapshot;
    const legacyState = options?.initialWeather ?? weatherIdToLegacy(ws.state);

    this.snapshot = {
      hour24: dn.hour24,
      clockLabel: dn.clockLabel,
      timeScale: this.clock.getTimeScale(),
      dayFactor: dn.dayFactor,
      twilightFactor: dn.twilightFactor,
      nightFactor: dn.nightFactor,
      starsVisibility: dn.starsVisibility,
      artificialLightFactor: dn.artificialLightFactor,
      sunDir: dn.sunDir,
      moonDir: dn.moonDir,
      sunElevation: dn.sunElevation,
      weather: legacyState,
      weatherLabel: WEATHER_LABELS_PT[legacyState] ?? WEATHER_STATE_LABELS_PT[ws.state],
      cloudCover: ws.cloudCover,
      rainIntensity: ws.rainIntensity,
      stormIntensity: ws.stormIntensity,
      puddleLevel: ws.puddleLevel,
      lightningFlash: ws.lightningFlash,
      thunderTriggered: ws.thunderTriggered,
      windDirX: ws.windDirX,
      windDirZ: ws.windDirZ,
      windSpeed: ws.windSpeed,
      dirLightDir: dn.dirLightDir,
      dirLightColor: dn.dirLightColor,
      dirLightIntensity: dn.dirLightIntensity,
      hemiSkyColor: dn.hemiSkyColor,
      hemiGroundColor: dn.hemiGroundColor,
      hemiIntensity: dn.hemiIntensity,
      fogColor: dn.fogColor,
      fogDensity: dn.fogDensity,
      skyTopColor: dn.skyTopColor,
      skyHorizonColor: dn.skyHorizonColor,
    };
  }

  public setHour(hour24: number): void {
    this.clock.setHour(hour24);
    this.syncSnapshot('moonlit_plains');
  }

  public setTimeScale(scale: number): void {
    this.clock.setTimeScale(scale);
    this.snapshot.timeScale = this.clock.getTimeScale();
  }

  public getTimeScale(): number {
    return this.clock.getTimeScale();
  }

  public setWeatherState(state: WeatherState, instant = false): void {
    this.weatherSystem.setState(legacyToWeatherId(state), instant);
    this.syncSnapshot('moonlit_plains');
    if (instant) {
      this.snapshot.weather = state;
      this.snapshot.weatherLabel = WEATHER_LABELS_PT[state];
    }
  }

  public cycleWeatherState(): WeatherState {
    const next = this.weatherSystem.cycleState();
    const mapped = weatherIdToLegacy(next);
    this.syncSnapshot('moonlit_plains');
    return mapped;
  }

  public update(dt: number, biome: BiomeId = 'moonlit_plains'): WorldTimeWeatherSnapshot {
    const safeDt = Math.max(0, Math.min(dt, 0.25));
    this.clock.advance(safeDt);
    this.weatherSystem.update(safeDt, biome, 0, 0, this.dayNight.state.dayFactor);
    this.syncSnapshot(biome);
    return this.snapshot;
  }

  private syncSnapshot(biome: BiomeId): void {
    const ws = this.weatherSystem.snapshot;
    const dn = this.dayNight.update(this.clock.getPhase(), {
      cloudCover: ws.cloudCover,
      rainIntensity: ws.rainIntensity,
      stormIntensity: ws.stormIntensity,
      lightningFlash: ws.lightningFlash,
      fogBias: BIOME_DEFINITIONS[biome].fogBias,
    });
    const snap = this.snapshot;
    snap.hour24 = dn.hour24;
    snap.clockLabel = dn.clockLabel;
    snap.timeScale = this.clock.getTimeScale();
    snap.dayFactor = dn.dayFactor;
    snap.twilightFactor = dn.twilightFactor;
    snap.nightFactor = dn.nightFactor;
    snap.starsVisibility = dn.starsVisibility;
    snap.artificialLightFactor = dn.artificialLightFactor;
    snap.sunElevation = dn.sunElevation;
    snap.weather = weatherIdToLegacy(ws.state);
    snap.weatherLabel = WEATHER_LABELS_PT[snap.weather];
    snap.cloudCover = ws.cloudCover;
    snap.rainIntensity = ws.rainIntensity;
    snap.stormIntensity = ws.stormIntensity;
    snap.puddleLevel = ws.puddleLevel;
    snap.lightningFlash = ws.lightningFlash;
    snap.thunderTriggered = ws.thunderTriggered;
    snap.windDirX = ws.windDirX;
    snap.windDirZ = ws.windDirZ;
    snap.windSpeed = ws.windSpeed;
    snap.dirLightIntensity = dn.dirLightIntensity;
    snap.hemiIntensity = dn.hemiIntensity;
    snap.fogDensity = dn.fogDensity;
  }
}
