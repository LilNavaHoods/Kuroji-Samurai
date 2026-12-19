import * as THREE from 'three';
import { formatPhaseClockLabel } from './WorldClock';

export interface DayNightControllerOptions {
  /** Phase offset (radians) for the Moon relative to opposite of Sun (0 = exact opposition, π behind Sun). */
  moonPhaseLagRadians?: number;
  /** Tilt of the solar/lunar orbital arc across the world Z axis. */
  orbitTiltZ?: number;
}

export interface DayNightWeatherModulation {
  cloudCover: number;
  rainIntensity: number;
  stormIntensity: number;
  lightningFlash: number;
  fogBias?: number;
}

export interface DayNightState {
  /** Input normalized phase `[0, 1)`: 0.00 sunrise, 0.25 noon, 0.50 sunset, 0.75 midnight. */
  phase: number;
  hour24: number;
  clockLabel: string;
  isDaytime: boolean;

  /** Sun direction (ground -> sun, unit vector) & elevation in `[-1, 1]`. */
  sunDir: THREE.Vector3;
  sunElevation: number;
  sunIntensity: number;
  sunColor: THREE.Color;

  /** Moon direction (ground -> moon, unit vector) & elevation in `[-1, 1]`. */
  moonDir: THREE.Vector3;
  moonElevation: number;
  moonIntensity: number;
  moonColor: THREE.Color;

  /** Smooth envelope curves in `[0, 1]`. */
  dayFactor: number;
  dawnFactor: number;
  duskFactor: number;
  twilightFactor: number;
  nightFactor: number;
  starsVisibility: number;
  moonVisibility: number;
  /** Scales city windows, neon signs, streetlamps & village lanterns cleanly `[0..1]`. */
  artificialLightFactor: number;

