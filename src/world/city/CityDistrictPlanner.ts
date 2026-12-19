import {
  CITY_RESERVATION_HALF_SPAN,
  DEFAULT_LAYOUT_SEED,
  WORLD_CHUNK_SIZE,
} from '../WorldLayout';
import { clamp, fbm2D, hash2D, hash2DInt, parseWorldSeed, smoothstep } from '../WorldSeed';

/**
 * Kuroji Imperial City — Deterministic District & Landmark Spatial Planner (Module 4).
 *
 * Spatial Contract:
 * - Geographic center: (0, 0)
 * - Outer urban footprint: organic irregular boundary nested strictly inside the
 *   `1,152 × 1,152 m` (`±576 m`, 24×24 chunks `[-12, 11]`) reserved plateau from `WorldLayout`.
 * - Six distinct districts with bespoke silhouettes, palettes, building heights, and density:
 *   1. `imperial`    — Grand Palace, tiered pagodas, walled gardens & Arrival Plaza (0, 2)
 *   2. `commercial`  — Neon market streets, shops, restaurants, lantern alleys & arcades
 *   3. `financial`   — Tall glass-steel skyscrapers, setbacks, skybridges & luminous towers
 *   4. `residential` — Machiya houses, courtyard apartments, pocket parks & quiet alleys
 *   5. `industrial`  — Workshops, warehouses, cooling stacks, power reactor & service yards
 *   6. `transport`   — Central station, dual elevated rail platforms & bus terminal
 *
 * Pure & zero-GC on hot queries: zero Three.js dependencies.
 */

export type CityDistrictId =
  | 'imperial'
  | 'commercial'
  | 'financial'
  | 'residential'
  | 'industrial'
  | 'transport';

export const ALL_CITY_DISTRICTS: readonly CityDistrictId[] = [
  'imperial',
  'commercial',
  'financial',
  'residential',
  'industrial',
  'transport',
] as const;

export interface CityDistrictPalette {
  readonly id: CityDistrictId;
  readonly displayName: string;
  readonly wallColorHex: number;
  readonly trimColorHex: number;
  readonly roofColorHex: number;
  readonly accentNeonHex: number;
  readonly secondaryNeonHex: number;
  readonly sidewalkColorHex: number;
  readonly minFloors: number;
  readonly maxFloors: number;
  readonly density: number; // [0..1] lot fill probability
  readonly roofStyle: 'imperial_curved' | 'mixed_neon' | 'tower_glass' | 'machiya_gable' | 'industrial_truss' | 'transit_vault';
  readonly minimapColor: string;
}

