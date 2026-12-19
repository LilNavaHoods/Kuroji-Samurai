import { BIOME_DEFINITIONS, BiomeId } from '../world/BiomeSystem';
import type { MinimapSnapshot } from '../world/OpenWorldChunkManager';

export const MINIMAP_COLORS = {
  background: 'rgba(5, 10, 15, 0.72)',
  grass: '#182920',
  water: '#1e4b6e',
  road: '#7d9299',
  rock: '#3e4c52',
  structure: '#f3c969',
  landmark: '#e8b35a',
  enemy: '#e8455a',
  ally: '#f29cb8',
  npc: '#6ce0f5',
  player: '#f8fafc',
} as const;

export const MINIMAP_CELL_FILLS: readonly string[] = [
  MINIMAP_COLORS.grass,
  MINIMAP_COLORS.water,
  MINIMAP_COLORS.road,
  MINIMAP_COLORS.rock,
];

export const MINIMAP_BIOME_FILLS: Readonly<Record<BiomeId, string>> = {
  moonlit_plains: BIOME_DEFINITIONS.moonlit_plains.mapAccentHex,
  shadow_forest: BIOME_DEFINITIONS.shadow_forest.mapAccentHex,
  highland_cliffs: BIOME_DEFINITIONS.highland_cliffs.mapAccentHex,
  misty_wetlands: BIOME_DEFINITIONS.misty_wetlands.mapAccentHex,
  snowy_highlands: BIOME_DEFINITIONS.snowy_highlands.mapAccentHex,
  savanna: BIOME_DEFINITIONS.savanna.mapAccentHex,
  desert: BIOME_DEFINITIONS.desert.mapAccentHex,
  coastal_beach: BIOME_DEFINITIONS.coastal_beach.mapAccentHex,
};

const SQRT1_2 = Math.SQRT1_2;

export interface ProjectedPoint2D {
  u: number;
  v: number;
}

/**
 * Projects a world-space offset `(dx, dz)` into isometric screen-aligned minimap coordinates
 * matching `ThirdPersonCamera` (`fixedYaw = +PI/4`), where camera forward `(-X, -Z)` points
 * straight UP (`-v`) and camera right `(+X, -Z)` points straight RIGHT (`+u`).
 * Equivalent to rotating a north-up grid by +45° in canvas Y-down coordinates (-45° in Y-up).
 */
export function projectIsometricWorldDelta(
  dx: number,
  dz: number,
  out: ProjectedPoint2D
): ProjectedPoint2D {
  out.u = (dx - dz) * SQRT1_2;
  out.v = (dx + dz) * SQRT1_2;
  return out;
}

/**
 * Maps player facing `yaw` (where `(sin(yaw), cos(yaw))` is forward on XZ)
 * into canvas radians (`0` = right, `-PI/2` = up, `+PI/2` = down) aligned with the isometric minimap.
 */
export function projectPlayerYawToCanvasAngle(yaw: number): number {
  const fx = Math.sin(yaw);
  const fz = Math.cos(yaw);
  const u = (fx - fz) * SQRT1_2;
  const v = (fx + fz) * SQRT1_2;
  return Math.atan2(v, u);
}

/**
 * Maps a procedural property archetype string into its single-character golden map symbol.
 */
export function getStructureMarkerGlyph(archetype: string): string {
  const lower = archetype.toLowerCase();
  if (lower.includes('capital')) {
    return 'C';
  }
  if (lower.includes('lake') || lower.includes('lago')) {
    return 'L';
  }
  if (lower.includes('harbor') || lower.includes('port')) {
    return 'H';
  }
  if (lower.includes('pagoda') || lower.includes('shrine') || lower.includes('sanctuary')) {
    return 'P';
  }
  if (lower.includes('tower') || lower.includes('watch')) {
    return 'T';
  }
  if (lower.includes('bridge') || lower.includes('crossing')) {
    return 'B';
  }
  if (
    lower.includes('village') ||
    lower.includes('hamlet') ||
    lower.includes('estate') ||
    lower.includes('dojo') ||
    lower.includes('tea')
  ) {
    return 'V';
  }
  return 'P';
}

/**
 * Computes the target opacity for the ultra-compact bottom vital/skills cluster:
 * - Out of combat with health > 95% and no active cast/combo: `0.62`
 * - In combat, injured (health <= 95%), or actively casting/slashing: `1.0`
 */
export function computeVitalsClusterOpacity(
  inCombat: boolean,
  health: number,
  hasActiveCastOrCombo: boolean
): number {
  if (!inCombat && health > 95 && !hasActiveCastOrCombo) {
    return 0.62;
  }
  return 1.0;
}

export interface DiscoveredStructureEntry {
  key: string;
  x: number;
  z: number;
  glyph: string;
  name: string;
}

const TILE_CELL_METERS = 4;
const TILE_DIM = 16; // 64m x 64m per cached world-map tile
const TILE_SPAN_METERS = TILE_CELL_METERS * TILE_DIM;

function tileKey(tx: number, tz: number): string {
  return `${tx},${tz}`;
}

/**
 * Lightweight explored-world topographic cache feeding the expanded `[M]` World Map.
 * Accumulates sampled cells from live `minimap:snapshot` frames without touching the heightfield.
 */
export class ExploredWorldMapBuffer {
  public readonly tiles = new Map<string, { tx: number; tz: number; cells: Uint8Array }>();
  public readonly structures = new Map<string, DiscoveredStructureEntry>();

  public ingestSnapshot(snapshot: MinimapSnapshot): void {
    const n = snapshot.gridSize;
    const step = (snapshot.radius * 2) / n;
    const startX = snapshot.centerX - snapshot.radius + step * 0.5;
    const startZ = snapshot.centerZ - snapshot.radius + step * 0.5;

    for (let row = 0; row < n; row++) {
      const wz = startZ + row * step;
      const rowOffset = row * n;
      for (let col = 0; col < n; col++) {
        const wx = startX + col * step;
        const cellVal = snapshot.grid[rowOffset + col];
        const cellX = Math.floor(wx / TILE_CELL_METERS);
        const cellZ = Math.floor(wz / TILE_CELL_METERS);
        const tx = Math.floor(cellX / TILE_DIM);
        const tz = Math.floor(cellZ / TILE_DIM);
        const localX = ((cellX % TILE_DIM) + TILE_DIM) % TILE_DIM;
        const localZ = ((cellZ % TILE_DIM) + TILE_DIM) % TILE_DIM;

        const key = tileKey(tx, tz);
        let tile = this.tiles.get(key);
        if (!tile) {
          // 255 = unexplored sentinel
          tile = { tx, tz, cells: new Uint8Array(TILE_DIM * TILE_DIM).fill(255) };
          this.tiles.set(key, tile);
        }
        tile.cells[localZ * TILE_DIM + localX] = cellVal;
      }
    }

    for (let i = 0; i < snapshot.structures.length; i++) {
      const st = snapshot.structures[i];
      const key = `${Math.round(st.x)}:${Math.round(st.z)}`;
      if (!this.structures.has(key)) {
        this.structures.set(key, {
          key,
          x: st.x,
          z: st.z,
          glyph: getStructureMarkerGlyph(st.type),
          name: st.name,
        });
      }
    }
  }

  public getTileSpanMeters(): number {
    return TILE_SPAN_METERS;
  }

  public getCellSizeMeters(): number {
    return TILE_CELL_METERS;
  }

  public getTileDim(): number {
    return TILE_DIM;
  }

  public clear(): void {
    this.tiles.clear();
    this.structures.clear();
  }
}
