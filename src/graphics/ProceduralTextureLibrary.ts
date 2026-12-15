import * as THREE from 'three';

export type ProceduralMaterialFamily =
  | 'roofTiles'
  | 'darkTimber'
  | 'shojiPaper'
  | 'wetCobbleStone'
  | 'wetFlagstone'
  | 'terrainSoilMossRock'
  | 'bark'
  | 'samuraiArmorPlates'
  | 'wovenHakamaCloth'
  | 'organicFurFeather';

export interface ProceduralPbrTextureSet {
  map: THREE.CanvasTexture;
  normalMap: THREE.DataTexture;
  roughnessMap: THREE.DataTexture;
}

export interface ProceduralTextureLibraryOptions {
  maxAnisotropy?: number;
  size?: number;
}

function fract(v: number): number {
  return v - Math.floor(v);
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Tileable 2D integer hash in [0, 1] wrapping smoothly over (periodX, periodY).
 */
function tileHash2D(ix: number, iy: number, periodX: number, periodY: number, seed: number): number {
  const wx = ((ix % periodX) + periodX) % periodX;
  const wy = ((iy % periodY) + periodY) % periodY;
  let h = (Math.imul(wx, 374761393) + Math.imul(wy, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967295;
}

/**
 * Seamless periodic value noise in [0, 1] over UV [0, 1) with integer frequency (freqX, freqY).
 */
function tileValueNoise(
  u: number,
  v: number,
  freqX: number,
  freqY: number,
  seed: number
): number {
  const gx = u * freqX;
  const gy = v * freqY;
  const ix = Math.floor(gx);
  const iy = Math.floor(gy);
  const fx = gx - ix;
  const fy = gy - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);

  const n00 = tileHash2D(ix, iy, freqX, freqY, seed);
  const n10 = tileHash2D(ix + 1, iy, freqX, freqY, seed);
  const n01 = tileHash2D(ix, iy + 1, freqX, freqY, seed);
  const n11 = tileHash2D(ix + 1, iy + 1, freqX, freqY, seed);

  return lerp(lerp(n00, n10, sx), lerp(n01, n11, sx), sy);
}

function tileFbm(
  u: number,
  v: number,
  baseFreqX: number,
  baseFreqY: number,
  octaves: number,
  seed: number
): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let fx = baseFreqX;
  let fy = baseFreqY;
  for (let o = 0; o < octaves; o++) {
    sum += tileValueNoise(u, v, fx, fy, (seed + o * 977) | 0) * amp;
    norm += amp;
    fx *= 2;
    fy *= 2;
    amp *= 0.5;
  }
  return norm > 0 ? sum / norm : 0.5;
}

/**
 * Generates a tileable tangent-space OpenGL normal map DataTexture from a normalized heightfield [0, 1].
 */
function buildNormalMapFromHeight(
  heightData: Float32Array,
  size: number,
  strength: number,
  maxAnisotropy: number
): THREE.DataTexture {
  const pixels = new Uint8Array(size * size * 4);
  const sample = (x: number, y: number): number => {
    const wx = ((x % size) + size) % size;
    const wy = ((y % size) + size) % size;
    return heightData[wy * size + wx];
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // 3×3 Sobel kernel for clean anti-aliased surface gradients
      const tl = sample(x - 1, y - 1);
      const t = sample(x, y - 1);
      const tr = sample(x + 1, y - 1);
      const l = sample(x - 1, y);
      const r = sample(x + 1, y);
      const bl = sample(x - 1, y + 1);
      const b = sample(x, y + 1);
      const br = sample(x + 1, y + 1);

      const dX = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength;
      const dY = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength;

      let nx = -dX;
      let ny = -dY;
      let nz = 1.0;
      const invLen = 1.0 / Math.hypot(nx, ny, nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      const idx = (y * size + x) * 4;
      pixels[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      pixels[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      pixels[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      pixels[idx + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(pixels, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

function buildRoughnessMap(
  roughData: Float32Array,
  size: number,
  maxAnisotropy: number
): THREE.DataTexture {
  const pixels = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const g = Math.round(clamp01(roughData[i]) * 255);
    const idx = i * 4;
    pixels[idx] = g;
    pixels[idx + 1] = g;
    pixels[idx + 2] = g;
    pixels[idx + 3] = 255;
  }
  const tex = new THREE.DataTexture(pixels, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

function buildAlbedoCanvasTexture(
  rgba: Uint8ClampedArray,
  size: number,
  maxAnisotropy: number
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const imgData = new ImageData(new Uint8ClampedArray(rgba), size, size);
    ctx.putImageData(imgData, 0, 0);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

function generateRoofTiles(size: number, maxAnisotropy: number): ProceduralPbrTextureSet {
  const rgba = new Uint8ClampedArray(size * size * 4);
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);

  const cols = 10;
  const rows = 10;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const rowF = v * rows;
    const rowIdx = Math.floor(rowF);
    const localV = fract(rowF);
    const stagger = (rowIdx & 1) * 0.5;

    for (let x = 0; x < size; x++) {
      const u = x / size;
      const colF = u * cols + stagger;
      const colIdx = Math.floor(colF);
      const localU = fract(colF);

      const tileRand = tileHash2D(colIdx, rowIdx, cols, rows, 1103);
      const grain = tileFbm(u, v, 24, 24, 3, 2111);
      const rainStreak = tileFbm(u, v * 0.35, 32, 8, 2, 2293);

      // Curved Japanese kawara ridge profile + crisp overlapping lower lip + subtle round cap bead
      const arch = Math.sin(localU * Math.PI);
      const barrelRidge = Math.pow(Math.max(0, arch), 0.72);
      const sideSeam = smoothstep(0.0, 0.10, localU) * smoothstep(0.0, 0.10, 1.0 - localU);
      const rowLip = smoothstep(0.0, 0.12, localV) * (0.60 + 0.40 * (1.0 - localV));
      const crestBead = smoothstep(0.78, 0.92, localV) * 0.08 * sideSeam;
      const hVal = clamp01(
        barrelRidge * 0.54 * sideSeam + rowLip * 0.36 + crestBead + (grain - 0.5) * 0.08
      );

      // Wet moonlit indigo-slate tiles with crisp dark shadow seams & subtle vertical water streaks
      const seamAo = (0.24 + 0.76 * sideSeam) * (0.30 + 0.70 * smoothstep(0.0, 0.17, localV));
      const shade = (0.74 + tileRand * 0.24 + barrelRidge * 0.36 + (rainStreak - 0.5) * 0.12) * seamAo;

      const r = clamp01((0.56 + grain * 0.12) * shade);
      const g = clamp01((0.68 + grain * 0.14) * shade);
      const b = clamp01((0.86 + grain * 0.16) * shade);

      const idx = y * size + x;
      height[idx] = hVal;
      rough[idx] = clamp01(
        0.76 - barrelRidge * 0.40 * seamAo - rainStreak * 0.10 + (grain - 0.5) * 0.10
      );

      const p = idx * 4;
      rgba[p] = Math.round(r * 255);
      rgba[p + 1] = Math.round(g * 255);
      rgba[p + 2] = Math.round(b * 255);
      rgba[p + 3] = 255;
    }
  }

  return {
    map: buildAlbedoCanvasTexture(rgba, size, maxAnisotropy),
    normalMap: buildNormalMapFromHeight(height, size, 3.6, maxAnisotropy),
    roughnessMap: buildRoughnessMap(rough, size, maxAnisotropy),
  };
}

function generateDarkTimber(size: number, maxAnisotropy: number): ProceduralPbrTextureSet {
  const rgba = new Uint8ClampedArray(size * size * 4);
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);

  const planks = 8;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const plankF = u * planks;
      const plankIdx = Math.floor(plankF);
      const localU = fract(plankF);
      const plankSeed = tileHash2D(plankIdx, 0, planks, 1, 3109);

      // Fine yakisugi charred cedar grain fibers + organic growth knots
      const warp = tileFbm(u + plankSeed, v, 6, 10, 2, 3307) * 0.16;
      const fiberFine = tileFbm(u, v, 48, 6, 3, 3517);
      const rings = 0.5 + 0.5 * Math.sin((localU * 11.0 + warp * 14.0 + plankSeed * 6.28) * Math.PI);

      // Chamfered plank seams & staggered end-grain joints
      const seamX = smoothstep(0.0, 0.065, localU) * smoothstep(0.0, 0.065, 1.0 - localU);
      const jointV = fract(v * 2.0 + plankSeed * 1.7);
      const seamY = smoothstep(0.0, 0.02, jointV) * smoothstep(0.0, 0.02, 1.0 - jointV);
      const seam = seamX * seamY;

      const grainHeight = fiberFine * 0.64 + rings * 0.36;
      const hVal = clamp01((0.24 + grainHeight * 0.76) * seam);

      const tone = (0.62 + plankSeed * 0.26 + (grainHeight - 0.5) * 0.36) * (0.28 + 0.72 * seam);
      const r = clamp01(0.44 * tone);
      const g = clamp01(0.36 * tone);
      const b = clamp01(0.31 * tone);

      const idx = y * size + x;
      height[idx] = hVal;
      rough[idx] = clamp01(0.86 - grainHeight * 0.24 + (1.0 - seam) * 0.14);

      const p = idx * 4;
      rgba[p] = Math.round(r * 255);
      rgba[p + 1] = Math.round(g * 255);
      rgba[p + 2] = Math.round(b * 255);
      rgba[p + 3] = 255;
    }
  }

  return {
    map: buildAlbedoCanvasTexture(rgba, size, maxAnisotropy),
    normalMap: buildNormalMapFromHeight(height, size, 3.2, maxAnisotropy),
    roughnessMap: buildRoughnessMap(rough, size, maxAnisotropy),
  };
}

function generateShojiPaper(size: number, maxAnisotropy: number): ProceduralPbrTextureSet {
  const rgba = new Uint8ClampedArray(size * size * 4);
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);

  const gridX = 4;
  const gridY = 6;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const cellV = fract(v * gridY);
    const barY = cellV < 0.08 || cellV > 0.92;
    const subBarY = Math.abs(cellV - 0.5) < 0.022;

    for (let x = 0; x < size; x++) {
      const u = x / size;
      const cellU = fract(u * gridX);
      const barX = cellU < 0.075 || cellU > 0.925;
      const subBarX = Math.abs(cellU - 0.5) < 0.018;
      const isWood = barX || barY || subBarX || subBarY;

      const idx = y * size + x;
      const p = idx * 4;

      if (isWood) {
        // Fine dark cedar kumiko sub-lattice (prevents flat yellow glow blocks)
        const woodGrain = tileFbm(u, v, 24, 24, 2, 4129);
        const isMain = barX || barY;
        height[idx] = (isMain ? 0.90 : 0.74) + woodGrain * 0.10;
        rough[idx] = 0.82;
        rgba[p] = Math.round((0.14 + woodGrain * 0.05) * 255);
        rgba[p + 1] = Math.round((0.10 + woodGrain * 0.04) * 255);
        rgba[p + 2] = Math.round((0.08 + woodGrain * 0.03) * 255);
        rgba[p + 3] = 255;
      } else {
        // Warm backlit fibrous washi paper with subtle radial cell vignette
        const fiber = tileFbm(u, v, 36, 36, 3, 4447);
        const cx = (cellU - 0.5) * 2.0;
        const cy = (cellV - 0.5) * 2.0;
        const paneGlow = clamp01(1.0 - (cx * cx + cy * cy) * 0.24);
        const warmPaper = 0.72 + paneGlow * 0.24 + (fiber - 0.5) * 0.18;

        height[idx] = 0.24 + fiber * 0.18;
        rough[idx] = clamp01(0.68 + (fiber - 0.5) * 0.14);
        rgba[p] = Math.round(clamp01(1.0 * warmPaper) * 255);
        rgba[p + 1] = Math.round(clamp01(0.76 * warmPaper) * 255);
        rgba[p + 2] = Math.round(clamp01(0.42 * warmPaper) * 255);
        rgba[p + 3] = 255;
      }
    }
  }

  return {
    map: buildAlbedoCanvasTexture(rgba, size, maxAnisotropy),
    normalMap: buildNormalMapFromHeight(height, size, 2.5, maxAnisotropy),
    roughnessMap: buildRoughnessMap(rough, size, maxAnisotropy),
  };
}

function generateWetCobbleStone(size: number, maxAnisotropy: number): ProceduralPbrTextureSet {
  const rgba = new Uint8ClampedArray(size * size * 4);
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);

  const rows = 8;
  const cols = 6;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const rowF = v * rows;
    const rowIdx = Math.floor(rowF);
    const localV = fract(rowF);
    const rowOffset = (rowIdx & 1) * 0.48 + tileHash2D(0, rowIdx, 1, rows, 5011) * 0.16;

    for (let x = 0; x < size; x++) {
      const u = x / size;
      const colF = u * cols + rowOffset;
      const colIdx = Math.floor(colF);
      const localU = fract(colF);

      const blockSeed = tileHash2D(colIdx, rowIdx, cols, rows, 5233);
      const rockMicro = tileFbm(u, v, 24, 24, 3, 5507);
      const mossPatch = tileFbm(u, v, 10, 10, 3, 5741);

      const edgeJitter = (rockMicro - 0.5) * 0.045;
      const borderU = Math.min(localU, 1.0 - localU) + edgeJitter;
      const borderV = Math.min(localV, 1.0 - localV) + edgeJitter;
      const edgeDist = Math.min(borderU, borderV);

      const stoneMask = smoothstep(0.032, 0.105, edgeDist);
      const bevel = smoothstep(0.032, 0.21, edgeDist);
      const hVal = clamp01(stoneMask * (0.46 + bevel * 0.36 + rockMicro * 0.18));

      const blockTone = 0.74 + blockSeed * 0.34 + (rockMicro - 0.5) * 0.26;
      let r = 0.72 * blockTone;
      let g = 0.75 * blockTone;
      let b = 0.80 * blockTone;

      const inGroove = 1.0 - stoneMask;
      const mossAmt = clamp01(inGroove * smoothstep(0.42, 0.70, mossPatch) * 1.18);
      r = lerp(r, 0.20, inGroove * 0.84);
      g = lerp(g, 0.25, inGroove * 0.80);
      b = lerp(b, 0.29, inGroove * 0.78);

      r = lerp(r, 0.18, mossAmt);
      g = lerp(g, 0.37, mossAmt);
      b = lerp(b, 0.28, mossAmt);

      const idx = y * size + x;
      height[idx] = hVal;
      const puddleWet = smoothstep(0.44, 0.76, tileFbm(u, v, 5, 5, 2, 5981));
      rough[idx] = clamp01(lerp(0.92, 0.26 + (1.0 - puddleWet) * 0.34 + (rockMicro - 0.5) * 0.16, stoneMask));

      const p = idx * 4;
      rgba[p] = Math.round(clamp01(r) * 255);
      rgba[p + 1] = Math.round(clamp01(g) * 255);
      rgba[p + 2] = Math.round(clamp01(b) * 255);
      rgba[p + 3] = 255;
    }
  }

  return {
    map: buildAlbedoCanvasTexture(rgba, size, maxAnisotropy),
    normalMap: buildNormalMapFromHeight(height, size, 3.8, maxAnisotropy),
    roughnessMap: buildRoughnessMap(rough, size, maxAnisotropy),
  };
}

function generateTerrainSoilMossRock(size: number, maxAnisotropy: number): ProceduralPbrTextureSet {
  const rgba = new Uint8ClampedArray(size * size * 4);
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;

      const macro = tileFbm(u, v, 5, 5, 3, 6113);
      const mid = tileFbm(u, v, 16, 16, 3, 6397);
      const grit = tileFbm(u, v, 44, 44, 2, 6659);
      const strata = 0.5 + 0.5 * Math.sin((v * 12.0 + macro * 3.8) * Math.PI * 2.0);
      const pebble = smoothstep(0.66, 0.84, grit);

      const hVal = clamp01(macro * 0.40 + mid * 0.32 + grit * 0.18 + pebble * 0.18 + strata * 0.08);

      const shade = clamp01(0.56 + macro * 0.28 + (mid - 0.5) * 0.34 + (grit - 0.5) * 0.24 + pebble * 0.18);
      const mossHint = smoothstep(0.52, 0.78, macro) * 0.12;
      const r = clamp01(shade * (0.96 - mossHint * 0.5));
      const g = clamp01(shade * (1.0 + mossHint * 0.65));
      const b = clamp01(shade * (0.98 + pebble * 0.08));

      const idx = y * size + x;
      height[idx] = hVal;
      rough[idx] = clamp01(0.92 - pebble * 0.34 - smoothstep(0.60, 0.84, macro) * 0.24);

      const p = idx * 4;
      rgba[p] = Math.round(r * 255);
      rgba[p + 1] = Math.round(g * 255);
      rgba[p + 2] = Math.round(b * 255);
      rgba[p + 3] = 255;
    }
  }

  return {
    map: buildAlbedoCanvasTexture(rgba, size, maxAnisotropy),
    normalMap: buildNormalMapFromHeight(height, size, 3.4, maxAnisotropy),
    roughnessMap: buildRoughnessMap(rough, size, maxAnisotropy),
  };
}

