/**
 * Shared types, constants, and math utilities for Kuroji Samurai Module 7 (Mobility & Transport).
 * Pure TypeScript module (zero Three.js or DOM dependencies) so simulation and Vitest tests share
 * identical contracts.
 */

export type RoadVehicleClass = 'car' | 'taxi' | 'delivery_van' | 'bus' | 'service';

export type TrafficSignalPhase = 'green' | 'yellow' | 'red';

export type VehicleMotionState =
  | 'cruising'
  | 'slowing_curve'
  | 'waiting_signal'
  | 'yielding_vehicle'
  | 'yielding_player'
  | 'stopped_bus'
  | 'recovering';

export type TransitMode = 'monorail' | 'bus';

export type PassengerState = 'waiting' | 'boarding' | 'riding' | 'disembarking' | 'arrived';

export type BoatClass = 'fishing_skiff' | 'rowboat' | 'transport_junk';

export type BoatMotionState = 'sailing' | 'approaching_dock' | 'docked' | 'turning';

export interface Vec2XZ {
  x: number;
  z: number;
}

export interface TrafficLane {
  readonly id: string;
  readonly edgeId: string;
  readonly axis: 'x' | 'z';
  readonly fixedCoord: number;
  readonly start: number;
  readonly end: number;
  readonly direction: 1 | -1;
  readonly halfRoadWidth: number;
  readonly laneOffset: number;
  readonly targetSpeed: number;
  readonly isBusLane: boolean;
}

export interface TrafficRouteWaypoint {
  readonly x: number;
  readonly z: number;
  readonly targetSpeed: number;
  readonly isCorner: boolean;
  readonly intersectionId: string | null;
  readonly approachAxis: 'x' | 'z';
  readonly busStopId: string | null;
}

export interface TrafficRoute {
  readonly id: string;
  readonly name: string;
  readonly isClosedLoop: boolean;
  readonly isBusRoute: boolean;
  readonly waypoints: readonly TrafficRouteWaypoint[];
  readonly totalLength: number;
  readonly segmentLengths: readonly number[];
  readonly cumulativeLengths: readonly number[];
}

export interface TrafficSignalState {
  readonly intersectionId: string;
  readonly x: number;
  readonly z: number;
  readonly halfSpanX: number;
  readonly halfSpanZ: number;
  readonly cycleOffset: number;
  nsPhase: TrafficSignalPhase;
  ewPhase: TrafficSignalPhase;
}

export interface TransitStop {
  readonly id: string;
  readonly name: string;
  readonly mode: TransitMode;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly platformYaw: number;
  /** Distance along the closed transit route where the vehicle aligns its doors. */
  readonly routeDistance: number;
  readonly trackSide: 'eastbound' | 'westbound' | 'road';
}

export interface MonorailScheduleSnapshot {
  readonly activeTrains: number;
  readonly headwaySeconds: number;
  readonly stateLabel: string;
  readonly nextStationName: string;
  readonly doorsOpenCount: number;
}

export interface WaterRouteWaypoint {
  readonly x: number;
  readonly z: number;
  readonly isDock: boolean;
  readonly dockYaw: number;
  readonly dwellSeconds: number;
}

export interface WaterRoute {
  readonly id: string;
  readonly region: 'lake' | 'river_estuary' | 'coast';
  readonly boatClass: BoatClass;
  readonly waypoints: readonly WaterRouteWaypoint[];
  readonly isClosedLoop: boolean;
  readonly totalLength: number;
  readonly segmentLengths: readonly number[];
  readonly cumulativeLengths: readonly number[];
}

export interface MobilityEnvironmentSnapshot {
  hour24: number;
  worldPhase: number;
  rainIntensity: number;
  windSpeed: number;
  windDirX: number;
  windDirZ: number;
  isStorming: boolean;
  artificialLightFactor: number;
}

export interface PlayerCollisionAdjustment {
  collided: boolean;
  pushX: number;
  pushZ: number;
  normalX: number;
  normalZ: number;
  vehicleClass: RoadVehicleClass | null;
}

export function createPlayerCollisionAdjustment(): PlayerCollisionAdjustment {
  return {
    collided: false,
    pushX: 0,
    pushZ: 0,
    normalX: 0,
    normalZ: 0,
    vehicleClass: null,
  };
}

export function resetPlayerCollisionAdjustment(
  out: PlayerCollisionAdjustment
): PlayerCollisionAdjustment {
  out.collided = false;
  out.pushX = 0;
  out.pushZ = 0;
  out.normalX = 0;
  out.normalZ = 0;
  out.vehicleClass = null;
  return out;
}

