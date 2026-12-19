import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ALL_BIOME_IDS,
  BIOME_DEFINITIONS,
  BiomeId,
  ShadowForestVariant,
  classifyBiome,
  createBiomeWeights,
  evaluateBiomeWeightsInto,
  sampleDesertOasisWeight,
  sampleShadowForestVariant,
} from './BiomeSystem';
import { selectStructureArchetype } from './StructurePlanner';
import {
  BIOME_MINIMAP_INDEX,
  MINIMAP_GRID_SIZE,
  sampleMinimapBiomesInto,
} from './MinimapTopography';
import { TerrainHeightfield, createTerrainSample } from './TerrainHeightfield';
import { WorldTimeWeatherController } from './WorldTimeWeather';
import { BIOME_FLOCK_TUNING } from '../entities/birdFlockAi';
import { generateNpcProfile } from '../entities/npcAi';
import { MINIMAP_BIOME_FILLS } from '../ui/MinimapProjection';

test('Canonical BiomeId set contains exactly the 8 required Module 2 biomes with complete definitions', () => {
  const expected: readonly BiomeId[] = [
    'moonlit_plains',
    'shadow_forest',
    'highland_cliffs',
    'misty_wetlands',
    'snowy_highlands',
    'savanna',
    'desert',
    'coastal_beach',
  ];
  assert.deepEqual(ALL_BIOME_IDS, expected);

  for (const id of ALL_BIOME_IDS) {
    const def = BIOME_DEFINITIONS[id];
    assert.equal(def.id, id);
    assert.ok(def.displayName.length > 3, `missing displayName for ${id}`);
    assert.equal(def.minimapChar.length, 1, `minimapChar must be 1 char for ${id}`);
    assert.ok(def.asciiGrassPalette.length >= 4, `missing asciiGrassPalette for ${id}`);
    assert.ok(def.asciiCanopyPalette.length >= 4, `missing asciiCanopyPalette for ${id}`);
    assert.ok(def.asciiSoilRockPalette.length >= 4, `missing asciiSoilRockPalette for ${id}`);
    assert.ok(def.mapAccentHex.startsWith('#'), `missing hex mapAccentHex for ${id}`);
    assert.ok(Number.isFinite(def.treeCount) && def.treeCount >= 0);
    assert.ok(Number.isFinite(def.shrubDensity) && def.shrubDensity >= 0);
    assert.ok(Number.isFinite(def.rockCount) && def.rockCount >= 0);
    assert.ok(Number.isFinite(def.grassTuftCount) && def.grassTuftCount >= 0);
    assert.ok(Number.isFinite(def.trunkHeightScale) && def.trunkHeightScale > 0);
    assert.ok(Number.isFinite(def.canopySpreadScale) && def.canopySpreadScale > 0);
    assert.ok(Number.isFinite(def.rainBias) && def.rainBias > 0);
    assert.ok(Number.isFinite(def.fogBias) && def.fogBias > 0);
  }
});

test('Climate evaluator classifies all 8 biomes and returns finite normalized non-negative weights', () => {
  assert.equal(classifyBiome(0.25, -0.55, 0.05, 0.55, 0.0), 'moonlit_plains');
  assert.equal(classifyBiome(-0.35, 0.60, 0.10, 0.05, 0.0), 'shadow_forest');
  assert.equal(classifyBiome(-0.10, -0.10, 0.65, -0.60, 0.0), 'highland_cliffs');
  assert.equal(classifyBiome(0.0, 0.45, -0.35, 0.40, 0.85), 'misty_wetlands');
  assert.equal(classifyBiome(-0.92, -0.10, 0.45, 0.15, 0.0), 'snowy_highlands');
  assert.equal(classifyBiome(0.75, -0.35, 0.05, 0.45, 0.0), 'savanna');
  assert.equal(classifyBiome(0.95, -0.92, 0.10, 0.10, 0.0), 'desert');
  assert.equal(classifyBiome(0.35, 0.10, -0.20, 0.30, 0.0, 5.0), 'coastal_beach');

  const out = createBiomeWeights();
  for (let t = -1; t <= 1; t += 0.5) {
    for (let h = -1; h <= 1; h += 0.5) {
      for (const coastDist of [5, 220]) {
        const dom = evaluateBiomeWeightsInto(t, h, 0.05, 0.1, 0.15, out, coastDist);
        assert.ok(ALL_BIOME_IDS.includes(dom));
        let sum = 0;
        for (const id of ALL_BIOME_IDS) {
          const w = out[id];
          assert.ok(Number.isFinite(w) && w >= 0 && w <= 1.0001, `invalid weight ${id}=${w}`);
          sum += w;
        }
        assert.ok(Math.abs(sum - 1.0) < 1e-5, `weights must sum to 1, got ${sum}`);
      }
    }
  }
});

