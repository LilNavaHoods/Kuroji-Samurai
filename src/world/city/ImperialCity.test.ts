import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ALL_CITY_DISTRICTS,
  CITY_LANDMARKS,
  CITY_MAX_CHUNK,
  CITY_MIN_CHUNK,
  CityDistrictId,
  CityDistrictPlanner,
  createCityDistrictWeights,
} from './CityDistrictPlanner';
import {
  CityRoadNetwork,
  SIDEWALK_HEIGHT,
  createCityRoadSample,
} from './CityRoadNetwork';
import {
  appendCityLandmark,
  appendCityLotBuilding,
  createCityBuildingBuckets,
} from './CityBuildingGenerator';
import {
  MINIMAP_GRID_SIZE,
  sampleMinimapCityDistrictsInto,
} from '../MinimapTopography';
import { OPEN_WORLD_WATER_LEVEL, TerrainHeightfield } from '../TerrainHeightfield';
import { WORLD_CHUNK_SIZE, isInsideCityReservation } from '../WorldLayout';

test('CityDistrictPlanner produces organic non-square footprint containing all 6 districts deterministically', () => {
  const pA1 = new CityDistrictPlanner('KUROJI-CONTINENT-01');
  const pA2 = new CityDistrictPlanner('KUROJI-CONTINENT-01');
  const pB = new CityDistrictPlanner('SOLAR-ECHO-42');

  const seenDistricts = new Set<CityDistrictId>();
  const weights = createCityDistrictWeights();
  let insideCount = 0;

  for (let cx = CITY_MIN_CHUNK; cx <= CITY_MAX_CHUNK; cx++) {
    for (let cz = CITY_MIN_CHUNK; cz <= CITY_MAX_CHUNK; cz++) {
      const mx = cx * WORLD_CHUNK_SIZE + 24;
      const mz = cz * WORLD_CHUNK_SIZE + 24;
      if (!pA1.isInsideCity(mx, mz)) continue;
      insideCount++;
      assert.ok(isInsideCityReservation(mx, mz), `Urban point (${mx},${mz}) must stay inside reserved plateau`);

      const d1 = pA1.getDistrictWeightsInto(mx, mz, weights);
      const d2 = pA2.getDistrictAt(mx, mz);
      assert.equal(d1, d2, 'District assignment must be deterministic per seed');

      const sum =
        weights.imperial +
        weights.commercial +
        weights.financial +
        weights.residential +
        weights.industrial +
        weights.transport;
      assert.ok(Math.abs(sum - 1) < 1e-4, `District weights must sum to 1 (got ${sum})`);
      seenDistricts.add(d1);

      // Lots must be identical on reload
      assert.deepEqual(pA1.getBlockLots(cx, cz), pA2.getBlockLots(cx, cz));
    }
  }

  assert.ok(insideCount > 260, `Expected substantial organic city area (got ${insideCount} blocks)`);
  for (const required of ALL_CITY_DISTRICTS) {
    assert.ok(seenDistricts.has(required), `Missing required district '${required}'`);
  }

  // City boundary must vary organically (not a rigid square or circle)
  const sampleRadiusAtAngle = (planner: CityDistrictPlanner, ang: number): number => {
    let lo = 360;
    let hi = 565;
    for (let i = 0; i < 12; i++) {
      const mid = (lo + hi) * 0.5;
      if (planner.sampleCitySignedDistance(Math.cos(ang) * mid, Math.sin(ang) * mid) <= 0) lo = mid;
      else hi = mid;
    }
    return lo;
  };
  const radii = [0, 0.7, 1.4, 2.2, 3.0, 3.9, 4.7, 5.5].map((a) => sampleRadiusAtAngle(pA1, a));
  const spread = Math.max(...radii) - Math.min(...radii);
  assert.ok(spread > 35, `City boundary must be organic and irregular (spread=${spread.toFixed(1)}m)`);
  assert.notEqual(pA1.sampleCitySignedDistance(470, 120), pB.sampleCitySignedDistance(470, 120));
});

test('CityRoadNetwork maintains full intersection connectivity, chunk-edge alignment, sidewalks & ramp cuts', () => {
  const planner = new CityDistrictPlanner('KUROJI-CONTINENT-01');
  const net = new CityRoadNetwork(planner);

  assert.ok(net.segments.length > 40);
  assert.ok(net.busStops.length >= 10);
  assert.ok(net.transitSegments.length >= 8);

  const conn = net.verifyConnectivity();
  assert.equal(conn.isolatedIntersections, 0, 'Zero intersections may be isolated');
  assert.ok(conn.connectedIntersections > 40);

  // Road continuity across chunk border x = 192 (arterial) & z = 96 (collector)
  const sA = createCityRoadSample();
  const sB = createCityRoadSample();
  net.sampleCityRoadInto(191.95, 24, sA);
  net.sampleCityRoadInto(192.05, 24, sB);
  assert.ok(sA.carriagewayMask > 0.9 && sB.carriagewayMask > 0.9);
  assert.equal(sA.tier, 'arterial');
  assert.equal(sB.tier, 'arterial');

  // Raised sidewalk along arterial mid-block vs ramped down to 0 at crosswalk/intersection
  const swSample = createCityRoadSample();
  net.sampleCityRoadInto(8.6, 48 + 20, swSample);
  assert.ok(swSample.sidewalkMask > 0.8);
  assert.ok(
    swSample.surfaceOffsetY > SIDEWALK_HEIGHT * 0.7 && swSample.surfaceOffsetY <= SIDEWALK_HEIGHT + 0.001,
    `Expected raised sidewalk height near ${SIDEWALK_HEIGHT}m, got ${swSample.surfaceOffsetY}`
  );

  const rampSample = createCityRoadSample();
  net.sampleCityRoadInto(0, 192, rampSample);
  assert.equal(rampSample.surfaceOffsetY, 0, 'Intersection carriageway must sit at 0 offset');

  // Sidewalk waypoint metadata available for future urban NPCs
  const wps = net.getSidewalkWaypointsInBounds(0, 0, 96, 96);
  assert.ok(wps.length >= 4);
});

