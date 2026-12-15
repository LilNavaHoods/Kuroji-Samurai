export const DEFAULT_WORLD_SEED = 'KUROJI-7713';

/**
 * Deterministically hashes any string or numeric seed into an unsigned 32-bit integer.
 */
export function parseWorldSeed(input: string | number | undefined): number {
  if (typeof input === 'number' && Number.isFinite(input)) {
    const normalized = (Math.floor(Math.abs(input)) >>> 0) || 0x9e3779b9;
    return normalized;
  }
  const str = String(input ?? DEFAULT_WORLD_SEED).trim() || DEFAULT_WORLD_SEED;
  // FNV-1a 32-bit hash
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) || 0x9e3779b9;
}

/**
 * Fast, deterministic Mulberry32 PRNG returning floats in [0, 1).
 */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Deterministic 2D integer hash returning an unsigned 32-bit integer.
 */
export function hash2DInt(ix: number, iz: number, seed: number): number {
  let h = (Math.imul(ix | 0, 374761393) + Math.imul(iz | 0, 668265263) + Math.imul(seed | 0, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Deterministic 2D integer hash mapped to [0, 1).
 */
export function hash2D(ix: number, iz: number, seed: number): number {
  return hash2DInt(ix, iz, seed) / 4294967296;
}

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Zero-allocation C1-continuous monotone cubic Hermite spline evaluator (Minecraft 1.18+ style).
 * `xs` must be strictly increasing control-point inputs with matching `ys` outputs.
 */
export function evaluateSpline(
  x: number,
  xs: readonly number[],
  ys: readonly number[]
): number {
  const n = xs.length;
  if (n === 0) return 0;
  if (n === 1 || x <= xs[0]) return ys[0];
  if (x >= xs[n - 1]) return ys[n - 1];

  // Binary / linear scan over small knot tables (zero heap allocations)
  let i = 0;
  while (i < n - 2 && x > xs[i + 1]) {
    i++;
  }

  const x0 = xs[i];
  const x1 = xs[i + 1];
  const y0 = ys[i];
  const y1 = ys[i + 1];
  const h = x1 - x0;
  if (h <= 1e-8) return y0;

  const dCurr = (y1 - y0) / h;

  // Monotone Fritsch-Carlson tangent estimation (prevents overshoot while preserving smooth C1 slopes)
  let m0 = dCurr;
  if (i > 0) {
    const dPrev = (y0 - ys[i - 1]) / Math.max(1e-8, x0 - xs[i - 1]);
    m0 = dPrev * dCurr <= 0 ? 0 : (2 * dPrev * dCurr) / (dPrev + dCurr);
  }

  let m1 = dCurr;
  if (i < n - 2) {
    const dNext = (ys[i + 2] - y1) / Math.max(1e-8, xs[i + 2] - x1);
    m1 = dCurr * dNext <= 0 ? 0 : (2 * dCurr * dNext) / (dCurr + dNext);
  }

  const t = (x - x0) / h;
  const t2 = t * t;
  const t3 = t2 * t;
  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;

  return h00 * y0 + h10 * h * m0 + h01 * y1 + h11 * h * m1;
}

function quinticFade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/**
 * Smooth 2D value noise in [-1, 1] with quintic Hermite interpolation (C2 continuous).
 */
export function valueNoise2D(x: number, z: number, seed: number): number {
  const x0 = Math.floor(x);
  const z0 = Math.floor(z);
  const fx = x - x0;
  const fz = z - z0;

  const u = quinticFade(fx);
  const v = quinticFade(fz);

  const n00 = hash2D(x0, z0, seed) * 2 - 1;
  const n10 = hash2D(x0 + 1, z0, seed) * 2 - 1;
  const n01 = hash2D(x0, z0 + 1, seed) * 2 - 1;
  const n11 = hash2D(x0 + 1, z0 + 1, seed) * 2 - 1;

  const nx0 = n00 + (n10 - n00) * u;
  const nx1 = n01 + (n11 - n01) * u;
  return nx0 + (nx1 - nx0) * v;
}

/**
 * Multi-octave Fractal Brownian Motion in approximately [-1, 1].
 */
export function fbm2D(
  x: number,
  z: number,
  seed: number,
  octaves = 4,
  lacunarity = 2.02,
  gain = 0.5
): number {
  let sum = 0;
  let amplitude = 1.0;
  let frequency = 1.0;
  let norm = 0;

  for (let i = 0; i < octaves; i++) {
    sum += valueNoise2D(x * frequency, z * frequency, (seed + i * 1013) | 0) * amplitude;
    norm += amplitude;
    amplitude *= gain;
    frequency *= lacunarity;
  }

  return norm > 0 ? sum / norm : 0;
}

/**
 * Multi-octave Ridge Noise in [0, 1] for crisp mountain spines and terraced highland ridges.
 */
export function ridgeNoise2D(
  x: number,
  z: number,
  seed: number,
  octaves = 3,
  lacunarity = 2.1,
  gain = 0.5
): number {
  let sum = 0;
  let amplitude = 1.0;
  let frequency = 1.0;
  let norm = 0;

  for (let i = 0; i < octaves; i++) {
    const n = 1.0 - Math.abs(valueNoise2D(x * frequency, z * frequency, (seed + i * 2029) | 0));
    const ridge = n * n;
    sum += ridge * amplitude;
    norm += amplitude;
    amplitude *= gain;
    frequency *= lacunarity;
  }

  return norm > 0 ? clamp(sum / norm, 0, 1) : 0;
}
