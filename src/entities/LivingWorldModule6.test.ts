import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { GlyphAtlasGenerator } from '../graphics/GlyphAtlasGenerator';
import {
  NpcScheduleSystem,
  worldPhaseToHour24,
} from './NpcScheduleSystem';
import {
  buildCitySidewalkNavGraph,
  buildVillageNavGraph,
  stepPedestrianWalker,
  verifyNavGraphConnectivity,
  type NavWalkerState,
} from './PedestrianNavGraph';
import {
  MAX_URBAN_ABSTRACT_RECORDS,
  MAX_URBAN_MID_INSTANCES,
  MAX_URBAN_NEAR_RIGS,
  URBAN_MID_RADIUS,
  URBAN_NEAR_RADIUS,
  UrbanPopulationSystem,
} from './UrbanPopulationSystem';
import {
  BIOME_WILDLIFE_HABITATS,
  isSpeciesAllowedInBiome,
  stepWildlifeEntityAi,
  type WildlifeEntityState,
  type WildlifeStimulus,
} from './wildlifeAi';
import { TerrainHeightfield } from '../world/TerrainHeightfield';
import { buildChunkStructures } from '../world/BuildingGenerator';

describe('Module 6 — NpcScheduleSystem', () => {
  it('aligns schedules strictly to WorldClock phases for all key civic roles', () => {
    expect(worldPhaseToHour24(0.0)).toBeCloseTo(6.0, 5);
    expect(worldPhaseToHour24(0.25)).toBeCloseTo(12.0, 5);
    expect(worldPhaseToHour24(0.5)).toBeCloseTo(18.0, 5);
    expect(worldPhaseToHour24(0.75)).toBeCloseTo(0.0, 5);

    const sched = new NpcScheduleSystem();

    // Merchant: prepare -> tend -> close -> sleep
    expect(sched.evaluate('urban_merchant', 6.0, 0, false).activity).toBe('prepare_shop');
    expect(sched.evaluate('urban_merchant', 12.0, 0, false).activity).toBe('tend_shop');
    expect(sched.evaluate('urban_merchant', 18.5, 0, false).activity).toBe('close_shop');
    expect(sched.evaluate('urban_merchant', 23.0, 0, false).activity).toBe('sleep');

    // Worker: commute -> work -> break -> return/sleep
    expect(sched.evaluate('worker', 6.0, 0, false).activity).toBe('commute');
    expect(sched.evaluate('worker', 9.0, 0, false).activity).toBe('work');
    expect(sched.evaluate('worker', 12.5, 0, false).activity).toBe('break_plaza');
    expect(sched.evaluate('worker', 22.0, 0, false).activity).toBe('sleep');

    // Fisherman: dock activity at morning, market afternoon, home night
    expect(sched.evaluate('fisherman', 8.0, 0, false).anchor).toBe('dock');
    expect(sched.evaluate('fisherman', 14.5, 0, false).anchor).toBe('market');
    expect(sched.evaluate('fisherman', 21.0, 0, false).anchor).toBe('home');

    // Monk: morning & evening ceremonies
    expect(sched.evaluate('monk', 6.0, 0, false).activity).toBe('temple_ceremony');
    expect(sched.evaluate('monk', 18.5, 0, false).activity).toBe('temple_ceremony');

    // Guard patrols both day and night (with lantern at night)
    const guardDay = sched.evaluate('urban_guard', 12.0, 0, false);
    const guardNight = sched.evaluate('urban_guard', 23.0, 0, false);
    expect(guardDay.activity).toBe('patrol');
    expect(guardNight.activity).toBe('patrol');
    expect(guardNight.preferLantern).toBe(true);
  });

  it('shifts citizen routines cleanly in rain and thunderstorm weather', () => {
    const sched = new NpcScheduleSystem();

    const clearBreak = sched.evaluate('civilian', 10.0, 0.0, false);
    expect(clearBreak.seeksShelter).toBe(false);
    expect(clearBreak.useCoveredPath).toBe(false);

    const heavyRainBreak = sched.evaluate('civilian', 10.0, 0.78, false);
    expect(heavyRainBreak.seeksShelter).toBe(true);
    expect(heavyRainBreak.useCoveredPath).toBe(true);
    expect(heavyRainBreak.anchor).toBe('shelter');

    const stormMerchant = sched.evaluate('urban_merchant', 12.0, 1.0, true);
    expect(stormMerchant.activity).toBe('seek_shelter');
    expect(stormMerchant.seeksShelter).toBe(true);

    // Guards remain on covered lantern patrol even during thunderstorms
    const stormGuard = sched.evaluate('urban_guard', 12.0, 1.0, true);
    expect(stormGuard.activity).toBe('patrol');
    expect(stormGuard.useCoveredPath).toBe(true);
    expect(stormGuard.preferLantern).toBe(true);
  });
});

