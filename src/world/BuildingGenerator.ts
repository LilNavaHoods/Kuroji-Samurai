import * as THREE from 'three';
import {
  MergeGeometryEntry,
  mergeNormalizedGeometries,
} from '../graphics/EmissiveFxBuilder';
import { CylinderObstacle } from '../gameplay/player/PlayerMovement';
import { BiomeId } from './BiomeSystem';
import {
  PropertyPlacementSpec,
  PropertyType,
  TerrainHeightfield,
} from './TerrainHeightfield';

export interface LanternSpec {
  id: string;
  x: number;
  y: number;
  z: number;
  lit: boolean;
  propertyId: string | null;
}

export interface GateSpec {
  id: string;
  x: number;
  y: number;
  z: number;
  rotationY: number;
  width: number;
  propertyId: string;
  propertyName: string;
}

export interface BellSpec {
  id: string;
  x: number;
  y: number;
  z: number;
  propertyId: string;
  propertyName: string;
}

export interface PropertyMetadata {
  id: string;
  chunkKey: string;
  name: string;
  type: PropertyType;
  faction: string;
  biome: BiomeId;
  centerX: number;
  centerZ: number;
  groundY: number;
  radius: number;
  discovered: boolean;
  visited: boolean;
  lanternsLit: boolean;
  lanternPositions: Array<{ x: number; y: number; z: number }>;
  obstacles: CylinderObstacle[];
}

export interface ChunkStructureBuildResult {
  woodStoneGeometry: THREE.BufferGeometry | null;
  roofSlateGeometry: THREE.BufferGeometry | null;
  emissiveWarmGeometry: THREE.BufferGeometry | null;
  obstacles: CylinderObstacle[];
  lanternPositions: Array<{ x: number; y: number; z: number }>;
  lanternSpecs: LanternSpec[];
  gateSpec: GateSpec | null;
  bellSpec: BellSpec | null;
  property: PropertyMetadata | null;
}

const _mLocal = new THREE.Matrix4();
const _mWorld = new THREE.Matrix4();
const _mRoot = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _euler = new THREE.Euler();
const _scale = new THREE.Vector3();
const _tmpPt = new THREE.Vector3();

function pushBox(
  target: MergeGeometryEntry[],
  rootMatrix: THREE.Matrix4,
  w: number,
  h: number,
  d: number,
  lx: number,
  ly: number,
  lz: number,
  rx = 0,
  ry = 0,
  rz = 0
): void {
  _pos.set(lx, ly, lz);
  _euler.set(rx, ry, rz);
  _quat.setFromEuler(_euler);
  _scale.set(1, 1, 1);
  _mLocal.compose(_pos, _quat, _scale);
  _mWorld.multiplyMatrices(rootMatrix, _mLocal);
  target.push({
    geometry: new THREE.BoxGeometry(w, h, d),
    matrix: _mWorld.clone(),
  });
}

function pushCylinder(
  target: MergeGeometryEntry[],
  rootMatrix: THREE.Matrix4,
  rTop: number,
  rBot: number,
  h: number,
  segments: number,
  lx: number,
  ly: number,
  lz: number
): void {
  _pos.set(lx, ly, lz);
  _quat.identity();
  _scale.set(1, 1, 1);
  _mLocal.compose(_pos, _quat, _scale);
  _mWorld.multiplyMatrices(rootMatrix, _mLocal);
  target.push({
    geometry: new THREE.CylinderGeometry(rTop, rBot, h, segments),
    matrix: _mWorld.clone(),
  });
}

