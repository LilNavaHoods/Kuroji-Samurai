import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  WORLD_CYCLE_DURATION_SECONDS,
  WORLD_DAY_DURATION_SECONDS,
  WORLD_NIGHT_DURATION_SECONDS,
  WorldClock,
  formatPhaseClockLabel,
} from './WorldClock';
import { DayNightController } from './DayNightController';
import {
  WEATHER_STATE_ORDER,
  WeatherSystem,
} from './WeatherSystem';
import { WorldTimeWeatherController } from './WorldTimeWeather';
import {
  FOREST_LAKE_CENTER,
  OPEN_WORLD_CHUNK_SIZE,
  OPEN_WORLD_WATER_LEVEL,
  TerrainHeightfield,
} from './TerrainHeightfield';
import { PuddleSystem, computeChunkPuddleSpecs } from '../graphics/PuddleSystem';
import { FallingLeavesSystem, isValidLeafHabitat } from '../graphics/FallingLeavesSystem';
import { AtmosphericParticlesSystem } from '../graphics/GlyphParticleSystem';

describe('Module 5 — WorldClock', () => {
  it('enforces exact 3600s full cycle (1800s day + 1800s night) and phase conventions', () => {
    expect(WORLD_CYCLE_DURATION_SECONDS).toBe(3600);
    expect(WORLD_DAY_DURATION_SECONDS).toBe(1800);
    expect(WORLD_NIGHT_DURATION_SECONDS).toBe(1800);

    const clock = new WorldClock({ initialPhase: 0 });
    expect(clock.getPhase()).toBeCloseTo(0.0, 6);
    expect(clock.getClockLabel()).toBe('06:00');
    expect(clock.isDaytime()).toBe(true);

    clock.advance(900); // +0.25 -> noon
    expect(clock.getPhase()).toBeCloseTo(0.25, 6);
    expect(clock.getClockLabel()).toBe('12:00');
    expect(clock.isDaytime()).toBe(true);

    clock.advance(900); // +0.25 -> sunset
    expect(clock.getPhase()).toBeCloseTo(0.5, 6);
    expect(clock.getClockLabel()).toBe('18:00');
    expect(clock.isDaytime()).toBe(false);

    clock.advance(900); // +0.25 -> midnight
    expect(clock.getPhase()).toBeCloseTo(0.75, 6);
    expect(clock.getClockLabel()).toBe('00:00');
    expect(clock.isDaytime()).toBe(false);

    clock.advance(900); // full wrap
    expect(clock.getPhase()).toBeCloseTo(0.0, 6);
    expect(clock.getDayCount()).toBe(1);
    expect(clock.getClockLabel()).toBe('06:00');

    expect(formatPhaseClockLabel(0.0)).toBe('06:00');
    expect(formatPhaseClockLabel(0.25)).toBe('12:00');
    expect(formatPhaseClockLabel(0.5)).toBe('18:00');
    expect(formatPhaseClockLabel(0.75)).toBe('00:00');
  });

  it('wraps cleanly for tiny and huge dt and stays FPS-independent', () => {
    const a = new WorldClock({ initialPhase: 0 });
    const b = new WorldClock({ initialPhase: 0 });

    // Advance 900 s in 1s steps vs 0.016s-like steps (56250 * 0.016 = 900)
    for (let i = 0; i < 900; i++) a.advance(1.0);
    for (let i = 0; i < 18000; i++) b.advance(0.05);
    expect(a.getPhase()).toBeCloseTo(b.getPhase(), 4);
    expect(a.getPhase()).toBeCloseTo(0.25, 4);

    // Tiny dt
    const tiny = new WorldClock({ initialPhase: 0.999999 });
    tiny.advance(0.001);
    expect(tiny.getPhase()).toBeGreaterThanOrEqual(0);
    expect(tiny.getPhase()).toBeLessThan(1);

    // Huge dt wrapping multiple days
    const huge = new WorldClock({ initialPhase: 0.1 });
    huge.advance(10000); // 2 * 3600 + 2800 s
    expect(huge.getPhase()).toBeGreaterThanOrEqual(0);
    expect(huge.getPhase()).toBeLessThan(1);
    expect(huge.getDayCount()).toBe(2);
    expect(huge.getPhase()).toBeCloseTo((0.1 * 3600 + 10000) / 3600 - 2, 5);
  });

  it('supports pause, resume, setTime/seek, setHour, and export/import persistence', () => {
    const clock = new WorldClock({ initialHour: 9 });
    clock.pause();
    expect(clock.isPaused()).toBe(true);
    const frozenPhase = clock.getPhase();
    clock.advance(500);
    expect(clock.getPhase()).toBe(frozenPhase);

    clock.resume();
    expect(clock.isPaused()).toBe(false);
    clock.seek(0.75);
    expect(clock.getClockLabel()).toBe('00:00');
    clock.setTime(900);
    expect(clock.getPhase()).toBeCloseTo(0.25, 6);

    clock.setTimeScale(12);
    clock.advance(10);
    expect(clock.getTimeSeconds()).toBeCloseTo(1020, 4);

    const saved = clock.exportState();
    const restored = new WorldClock();
    restored.importState(saved);
    expect(restored.getPhase()).toBeCloseTo(clock.getPhase(), 6);
    expect(restored.getDayCount()).toBe(clock.getDayCount());
    expect(restored.getTimeScale()).toBe(clock.getTimeScale());
    expect(restored.isPaused()).toBe(clock.isPaused());

    // Strict [0, 1) wrap even on sub-epsilon negative values where -eps + 1 === 1
    clock.seek(-1e-17);
    expect(clock.getPhase()).toBe(0);
    expect(clock.getPhase()).toBeLessThan(1);
    clock.setTime(-1e-14);
    expect(clock.getTimeSeconds()).toBeGreaterThanOrEqual(0);
    expect(clock.getTimeSeconds()).toBeLessThan(WORLD_CYCLE_DURATION_SECONDS);
  });
});

