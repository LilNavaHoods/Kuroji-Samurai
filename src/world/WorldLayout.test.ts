import assert from 'node:assert/strict';
import test from 'node:test';
import { PlayerMovement } from '../gameplay/player/PlayerMovement';
import {
  MINIMAP_CELL_WATER,
  MINIMAP_GRID_SIZE,
  sampleMinimapTopographyInto,
} from './MinimapTopography';
import {
  DEEP_WATER_MIN_DEPTH,
  OPEN_WORLD_WATER_LEVEL,
  SHALLOW_WATER_MAX_DEPTH,
  TerrainHeightfield,
  createTerrainSample,
} from './TerrainHeightfield';
import {
  CITY_RESERVATION_CHUNKS,
  CITY_RESERVATION_HALF_SPAN,
  CITY_RESERVATION_MAX_CHUNK,
  CITY_RESERVATION_MIN_CHUNK,
  CITY_RESERVATION_SIZE,
  DEFAULT_SPAWN_COORDS,
  WORLD_BOUNDS,
  WORLD_CHUNK_SIZE,
  WORLD_GRID_CHUNKS,
  WORLD_MAX_CHUNK,
  WORLD_MAX_COORD,
  WORLD_MIN_CHUNK,
  WORLD_MIN_COORD,
  WORLD_SIZE_METERS,
  collectBoundedChunkCoords,
  createContinentLayoutSample,
  createMacroRegionWeights,
  getCityReservationWeight,
  getMacroRegionWeightsInto,
  getRegionAt,
  isInsideChunkBounds,
  isInsideCityReservation,
  isInsideWorld,
  sampleCoastCliffiness,
  sampleCoastRadius,
  sampleCoastSignedDistance,
  sampleContinentLayoutInto,
  sampleContinentMask,
  worldToChunkIndex,
} from './WorldLayout';

test('WorldLayout exposes exact 4,608x4,608m (96x96 chunks) and 1,152x1,152m reserved capital bounds', () => {
  assert.equal(WORLD_CHUNK_SIZE, 48);
  assert.equal(WORLD_GRID_CHUNKS, 96);
  assert.equal(WORLD_SIZE_METERS, 4608);
  assert.equal(WORLD_MIN_COORD, -2304);
  assert.equal(WORLD_MAX_COORD, 2304);
  assert.equal(WORLD_MIN_CHUNK, -48);
  assert.equal(WORLD_MAX_CHUNK, 47);
  assert.equal(CITY_RESERVATION_CHUNKS, 24);
  assert.equal(CITY_RESERVATION_SIZE, 1152);
  assert.equal(CITY_RESERVATION_HALF_SPAN, 576);
  assert.equal(CITY_RESERVATION_MIN_CHUNK, -12);
  assert.equal(CITY_RESERVATION_MAX_CHUNK, 11);
  assert.equal(WORLD_BOUNDS.sizeMeters, 4608);

  // Exact world boundary corners & interior
  assert.equal(isInsideWorld(0, 0), true);
  assert.equal(isInsideWorld(-2304, -2304), true);
  assert.equal(isInsideWorld(2304, -2304), true);
  assert.equal(isInsideWorld(-2304, 2304), true);
  assert.equal(isInsideWorld(2304, 2304), true);

  // Immediately outside world rectangle
  assert.equal(isInsideWorld(-2304.01, 0), false);
  assert.equal(isInsideWorld(2304.01, 0), false);
  assert.equal(isInsideWorld(0, -2304.01), false);
  assert.equal(isInsideWorld(0, 2304.01), false);
  assert.equal(isInsideWorld(Number.NaN, 0), false);
  assert.equal(isInsideWorld(0, Number.POSITIVE_INFINITY), false);

  // Chunk index mapping and exact bounds [-48, 47]
  assert.equal(worldToChunkIndex(-2304), -48);
  assert.equal(worldToChunkIndex(-0.01), -1);
  assert.equal(worldToChunkIndex(0), 0);
  assert.equal(worldToChunkIndex(2303.99), 47);

  assert.equal(isInsideChunkBounds(-48, -48), true);
  assert.equal(isInsideChunkBounds(47, -48), true);
  assert.equal(isInsideChunkBounds(-48, 47), true);
  assert.equal(isInsideChunkBounds(47, 47), true);
  assert.equal(isInsideChunkBounds(-49, 0), false);
  assert.equal(isInsideChunkBounds(48, 0), false);
  assert.equal(isInsideChunkBounds(0, -49), false);
  assert.equal(isInsideChunkBounds(0, 48), false);
  assert.equal(isInsideChunkBounds(1.5, 0), false);
});

