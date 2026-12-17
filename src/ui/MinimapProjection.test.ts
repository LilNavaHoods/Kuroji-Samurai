import { describe, expect, it } from 'vitest';
import type { MinimapSnapshot } from '../world/OpenWorldChunkManager';
import {
  ExploredWorldMapBuffer,
  MINIMAP_CELL_FILLS,
  MINIMAP_COLORS,
  computeVitalsClusterOpacity,
  getStructureMarkerGlyph,
  projectIsometricWorldDelta,
  projectPlayerYawToCanvasAngle,
} from './MinimapProjection';

describe('MinimapProjection (Module 04 isometric alignment & HUD rules)', () => {
  it('aligns camera forward (-X, -Z) straight UP and camera right (+X, -Z) straight RIGHT', () => {
    const out = { u: 0, v: 0 };

    // Camera forward in ThirdPersonCamera (fixedYaw = +PI/4) is (-1, -1) -> straight UP (u = 0, v < 0)
    projectIsometricWorldDelta(-10, -10, out);
    expect(out.u).toBeCloseTo(0, 5);
    expect(out.v).toBeCloseTo(-10 * Math.SQRT2, 5);

    // Camera right is (+1, -1) -> straight RIGHT (u > 0, v = 0)
    projectIsometricWorldDelta(10, -10, out);
    expect(out.u).toBeCloseTo(10 * Math.SQRT2, 5);
    expect(out.v).toBeCloseTo(0, 5);

    // World North (0, -10) -> top-right diagonal (u > 0, v < 0) matching the 'N' corner badge
    projectIsometricWorldDelta(0, -10, out);
    expect(out.u).toBeCloseTo(10 * Math.SQRT1_2, 5);
    expect(out.v).toBeCloseTo(-10 * Math.SQRT1_2, 5);
  });

  it('projects player yaw to matching canvas arrow directions', () => {
    // Facing NW (-X, -Z) => yaw = -3*PI/4 => straight UP (-PI/2 in canvas)
    expect(projectPlayerYawToCanvasAngle(-Math.PI * 0.75)).toBeCloseTo(-Math.PI * 0.5, 5);

    // Facing NE (+X, -Z) => yaw = +3*PI/4 => straight RIGHT (0 in canvas)
    expect(projectPlayerYawToCanvasAngle(Math.PI * 0.75)).toBeCloseTo(0, 5);

    // Facing SE (+X, +Z) => yaw = +PI/4 => straight DOWN (+PI/2 in canvas)
    expect(projectPlayerYawToCanvasAngle(Math.PI * 0.25)).toBeCloseTo(Math.PI * 0.5, 5);

    // Facing SW (-X, +Z) => yaw = -PI/4 => straight LEFT (PI or -PI in canvas)
    expect(Math.abs(projectPlayerYawToCanvasAngle(-Math.PI * 0.25))).toBeCloseTo(Math.PI, 5);
  });

  it('maps property archetypes to golden structure glyphs (P, V, T, B)', () => {
    expect(getStructureMarkerGlyph('pagoda_shrine')).toBe('P');
    expect(getStructureMarkerGlyph('sanctuary')).toBe('P');
    expect(getStructureMarkerGlyph('hamlet_village')).toBe('V');
    expect(getStructureMarkerGlyph('tea_estate')).toBe('V');
    expect(getStructureMarkerGlyph('watchtower')).toBe('T');
    expect(getStructureMarkerGlyph('stone_bridge')).toBe('B');
  });

  it('computes adaptive bottom cluster opacity (0.62 idle out of combat, 1.0 active)', () => {
    expect(computeVitalsClusterOpacity(false, 100, false)).toBe(0.62);
    expect(computeVitalsClusterOpacity(false, 96, false)).toBe(0.62);
    expect(computeVitalsClusterOpacity(false, 95, false)).toBe(1.0);
    expect(computeVitalsClusterOpacity(true, 100, false)).toBe(1.0);
    expect(computeVitalsClusterOpacity(false, 100, true)).toBe(1.0);
  });

  it('exposes the required topographic minimap palette', () => {
    expect(MINIMAP_COLORS.background).toBe('rgba(5, 10, 15, 0.72)');
    expect(MINIMAP_CELL_FILLS).toEqual(['#182920', '#1e4b6e', '#7d9299', '#3e4c52']);
    expect(MINIMAP_COLORS.enemy).toBe('#e8455a');
    expect(MINIMAP_COLORS.ally).toBe('#f29cb8');
    expect(MINIMAP_COLORS.npc).toBe('#6ce0f5');
  });

  it('accumulates explored terrain cells and deduplicates structures across snapshots', () => {
    const buffer = new ExploredWorldMapBuffer();
    const gridSize = 4;
    const grid = new Uint8Array(gridSize * gridSize);
    grid.fill(0);
    grid[0] = 1; // water
    grid[5] = 2; // road
    grid[10] = 3; // rock

    const snapshotA: MinimapSnapshot = {
      gridSize,
      radius: 16,
      centerX: 0,
      centerZ: 0,
      grid,
      structures: [
        { x: 12.2, z: -8.1, type: 'pagoda', name: 'Pagode da Névoa' },
        { x: -14.4, z: 6.3, type: 'watchtower', name: 'Torre Leste' },
      ],
      landmarks: [],
    };

    const snapshotB: MinimapSnapshot = {
      ...snapshotA,
      centerX: 48,
      centerZ: 0,
      structures: [
        { x: 12.1, z: -8.2, type: 'pagoda', name: 'Pagode da Névoa' }, // same rounded coord -> deduped
        { x: 52.0, z: 4.0, type: 'hamlet_village', name: 'Vila do Rio' },
      ],
    };

    buffer.ingestSnapshot(snapshotA);
    const tilesAfterA = buffer.tiles.size;
    expect(tilesAfterA).toBeGreaterThan(0);
    expect(buffer.structures.size).toBe(2);

    buffer.ingestSnapshot(snapshotB);
    expect(buffer.tiles.size).toBeGreaterThanOrEqual(tilesAfterA);
    expect(buffer.structures.size).toBe(3);

    const glyphs = Array.from(buffer.structures.values()).map((s) => s.glyph);
    expect(glyphs).toContain('P');
    expect(glyphs).toContain('T');
    expect(glyphs).toContain('V');

    buffer.clear();
    expect(buffer.tiles.size).toBe(0);
    expect(buffer.structures.size).toBe(0);
  });
});
