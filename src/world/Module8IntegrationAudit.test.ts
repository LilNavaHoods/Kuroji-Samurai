import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { ALL_BIOME_IDS, createBiomeWeights, type BiomeId } from './BiomeSystem';
import {
  WORLD_MIN_COORD,
  WORLD_MAX_COORD,
  WORLD_CHUNK_SIZE,
  isInsideChunkBounds,
} from './WorldLayout';
import { TerrainHeightfield } from './TerrainHeightfield';
import { createHydrologySample } from './HydrologySystem';
import type { CityDistrictId } from './city/CityDistrictPlanner';
import { SIDEWALK_HEIGHT } from './city/CityRoadNetwork';
import {
  WORLD_CYCLE_DURATION_SECONDS,
  WORLD_DAY_DURATION_SECONDS,
  WORLD_NIGHT_DURATION_SECONDS,
  WorldClock,
} from './WorldClock';
import { WeatherSystem, WEATHER_STATE_ORDER } from './WeatherSystem';
import { DayNightController } from './DayNightController';
import { isValidLeafHabitat } from '../graphics/FallingLeavesSystem';
import { SceneLightRegistry } from '../graphics/AsciiSurfaceMaterial';
import type { GlyphAtlasGenerator, SurfaceAtlasBundle } from '../graphics/GlyphAtlasGenerator';
import type { ProceduralPbrTextureSet, ProceduralTextureLibrary } from '../graphics/ProceduralTextureLibrary';
import { OpenWorldChunkManager } from './OpenWorldChunkManager';
import {
  TrafficSystem,
  TRAFFIC_MAX_PLAYER_PUSH_PER_FRAME,
} from '../entities/TrafficSystem';
import {
  PublicTransitSystem,
  BUS_COUNT,
  MONORAIL_TRAIN_COUNT,
} from '../entities/PublicTransitSystem';
import { BoatSystem, isWaterPointNavigableForBoat } from '../entities/BoatSystem';
import {
  createScheduleDirective,
  createScheduleWeatherContext,
  fillScheduleContextFromWeather,
  resolveCitizenScheduleInto,
} from '../entities/NpcScheduleSystem';
import {
  createPlayerCollisionAdjustment,
  type MobilityEnvironmentSnapshot,
} from '../entities/mobilityTypes';
import { UrbanPopulationSystem } from '../entities/UrbanPopulationSystem';

const ALL_SIX_DISTRICTS: readonly CityDistrictId[] = [
  'imperial',
  'commercial',
  'financial',
  'residential',
  'industrial',
  'transport',
];

function createStubAtlas(): GlyphAtlasGenerator {
  const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  tex.needsUpdate = true;
  return {
    surfaceTexture: tex,
    screenTexture: tex,
    texture: tex,
    glyphCount: 1,
    rowCount: 1,
    dispose: () => tex.dispose(),
  } as unknown as GlyphAtlasGenerator;
}

function createStubSurfaceBundle(atlas: GlyphAtlasGenerator): SurfaceAtlasBundle {
  return {
    heroAtlas: atlas,
    stoneAtlas: atlas,
    barkAtlas: atlas,
    waterAtlas: atlas,
    dashAtlas: atlas,
    flameAtlas: atlas,
    dispose: () => {},
  };
}

function createStubPbrTextures(): ProceduralTextureLibrary {
  const makeTex = () => {
    const t = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1);
    t.needsUpdate = true;
    return t;
  };
  const makeSet = (): ProceduralPbrTextureSet => ({
    map: makeTex() as unknown as THREE.CanvasTexture,
    normalMap: makeTex(),
    roughnessMap: makeTex(),
  });
  const sets = {
    roofTiles: makeSet(),
    darkTimber: makeSet(),
    shojiPaper: makeSet(),
    wetCobbleStone: makeSet(),
    wetFlagstone: makeSet(),
    terrainSoilMossRock: makeSet(),
    bark: makeSet(),
    samuraiArmorPlates: makeSet(),
    wovenHakamaCloth: makeSet(),
    organicFurFeather: makeSet(),
  };
  return {
    ...sets,
    dispose: () => {
      for (const s of Object.values(sets)) {
        s.map.dispose();
        s.normalMap.dispose();
        s.roughnessMap.dispose();
      }
    },
  } as unknown as ProceduralTextureLibrary;
}

