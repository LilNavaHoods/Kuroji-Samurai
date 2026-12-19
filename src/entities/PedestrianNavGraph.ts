import type { CylinderObstacle } from '../gameplay/player/PlayerMovement';
import type { PropertyPlacementSpec } from '../world/StructurePlanner';
import type { CityRoadNetwork } from '../world/city/CityRoadNetwork';
import type { ScheduleAnchorKind } from './NpcScheduleSystem';

export interface NavWaypoint {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly kind: ScheduleAnchorKind | 'sidewalk' | 'crosswalk';
  readonly covered: boolean;
  readonly neighbors: number[]; // indices into PedestrianNavGraph.nodes
}

export interface PedestrianNavGraph {
  readonly nodes: NavWaypoint[];
  readonly anchorIndices: Readonly<Partial<Record<ScheduleAnchorKind, readonly number[]>>>;
}

export interface NavWalkerState {
  x: number;
  z: number;
  yaw: number;
  currentNodeIndex: number;
  targetNodeIndex: number;
  previousNodeIndex: number;
  dwellTimer: number;
  stuckTimer: number;
  lastProgressX: number;
  lastProgressZ: number;
  visitMask: number;
}

export interface PedestrianSteerOptions {
  readonly speed: number;
  readonly dt: number;
  readonly arriveRadius?: number;
  readonly avoidObstacles?: readonly CylinderObstacle[];
  readonly isBlockedAt: (x: number, z: number) => boolean;
}

const _linkDistSqLimit = 26 * 26;

function normalizeAngle(rad: number): number {
  let a = rad;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function addUndirectedEdge(nodes: NavWaypoint[], a: number, b: number): void {
  if (a === b || a < 0 || b < 0 || a >= nodes.length || b >= nodes.length) return;
  if (!nodes[a].neighbors.includes(b)) nodes[a].neighbors.push(b);
  if (!nodes[b].neighbors.includes(a)) nodes[b].neighbors.push(a);
}

/**
 * Builds a connected, pedestrian-only waypoint graph from `CityRoadNetwork` sidewalks
 * inside a chunk bounding box (strictly excluding vehicle carriageways).
 */
export function buildCitySidewalkNavGraph(
  roadNetwork: CityRoadNetwork,
  minX: number,
  minZ: number,
  maxX: number,
  maxZ: number
): PedestrianNavGraph {
  const rawWaypoints = roadNetwork.getSidewalkWaypointsInBounds(minX, minZ, maxX, maxZ);
  const nodes: NavWaypoint[] = [];
  const idToIndex = new Map<string, number>();

  for (let i = 0; i < rawWaypoints.length; i++) {
    const wp = rawWaypoints[i];
    const idx = nodes.length;
    idToIndex.set(wp.id, idx);
    nodes.push({
      id: wp.id,
      x: wp.x,
      z: wp.z,
      kind: wp.isCrosswalk ? 'crosswalk' : 'sidewalk',
      covered: false,
      neighbors: [],
    });
  }

  // Wire declared sidewalk segment edges
  for (let i = 0; i < rawWaypoints.length; i++) {
    const fromIdx = idToIndex.get(rawWaypoints[i].id)!;
    const nextIds = rawWaypoints[i].nextIds;
    for (let j = 0; j < nextIds.length; j++) {
      const toIdx = idToIndex.get(nextIds[j]);
      if (toIdx !== undefined) {
        addUndirectedEdge(nodes, fromIdx, toIdx);
      }
    }
  }

  // Also link nearby sidewalk corners along the same corridor axis so segments form walkable loops
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const dx = nodes[i].x - nodes[j].x;
      const dz = nodes[i].z - nodes[j].z;
      const dSq = dx * dx + dz * dz;
      if (dSq > _linkDistSqLimit) continue;
      // Only auto-connect nodes aligned nearly orthogonally (sidewalk runs or short crosswalks)
      if (Math.abs(dx) < 2.2 || Math.abs(dz) < 2.2) {
        addUndirectedEdge(nodes, i, j);
      }
    }
  }

  // Add bus stops as covered transit/shelter anchors linked to nearest sidewalk node
  const transitIdx: number[] = [];
  const shelterIdx: number[] = [];
  const busStops = roadNetwork.getBusStopsInBounds(minX, minZ, maxX, maxZ);
  for (let i = 0; i < busStops.length; i++) {
    const stop = busStops[i];
    const idx = nodes.length;
    nodes.push({
      id: `nav_${stop.id}`,
      x: stop.x,
      z: stop.z,
      kind: 'transit_stop',
      covered: true,
      neighbors: [],
    });
    transitIdx.push(idx);
    shelterIdx.push(idx);

    let nearest = -1;
    let bestDistSq = Infinity;
    for (let j = 0; j < idx; j++) {
      const dx = nodes[j].x - stop.x;
      const dz = nodes[j].z - stop.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        nearest = j;
      }
    }
    if (nearest !== -1 && bestDistSq < 36 * 36) {
      addUndirectedEdge(nodes, idx, nearest);
    }
  }

  const allIdx = nodes.map((_, idx) => idx);
  const marketIdx = allIdx.filter((_, i) => i % 2 === 0);
  const plazaIdx = allIdx.filter((_, i) => i % 3 === 0);
  const workIdx = allIdx.filter((_, i) => i % 2 === 1);

  return {
    nodes,
    anchorIndices: {
      patrol: allIdx,
      home: marketIdx.length > 0 ? marketIdx : allIdx,
      market: marketIdx.length > 0 ? marketIdx : allIdx,
      plaza: plazaIdx.length > 0 ? plazaIdx : allIdx,
      work: workIdx.length > 0 ? workIdx : allIdx,
      transit_stop: transitIdx.length > 0 ? transitIdx : allIdx,
      shelter: shelterIdx.length > 0 ? shelterIdx : (plazaIdx.length > 0 ? plazaIdx : allIdx),
    },
  };
}