function pushRoofTier(
  target: MergeGeometryEntry[],
  rootMatrix: THREE.Matrix4,
  width: number,
  depth: number,
  baseY: number,
  rise: number,
  eaveDrop = 0.22
): void {
  // Lower wide upturned eave skirt
  pushBox(target, rootMatrix, width + 0.5, 0.16, depth + 0.5, 0, baseY + 0.08, 0);
  // Sloped front/back roof planes
  const slopeAngle = Math.atan2(rise, depth * 0.5);
  const slopeLen = Math.hypot(rise, depth * 0.5) + 0.25;
  pushBox(
    target,
    rootMatrix,
    width + 0.35,
    0.16,
    slopeLen,
    0,
    baseY + rise * 0.52,
    depth * 0.24,
    slopeAngle,
    0,
    0
  );
  pushBox(
    target,
    rootMatrix,
    width + 0.35,
    0.16,
    slopeLen,
    0,
    baseY + rise * 0.52,
    -depth * 0.24,
    -slopeAngle,
    0,
    0
  );
  // Ridge beam + curved gable end caps
  pushBox(target, rootMatrix, width + 0.85, 0.24, 0.32, 0, baseY + rise + 0.08, 0);
  pushBox(target, rootMatrix, 0.28, 0.32, 0.42, -(width * 0.5 + 0.38), baseY + rise + 0.18, 0, 0, 0, 0.26);
  pushBox(target, rootMatrix, 0.28, 0.32, 0.42, width * 0.5 + 0.38, baseY + rise + 0.18, 0, 0, 0, -0.26);
  // Corner eave upturns
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      pushBox(
        target,
        rootMatrix,
        0.55,
        0.14,
        0.55,
        sx * (width * 0.5 + 0.22),
        baseY + eaveDrop,
        sz * (depth * 0.5 + 0.22),
        -sz * 0.22,
        0,
        sx * 0.22
      );
    }
  }
}

function appendStoneLantern(
  woodStone: MergeGeometryEntry[],
  roofSlate: MergeGeometryEntry[],
  lanternPositions: Array<{ x: number; y: number; z: number }>,
  lanternSpecs: LanternSpec[],
  obstacles: CylinderObstacle[],
  rootMatrix: THREE.Matrix4,
  lx: number,
  ly: number,
  lz: number,
  lanternId: string,
  propertyId: string | null,
  startLit = true
): void {
  // Base + shaft + fire chamber platform + stone roof cap (fire core rendered dynamically so [F] can toggle)
  pushBox(woodStone, rootMatrix, 0.62, 0.24, 0.62, lx, ly + 0.12, lz);
  pushBox(woodStone, rootMatrix, 0.30, 0.92, 0.30, lx, ly + 0.70, lz);
  pushBox(woodStone, rootMatrix, 0.52, 0.12, 0.52, lx, ly + 1.18, lz);
  pushBox(roofSlate, rootMatrix, 0.72, 0.16, 0.72, lx, ly + 1.68, lz);
  pushBox(roofSlate, rootMatrix, 0.42, 0.14, 0.42, lx, ly + 1.82, lz);

  _tmpPt.set(lx, ly + 1.42, lz).applyMatrix4(rootMatrix);
  lanternPositions.push({ x: _tmpPt.x, y: _tmpPt.y, z: _tmpPt.z });
  lanternSpecs.push({
    id: lanternId,
    x: _tmpPt.x,
    y: _tmpPt.y,
    z: _tmpPt.z,
    lit: startLit,
    propertyId,
  });
  obstacles.push({ x: _tmpPt.x, z: _tmpPt.z, radius: 0.48 });
}

function appendBellFrame(
  woodStone: MergeGeometryEntry[],
  roofSlate: MergeGeometryEntry[],
  obstacles: CylinderObstacle[],
  rootMatrix: THREE.Matrix4,
  lx: number,
  ly: number,
  lz: number
): { x: number; y: number; z: number } {
  // Two timber posts + crossbeam + small tiled eaves holding the swinging bronze bell
  pushBox(woodStone, rootMatrix, 0.18, 2.35, 0.18, lx - 0.85, ly + 1.18, lz);
  pushBox(woodStone, rootMatrix, 0.18, 2.35, 0.18, lx + 0.85, ly + 1.18, lz);
  pushBox(woodStone, rootMatrix, 2.15, 0.18, 0.22, lx, ly + 2.32, lz);
  pushRoofTier(roofSlate, rootMatrix, 2.1, 1.15, ly + 2.42, 0.48, 0.08);

  _tmpPt.set(lx - 0.85, ly, lz).applyMatrix4(rootMatrix);
  obstacles.push({ x: _tmpPt.x, z: _tmpPt.z, radius: 0.28 });
  _tmpPt.set(lx + 0.85, ly, lz).applyMatrix4(rootMatrix);
  obstacles.push({ x: _tmpPt.x, z: _tmpPt.z, radius: 0.28 });

  _tmpPt.set(lx, ly + 2.22, lz).applyMatrix4(rootMatrix);
  return { x: _tmpPt.x, y: _tmpPt.y, z: _tmpPt.z };
}

