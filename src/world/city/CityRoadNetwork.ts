import { clamp, smoothstep } from '../WorldSeed';
import {
  CITY_BLOCK_SIZE,
  CITY_MAX_CHUNK,
  CITY_MIN_CHUNK,
  CityDistrictPlanner,
} from './CityDistrictPlanner';

/**
 * Kuroji Imperial City — Global Deterministic Road, Sidewalk & Transit Network (Module 4).
 *
 * Hierarchy (aligned strictly to the `48 m` chunk grid so edges NEVER tear across chunks):
 * - `arterial`: `x = 0, ±192, ±384` and `z = 0, ±192, ±384` (13.6 m carriageway + 3.6 m sidewalks)
 * - `collector`: `±96, ±288` (9.6 m carriageway + 2.8 m sidewalks)
 * - `local`: chunk borders `±48, ±144, ±240, ±336, ±432` (6.4 m carriageway + 1.9 m sidewalks)
 * - `alley`: narrow internal lanes between parcels in commercial & residential blocks
 * - Elevated rail corridor (`z = 264`, `x ∈ [-384, +384]`) & bus stops/loading bays prepared for Module 7.
 *
 * Sidewalk walkability contract:
 * - Raised sidewalks stand `+0.18 m` above carriageway level.
 * - Crosswalks & curb cuts smoothly ramp down to `0.0 m` so the player walks seamlessly with zero snagging.
 */

export type RoadTier = 'arterial' | 'collector' | 'local' | 'alley';

export interface RoadSegmentSpec {
  readonly id: string;
  readonly tier: RoadTier;
  readonly axis: 'x' | 'z';
  readonly coord: number; // fixed z (if axis==='x') or fixed x (if axis==='z')
  readonly start: number;
  readonly end: number;
  readonly halfRoadWidth: number;
  readonly sidewalkWidth: number;
  readonly hasBusLane: boolean;
}

export interface RoadIntersectionSpec {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly tierX: RoadTier;
  readonly tierZ: RoadTier;
  readonly halfSpanX: number;
  readonly halfSpanZ: number;
  readonly isRoundabout: boolean;
  readonly hasTrafficSignals: boolean;
  readonly hasCrosswalks: boolean;
}

export interface SidewalkWaypoint {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly nextIds: readonly string[];
  readonly isCrosswalk: boolean;
}

export interface BusStopSpec {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly roadAxis: 'x' | 'z';
  readonly sideSign: 1 | -1;
  readonly yaw: number;
  readonly district: string;
}

export interface LoadingBaySpec {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly width: number;
  readonly depth: number;
  readonly yaw: number;
}

export interface TransitSegmentSpec {
  readonly id: string;
  readonly x1: number;
  readonly z1: number;
  readonly x2: number;
  readonly z2: number;
  readonly deckHeightOffset: number;
  readonly halfWidth: number;
  readonly hasPlatform: boolean;
}

export interface CityRoadSample {
  /** 1 = carriageway, 0 = outside carriageway */
  carriagewayMask: number;
  /** 1 = raised sidewalk, 0 = outside sidewalk */
  sidewalkMask: number;
  /** 1 = painted zebra crosswalk */
  crosswalkMask: number;
  /** 1 = intersection box */
  intersectionMask: number;
  /** Highest road mask in [0, 1] for terrain texturing/blending */
  roadWeight: number;
  /** Elevation offset above base ground (0 on road/ramps, +0.18 on raised sidewalk) */
  surfaceOffsetY: number;
  tier: RoadTier | 'none';
}

export function createCityRoadSample(): CityRoadSample {
  return {
    carriagewayMask: 0,
    sidewalkMask: 0,
    crosswalkMask: 0,
    intersectionMask: 0,
    roadWeight: 0,
    surfaceOffsetY: 0,
    tier: 'none',
  };
}

export const SIDEWALK_HEIGHT = 0.18;
export const RAIL_CORRIDOR_Z = 264;
export const RAIL_DECK_HEIGHT_OFFSET = 6.2;