function localToWorldXZ(
  prop: PropertyPlacementSpec,
  lx: number,
  lz: number
): { x: number; z: number } {
  const cosR = Math.cos(prop.rotationY);
  const sinR = Math.sin(prop.rotationY);
  return {
    x: prop.centerX + lx * cosR + lz * sinR,
    z: prop.centerZ - lx * sinR + lz * cosR,
  };
}

/**
 * Builds a deterministic courtyard/path/market/home waypoint graph for any settlement archetype.
 * Nodes stay strictly outside doorways, fountain center, and river channels.
 */
export function buildVillageNavGraph(prop: PropertyPlacementSpec): PedestrianNavGraph {
  const nodes: NavWaypoint[] = [];
  const pushLocal = (
    id: string,
    lx: number,
    lz: number,
    kind: NavWaypoint['kind'],
    covered = false
  ): number => {
    const w = localToWorldXZ(prop, lx, lz);
    const idx = nodes.length;
    nodes.push({ id: `${prop.id}_${id}`, x: w.x, z: w.z, kind, covered, neighbors: [] });
    return idx;
  };

  if (prop.archetype === 'hamlet_village') {
    const gate = pushLocal('gate', 0, Math.max(5.5, prop.innerRadius - 2.6), 'patrol', false);
    const plazaS = pushLocal('plaza_s', 0, 3.0, 'plaza', false);
    const plazaW = pushLocal('plaza_w', -2.9, 0.5, 'market', true);
    const plazaE = pushLocal('plaza_e', 2.9, 0.5, 'plaza', false);
    const plazaN = pushLocal('plaza_n', 0, -2.5, 'plaza', false);
    const homeNW = pushLocal('home_nw', -4.2, -1.6, 'home', true);
    const homeNE = pushLocal('home_ne', 4.3, -1.3, 'home', true);
    const workSW = pushLocal('work_sw', -2.8, 3.4, 'work', true);
    const dockSE = pushLocal('dock_se', 3.4, 3.2, 'dock', false);

    addUndirectedEdge(nodes, gate, plazaS);
    addUndirectedEdge(nodes, plazaS, plazaW);
    addUndirectedEdge(nodes, plazaS, plazaE);
    addUndirectedEdge(nodes, plazaW, plazaN);
    addUndirectedEdge(nodes, plazaE, plazaN);
    addUndirectedEdge(nodes, plazaW, homeNW);
    addUndirectedEdge(nodes, plazaN, homeNW);
    addUndirectedEdge(nodes, plazaE, homeNE);
    addUndirectedEdge(nodes, plazaN, homeNE);
    addUndirectedEdge(nodes, plazaS, workSW);
    addUndirectedEdge(nodes, plazaW, workSW);
    addUndirectedEdge(nodes, plazaS, dockSE);
    addUndirectedEdge(nodes, plazaE, dockSE);

    return {
      nodes,
      anchorIndices: {
        patrol: [gate, plazaS, plazaW, plazaN, plazaE],
        plaza: [plazaS, plazaE, plazaN],
        market: [plazaW, plazaS],
        home: [homeNW, homeNE],
        work: [workSW, plazaW, dockSE],
        dock: [dockSE, gate],
        shelter: [homeNW, homeNE, workSW, plazaW],
      },
    };
  }

  if (prop.archetype === 'river_crossing') {
    const approachA = pushLocal('approach_a', 0, 7.6, 'patrol', false);
    const pier = pushLocal('pier', 4.6, 6.2, 'dock', true);
    const market = pushLocal('tea_market', 3.8, 4.9, 'market', true);
    const bridgeMid = pushLocal('bridge_mid', 0, 0, 'patrol', false);
    const approachB = pushLocal('approach_b', 0, -7.6, 'patrol', false);

    addUndirectedEdge(nodes, approachA, pier);
    addUndirectedEdge(nodes, pier, market);
    addUndirectedEdge(nodes, approachA, bridgeMid);
    addUndirectedEdge(nodes, bridgeMid, approachB);

    return {
      nodes,
      anchorIndices: {
        patrol: [approachA, bridgeMid, approachB],
        dock: [pier],
        market: [market, pier],
        plaza: [approachA, pier],
        home: [market],
        work: [pier, market],
        shelter: [market, pier],
      },
    };
  }

  if (prop.archetype === 'grand_pagoda_shrine') {
    const torii = pushLocal('torii', 0, 6.2, 'patrol', false);
    const courtW = pushLocal('court_w', -3.0, 3.6, 'temple', false);
    const courtE = pushLocal('court_e', 3.0, 3.6, 'temple', false);
    const bell = pushLocal('bell', -3.4, 1.4, 'temple', true);
    const porch = pushLocal('porch', 0, 2.2, 'shelter', true);

    addUndirectedEdge(nodes, torii, courtW);
    addUndirectedEdge(nodes, torii, courtE);
    addUndirectedEdge(nodes, courtW, porch);
    addUndirectedEdge(nodes, courtE, porch);
    addUndirectedEdge(nodes, courtW, bell);

    return {
      nodes,
      anchorIndices: {
        temple: [bell, courtW, courtE, porch],
        plaza: [torii, courtW, courtE],
        patrol: [torii, courtW, porch, courtE],
        home: [porch],
        shelter: [porch, bell],
      },
    };
  }

  // Watchtower / Hermit Hut / Fallback compact loop
  const entry = pushLocal('entry', 0, 4.4, 'patrol', false);
  const left = pushLocal('left', -2.8, 2.2, 'work', false);
  const right = pushLocal('right', 2.8, 2.2, 'plaza', false);
  const porch = pushLocal('porch', 0, 1.2, 'shelter', true);

  addUndirectedEdge(nodes, entry, left);
  addUndirectedEdge(nodes, entry, right);
  addUndirectedEdge(nodes, left, porch);
  addUndirectedEdge(nodes, right, porch);

  return {
    nodes,
    anchorIndices: {
      patrol: [entry, left, right],
      plaza: [entry, right],
      work: [left, porch],
      home: [porch],
      shelter: [porch],
    },
  };
}

