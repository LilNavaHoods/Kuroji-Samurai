import { TerrainHeightfield, TerrainSample } from './TerrainHeightfield';

export const MINIMAP_GRID_SIZE = 32;
export const MINIMAP_CELL_GRASS = 0;
export const MINIMAP_CELL_WATER = 1;
export const MINIMAP_CELL_ROAD = 2;
export const MINIMAP_CELL_ROCK = 3;

export function clampOpenWorldActiveRadius(radius: number | undefined): number {
  return Math.max(1, Math.min(3, Math.floor(radius ?? 2)));
}

/**
 * Populates a pre-allocated `Uint8Array(gridSize * gridSize)` with topographic cell classes
 * around `(centerX, centerZ)` spanning `[center - radius, center + radius]` on X and Z.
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