export const CITY_DISTRICT_DEFS: Readonly<Record<CityDistrictId, CityDistrictPalette>> = {
  imperial: {
    id: 'imperial',
    displayName: 'Distrito Imperial',
    wallColorHex: 0x3b353c,
    trimColorHex: 0x8f2930,
    roofColorHex: 0x1e2836,
    accentNeonHex: 0xffb84d,
    secondaryNeonHex: 0xf43f5e,
    sidewalkColorHex: 0x626f7e,
    minFloors: 2,
    maxFloors: 5,
    density: 0.56,
    roofStyle: 'imperial_curved',
    minimapColor: '#f59e0b',
  },
  commercial: {
    id: 'commercial',
    displayName: 'Distrito Comercial',
    wallColorHex: 0x353c4c,
    trimColorHex: 0x4c586d,
    roofColorHex: 0x222938,
    accentNeonHex: 0xff426a,
    secondaryNeonHex: 0x38e4ff,
    sidewalkColorHex: 0x576374,
    minFloors: 2,
    maxFloors: 7,
    density: 0.88,
    roofStyle: 'mixed_neon',
    minimapColor: '#f43f5e',
  },
  financial: {
    id: 'financial',
    displayName: 'Financeiro & Tech',
    wallColorHex: 0x273549,
    trimColorHex: 0x425b78,
    roofColorHex: 0x1a2638,
    accentNeonHex: 0x38e4ff,
    secondaryNeonHex: 0xa855f7,
    sidewalkColorHex: 0x5a6e82,
    minFloors: 5,
    maxFloors: 13,
    density: 0.82,
    roofStyle: 'tower_glass',
    minimapColor: '#38bdf8',
  },
  residential: {
    id: 'residential',
    displayName: 'Distrito Residencial',
    wallColorHex: 0x404248,
    trimColorHex: 0x57483f,
    roofColorHex: 0x262d36,
    accentNeonHex: 0xffc97a,
    secondaryNeonHex: 0x60a5fa,
    sidewalkColorHex: 0x5f6a73,
    minFloors: 1,
    maxFloors: 4,
    density: 0.72,
    roofStyle: 'machiya_gable',
    minimapColor: '#84cc16',
  },
  industrial: {
    id: 'industrial',
    displayName: 'Distrito Industrial',
    wallColorHex: 0x373a3d,
    trimColorHex: 0x564d42,
    roofColorHex: 0x26292d,
    accentNeonHex: 0xf59e0b,
    secondaryNeonHex: 0x22d3ee,
    sidewalkColorHex: 0x4c5258,
    minFloors: 1,
    maxFloors: 3,
    density: 0.68,
    roofStyle: 'industrial_truss',
    minimapColor: '#a16207',
  },
  transport: {
    id: 'transport',
    displayName: 'Hub de Transporte',
    wallColorHex: 0x303c4a,
    trimColorHex: 0x4e647a,
    roofColorHex: 0x202b38,
    accentNeonHex: 0x22d3ee,
    secondaryNeonHex: 0xffb84d,
    sidewalkColorHex: 0x5f7182,
    minFloors: 1,
    maxFloors: 3,
    density: 0.48,
    roofStyle: 'transit_vault',
    minimapColor: '#22d3ee',
  },
};

export type CityLandmarkKind =
  | 'imperial_palace'
  | 'arrival_plaza'
  | 'central_station'
  | 'bus_terminal'
  | 'sky_tower_alpha'
  | 'grand_pagoda_east'
  | 'industrial_reactor'
  | 'market_arcade';

export interface CityLandmarkSpec {
  readonly id: CityLandmarkKind;
  readonly name: string;
  readonly district: CityDistrictId;
  readonly x: number;
  readonly z: number;
  readonly halfW: number;
  readonly halfD: number;
  readonly height: number;
  readonly rotationY: number;
  readonly entranceX: number;
  readonly entranceZ: number;
}

export interface CityLotSpec {
  readonly id: string;
  readonly district: CityDistrictId;
  readonly blockX: number;
  readonly blockZ: number;
  readonly lotIndex: number;
  readonly x: number;
  readonly z: number;
  readonly width: number;
  readonly depth: number;
  readonly floors: number;
  readonly height: number;
  readonly rotationY: number;
  readonly seed: number;
  readonly hasEntrance: boolean;
  readonly isCornerLot: boolean;
  readonly isPark: boolean;
  readonly neonVariant: 0 | 1 | 2;
}

export interface CityDistrictWeights {
  imperial: number;
  commercial: number;
  financial: number;
  residential: number;
  industrial: number;
  transport: number;
}

export function createCityDistrictWeights(): CityDistrictWeights {
  return {
    imperial: 0,
    commercial: 0,
    financial: 0,
    residential: 0,
    industrial: 0,
    transport: 0,
  };
}

/**
 * Named architectural landmarks anchoring Kuroji Imperial City.
 * Positioned strictly outside Spawn (0, 2) and arterial carriageways so streets stay wide & navigable.
 */