function appendToriiGate(
  woodStone: MergeGeometryEntry[],
  roofSlate: MergeGeometryEntry[],
  obstacles: CylinderObstacle[],
  rootMatrix: THREE.Matrix4,
  lx: number,
  ly: number,
  lz: number,
  span = 3.2,
  height = 3.6
): void {
  const half = span * 0.5;
  pushCylinder(woodStone, rootMatrix, 0.17, 0.22, height, 8, lx - half, ly + height * 0.5, lz);
  pushCylinder(woodStone, rootMatrix, 0.17, 0.22, height, 8, lx + half, ly + height * 0.5, lz);
  // Nuki lower tie beam + kasagi top curved lintel
  pushBox(woodStone, rootMatrix, span + 1.1, 0.22, 0.24, lx, ly + height - 0.75, lz);
  pushBox(woodStone, rootMatrix, 0.22, 0.55, 0.22, lx, ly + height - 0.38, lz);
  pushBox(roofSlate, rootMatrix, span + 1.75, 0.26, 0.44, lx, ly + height + 0.08, lz);
  pushBox(roofSlate, rootMatrix, 0.65, 0.18, 0.44, lx - (half + 0.78), ly + height + 0.22, lz, 0, 0, 0.24);
  pushBox(roofSlate, rootMatrix, 0.65, 0.18, 0.44, lx + (half + 0.78), ly + height + 0.22, lz, 0, 0, -0.24);

  _tmpPt.set(lx - half, ly, lz).applyMatrix4(rootMatrix);
  obstacles.push({ x: _tmpPt.x, z: _tmpPt.z, radius: 0.36 });
  _tmpPt.set(lx + half, ly, lz).applyMatrix4(rootMatrix);
  obstacles.push({ x: _tmpPt.x, z: _tmpPt.z, radius: 0.36 });
}

