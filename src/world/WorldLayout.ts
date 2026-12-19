import { DEFAULT_WORLD_SEED, clamp, fbm2D, hash2D, parseWorldSeed, smoothstep } from './WorldSeed';

/**
 * Global spatial layout & finite irregular continent model for Kuroji Samurai (Module 1).
 *
 * Spatial Contract:
 * - World footprint: 4,608 × 4,608 m (x, z ∈ [-2304, +2304])
 * - Chunk size: 48 × 48 m
 * - Chunk grid: 96 × 96 chunks (chunkX, chunkZ ∈ [-48, 47] via Math.floor(coord / 48))
 * - Geographic center: (0, 0), preserving safe player spawn at (0, 2)
 * - Central reserved capital area (future Kuroji Imperial City, Module 4):
 *   1,152 × 1,152 m (24 × 24 chunks, half-span = 576 m, chunk indices [-12, 11])
 * - Organic irregular coastline carved by 2D domain-warped fBm + multi-lobe harmonics
 *   with guaranteed deep ocean around the entire perimeter and all 4 world corners.
 *
 * Pure & deterministic: depends solely on (x, z, seed) with zero mutable global state
 * and zero dependency on player position or load order.
 */

export const WORLD_CHUNK_SIZE = 48;
export const WORLD_GRID_CHUNKS = 96;
export const WORLD_SIZE_METERS = WORLD_GRID_CHUNKS * WORLD_CHUNK_SIZE; // 4608 m
export const WORLD_HALF_SIZE_METERS = WORLD_SIZE_METERS / 2; // 2304 m

export const WORLD_MIN_COORD = -WORLD_HALF_SIZE_METERS; // -2304 m
export const WORLD_MAX_COORD = WORLD_HALF_SIZE_METERS; // +2304 m

export const WORLD_MIN_CHUNK = -WORLD_GRID_CHUNKS / 2; // -48
export const WORLD_MAX_CHUNK = WORLD_GRID_CHUNKS / 2 - 1; // 47

// Central reserved area for future Kuroji Imperial City (~1,152 × 1,152 m = 24 × 24 chunks)
export const CITY_RESERVATION_CHUNKS = 24;
export const CITY_RESERVATION_SIZE = CITY_RESERVATION_CHUNKS * WORLD_CHUNK_SIZE; // 1152 m
export const CITY_RESERVATION_HALF_SPAN = CITY_RESERVATION_SIZE / 2; // 576 m
export const CITY_RESERVATION_MIN_CHUNK = -CITY_RESERVATION_CHUNKS / 2; // -12
export const CITY_RESERVATION_MAX_CHUNK = CITY_RESERVATION_CHUNKS / 2 - 1; // 11
export const CITY_RESERVATION_CORNER_RADIUS = 72;
export const CITY_RESERVATION_TRANSITION_BAND = 72;

// Continental landmass framing inside [-2304, +2304]
export const DEFAULT_LAYOUT_SEED = parseWorldSeed(DEFAULT_WORLD_SEED);
export const CONTINENT_MEAN_RADIUS = 1710;
export const CONTINENT_OCEAN_MARGIN_METERS = 180;
export const DEFAULT_SPAWN_COORDS = { x: 0, z: 2 } as const;

export type CardinalRegionId = 'north' | 'south' | 'east' | 'west';
export type MacroRegionId = 'capital_core' | CardinalRegionId | 'ocean';

export interface WorldBounds {
  readonly sizeMeters: number;
  readonly halfSizeMeters: number;
  readonly chunkSize: number;
  readonly gridChunks: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
  readonly minChunkX: number;
  readonly maxChunkX: number;
  readonly minChunkZ: number;
  readonly maxChunkZ: number;
  readonly cityReservationSize: number;
  readonly cityReservationHalfSpan: number;
}

export const WORLD_BOUNDS: Readonly<WorldBounds> = Object.freeze({
  sizeMeters: WORLD_SIZE_METERS,
  halfSizeMeters: WORLD_HALF_SIZE_METERS,
  chunkSize: WORLD_CHUNK_SIZE,
  gridChunks: WORLD_GRID_CHUNKS,
  minX: WORLD_MIN_COORD,
  maxX: WORLD_MAX_COORD,
  minZ: WORLD_MIN_COORD,
  maxZ: WORLD_MAX_COORD,
  minChunkX: WORLD_MIN_CHUNK,
  maxChunkX: WORLD_MAX_CHUNK,
  minChunkZ: WORLD_MIN_CHUNK,
  maxChunkZ: WORLD_MAX_CHUNK,
  cityReservationSize: CITY_RESERVATION_SIZE,
  cityReservationHalfSpan: CITY_RESERVATION_HALF_SPAN,
});