test('Bounded chunk window never requests or queues chunks outside [-48, 47], including all 4 world corners', () => {
  const cornerCenters: Array<[number, number]> = [
    [-48, -48],
    [47, -48],
    [-48, 47],
    [47, 47],
    [-55, -55], // out-of-bounds query must return empty cleanly
    [55, 55],
  ];

  for (const [cx, cz] of cornerCenters) {
    const windowCoords = collectBoundedChunkCoords(cx, cz, 2);
    for (const item of windowCoords) {
      assert.equal(
        isInsideChunkBounds(item.cx, item.cz),
        true,
        `chunk (${item.cx}, ${item.cz}) emitted for center (${cx}, ${cz}) is out of [-48, 47]`
      );
    }
    if (cx === -48 || cx === 47) {
      // Corner with activeRadius=2 has 3x3 = 9 valid chunks instead of 5x5 = 25
      assert.equal(windowCoords.length, 9, `corner (${cx}, ${cz}) with radius 2 should clamp to 9 valid chunks`);
    } else {
      assert.equal(windowCoords.length, 0, `far out-of-bounds center (${cx}, ${cz}) must yield 0 chunks`);
    }
  }
});

test('Irregular finite coastline varies organically (non-circular, non-square) with continuous deep ocean at all edges and corners', () => {
  const hf = new TerrainHeightfield('KUROJI-CONTINENT-M1');

  // Measure radii across 16 bearings around the continent
  const radii: number[] = [];
  for (let i = 0; i < 16; i++) {
    const theta = (i / 16) * Math.PI * 2;
    const r = sampleCoastRadius(theta, hf.seed);
    assert.ok(r > 1050 && r < 2160, `coast radius at bearing ${i} should stay well inside world bounds (got ${r})`);
    radii.push(r);
  }
  const minR = Math.min(...radii);
  const maxR = Math.max(...radii);
  assert.ok(
    maxR - minR > 220,
    `coastline must be organically irregular (bays & peninsulas), expected spread >220m, got ${(maxR - minR).toFixed(1)}m`
  );

  // Verify genuine mix of beach & cliff coastal character around perimeter
  let minCliff = 1;
  let maxCliff = 0;
  for (let i = 0; i < 16; i++) {
    const theta = (i / 16) * Math.PI * 2;
    const r = radii[i];
    const c = sampleCoastCliffiness(Math.cos(theta) * r, Math.sin(theta) * r, hf.seed);
    minCliff = Math.min(minCliff, c);
    maxCliff = Math.max(maxCliff, c);
  }
  assert.ok(maxCliff - minCliff > 0.25, 'coastline should vary between gentle beaches and steeper headlands');

  // Continuous deep ocean around all 4 edges, all 4 corners, and 8 compass bearings at ±2304m
  const perimeterPoints: Array<[number, number]> = [
    [-2304, -2304],
    [2304, -2304],
    [-2304, 2304],
    [2304, 2304],
    [-2304, 0],
    [2304, 0],
    [0, -2304],
    [0, 2304],
    [-2200, -1200],
    [2200, 1200],
    [1200, -2200],
    [-1200, 2200],
  ];

  for (const [x, z] of perimeterPoints) {
    const sdf = hf.sampleCoastSignedDistance(x, z);
    const mask = hf.sampleContinentMask(x, z);
    const h = hf.getHeight(x, z);
    assert.ok(sdf < -50, `perimeter (${x}, ${z}) must be offshore ocean (got sdf=${sdf.toFixed(1)})`);
    assert.ok(mask < 0.01, `perimeter (${x}, ${z}) continentMask must be ~0 (got ${mask})`);
    assert.ok(
      h < OPEN_WORLD_WATER_LEVEL - DEEP_WATER_MIN_DEPTH,
      `perimeter (${x}, ${z}) must be deep ocean below walkable depth (got h=${h.toFixed(2)})`
    );
    assert.equal(getRegionAt(x, z, hf.seed), 'ocean');
  }
});