function generateBark(size: number, maxAnisotropy: number): ProceduralPbrTextureSet {
  const rgba = new Uint8ClampedArray(size * size * 4);
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;

      const warp = tileFbm(u, v, 5, 10, 2, 7103) * 0.11;
      const ridgeField = tileFbm(fract(u + warp), v, 20, 5, 3, 7351);
      const fissure = smoothstep(0.31, 0.58, ridgeField);
      const fine = tileFbm(u, v, 44, 20, 2, 7607);

      const hVal = clamp01(fissure * 0.78 + fine * 0.22);
      const shade = 0.32 + fissure * 0.68 + (fine - 0.5) * 0.20;

      const r = clamp01(0.68 * shade);
      const g = clamp01(0.72 * shade);
      const b = clamp01(0.76 * shade);

      const idx = y * size + x;
      height[idx] = hVal;
      rough[idx] = clamp01(0.94 - fissure * 0.18);

      const p = idx * 4;
      rgba[p] = Math.round(r * 255);
      rgba[p + 1] = Math.round(g * 255);
      rgba[p + 2] = Math.round(b * 255);
      rgba[p + 3] = 255;
    }
  }

  return {
    map: buildAlbedoCanvasTexture(rgba, size, maxAnisotropy),
    normalMap: buildNormalMapFromHeight(height, size, 4.2, maxAnisotropy),
    roughnessMap: buildRoughnessMap(rough, size, maxAnisotropy),
  };
}