export interface MacroRegionWeights {
  capital_core: number;
  north: number;
  south: number;
  east: number;
  west: number;
  ocean: number;
}

export interface ContinentLayoutSample {
  insideWorld: boolean;
  coastSignedDistance: number;
  continentMask: number;
  coastCliffiness: number;
  cityReservationWeight: number;
  region: MacroRegionId;
}

export function createMacroRegionWeights(): MacroRegionWeights {
  return {
    capital_core: 0,
    north: 0,
    south: 0,
    east: 0,
    west: 0,
    ocean: 0,
  };
}

export function createContinentLayoutSample(): ContinentLayoutSample {
  return {
    insideWorld: true,
    coastSignedDistance: 0,
    continentMask: 1,
    coastCliffiness: 0.3,
    cityReservationWeight: 0,
    region: 'capital_core',
  };
}

/**
 * Polynomial C1 smooth minimum (`k > 0`) for crease-free SDF blending.
 */
function smin(a: number, b: number, k: number): number {
  const h = clamp(0.5 + (0.5 * (b - a)) / k, 0.0, 1.0);
  return b * (1.0 - h) + a * h - k * h * (1.0 - h);
}

/**
 * Polynomial C1 smooth maximum (`k > 0`) for crease-free SDF floor clamping.
 */
function smax(a: number, b: number, k: number): number {
  return -smin(-a, -b, k);
}

/**
 * Converts a global world coordinate (in meters) into its chunk index via `Math.floor(coord / 48)`.
 */
export function worldToChunkIndex(coord: number): number {
  return Math.floor(coord / WORLD_CHUNK_SIZE);
}

/**
 * Clamps a world coordinate strictly inside `[WORLD_MIN_COORD + margin, WORLD_MAX_COORD - margin]`.
 */
export function clampWorldCoord(coord: number, margin = 0): number {
  const safeMargin = Math.max(0, Math.min(margin, WORLD_HALF_SIZE_METERS - 1));
  return clamp(coord, WORLD_MIN_COORD + safeMargin, WORLD_MAX_COORD - safeMargin);
}

/**
 * Returns `true` iff `(x, z)` lies within the finite `4,608 × 4,608 m` world rectangle `[-2304, +2304]`.
 */
export function isInsideWorld(x: number, z: number): boolean {
  return (
    Number.isFinite(x) &&
    Number.isFinite(z) &&
    x >= WORLD_MIN_COORD &&
    x <= WORLD_MAX_COORD &&
    z >= WORLD_MIN_COORD &&
    z <= WORLD_MAX_COORD
  );
}

/**
 * Returns `true` iff `(chunkX, chunkZ)` is a valid integer chunk index in the `96 × 96` grid `[-48, 47]`.
 */
export function isInsideChunkBounds(chunkX: number, chunkZ: number): boolean {
  return (
    Number.isInteger(chunkX) &&
    Number.isInteger(chunkZ) &&
    chunkX >= WORLD_MIN_CHUNK &&
    chunkX <= WORLD_MAX_CHUNK &&
    chunkZ >= WORLD_MIN_CHUNK &&
    chunkZ <= WORLD_MAX_CHUNK
  );
}

/**
 * Clamps an integer chunk coordinate strictly inside `[WORLD_MIN_CHUNK, WORLD_MAX_CHUNK]` (`[-48, 47]`).
 */
export function clampChunkIndex(chunkIndex: number): number {
  return Math.max(WORLD_MIN_CHUNK, Math.min(WORLD_MAX_CHUNK, Math.floor(chunkIndex)));
}

/**
 * Enumerates all valid finite-world chunk coordinates `(cx, cz)` within Chebyshev radius
 * `activeRadius` around `(centerCx, centerCz)`, sorted nearest-first.
 * Guaranteed to never emit coordinates outside `[-48, 47]`.
 */
export function collectBoundedChunkCoords(
  centerCx: number,
  centerCz: number,
  activeRadius: number
): Array<{ cx: number; cz: number; key: string; distSq: number }> {
  const safeR = Math.max(0, Math.floor(activeRadius));
  const result: Array<{ cx: number; cz: number; key: string; distSq: number }> = [];
  for (let dz = -safeR; dz <= safeR; dz++) {
    for (let dx = -safeR; dx <= safeR; dx++) {
      const cx = centerCx + dx;
      const cz = centerCz + dz;
      if (!isInsideChunkBounds(cx, cz)) continue;
      result.push({ cx, cz, key: `${cx},${cz}`, distSq: dx * dx + dz * dz });
    }
  }
  result.sort((a, b) => a.distSq - b.distSq);
  return result;
}

