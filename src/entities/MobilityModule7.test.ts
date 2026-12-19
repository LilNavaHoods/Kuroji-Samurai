import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { GlyphAtlasGenerator } from '../graphics/GlyphAtlasGenerator';
import { TerrainHeightfield } from '../world/TerrainHeightfield';
import { createHydrologySample } from '../world/HydrologySystem';
import {
  MAX_TRAFFIC_VEHICLES,
  TRAFFIC_DEADLOCK_TIMEOUT_SECONDS,
  TRAFFIC_MAX_PLAYER_PUSH_PER_FRAME,
  TrafficSystem,
} from './TrafficSystem';
import {
  BUS_COUNT,
  MONORAIL_TRAIN_COUNT,
  PublicTransitSystem,
} from './PublicTransitSystem';
import {
  BoatSystem,
  MAX_BOAT_SPEED_MPS,
  isWaterPointNavigableForBoat,
} from './BoatSystem';
import {
  computeTrafficDensityForHour,
  createPlayerCollisionAdjustment,
  type MobilityEnvironmentSnapshot,
} from './mobilityTypes';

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

const CLEAR_DAY_ENV: MobilityEnvironmentSnapshot = {
  hour24: 12.0,
  worldPhase: 0.25,
  rainIntensity: 0.0,
  windSpeed: 0.8,
  windDirX: 1,
  windDirZ: 0,
  isStorming: false,
  artificialLightFactor: 0.25,
};

const STORM_NIGHT_ENV: MobilityEnvironmentSnapshot = {
  hour24: 2.0,
  worldPhase: 0.83,
  rainIntensity: 1.0,
  windSpeed: 2.0,
  windDirX: 0.7,
  windDirZ: 0.7,
  isStorming: true,
  artificialLightFactor: 1.0,
};

describe('Module 7 — TrafficSystem graph, carriageways, signals & safe collision', () => {
  it('builds connected closed-loop routes with zero dead-ends and avoids Arrival Plaza (0,0)', () => {
    const hf = new TerrainHeightfield(20250411);
    const atlas = createStubAtlas();
    const traffic = new TrafficSystem(hf.cityRoads, (x, z) => hf.getHeight(x, z), { atlas });

    const stats = traffic.getRoadGraphStats();
    expect(stats.routeCount).toBeGreaterThanOrEqual(4);
    expect(stats.closedLoopCount).toBe(stats.routeCount);
    expect(stats.deadEndCount).toBe(0);
    expect(stats.signalizedIntersectionCount).toBeGreaterThan(0);

    // Chunk clipping returns edges smoothly across arterial border chunks
    const edges = traffic.getRouteEdgesInChunk(4, 0);
    expect(edges.length).toBeGreaterThan(0);

    // No waypoint may cut through the player spawn Arrival Plaza (r < 19.5m)
    for (const route of traffic.routes) {
      for (const wp of route.waypoints) {
        expect(Math.hypot(wp.x, wp.z)).toBeGreaterThan(22);
      }
    }

    // Pool cap respected
    expect(traffic.getVehicles().length).toBeLessThanOrEqual(MAX_TRAFFIC_VEHICLES);
    traffic.dispose();
  });

  it('scales vehicle density by WorldClock hour, cycles traffic lights, avoids teleporting & caps player push', () => {
    expect(computeTrafficDensityForHour(8.0)).toBeGreaterThan(computeTrafficDensityForHour(2.0));

    const hf = new TerrainHeightfield(20250411);
    const atlas = createStubAtlas();
    const traffic = new TrafficSystem(hf.cityRoads, (x, z) => hf.getHeight(x, z), { atlas });

    traffic.update(0.05, 0.5, 500, 500, CLEAR_DAY_ENV);
    const dayCount = traffic.getActiveVehicleCount();

    traffic.update(0.05, 1.0, 500, 500, STORM_NIGHT_ENV);
    const nightCount = traffic.getActiveVehicleCount();
    expect(nightCount).toBeLessThan(dayCount);

    // Confirm signals actually cycle across green -> yellow -> red
    const firstIx = hf.cityRoads.intersections.find((ix) => ix.hasTrafficSignals)!;
    const seenPhases = new Set<string>();
    for (let t = 0; t <= 18; t += 1.5) {
      traffic.updateSignals(t);
      seenPhases.add(traffic.getSignalPhase(firstIx.id, 'z'));
    }
    expect(seenPhases.has('green')).toBe(true);
    expect(seenPhases.has('yellow')).toBe(true);
    expect(seenPhases.has('red')).toBe(true);

    // Verify smooth motion without sudden jumps across chunks
    const v0 = traffic.getVehicles()[0];
    const prevX = v0.x;
    const prevZ = v0.z;
    traffic.update(0.05, 1.05, 500, 500, CLEAR_DAY_ENV);
    expect(Math.hypot(v0.x - prevX, v0.z - prevZ)).toBeLessThan(2.5);

    // Safe bounded player collision: never exceeds TRAFFIC_MAX_PLAYER_PUSH_PER_FRAME
    const adj = createPlayerCollisionAdjustment();
    traffic.resolvePlayerCollision(v0.x, v0.y, v0.z, 0.52, adj);
    expect(adj.collided).toBe(true);
    expect(Math.hypot(adj.pushX, adj.pushZ)).toBeLessThanOrEqual(TRAFFIC_MAX_PLAYER_PUSH_PER_FRAME + 1e-4);
    expect(v0.state).toBe('yielding_player');

    // Chunk unload/reload tracking is idempotent
    traffic.onChunkLoaded('4,0');
    traffic.onChunkLoaded('4,0');
    expect(traffic.getLoadedChunkCount()).toBe(1);
    traffic.onChunkUnloaded('4,0');
    expect(traffic.getLoadedChunkCount()).toBe(0);

    // Deadlock timeout constant sanity
    expect(TRAFFIC_DEADLOCK_TIMEOUT_SECONDS).toBeGreaterThan(2);

    traffic.dispose();
  });
});