function appendHanokHouse(
  woodStone: MergeGeometryEntry[],
  roofSlate: MergeGeometryEntry[],
  emissiveWarm: MergeGeometryEntry[],
  obstacles: CylinderObstacle[],
  rootMatrix: THREE.Matrix4,
  lx: number,
  ly: number,
  lz: number,
  width = 5.4,
  depth = 4.2,
  wallH = 2.6
): void {
  // Raised stone plinth + wooden veranda porch
  pushBox(woodStone, rootMatrix, width + 0.9, 0.48, depth + 0.9, lx, ly + 0.24, lz);
  pushBox(woodStone, rootMatrix, width + 0.5, 0.14, 1.05, lx, ly + 0.52, lz + depth * 0.5 + 0.35);

  // Main timber walls
  pushBox(woodStone, rootMatrix, width, wallH, depth, lx, ly + 0.48 + wallH * 0.5, lz);

  // Corner timber columns for architectural silhouette
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      pushBox(
        woodStone,
        rootMatrix,
        0.26,
        wallH + 0.18,
        0.26,
        lx + sx * (width * 0.5 + 0.02),
        ly + 0.48 + wallH * 0.5,
        lz + sz * (depth * 0.5 + 0.02)
      );
    }
  }

  // Warm glowing Shoji windows on front, back, and sides with dark mullion frames
  const winY = ly + 0.48 + wallH * 0.54;
  pushBox(emissiveWarm, rootMatrix, width * 0.68, wallH * 0.56, 0.12, lx, winY, lz + depth * 0.5 + 0.02);
  pushBox(emissiveWarm, rootMatrix, width * 0.54, wallH * 0.48, 0.12, lx, winY, lz - depth * 0.5 - 0.02);
  pushBox(emissiveWarm, rootMatrix, 0.12, wallH * 0.48, depth * 0.52, lx - width * 0.5 - 0.02, winY, lz);
  pushBox(emissiveWarm, rootMatrix, 0.12, wallH * 0.48, depth * 0.52, lx + width * 0.5 + 0.02, winY, lz);

  // Vertical shoji lattice mullions in front so micro-ASCII preserves crisp window grids
  for (let m = -1; m <= 1; m++) {
    pushBox(
      woodStone,
      rootMatrix,
      0.12,
      wallH * 0.60,
      0.18,
      lx + m * (width * 0.20),
      winY,
      lz + depth * 0.5 + 0.05
    );
  }
  pushBox(woodStone, rootMatrix, width * 0.72, 0.11, 0.18, lx, winY, lz + depth * 0.5 + 0.05);

  // Curved slate roof
  pushRoofTier(roofSlate, rootMatrix, width + 1.0, depth + 1.1, ly + 0.48 + wallH, 1.55);

  // Solid collision footprint (2 overlapping circles covering wide rectangular building)
  const colR = Math.max(width, depth) * 0.46;
  const offset = Math.max(0, (width - depth) * 0.32);
  if (offset > 0.35) {
    _tmpPt.set(lx - offset, ly, lz).applyMatrix4(rootMatrix);
    obstacles.push({ x: _tmpPt.x, z: _tmpPt.z, radius: depth * 0.54 });
    _tmpPt.set(lx + offset, ly, lz).applyMatrix4(rootMatrix);
    obstacles.push({ x: _tmpPt.x, z: _tmpPt.z, radius: depth * 0.54 });
  } else {
    _tmpPt.set(lx, ly, lz).applyMatrix4(rootMatrix);
    obstacles.push({ x: _tmpPt.x, z: _tmpPt.z, radius: colR });
  }
}

function appendPagodaOrWatchtower(
  woodStone: MergeGeometryEntry[],
  roofSlate: MergeGeometryEntry[],
  emissiveWarm: MergeGeometryEntry[],
  obstacles: CylinderObstacle[],
  rootMatrix: THREE.Matrix4,
  lx: number,
  ly: number,
  lz: number,
  isWatchtower: boolean
): void {
  const baseW = isWatchtower ? 3.8 : 4.6;
  const wallH1 = isWatchtower ? 3.2 : 2.5;
  const wallH2 = isWatchtower ? 2.4 : 2.0;

  // Multi-step stone plinth
  pushBox(woodStone, rootMatrix, baseW + 1.4, 0.42, baseW + 1.4, lx, ly + 0.21, lz);
  pushBox(woodStone, rootMatrix, baseW + 0.7, 0.32, baseW + 0.7, lx, ly + 0.58, lz);

  // Tier 1
  const tier1Base = ly + 0.74;
  pushBox(woodStone, rootMatrix, baseW, wallH1, baseW, lx, tier1Base + wallH1 * 0.5, lz);
  pushBox(emissiveWarm, rootMatrix, baseW * 0.56, wallH1 * 0.54, baseW + 0.08, lx, tier1Base + wallH1 * 0.52, lz);
  pushBox(emissiveWarm, rootMatrix, baseW + 0.08, wallH1 * 0.54, baseW * 0.56, lx, tier1Base + wallH1 * 0.52, lz);
  pushRoofTier(roofSlate, rootMatrix, baseW + 1.2, baseW + 1.2, tier1Base + wallH1, 1.15);

  // Tier 2
  const tier2Base = tier1Base + wallH1 + 0.95;
  const w2 = baseW * 0.70;
  pushBox(woodStone, rootMatrix, w2, wallH2, w2, lx, tier2Base + wallH2 * 0.5, lz);
  pushBox(emissiveWarm, rootMatrix, w2 * 0.62, wallH2 * 0.56, w2 + 0.08, lx, tier2Base + wallH2 * 0.52, lz);
  pushBox(emissiveWarm, rootMatrix, w2 + 0.08, wallH2 * 0.56, w2 * 0.62, lx, tier2Base + wallH2 * 0.52, lz);
  pushRoofTier(roofSlate, rootMatrix, w2 + 1.15, w2 + 1.15, tier2Base + wallH2, 1.25);

  // Finial spire
  pushCylinder(roofSlate, rootMatrix, 0.06, 0.14, 1.45, 6, lx, tier2Base + wallH2 + 1.85, lz);

  _tmpPt.set(lx, ly, lz).applyMatrix4(rootMatrix);
  obstacles.push({ x: _tmpPt.x, z: _tmpPt.z, radius: baseW * 0.56 });
}