function generateWetFlagstone(size: number, maxAnisotropy: number): ProceduralPbrTextureSet {
  const rgba = new Uint8ClampedArray(size * size * 4);
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);

  const rows = 5;
  const cols = 4;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;

      const rowPos = v * rows;
      const rowIdx = Math.floor(rowPos);
      const rowFrac = rowPos - rowIdx;
      const rowShift = (rowIdx % 2) * 0.48;
      const colPos = fract(u + rowShift / cols) * cols;
      const colIdx = Math.floor(colPos);
      const colFrac = colPos - colIdx;

      const slabHash = tileHash2D(colIdx, rowIdx, cols, rows, 8821);
      const slabTint = 0.78 + slabHash * 0.36;

      const seamX = Math.min(colFrac, 1.0 - colFrac);
      const seamY = Math.min(rowFrac, 1.0 - rowFrac);
      const warpSeam = (tileFbm(u, v, 12, 12, 2, 8923) - 0.5) * 0.011;
      const edgeDist = Math.min(seamX, seamY) + warpSeam;
      const slabMask = smoothstep(0.020, 0.058, edgeDist);
      const bevelEdge = smoothstep(0.018, 0.044, edgeDist) * (1.0 - smoothstep(0.044, 0.086, edgeDist));

      const stoneGrain = tileFbm(u, v, 24, 24, 3, 9109);
      const macroVar = tileFbm(u, v, 6, 6, 3, 9311);
      const crackField = Math.abs(tileFbm(u, v, 10, 10, 2, 9377) - 0.5);
      const crackMask = (1.0 - smoothstep(0.008, 0.024, crackField)) * slabMask * 0.42;

      const puddleField =
        tileFbm(u, v, 4, 4, 3, 9461) * 0.68 +
        tileFbm(u, v, 8, 8, 2, 9587) * 0.32 +
        (1.0 - slabMask) * 0.14;
      const puddleMask = smoothstep(0.50, 0.64, puddleField);

      const dryHeight = clamp01(
        slabMask * (0.64 + stoneGrain * 0.24 + (macroVar - 0.5) * 0.10 - crackMask * 0.22) + bevelEdge * 0.12
      );
      const hVal = lerp(dryHeight, 0.70, puddleMask * 0.82);

      const wetDarken = lerp(1.0, 0.62, puddleMask);
      const shade = clamp01(
        (0.18 + slabMask * 0.58 * slabTint + bevelEdge * 0.14 + (stoneGrain - 0.5) * 0.16 - crackMask * 0.16) *
          wetDarken
      );

      const r = clamp01(0.54 * shade);
      const g = clamp01(0.64 * shade);
      const b = clamp01(0.74 * shade);

      const idx = y * size + x;
      height[idx] = hVal;
      const dryRough = lerp(0.86, 0.54 + (1.0 - stoneGrain) * 0.20, slabMask);
      rough[idx] = clamp01(lerp(dryRough, 0.08 + stoneGrain * 0.08, puddleMask));

      const p = idx * 4;
      rgba[p] = Math.round(r * 255);
      rgba[p + 1] = Math.round(g * 255);
      rgba[p + 2] = Math.round(b * 255);
      rgba[p + 3] = 255;
    }
  }

  return {
    map: buildAlbedoCanvasTexture(rgba, size, maxAnisotropy),
    normalMap: buildNormalMapFromHeight(height, size, 3.2, maxAnisotropy),
    roughnessMap: buildRoughnessMap(rough, size, maxAnisotropy),
  };
}