export const CITY_LANDMARKS: readonly CityLandmarkSpec[] = [
  {
    id: 'arrival_plaza',
    name: 'Praça Imperial de Chegada',
    district: 'imperial',
    x: 0,
    z: 0,
    halfW: 16,
    halfD: 16,
    height: 6.5,
    rotationY: 0,
    entranceX: 0,
    entranceZ: 14,
  },
  {
    id: 'imperial_palace',
    name: 'Palácio Imperial de Kuroji',
    district: 'imperial',
    x: -72,
    z: -72,
    halfW: 16.5,
    halfD: 16.5,
    height: 36,
    rotationY: 0,
    entranceX: -72,
    entranceZ: -54,
  },
  {
    id: 'grand_pagoda_east',
    name: 'Grande Pagode do Leste',
    district: 'imperial',
    x: 144,
    z: -48,
    halfW: 12,
    halfD: 12,
    height: 32,
    rotationY: 0,
    entranceX: 144,
    entranceZ: -35,
  },
  {
    id: 'sky_tower_alpha',
    name: 'Torre Celeste Kuroji',
    district: 'financial',
    x: 240,
    z: -144,
    halfW: 14,
    halfD: 14,
    height: 58,
    rotationY: 0,
    entranceX: 240,
    entranceZ: -129,
  },
  {
    id: 'market_arcade',
    name: 'Galeria das Lanternas',
    district: 'commercial',
    x: -144,
    z: 144,
    halfW: 15,
    halfD: 15,
    height: 15,
    rotationY: 0,
    entranceX: -144,
    entranceZ: 160,
  },
  {
    id: 'central_station',
    name: 'Estação Central Kuroji',
    district: 'transport',
    x: 0,
    z: 264,
    halfW: 22,
    halfD: 14,
    height: 17,
    rotationY: 0,
    entranceX: 0,
    entranceZ: 248,
  },
  {
    id: 'bus_terminal',
    name: 'Terminal Imperial de Ônibus',
    district: 'transport',
    x: 120,
    z: 264,
    halfW: 18,
    halfD: 12,
    height: 9.5,
    rotationY: 0,
    entranceX: 120,
    entranceZ: 251,
  },
  {
    id: 'industrial_reactor',
    name: 'Usina Reatora de Kuroji',
    district: 'industrial',
    x: -336,
    z: 240,
    halfW: 16,
    halfD: 16,
    height: 24,
    rotationY: 0,
    entranceX: -320,
    entranceZ: 240,
  },
] as const;

// Mean urban boundary sits safely inside the ±576 m reserved plateau, leaving an organic park belt
export const CITY_MEAN_RADIUS = 492;
export const CITY_MAX_RADIUS = CITY_RESERVATION_HALF_SPAN - 18; // 558 m
export const CITY_MIN_CHUNK = -12;
export const CITY_MAX_CHUNK = 11;
export const CITY_BLOCK_SIZE = WORLD_CHUNK_SIZE; // 48 m chunk-aligned urban block grid

/**
 * Deterministic spatial planner for districts, organic city boundaries, parks, canals,
 * landmarks, and parcel lots across Kuroji Imperial City.
 */
export class CityDistrictPlanner {
  public readonly seed: number;
  private readonly warpSeedA: number;
  private readonly warpSeedB: number;
  private readonly lobePhases: readonly [number, number, number];
  private readonly lotCache = new Map<number, readonly CityLotSpec[]>();

  constructor(seedInput: number | string = DEFAULT_LAYOUT_SEED) {
    this.seed = typeof seedInput === 'number' ? seedInput | 0 : parseWorldSeed(seedInput);
    this.warpSeedA = (this.seed + 71011) | 0;
    this.warpSeedB = (this.seed + 74203) | 0;
    this.lobePhases = [
      hash2D(3, 17, this.warpSeedA) * Math.PI * 2,
      hash2D(11, 29, this.warpSeedB) * Math.PI * 2,
      hash2D(23, 7, (this.seed + 77317) | 0) * Math.PI * 2,
    ];
  }