export function clampNumber(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function wrapPositive(value: number, span: number): number {
  if (span <= 1e-6) return 0;
  const r = value % span;
  return r < 0 ? r + span : r;
}

export function normalizeAngleRad(angle: number): number {
  let a = angle % (Math.PI * 2);
  if (a > Math.PI) a -= Math.PI * 2;
  if (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function shortestAngleDelta(from: number, to: number): number {
  return normalizeAngleRad(to - from);
}

/**
 * Evaluates a closed or open polyline route at arc-length `dist` into pre-allocated `out`.
 * Zero-GC safe for hot update loops.
 */
export function samplePolylineRouteInto(
  waypoints: readonly { x: number; z: number }[],
  segmentLengths: readonly number[],
  cumulativeLengths: readonly number[],
  totalLength: number,
  isClosedLoop: boolean,
  dist: number,
  out: { x: number; z: number; tx: number; tz: number; segIndex: number; localT: number }
): void {
  const n = waypoints.length;
  if (n === 0) {
    out.x = 0;
    out.z = 0;
    out.tx = 1;
    out.tz = 0;
    out.segIndex = 0;
    out.localT = 0;
    return;
  }
  if (n === 1 || totalLength <= 1e-5) {
    out.x = waypoints[0].x;
    out.z = waypoints[0].z;
    out.tx = 1;
    out.tz = 0;
    out.segIndex = 0;
    out.localT = 0;
    return;
  }

  const d = isClosedLoop ? wrapPositive(dist, totalLength) : clampNumber(dist, 0, totalLength);
  const segCount = segmentLengths.length;
  let segIdx = segCount - 1;
  for (let i = 0; i < segCount; i++) {
    if (d <= cumulativeLengths[i] + segmentLengths[i]) {
      segIdx = i;
      break;
    }
  }

  const segLen = Math.max(1e-5, segmentLengths[segIdx]);
  const t = clampNumber((d - cumulativeLengths[segIdx]) / segLen, 0, 1);
  const a = waypoints[segIdx];
  const b = waypoints[(segIdx + 1) % n];
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const inv = 1 / Math.max(1e-5, Math.hypot(dx, dz));

  out.x = a.x + dx * t;
  out.z = a.z + dz * t;
  out.tx = dx * inv;
  out.tz = dz * inv;
  out.segIndex = segIdx;
  out.localT = t;
}

/**
 * Computes segmentLengths, cumulativeLengths, and totalLength for any polyline waypoint list.
 */
export function buildPolylineMetrics(
  waypoints: readonly { x: number; z: number }[],
  isClosedLoop: boolean
): { segmentLengths: number[]; cumulativeLengths: number[]; totalLength: number } {
  const n = waypoints.length;
  const segCount = isClosedLoop ? n : Math.max(0, n - 1);
  const segmentLengths: number[] = [];
  const cumulativeLengths: number[] = [];
  let acc = 0;
  for (let i = 0; i < segCount; i++) {
    const a = waypoints[i];
    const b = waypoints[(i + 1) % n];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    segmentLengths.push(len);
    cumulativeLengths.push(acc);
    acc += len;
  }
  return { segmentLengths, cumulativeLengths, totalLength: acc };
}

/**
 * Oriented 2D box (OBB) vs circle collision check for safe bounded player-vehicle interaction.
 * Returns overlap push strictly capped at `maxPush` meters per frame.
 */
export function testObbCirclePushInto(
  boxX: number,
  boxZ: number,
  boxYaw: number,
  halfWidth: number,
  halfLength: number,
  circleX: number,
  circleZ: number,
  circleRadius: number,
  maxPush: number,
  out: PlayerCollisionAdjustment,
  vehicleClass: RoadVehicleClass
): boolean {
  const sinY = Math.sin(boxYaw);
  const cosY = Math.cos(boxYaw);
  const relX = circleX - boxX;
  const relZ = circleZ - boxZ;

  // Vehicle local frame: +Z forward = (sinY, cosY), +X right = (cosY, -sinY)
  const localZ = relX * sinY + relZ * cosY;
  const localX = relX * cosY - relZ * sinY;

  const closestX = clampNumber(localX, -halfWidth, halfWidth);
  const closestZ = clampNumber(localZ, -halfLength, halfLength);

  const dx = localX - closestX;
  const dz = localZ - closestZ;
  const distSq = dx * dx + dz * dz;
  if (distSq >= circleRadius * circleRadius) return false;

  let nLocalX = 0;
  let nLocalZ = 0;
  let overlap = 0;
  if (distSq > 1e-6) {
    const dist = Math.sqrt(distSq);
    nLocalX = dx / dist;
    nLocalZ = dz / dist;
    overlap = circleRadius - dist;
  } else {
    // Center inside box — push out shortest lateral side so player never gets trapped under chassis
    const sideDist = halfWidth - Math.abs(localX);
    const frontDist = halfLength - Math.abs(localZ);
    if (sideDist <= frontDist) {
      nLocalX = localX >= 0 ? 1 : -1;
      nLocalZ = 0;
      overlap = sideDist + circleRadius;
    } else {
      nLocalX = 0;
      nLocalZ = localZ >= 0 ? 1 : -1;
      overlap = frontDist + circleRadius;
    }
  }

  const pushMag = Math.min(maxPush, Math.max(0, overlap));
  const worldNX = nLocalX * cosY + nLocalZ * sinY;
  const worldNZ = -nLocalX * sinY + nLocalZ * cosY;

  out.collided = true;
  out.normalX = worldNX;
  out.normalZ = worldNZ;
  out.pushX = worldNX * pushMag;
  out.pushZ = worldNZ * pushMag;
  out.vehicleClass = vehicleClass;
  return true;
}

/**
 * Compute diurnal road traffic density multiplier from WorldClock 24h time.
 * Morning rush (7–9h) and evening rush (17–19h) peak at 1.0; deep night drops to ~0.35.
 */
export function computeTrafficDensityForHour(hour24: number): number {
  const h = wrapPositive(hour24, 24);
  if (h >= 7 && h < 9.5) return 1.0;
  if (h >= 17 && h < 19.5) return 1.0;
  if (h >= 9.5 && h < 17) return 0.78;
  if (h >= 19.5 && h < 23) return 0.62;
  if (h >= 5.5 && h < 7) return 0.58;
  return 0.35;
}