function appendPerimeterFence(
  woodStone: MergeGeometryEntry[],
  roofSlate: MergeGeometryEntry[],
  obstacles: CylinderObstacle[],
  rootMatrix: THREE.Matrix4,
  halfSpan: number,
  isStoneWall: boolean
): void {
  const wallH = isStoneWall ? 1.05 : 0.92;
  const thick = isStoneWall ? 0.42 : 0.24;
  const fullLen = halfSpan * 2;
  const gateHalfWidth = 2.2;
  const sideLen = Math.max(1.5, halfSpan - gateHalfWidth);

  // Back wall (-Z), Left wall (-X), Right wall (+X)
  pushBox(woodStone, rootMatrix, fullLen, wallH, thick, 0, wallH * 0.5, -halfSpan);
  pushBox(woodStone, rootMatrix, thick, wallH, fullLen, -halfSpan, wallH * 0.5, 0);
  pushBox(woodStone, rootMatrix, thick, wallH, fullLen, halfSpan, wallH * 0.5, 0);

  // Front wall (+Z) split with a generous open entry gate in the center
  pushBox(woodStone, rootMatrix, sideLen, wallH, thick, -(gateHalfWidth + sideLen * 0.5), wallH * 0.5, halfSpan);
  pushBox(woodStone, rootMatrix, sideLen, wallH, thick, gateHalfWidth + sideLen * 0.5, wallH * 0.5, halfSpan);

  // Gate posts flanking the entrance
  pushBox(woodStone, rootMatrix, 0.56, wallH + 0.65, 0.56, -gateHalfWidth, (wallH + 0.65) * 0.5, halfSpan);
  pushBox(woodStone, rootMatrix, 0.56, wallH + 0.65, 0.56, gateHalfWidth, (wallH + 0.65) * 0.5, halfSpan);

  if (isStoneWall) {
    // Dark tiled cap coping along walls
    pushBox(roofSlate, rootMatrix, fullLen + 0.2, 0.14, thick + 0.22, 0, wallH + 0.07, -halfSpan);
    pushBox(roofSlate, rootMatrix, thick + 0.22, 0.14, fullLen + 0.2, -halfSpan, wallH + 0.07, 0);
    pushBox(roofSlate, rootMatrix, thick + 0.22, 0.14, fullLen + 0.2, halfSpan, wallH + 0.07, 0);
    pushBox(roofSlate, rootMatrix, sideLen + 0.15, 0.14, thick + 0.22, -(gateHalfWidth + sideLen * 0.5), wallH + 0.07, halfSpan);
    pushBox(roofSlate, rootMatrix, sideLen + 0.15, 0.14, thick + 0.22, gateHalfWidth + sideLen * 0.5, wallH + 0.07, halfSpan);
    pushBox(roofSlate, rootMatrix, 0.78, 0.16, 0.78, -gateHalfWidth, wallH + 0.72, halfSpan);
    pushBox(roofSlate, rootMatrix, 0.78, 0.16, 0.78, gateHalfWidth, wallH + 0.72, halfSpan);
  }

  // Register sparse perimeter wall collider posts (keeps movement natural around walls without locking inside)
  const step = 2.6;
  for (let p = -halfSpan; p <= halfSpan; p += step) {
    // Back wall
    _tmpPt.set(p, 0, -halfSpan).applyMatrix4(rootMatrix);
    obstacles.push({ x: _tmpPt.x, z: _tmpPt.z, radius: 0.45 });
    // Left & right walls
    _tmpPt.set(-halfSpan, 0, p).applyMatrix4(rootMatrix);
    obstacles.push({ x: _tmpPt.x, z: _tmpPt.z, radius: 0.45 });
    _tmpPt.set(halfSpan, 0, p).applyMatrix4(rootMatrix);
    obstacles.push({ x: _tmpPt.x, z: _tmpPt.z, radius: 0.45 });
    // Front wall outside gate gap
    if (Math.abs(p) >= gateHalfWidth) {
      _tmpPt.set(p, 0, halfSpan).applyMatrix4(rootMatrix);
      obstacles.push({ x: _tmpPt.x, z: _tmpPt.z, radius: 0.45 });
    }
  }
}