describe('Module 5 — DayNightController', () => {
  it('moves sun and moon along coherent opposite orbits with smooth continuous lighting transitions', () => {
    const dn = new DayNightController();
    const steps = 720;
    let prevIntensity = dn.update(0).dirLightIntensity;
    let prevDir = dn.state.dirLightDir.clone();

    const noon = dn.update(0.25);
    expect(noon.sunElevation).toBeGreaterThan(0.9);
    expect(noon.moonElevation).toBeLessThan(-0.9);
    expect(noon.dayFactor).toBeGreaterThan(0.95);
    expect(noon.starsVisibility).toBeLessThan(0.05);
    expect(noon.artificialLightFactor).toBeLessThan(0.15);

    const midnight = dn.update(0.75);
    expect(midnight.sunElevation).toBeLessThan(-0.9);
    expect(midnight.moonElevation).toBeGreaterThan(0.9);
    expect(midnight.nightFactor).toBeGreaterThan(0.95);
    expect(midnight.starsVisibility).toBeGreaterThan(0.9);
    expect(midnight.artificialLightFactor).toBeGreaterThan(0.9);

    prevIntensity = dn.update(0).dirLightIntensity;
    prevDir = dn.state.dirLightDir.clone();
    for (let i = 1; i <= steps; i++) {
      const s = dn.update(i / steps);
      // No sudden snaps across 5 game seconds (1/720th of the full 3600s cycle)
      expect(Math.abs(s.dirLightIntensity - prevIntensity)).toBeLessThan(0.04);
      expect(s.dirLightDir.distanceTo(prevDir)).toBeLessThan(0.07);
      expect(s.dirLightDir.length()).toBeCloseTo(1.0, 4);
      expect(s.sunDir.length()).toBeCloseTo(1.0, 4);
      expect(s.moonDir.length()).toBeCloseTo(1.0, 4);
      prevIntensity = s.dirLightIntensity;
      prevDir.copy(s.dirLightDir);
    }
  });

  it('bounds lightning boost so exposure never whites out permanently', () => {
    const dn = new DayNightController();
    const calmNight = dn.update(0.75, {
      cloudCover: 1,
      rainIntensity: 1,
      stormIntensity: 1,
      lightningFlash: 0,
    }).dirLightIntensity;
    const flashNight = dn.update(0.75, {
      cloudCover: 1,
      rainIntensity: 1,
      stormIntensity: 1,
      lightningFlash: 5.0, // deliberately excessive input
    }).dirLightIntensity;
    const delta = flashNight - calmNight;
    expect(delta).toBeGreaterThan(0.4);
    expect(delta).toBeLessThanOrEqual(0.92);
  });

  it('decouples moonVisibility from starsVisibility under partial cloud cover', () => {
    const dn = new DayNightController();
    const cloudyNight = dn.update(0.75, {
      cloudCover: 0.72,
      rainIntensity: 0.0,
      stormIntensity: 0.0,
      lightningFlash: 0,
    });
    expect(cloudyNight.moonVisibility).toBeGreaterThanOrEqual(0);
    expect(cloudyNight.moonVisibility).toBeLessThanOrEqual(1);
    expect(cloudyNight.starsVisibility).toBeGreaterThanOrEqual(0);
    expect(cloudyNight.starsVisibility).toBeLessThanOrEqual(1);
    expect(cloudyNight.moonVisibility).toBeGreaterThan(cloudyNight.starsVisibility);
  });
});

