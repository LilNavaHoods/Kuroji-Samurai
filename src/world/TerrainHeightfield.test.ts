import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_BIOME_IDS,
  BiomeId,
  classifyBiome,
  createBiomeWeights,
} from './BiomeSystem';
import {
  DEEP_WATER_MIN_DEPTH,
  OPEN_WORLD_CHUNK_SIZE,
  OPEN_WORLD_WATER_LEVEL,
  SHALLOW_WATER_MAX_DEPTH,
  TerrainHeightfield,
  createTerrainSample,
} from './TerrainHeightfield';
import { evaluateSpline, parseWorldSeed } from './WorldSeed';
import { PlayerMovement } from '../gameplay/player/PlayerMovement';

test('WorldSeed spline evaluator and TerrainHeightfield are 100% deterministic and diverge across seeds', () => {
  assert.equal(parseWorldSeed('KUROJI-7713'), parseWorldSeed('KUROJI-7713'));
  assert.notEqual(parseWorldSeed('KUROJI-7713'), parseWorldSeed('KUROJI-9999'));

  // Spline monotonicity and endpoint clamping
  const xs = [-1, 0, 1];
  const ys = [-2, 1, 5];
  assert.equal(evaluateSpline(-2, xs, ys), -2);
  assert.equal(evaluateSpline(-1, xs, ys), -2);
  assert.equal(evaluateSpline(0, xs, ys), 1);
  assert.equal(evaluateSpline(1, xs, ys), 5);
  assert.equal(evaluateSpline(2, xs, ys), 5);
  assert.ok(evaluateSpline(0.5, xs, ys) > 1 && evaluateSpline(0.5, xs, ys) < 5);

  const fieldA = new TerrainHeightfield('KUROJI-7713');
  const fieldB = new TerrainHeightfield('KUROJI-7713');
  const fieldC = new TerrainHeightfield('SHOGUN-2026');

  const coords: Array<[number, number]> = [
    [0, 0],
    [14.5, -22.2],
    [-85.1, 41.7],
    [124.0, 96.3],
    [240.0, -180.0],
  ];

  let anyDifferent = false;
  for (const [x, z] of coords) {
    const a = fieldA.sampleTerrain(x, z);
    const b = fieldB.sampleTerrain(x, z);
    const c = fieldC.sampleTerrain(x, z);

    assert.equal(a.height, b.height);
    assert.equal(a.waterDepth, b.waterDepth);
    assert.equal(a.isShallowWater, b.isShallowWater);
    assert.equal(a.isDeepWater, b.isDeepWater);
    assert.equal(a.biome, b.biome);
    assert.equal(a.surfaceType, b.surfaceType);
    assert.equal(a.roadWeight, b.roadWeight);
    assert.equal(a.propertyId, b.propertyId);

    if (Math.abs(a.height - c.height) > 0.05) {
      anyDifferent = true;
    }
  }
  assert.ok(anyDifferent, 'expected distinct world seeds to generate distinct terrain elevations');
});

test('Continuous continent: >= 75% of 20x20 samples across 600x600m are traversable dry land or shallow water (no isolated archipelago)', () => {
  const seeds = ['KUROJI-7713', 'SHOGUN-2026', 'MISTY-0001', 'HIGHLAND-42'];
  const sampleScratch = createTerrainSample();

  for (const seed of seeds) {
    const field = new TerrainHeightfield(seed);
    let total = 0;
    let dryCount = 0;
    let shallowCount = 0;
    let deepCount = 0;

    // 20x20 grid spanning 600x600m centered at origin (-300..+300)
    const gridN = 20;
    const span = 600;
    const step = span / (gridN - 1);

    for (let ix = 0; ix < gridN; ix++) {
      for (let iz = 0; iz < gridN; iz++) {
        const x = -span * 0.5 + ix * step;
        const z = -span * 0.5 + iz * step;
        const s = field.sampleTerrainInto(x, z, sampleScratch);
        total++;

        if (!s.isWater) {
          dryCount++;
        } else if (s.waterDepth <= DEEP_WATER_MIN_DEPTH) {
          shallowCount++;
        } else {
          deepCount++;
        }
      }
    }

    const traversableRatio = (dryCount + shallowCount) / total;
    const dryRatio = dryCount / total;
    assert.ok(
      traversableRatio >= 0.75,
      `seed ${seed}: expected >= 75% traversable terrain in 600x600m, got ${(traversableRatio * 100).toFixed(1)}% (dry=${(dryRatio * 100).toFixed(1)}%, shallow=${((shallowCount / total) * 100).toFixed(1)}%, deep=${((deepCount / total) * 100).toFixed(1)}%)`
    );
    assert.ok(
      dryRatio >= 0.68,
      `seed ${seed}: expected predominantly dry continuous continent (>= 68%), got ${(dryRatio * 100).toFixed(1)}%`
    );
  }
});

