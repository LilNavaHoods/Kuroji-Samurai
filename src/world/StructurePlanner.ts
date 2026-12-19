import { BiomeId, createBiomeWeights } from './BiomeSystem';
import {
  getCityReservationWeight,
  isInsideChunkBounds,
  sampleCoastSignedDistance,
  sampleContinentMask,
} from './WorldLayout';
import { hash2D, hash2DInt } from './WorldSeed';

export const STRUCTURE_REGION_CHUNKS = 3; // 3×3 chunks = 144×144m macro-regions

export type StructureArchetypeId =
  | 'hamlet_village'
  | 'grand_pagoda_shrine'
  | 'forest_hermit_hut'
  | 'ancient_ruins'
  | 'watchtower_outpost'
  | 'river_crossing';

export const ALL_STRUCTURE_ARCHETYPES: readonly StructureArchetypeId[] = [
  'hamlet_village',
  'grand_pagoda_shrine',
  'forest_hermit_hut',
  'ancient_ruins',
  'watchtower_outpost',
  'river_crossing',
];

export type PropertyType = 'Santuário' | 'Casa de Chá' | 'Fazenda Noturna' | 'Posto de Guarda';

export interface PropertyPlacementSpec {
  id: string;
  chunkX: number;
  chunkZ: number;
  regionX: number;
  regionZ: number;
  archetype: StructureArchetypeId;
  variantSeed: number;
  name: string;
  type: PropertyType;
  faction: string;
  biome: BiomeId;
  centerX: number;
  centerZ: number;
  padHeight: number;
  innerRadius: number;
  outerRadius: number;
  rotationY: number;
  /** When false (e.g. `river_crossing`), the river channel under the bridge is NOT flattened dry. */
  flattenTerrain: boolean;
}

export interface StructureTerrainProbe {
  readonly seed: number;
  readonly chunkSize: number;
  readonly waterLevel: number;
  sampleRawHeight(x: number, z: number): number;
  sampleRiverRidge(x: number, z: number): number;
  sampleBiomeWeightsInto(
    x: number,
    z: number,
    out: ReturnType<typeof createBiomeWeights>
  ): BiomeId;
  hydrology?: {
    isDeepWaterAt(x: number, z: number): boolean;
    sampleMainLakeSignedDistance(x: number, z: number): number;
  };
}

const ARCHETYPE_PROPERTY_TYPE: Readonly<Record<StructureArchetypeId, PropertyType>> = {
  hamlet_village: 'Fazenda Noturna',
  grand_pagoda_shrine: 'Santuário',
  forest_hermit_hut: 'Casa de Chá',
  ancient_ruins: 'Santuário',
  watchtower_outpost: 'Posto de Guarda',
  river_crossing: 'Casa de Chá',
};

const ARCHETYPE_FACTIONS: Readonly<Record<StructureArchetypeId, string>> = {
  hamlet_village: 'Comunidade do Vale',
  grand_pagoda_shrine: 'Ordem da Névoa',
  forest_hermit_hut: 'Eremitas do Bosque',
  ancient_ruins: 'Antigos de Kuroji',
  watchtower_outpost: 'Vigia de Kuroji',
  river_crossing: 'Clã dos Viajantes',
};

const ARCHETYPE_PREFIXES: Readonly<Record<StructureArchetypeId, readonly string[]>> = {
  hamlet_village: ['Vilarejo', 'Aldeia', 'Quinta', 'Solar'],
  grand_pagoda_shrine: ['Grande Pagode', 'Santuário', 'Templo Alto', 'Pavilhão'],
  forest_hermit_hut: ['Cabana', 'Refúgio', 'Abrigo', 'Ermida'],
  ancient_ruins: ['Ruínas', 'Altar Caído', 'Arco Antigo', 'Pedras'],
  watchtower_outpost: ['Torre de Vigia', 'Posto', 'Bastião', 'Atalaia'],
  river_crossing: ['Travessia', 'Ponte', 'Cais de Chá', 'Vau'],
};

const ARCHETYPE_SUFFIXES: readonly string[] = [
  'da Névoa',
  'de Kuroji',
  'do Pinheiro Negro',
  'da Lua Fria',
  'das Lanternas',
  'do Bambuzal',
  'do Vale Silencioso',
  'do Rio Sombrio',
  'da Pedra Antiga',
  'do Crepúsculo',
  'do Vento Norte',
  'da Garça Branca',
];

const ARCHETYPE_RADII: Readonly<
  Record<StructureArchetypeId, { innerRadius: number; outerRadius: number }>