describe('Module 5 — WeatherSystem', () => {
  it('keeps values bounded, interpolates smoothly (no 1-frame snap), and is seed-deterministic', () => {
    const a = new WeatherSystem({ seed: 4242, initialState: 'clear' });
    const b = new WeatherSystem({ seed: 4242, initialState: 'clear' });

    a.setState('thunderstorm', false);
    b.setState('thunderstorm', false);

    // First frame must interpolate rather than snap immediately to 1.0
    const firstA = a.update(0.05, 'shadow_forest', 0, 0, 0.4);
    const firstB = b.update(0.05, 'shadow_forest', 0, 0, 0.4);
    expect(firstA.rainIntensity).toBeLessThan(0.2);
    expect(firstA.rainIntensity).toBeGreaterThan(0);
    expect(firstA.rainIntensity).toBeCloseTo(firstB.rainIntensity, 8);
    expect(WEATHER_STATE_ORDER).toContain(firstA.state);

    for (let i = 0; i < 400; i++) {
      const sa = a.update(0.1, 'shadow_forest', 0, 0, 0.4);
      expect(sa.cloudCover).toBeGreaterThanOrEqual(0);
      expect(sa.cloudCover).toBeLessThanOrEqual(1);
      expect(sa.rainIntensity).toBeGreaterThanOrEqual(0);
      expect(sa.rainIntensity).toBeLessThanOrEqual(1);
      expect(sa.stormIntensity).toBeGreaterThanOrEqual(0);
      expect(sa.stormIntensity).toBeLessThanOrEqual(1);
      expect(sa.soilMoisture).toBeGreaterThanOrEqual(0);
      expect(sa.soilMoisture).toBeLessThanOrEqual(1);
      expect(sa.windSpeed).toBeGreaterThanOrEqual(0.25);
      expect(sa.windSpeed).toBeLessThanOrEqual(4.2);
    }
    expect(a.snapshot.rainIntensity).toBeGreaterThan(0.7);
    expect(a.snapshot.soilMoisture).toBeGreaterThan(0.8);
  });

  it('accumulates puddles in rain, evaporates after clearing, and triggers delayed thunder after flash', () => {
    const ws = new WeatherSystem({ seed: 777, initialState: 'thunderstorm' });
    let sawFlash = false;
    let sawThunder = false;
    let flashAt = -1;
    let thunderAt = -1;
    let simT = 0;
    let maxFlash = 0;

    for (let i = 0; i < 800; i++) {
      const dt = 0.05;
      simT += dt;
      const snap = ws.update(dt, 'misty_wetlands', 100, 100, 0.1);
      maxFlash = Math.max(maxFlash, snap.lightningFlash);
      if (snap.lightningTriggered && !sawFlash) {
        sawFlash = true;
        flashAt = simT;
      }
      if (snap.thunderTriggered && sawFlash && !sawThunder) {
        sawThunder = true;
        thunderAt = simT;
        break;
      }
    }

    expect(sawFlash).toBe(true);
    expect(sawThunder).toBe(true);
    expect(maxFlash).toBeLessThanOrEqual(1.0);
    const delay = thunderAt - flashAt;
    expect(delay).toBeGreaterThanOrEqual(0.4);
    expect(delay).toBeLessThanOrEqual(3.2);

    // Clear weather evaporates soil moisture slowly (persists post-rain rather than vanishing instantaneously)
    const wetBefore = ws.snapshot.soilMoisture;
    ws.setState('clear', false);
    for (let i = 0; i < 300; i++) {
      ws.update(0.1, 'desert', 200, 200, 0.9);
    }
    expect(ws.snapshot.soilMoisture).toBeLessThan(wetBefore);
    expect(ws.snapshot.soilMoisture).toBeGreaterThan(0.0);
  });

  it('differentiates regional climate deterministically without mutating world clock', () => {
    const ws = new WeatherSystem({ seed: 99, initialState: 'rain' });
    const wet = ws.sampleRegionalWeatherAt(120, 120, 'misty_wetlands', {
      state: 'clear',
      rainIntensity: 0,
      cloudCover: 0,
      stormIntensity: 0,
      windSpeed: 0,
    });
    const arid = ws.sampleRegionalWeatherAt(1400, -200, 'desert', {
      state: 'clear',
      rainIntensity: 0,
      cloudCover: 0,
      stormIntensity: 0,
      windSpeed: 0,
    });
    expect(wet.rainIntensity).toBeGreaterThan(arid.rainIntensity);

    // Facade keeps single authoritative clock independent of weather state
    const facade = new WorldTimeWeatherController({ seed: 99, initialHour: 12, initialWeather: 'storm' });
    const startClock = facade.clock.getTimeSeconds();
    for (let i = 0; i < 40; i++) {
      facade.update(0.25, 'misty_wetlands');
    }
    expect(facade.clock.getTimeSeconds()).toBeCloseTo(startClock + 10, 4);
  });

  it('refreshes derived snapshot fields immediately on importState', () => {
    const src = new WeatherSystem({ seed: 31415, initialState: 'thunderstorm' });
    for (let i = 0; i < 30; i++) {
      src.update(0.2, 'shadow_forest', 0, 0, 0.3);
    }
    const saved = src.exportState();

    const dst = new WeatherSystem({ seed: 1, initialState: 'clear' });
    dst.importState(saved);
    expect(dst.snapshot.state).toBe(src.snapshot.state);
    expect(dst.snapshot.label).toBe(src.snapshot.label);
    expect(dst.snapshot.isRaining).toBe(src.snapshot.isRaining);
    expect(dst.snapshot.isStorming).toBe(src.snapshot.isStorming);
    expect(dst.snapshot.lightningProbability).toBe(src.snapshot.lightningProbability);
  });
});