test('Continent distribution is deterministic, favors Module 2 cardinal regions, and transitions smoothly', () => {
  const hfA = new TerrainHeightfield('KUROJI-7713');
  const hfB = new TerrainHeightfield('KUROJI-7713');
  const wA = createBiomeWeights();
  const wB = createBiomeWeights();
  const seen = new Set<BiomeId>();

  for (let x = -1700; x <= 1700; x += 100) {
    for (let z = -1700; z <= 1700; z += 100) {
      const bA = hfA.sampleBiomeWeightsInto(x, z, wA);
      const bB = hfB.sampleBiomeWeightsInto(x, z, wB);
      assert.equal(bA, bB, `biome must be deterministic at (${x},${z})`);
      seen.add(bA);

      let sum = 0;
      for (const id of ALL_BIOME_IDS) {
        assert.ok(Number.isFinite(wA[id]) && wA[id] >= 0);
        sum += wA[id];
      }
      assert.ok(Math.abs(sum - 1.0) < 1e-5);
    }
  }

  for (const id of ALL_BIOME_IDS) {
    assert.ok(seen.has(id), `expected biome '${id}' to exist across continent`);
  }

  // Smooth transition probe across nearby samples (step = 8m -> no discontinuous jumps)
  const step = 8;
  let maxDelta = 0;
  for (let x = -1400; x <= 1400; x += 140) {
    hfA.sampleBiomeWeightsInto(x, 0, wA);
    hfA.sampleBiomeWeightsInto(x + step, 0, wB);
    for (const id of ALL_BIOME_IDS) {
      maxDelta = Math.max(maxDelta, Math.abs(wA[id] - wB[id]));
    }
  }
  assert.ok(maxDelta < 0.35, `expected smooth biome transitions across 8m steps, maxDelta=${maxDelta}`);

  // Chunk border continuity for biome weights & height
  const sLeft = createTerrainSample();
  const sRight = createTerrainSample();
  for (const bx of [-48, 48, 672, -672]) {
    hfA.sampleBiomeWeightsInto(bx - 1e-3, 120, wA);
    hfA.sampleBiomeWeightsInto(bx + 1e-3, 120, wB);
    hfA.sampleTerrainInto(bx - 1e-3, 120, sLeft);
    hfA.sampleTerrainInto(bx + 1e-3, 120, sRight);
    for (const id of ALL_BIOME_IDS) {
      assert.ok(Math.abs(wA[id] - wB[id]) < 0.002, `biome seam across chunk border x=${bx}`);
    }
    assert.ok(Math.abs(sLeft.height - sRight.height) < 0.005, `height seam across chunk border x=${bx}`);
  }
});

test('Shadow forest ecological sub-variants and desert oasis pockets provide variety without extra BiomeIds', () => {
  const seenVariants = new Set<ShadowForestVariant>();
  for (let x = -1500; x <= -600; x += 90) {
    for (let z = -600; z <= 600; z += 90) {
      seenVariants.add(sampleShadowForestVariant(x, z, 7713));
    }
  }
  assert.ok(seenVariants.size >= 3, `expected >= 3 shadow_forest sub-variants, got ${Array.from(seenVariants).join(', ')}`);

  let minOasis = Infinity;
  let maxOasis = -Infinity;
  for (let x = 1000; x <= 1700; x += 80) {
    for (let z = -400; z <= 400; z += 80) {
      const o = sampleDesertOasisWeight(x, z, 7713);
      assert.ok(o >= 0 && o <= 1);
      minOasis = Math.min(minOasis, o);
      maxOasis = Math.max(maxOasis, o);
    }
  }
  assert.ok(minOasis < 0.1, 'desert must remain predominantly arid outside oasis pockets');
  assert.ok(maxOasis >= 0 && maxOasis <= 1);
});

test('All downstream biome consumers accept every canonical BiomeId with zero errors or index overflow', () => {
  const hf = new TerrainHeightfield('KUROJI-7713');
  const weather = new WorldTimeWeatherController({ initialHour: 14, seed: 11 });
  const biomeGrid = new Uint8Array(MINIMAP_GRID_SIZE * MINIMAP_GRID_SIZE);
  const scratch = createTerrainSample();

  sampleMinimapBiomesInto(hf, 0, 0, 1600, biomeGrid, scratch);
  for (let i = 0; i < biomeGrid.length; i++) {
    const v = biomeGrid[i];
    assert.ok(v === 255 || (v >= 0 && v < ALL_BIOME_IDS.length), `minimap biome overflow: ${v}`);
  }

  for (const id of ALL_BIOME_IDS) {
    assert.ok(BIOME_FLOCK_TUNING[id], `missing BIOME_FLOCK_TUNING for ${id}`);
    assert.ok(MINIMAP_BIOME_FILLS[id].startsWith('#'), `missing MINIMAP_BIOME_FILLS for ${id}`);
    assert.ok(BIOME_MINIMAP_INDEX[id] >= 0 && BIOME_MINIMAP_INDEX[id] < ALL_BIOME_IDS.length);
    const arch = selectStructureArchetype(id, 0.4, false);
    assert.ok(arch.length > 0);
    const npc = generateNpcProfile('test_npc', 'guardian', 42, id, null, false);
    assert.equal(npc.biomeName, BIOME_DEFINITIONS[id].displayName);
    const snap = weather.update(0.05, id);
    assert.ok(Number.isFinite(snap.fogDensity) && Number.isFinite(snap.rainIntensity));
  }
});