test('BiomeSystem classifies all 4 continuous biomes coherently with normalized weights and all 4 appear in the world', () => {
  // Direct unit classification checks
  assert.equal(classifyBiome(0.25, -0.55, 0.05, 0.55, 0.0), 'moonlit_plains');
  assert.equal(classifyBiome(-0.35, 0.60, 0.10, 0.05, 0.0), 'shadow_forest');
  assert.equal(classifyBiome(-0.10, -0.10, 0.65, -0.60, 0.0), 'highland_cliffs');
  assert.equal(classifyBiome(0.0, 0.45, -0.35, 0.40, 0.85), 'misty_wetlands');

  const field = new TerrainHeightfield('KUROJI-7713');
  const seen = new Set<BiomeId>();
  const weights = createBiomeWeights();
  const sampleScratch = createTerrainSample();

  for (let x = -600; x <= 600; x += 30) {
    for (let z = -600; z <= 600; z += 30) {
      const s = field.sampleTerrainInto(x, z, sampleScratch);
      seen.add(s.biome);
      field.sampleBiomeWeightsInto(x, z, weights);
      const sum =
        weights.moonlit_plains +
        weights.shadow_forest +
        weights.highland_cliffs +
        weights.misty_wetlands;
      assert.ok(Math.abs(sum - 1.0) < 1e-5, `biome weights must sum to 1, got ${sum}`);
    }
  }

  for (const id of ALL_BIOME_IDS) {
    assert.ok(
      seen.has(id),
      `expected biome '${id}' to be present across open world; saw: ${Array.from(seen).join(', ')}`
    );
  }
});

test('Sinuous rivers carve shallow wadeable channels (0.15m - 0.55m depth) through the continent', () => {
  const field = new TerrainHeightfield('KUROJI-7713');
  const scratch = createTerrainSample();
  let shallowRiverHits = 0;

  for (let x = -360; x <= 360; x += 6) {
    for (let z = -360; z <= 360; z += 6) {
      const s = field.sampleTerrainInto(x, z, scratch);
      if (s.isShallowWater && s.waterDepth >= 0.12 && s.waterDepth <= SHALLOW_WATER_MAX_DEPTH) {
        shallowRiverHits++;
      }
    }
  }

  assert.ok(
    shallowRiverHits >= 15,
    `expected continuous shallow wadeable rivers across continent, found only ${shallowRiverHits} shallow water hits`
  );
});

test('Property flattening pads guarantee completely flat interiors and smooth transitions across borders', () => {
  const field = new TerrainHeightfield('KUROJI-7713');
  const starterProp = field.getChunkPropertySpec(0, 0);
  assert.ok(starterProp, 'spawn chunk (0,0) must contain a guaranteed starter property');
  assert.ok(
    starterProp.padHeight > OPEN_WORLD_WATER_LEVEL + 0.5,
    'starter property pad must sit safely above water level'
  );

  let minInterior = Infinity;
  let maxInterior = -Infinity;
  for (let i = 0; i < 16; i++) {
    const angle = (i / 16) * Math.PI * 2;
    const r = starterProp.innerRadius * (i % 2 === 0 ? 0.35 : 0.92);
    const sx = starterProp.centerX + Math.cos(angle) * r;
    const sz = starterProp.centerZ + Math.sin(angle) * r;
    const sample = field.sampleTerrain(sx, sz);
    minInterior = Math.min(minInterior, sample.height);
    maxInterior = Math.max(maxInterior, sample.height);
    assert.equal(sample.propertyId, starterProp.id);
    assert.equal(sample.surfaceType, 'stone');
    assert.ok(sample.padBlend >= 0.99);
  }
  assert.ok(
    maxInterior - minInterior < 1e-4,
    `expected flat interior pad, got variance ${maxInterior - minInterior}`
  );

  let prevH = field.getHeight(starterProp.centerX + starterProp.innerRadius, starterProp.centerZ);
  const steps = 20;
  const dr = (starterProp.outerRadius - starterProp.innerRadius) / steps;
  for (let s = 1; s <= steps; s++) {
    const r = starterProp.innerRadius + s * dr;
    const h = field.getHeight(starterProp.centerX + r, starterProp.centerZ);
    const stepSlope = Math.abs(h - prevH) / dr;
    assert.ok(
      stepSlope < 1.8,
      `pad transition step at r=${r.toFixed(2)} too abrupt (slope=${stepSlope.toFixed(2)})`
    );
    prevH = h;
  }
});