> = {
  hamlet_village: { innerRadius: 10.6, outerRadius: 16.8 },
  grand_pagoda_shrine: { innerRadius: 10.0, outerRadius: 16.4 },
  forest_hermit_hut: { innerRadius: 7.4, outerRadius: 13.0 },
  ancient_ruins: { innerRadius: 8.6, outerRadius: 14.4 },
  watchtower_outpost: { innerRadius: 7.8, outerRadius: 13.4 },
  river_crossing: { innerRadius: 7.2, outerRadius: 12.6 },
};

function packRegionKey(rx: number, rz: number): number {
  return (rx + 32768) * 65536 + (rz + 32768);
}

function estimateRawSlope(probe: StructureTerrainProbe, x: number, z: number): number {
  const step = 2.4;
  const hL = probe.sampleRawHeight(x - step, z);
  const hR = probe.sampleRawHeight(x + step, z);
  const hD = probe.sampleRawHeight(x, z - step);
  const hU = probe.sampleRawHeight(x, z + step);
  const dhdx = (hR - hL) / (2 * step);
  const dhdz = (hU - hD) / (2 * step);
  const grad = Math.hypot(dhdx, dhdz);
  return grad / Math.sqrt(1 + grad * grad);
}

/**
 * Selects one of the 6 distinct Kuroji archetypes strictly aligned to the 8 canonical biomes & rarity rules:
 * - `moonlit_plains`: `hamlet_village` (primary) or `watchtower_outpost` (plains edge)
 * - `shadow_forest`: `forest_hermit_hut` (primary), `ancient_ruins`, or rare `grand_pagoda_shrine`
 * - `highland_cliffs`: `grand_pagoda_shrine` (~18% rare landmark!), `watchtower_outpost`, `ancient_ruins`
 * - `misty_wetlands`: `river_crossing` (over rivers/banks) or `forest_hermit_hut`
 * - `snowy_highlands`: rare `grand_pagoda_shrine`, `hamlet_village`, or `watchtower_outpost`
 * - `savanna`: `hamlet_village` or `ancient_ruins`
 * - `desert`: `ancient_ruins` or `watchtower_outpost`
 * - `coastal_beach`: `hamlet_village` or `watchtower_outpost`
 */
export function selectStructureArchetype(
  biome: BiomeId,
  roll: number,
  nearRiver: boolean
): StructureArchetypeId {
  if (nearRiver && (biome === 'misty_wetlands' || roll < 0.58)) {
    return 'river_crossing';
  }
  switch (biome) {
    case 'misty_wetlands':
      return roll < 0.72 ? 'river_crossing' : 'forest_hermit_hut';
    case 'highland_cliffs':
      if (roll < 0.18) return 'grand_pagoda_shrine';
      if (roll < 0.58) return 'watchtower_outpost';
      return 'ancient_ruins';
    case 'snowy_highlands':
      if (roll < 0.16) return 'grand_pagoda_shrine';
      if (roll < 0.55) return 'hamlet_village';
      return 'watchtower_outpost';
    case 'desert':
      return roll < 0.55 ? 'ancient_ruins' : 'watchtower_outpost';
    case 'savanna':
      return roll < 0.68 ? 'hamlet_village' : 'ancient_ruins';
    case 'coastal_beach':
      return roll < 0.72 ? 'hamlet_village' : 'watchtower_outpost';
    case 'shadow_forest':
      if (roll < 0.14) return 'grand_pagoda_shrine';
      return roll < 0.62 ? 'forest_hermit_hut' : 'ancient_ruins';
    case 'moonlit_plains':
      return roll < 0.78 ? 'hamlet_village' : 'watchtower_outpost';
  }
}

/**
 * Macro-Region Structure Spacing Planner for the Kuroji Continent:
 * - Divides the continent into `3×3` chunk macro-regions (`144×144 m`).
 * - Each macro-region deterministically rolls at most **1 village/shrine/ruin** with
 *   terrain suitability validation (avoiding deep ocean, capital core, Mirror Lake, and cliffs).
 * - Macro-region `(0, 0)` always guarantees a welcoming Imperial Shrine courtyard in chunk `(0, 0)`.
 */
export class StructurePlanner {
  private readonly probe: StructureTerrainProbe;
  private readonly regionCache = new Map<number, PropertyPlacementSpec | null>();
  private readonly scratchWeights = createBiomeWeights();

  constructor(probe: StructureTerrainProbe) {
    this.probe = probe;
  }