  /**
   * Organic signed distance to the outer boundary of Kuroji Imperial City:
   * - `< 0`: strictly inside the city footprint
   * - `0`: irregular outer urban edge (parks/walls/greenbelt)
   * - `> 0`: outside city (natural continent terrain)
   *
   * Never forms a rigid square and stays strictly inside `WorldLayout`'s ±576 m reservation.
   */
  public sampleCitySignedDistance(x: number, z: number): number {
    const r = Math.hypot(x, z);
    if (r < 220) return r - CITY_MEAN_RADIUS;

    const theta = Math.atan2(z, x);
    const lobes =
      Math.cos(theta * 3 + this.lobePhases[0]) * 28 +
      Math.sin(theta * 4 + this.lobePhases[1]) * 24 +
      Math.cos(theta * 6 + this.lobePhases[2]) * 14;
    const warpNoise =
      fbm2D(x * 0.0028 + 4.3, z * 0.0028 - 2.9, this.warpSeedA, 2, 2.0, 0.5) * 44;

    // Slight elongation around the South Transport corridor (+Z) and East Financial spine (+X)
    const southBulge = smoothstep(0.35, 1.0, z / Math.max(1, r)) * 22;
    const effectiveRadius = clamp(CITY_MEAN_RADIUS + lobes + warpNoise + southBulge, 420, CITY_MAX_RADIUS);
    const rawSdf = r - effectiveRadius;

    // Softly guard against crossing the ±558 m outer bound of the reserved plateau
    const boxOutside = Math.max(Math.abs(x), Math.abs(z)) - CITY_MAX_RADIUS;
    return Math.max(rawSdf, boxOutside);
  }

  public isInsideCity(x: number, z: number, margin = 0): boolean {
    return this.sampleCitySignedDistance(x, z) <= -margin;
  }

  /**
   * Returns true if the 48×48 m chunk `(chunkX, chunkZ)` overlaps the organic urban footprint.
   */
  public intersectsChunk(chunkX: number, chunkZ: number): boolean {
    if (
      chunkX < CITY_MIN_CHUNK ||
      chunkX > CITY_MAX_CHUNK ||
      chunkZ < CITY_MIN_CHUNK ||
      chunkZ > CITY_MAX_CHUNK
    ) {
      return false;
    }
    const minX = chunkX * WORLD_CHUNK_SIZE;
    const minZ = chunkZ * WORLD_CHUNK_SIZE;
    const maxX = minX + WORLD_CHUNK_SIZE;
    const maxZ = minZ + WORLD_CHUNK_SIZE;
    const cx = clamp(0, minX, maxX);
    const cz = clamp(0, minZ, maxZ);
    // Conservative check against closest point on chunk to origin plus all 4 corners
    if (this.sampleCitySignedDistance(cx, cz) <= 12) return true;
    return (
      this.sampleCitySignedDistance(minX, minZ) <= 0 ||
      this.sampleCitySignedDistance(maxX, minZ) <= 0 ||
      this.sampleCitySignedDistance(minX, maxZ) <= 0 ||
      this.sampleCitySignedDistance(maxX, maxZ) <= 0
    );
  }