test('TerrainHeightfield produces genuine multi-meter relief, valid unit normals, and zero-alloc sampleTerrainInto', () => {
  const field = new TerrainHeightfield('KUROJI-7713');
  let minH = Infinity;
  let maxH = -Infinity;
  const out = createTerrainSample();

  for (let x = -240; x <= 240; x += 10) {
    for (let z = -240; z <= 240; z += 10) {
      const s = field.sampleTerrainInto(x, z, out);
      assert.equal(s, out, 'sampleTerrainInto must reuse caller buffer with zero allocation');
      minH = Math.min(minH, s.height);
      maxH = Math.max(maxH, s.height);
      const nLen = Math.hypot(s.normal.x, s.normal.y, s.normal.z);
      assert.ok(Math.abs(nLen - 1) < 1e-4, `normal must be unit length, got ${nLen}`);
      assert.ok(s.normal.y > 0, 'terrain normal Y must point upward');
      assert.equal(s.normalX, s.normal.x);
      assert.equal(s.normalY, s.normal.y);
      assert.equal(s.normalZ, s.normal.z);
      assert.equal(s.roadMask, s.roadWeight);
    }
  }

  assert.ok(
    maxH - minH > 4.0,
    `expected meaningful topographic elevation range (>4m), got ${(maxH - minH).toFixed(2)}m`
  );
  assert.equal(OPEN_WORLD_CHUNK_SIZE, 48);
});

test('PlayerMovement allows free walking & sprinting across shallow water (~15% slower) while blocking deep water (>1.2m)', () => {
  const waterLevel = 0.0;
  // Smooth riverbanks sloping into a 0.45m shallow river (x in [5..12]), then dry bank (14..20), then deep lake (x > 20)
  const heightFn = (x: number, _z: number): number => {
    if (x < 3) return 0.5;
    if (x < 5) return 0.5 - ((x - 3) / 2) * 0.95; // gentle entry slope
    if (x <= 12) return -0.45; // 0.45m shallow river
    if (x < 14) return -0.45 + ((x - 12) / 2) * 0.95; // gentle exit slope
    if (x <= 20) return 0.5;
    return -1.8; // 1.8m deep water (> 1.2m)
  };

  const move = new PlayerMovement(
    { x: 0, y: 0.5, z: 0 },
    heightFn,
    [],
    { walkSpeed: 6.0, runSpeed: 10.0, acceleration: 80.0 },
    {
      infiniteWorld: true,
      waterLevel,
      maxShallowWaterDepth: 0.75,
      maxWadeableWaterDepth: 1.2,
      shallowWaterSpeedScale: 0.85,
      maxClimbSlope: 1.5,
    }
  );

  // Sprint across the shallow river from x = 0 toward x = 18
  let observedShallowSpeed = 0;
  let sawShallowFlag = false;
  for (let i = 0; i < 80; i++) {
    const res = move.step(0.03, {
      forwardAxis: 0,
      rightAxis: 1,
      cameraYaw: 0,
      wantsSprint: true,
      canSprint: true,
      wantsJump: false,
    });
    if (move.position.x > 6 && move.position.x < 12) {
      observedShallowSpeed = Math.max(observedShallowSpeed, res.horizontalSpeed);
      if (res.isInShallowWater) sawShallowFlag = true;
    }
  }

  assert.ok(sawShallowFlag, 'expected MovementStepResult.isInShallowWater to trigger inside 0.45m river');
  assert.ok(
    observedShallowSpeed > 7.8 && observedShallowSpeed < 9.0,
    `expected ~15% speed reduction in shallow river (~8.5 m/s of 10.0 m/s), got ${observedShallowSpeed.toFixed(2)}`
  );
  assert.ok(
    move.position.x > 14.5,
    `player must cross shallow river freely onto opposite bank, got x=${move.position.x.toFixed(2)}`
  );
  assert.ok(
    move.position.x <= 20.3,
    `deep water guard (> 1.2m) must stop player before deep lake at x > 20, got x=${move.position.x.toFixed(2)}`
  );

  // Move far along -Z beyond 28m finite clamp to confirm infiniteWorld works
  for (let i = 0; i < 180; i++) {
    move.step(0.04, {
      forwardAxis: 1,
      rightAxis: 0,
      cameraYaw: 0,
      wantsSprint: false,
      canSprint: true,
      wantsJump: false,
    });
  }
  assert.ok(
    move.position.z < -35,
    `expected infiniteWorld movement past 28m clamp, got z=${move.position.z}`
  );
});