  /**
   * Returns the single planned structure inside macro-region `(rx, rz)`, or `null` if the region
   * remains pure wilderness (due to sparsity roll or unsuitable deep-water / cliff terrain).
   */
  public getRegionStructure(rx: number, rz: number): PropertyPlacementSpec | null {
    const rKey = packRegionKey(rx, rz);
    const cached = this.regionCache.get(rKey);
    if (cached !== undefined) {
      return cached;
    }

    const seed = this.probe.seed;
    const chunkSize = this.probe.chunkSize;
    const waterLevel = this.probe.waterLevel;

    // ~14% of macro-regions remain completely wild
    const regionRoll = hash2D(rx, rz, (seed + 22109) | 0);
    if (regionRoll > 0.86) {
      this.storeCache(rKey, null);
      return null;
    }

    // Deterministically pick 1 chunk inside the 3×3 macro-region
    const pickHash = hash2DInt(rx, rz, (seed + 24781) | 0);
    const localCx = pickHash % STRUCTURE_REGION_CHUNKS;
    const localCz = (pickHash >>> 4) % STRUCTURE_REGION_CHUNKS;
    const chunkX = rx * STRUCTURE_REGION_CHUNKS + localCx;
    const chunkZ = rz * STRUCTURE_REGION_CHUNKS + localCz;

    // Never plan structures outside valid 96×96 world chunk bounds [-48, 47]
    if (!isInsideChunkBounds(chunkX, chunkZ)) {
      this.storeCache(rKey, null);
      return null;
    }

    const margin = 13.5;
    const span = chunkSize - margin * 2;
    const jitterX = hash2D(rx, rz, (seed + 27361) | 0);
    const jitterZ = hash2D(rx, rz, (seed + 29837) | 0);

    let centerX = chunkX * chunkSize + margin + jitterX * span;
    let centerZ = chunkZ * chunkSize + margin + jitterZ * span;

    // Strictly exclude the central 1,152 × 1,152 m reserved Kuroji Imperial City area,
    // the Forest Mirror Lake basin, and coastal/oceanic water beyond the continent interior
    const cityReservation = getCityReservationWeight(centerX, centerZ);
    const coastSdf = sampleCoastSignedDistance(centerX, centerZ, seed);
    const continentMask = sampleContinentMask(centerX, centerZ, seed);
    const lakeSdf = this.probe.hydrology
      ? this.probe.hydrology.sampleMainLakeSignedDistance(centerX, centerZ)
      : Math.hypot(centerX - -690.0, centerZ - 680.0) - 26.0;
    if (
      cityReservation > 0.04 ||
      coastSdf < 56.0 ||
      continentMask < 0.78 ||
      lakeSdf < 34.0
    ) {
      this.storeCache(rKey, null);
      return null;
    }

    let biome = this.probe.sampleBiomeWeightsInto(centerX, centerZ, this.scratchWeights);
    let rawHeight = this.probe.sampleRawHeight(centerX, centerZ);
    const riverRidge = this.probe.sampleRiverRidge(centerX, centerZ);
    const isNearRiver =
      riverRidge > 0.88 || (rawHeight < waterLevel && waterLevel - rawHeight <= 0.72);

    const archetypeRoll = hash2D(rx, rz, (seed + 32411) | 0);
    let archetype: StructureArchetypeId = selectStructureArchetype(
      biome,
      archetypeRoll,
      isNearRiver
    );

    let rotationY = 0;
    let flattenTerrain = true;
    const variantSeed = hash2DInt(rx, rz, (seed + 35729) | 0);

    if (archetype === 'river_crossing') {
      // Probe a compact 3×3 grid in the chunk to snap the arched bridge directly onto a shallow river channel
      const chunkMinX = chunkX * chunkSize;
      const chunkMinZ = chunkZ * chunkSize;
      let bestScore = -Infinity;
      let bestX = centerX;
      let bestZ = centerZ;
      let bestH = rawHeight;

      for (let gx = 0; gx < 3; gx++) {
        for (let gz = 0; gz < 3; gz++) {
          const px = chunkMinX + 12 + gx * 12;
          const pz = chunkMinZ + 12 + gz * 12;
          const h = this.probe.sampleRawHeight(px, pz);
          const depth = waterLevel - h;
          const ridge = this.probe.sampleRiverRidge(px, pz);
          // Reject deep ocean/lake basins (> 0.82m)
          if (depth > 0.82) continue;
          const shallowBonus = depth >= 0.08 && depth <= 0.68 ? 2.2 : depth >= -0.35 ? 0.6 : -1.0;
          const score = ridge + shallowBonus;
          if (score > bestScore) {
            bestScore = score;
            bestX = px;
            bestZ = pz;
            bestH = h;
          }
        }
      }

      const depthAtBest = waterLevel - bestH;
      if (bestScore < 0.5 || depthAtBest > 0.82) {
        // No viable shallow crossing here; fall back to dry-land check or keep chunk wild
        if (rawHeight < waterLevel + 0.25) {
          this.storeCache(rKey, null);
          return null;
        }
        archetype = biome === 'misty_wetlands' ? 'forest_hermit_hut' : 'hamlet_village';
      } else {
        centerX = bestX;
        centerZ = bestZ;
        rawHeight = bestH;
        biome = this.probe.sampleBiomeWeightsInto(centerX, centerZ, this.scratchWeights);
        flattenTerrain = false;

        // Align bridge span across the shallow channel (perpendicular to lowest-height river axis)
        const hX =
          this.probe.sampleRawHeight(centerX + 5.0, centerZ) +
          this.probe.sampleRawHeight(centerX - 5.0, centerZ);
        const hZ =
          this.probe.sampleRawHeight(centerX, centerZ + 5.0) +
          this.probe.sampleRawHeight(centerX, centerZ - 5.0);
        // Span along the axis whose two ends are higher (the dry banks)
        rotationY = hX >= hZ ? Math.PI * 0.5 : 0;
      }
    }

    if (archetype !== 'river_crossing') {
      // Strictly reject deep/shallow water, deep hydrological basins, and overly steep cliffs
      if (
        rawHeight < waterLevel + 0.22 ||
        this.probe.hydrology?.isDeepWaterAt(centerX, centerZ)
      ) {
        this.storeCache(rKey, null);
        return null;
      }
      const slope = estimateRawSlope(this.probe, centerX, centerZ);
      const maxAllowedSlope =
        archetype === 'watchtower_outpost' || archetype === 'ancient_ruins' ? 0.56 : 0.44;
      if (slope > maxAllowedSlope) {
        this.storeCache(rKey, null);
        return null;
      }
      const rotSteps = (variantSeed >>> 9) & 7;
      rotationY = rotSteps * (Math.PI * 0.25);
    }

    const type = ARCHETYPE_PROPERTY_TYPE[archetype];
    const prefixes = ARCHETYPE_PREFIXES[archetype];
    const prefix = prefixes[variantSeed % prefixes.length];
    const suffix = ARCHETYPE_SUFFIXES[(variantSeed >>> 5) % ARCHETYPE_SUFFIXES.length];
    const name = `${prefix} ${suffix}`;
    const radii = ARCHETYPE_RADII[archetype];
    const padHeight =
      archetype === 'river_crossing'
        ? waterLevel + 0.16
        : Math.max(waterLevel + 0.92, rawHeight + 0.18);

    const spec: PropertyPlacementSpec = {
      id: `prop_${chunkX}_${chunkZ}`,
      chunkX,
      chunkZ,
      regionX: rx,
      regionZ: rz,
      archetype,
      variantSeed,
      name,
      type,
      faction: ARCHETYPE_FACTIONS[archetype],
      biome,
      centerX,
      centerZ,
      padHeight,
      innerRadius: radii.innerRadius,
      outerRadius: radii.outerRadius,
      rotationY,
      flattenTerrain,
    };

    this.storeCache(rKey, spec);
    return spec;
  }

  /**
   * Returns the planned structure for chunk `(chunkX, chunkZ)`, or `null` if pure wilderness.
   * O(1) cached lookup via its enclosing `3×3` macro-region.
   */
  public getChunkStructure(chunkX: number, chunkZ: number): PropertyPlacementSpec | null {
    if (!isInsideChunkBounds(chunkX, chunkZ)) {
      return null;
    }
    const rx = Math.floor(chunkX / STRUCTURE_REGION_CHUNKS);
    const rz = Math.floor(chunkZ / STRUCTURE_REGION_CHUNKS);
    const regionSpec = this.getRegionStructure(rx, rz);
    if (!regionSpec) return null;
    if (regionSpec.chunkX === chunkX && regionSpec.chunkZ === chunkZ) {
      return regionSpec;
    }
    return null;
  }

  private storeCache(rKey: number, spec: PropertyPlacementSpec | null): void {
    if (this.regionCache.size > 2048) {
      this.regionCache.clear();
    }
    this.regionCache.set(rKey, spec);
  }
}