function appendStoneWell(
  woodStone: MergeGeometryEntry[],
  roofSlate: MergeGeometryEntry[],
  obstacles: CylinderObstacle[],
  rootMatrix: THREE.Matrix4,
  lx: number,
  ly: number,
  lz: number
): void {
  pushCylinder(woodStone, rootMatrix, 0.78, 0.84, 0.82, 10, lx, ly + 0.41, lz);
  pushBox(woodStone, rootMatrix, 0.14, 1.55, 0.14, lx - 0.65, ly + 1.15, lz);
  pushBox(woodStone, rootMatrix, 0.14, 1.55, 0.14, lx + 0.65, ly + 1.15, lz);
  pushRoofTier(roofSlate, rootMatrix, 1.65, 1.25, ly + 1.85, 0.48, 0.10);

  _tmpPt.set(lx, ly, lz).applyMatrix4(rootMatrix);
  obstacles.push({ x: _tmpPt.x, z: _tmpPt.z, radius: 0.92 });
}

function appendWoodenBridge(
  woodStone: MergeGeometryEntry[],
  rootMatrix: THREE.Matrix4,
  length: number,
  width = 2.6
): void {
  // Deck planks + side guard rails + pilings
  pushBox(woodStone, rootMatrix, width, 0.22, length, 0, 0.15, 0);
  pushBox(woodStone, rootMatrix, 0.16, 0.14, length, -width * 0.46, 0.86, 0);
  pushBox(woodStone, rootMatrix, 0.16, 0.14, length, width * 0.46, 0.86, 0);
  const posts = 4;
  for (let i = 0; i < posts; i++) {
    const z = -length * 0.45 + (i / (posts - 1)) * length * 0.9;
    pushBox(woodStone, rootMatrix, 0.18, 1.75, 0.18, -width * 0.46, 0.12, z);
    pushBox(woodStone, rootMatrix, 0.18, 1.75, 0.18, width * 0.46, 0.12, z);
  }
}

/**
 * Builds all procedural architecture & estate lots for a single 48×48 m chunk,
 * merging geometries into at most 3 draw calls (wood/stone, slate roofs, emissive shoji/lanterns).
 */