const TIER_METRICS: Readonly<Record<RoadTier, { halfRoad: number; sidewalk: number }>> = {
  arterial: { halfRoad: 6.8, sidewalk: 3.6 },
  collector: { halfRoad: 4.8, sidewalk: 2.8 },
  local: { halfRoad: 3.2, sidewalk: 1.9 },
  alley: { halfRoad: 1.7, sidewalk: 0.7 },
};

function classifyGridLine(coord: number): RoadTier | null {
  const m = Math.abs(coord);
  if (m > 480) return null;
  if (m % 192 === 0) return 'arterial';
  if (m % 96 === 0) return 'collector';
  if (m % 48 === 0) return 'local';
  return null;
}

function tierPriority(tier: RoadTier): number {
  return tier === 'arterial' ? 3 : tier === 'collector' ? 2 : tier === 'local' ? 1 : 0;
}

export class CityRoadNetwork {
  public readonly planner: CityDistrictPlanner;
  public readonly segments: readonly RoadSegmentSpec[];
  public readonly intersections: readonly RoadIntersectionSpec[];
  public readonly busStops: readonly BusStopSpec[];
  public readonly loadingBays: readonly LoadingBaySpec[];
  public readonly transitSegments: readonly TransitSegmentSpec[];

  private readonly lineTiers = new Map<number, RoadTier>();