  /**
   * Evaluates smooth organic district weights at `(x, z)` with zero allocations.
   * All 6 districts occupy clear, memorable urban sectors around the central Imperial core.
   */
  public getDistrictWeightsInto(
    x: number,
    z: number,
    out: CityDistrictWeights
  ): CityDistrictId {
    // Subtle domain warp so district borders undulate organically around avenues & parks
    const wx = x + fbm2D(x * 0.0036 + 2.1, z * 0.0036 - 5.4, this.warpSeedA, 2) * 38;
    const wz = z + fbm2D(x * 0.0036 - 7.8, z * 0.0036 + 3.2, this.warpSeedB, 2) * 38;
    const r = Math.hypot(wx, wz);

    // 1. Imperial Core — central ceremonial crown (0,0) plus northern palace grounds
    const impDist = Math.hypot(wx + 12, wz + 28);
    const wImperial = Math.exp(-Math.pow(impDist / 168, 2.6)) * 2.6;

    // 2. Transport Hub — southern rail spine & Central Station corridor (z ≈ +240..+360)
    const transDx = Math.max(0, Math.abs(wx - 40) - 120) / 115;
    const transDz = (wz - 285) / 86;
    const wTransport = Math.exp(-(transDx * transDx + transDz * transDz) * 1.45) * 2.35;

    // 3. Financial / Tech — soaring NE & East skyline sector
    const finDx = (wx - 245) / 185;
    const finDz = (wz + 125) / 175;
    const wFinancial = Math.exp(-(finDx * finDx + finDz * finDz) * 1.15) * 2.15;

    // 4. Commercial — bustling South-West & South-East inner market belts
    const comDistA = Math.hypot((wx + 150) / 150, (wz - 105) / 135);
    const comDistB = Math.hypot((wx - 210) / 145, (wz - 100) / 125);
    const wCommercial = Math.max(
      Math.exp(-comDistA * comDistA * 1.3),
      Math.exp(-comDistB * comDistB * 1.25)
    ) * 1.85;

    // 5. Industrial — outer West / South-West utility, power & manufacturing belt
    const indDx = (wx + 340) / 165;
    const indDz = (wz - 210) / 175;
    const wIndustrial = Math.exp(-(indDx * indDx + indDz * indDz) * 1.1) * 2.15;

    // 6. Residential — outer North-West, North, and West quiet machiya/apartment rings
    const resDistA = Math.hypot((wx + 240) / 215, (wz + 190) / 195);
    const resDistB = Math.hypot((wx - 15) / 225, (wz + 335) / 135);
    const wResidential = Math.max(
      Math.exp(-resDistA * resDistA * 1.05),
      Math.exp(-resDistB * resDistB * 1.15),
      smoothstep(235, 360, r) * 0.36
    ) * 1.75;

    const sum =
      wImperial + wCommercial + wFinancial + wResidential + wIndustrial + wTransport + 1e-6;
    out.imperial = wImperial / sum;
    out.commercial = wCommercial / sum;
    out.financial = wFinancial / sum;
    out.residential = wResidential / sum;
    out.industrial = wIndustrial / sum;
    out.transport = wTransport / sum;

    // Exact Arrival Plaza guarantee around spawn (0, 2)
    if (x * x + z * z < 44 * 44) return 'imperial';

    let best: CityDistrictId = 'imperial';
    let bestW = out.imperial;
    if (out.commercial > bestW) {
      bestW = out.commercial;
      best = 'commercial';
    }
    if (out.financial > bestW) {
      bestW = out.financial;
      best = 'financial';
    }
    if (out.residential > bestW) {
      bestW = out.residential;
      best = 'residential';
    }
    if (out.industrial > bestW) {
      bestW = out.industrial;
      best = 'industrial';
    }
    if (out.transport > bestW) {
      best = 'transport';
    }
    return best;
  }

  private readonly scratchWeights = createCityDistrictWeights();

  public getDistrictAt(x: number, z: number): CityDistrictId {
    return this.getDistrictWeightsInto(x, z, this.scratchWeights);
  }

