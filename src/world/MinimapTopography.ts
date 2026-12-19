import { ALL_BIOME_IDS, BiomeId } from './BiomeSystem';
import { TerrainHeightfield, TerrainSample } from './TerrainHeightfield';
import { isInsideWorld } from './WorldLayout';

export const MINIMAP_GRID_SIZE = 32;
export const MINIMAP_CELL_GRASS = 0;
export const MINIMAP_CELL_WATER = 1;
export const MINIMAP_CELL_ROAD = 2;
export const MINIMAP_CELL_ROCK = 3;

export const BIOME_MINIMAP_INDEX: Readonly<Record<BiomeId, number>> = {
  moonlit_plains: 0,
  shadow_forest: 1,
  highland_cliffs: 2,
  misty_wetlands: 3,
  snowy_highlands: 4,
  savanna: 5,
  desert: 6,
  coastal_beach: 7,
};

export function clampOpenWorldActiveRadius(radius: number | undefined): number {
  return Math.max(1, Math.min(3, Math.floor(radius ?? 2)));
}

/**
 * Populates a pre-allocated `Uint8Array(gridSize * gridSize)` with topographic cell classes
 * around `(centerX, centerZ)` spanning `[center - radius, center + radius]` on X and Z.
 * Coordinates outside the finite `4,608 × 4,608 m` world bounds map directly to oceanic water.
 * Zero heap allocations: reuses `outGrid` and `sampleScratch`.
 */
export function sampleMinimapTopographyInto(
  heightfield: TerrainHeightfield,
  centerX: number,
  centerZ: number,
  radius: number,
  outGrid: Uint8Array,
  sampleScratch: TerrainSample,
  gridSize = MINIMAP_GRID_SIZE
): number {
  const safeRadius = Math.max(16, radius);
  const step = (safeRadius * 2) / gridSize;
  const startX = centerX - safeRadius + step * 0.5;
  const startZ = centerZ - safeRadius + step * 0.5;

  for (let row = 0; row < gridSize; row++) {
    const sz = startZ + row * step;
    const rowOffset = row * gridSize;
    for (let col = 0; col < gridSize; col++) {
      const sx = startX + col * step;
      if (!isInsideWorld(sx, sz)) {
        outGrid[rowOffset + col] = MINIMAP_CELL_WATER;
        continue;
      }
      const s = heightfield.sampleTerrainInto(sx, sz, sampleScratch);
      let cell = MINIMAP_CELL_GRASS;
      if (s.isWater || s.waterDepth > 0.02) {
        cell = MINIMAP_CELL_WATER;
      } else if (s.roadWeight > 0.32 || s.surfaceType === 'dirt') {
        cell = MINIMAP_CELL_ROAD;
      } else if (s.slope > 0.45 || s.height > 4.2 || s.surfaceType === 'stone') {
        cell = MINIMAP_CELL_ROCK;
      }
      outGrid[rowOffset + col] = cell;
    }
  }

  return safeRadius;
}

/**
 * Optional biome-index sampler writing values strictly in `[0, ALL_BIOME_IDS.length - 1]`
 * (or `255` for offshore / out-of-bounds water) into a caller-provided `Uint8Array`.
 */
export function sampleMinimapBiomesInto(
  heightfield: TerrainHeightfield,
  centerX: number,
  centerZ: number,
  radius: number,
  outBiomeGrid: Uint8Array,
  sampleScratch: TerrainSample,
  gridSize = MINIMAP_GRID_SIZE
): number {
  const safeRadius = Math.max(16, radius);
  const step = (safeRadius * 2) / gridSize;
  const startX = centerX - safeRadius + step * 0.5;
  const startZ = centerZ - safeRadius + step * 0.5;
  const maxIndex = ALL_BIOME_IDS.length - 1;

  for (let row = 0; row < gridSize; row++) {
    const sz = startZ + row * step;
    const rowOffset = row * gridSize;
    for (let col = 0; col < gridSize; col++) {
      const sx = startX + col * step;
      if (!isInsideWorld(sx, sz)) {
        outBiomeGrid[rowOffset + col] = 255;
        continue;
      }
      const s = heightfield.sampleTerrainInto(sx, sz, sampleScratch);
      const rawIdx = BIOME_MINIMAP_INDEX[s.biome];
      outBiomeGrid[rowOffset + col] =
        s.isWater && s.waterDepth > 1.0 ? 255 : Math.max(0, Math.min(maxIndex, rawIdx));
    }
  }

  return safeRadius;
}

export const CITY_DISTRICT_MINIMAP_INDEX: Readonly<Record<string, number>> = {
  imperial: 10,
  commercial: 11,
  financial: 12,
  residential: 13,
  industrial: 14,
  transport: 15,
};

/**
 * Optional urban district index sampler writing `[10..15]` inside Kuroji Imperial City
 * or `0` outside the organic city footprint. Zero heap allocations.
 */
export function sampleMinimapCityDistrictsInto(
  heightfield: TerrainHeightfield,
  centerX: number,
  centerZ: number,
  radius: number,
  outDistrictGrid: Uint8Array,
  gridSize = MINIMAP_GRID_SIZE
): number {
  const safeRadius = Math.max(16, radius);
  const step = (safeRadius * 2) / gridSize;
  const startX = centerX - safeRadius + step * 0.5;
  const startZ = centerZ - safeRadius + step * 0.5;

  for (let row = 0; row < gridSize; row++) {
    const sz = startZ + row * step;
    const rowOffset = row * gridSize;
    for (let col = 0; col < gridSize; col++) {
      const sx = startX + col * step;
      if (!heightfield.cityDistricts.isInsideCity(sx, sz)) {
        outDistrictGrid[rowOffset + col] = 0;
        continue;
      }
      const dist = heightfield.cityDistricts.getDistrictAt(sx, sz);
      outDistrictGrid[rowOffset + col] = CITY_DISTRICT_MINIMAP_INDEX[dist] ?? 0;
    }
  }

  return safeRadius;
}