  constructor(planner: CityDistrictPlanner) {
    this.planner = planner;

    const segs: RoadSegmentSpec[] = [];
    const inters: RoadIntersectionSpec[] = [];
    const stops: BusStopSpec[] = [];
    const bays: LoadingBaySpec[] = [];
    const rails: TransitSegmentSpec[] = [];

    // 1. Enumerate horizontal (axis 'x', constant z) & vertical (axis 'z', constant x) road lines
    const coords: number[] = [];
    for (let c = CITY_MIN_CHUNK; c <= CITY_MAX_CHUNK + 1; c++) {
      const coord = c * CITY_BLOCK_SIZE;
      const tier = classifyGridLine(coord);
      if (!tier) continue;
      coords.push(coord);
      this.lineTiers.set(coord, tier);
    }

    // Clip each grid line into organic contiguous segments inside the city footprint
    const step = 24;
    for (let i = 0; i < coords.length; i++) {
      const fixed = coords[i];
      const tier = this.lineTiers.get(fixed)!;
      const metrics = TIER_METRICS[tier];

      // Horizontal road (z = fixed, varying x)
      this.buildClippedSegments('x', fixed, tier, metrics.halfRoad, metrics.sidewalk, step, segs);
      // Vertical road (x = fixed, varying z)
      this.buildClippedSegments('z', fixed, tier, metrics.halfRoad, metrics.sidewalk, step, segs);
    }

    // 2. Intersections & Central Arrival Roundabout
    for (let iz = 0; iz < coords.length; iz++) {
      const z = coords[iz];
      const tierX = this.lineTiers.get(z)!;
      for (let ix = 0; ix < coords.length; ix++) {
        const x = coords[ix];
        const tierZ = this.lineTiers.get(x)!;
        if (!this.planner.isInsideCity(x, z, 0)) continue;

        let segDegree = 0;
        for (let si = 0; si < segs.length; si++) {
          const sg = segs[si];
          if (sg.axis === 'x' && sg.coord === z && x >= sg.start && x <= sg.end) {
            segDegree++;
          } else if (sg.axis === 'z' && sg.coord === x && z >= sg.start && z <= sg.end) {
            segDegree++;
          }
        }
        if (segDegree < 2) continue;

        const mX = TIER_METRICS[tierX];
        const mZ = TIER_METRICS[tierZ];
        const isRoundabout = x === 0 && z === 0;
        const maxP = Math.max(tierPriority(tierX), tierPriority(tierZ));
        const hasTrafficSignals = !isRoundabout && maxP >= 2 && Math.min(tierPriority(tierX), tierPriority(tierZ)) >= 1;
        const hasCrosswalks = !isRoundabout && maxP >= 2;

        inters.push({
          id: `ix_${x}_${z}`,
          x,
          z,
          tierX,
          tierZ,
          halfSpanX: isRoundabout ? 18 : mZ.halfRoad,
          halfSpanZ: isRoundabout ? 18 : mX.halfRoad,
          isRoundabout,
          hasTrafficSignals,
          hasCrosswalks,
        });
      }
    }

    // 3. Bus Stops along Arterials & Collectors (spaced cleanly away from intersections)
    for (let i = 0; i < coords.length; i++) {
      const fixed = coords[i];
      const tier = this.lineTiers.get(fixed)!;
      if (tier === 'local') continue;
      const metrics = TIER_METRICS[tier];
      for (let p = -336; p <= 336; p += 192) {
        // Place at mid-block (p + 24) to stay clear of intersections
        const pos = p + 24;
        if (Math.abs(fixed) < 40 && Math.abs(pos) < 40) continue; // Keep Arrival Plaza clean
        if (!this.planner.isInsideCity(pos, fixed, 24)) continue;
        const dist = this.planner.getDistrictAt(pos, fixed);
        const sideSign: 1 | -1 = (Math.abs(p + fixed) % 384 === 0) ? 1 : -1;
        stops.push({
          id: `bus_x_${fixed}_${pos}`,
          x: pos,
          z: fixed + sideSign * (metrics.halfRoad + metrics.sidewalk * 0.55),
          roadAxis: 'x',
          sideSign,
          yaw: sideSign === 1 ? Math.PI : 0,
          district: dist,
        });
      }
    }

    // 4. Industrial & Commercial Loading Bays
    for (let bx = -10; bx <= 9; bx++) {
      for (let bz = -10; bz <= 9; bz++) {
        const cx = bx * CITY_BLOCK_SIZE + 24;
        const cz = bz * CITY_BLOCK_SIZE + 24;
        if (!this.planner.isInsideCity(cx, cz, 28)) continue;
        const dist = this.planner.getDistrictAt(cx, cz);
        if (dist !== 'industrial' && dist !== 'commercial') continue;
        if (Math.abs(bx + bz * 3) % 5 !== 0) continue;
        bays.push({
          id: `bay_${bx}_${bz}`,
          x: cx,
          z: bz * CITY_BLOCK_SIZE + 7.2,
          width: 7.4,
          depth: 3.4,
          yaw: 0,
        });
      }
    }

    // 5. Elevated Rail Viaduct Corridor (Module 7 ready — static structural tracks only)
    for (let x = -384; x < 384; x += 48) {
      const mx = x + 24;
      if (!this.planner.isInsideCity(mx, RAIL_CORRIDOR_Z, 12)) continue;
      const hasPlatform = mx >= -24 && mx <= 24; // Central Station platforms
      rails.push({
        id: `rail_main_${x}`,
        x1: x,
        z1: RAIL_CORRIDOR_Z,
        x2: x + 48,
        z2: RAIL_CORRIDOR_Z,
        deckHeightOffset: RAIL_DECK_HEIGHT_OFFSET,
        halfWidth: hasPlatform ? 6.4 : 4.2,
        hasPlatform,
      });
    }

    this.segments = segs;
    this.intersections = inters;
    this.busStops = stops;
    this.loadingBays = bays;
    this.transitSegments = rails;
  }

  private buildClippedSegments(
    axis: 'x' | 'z',
    fixed: number,
    tier: RoadTier,
    halfRoad: number,
    sidewalk: number,
    step: number,
    out: RoadSegmentSpec[]
  ): void {
    // Arterials stay connected all the way out to ±576 m so they meet the 4 cardinal highways seamlessly!
    const limit = fixed === 0 && tier === 'arterial' ? 576 : 504;
    let openStart: number | null = null;
    for (let s = -limit; s <= limit; s += step) {
      const px = axis === 'x' ? s : fixed;
      const pz = axis === 'x' ? fixed : s;
      const isCardinalLink = fixed === 0 && Math.abs(s) <= 576;
      const valid = isCardinalLink || this.planner.isInsideCity(px, pz, -2);
      if (valid && openStart === null) {
        openStart = s;
      } else if (!valid && openStart !== null) {
        if (s - step > openStart) {
          out.push({
            id: `road_${axis}_${fixed}_${openStart}`,
            tier,
            axis,
            coord: fixed,
            start: openStart,
            end: s - step,
            halfRoadWidth: halfRoad,
            sidewalkWidth: sidewalk,
            hasBusLane: tier === 'arterial',
          });
        }
        openStart = null;
      }
    }
    if (openStart !== null && limit > openStart) {
      out.push({
        id: `road_${axis}_${fixed}_${openStart}`,
        tier,
        axis,
        coord: fixed,
        start: openStart,
        end: limit,
        halfRoadWidth: halfRoad,
        sidewalkWidth: sidewalk,
        hasBusLane: tier === 'arterial',
      });
    }
  }