const CLEAR_DAY_ENV: MobilityEnvironmentSnapshot = {
  hour24: 12.0,
  worldPhase: 0.25,
  rainIntensity: 0.0,
  windSpeed: 0.8,
  windDirX: 1,
  windDirZ: 0,
  isStorming: false,
  artificialLightFactor: 0.2,
};

describe('Module 8 — Integrated end-to-end world audit', () => {
  it('validates finite continent, ocean edge, 8 biomes, main lake, and 6-district connected capital across multiple seeds', () => {
    const seeds = [20250411, 777123, 9001001];

    for (const seed of seeds) {
      const hf = new TerrainHeightfield(seed);

      // Finite bounds & ocean at outer perimeter
      expect(WORLD_MIN_COORD).toBe(-2304);
      expect(WORLD_MAX_COORD).toBe(2304);
      expect(isInsideChunkBounds(0, 0)).toBe(true);
      expect(isInsideChunkBounds(48, 0)).toBe(false);
      expect(isInsideChunkBounds(-49, 0)).toBe(false);

      const perimeterSamples = [
        hf.getHeight(WORLD_MIN_COORD + 8, 0),
        hf.getHeight(WORLD_MAX_COORD - 8, 0),
        hf.getHeight(0, WORLD_MIN_COORD + 8),
        hf.getHeight(0, WORLD_MAX_COORD - 8),
      ];
      for (const h of perimeterSamples) {
        expect(Number.isFinite(h)).toBe(true);
        expect(h).toBeLessThan(hf.waterLevel);
      }

      // All 8 biomes represented with normalized weights across continent grid
      const seenBiomes = new Set<BiomeId>();
      const weights = createBiomeWeights();
      const sampleStep = 192;
      for (let z = -1920; z <= 1920; z += sampleStep) {
        for (let x = -1920; x <= 1920; x += sampleStep) {
          const dominant = hf.sampleBiomeWeightsInto(x, z, weights);
          seenBiomes.add(dominant);
          let sum = 0;
          for (const biomeId of ALL_BIOME_IDS) sum += weights[biomeId];
          expect(sum).toBeCloseTo(1, 2);
        }
      }
      for (const biomeId of ALL_BIOME_IDS) {
        expect(seenBiomes.has(biomeId)).toBe(true);
      }

      // Main Forest Mirror Lake is valid and strictly outside capital inner core
      const mainLake = hf.hydrology.getMainLake();
      expect(mainLake.meanRadius).toBeGreaterThan(20);
      expect(Math.hypot(mainLake.centerX, mainLake.centerZ)).toBeGreaterThan(240);

      // Capital contains all 6 districts
      const seenDistricts = new Set<CityDistrictId>();
      for (let z = -432; z <= 432; z += 48) {
        for (let x = -432; x <= 432; x += 48) {
          if (!hf.cityRoads.planner.isInsideCity(x, z, 0)) continue;
          seenDistricts.add(hf.cityRoads.planner.getDistrictAt(x, z));
        }
      }
      for (const dist of ALL_SIX_DISTRICTS) {
        expect(seenDistricts.has(dist)).toBe(true);
      }

      // Every city intersection connects to at least 2 road segments (0 isolated)
      let isolatedIntersections = 0;
      for (const ix of hf.cityRoads.intersections) {
        let deg = 0;
        for (const sg of hf.cityRoads.segments) {
          if (sg.axis === 'x' && sg.coord === ix.z && ix.x >= sg.start && ix.x <= sg.end) {
            deg++;
          } else if (sg.axis === 'z' && sg.coord === ix.x && ix.z >= sg.start && ix.z <= sg.end) {
            deg++;
          }
        }
        if (deg < 2) isolatedIntersections++;
      }
      expect(isolatedIntersections).toBe(0);
    }
  });

  it('enforces exact 3600s WorldClock cycle, FPS independence, pause/resume, and export/import', () => {
    expect(WORLD_CYCLE_DURATION_SECONDS).toBe(3600);
    expect(WORLD_DAY_DURATION_SECONDS).toBe(1800);
    expect(WORLD_NIGHT_DURATION_SECONDS).toBe(1800);

    const clock30 = new WorldClock({ initialPhase: 0 });
    const clock120 = new WorldClock({ initialPhase: 0 });

    // Advance 600s simulated time at 30fps vs 120fps
    for (let i = 0; i < 600 * 30; i++) clock30.advance(1 / 30);
    for (let i = 0; i < 600 * 120; i++) clock120.advance(1 / 120);

    expect(clock30.getElapsedGameSeconds()).toBeCloseTo(600, 3);
    expect(clock120.getElapsedGameSeconds()).toBeCloseTo(600, 3);
    expect(clock30.getPhase()).toBeCloseTo(clock120.getPhase(), 4);
    expect(clock30.isDaytime()).toBe(true);

    // Pause freezes advancement completely
    clock30.pause();
    const pausedPhase = clock30.getPhase();
    clock30.advance(120);
    expect(clock30.getPhase()).toBe(pausedPhase);
    clock30.resume();

    // Advance across full night wrap
    clock30.setPhase(0.99);
    clock30.advance(120);
    expect(clock30.getPhase()).toBeGreaterThanOrEqual(0);
    expect(clock30.getPhase()).toBeLessThan(1);
    expect(clock30.getDayCount()).toBeGreaterThanOrEqual(1);

    // Roundtrip export/import preserves exact state
    const exported = clock30.exportState();
    const restored = new WorldClock();
    restored.importState(exported);
    expect(restored.getPhase()).toBeCloseTo(clock30.getPhase(), 6);
    expect(restored.getElapsedGameSeconds()).toBeCloseTo(clock30.getElapsedGameSeconds(), 6);
  });

  it('caps fog density during worst-case night storms and forbids leaves in dry/coastal biomes', () => {
    const weather = new WeatherSystem({ seed: 20250411 });
    expect(WEATHER_STATE_ORDER).toEqual(['clear', 'cloudy', 'rain', 'heavy_rain', 'thunderstorm']);

    weather.setState('clear', true);
    const clearSnap = weather.update(0.1, 'shadow_forest', 0, 0, 1.0);
    expect(clearSnap.rainIntensity).toBe(0);

    // Smoothly transitions upward when switched to thunderstorm (not instant teleport)
    weather.setState('thunderstorm', false);
    const midSnap = weather.update(0.25, 'shadow_forest', 0, 0, 0.1);
    expect(midSnap.rainIntensity).toBeGreaterThan(0);
    expect(midSnap.rainIntensity).toBeLessThan(1);

    // Instant thunderstorm + midnight + maximum fog bias stays capped for silhouette clarity
    const dayNight = new DayNightController();
    const worstNightStorm = dayNight.update(0.75, {
      cloudCover: 1.0,
      rainIntensity: 1.0,
      stormIntensity: 1.0,
      fogBias: 1.35,
      lightningFlash: 0.0,
    });
    expect(worstNightStorm.fogDensity).toBeLessThanOrEqual(0.0226);
    expect(worstNightStorm.fogDensity).toBeGreaterThan(0.015);

    // Falling leaves strictly excluded from desert & coastal beaches
    expect(isValidLeafHabitat('desert')).toBe(false);
    expect(isValidLeafHabitat('coastal_beach')).toBe(false);
    expect(isValidLeafHabitat('shadow_forest')).toBe(true);
    expect(isValidLeafHabitat('misty_wetlands')).toBe(true);
  });

  it('keeps chunk streaming bounded and idempotent on distant teleports and software GL fallback', () => {
    const hf = new TerrainHeightfield(20250411);
    const lightRegistry = new SceneLightRegistry();
    const atlas = createStubAtlas();
    const surfaceBundle = createStubSurfaceBundle(atlas);
    const pbrTextures = createStubPbrTextures();

    const loadedKeys = new Set<string>();
    const unloadedKeys: string[] = [];

    const manager = new OpenWorldChunkManager({
      heightfield: hf,
      lightRegistry,
      foliageAtlas: atlas,
      surfaceBundle,
      pbrTextures,
      activeRadius: 1,
      isSoftwareGl: true,
      onChunkLoaded: (ev) => loadedKeys.add(ev.key),
      onChunkUnloaded: (key) => {
        loadedKeys.delete(key);
        unloadedKeys.push(key);
      },
    });

    // Step enough frames to build initial 3x3 window around spawn (0, 0)
    for (let i = 0; i < 12; i++) {
      manager.update(0.05, i * 0.05, 0, hf.getHeight(0, 0), 0);
    }
    const maxWindowChunks = 3 * 3; // (2*activeRadius + 1)^2
    expect(manager.getLoadedChunkCount()).toBeLessThanOrEqual(maxWindowChunks);
    expect(manager.getLoadedChunkCount()).toBeGreaterThan(0);

    // Teleport far to the main Forest Mirror Lake
    const lake = hf.hydrology.getMainLake();
    for (let i = 0; i < 12; i++) {
      manager.update(
        0.05,
        2 + i * 0.05,
        lake.centerX,
        hf.getHeight(lake.centerX, lake.centerZ),
        lake.centerZ
      );
    }
    expect(manager.getLoadedChunkCount()).toBeLessThanOrEqual(maxWindowChunks);
    expect(unloadedKeys.length).toBeGreaterThan(0);

    // Teleport far to western coast near ocean boundary
    const coastX = WORLD_MIN_COORD + WORLD_CHUNK_SIZE * 2;
    for (let i = 0; i < 12; i++) {
      manager.update(0.05, 4 + i * 0.05, coastX, hf.waterLevel + 1, 0);
    }
    expect(manager.getLoadedChunkCount()).toBeLessThanOrEqual(maxWindowChunks);

    // Teleport back to origin — chunk count stays strictly bounded
    for (let i = 0; i < 12; i++) {
      manager.update(0.05, 6 + i * 0.05, 0, hf.getHeight(0, 0), 0);
    }
    expect(manager.getLoadedChunkCount()).toBeLessThanOrEqual(maxWindowChunks);

    manager.dispose();
    pbrTextures.dispose();
    surfaceBundle.dispose();
    lightRegistry.dispose();
    atlas.dispose();
  }, 20000);

  it('verifies integrated Traffic, PublicTransit, Boat, NpcSchedule, and UrbanPopulation wireframe contract', () => {
    const hf = new TerrainHeightfield(20250411);
    const atlas = createStubAtlas();
    const lightRegistry = new SceneLightRegistry();

    const traffic = new TrafficSystem(hf.cityRoads, (x, z) => hf.getHeight(x, z), {
      atlas,
      lightRegistry,
      isSoftwareGl: true,
    });
    const transit = new PublicTransitSystem(hf.cityRoads, (x, z) => hf.getHeight(x, z), {
      atlas,
      heroAtlas: atlas,
      lightRegistry,
      isSoftwareGl: true,
    });
    const boats = new BoatSystem(hf.hydrology, {
      atlas,
      waterAtlas: atlas,
      lightRegistry,
      isSoftwareGl: true,
    });
    const urbanPop = new UrbanPopulationSystem(hf, {
      atlas,
      lightRegistry,
    });

    // Traffic: zero dead-ends, bounded player push, signal bulbs aligned with gantry head
    const roadStats = traffic.getRoadGraphStats();
    expect(roadStats.deadEndCount).toBe(0);
    expect(roadStats.closedLoopCount).toBe(roadStats.routeCount);

    traffic.update(0.1, 4.5, 0, 0, CLEAR_DAY_ENV);

    const anyVeh = traffic.getVehicles().find((v) => v.active);
    expect(anyVeh).toBeDefined();
    if (anyVeh) {
      const pushOut = createPlayerCollisionAdjustment();
      traffic.resolvePlayerCollision(anyVeh.x, anyVeh.y, anyVeh.z, 0.5, pushOut);
      expect(Math.hypot(pushOut.pushX, pushOut.pushZ)).toBeLessThanOrEqual(
        TRAFFIC_MAX_PLAYER_PUSH_PER_FRAME + 1e-4
      );
    }

    // Verify rendered signal indicator bulb sits at physical gantry head/pole height (not floating at NW corner)
    const signalMesh = traffic.group.children.find(
      (c) =>
        c instanceof THREE.InstancedMesh &&
        c.count > 0 &&
        c.instanceMatrix.count === 48 &&
        c.userData.skipNormalPass === true
    ) as THREE.InstancedMesh | undefined;
    expect(signalMesh).toBeDefined();
    if (signalMesh) {
      const mat4 = new THREE.Matrix4();
      const pos = new THREE.Vector3();
      signalMesh.getMatrixAt(0, mat4);
      pos.setFromMatrixPosition(mat4);
      // Should sit near SIDEWALK_HEIGHT + 3.85..4.93m above capital ground
      expect(pos.y).toBeGreaterThan(hf.getHeight(pos.x, pos.z) + SIDEWALK_HEIGHT + 3.5);
      expect(pos.y).toBeLessThan(hf.getHeight(pos.x, pos.z) + SIDEWALK_HEIGHT + 5.2);
    }

    // Transit: monorail & bus counts intact, synchronized with traffic signals
    expect(transit.trains.length).toBe(MONORAIL_TRAIN_COUNT);
    expect(transit.buses.length).toBe(BUS_COUNT);
    transit.update(0.1, 4.5, 0, 0, CLEAR_DAY_ENV, traffic);

    // Boats: dry capital center and shallow streams strictly unnavigable
    const hydroSample = createHydrologySample();
    expect(isWaterPointNavigableForBoat(hf.hydrology, 0, 0, hydroSample)).toBe(false);
    boats.update(0.1, 4.5, 0, 0, CLEAR_DAY_ENV);

    // NpcScheduleSystem shifts outdoor merchant/civilian to shelter during thunderstorm
    const weather = new WeatherSystem({ seed: 20250411 });
    const ctx = createScheduleWeatherContext();
    const directive = createScheduleDirective();
    weather.setState('clear', true);
    fillScheduleContextFromWeather(
      CLEAR_DAY_ENV.hour24,
      CLEAR_DAY_ENV.worldPhase,
      weather.update(0.1, 'moonlit_plains', 0, 0, 1.0),
      ctx
    );
    resolveCitizenScheduleInto('merchant', ctx, directive);
    expect(directive.seeksShelter).toBe(false);

    weather.setState('thunderstorm', true);
    fillScheduleContextFromWeather(
      14.0,
      0.33,
      weather.update(0.1, 'shadow_forest', 0, 0, 0.2),
      ctx
    );
    resolveCitizenScheduleInto('merchant', ctx, directive);
    expect(directive.seeksShelter).toBe(true);

    // UrbanPopulationSystem supports WIREFRAME render mode toggle without throwing
    urbanPop.setWireframe(true);
    urbanPop.setWireframe(false);

    traffic.dispose();
    transit.dispose();
    boats.dispose();
    urbanPop.dispose();
    lightRegistry.dispose();
    atlas.dispose();
  });
});