test('Height and normal remain C1-continuous across chunk boundaries near capital, inland, and coastline', () => {
  const hf = new TerrainHeightfield('KUROJI-CONTINENT-M1');
  const sA = createTerrainSample();
  const sB = createTerrainSample();
  const eps = 1e-3;

  // Test chunk borders across capital edge (576 = 12*48), mid-continent (960 = 20*48), and coast zone (1440 = 30*48)
  const chunkBorders = [-1440, -960, -576, 0, 576, 960, 1440];
  for (const b of chunkBorders) {
    for (let t = -1600; t <= 1600; t += 80) {
      // Vertical border x = b
      hf.sampleTerrainInto(b - eps, t, sA);
      hf.sampleTerrainInto(b + eps, t, sB);
      assert.ok(
        Math.abs(sA.height - sB.height) < 0.015,
        `height seam across x=${b} at z=${t}: ${sA.height} vs ${sB.height}`
      );
      const nDiffX = Math.hypot(sA.normalX - sB.normalX, sA.normalY - sB.normalY, sA.normalZ - sB.normalZ);
      assert.ok(nDiffX < 0.02, `normal seam across x=${b} at z=${t}: diff=${nDiffX}`);

      // Horizontal border z = b
      hf.sampleTerrainInto(t, b - eps, sA);
      hf.sampleTerrainInto(t, b + eps, sB);
      assert.ok(
        Math.abs(sA.height - sB.height) < 0.015,
        `height seam across z=${b} at x=${t}: ${sA.height} vs ${sB.height}`
      );
      const nDiffZ = Math.hypot(sA.normalX - sB.normalX, sA.normalY - sB.normalY, sA.normalZ - sB.normalZ);
      assert.ok(nDiffZ < 0.02, `normal seam across z=${b} at x=${t}: diff=${nDiffZ}`);
    }
  }
});

test('Central 1,152x1,152m reserved capital area stays dry, gently graded, keeps spawn (0, 2) safe, and receives ZERO random rural structures', () => {
  const seeds = ['KUROJI-7713', 'SHOGUN-2026', 'CONTINENT-ALPHA', 'RONIN-4096'];

  for (const seed of seeds) {
    const hf = new TerrainHeightfield(seed);

    // Spawn (0, 2) preserved and safe
    const spawn = hf.getSafeSpawnPoint();
    assert.equal(spawn.x, DEFAULT_SPAWN_COORDS.x);
    assert.equal(spawn.z, DEFAULT_SPAWN_COORDS.z);
    assert.ok(spawn.y > OPEN_WORLD_WATER_LEVEL + 2.0, `spawn must be dry plateau for ${seed}`);
    assert.equal(isInsideCityReservation(spawn.x, spawn.z), true);
    assert.equal(getCityReservationWeight(spawn.x, spawn.z), 1.0);
    assert.equal(getRegionAt(spawn.x, spawn.z, hf.seed), 'capital_core');

    // Every chunk inside the 24×24 reserved capital grid [-12, 11] gets ZERO random rural properties
    for (let cz = CITY_RESERVATION_MIN_CHUNK; cz <= CITY_RESERVATION_MAX_CHUNK; cz++) {
      for (let cx = CITY_RESERVATION_MIN_CHUNK; cx <= CITY_RESERVATION_MAX_CHUNK; cx++) {
        const spec = hf.getChunkPropertySpec(cx, cz);
        assert.equal(
          spec,
          null,
          `seed ${seed}: reserved capital chunk (${cx}, ${cz}) must not receive rural structure ${spec?.archetype}`
        );
      }
    }

    // Sample interior of reserved zone: must stay completely dry and relatively flat
    for (let x = -500; x <= 500; x += 100) {
      for (let z = -500; z <= 500; z += 100) {
        const h = hf.getHeight(x, z);
        assert.ok(
          h > OPEN_WORLD_WATER_LEVEL + 1.5 && h < OPEN_WORLD_WATER_LEVEL + 4.5,
          `reserved capital at (${x}, ${z}) should be dry and gently leveled (got h=${h.toFixed(2)})`
        );
      }
    }
  }
});