  /**
   * Returns a `[0..1]` weight for curated urban parks, walled imperial gardens, and perimeter greenbelt.
   */
  public sampleParkWeight(x: number, z: number): number {
    const citySdf = this.sampleCitySignedDistance(x, z);
    if (citySdf > 24) return 0;

    // Keep immediate Arrival Plaza stone-paved, not overgrown
    if (x * x + z * z < 28 * 28) return 0;

    // Imperial Palace North & East walled zen gardens
    const gEast = Math.hypot(x - 144, z + 48);
    if (gEast < 26 && gEast > 13) {
      return smoothstep(13, 18, gEast) * (1 - smoothstep(22, 26, gEast));
    }
    const gNorth = Math.hypot(x - 36, z + 116);
    if (gNorth < 28) {
      return 1 - smoothstep(18, 28, gNorth);
    }

    // Perimeter greenbelt softens the organic edge of Kuroji Imperial City into the continent
    const edgeBelt = smoothstep(-58, -14, citySdf) * (1 - smoothstep(-6, 16, citySdf));

    // Pocket parks in residential & commercial blocks
    const blockX = Math.floor(x / CITY_BLOCK_SIZE);
    const blockZ = Math.floor(z / CITY_BLOCK_SIZE);
    const parkRoll = hash2D(blockX, blockZ, (this.seed + 83417) | 0);
    const dist = this.getDistrictAt(blockX * CITY_BLOCK_SIZE + 24, blockZ * CITY_BLOCK_SIZE + 24);
    if (
      (dist === 'residential' && parkRoll > 0.84) ||
      (dist === 'commercial' && parkRoll > 0.92) ||
      (dist === 'imperial' && parkRoll > 0.80)
    ) {
      const lx = x - (blockX * CITY_BLOCK_SIZE + 24);
      const lz = z - (blockZ * CITY_BLOCK_SIZE + 24);
      const boxD = Math.max(Math.abs(lx), Math.abs(lz));
      if (boxD < 15) return Math.max(edgeBelt, 1 - smoothstep(10, 15, boxD));
    }

    return edgeBelt;
  }

  /**
   * Returns `[0..1]` mask for the shallow ornamental moat/canal flanking the Imperial Garden edge.
   * Never crosses spawn (0, 2) or arterial roads without a deck.
   */
  public sampleOrnamentalCanalMask(x: number, z: number): number {
    // East-West ceremonial canal north of the Palace garden (z ≈ -164) and partial west flank
    if (z < -178 || z > -150) return 0;
    if (Math.abs(x) > 168 || Math.abs(x) < 18) return 0;
    const centerZ = -164 + Math.sin(x * 0.032) * 3.5;
    const d = Math.abs(z - centerZ);
    return 1 - smoothstep(2.6, 5.2, d);
  }

  public getLandmarkAt(x: number, z: number, padding = 4): CityLandmarkSpec | null {
    for (let i = 0; i < CITY_LANDMARKS.length; i++) {
      const lm = CITY_LANDMARKS[i];
      if (
        Math.abs(x - lm.x) <= lm.halfW + padding &&
        Math.abs(z - lm.z) <= lm.halfD + padding
      ) {
        return lm;
      }
    }
    return null;
  }

  public getLandmarksInBounds(
    minX: number,
    minZ: number,
    maxX: number,
    maxZ: number
  ): CityLandmarkSpec[] {
    const out: CityLandmarkSpec[] = [];
    for (let i = 0; i < CITY_LANDMARKS.length; i++) {
      const lm = CITY_LANDMARKS[i];
      if (
        lm.x + lm.halfW >= minX &&
        lm.x - lm.halfW <= maxX &&
        lm.z + lm.halfD >= minZ &&
        lm.z - lm.halfD <= maxZ
      ) {
        out.push(lm);
      }
    }
    return out;
  }