test('Spawn (0, 2), starter NPCs, and essential streets stay completely clear of building colliders', () => {
  const hf = new TerrainHeightfield('KUROJI-CONTINENT-01');
  const buckets = createCityBuildingBuckets();

  // Build landmarks & nearby blocks around central Arrival Plaza
  for (const lm of CITY_LANDMARKS) {
    appendCityLandmark(lm, hf.getHeight(lm.x, lm.z), buckets);
  }
  for (let cx = -3; cx <= 3; cx++) {
    for (let cz = -3; cz <= 3; cz++) {
      const lots = hf.cityDistricts.getBlockLots(cx, cz);
      for (const lot of lots) {
        appendCityLotBuilding(lot, hf.getHeight(lot.x, lot.z), 'near', buckets);
      }
    }
  }

  const protectedPoints = [
    { label: 'spawn', x: 0, z: 2, minClear: 1.5 },
    { label: 'starter_guide', x: 1.85, z: -0.35, minClear: 1.2 },
    { label: 'capital_guard', x: -9.6, z: -10.2, minClear: 1.0 },
    { label: 'transit_tech', x: -9.6, z: 10.8, minClear: 1.0 },
    { label: 'north_arterial', x: 0, z: -40, minClear: 2.0 },
    { label: 'south_arterial', x: 0, z: 40, minClear: 2.0 },
    { label: 'east_arterial', x: 40, z: 0, minClear: 2.0 },
    { label: 'west_arterial', x: -40, z: 0, minClear: 2.0 },
  ];

  for (const pt of protectedPoints) {
    for (const obs of buckets.obstacles) {
      const d = Math.hypot(pt.x - obs.x, pt.z - obs.z);
      assert.ok(
        d > obs.radius + pt.minClear,
        `Collider at (${obs.x.toFixed(1)}, ${obs.z.toFixed(1)}, r=${obs.radius.toFixed(1)}) blocks ${pt.label} (${pt.x}, ${pt.z})`
      );
    }
  }

  // Dispose temporary test geometries
  for (const list of [
    buckets.concrete,
    buckets.metalGlass,
    buckets.roofSlate,
    buckets.crimsonTrim,
    buckets.windowWarm,
    buckets.windowCool,
    buckets.neonCyan,
    buckets.neonCrimson,
    buckets.neonAmber,
  ]) {
    for (const item of list) item.geometry.dispose();
  }
});

test('No city building spawns over deep water, no rural structure enters city, and outer world stays intact', () => {
  const hf = new TerrainHeightfield('KUROJI-CONTINENT-01');
  let cityLotsChecked = 0;

  for (let cx = CITY_MIN_CHUNK; cx <= CITY_MAX_CHUNK; cx++) {
    for (let cz = CITY_MIN_CHUNK; cz <= CITY_MAX_CHUNK; cz++) {
      // Zero rural structures inside reserved capital chunks
      assert.equal(
        hf.getChunkPropertySpec(cx, cz),
        null,
        `Rural structure must not spawn inside reserved city chunk (${cx}, ${cz})`
      );

      const lots = hf.cityDistricts.getBlockLots(cx, cz);
      for (const lot of lots) {
        if (lot.isPark) continue;
        cityLotsChecked++;
        const h = hf.getHeight(lot.x, lot.z);
        assert.ok(
          h > OPEN_WORLD_WATER_LEVEL + 0.5,
          `City building ${lot.id} must stand on dry ground (got h=${h.toFixed(2)})`
        );
        assert.ok(!hf.hydrology.isDeepWaterAt(lot.x, lot.z));
      }
    }
  }

  assert.ok(cityLotsChecked > 300, `Expected > 300 city lots across 24x24 grid (got ${cityLotsChecked})`);

  // Verify natural continent outside city remains untouched (e.g. Forest Mirror Lake & North snowy highlands)
  assert.ok(!hf.cityDistricts.isInsideCity(-690, 680));
  assert.ok(hf.hydrology.isInsideMainLake(-690, 680));
  assert.ok(!hf.cityDistricts.isInsideCity(0, -1100));
});

test('Minimap city district sampler emits valid district codes inside city and 0 outside', () => {
  const hf = new TerrainHeightfield('KUROJI-CONTINENT-01');
  const grid = new Uint8Array(MINIMAP_GRID_SIZE * MINIMAP_GRID_SIZE);

  sampleMinimapCityDistrictsInto(hf, 0, 0, 600, grid, MINIMAP_GRID_SIZE);
  let insideCells = 0;
  let outsideCells = 0;
  const distinctCodes = new Set<number>();

  for (let i = 0; i < grid.length; i++) {
    const v = grid[i];
    if (v === 0) {
      outsideCells++;
    } else {
      assert.ok(v >= 10 && v <= 15, `Invalid district minimap code ${v}`);
      distinctCodes.add(v);
      insideCells++;
    }
  }

  assert.ok(insideCells > 200 && outsideCells > 100);
  assert.equal(distinctCodes.size, 6, 'All 6 urban districts should appear in capital-wide minimap snapshot');
});