test('Player cannot escape continent via walking, sprinting, jumping, dashing, or extreme world-bound impulses', () => {
  const hf = new TerrainHeightfield('KUROJI-CONTINENT-M1');

  // 1. Walk/sprint/dash directly toward the eastern coastline -> deep ocean blocks naturally without teleporting
  const eastCoastR = sampleCoastRadius(0, hf.seed);
  const startX = eastCoastR - 35;
  const mover = new PlayerMovement(
    { x: startX, y: hf.getHeight(startX, 0), z: 0 },
    (x, z) => hf.getHeight(x, z),
    [],
    { walkSpeed: 5.4, runSpeed: 9.2 },
    {
      infiniteWorld: false,
      worldBounds: {
        minX: WORLD_MIN_COORD,
        maxX: WORLD_MAX_COORD,
        minZ: WORLD_MIN_COORD,
        maxZ: WORLD_MAX_COORD,
      },
      maxClimbSlope: 1.05,
      waterLevel: OPEN_WORLD_WATER_LEVEL,
      maxShallowWaterDepth: SHALLOW_WATER_MAX_DEPTH,
      maxWadeableWaterDepth: DEEP_WATER_MIN_DEPTH,
      minWalkableHeight: OPEN_WORLD_WATER_LEVEL - DEEP_WATER_MIN_DEPTH,
    }
  );

  let maxStepJump = 0;
  for (let i = 0; i < 400; i++) {
    const prevX = mover.position.x;
    const prevZ = mover.position.z;
    mover.step(0.04, {
      forwardAxis: 0,
      rightAxis: 1,
      cameraYaw: 0,
      wantsSprint: true,
      canSprint: true,
      wantsJump: i % 35 === 0,
      wantsDash: i % 25 === 0,
      canDash: true,
      lungeImpulse: i % 20 === 0 ? 12 : 0,
      aimYaw: Math.PI * 0.5,
    });
    const stepDelta = Math.hypot(mover.position.x - prevX, mover.position.z - prevZ);
    maxStepJump = Math.max(maxStepJump, stepDelta);

    assert.equal(isInsideWorld(mover.position.x, mover.position.z), true);
    const groundY = hf.getHeight(mover.position.x, mover.position.z);
    assert.ok(
      groundY >= OPEN_WORLD_WATER_LEVEL - DEEP_WATER_MIN_DEPTH - 0.15,
      `player entered deep ocean at x=${mover.position.x.toFixed(1)}, groundY=${groundY.toFixed(2)}`
    );
  }
  assert.ok(maxStepJump < 2.0, `containment must never abruptly teleport player (maxStep=${maxStepJump.toFixed(2)}m)`);
  assert.ok(mover.position.x < WORLD_MAX_COORD - 100, 'natural deep ocean stops player well before world border');

  // 2. Fallback soft clamp at extreme world border [-2304, +2304] even on flat synthetic terrain
  const borderMover = new PlayerMovement(
    { x: WORLD_MAX_COORD - 2, y: 0, z: WORLD_MIN_COORD + 2 },
    () => 0,
    [],
    { walkSpeed: 5.4, runSpeed: 9.2 },
    {
      infiniteWorld: false,
      worldBounds: {
        minX: WORLD_MIN_COORD,
        maxX: WORLD_MAX_COORD,
        minZ: WORLD_MIN_COORD,
        maxZ: WORLD_MAX_COORD,
      },
    }
  );
  for (let i = 0; i < 120; i++) {
    borderMover.step(0.04, {
      forwardAxis: 1, // -Z (toward WORLD_MIN_COORD)
      rightAxis: 1, // +X (toward WORLD_MAX_COORD)
      cameraYaw: 0,
      wantsSprint: true,
      canSprint: true,
      wantsJump: false,
      wantsDash: i % 25 === 0,
      canDash: true,
    });
    assert.equal(isInsideWorld(borderMover.position.x, borderMover.position.z), true);
  }
});