/**
 * Signed distance to the rounded-square perimeter of the central `1,152 × 1,152 m` reserved capital area:
 * - `< 0`: strictly inside the reserved Kuroji Imperial City footprint
 * - `0`: nominal reservation border (`±576 m` along axes, `72 m` rounded corners)
 * - `> 0`: outside the reserved capital area
 */
export function getCityReservationSignedDistance(x: number, z: number): number {
  const innerHalf = CITY_RESERVATION_HALF_SPAN - CITY_RESERVATION_CORNER_RADIUS;
  const qx = Math.abs(x) - innerHalf;
  const qz = Math.abs(z) - innerHalf;
  const outsideDist = Math.hypot(Math.max(qx, 0), Math.max(qz, 0));
  const insideDist = Math.min(Math.max(qx, qz), 0);
  return outsideDist + insideDist - CITY_RESERVATION_CORNER_RADIUS;
}

/**
 * Continuous reservation weight in `[0, 1]` for the central `1,152 × 1,152 m` Kuroji Imperial City zone:
 * - `1.0` across the core reserved plateau (including spawn `(0, 2)`)
 * - Smoothly transitions `1 -> 0` across a `72 m` border band centered on the `±576 m` footprint
 * - `0.0` outside the transition band
 */
export function getCityReservationWeight(x: number, z: number): number {
  const sdf = getCityReservationSignedDistance(x, z);
  const halfBand = CITY_RESERVATION_TRANSITION_BAND * 0.5;
  return 1.0 - smoothstep(-halfBand, halfBand, sdf);
}

/**
 * Boolean helper indicating whether `(x, z)` lies within the nominal `1,152 × 1,152 m` reserved capital area.
 */
export function isInsideCityReservation(x: number, z: number): boolean {
  return getCityReservationSignedDistance(x, z) <= 0;
}

/**
 * Signed distance inland from the deterministic organic continent coastline (in meters):
 * - `> 0`: inland continental landmass
 * - `0`: shoreline
 * - `< 0`: surrounding ocean (smoothly deepens to open sea well before `±2304 m`)
 *
 * Uses 2D domain-warped fBm + seed-varied tectonic asymmetry + multi-lobe bays/peninsulas
 * + fine coastal crags, bounded cleanly inside `[-2304, +2304]` with a C1 smooth ocean envelope.
 */