/**
 * Tactile 512x512 Japanese *kozane* lacquered armor plates + vertical braided *odoshi* cords
 * and crisp metallic rivet reliefs for Samurai Player and Armored Juggernauts.
 */
function generateSamuraiArmorPlates(size: number, maxAnisotropy: number): ProceduralPbrTextureSet {
  const rgba = new Uint8ClampedArray(size * size * 4);
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);

  const lames = 8;
  const cords = 14;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const lamePos = v * lames;
    const lameIdx = Math.floor(lamePos);
    const localV = fract(lamePos);
    const lameJitter = tileHash2D(0, lameIdx, 1, lames, 10301);

    for (let x = 0; x < size; x++) {
      const u = x / size;
      const cordPos = u * cords + (lameIdx & 1) * 0.5;
      const cordFrac = fract(cordPos);

      const fine = tileFbm(u, v, 32, 24, 2, 10513);
      const scratch = tileFbm(u * 2.2, v * 0.4, 24, 8, 2, 10729);

      // Stepped horizontal overlapping armor plate profile
      const lameOverlap = smoothstep(0.0, 0.14, localV) * (1.0 - smoothstep(0.84, 0.99, localV) * 0.35);
      const bevelLip = smoothstep(0.08, 0.22, localV) * (1.0 - smoothstep(0.22, 0.40, localV));

      // Vertical braided odoshi lacing rib pairs running between rows
      const cordBand = Math.exp(-Math.pow((cordFrac - 0.5) / 0.16, 2.0));
      const weaveTick = 0.5 + 0.5 * Math.sin(localV * Math.PI * 6.0);
      const cordRelief = cordBand * (0.65 + 0.35 * weaveTick) * smoothstep(0.10, 0.85, localV);

      const hVal = clamp01(lameOverlap * 0.58 + bevelLip * 0.18 + cordRelief * 0.26 + (fine - 0.5) * 0.06);

      // High-contrast lacquer sheen vs dark recessed lacing seams so ASCII captures crisp rows
      const plateShade = (0.76 + lameJitter * 0.14 + bevelLip * 0.22 + (scratch - 0.5) * 0.12) *
        (0.32 + 0.68 * smoothstep(0.0, 0.15, localV));
      const cordShadow = lerp(1.0, 0.58, cordBand * 0.72);
      const tone = clamp01(plateShade * cordShadow);

      const idx = y * size + x;
      height[idx] = hVal;
      // Lacquered plates glossy (~0.24-0.38), braided silk cords matte (~0.78)
      rough[idx] = clamp01(lerp(0.26 + (1.0 - fine) * 0.16, 0.80, cordBand * 0.85));

      const p = idx * 4;
      rgba[p] = Math.round(tone * 255);
      rgba[p + 1] = Math.round(tone * 0.97 * 255);
      rgba[p + 2] = Math.round(tone * 0.95 * 255);
      rgba[p + 3] = 255;
    }
  }

  return {
    map: buildAlbedoCanvasTexture(rgba, size, maxAnisotropy),
    normalMap: buildNormalMapFromHeight(height, size, 3.6, maxAnisotropy),
    roughnessMap: buildRoughnessMap(rough, size, maxAnisotropy),
  };
}