test('Chunk borders have exact height & normal continuity (zero seams, zero NaNs)', () => {
  const field = new TerrainHeightfield('KUROJI-7713');
  const boundaries = [-OPEN_WORLD_CHUNK_SIZE, 0, OPEN_WORLD_CHUNK_SIZE, OPEN_WORLD_CHUNK_SIZE * 2];

  for (const bx of boundaries) {
    for (let z = -64; z <= 64; z += 4) {
      const left = field.sampleTerrain(bx - 1e-4, z);
      const exact = field.sampleTerrain(bx, z);
      const right = field.sampleTerrain(bx + 1e-4, z);

      assert.ok(Number.isFinite(exact.height) && Number.isFinite(exact.normal.x));
      assert.ok(Number.isFinite(exact.normal.y) && Number.isFinite(exact.normal.z));
      assert.ok(Number.isFinite(exact.roadWeight));

      assert.ok(
        Math.abs(left.height - exact.height) < 0.002 && Math.abs(right.height - exact.height) < 0.002,
        `height seam detected at x=${bx}, z=${z}`
      );
      assert.ok(
        Math.hypot(left.normal.x - right.normal.x, left.normal.y - right.normal.y, left.normal.z - right.normal.z) < 0.01,
        `normal seam detected at x=${bx}, z=${z}`
      );
    }
  }

  for (const bz of boundaries) {
    for (let x = -64; x <= 64; x += 4) {
      const back = field.sampleTerrain(x, bz - 1e-4);
      const exact = field.sampleTerrain(x, bz);
      const front = field.sampleTerrain(x, bz + 1e-4);

      assert.ok(
        Math.abs(back.height - exact.height) < 0.002 && Math.abs(front.height - exact.height) < 0.002,
        `height seam detected at x=${x}, z=${bz}`
      );
      assert.ok(
        Math.hypot(back.normal.x - front.normal.x, back.normal.y - front.normal.y, back.normal.z - front.normal.z) < 0.01,
        `normal seam detected at x=${x}, z=${bz}`
      );
    }
  }
});

test('Procedural roadWeight connects spawn to starter estate and connects neighboring estates seamlessly', () => {
  const field = new TerrainHeightfield('KUROJI-7713');
  const starter = field.getChunkPropertySpec(0, 0);
  assert.ok(starter);

  const gateX = starter.centerX;
  const gateZ = starter.centerZ + (starter.innerRadius - 0.8);
  let maxMaskNearMid = 0;
  for (let offset = -5; offset <= 5; offset += 0.5) {
    const mx = gateX * 0.5 + offset;
    const mz = (2.0 + gateZ) * 0.5;
    maxMaskNearMid = Math.max(maxMaskNearMid, field.sampleRoadMask(mx, mz));
  }
  assert.ok(
    maxMaskNearMid > 0.75,
    `expected continuous trail connecting spawn to starter estate, maxRoadMask=${maxMaskNearMid.toFixed(2)}`
  );

  for (let z = -48; z <= 48; z += 4) {
    const a = field.sampleRoadMask(OPEN_WORLD_CHUNK_SIZE - 1e-3, z);
    const b = field.sampleRoadMask(OPEN_WORLD_CHUNK_SIZE + 1e-3, z);
    assert.ok(Math.abs(a - b) < 0.05, `roadMask discontinuity across x=48 at z=${z}: ${a} vs ${b}`);
  }
});

test('All arbitrary WorldSeeds guarantee dry safe spawn above water level and distinct relief', () => {
  const seeds = ['KUROJI-7713', 'SHOGUN-2026', 'MISTY-0001', 'RIVER-99', 'HIGHLAND-42', 'BAMBOO-88'];
  const sampledHeights = new Set<string>();

  for (const seed of seeds) {
    const field = new TerrainHeightfield(seed);
    const spawn = field.getSafeSpawnPoint();
    const spawnSample = field.sampleTerrain(spawn.x, spawn.z);

    assert.ok(Number.isFinite(spawn.y), `spawn Y must be finite for seed ${seed}`);
    assert.ok(
      spawn.y > OPEN_WORLD_WATER_LEVEL + 0.6,
      `spawn must be dry above water for seed ${seed}, got y=${spawn.y.toFixed(2)}`
    );
    assert.equal(spawnSample.isWater, false, `spawn must not be water for seed ${seed}`);

    const starter = field.getChunkPropertySpec(0, 0);
    assert.ok(starter, `seed ${seed} must have a starter estate`);
    assert.ok(
      starter.padHeight > OPEN_WORLD_WATER_LEVEL + 0.5,
      `starter estate must be dry for seed ${seed}`
    );

    sampledHeights.add(field.getHeight(74, -58).toFixed(2));
  }

  assert.ok(
    sampledHeights.size >= 5,
    `expected distinct seeds to produce genuinely distinct worlds, got ${sampledHeights.size} unique heights`
  );
});