  /** Single synchronized primary directional light (Sun during day, Moon at night — never contradictory). */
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

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smooth(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function wrapUnit(v: number): number {
  const m = v % 1;
  return m < 0 ? m + 1 : m;
}

// Calibrated Kuroji ASCII-safe palettes: high silhouette readability, rich sunset warmth, crisp lunar night
const COL_SUN_NOON = new THREE.Color(0xfff1d6);
const COL_SUN_LOW = new THREE.Color(0xff9c63);
const COL_MOON = new THREE.Color(0x74b3e0);
const COL_STORM_DIR = new THREE.Color(0x526b84);

const COL_DAY_SKY = new THREE.Color(0x4b7fa8);
const COL_DAWN_SKY = new THREE.Color(0x7a4e5e);
const COL_DUSK_SKY = new THREE.Color(0x754558);
const COL_NIGHT_SKY = new THREE.Color(0x1f3d56);
const COL_STORM_SKY = new THREE.Color(0x142230);

const COL_DAY_GND = new THREE.Color(0x1d2b22);
const COL_NIGHT_GND = new THREE.Color(0x0b0e13);

const COL_DAY_FOG = new THREE.Color(0x1b3040);
const COL_DAWN_FOG = new THREE.Color(0x261a24);
const COL_DUSK_FOG = new THREE.Color(0x241622);
const COL_NIGHT_FOG = new THREE.Color(0x060e18);
const COL_STORM_FOG = new THREE.Color(0x09131d);

const COL_SKY_TOP_DAY = new THREE.Color(0x2866a8);
const COL_SKY_TOP_NIGHT = new THREE.Color(0x040914);
const COL_SKY_HORIZ_DAY = new THREE.Color(0x88b4cc);
const COL_SKY_HORIZ_DAWN = new THREE.Color(0xd27a52);
const COL_SKY_HORIZ_DUSK = new THREE.Color(0xc85f4a);
const COL_SKY_HORIZ_NIGHT = new THREE.Color(0x0d1b2c);
const COL_LIGHTNING = new THREE.Color(0xdcf0ff);

/**
 * Converts a normalized `WorldClock` phase `[0, 1)` into smooth astronomical positions,
 * single synchronized directional Sun/Moon light parameters, hemisphere fill, fog, sky,
 * star/moon visibility, and artificial city/village light factor (zero GC).
 */
export class DayNightController {
  private readonly moonPhaseLagRadians: number;
  private readonly orbitTiltZ: number;
  private readonly sunLightDirScratch = new THREE.Vector3();
  private readonly moonLightDirScratch = new THREE.Vector3();
  private readonly blendedColorScratch = new THREE.Color();

  public readonly state: DayNightState;

  constructor(options: DayNightControllerOptions = {}) {
    this.moonPhaseLagRadians = options.moonPhaseLagRadians ?? 0;
    this.orbitTiltZ = options.orbitTiltZ ?? -0.52;

    this.state = {
      phase: 0,
      hour24: 6,
      clockLabel: '06:00',
      isDaytime: true,
      sunDir: new THREE.Vector3(0.78, 0.0, -0.52).normalize(),
      sunElevation: 0,
      sunIntensity: 0.9,
      sunColor: COL_SUN_LOW.clone(),
      moonDir: new THREE.Vector3(-0.78, 0.12, 0.42).normalize(),
      moonElevation: 0,
      moonIntensity: 0.5,
      moonColor: COL_MOON.clone(),
      dayFactor: 0.5,
      dawnFactor: 0.5,
      duskFactor: 0,
      twilightFactor: 0.5,
      nightFactor: 0.5,
      starsVisibility: 0.25,
      moonVisibility: 0.5,
      artificialLightFactor: 0.5,
      dirLightDir: new THREE.Vector3(0.78, 0.3, -0.52).normalize(),
      dirLightColor: COL_SUN_LOW.clone(),
      dirLightIntensity: 1.0,
      hemiSkyColor: COL_DAWN_SKY.clone(),
      hemiGroundColor: COL_NIGHT_GND.clone(),
      hemiIntensity: 0.6,
      fogColor: COL_DAWN_FOG.clone(),
      fogDensity: 0.016,
      skyTopColor: COL_SKY_TOP_NIGHT.clone(),
      skyHorizonColor: COL_SKY_HORIZ_DAWN.clone(),
    };

    this.update(0);
  }

  /**
   * Computes astronomical & atmospheric lighting purely from `phase` (`[0, 1)`) and optional
   * continuous weather modulation (`cloudCover`, `rainIntensity`, `stormIntensity`, `lightningFlash`).
   * Reuses all `THREE.Vector3` and `THREE.Color` instances (zero GC).
   */
  public update(phase: number, weather?: DayNightWeatherModulation): DayNightState {
    const p = wrapUnit(Number.isFinite(phase) ? phase : 0);
    const s = this.state;

    const cloudCover = clamp01(weather?.cloudCover ?? 0);
    const rainIntensity = clamp01(weather?.rainIntensity ?? 0);
    const stormIntensity = clamp01(weather?.stormIntensity ?? 0);
    // Controlled short lightning pulse clamp so exposure never blows out permanently white
    const lightningFlash = Math.max(0, Math.min(1.0, weather?.lightningFlash ?? 0));
    const fogBias = weather?.fogBias ?? 1.0;

    s.phase = p;
    s.hour24 = ((p * 24 + 6) % 24 + 24) % 24;
    s.clockLabel = formatPhaseClockLabel(p);
    s.isDaytime = p >= 0.0 && p < 0.5;

    // Sun orbital arc: phase 0.00 = sunrise (elev 0), 0.25 = noon (+1), 0.50 = sunset (0), 0.75 = nadir (-1)
    const solarAngle = p * Math.PI * 2.0;
    const sunElev = Math.sin(solarAngle);
    const sunAzX = Math.cos(solarAngle) * 0.82;
    const sunAzZ = this.orbitTiltZ;
    s.sunElevation = sunElev;
    s.sunDir.set(sunAzX, sunElev, sunAzZ).normalize();

    // Moon follows coherent opposite orbit (+ optional configured lag), elevated cleanly across night
    const lunarAngle = solarAngle + Math.PI + this.moonPhaseLagRadians;
    const moonElev = Math.sin(lunarAngle);
    const moonAzX = Math.cos(lunarAngle) * 0.80;
    const moonAzZ = -this.orbitTiltZ * 0.84;
    s.moonElevation = moonElev;
    s.moonDir.set(moonAzX, moonElev, moonAzZ).normalize();

    // Smooth continuous dawn / day / dusk / night curves (zero step discontinuities!)
    const dayFactor = smooth(-0.16, 0.42, sunElev);
    const nightFactor = 1.0 - dayFactor;
    const rawTwilight = Math.exp(-Math.pow((sunElev - 0.02) / 0.19, 2));
    const dawnWeight = Math.max(0, Math.cos(solarAngle)); // peaks around sunrise (p = 0.0)
    const duskWeight = Math.max(0, -Math.cos(solarAngle)); // peaks around sunset (p = 0.5)
    const dawnFactor = rawTwilight * dawnWeight * dawnWeight;
    const duskFactor = rawTwilight * duskWeight * duskWeight;

    s.dayFactor = dayFactor;
    s.nightFactor = nightFactor;
    s.dawnFactor = dawnFactor;
    s.duskFactor = duskFactor;
    s.twilightFactor = rawTwilight;

    // Sun & Moon visibility/intensity for lighting & water reflections
    const sunVis = smooth(-0.08, 0.22, sunElev);
    const moonVis = smooth(-0.08, 0.20, moonElev) * (1.0 - dayFactor * 0.85);
    s.sunIntensity = sunVis * (1.38 - cloudCover * 0.34);
    s.sunColor.copy(COL_SUN_LOW).lerp(COL_SUN_NOON, smooth(0.02, 0.48, sunElev));

    s.moonVisibility = clamp01(moonVis * (1.0 - cloudCover * 0.65));
    s.moonIntensity = (0.28 + 0.68 * moonVis) * (1.0 - cloudCover * 0.22);
    s.moonColor.copy(COL_MOON);

    s.starsVisibility = clamp01(nightFactor * (1.0 - cloudCover * 0.78));

    // City windows, neon signs, streetlamps & village lanterns ramp up smoothly at dusk/night/storm
    s.artificialLightFactor = clamp01(
      Math.max(nightFactor * 1.08, rawTwilight * 0.82, stormIntensity * 0.76)
    );

    // Single synchronized primary directional light vector (unit-length overhead arc — zero normalize whip!)
    this.sunLightDirScratch.set(s.sunDir.x, Math.max(0.30, s.sunDir.y), s.sunDir.z).normalize();
    this.moonLightDirScratch.set(s.moonDir.x, Math.max(0.34, s.moonDir.y), s.moonDir.z).normalize();
    const sunDominance = dayFactor;
    s.dirLightDir
      .copy(this.moonLightDirScratch)
      .lerp(this.sunLightDirScratch, sunDominance);
    s.dirLightDir.y += Math.sin(sunDominance * Math.PI) * 0.34;
    s.dirLightDir.normalize();

    // Primary directional light color & intensity (calibrated for legible ASCII glyphs)
    s.dirLightColor
      .copy(COL_MOON)
      .lerp(s.sunColor, sunDominance)
      .lerp(COL_STORM_DIR, cloudCover * 0.45);

    const baseDirIntensity =
      0.92 + dayFactor * 0.48 - cloudCover * 0.24 - stormIntensity * 0.08;
    // Controlled short lightning pulse (+0.85 max boost instead of blinding white wash)
    s.dirLightIntensity = Math.max(0.35, baseDirIntensity + lightningFlash * 0.88);
    if (lightningFlash > 0.005) {
      s.dirLightColor.lerp(COL_LIGHTNING, clamp01(lightningFlash * 0.58));
    }

    // Hemisphere fill (warm sunrise/sunset tint, cool moonlit night, deep overcast slate)
    this.blendedColorScratch.copy(COL_DAWN_SKY).lerp(COL_DUSK_SKY, duskFactor > dawnFactor ? 1 : 0);
    s.hemiSkyColor
      .copy(COL_NIGHT_SKY)
      .lerp(COL_DAY_SKY, dayFactor)
      .lerp(this.blendedColorScratch, rawTwilight * 0.55)
      .lerp(COL_STORM_SKY, cloudCover * 0.50);
    s.hemiGroundColor.copy(COL_NIGHT_GND).lerp(COL_DAY_GND, dayFactor * 0.78);
    s.hemiIntensity = Math.max(
      0.32,
      0.54 + dayFactor * 0.28 - stormIntensity * 0.12 + lightningFlash * 0.30
    );

    // Horizon-matched fog color & density
    s.fogColor
      .copy(COL_NIGHT_FOG)
      .lerp(COL_DAY_FOG, dayFactor * 0.86)
      .lerp(COL_DAWN_FOG, dawnFactor * 0.62)
      .lerp(COL_DUSK_FOG, duskFactor * 0.62)
      .lerp(COL_STORM_FOG, cloudCover * 0.52);
    if (lightningFlash > 0.005) {
      s.fogColor.lerp(COL_LIGHTNING, clamp01(lightningFlash * 0.26));
    }

    const baseFog =
      0.015 + nightFactor * 0.0026 + rainIntensity * 0.0052 + stormIntensity * 0.0038;
    // Cap worst-case fog density so the hero silhouette remains crisp during night storms
    s.fogDensity = Math.min(0.0225, baseFog * Math.max(0.5, fogBias));

    // Sky reflection colors consumed by ReflectiveWater, chunk water, and PuddleSystem
    s.skyTopColor
      .copy(COL_SKY_TOP_NIGHT)
      .lerp(COL_SKY_TOP_DAY, dayFactor)
      .lerp(COL_STORM_SKY, cloudCover * 0.48);
    s.skyHorizonColor
      .copy(COL_SKY_HORIZ_NIGHT)
      .lerp(COL_SKY_HORIZ_DAY, dayFactor)
      .lerp(COL_SKY_HORIZ_DAWN, dawnFactor * 0.74)
      .lerp(COL_SKY_HORIZ_DUSK, duskFactor * 0.78)
      .lerp(COL_STORM_FOG, cloudCover * 0.42);
    if (lightningFlash > 0.005) {
      s.skyHorizonColor.lerp(COL_LIGHTNING, clamp01(lightningFlash * 0.22));
    }

    return s;
  }
}
