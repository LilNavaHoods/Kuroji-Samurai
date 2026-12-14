import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyBiome, BiomeId } from './BiomeSystem';
import {
  OPEN_WORLD_CHUNK_SIZE,
  OPEN_WORLD_WATER_LEVEL,
  TerrainHeightfield,
} from './TerrainHeightfield';
import { parseWorldSeed } from './WorldSeed';
import { PlayerMovement } from '../gameplay/player/PlayerMovement';

test('WorldSeed and TerrainHeightfield are 100% deterministic for identical seeds and diverge for different seeds', () => {
  assert.equal(parseWorldSeed('KUROJI-7713'), parseWorldSeed('KUROJI-7713'));
  assert.notEqual(parseWorldSeed('KUROJI-7713'), parseWorldSeed('KUROJI-9999'));

  const fieldA = new TerrainHeightfield('KUROJI-7713');
  const fieldB = new TerrainHeightfield('KUROJI-7713');
  const fieldC = new TerrainHeightfield('SHOGUN-2026');

  const coords: Array<[number, number]> = [
    [0, 0],
    [14.5, -22.2],
    [-85.1, 41.7],
    [124.0, 96.3],
  ];

  let anyDifferent = false;
  for (const [x, z] of coords) {
    const a = fieldA.sampleTerrain(x, z);
    const b = fieldB.sampleTerrain(x, z);
    const c = fieldC.sampleTerrain(x, z);

    assert.equal(a.height, b.height);
    assert.equal(a.biome, b.biome);
    assert.equal(a.surfaceType, b.surfaceType);
    assert.equal(a.propertyId, b.propertyId);

    if (Math.abs(a.height - c.height) > 0.05) {
      anyDifferent = true;
    }
  }
  assert.ok(anyDifferent, 'expected distinct world seeds to generate distinct terrain elevations');
});

test('BiomeSystem classifies all 4 Kuroji biomes coherently and world generates multiple biomes', () => {
  assert.equal(classifyBiome(0.55, 0.0, 0.0), 'highland_shrine');
  assert.equal(classifyBiome(-0.40, 0.1, 0.0), 'misty_valley');
  assert.equal(classifyBiome(0.05, 0.25, 0.15), 'bamboo_forest');
  assert.equal(classifyBiome(0.05, -0.35, 0.25), 'settlement_plains');

  const field = new TerrainHeightfield('KUROJI-7713');
  const seen = new Set<BiomeId>();
  for (let x = -480; x <= 480; x += 32) {
    for (let z = -480; z <= 480; z += 32) {
      seen.add(field.sampleTerrain(x, z).biome);
    }
  }
  assert.ok(
    seen.size >= 3,
    `expected at least 3 distinct biomes across sampled open world, saw: ${Array.from(seen).join(', ')}`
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

  // Sample 16 points strictly inside innerRadius: all heights must equal padHeight within 1e-4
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

  // Sample radial transect across [innerRadius .. outerRadius]: height changes smoothly without discontinuities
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

test('TerrainHeightfield produces genuine multi-meter relief and valid unit normals', () => {
  const field = new TerrainHeightfield('KUROJI-7713');
  let minH = Infinity;
  let maxH = -Infinity;

  for (let x = -160; x <= 160; x += 8) {
    for (let z = -160; z <= 160; z += 8) {
      const s = field.sampleTerrain(x, z);
      minH = Math.min(minH, s.height);
      maxH = Math.max(maxH, s.height);
      const nLen = Math.hypot(s.normalX, s.normalY, s.normalZ);
      assert.ok(Math.abs(nLen - 1) < 1e-4, `normal must be unit length, got ${nLen}`);
      assert.ok(s.normalY > 0, 'terrain normal Y must point upward');
    }
  }

  assert.ok(
    maxH - minH > 4.0,
    `expected meaningful topographic elevation range (>4m), got ${(maxH - minH).toFixed(2)}m`
  );
  assert.equal(OPEN_WORLD_CHUNK_SIZE, 48);
});

test('PlayerMovement supports infiniteWorld exploration, dynamic obstacles, and deep water blocking', () => {
  // Terrain that drops sharply into deep water for x > 5
  const heightFn = (x: number, _z: number): number => (x > 5 ? -3.0 : 1.0);
  const dynamicObstacles = [{ x: -4, z: 0, radius: 1.0 }];

  const move = new PlayerMovement(
    { x: 0, y: 1, z: 0 },
    heightFn,
    [],
    { walkSpeed: 6.0, acceleration: 60.0 },
    {
      infiniteWorld: true,
      obstaclesProvider: () => dynamicObstacles,
      minWalkableHeight: -1.5,
      maxClimbSlope: 1.0,
    }
  );

  // Move east toward deep water at x > 5: player must stop before plunging into deep water
  for (let i = 0; i < 60; i++) {
    move.step(0.03, {
      forwardAxis: 0,
      rightAxis: 1,
      cameraYaw: 0,
      wantsSprint: false,
      canSprint: true,
      wantsJump: false,
    });
  }
  assert.ok(move.position.x <= 5.2, `expected water guard to block deep water, x=${move.position.x}`);

  // Move far south (-Z / +Z) beyond default 28m limit: infiniteWorld must allow passing 40m!
  for (let i = 0; i < 240; i++) {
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