describe('Module 6 — PedestrianNavGraph & obstacle/water avoidance', () => {
  it('builds connected pedestrian-only sidewalk and village waypoint graphs', () => {
    const hf = new TerrainHeightfield(20250411);

    const cityGraph = buildCitySidewalkNavGraph(hf.cityRoads, -48, -48, 48, 48);
    expect(cityGraph.nodes.length).toBeGreaterThan(4);
    const cityConn = verifyNavGraphConnectivity(cityGraph);
    expect(cityConn.isolatedNodes).toBe(0);

    // Sample a real hamlet_village spec if present in world sweep
    let villageSpec = null;
    for (let cx = -18; cx <= 18 && !villageSpec; cx++) {
      for (let cz = -18; cz <= 18 && !villageSpec; cz++) {
        const spec = hf.getChunkPropertySpec(cx, cz);
        if (spec?.archetype === 'hamlet_village') villageSpec = spec;
      }
    }
    expect(villageSpec).not.toBeNull();
    if (villageSpec) {
      const villageGraph = buildVillageNavGraph(villageSpec);
      const vConn = verifyNavGraphConnectivity(villageGraph);
      expect(vConn.nodeCount).toBeGreaterThanOrEqual(6);
      expect(vConn.isolatedNodes).toBe(0);

      // Verify village builds valid merged geometry with finite bounding spheres
      const built = buildChunkStructures(villageSpec.chunkX, villageSpec.chunkZ, hf);
      expect(built.stoneGeometry).not.toBeNull();
      expect(built.timberGeometry).not.toBeNull();
      built.stoneGeometry?.dispose();
      built.timberGeometry?.dispose();
      built.roofSlateGeometry?.dispose();
      built.emissiveWarmGeometry?.dispose();
    }
  });

  it('steers around building obstacles, avoids water, and breaks stuck loops', () => {
    const graph = {
      nodes: [
        { id: 'a', x: 0, z: 0, kind: 'plaza' as const, covered: false, neighbors: [1] },
        { id: 'b', x: 10, z: 0, kind: 'market' as const, covered: false, neighbors: [0, 2] },
        { id: 'c', x: 10, z: 8, kind: 'home' as const, covered: true, neighbors: [1] },
      ],
      anchorIndices: { market: [1], home: [2], plaza: [0] },
    };

    const walker: NavWalkerState = {
      x: 0,
      z: 0,
      yaw: 0,
      currentNodeIndex: 0,
      targetNodeIndex: 1,
      previousNodeIndex: 0,
      dwellTimer: 0,
      stuckTimer: 0,
      lastProgressX: 0,
      lastProgressZ: 0,
      visitMask: 1,
    };

    // Place a solid cylinder obstacle directly between A and B
    const obstacle = [{ x: 5, z: 0, radius: 1.4 }];
    for (let i = 0; i < 120; i++) {
      stepPedestrianWalker(graph, walker, 'market', 7, {
        speed: 2.0,
        dt: 0.05,
        avoidObstacles: obstacle,
        isBlockedAt: () => false,
      });
      const dObs = Math.hypot(walker.x - 5, walker.z - 0);
      expect(dObs).toBeGreaterThanOrEqual(1.4);
    }

    // Complete water blockage prevents advancing into water and eventually reroutes
    const waterWalker: NavWalkerState = { ...walker, x: 0, z: 0, targetNodeIndex: 1, stuckTimer: 0, lastProgressX: 0, lastProgressZ: 0 };
    for (let i = 0; i < 60; i++) {
      stepPedestrianWalker(graph, waterWalker, 'market', 3, {
        speed: 2.0,
        dt: 0.05,
        isBlockedAt: () => true,
      });
    }
    expect(waterWalker.x).toBe(0);
    expect(waterWalker.z).toBe(0);
  });
});

function createStubAtlas(): GlyphAtlasGenerator {
  const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  tex.needsUpdate = true;
  return {
    surfaceTexture: tex,
    screenTexture: tex,
    glyphCount: 1,
    rowCount: 1,
    dispose: () => tex.dispose(),
  } as unknown as GlyphAtlasGenerator;
}