test('Seed determinism: identical seed gives identical continent; distinct seeds give distinct coastlines', () => {
  const a1 = new TerrainHeightfield('SEED-ALPHA-2026');
  const a2 = new TerrainHeightfield('SEED-ALPHA-2026');
  const b = new TerrainHeightfield('SEED-BETA-9999');

  const sampleA1 = createContinentLayoutSample();
  const sampleA2 = createContinentLayoutSample();
  const sampleB = createContinentLayoutSample();
  const weights = createMacroRegionWeights();

  let coastDiffCount = 0;
  for (let i = 0; i < 16; i++) {
    const theta = (i / 16) * Math.PI * 2;
    const x = Math.cos(theta) * 1650;
    const z = Math.sin(theta) * 1650;

    sampleContinentLayoutInto(x, z, a1.seed, sampleA1);
    sampleContinentLayoutInto(x, z, a2.seed, sampleA2);
    sampleContinentLayoutInto(x, z, b.seed, sampleB);

    assert.deepEqual(sampleA1, sampleA2, 'identical seeds must produce bit-identical layout samples');
    assert.equal(a1.getHeight(x, z), a2.getHeight(x, z), 'identical seeds must produce identical terrain heights');
    if (Math.abs(sampleA1.coastSignedDistance - sampleB.coastSignedDistance) > 25) {
      coastDiffCount++;
    }

    getMacroRegionWeightsInto(x, z, a1.seed, weights);
    const sum =
      weights.capital_core + weights.north + weights.south + weights.east + weights.west + weights.ocean;
    assert.ok(Math.abs(sum - 1.0) < 1e-5, `macro-region weights must sum to 1 (got ${sum})`);
  }

  assert.ok(coastDiffCount >= 6, `distinct seeds should produce genuinely distinct coastlines (differed on ${coastDiffCount}/16 probes)`);
  assert.equal(sampleCoastSignedDistance(0, 0, a1.seed), sampleCoastSignedDistance(0, 0, a2.seed));
  assert.ok(sampleContinentMask(0, 0, b.seed) > 0.99);
});

test('Macro-regions cover capital_core, north, south, east, west, and ocean coherently for Module 2', () => {
  const seed = 7713;
  assert.equal(getRegionAt(0, 0, seed), 'capital_core');
  assert.equal(getRegionAt(0, -1100, seed), 'north');
  assert.equal(getRegionAt(0, 1100, seed), 'south');
  assert.equal(getRegionAt(1100, 0, seed), 'east');
  assert.equal(getRegionAt(-1100, 0, seed), 'west');
  assert.equal(getRegionAt(2304, 2304, seed), 'ocean');
  assert.equal(getRegionAt(2500, 0, seed), 'ocean');
});

test('Minimap topography classifies out-of-world and offshore coordinates as oceanic water with zero allocations', () => {
  const hf = new TerrainHeightfield('KUROJI-CONTINENT-M1');
  const grid = new Uint8Array(MINIMAP_GRID_SIZE * MINIMAP_GRID_SIZE);
  const scratch = createTerrainSample();

  // Sample centered right on the far world corner (2304, 2304)
  sampleMinimapTopographyInto(hf, WORLD_MAX_COORD, WORLD_MAX_COORD, 128, grid, scratch);
  for (let i = 0; i < grid.length; i++) {
    assert.equal(grid[i], MINIMAP_CELL_WATER, 'world corner and beyond must render as oceanic water on minimap');
  }
});