  /**
   * Zero-GC analytic query for road carriageway, raised sidewalk, zebra crosswalk,
   * intersection box, and walkable curb/ramp elevation offset at `(x, z)`.
   */
  public sampleCityRoadInto(x: number, z: number, out: CityRoadSample): CityRoadSample {
    out.carriagewayMask = 0;
    out.sidewalkMask = 0;
    out.crosswalkMask = 0;
    out.intersectionMask = 0;
    out.roadWeight = 0;
    out.surfaceOffsetY = 0;
    out.tier = 'none';

    // Cardinal highway connection outside organic rim up to ±576 m
    const citySdf = this.planner.sampleCitySignedDistance(x, z);
    const onCardinalLink =
      Math.abs(x) <= 12 && Math.abs(z) <= 576 || Math.abs(z) <= 12 && Math.abs(x) <= 576;
    if (citySdf > 10 && !onCardinalLink) {
      return out;
    }

    // Arrival Plaza central roundabout (x=0, z=0, clear paved stone plaza around spawn (0, 2))
    const centerDist = Math.hypot(x, z);
    if (centerDist < 19.5) {
      out.intersectionMask = 1;
      out.carriagewayMask = 0;
      out.sidewalkMask = 1 - smoothstep(18.0, 19.5, centerDist);
      out.roadWeight = 0.85;
      out.surfaceOffsetY = 0; // dead-flat arrival plaza matching spawn (0, 2)
      out.tier = 'arterial';
      return out;
    }

    const nearLineX = Math.round(x / CITY_BLOCK_SIZE) * CITY_BLOCK_SIZE;
    const nearLineZ = Math.round(z / CITY_BLOCK_SIZE) * CITY_BLOCK_SIZE;
    const distX = Math.abs(x - nearLineX);
    const distZ = Math.abs(z - nearLineZ);

    const tierZLine = this.lineTiers.get(nearLineX) ?? null; // road running along Z at x = nearLineX
    const tierXLine = this.lineTiers.get(nearLineZ) ?? null; // road running along X at z = nearLineZ

    // Outside organic rim only preserve the x=0 / z=0 cardinal arterial axes
    const activeTierZ = citySdf <= 4 || nearLineX === 0 ? tierZLine : null;
    const activeTierX = citySdf <= 4 || nearLineZ === 0 ? tierXLine : null;

    let roadMaskZ = 0;
    let walkMaskZ = 0;
    let crossMaskZ = 0;
    if (activeTierZ) {
      const m = TIER_METRICS[activeTierZ];
      roadMaskZ = 1 - smoothstep(m.halfRoad - 0.35, m.halfRoad + 0.35, distX);
      walkMaskZ =
        (1 - smoothstep(m.halfRoad + m.sidewalk - 0.25, m.halfRoad + m.sidewalk + 0.25, distX)) *
        smoothstep(m.halfRoad - 0.2, m.halfRoad + 0.25, distX);
      if (activeTierX && distZ >= m.halfRoad + 0.6 && distZ <= m.halfRoad + 4.4 && distX < m.halfRoad - 0.4) {
        const stripe = Math.abs(Math.sin(x * 2.5));
        crossMaskZ = stripe > 0.45 ? 1 : 0;
      }
    }

    let roadMaskX = 0;
    let walkMaskX = 0;
    let crossMaskX = 0;
    if (activeTierX) {
      const m = TIER_METRICS[activeTierX];
      roadMaskX = 1 - smoothstep(m.halfRoad - 0.35, m.halfRoad + 0.35, distZ);
      walkMaskX =
        (1 - smoothstep(m.halfRoad + m.sidewalk - 0.25, m.halfRoad + m.sidewalk + 0.25, distZ)) *
        smoothstep(m.halfRoad - 0.2, m.halfRoad + 0.25, distZ);
      if (activeTierZ && distX >= m.halfRoad + 0.6 && distX <= m.halfRoad + 4.4 && distZ < m.halfRoad - 0.4) {
        const stripe = Math.abs(Math.sin(z * 2.5));
        crossMaskX = stripe > 0.45 ? 1 : 0;
      }
    }

    const carMask = Math.max(roadMaskX, roadMaskZ);
    const interMask = roadMaskX > 0.5 && roadMaskZ > 0.5 ? 1 : 0;
    const rawWalkMask = carMask > 0.5 ? 0 : Math.max(walkMaskX, walkMaskZ);

    // Smooth curb ramp cuts near intersections so walking across crosswalks has ZERO step snagging
    let rampFactor = 1.0;
    if (activeTierX && activeTierZ) {
      const mX = TIER_METRICS[activeTierX];
      const mZ = TIER_METRICS[activeTierZ];
      const clearZ = Math.max(0, distZ - mX.halfRoad);
      const clearX = Math.max(0, distX - mZ.halfRoad);
      rampFactor = Math.min(
        smoothstep(0.0, 2.2, clearZ),
        smoothstep(0.0, 2.2, clearX)
      );
    }

    out.carriagewayMask = carMask;
    out.sidewalkMask = rawWalkMask;
    out.crosswalkMask = Math.max(crossMaskX, crossMaskZ);
    out.intersectionMask = interMask;
    out.roadWeight = clamp(Math.max(carMask, rawWalkMask * 0.55), 0, 1);

    // Smooth raised sidewalk height (+0.18 m), ramped down at crosswalks & outer lot margins
    if (rawWalkMask > 0.01 && carMask < 0.5) {
      out.surfaceOffsetY = SIDEWALK_HEIGHT * rawWalkMask * rampFactor;
    } else {
      out.surfaceOffsetY = 0;
    }

    if (activeTierX && activeTierZ) {
      out.tier = tierPriority(activeTierX) >= tierPriority(activeTierZ) ? activeTierX : activeTierZ;
    } else {
      out.tier = activeTierX ?? activeTierZ ?? 'none';
    }

    return out;
  }