/**
 * Picks the next neighbor deterministically, avoiding immediate backtracking when alternatives exist
 * and breaking loops if a walker visits the same subset repeatedly.
 */
export function selectNextWaypointIndex(
  graph: PedestrianNavGraph,
  state: NavWalkerState,
  desiredAnchor: ScheduleAnchorKind,
  deterministicSeed: number
): number {
  const nodes = graph.nodes;
  if (nodes.length === 0) return -1;
  const curIdx = state.currentNodeIndex;
  const current = nodes[curIdx];
  if (!current || current.neighbors.length === 0) return curIdx;

  const anchorCandidates = graph.anchorIndices[desiredAnchor];
  let bestIdx = -1;
  let bestScore = -Infinity;

  for (let i = 0; i < current.neighbors.length; i++) {
    const nIdx = current.neighbors[i];
    const neighbor = nodes[nIdx];
    let score = 0;

    // Prefer moving toward an anchor node matching the active schedule directive
    if (anchorCandidates && anchorCandidates.includes(nIdx)) {
      score += 4.5;
    } else if (neighbor.kind === desiredAnchor) {
      score += 3.5;
    }

    // Penalize immediate backtrack so walkers don't oscillate between 2 nodes
    if (nIdx === state.previousNodeIndex && current.neighbors.length > 1) {
      score -= 3.2;
    }

    // Light bonus for unvisited nodes in recent cycle (prevents short loops)
    const bit = 1 << (nIdx & 30);
    if ((state.visitMask & bit) === 0) {
      score += 1.4;
    }

    // Deterministic tie-breaker per walker
    score += (((deterministicSeed + nIdx * 31) & 255) / 255) * 0.45;

    if (score > bestScore) {
      bestScore = score;
      bestIdx = nIdx;
    }
  }

  return bestIdx !== -1 ? bestIdx : current.neighbors[0];
}

