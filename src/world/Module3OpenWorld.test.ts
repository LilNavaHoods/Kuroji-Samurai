import test from 'node:test';
import assert from 'node:assert/strict';
import { BIOME_DEFINITIONS } from './BiomeSystem';
import { TerrainHeightfield, createTerrainSample } from './TerrainHeightfield';
import {
  MINIMAP_CELL_GRASS,
  MINIMAP_CELL_ROAD,
  MINIMAP_CELL_ROCK,
  MINIMAP_CELL_WATER,
  MINIMAP_GRID_SIZE,
  clampOpenWorldActiveRadius,
  sampleMinimapTopographyInto,
} from './MinimapTopography';

test('Module 03 BiomeSystem palettes and foliage densities match isometric readability specs', () => {
  assert.equal(BIOME_DEFINITIONS.moonlit_plains.grassBaseHex, 0x162b20);
  assert.equal(BIOME_DEFINITIONS.moonlit_plains.grassTipHex, 0x628e64);
  assert.equal(BIOME_DEFINITIONS.moonlit_plains.treeCount, 9);
  assert.equal(BIOME_DEFINITIONS.moonlit_plains.rockCount, 9);
  assert.equal(BIOME_DEFINITIONS.moonlit_plains.grassTuftCount, 720);

  assert.equal(BIOME_DEFINITIONS.shadow_forest.grassBaseHex, 0x11241e);
  assert.equal(BIOME_DEFINITIONS.shadow_forest.grassTipHex, 0x4a7a62);
  assert.equal(BIOME_DEFINITIONS.shadow_forest.treeCount, 30);
  assert.equal(BIOME_DEFINITIONS.shadow_forest.rockCount, 15);
  assert.equal(BIOME_DEFINITIONS.shadow_forest.grassTuftCount, 560);

  assert.equal(BIOME_DEFINITIONS.highland_cliffs.grassBaseHex, 0x192830);
  assert.equal(BIOME_DEFINITIONS.highland_cliffs.grassTipHex, 0x567888);
  assert.equal(BIOME_DEFINITIONS.highland_cliffs.treeCount, 8);
  assert.equal(BIOME_DEFINITIONS.highland_cliffs.rockCount, 24);
  assert.equal(BIOME_DEFINITIONS.highland_cliffs.grassTuftCount, 320);

  assert.equal(BIOME_DEFINITIONS.misty_wetlands.grassBaseHex, 0x10282c);
  assert.equal(BIOME_DEFINITIONS.misty_wetlands.grassTipHex, 0x488284);
  assert.equal(BIOME_DEFINITIONS.misty_wetlands.treeCount, 13);
  assert.equal(BIOME_DEFINITIONS.misty_wetlands.rockCount, 12);
  assert.equal(BIOME_DEFINITIONS.misty_wetlands.grassTuftCount, 540);
});

test('Module 03 clampOpenWorldActiveRadius defaults to 2 (5x5 chunks) and allows up to 3 (7x7 chunks)', () => {
  assert.equal(clampOpenWorldActiveRadius(undefined), 2);
  assert.equal(clampOpenWorldActiveRadius(0), 1);
  assert.equal(clampOpenWorldActiveRadius(1), 1);
  assert.equal(clampOpenWorldActiveRadius(2), 2);
  assert.equal(clampOpenWorldActiveRadius(3), 3);
  assert.equal(clampOpenWorldActiveRadius(6), 3);
});

test('Module 03 sampleMinimapTopographyInto populates reusable 32x32 Uint8Array with valid terrain classes', () => {
  const heightfield = new TerrainHeightfield('KUROJI-7713');
  const spawn = heightfield.getSafeSpawnPoint();
  const grid = new Uint8Array(MINIMAP_GRID_SIZE * MINIMAP_GRID_SIZE);
  const scratch = createTerrainSample();

  const radius = sampleMinimapTopographyInto(heightfield, spawn.x, spawn.z, 64, grid, scratch);
  assert.equal(radius, 64);
  assert.equal(grid.length, 1024);

  const counts = [0, 0, 0, 0];
  for (let i = 0; i < grid.length; i++) {
    const v = grid[i];
    assert.ok(
      v === MINIMAP_CELL_GRASS ||
        v === MINIMAP_CELL_WATER ||
        v === MINIMAP_CELL_ROAD ||
        v === MINIMAP_CELL_ROCK,
      `unexpected minimap cell class ${v}`
    );
    counts[v]++;
  }

  assert.ok(counts[MINIMAP_CELL_GRASS] > 0, 'expected grass cells near spawn');
  assert.ok(counts[MINIMAP_CELL_ROAD] > 0, 'expected trail/road cells near spawn');

  // Sampling a wide continent-scale radius across the 4,608m world must capture all 4 classes
  // (Module 1: central ±576m is reserved dry capital plateau, so rivers/ocean lie beyond 576m)
  const wideRadius = sampleMinimapTopographyInto(heightfield, 0, 0, 1600, grid, scratch);
  assert.equal(wideRadius, 1600);
  const wideCounts = [0, 0, 0, 0];
  for (let i = 0; i < grid.length; i++) {
    wideCounts[grid[i]]++;
  }
  assert.ok(wideCounts[MINIMAP_CELL_GRASS] > 0, 'expected grass across 1600m radius');
  assert.ok(wideCounts[MINIMAP_CELL_WATER] > 0, 'expected rivers/ocean water across 1600m radius');
  assert.ok(wideCounts[MINIMAP_CELL_ROAD] > 0, 'expected roads across 1600m radius');
  assert.ok(wideCounts[MINIMAP_CELL_ROCK] > 0, 'expected rocks/cliffs/stone pads across 1600m radius');
});