describe('Module 6 — UrbanPopulationSystem LOD, pooling & streaming', () => {
  it('enforces bounded caps, assigns near/mid/far LOD tiers, and never duplicates on reload', () => {
    const hf = new TerrainHeightfield(20250411);
    const stubAtlas = createStubAtlas();
    const pop = new UrbanPopulationSystem(hf, { atlas: stubAtlas });

    // Load capital chunks around spawn
    pop.onChunkLoaded('0,0', 0, 0, 'moonlit_plains', hf.getChunkPropertySpec(0, 0));
    pop.onChunkLoaded('1,0', 1, 0, 'moonlit_plains', hf.getChunkPropertySpec(1, 0));
    pop.onChunkLoaded('4,4', 4, 4, 'moonlit_plains', hf.getChunkPropertySpec(4, 4));

    const firstCount = pop.getPopulationCounts().abstract;
    expect(firstCount).toBeGreaterThan(0);
    expect(firstCount).toBeLessThanOrEqual(MAX_URBAN_ABSTRACT_RECORDS);

    // Double load must be idempotent
    pop.onChunkLoaded('0,0', 0, 0, 'moonlit_plains', hf.getChunkPropertySpec(0, 0));
    expect(pop.getPopulationCounts().abstract).toBe(firstCount);

    // Unload and reload must restore persisted state without duplicating residents
    pop.onChunkUnloaded('0,0');
    expect(pop.getSavedChunkCount()).toBe(1);
    pop.onChunkLoaded('0,0', 0, 0, 'moonlit_plains', hf.getChunkPropertySpec(0, 0));
    expect(pop.getPopulationCounts().abstract).toBe(firstCount);

    const ctx = {
      hour24: 12.0,
      worldPhase: 0.25,
      weatherState: 'clear' as const,
      rainIntensity: 0,
      isRaining: false,
      isStorming: false,
    };

    pop.update(0.05, 1.0, 0, 0, ctx);
    const counts = pop.getPopulationCounts();
    expect(counts.near).toBeLessThanOrEqual(MAX_URBAN_NEAR_RIGS);
    expect(counts.mid).toBeLessThanOrEqual(MAX_URBAN_MID_INSTANCES);
    expect(counts.near + counts.mid + counts.far).toBe(counts.abstract);
    expect(URBAN_NEAR_RADIUS).toBeLessThan(URBAN_MID_RADIUS);

    // Far away -> citizens move to far/mid abstract LOD tiers
    pop.update(0.05, 3.0, 400, 400, ctx);
    expect(pop.getPopulationCounts().near).toBe(0);
    expect(pop.getPopulationCounts().far).toBe(firstCount);

    pop.dispose();
    expect(pop.getPopulationCounts().abstract).toBe(0);
    expect(pop.getSavedChunkCount()).toBe(0);
  });
});

describe('Module 6 — Expanded Wildlife Habitats & Behaviors', () => {
  it('enforces biome-accurate species lists across all 8 canonical biomes', () => {
    expect(isSpeciesAllowedInBiome('hare', 'snowy_highlands')).toBe(true);
    expect(isSpeciesAllowedInBiome('deer', 'snowy_highlands')).toBe(true);
    expect(isSpeciesAllowedInBiome('boar', 'shadow_forest')).toBe(true);
    expect(isSpeciesAllowedInBiome('lizard', 'desert')).toBe(true);
    expect(isSpeciesAllowedInBiome('lizard', 'snowy_highlands')).toBe(false);
    expect(isSpeciesAllowedInBiome('heron', 'misty_wetlands')).toBe(true);
    expect(isSpeciesAllowedInBiome('seabird', 'coastal_beach')).toBe(true);
    expect(Object.keys(BIOME_WILDLIFE_HABITATS)).toHaveLength(8);
  });

  it('keeps koi strictly in water, rests ground fauna in storms, and returns fleeing fauna home', () => {
    const flatLand = (): number => 1.0;
    const farStim: WildlifeStimulus = {
      playerX: 120,
      playerY: 1,
      playerZ: 120,
      playerSprinting: false,
      playerSpeed: 0,
      abilityPulseActive: false,
      hour24: 12.0,
      isStorming: false,
    };

    // Koi must stay inside water (never step onto dry land)
    const koi: WildlifeEntityState = {
      id: 'koi_1',
      species: 'koi',
      state: 'swim_glow',
      x: 0,
      y: -0.06,
      z: 0,
      yaw: 0,
      vx: 0,
      vz: 0,
      homeX: 0,
      homeZ: 0,
      baseAltitude: -0.06,
      stateTimer: 0,
      animPhase: 0,
      soundCooldown: 0,
    };
    stepWildlifeEntityAi(koi, farStim, 0.05, flatLand, () => false);
    expect(koi.x).toBe(0);
    expect(koi.z).toBe(0);

    // Deer fleeing far from home transitions to return_home once safe
    const deer: WildlifeEntityState = {
      id: 'deer_home',
      species: 'deer',
      state: 'flee',
      x: 32,
      y: 1,
      z: 0,
      yaw: 0,
      vx: 5,
      vz: 0,
      homeX: 0,
      homeZ: 0,
      baseAltitude: 1,
      stateTimer: 0.01,
      animPhase: 0,
      soundCooldown: 0,
    };
    stepWildlifeEntityAi(deer, farStim, 0.05, flatLand, () => false);
    expect(deer.state).toBe('return_home');

    // Boar rests during thunderstorm
    const boar: WildlifeEntityState = {
      id: 'boar_storm',
      species: 'boar',
      state: 'wander',
      x: 0,
      y: 1,
      z: 0,
      yaw: 0,
      vx: 1,
      vz: 0,
      homeX: 0,
      homeZ: 0,
      baseAltitude: 1,
      stateTimer: 0.1,
      animPhase: 0,
      soundCooldown: 0,
    };
    stepWildlifeEntityAi(
      boar,
      { ...farStim, isStorming: true },
      0.05,
      flatLand,
      () => false
    );
    expect(boar.state).toBe('rest');
  });
});