export function sampleCoastSignedDistance(
  x: number,
  z: number,
  seed: number = DEFAULT_LAYOUT_SEED
): number {
  const coastSeed = (seed + 13591) | 0;
  const warpSeedA = (seed + 17389) | 0;
  const warpSeedB = (seed + 19937) | 0;
  const detailSeed = (seed + 23117) | 0;

  // 1. Seed-driven macro continental orientation & tectonic aspect ratio (non-circular, non-square)
  const tilt = (hash2D(3, 11, coastSeed) - 0.5) * 0.65;
  const cosTilt = Math.cos(tilt);
  const sinTilt = Math.sin(tilt);
  const aspectX = 1.04 + (hash2D(7, 13, coastSeed) - 0.5) * 0.16;
  const aspectZ = 0.96 + (hash2D(17, 5, coastSeed) - 0.5) * 0.16;

  // 2. Two-scale 2D domain warp for curving peninsulas, recessed coves, and organic bays
  const macroWarpX = fbm2D(x * 0.00048 + 11.7, z * 0.00048 - 8.3, warpSeedA, 3, 2.02, 0.52) * 265.0;
  const macroWarpZ = fbm2D(x * 0.00048 - 14.1, z * 0.00048 + 19.4, warpSeedB, 3, 2.02, 0.52) * 265.0;
  const coveWarpX = fbm2D(x * 0.00145 - 5.2, z * 0.00145 + 13.8, (warpSeedA + 521) | 0, 2, 2.05, 0.5) * 84.0;
  const coveWarpZ = fbm2D(x * 0.00145 + 21.6, z * 0.00145 - 9.7, (warpSeedB + 613) | 0, 2, 2.05, 0.5) * 84.0;

  const wx = x + macroWarpX + coveWarpX;
  const wz = z + macroWarpZ + coveWarpZ;

  // Rotated tectonic coordinates
  const rx = wx * cosTilt - wz * sinTilt;
  const rz = wx * sinTilt + wz * cosTilt;
  const ex = rx / aspectX;
  const ez = rz / aspectZ;
  const warpedRadius = Math.hypot(ex, ez);

  // 3. Multi-lobe continental silhouette (gulfs, bays, capes, headlands) smoothly faded near origin
  const harmonicFade = smoothstep(220.0, 520.0, warpedRadius);
  let lobeOffset = 0;
  if (harmonicFade > 0.0001) {
    const theta = Math.atan2(ez, ex);
    const phi2 = hash2D(29, 3, coastSeed) * Math.PI * 2;
    const phi3 = hash2D(37, 7, coastSeed) * Math.PI * 2;
    const phi4 = hash2D(43, 19, coastSeed) * Math.PI * 2;
    const phi5 = hash2D(53, 23, coastSeed) * Math.PI * 2;
    const phi7 = hash2D(61, 31, coastSeed) * Math.PI * 2;

    const l2 = Math.cos(theta * 2.0 + phi2) * 145.0;
    const l3 = Math.sin(theta * 3.0 + phi3) * 128.0;
    const l4 = Math.cos(theta * 4.0 + phi4) * 88.0;
    const l5 = Math.sin(theta * 5.0 + phi5) * 64.0;
    const l7 = Math.cos(theta * 7.0 + phi7) * 34.0;
    lobeOffset = (l2 + l3 + l4 + l5 + l7) * harmonicFade;
  }

  // 4. Fine shoreline irregularity (bays, inlets, sandy spits, craggy promontories)
  const fineCoastNoise =
    fbm2D(x * 0.0023 + 3.9, z * 0.0023 - 6.4, detailSeed, 3, 2.05, 0.5) * 108.0;

  let coastSdf = CONTINENT_MEAN_RADIUS + lobeOffset + fineCoastNoise - warpedRadius;

  // 5. Guarantee central reserved capital remains deep inland & dry for every seed
  const citySdf = getCityReservationSignedDistance(x, z);
  if (citySdf < 240.0) {
    const inlandFloor = 260.0 - citySdf;
    coastSdf = smax(coastSdf, inlandFloor, 85.0);
  }

  // 6. Guarantee continuous deep ocean margin around all 4 world edges & 4 corners ([-2304, +2304])
  const distEdgeX = WORLD_MAX_COORD - Math.abs(x);
  const distEdgeZ = WORLD_MAX_COORD - Math.abs(z);
  const smoothEdgeDist = smin(distEdgeX, distEdgeZ, 160.0);
  const oceanEnvelope = smoothEdgeDist - (CONTINENT_OCEAN_MARGIN_METERS + 45.0);
  coastSdf = smin(coastSdf, oceanEnvelope, 95.0);

  return coastSdf;
}

/**
 * Resolves the exact organic coastline radius along polar bearing `theta = atan2(z, x)`
 * by bisecting `sampleCoastSignedDistance = 0`. Guaranteed coherent with the 2D SDF.
 */
export function sampleCoastRadius(theta: number, seed: number = DEFAULT_LAYOUT_SEED): number {
  const cosT = Math.cos(theta);
  const sinT = Math.sin(theta);
  let lo = 820.0;
  let hi = WORLD_MAX_COORD - 90.0;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) * 0.5;
    if (sampleCoastSignedDistance(cosT * mid, sinT * mid, seed) >= 0) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return (lo + hi) * 0.5;
}

/**
 * Smooth continental landmass mask in `[0, 1]`:
 * - `0.0`: open deep ocean (`coastSignedDistance <= -56 m`)
 * - `0.5`: shoreline transition zone
 * - `1.0`: interior continent (`coastSignedDistance >= +72 m`)
 */
export function sampleContinentMask(
  x: number,
  z: number,
  seed: number = DEFAULT_LAYOUT_SEED
): number {
  const sdf = sampleCoastSignedDistance(x, z, seed);
  return smoothstep(-56.0, 72.0, sdf);
}

/**
 * Samples local coastline character in `[0, 1]`:
 * - `< 0.45`: gentle sandy beach / cove shelf
 * - `> 0.60`: steeper rocky coastal cliffs / headlands (slightly stronger in the northern highlands)
 */
export function sampleCoastCliffiness(
  x: number,
  z: number,
  seed: number = DEFAULT_LAYOUT_SEED
): number {
  const cliffSeed = (seed + 27103) | 0;
  const n = fbm2D(x * 0.0014 - 7.3, z * 0.0014 + 5.1, cliffSeed, 3, 2.0, 0.5);
  const northBias = clamp((-z / WORLD_HALF_SIZE_METERS) * 0.22, -0.18, 0.24);
  return clamp(0.46 + n * 0.62 + northBias, 0.0, 1.0);
}