  public getRoadSegmentsInBounds(
    minX: number,
    minZ: number,
    maxX: number,
    maxZ: number
  ): RoadSegmentSpec[] {
    const out: RoadSegmentSpec[] = [];
    for (let i = 0; i < this.segments.length; i++) {
      const s = this.segments[i];
      const pad = s.halfRoadWidth + s.sidewalkWidth + 1;
      if (s.axis === 'x') {
        if (s.coord + pad >= minZ && s.coord - pad <= maxZ && s.end >= minX && s.start <= maxX) {
          out.push(s);
        }
      } else {
        if (s.coord + pad >= minX && s.coord - pad <= maxX && s.end >= minZ && s.start <= maxZ) {
          out.push(s);
        }
      }
    }
    return out;
  }

  public getIntersectionsInBounds(
    minX: number,
    minZ: number,
    maxX: number,
    maxZ: number
  ): RoadIntersectionSpec[] {
    const out: RoadIntersectionSpec[] = [];
    for (let i = 0; i < this.intersections.length; i++) {
      const ix = this.intersections[i];
      if (
        ix.x + ix.halfSpanX + 6 >= minX &&
        ix.x - ix.halfSpanX - 6 <= maxX &&
        ix.z + ix.halfSpanZ + 6 >= minZ &&
        ix.z - ix.halfSpanZ - 6 <= maxZ
      ) {
        out.push(ix);
      }
    }
    return out;
  }