/**
 * Tactile 512x512 cross-woven sashiko/twill cloth map for Samurai indigo *hakama*,
 * NPC *durumagi* coats, and enemy cloaks/robes.
 */
function generateWovenHakamaCloth(size: number, maxAnisotropy: number): ProceduralPbrTextureSet {
  const rgba = new Uint8ClampedArray(size * size * 4);
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);

  const threads = 28;
  const pleats = 10;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;

      const warp = 0.5 + 0.5 * Math.sin(u * threads * Math.PI * 2.0);
      const weft = 0.5 + 0.5 * Math.sin(v * threads * Math.PI * 2.0);
      const twill = 0.5 + 0.5 * Math.sin((u + v) * threads * Math.PI * 2.0);
      const pleatCrease = 0.5 + 0.5 * Math.cos(u * pleats * Math.PI * 2.0);
      const fabricVar = tileFbm(u, v, 8, 8, 2, 11801);

      const weaveHeight = warp * 0.34 + weft * 0.34 + twill * 0.32;
      const hVal = clamp01(weaveHeight * 0.62 + pleatCrease * 0.28 + (fabricVar - 0.5) * 0.10);
      const shade = clamp01(0.68 + weaveHeight * 0.24 + (pleatCrease - 0.5) * 0.22 + (fabricVar - 0.5) * 0.14);

      const idx = y * size + x;
      height[idx] = hVal;
      rough[idx] = clamp01(0.76 - twill * 0.16 + (1.0 - pleatCrease) * 0.12);

      const p = idx * 4;
      rgba[p] = Math.round(shade * 255);
      rgba[p + 1] = Math.round(shade * 255);
      rgba[p + 2] = Math.round(clamp01(shade * 1.03) * 255);
      rgba[p + 3] = 255;
    }
  }

  return {
    map: buildAlbedoCanvasTexture(rgba, size, maxAnisotropy),
    normalMap: buildNormalMapFromHeight(height, size, 3.0, maxAnisotropy),
    roughnessMap: buildRoughnessMap(rough, size, maxAnisotropy),
  };
}