/**
 * Evaluates smooth macro-region weights (prepared for Module 2 biome distribution)
 * with organic domain-warped sector boundaries and zero heap allocations.
 */
export function getMacroRegionWeightsInto(
  x: number,
  z: number,
  seed: number,
  out: MacroRegionWeights
): MacroRegionId {
  const inside = isInsideWorld(x, z);
  const coastSdf = sampleCoastSignedDistance(x, z, seed);
  const cityW = getCityReservationWeight(x, z);

  if (!inside || coastSdf < -24.0) {
    out.capital_core = 0;
    out.north = 0;
    out.south = 0;
    out.east = 0;
    out.west = 0;
    out.ocean = 1;
    return 'ocean';
  }

  const oceanW = 1.0 - smoothstep(-24.0, 18.0, coastSdf);
  const landBudget = Math.max(0, 1.0 - oceanW);
  const capW = cityW * landBudget;
  const cardinalBudget = Math.max(0, landBudget - capW);

  // Domain-warped cardinal directions so macro-region borders undulate naturally (never rigid X lines)
  const regionWarpSeedA = (seed + 31121) | 0;
  const regionWarpSeedB = (seed + 33409) | 0;
  const wx = x + fbm2D(x * 0.00095 + 6.1, z * 0.00095 - 4.8, regionWarpSeedA, 2, 2.0, 0.5) * 190.0;
  const wz = z + fbm2D(x * 0.00095 - 12.4, z * 0.00095 + 9.2, regionWarpSeedB, 2, 2.0, 0.5) * 190.0;
  const wLen = Math.hypot(wx, wz);
  const invLen = wLen > 1e-4 ? 1.0 / wLen : 0;

  const dNorth = -wz * invLen; // -Z = North
  const dSouth = wz * invLen; // +Z = South
  const dEast = wx * invLen; // +X = East
  const dWest = -wx * invLen; // -X = West

  const k = 4.2;
  const maxD = Math.max(dNorth, dSouth, dEast, dWest);
  const eN = Math.exp((dNorth - maxD) * k);
  const eS = Math.exp((dSouth - maxD) * k);
  const eE = Math.exp((dEast - maxD) * k);
  const eW = Math.exp((dWest - maxD) * k);
  const invSum = 1.0 / (eN + eS + eE + eW);

  out.ocean = oceanW;
  out.capital_core = capW;
  out.north = cardinalBudget * eN * invSum;
  out.south = cardinalBudget * eS * invSum;
  out.east = cardinalBudget * eE * invSum;
  out.west = cardinalBudget * eW * invSum;

  if (oceanW >= 0.5) return 'ocean';
  if (cityW >= 0.5) return 'capital_core';

  let best: MacroRegionId = 'north';
  let bestW = out.north;
  if (out.south > bestW) {
    bestW = out.south;
    best = 'south';
  }
  if (out.east > bestW) {
    bestW = out.east;
    best = 'east';
  }
  if (out.west > bestW) {
    best = 'west';
  }
  return best;
}

const _regionScratch = createMacroRegionWeights();

/**
 * Returns the deterministic macro-region identifier at world `(x, z)`:
 * - `'ocean'`: outside world bounds or offshore beyond the organic coastline
 * - `'capital_core'`: inside the central `1,152 × 1,152 m` reserved Kuroji Imperial City area
 * - `'north' | 'south' | 'east' | 'west'`: organic cardinal macro-regions around the capital
 */
export function getRegionAt(
  x: number,
  z: number,
  seed: number = DEFAULT_LAYOUT_SEED
): MacroRegionId {
  return getMacroRegionWeightsInto(x, z, seed, _regionScratch);
}

/**
 * Populates a reusable `ContinentLayoutSample` with zero allocations.
 */
export function sampleContinentLayoutInto(
  x: number,
  z: number,
  seed: number,
  out: ContinentLayoutSample
): ContinentLayoutSample {
  out.insideWorld = isInsideWorld(x, z);
  out.coastSignedDistance = sampleCoastSignedDistance(x, z, seed);
  out.continentMask = smoothstep(-56.0, 72.0, out.coastSignedDistance);
  out.coastCliffiness = sampleCoastCliffiness(x, z, seed);
  out.cityReservationWeight = getCityReservationWeight(x, z);
  out.region = getRegionAt(x, z, seed);
  return out;
}