/**
 * Zero-GC steering step along a `PedestrianNavGraph` with:
 * - Water/deep-terrain avoidance
 * - Cylindrical building/prop obstacle repulsion + tangent slide fallback
 * - Anti-stuck detector that advances target waypoint cleanly rather than pinning forever
 */
export function stepPedestrianWalker(
  graph: PedestrianNavGraph,
  state: NavWalkerState,
  desiredAnchor: ScheduleAnchorKind,
  deterministicSeed: number,
  options: PedestrianSteerOptions
): boolean {
  const nodes = graph.nodes;
  if (nodes.length === 0 || options.dt <= 0) return false;
  const safeDt = Math.min(options.dt, 0.25);
  const arriveR = options.arriveRadius ?? 0.65;

  if (state.targetNodeIndex < 0 || state.targetNodeIndex >= nodes.length) {
    state.targetNodeIndex = Math.max(0, Math.min(nodes.length - 1, state.currentNodeIndex));
  }

  if (state.dwellTimer > 0) {
    state.dwellTimer = Math.max(0, state.dwellTimer - safeDt);
    return false;
  }

  const target = nodes[state.targetNodeIndex];
  const dx = target.x - state.x;
  const dz = target.z - state.z;
  const dist = Math.hypot(dx, dz);

  if (dist <= arriveR) {
    state.previousNodeIndex = state.currentNodeIndex;
    state.currentNodeIndex = state.targetNodeIndex;
    const bit = 1 << (state.currentNodeIndex & 30);
    state.visitMask = (state.visitMask | bit);
    if (nodes.length > 0 && state.visitMask === ((1 << Math.min(nodes.length, 30)) - 1)) {
      state.visitMask = bit;
    }
    const nextIdx = selectNextWaypointIndex(graph, state, desiredAnchor, deterministicSeed);
    state.targetNodeIndex = nextIdx;
    state.stuckTimer = 0;
    state.lastProgressX = state.x;
    state.lastProgressZ = state.z;
    state.dwellTimer = target.kind === desiredAnchor ? 2.4 + ((deterministicSeed & 7) * 0.45) : 0.35;
    return false;
  }

  let dirX = dx / Math.max(0.001, dist);
  let dirZ = dz / Math.max(0.001, dist);

  // Soft tangential repulsion around nearby cylinder obstacles (buildings/fountains/lanterns)
  const obstacles = options.avoidObstacles;
  if (obstacles) {
    const pad = 0.72;
    for (let i = 0; i < obstacles.length; i++) {
      const obs = obstacles[i];
      const ox = state.x - obs.x;
      const oz = state.z - obs.z;
      const minDist = obs.radius + pad;
      const dSq = ox * ox + oz * oz;
      if (dSq < minDist * minDist && dSq > 1e-6) {
        const d = Math.sqrt(dSq);
        const push = (minDist - d) / minDist;
        dirX += (ox / d) * push * 2.4;
        dirZ += (oz / d) * push * 2.4;
      }
    }
  }

  const dLen = Math.hypot(dirX, dirZ);
  if (dLen > 1e-4) {
    dirX /= dLen;
    dirZ /= dLen;
  }

  const stepDist = Math.min(dist, Math.max(0, options.speed) * safeDt);
  const candX = state.x + dirX * stepDist;
  const candZ = state.z + dirZ * stepDist;

  let moved = false;
  const hitsObstacle = (tx: number, tz: number): boolean => {
    if (!obstacles) return false;
    for (let i = 0; i < obstacles.length; i++) {
      const obs = obstacles[i];
      const ox = tx - obs.x;
      const oz = tz - obs.z;
      const r = obs.radius + 0.38;
      if (ox * ox + oz * oz < r * r) return true;
    }
    return false;
  };

  if (!options.isBlockedAt(candX, candZ) && !hitsObstacle(candX, candZ)) {
    state.x = candX;
    state.z = candZ;
    moved = true;
  } else {
    // Tangent fallback: slide smoothly around corner/obstacle/water edge
    const sideX = -dirZ * stepDist;
    const sideZ = dirX * stepDist;
    if (!options.isBlockedAt(state.x + sideX, state.z + sideZ) && !hitsObstacle(state.x + sideX, state.z + sideZ)) {
      state.x += sideX;
      state.z += sideZ;
      moved = true;
    } else if (
      !options.isBlockedAt(state.x - sideX, state.z - sideZ) &&
      !hitsObstacle(state.x - sideX, state.z - sideZ)
    ) {
      state.x -= sideX;
      state.z -= sideZ;
      moved = true;
    }
  }

  if (moved) {
    const desiredYaw = Math.atan2(dirX, dirZ);
    state.yaw = normalizeAngle(state.yaw + normalizeAngle(desiredYaw - state.yaw) * Math.min(1, safeDt * 6.5));
  }

  // Stuck-loop watchdog: if walker barely moved over 2.5s, re-route to another neighbor
  const prog = Math.hypot(state.x - state.lastProgressX, state.z - state.lastProgressZ);
  if (prog > 0.35) {
    state.stuckTimer = 0;
    state.lastProgressX = state.x;
    state.lastProgressZ = state.z;
  } else {
    state.stuckTimer += safeDt;
    if (state.stuckTimer > 2.5) {
      state.stuckTimer = 0;
      state.previousNodeIndex = state.targetNodeIndex;
      state.targetNodeIndex = selectNextWaypointIndex(graph, state, desiredAnchor, deterministicSeed + 17);
      state.dwellTimer = 0.6;
    }
  }

  return moved;
}

/**
 * Verifies every node in a `PedestrianNavGraph` has at least one neighbor when `nodes.length > 1`.
 */
export function verifyNavGraphConnectivity(graph: PedestrianNavGraph): {
  nodeCount: number;
  connectedNodes: number;
  isolatedNodes: number;
} {
  let connected = 0;
  let isolated = 0;
  for (let i = 0; i < graph.nodes.length; i++) {
    if (graph.nodes.length <= 1 || graph.nodes[i].neighbors.length > 0) connected++;
    else isolated++;
  }
  return {
    nodeCount: graph.nodes.length,
    connectedNodes: connected,
    isolatedNodes: isolated,
  };
}