/**
 * Tactile 512x512 layered fur striations & scalloped feather barbs for Wolves, Deer, Foxes, and Crows.
 */
function generateOrganicFurFeather(size: number, maxAnisotropy: number): ProceduralPbrTextureSet {
  const rgba = new Uint8ClampedArray(size * size * 4);
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);

  const rows = 12;
  const cols = 16;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const rowF = v * rows;
    const rowIdx = Math.floor(rowF);
    const localV = fract(rowF);
    const stagger = (rowIdx & 1) * 0.5;

    for (let x = 0; x < size; x++) {
      const u = x / size;
      const colF = u * cols + stagger;
      const colIdx = Math.floor(colF);
      const localU = fract(colF);

      const tuftHash = tileHash2D(colIdx, rowIdx, cols, rows, 12911);
      const guardHair = tileFbm(u, v * 0.35, 36, 12, 2, 13109);

      // Scalloped overlapping tuft/feather arc + central quill/strand ridge
      const arch = 1.0 - Math.pow(Math.abs(localU - 0.5) * 2.0, 1.6);
      const quill = Math.exp(-Math.pow((localU - 0.5) / 0.11, 2.0));
      const overlap = smoothstep(0.0, 0.22, localV) * (0.45 + 0.55 * (1.0 - localV));
      const tuftVal = clamp01(arch * overlap * 0.65 + quill * 0.22 + guardHair * 0.32);

      const shade = clamp01(0.54 + tuftHash * 0.20 + tuftVal * 0.38);

      const idx = y * size + x;
      height[idx] = tuftVal;
      rough[idx] = clamp01(0.72 - quill * 0.22 + (1.0 - overlap) * 0.18);

      const p = idx * 4;
      rgba[p] = Math.round(shade * 255);
      rgba[p + 1] = Math.round(shade * 255);
      rgba[p + 2] = Math.round(shade * 255);
      rgba[p + 3] = 255;
    }
  }

  return {
    map: buildAlbedoCanvasTexture(rgba, size, maxAnisotropy),
    normalMap: buildNormalMapFromHeight(height, size, 3.4, maxAnisotropy),
    roughnessMap: buildRoughnessMap(rough, size, maxAnisotropy),
  };
}