export function buildChunkStructures(
  chunkX: number,
  chunkZ: number,
  heightfield: TerrainHeightfield
): ChunkStructureBuildResult {
  const woodStone: MergeGeometryEntry[] = [];
  const roofSlate: MergeGeometryEntry[] = [];
  const emissiveWarm: MergeGeometryEntry[] = [];
  const obstacles: CylinderObstacle[] = [];
  const lanternPositions: Array<{ x: number; y: number; z: number }> = [];
  const lanternSpecs: LanternSpec[] = [];
  let gateSpec: GateSpec | null = null;
  let bellSpec: BellSpec | null = null;

  const chunkKey = `${chunkX},${chunkZ}`;
  const propSpec: PropertyPlacementSpec | null = heightfield.getChunkPropertySpec(chunkX, chunkZ);
  let property: PropertyMetadata | null = null;

  if (propSpec) {
    _pos.set(propSpec.centerX, propSpec.padHeight, propSpec.centerZ);
    _euler.set(0, propSpec.rotationY, 0);
    _quat.setFromEuler(_euler);
    _scale.set(1, 1, 1);
    _mRoot.compose(_pos, _quat, _scale);

    const lotHalf = propSpec.innerRadius - 1.1;
    const isStoneEstate = propSpec.type === 'Santuário' || propSpec.type === 'Posto de Guarda';

    // 1. Subtle recessed courtyard stone terrace slab flush with padHeight
    pushBox(woodStone, _mRoot, lotHalf * 1.92, 0.14, lotHalf * 1.92, 0, -0.02, 0);

    // 2. Perimeter low stone wall or timber fence with interactive animated double gate
    appendPerimeterFence(woodStone, roofSlate, obstacles, _mRoot, lotHalf, isStoneEstate);
    _tmpPt.set(0, 0.04, lotHalf).applyMatrix4(_mRoot);
    gateSpec = {
      id: `gate_${chunkKey}`,
      x: _tmpPt.x,
      y: _tmpPt.y,
      z: _tmpPt.z,
      rotationY: propSpec.rotationY,
      width: 3.8,
      propertyId: propSpec.id,
      propertyName: propSpec.name,
    };

    // 3. Archetype-specific buildings, Torii gate, swinging shrine bell, and toggleable stone lanterns
    let lIdx = 0;
    const addLantern = (lx: number, ly: number, lz: number, startLit = true): void => {
      appendStoneLantern(
        woodStone,
        roofSlate,
        lanternPositions,
        lanternSpecs,
        obstacles,
        _mRoot,
        lx,
        ly,
        lz,
        `lantern_${chunkKey}_${lIdx++}`,
        propSpec.id,
        startLit
      );
    };

    if (propSpec.type === 'Santuário') {
      appendPagodaOrWatchtower(woodStone, roofSlate, emissiveWarm, obstacles, _mRoot, 0, 0.04, -1.8, false);
      appendToriiGate(woodStone, roofSlate, obstacles, _mRoot, 0, 0.04, lotHalf + 0.15, 3.6, 3.7);
      const bellPos = appendBellFrame(woodStone, roofSlate, obstacles, _mRoot, -4.3, 0.04, 1.9);
      bellSpec = {
        id: `bell_${chunkKey}`,
        x: bellPos.x,
        y: bellPos.y,
        z: bellPos.z,
        propertyId: propSpec.id,
        propertyName: propSpec.name,
      };
      addLantern(-3.2, 0.04, 3.6, true);
      addLantern(3.2, 0.04, 3.6, true);
      addLantern(-4.4, 0.04, -3.0, true);
      addLantern(4.4, 0.04, -3.0, false);
    } else if (propSpec.type === 'Casa de Chá') {
      appendHanokHouse(woodStone, roofSlate, emissiveWarm, obstacles, _mRoot, 0, 0.04, -1.6, 5.8, 4.2, 2.55);
      appendStoneWell(woodStone, roofSlate, obstacles, _mRoot, 4.2, 0.04, 2.8);
      const bellPos = appendBellFrame(woodStone, roofSlate, obstacles, _mRoot, -4.2, 0.04, 2.6);
      bellSpec = {
        id: `bell_${chunkKey}`,
        x: bellPos.x,
        y: bellPos.y,
        z: bellPos.z,
        propertyId: propSpec.id,
        propertyName: propSpec.name,
      };
      addLantern(-2.6, 0.04, lotHalf - 0.8, true);
      addLantern(2.6, 0.04, lotHalf - 0.8, false);
      addLantern(-4.2, 0.04, 0.2, true);
    } else if (propSpec.type === 'Fazenda Noturna') {
      appendHanokHouse(woodStone, roofSlate, emissiveWarm, obstacles, _mRoot, -1.4, 0.04, -1.8, 5.0, 3.8, 2.4);
      appendHanokHouse(woodStone, roofSlate, emissiveWarm, obstacles, _mRoot, 4.0, 0.04, -2.0, 2.8, 2.6, 2.0);
      appendStoneWell(woodStone, roofSlate, obstacles, _mRoot, -4.4, 0.04, 3.2);
      pushBox(woodStone, _mRoot, 3.2, 0.28, 1.5, 2.6, 0.16, 3.2);
      pushBox(woodStone, _mRoot, 3.2, 0.28, 1.5, 2.6, 0.16, 5.2);
      addLantern(-2.5, 0.04, lotHalf - 0.8, true);
      addLantern(2.5, 0.04, lotHalf - 0.8, false);
    } else {
      appendPagodaOrWatchtower(woodStone, roofSlate, emissiveWarm, obstacles, _mRoot, 0, 0.04, -1.2, true);
      const bellPos = appendBellFrame(woodStone, roofSlate, obstacles, _mRoot, 3.6, 0.04, 2.2);
      bellSpec = {
        id: `bell_${chunkKey}`,
        x: bellPos.x,
        y: bellPos.y,
        z: bellPos.z,
        propertyId: propSpec.id,
        propertyName: propSpec.name,
      };
      addLantern(-2.6, 0.04, lotHalf - 0.7, true);
      addLantern(2.6, 0.04, lotHalf - 0.7, true);
    }

    property = {
      id: propSpec.id,
      chunkKey,
      name: propSpec.name,
      type: propSpec.type,
      faction: propSpec.faction,
      biome: propSpec.biome,
      centerX: propSpec.centerX,
      centerZ: propSpec.centerZ,
      groundY: propSpec.padHeight,
      radius: propSpec.innerRadius,
      discovered: chunkX === 0 && chunkZ === 0,
      visited: false,
      lanternsLit: true,
      lanternPositions: [...lanternPositions],
      obstacles: [...obstacles],
    };
  } else {
    // Wilderness chunks can spawn a solitary roadside stone Torii or a wooden bridge over flooded valleys
    const worldMinX = chunkX * heightfield.chunkSize;
    const worldMinZ = chunkZ * heightfield.chunkSize;
    const cx = worldMinX + heightfield.chunkSize * 0.5;
    const cz = worldMinZ + heightfield.chunkSize * 0.5;
    const centerSample = heightfield.sampleTerrain(cx, cz);

    if (centerSample.isWater && centerSample.height > heightfield.waterLevel - 1.35) {
      _pos.set(cx, heightfield.waterLevel + 0.18, cz);
      _euler.set(0, ((chunkX + chunkZ) & 1) * Math.PI * 0.5, 0);
      _quat.setFromEuler(_euler);
      _scale.set(1, 1, 1);
      _mRoot.compose(_pos, _quat, _scale);
      appendWoodenBridge(woodStone, _mRoot, 10.5, 2.6);
    } else if (!centerSample.isWater && centerSample.slope < 0.25) {
      _pos.set(cx, centerSample.height, cz);
      _euler.set(0, 0, 0);
      _quat.setFromEuler(_euler);
      _scale.set(1, 1, 1);
      _mRoot.compose(_pos, _quat, _scale);
      appendToriiGate(woodStone, roofSlate, obstacles, _mRoot, 0, 0, 0, 3.0, 3.3);
      appendStoneLantern(
        woodStone,
        roofSlate,
        lanternPositions,
        lanternSpecs,
        obstacles,
        _mRoot,
        2.2,
        0,
        0.8,
        `lantern_${chunkKey}_road`,
        null,
        true
      );
    }
  }

  return {
    woodStoneGeometry: woodStone.length > 0 ? mergeNormalizedGeometries(woodStone, true) : null,
    roofSlateGeometry: roofSlate.length > 0 ? mergeNormalizedGeometries(roofSlate, true) : null,
    emissiveWarmGeometry:
      emissiveWarm.length > 0 ? mergeNormalizedGeometries(emissiveWarm, true) : null,
    obstacles,
    lanternPositions,
    lanternSpecs,
    gateSpec,
    bellSpec,
    property,
  };
}