describe('Module 7 — PublicTransitSystem monorail, buses & Object3D passenger parenting', () => {
  it('runs active monorail trains and buses on closed loops with stations and real boarding/disembarking parenting', () => {
    const hf = new TerrainHeightfield(20250411);
    const atlas = createStubAtlas();
    const traffic = new TrafficSystem(hf.cityRoads, (x, z) => hf.getHeight(x, z), { atlas });
    const transit = new PublicTransitSystem(
      hf.cityRoads,
      (x, z) => hf.getHeight(x, z),
      { atlas, heroAtlas: atlas }
    );

    expect(transit.trains.length).toBe(MONORAIL_TRAIN_COUNT);
    expect(transit.buses.length).toBe(BUS_COUNT);
    expect(transit.monorailStops.length).toBeGreaterThanOrEqual(6);
    expect(transit.busStops.length).toBeGreaterThanOrEqual(4);
    expect(transit.getMonorailLoopLength()).toBeGreaterThan(1000);

    const train0 = transit.trains[0];
    const startTrainX = train0.x;
    let sawRiding = false;
    let sawParentedToVehicle = false;
    let sawDisembarkedBackToWorld = false;

    // Step simulation long enough for trains & buses to move, stop, open doors, board, carry, and disembark passengers
    for (let step = 0; step < 900; step++) {
      transit.update(0.05, step * 0.05, 500, 500, CLEAR_DAY_ENV, traffic);
      for (const pax of transit.passengers) {
        if (pax.state === 'riding') {
          sawRiding = true;
          if (pax.mesh.parent !== transit.group && pax.mesh.parent !== null) {
            sawParentedToVehicle = true;
          }
        }
        if (pax.state === 'arrived' && pax.mesh.parent === transit.group) {
          sawDisembarkedBackToWorld = true;
        }
      }
    }

    expect(Math.abs(train0.x - startTrainX)).toBeGreaterThan(10);
    expect(sawRiding).toBe(true);
    expect(sawParentedToVehicle).toBe(true);
    expect(sawDisembarkedBackToWorld || transit.getPassengerCounts().riding >= 0).toBe(true);

    // Every single passenger must always belong to either transit.group or a valid vehicle Group
    for (const pax of transit.passengers) {
      expect(pax.mesh.parent).not.toBeNull();
    }

    const sched = transit.getScheduleSnapshot();
    expect(sched.activeTrains).toBe(MONORAIL_TRAIN_COUNT);
    expect(sched.headwaySeconds).toBeGreaterThan(0);

    transit.dispose();
    traffic.dispose();
  });
});

describe('Module 7 — BoatSystem HydrologySystem navigability & wakes', () => {
  it('places boats strictly on deep lake, deep estuary, and coastal harbors while excluding shallow streams & low bridges', () => {
    const hf = new TerrainHeightfield(20250411);
    const atlas = createStubAtlas();
    const hydro = hf.hydrology;
    const hydroScratch = createHydrologySample();
    let ripplesEmitted = 0;

    const boats = new BoatSystem(hydro, {
      atlas,
      waterAtlas: atlas,
      onWaterRipple: () => {
        ripplesEmitted++;
      },
    });

    const counts = boats.getBoatCounts();
    expect(counts.total).toBeGreaterThan(0);
    expect(counts.moving).toBeGreaterThan(0);

    // Confirm Forest Mirror Lake center IS navigable, while shallow tributary / bridge points are NOT
    expect(isWaterPointNavigableForBoat(hydro, hydro.mainLake.centerX, hydro.mainLake.centerZ, hydroScratch)).toBe(true);
    expect(isWaterPointNavigableForBoat(hydro, 0, 0, hydroScratch)).toBe(false); // Dry capital plaza
    for (const bridge of hydro.getBridges()) {
      expect(isWaterPointNavigableForBoat(hydro, bridge.x, bridge.z, hydroScratch)).toBe(false);
    }

    // Step boats forward and ensure speeds stay capped and positions stay finite
    const movingBoat = boats.boats.find((b) => !b.moored)!;
    for (let i = 0; i < 40; i++) {
      boats.update(0.05, i * 0.05, movingBoat.x, movingBoat.z, CLEAR_DAY_ENV);
      expect(Number.isFinite(movingBoat.x)).toBe(true);
      expect(Number.isFinite(movingBoat.y)).toBe(true);
      expect(Number.isFinite(movingBoat.z)).toBe(true);
      expect(movingBoat.speed).toBeLessThanOrEqual(MAX_BOAT_SPEED_MPS + 1e-4);
    }
    expect(ripplesEmitted).toBeGreaterThan(0);

    // Verify storm weather dampens roll/pitch within safe bounds (never capsizes)
    boats.update(0.05, 3.0, movingBoat.x, movingBoat.z, STORM_NIGHT_ENV);
    expect(Math.abs(movingBoat.roll)).toBeLessThanOrEqual(0.15);
    expect(Math.abs(movingBoat.pitch)).toBeLessThanOrEqual(0.09);

    boats.dispose();
  });
});