  /**
   * Deterministically subdivides urban chunk-block `(blockX, blockZ)` into buildable parcels
   * strictly respecting roads, sidewalks, Arrival Plaza, elevated rail corridor (`z = 264`),
   * and exclusive landmarks.
   */
  public getBlockLots(blockX: number, blockZ: number): readonly CityLotSpec[] {
    const key = (blockX + 1024) * 2048 + (blockZ + 1024);
    const cached = this.lotCache.get(key);
    if (cached) return cached;

    const out: CityLotSpec[] = [];
    const minX = blockX * CITY_BLOCK_SIZE;
    const minZ = blockZ * CITY_BLOCK_SIZE;
    const cx = minX + CITY_BLOCK_SIZE * 0.5;
    const cz = minZ + CITY_BLOCK_SIZE * 0.5;

    // Exclude blocks outside organic city edge
    if (this.sampleCitySignedDistance(cx, cz) > -8) {
      this.storeLotCache(key, out);
      return out;
    }

    // Reserve Arrival Plaza around (0, 0) & spawn (0, 2) completely clear of solid buildings!
    if (Math.hypot(cx, cz) < 42) {
      this.storeLotCache(key, out);
      return out;
    }

    // Exclude blocks dominated by named Landmarks (rendered exclusively by CityBuildingGenerator)
    const lm = this.getLandmarkAt(cx, cz, 8);
    if (lm) {
      this.storeLotCache(key, out);
      return out;
    }

    // Keep elevated transit corridor along z = 264 (z ∈ [240, 288]) clear for viaduct & platforms
    if (blockZ === 5 && Math.abs(cx) <= 360) {
      this.storeLotCache(key, out);
      return out;
    }

    const district = this.getDistrictAt(cx, cz);
    const def = CITY_DISTRICT_DEFS[district];
    const blockSeed = hash2DInt(blockX, blockZ, (this.seed + 91453) | 0);

    // Check whether this block hosts a dedicated pocket park
    const isParkBlock =
      (district === 'residential' && hash2D(blockX, blockZ, (this.seed + 83417) | 0) > 0.84) ||
      (district === 'commercial' && hash2D(blockX, blockZ, (this.seed + 83417) | 0) > 0.92) ||
      (district === 'imperial' && hash2D(blockX, blockZ, (this.seed + 83417) | 0) > 0.80);

    // Compute exact inset from chunk edges so arterials, collectors & sidewalks never get clipped by walls!
    // Arterials lie on x = 0, ±192, ±384; collectors on ±96, ±288. Half-corridor = 10.5m (art) / 7.8m (col) / 5.5m (local).
    const edgeInset = (coord: number): number => {
      const m = Math.abs(coord);
      if (m % 192 === 0) return 11.4; // arterial carriageway + sidewalk + buffer
      if (m % 96 === 0) return 8.6; // collector carriageway + sidewalk + buffer
      return 6.2; // local street / alley margin + sidewalk
    };

    const padW = edgeInset(minX);
    const padE = edgeInset(minX + CITY_BLOCK_SIZE);
    const padN = edgeInset(minZ);
    const padS = edgeInset(minZ + CITY_BLOCK_SIZE);

    const usableMinX = minX + padW;
    const usableMaxX = minX + CITY_BLOCK_SIZE - padE;
    const usableMinZ = minZ + padN;
    const usableMaxZ = minZ + CITY_BLOCK_SIZE - padS;
    const usableW = usableMaxX - usableMinX;
    const usableD = usableMaxZ - usableMinZ;

    if (usableW < 9 || usableD < 9) {
      this.storeLotCache(key, out);
      return out;
    }

    if (isParkBlock) {
      out.push({
        id: `lot_${blockX}_${blockZ}_park`,
        district,
        blockX,
        blockZ,
        lotIndex: 0,
        x: (usableMinX + usableMaxX) * 0.5,
        z: (usableMinZ + usableMaxZ) * 0.5,
        width: usableW,
        depth: usableD,
        floors: 0,
        height: 0,
        rotationY: 0,
        seed: blockSeed,
        hasEntrance: false,
        isCornerLot: false,
        isPark: true,
        neonVariant: 0,
      });
      this.storeLotCache(key, out);
      return out;
    }

    // Subdivide block according to district urban grain (with alleys between parcels!)
    let cols = 2;
    let rows = 2;
    let alleyGap = 3.2;

    if (district === 'financial') {
      cols = usableW > 24 && (blockSeed & 1) === 0 ? 2 : 1;
      rows = usableD > 24 && (blockSeed & 2) === 0 ? 2 : 1;
      alleyGap = 3.6;
    } else if (district === 'industrial') {
      cols = usableW > 22 ? 2 : 1;
      rows = 1;
      alleyGap = 3.8;
    } else if (district === 'imperial') {
      cols = 1;
      rows = 1;
      alleyGap = 4.0;
    } else if (district === 'transport') {
      cols = usableW > 22 ? 2 : 1;
      rows = 1;
      alleyGap = 4.2;
    } else if (district === 'commercial') {
      cols = 2;
      rows = 2;
      alleyGap = 2.6;
    } else {
      // residential
      cols = 2;
      rows = 2;
      alleyGap = 3.0;
    }

    const cellW = (usableW - alleyGap * (cols - 1)) / cols;
    const cellD = (usableD - alleyGap * (rows - 1)) / rows;
    if (cellW < 5.5 || cellD < 5.5) {
      cols = 1;
      rows = 1;
    }

    const finalCellW = (usableW - alleyGap * (cols - 1)) / cols;
    const finalCellD = (usableD - alleyGap * (rows - 1)) / rows;

    let lotIdx = 0;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const lx = usableMinX + c * (finalCellW + alleyGap) + finalCellW * 0.5;
        const lz = usableMinZ + r * (finalCellD + alleyGap) + finalCellD * 0.5;
        if (!this.isInsideCity(lx, lz, 6)) continue;

        const lotSeed = hash2DInt(blockX * 7 + c, blockZ * 13 + r, (blockSeed ^ 0x5f3759df) | 0);
        const densityRoll = hash2D(blockX * 3 + c, blockZ * 5 + r, (this.seed + 99123) | 0);
        if (densityRoll > def.density && lotIdx > 0) {
          // Occasional courtyard/pocket garden gap inside dense blocks
          continue;
        }

        // Keep sightline corridor behind/in front of spawn (0,2) open at low-medium height
        const distFromSpawn = Math.hypot(lx, lz - 2);
        const distScale = distFromSpawn < 65 ? 0.55 : distFromSpawn < 110 ? 0.78 : 1.0;

        const floorSpan = Math.max(1, def.maxFloors - def.minFloors + 1);
        const tFloor = ((lotSeed >>> 4) % 100) / 100;
        const rawFloors = def.minFloors + Math.floor(tFloor * floorSpan);
        const floors = Math.max(def.minFloors, Math.round(rawFloors * distScale));
        const floorHeight =
          district === 'financial' ? 3.85 : district === 'industrial' ? 4.2 : 3.25;
        const height = floors * floorHeight + (district === 'imperial' ? 2.4 : 1.1);

        // Shrink footprint slightly inside parcel cell for crisp eaves/sidewalk setbacks
        const shrinkX = 0.84 + ((lotSeed >>> 10) % 12) * 0.01;
        const shrinkZ = 0.84 + ((lotSeed >>> 14) % 12) * 0.01;
        const w = Math.max(5.0, finalCellW * shrinkX);
        const d = Math.max(5.0, finalCellD * shrinkZ);

        // Face outward toward nearest perimeter street
        let rotY = 0;
        if (r === 0 && rows > 1) rotY = Math.PI;
        else if (c === 0 && cols > 1 && r === rows - 1) rotY = -Math.PI * 0.5;
        else if (c === cols - 1 && cols > 1) rotY = Math.PI * 0.5;
        else rotY = 0;

        const neonVariant = ((lotSeed >>> 18) % 3) as 0 | 1 | 2;

        out.push({
          id: `lot_${blockX}_${blockZ}_${lotIdx}`,
          district,
          blockX,
          blockZ,
          lotIndex: lotIdx,
          x: lx,
          z: lz,
          width: w,
          depth: d,
          floors,
          height,
          rotationY: rotY,
          seed: lotSeed,
          hasEntrance: true,
          isCornerLot: (c === 0 || c === cols - 1) && (r === 0 || r === rows - 1),
          isPark: false,
          neonVariant,
        });
        lotIdx++;
      }
    }

    this.storeLotCache(key, out);
    return out;
  }

  private storeLotCache(key: number, value: readonly CityLotSpec[]): void {
    if (this.lotCache.size > 1024) {
      this.lotCache.clear();
    }
    this.lotCache.set(key, value);
  }
}