test('Running straight across 3+ chunks (>144m) on real heightfield traverses continuous land and crosses shallow rivers freely', () => {
  const field = new TerrainHeightfield('KUROJI-7713');
  const spawn = field.getSafeSpawnPoint();
  const move = new PlayerMovement(
    { x: spawn.x, y: spawn.y, z: spawn.z },
    (x, z) => field.getHeight(x, z),
    [],
    { walkSpeed: 5.4, runSpeed: 9.2 },
    {
      infiniteWorld: true,
      maxClimbSlope: 1.05,
      waterLevel: OPEN_WORLD_WATER_LEVEL,
      maxShallowWaterDepth: SHALLOW_WATER_MAX_DEPTH,
      maxWadeableWaterDepth: DEEP_WATER_MIN_DEPTH,
      shallowWaterSpeedScale: 0.85,
      minWalkableHeight: OPEN_WORLD_WATER_LEVEL - DEEP_WATER_MIN_DEPTH,
    }
  );

  // Sprint straight north (-Z) for 22 seconds (~200m = >4 chunks)
  for (let i = 0; i < 550; i++) {
    move.step(0.04, {
      forwardAxis: 1,
      rightAxis: 0,
      cameraYaw: 0,
      wantsSprint: true,
      canSprint: true,
      wantsJump: false,
    });
  }
  const distTravelled = Math.hypot(move.position.x - spawn.x, move.position.z - spawn.z);
  assert.ok(
    distTravelled >= OPEN_WORLD_CHUNK_SIZE * 3,
    `expected uninterrupted straight-line sprint >= 144m (3 chunks), reached only ${distTravelled.toFixed(1)}m`
  );

  // Locate a real procedurally-carved shallow river point and verify bank-to-bank wading traversal
  const scratch = createTerrainSample();
  let riverX = NaN;
  let riverZ = NaN;
  for (let x = -240; x <= 240 && Number.isNaN(riverX); x += 4) {
    for (let z = -240; z <= 240; z += 4) {
      const s = field.sampleTerrainInto(x, z, scratch);
      if (s.isShallowWater && s.waterDepth >= 0.18 && s.waterDepth <= 0.55) {
        // Ensure dry banks exist along +-X within 16m
        const bankL = field.sampleTerrain(x - 16, z);
        const bankR = field.sampleTerrain(x + 16, z);
        if (!bankL.isWater && !bankR.isWater) {
          riverX = x;
          riverZ = z;
          break;
        }
      }
    }
  }
  assert.ok(Number.isFinite(riverX), 'expected to locate a procedural shallow river with dry banks');

  const riverMover = new PlayerMovement(
    { x: riverX - 16, y: field.getHeight(riverX - 16, riverZ), z: riverZ },
    (x, z) => field.getHeight(x, z),
    [],
    { walkSpeed: 5.4, runSpeed: 9.2 },
    {
      infiniteWorld: true,
      maxClimbSlope: 1.05,
      waterLevel: OPEN_WORLD_WATER_LEVEL,
      maxShallowWaterDepth: SHALLOW_WATER_MAX_DEPTH,
      maxWadeableWaterDepth: DEEP_WATER_MIN_DEPTH,
      shallowWaterSpeedScale: 0.85,
      minWalkableHeight: OPEN_WORLD_WATER_LEVEL - DEEP_WATER_MIN_DEPTH,
    }
  );

  let enteredShallowRiver = false;
  for (let i = 0; i < 140; i++) {
    const step = riverMover.step(0.04, {
      forwardAxis: 0,
      rightAxis: 1,
      cameraYaw: 0,
      wantsSprint: true,
      canSprint: true,
      wantsJump: false,
    });
    if (step.isInShallowWater) enteredShallowRiver = true;
  }

  assert.ok(enteredShallowRiver, 'expected player to wade through real procedural shallow river');
  assert.ok(
    riverMover.position.x > riverX + 12,
    `expected player to emerge onto opposite dry bank past x=${(riverX + 12).toFixed(1)}, got x=${riverMover.position.x.toFixed(1)}`
  );
});