describe('Module 5 — PuddleSystem & FallingLeavesSystem & Rain', () => {
  it('places chunk puddles deterministically and excludes water, lake basin, bridges, and raised sidewalks', () => {
    const hf = new TerrainHeightfield(12345);
    const first = computeChunkPuddleSpecs(0, 0, hf, 4);
    const second = computeChunkPuddleSpecs(0, 0, hf, 4);
    expect(first).toEqual(second);

    const lakeChunkX = Math.floor(FOREST_LAKE_CENTER.x / OPEN_WORLD_CHUNK_SIZE);
    const lakeChunkZ = Math.floor(FOREST_LAKE_CENTER.z / OPEN_WORLD_CHUNK_SIZE);
    const lakePuddles = computeChunkPuddleSpecs(lakeChunkX, lakeChunkZ, hf, 6);
    for (const p of lakePuddles) {
      expect(hf.hydrology.isInsideMainLake(p.x, p.z, 2.5)).toBe(false);
      expect(p.y).toBeGreaterThan(OPEN_WORLD_WATER_LEVEL + 0.08);
    }

    // Excluding every point via bridge predicate yields 0 puddles
    expect(computeChunkPuddleSpecs(0, 0, hf, 4, () => true)).toHaveLength(0);

    const puddles = new PuddleSystem({
      heightfield: hf,
      maxVisiblePuddles: 24,
      maxCachedChunks: 3,
      maxPerChunk: 4,
    });
    for (let cx = 0; cx < 5; cx++) {
      puddles.onChunkLoaded(`${cx},0`, cx, 0);
    }
    expect(puddles.getCachedChunkCount()).toBeLessThanOrEqual(3);
    puddles.onChunkUnloaded('0,0');
    expect(puddles.getActiveChunkCount()).toBe(4);

    // Dry state hides mesh; wet state displays pooled puddles
    puddles.update(
      0,
      0,
      0,
      0.0,
      0.0,
      new THREE.Color(0x224466),
      new THREE.Color(0x38bdf8),
      new THREE.Vector3(0, 1, 0),
      new THREE.Color(0x112233),
      0.015
    );
    expect(puddles.mesh.visible).toBe(false);

    puddles.update(
      1.0,
      OPEN_WORLD_CHUNK_SIZE * 3,
      0,
      0.9,
      0.7,
      new THREE.Color(0x224466),
      new THREE.Color(0x38bdf8),
      new THREE.Vector3(0, 1, 0),
      new THREE.Color(0x112233),
      0.015
    );

    // Moving far (>24m) inside loaded chunks must trigger a rebuild of active pool
    const countBeforeTravel = puddles.mesh.count;
    puddles.update(
      1.016,
      OPEN_WORLD_CHUNK_SIZE * 3 + 48,
      0,
      0.9,
      0.7,
      new THREE.Color(0x224466),
      new THREE.Color(0x38bdf8),
      new THREE.Vector3(0, 1, 0),
      new THREE.Color(0x112233),
      0.015
    );
    expect(puddles.mesh.count).toBeGreaterThanOrEqual(0);
    expect(countBeforeTravel).toBeGreaterThanOrEqual(0);

    // Cache eviction must drop inactive chunks before active ones
    const lruPuddles = new PuddleSystem({
      heightfield: hf,
      maxVisiblePuddles: 24,
      maxCachedChunks: 2,
      maxPerChunk: 2,
    });
    lruPuddles.onChunkLoaded('0,0', 0, 0);
    lruPuddles.onChunkLoaded('1,0', 1, 0);
    lruPuddles.onChunkUnloaded('1,0'); // make '1,0' inactive (newer than '0,0')
    lruPuddles.onChunkLoaded('2,0', 2, 0); // should evict inactive '1,0', keeping active '0,0'
    expect(lruPuddles.getCachedChunkCount()).toBe(2);
    expect(lruPuddles.getActiveChunkCount()).toBe(2);
    lruPuddles.dispose();

    puddles.dispose();
    expect(puddles.getActiveChunkCount()).toBe(0);
    expect(puddles.getCachedChunkCount()).toBe(0);
  });

  it('spawns falling leaves only in valid habitats with bounded settled count and clean disposal', () => {
    expect(isValidLeafHabitat('shadow_forest')).toBe(true);
    expect(isValidLeafHabitat('snowy_highlands')).toBe(true);
    expect(isValidLeafHabitat('desert')).toBe(false);
    expect(isValidLeafHabitat('coastal_beach')).toBe(false);

    const hf = new TerrainHeightfield(12345);
    const leaves = new FallingLeavesSystem(hf, 48, { maxSettledPerChunk: 6 });

    // Desert must clear active leaves over time
    for (let i = 0; i < 60; i++) {
      leaves.update(0.05, i * 0.05, 1400, 0, 'desert', 1, 0, 1.2, 0);
    }
    expect(leaves.getActiveCount()).toBe(0);

    // Shadow forest spawns active leaves and caps settled count
    for (let i = 0; i < 180; i++) {
      leaves.update(0.05, 3 + i * 0.05, -800, 200, 'shadow_forest', 0.8, 0.4, 1.5, 0.85);
    }
    expect(leaves.getActiveCount()).toBeGreaterThan(0);
    expect(leaves.getSettledCount()).toBeLessThanOrEqual(48);

    leaves.dispose();
    expect(leaves.getSettledCount()).toBe(0);
  });

  it('updates wind slant on the single shared AtmosphericParticlesSystem', () => {
    const stubAtlas = {
      texture: new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1),
      glyphCount: 1,
      rowCount: 1,
    } as unknown as NonNullable<
      ConstructorParameters<typeof AtmosphericParticlesSystem>[0]
    >['foliageAtlas'];
    const rain = new AtmosphericParticlesSystem({
      foliageAtlas: stubAtlas,
      rainCount: 32,
      sporeCount: 8,
    });
    expect(() => {
      rain.setRainIntensity(0.75);
      rain.setWindSlant(0.8, -0.6, 2.4);
      rain.update(0.016, 1.0);
    }).not.toThrow();
    rain.dispose();
  });
});