/**
 * Reusable zero-dependency in-memory Procedural PBR Texture Library.
 * Generates seamless tileable 512×512 Albedo (`SRGBColorSpace`), Tangent Normal (`NoColorSpace`),
 * and Roughness (`NoColorSpace`) textures for world, architecture, character armor, woven cloth,
 * and wildlife fur/plumage so all 3D surfaces feed crisp tactile micro-contrast into the ASCII pipeline.
 */
export class ProceduralTextureLibrary {
  public readonly roofTiles: ProceduralPbrTextureSet;
  public readonly darkTimber: ProceduralPbrTextureSet;
  public readonly shojiPaper: ProceduralPbrTextureSet;
  public readonly wetCobbleStone: ProceduralPbrTextureSet;
  public readonly wetFlagstone: ProceduralPbrTextureSet;
  public readonly terrainSoilMossRock: ProceduralPbrTextureSet;
  public readonly bark: ProceduralPbrTextureSet;
  public readonly samuraiArmorPlates: ProceduralPbrTextureSet;
  public readonly wovenHakamaCloth: ProceduralPbrTextureSet;
  public readonly organicFurFeather: ProceduralPbrTextureSet;

  private readonly allSets: readonly ProceduralPbrTextureSet[];
  private disposed = false;

  constructor(options: ProceduralTextureLibraryOptions = {}) {
    const size = options.size ?? 512;
    const maxAnisotropy = Math.max(1, options.maxAnisotropy ?? 4);

    this.roofTiles = generateRoofTiles(size, maxAnisotropy);
    this.darkTimber = generateDarkTimber(size, maxAnisotropy);
    this.shojiPaper = generateShojiPaper(size, maxAnisotropy);
    this.wetCobbleStone = generateWetCobbleStone(size, maxAnisotropy);
    this.wetFlagstone = generateWetFlagstone(size, maxAnisotropy);
    this.terrainSoilMossRock = generateTerrainSoilMossRock(size, maxAnisotropy);
    this.bark = generateBark(size, maxAnisotropy);
    this.samuraiArmorPlates = generateSamuraiArmorPlates(size, maxAnisotropy);
    this.wovenHakamaCloth = generateWovenHakamaCloth(size, maxAnisotropy);
    this.organicFurFeather = generateOrganicFurFeather(size, maxAnisotropy);

    this.allSets = [
      this.roofTiles,
      this.darkTimber,
      this.shojiPaper,
      this.wetCobbleStone,
      this.wetFlagstone,
      this.terrainSoilMossRock,
      this.bark,
      this.samuraiArmorPlates,
      this.wovenHakamaCloth,
      this.organicFurFeather,
    ];
  }

  public get(family: ProceduralMaterialFamily): ProceduralPbrTextureSet {
    return this[family];
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (let i = 0; i < this.allSets.length; i++) {
      const set = this.allSets[i];
      set.map.dispose();
      set.normalMap.dispose();
      set.roughnessMap.dispose();
    }
  }
}