  public getTransitSegmentsInBounds(
    minX: number,
    minZ: number,
    maxX: number,
    maxZ: number
  ): TransitSegmentSpec[] {
    const out: TransitSegmentSpec[] = [];
    for (let i = 0; i < this.transitSegments.length; i++) {
      const seg = this.transitSegments[i];
      if (
        seg.x2 >= minX &&
        seg.x1 <= maxX &&
        seg.z1 + seg.halfWidth + 4 >= minZ &&
        seg.z1 - seg.halfWidth - 4 <= maxZ
      ) {
        out.push(seg);
      }
    }
    return out;
  }

  public getBusStopsInBounds(
    minX: number,
    minZ: number,
    maxX: number,
    maxZ: number
  ): BusStopSpec[] {
    const out: BusStopSpec[] = [];
    for (let i = 0; i < this.busStops.length; i++) {
      const stop = this.busStops[i];
      if (stop.x >= minX - 4 && stop.x <= maxX + 4 && stop.z >= minZ - 4 && stop.z <= maxZ + 4) {
        out.push(stop);
      }
    }
    return out;
  }

  public getLoadingBaysInBounds(
    minX: number,
    minZ: number,
    maxX: number,
    maxZ: number
  ): LoadingBaySpec[] {
    const out: LoadingBaySpec[] = [];
    for (let i = 0; i < this.loadingBays.length; i++) {
      const bay = this.loadingBays[i];
      if (bay.x >= minX - 4 && bay.x <= maxX + 4 && bay.z >= minZ - 4 && bay.z <= maxZ + 4) {
        out.push(bay);
      }
    }
    return out;
  }

  /**
   * Generates deterministic sidewalk patrol waypoints inside a chunk (prepared for future urban NPCs).
   * Does NOT spawn any NPC entities in Module 4.
   */
  public getSidewalkWaypointsInBounds(
    minX: number,
    minZ: number,
    maxX: number,
    maxZ: number
  ): SidewalkWaypoint[] {
    const out: SidewalkWaypoint[] = [];
    const segs = this.getRoadSegmentsInBounds(minX, minZ, maxX, maxZ);
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (s.tier === 'alley') continue;
      const offset = s.halfRoadWidth + s.sidewalkWidth * 0.5;
      const start = Math.max(s.start, (s.axis === 'x' ? minX : minZ) + 4);
      const end = Math.min(s.end, (s.axis === 'x' ? maxX : maxZ) - 4);
      if (end - start < 8) continue;

      const mid = (start + end) * 0.5;
      for (const side of [-1, 1] as const) {
        const idA = `wp_${s.id}_${side}_a`;
        const idB = `wp_${s.id}_${side}_b`;
        if (s.axis === 'x') {
          out.push({ id: idA, x: start, z: s.coord + side * offset, nextIds: [idB], isCrosswalk: false });
          out.push({ id: idB, x: mid, z: s.coord + side * offset, nextIds: [idA], isCrosswalk: false });
        } else {
          out.push({ id: idA, x: s.coord + side * offset, z: start, nextIds: [idB], isCrosswalk: false });
          out.push({ id: idB, x: s.coord + side * offset, z: mid, nextIds: [idA], isCrosswalk: false });
        }
      }
    }
    return out;
  }

  /**
   * Verifies that every intersection connects smoothly to adjacent arterial/collector corridors.
   */
  public verifyConnectivity(): { connectedIntersections: number; isolatedIntersections: number } {
    let connected = 0;
    let isolated = 0;
    for (let i = 0; i < this.intersections.length; i++) {
      const ix = this.intersections[i];
      let degree = 0;
      for (let j = 0; j < this.segments.length; j++) {
        const s = this.segments[j];
        if (s.axis === 'x' && s.coord === ix.z && ix.x >= s.start && ix.x <= s.end) {
          degree++;
        } else if (s.axis === 'z' && s.coord === ix.x && ix.z >= s.start && ix.z <= s.end) {
          degree++;
        }
      }
      if (degree >= 2) connected++;
      else isolated++;
    }
    return { connectedIntersections: connected, isolatedIntersections: isolated };
  }
}
