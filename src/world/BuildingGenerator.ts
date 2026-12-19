import * as THREE from 'three';
import { mergeNormalizedGeometries } from '../graphics/EmissiveFxBuilder';
import type { BannerSpec, BrazierSpec, FountainSpec } from '../graphics/asciiMath';
import { CylinderObstacle } from '../gameplay/player/PlayerMovement';
import {
  OPEN_WORLD_WATER_LEVEL,
  PropertyPlacementSpec,
  PropertyType,
  StructureArchetypeId,
  TerrainHeightfield,
} from './TerrainHeightfield';
import { mulberry32 } from './WorldSeed';

export interface PropertyMetadata {
  id: string;
  name: string;
  type: PropertyType;
  archetype: StructureArchetypeId;
  faction: string;
  centerX: number;
  centerZ: number;
  radius: number;
  discovered: boolean;
  visited: boolean;
  lanternsLit: boolean;
}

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

export interface ChunkStructureBuildResult {
  stoneGeometry: THREE.BufferGeometry | null;
  timberGeometry: THREE.BufferGeometry | null;
  roofSlateGeometry: THREE.BufferGeometry | null;
  emissiveWarmGeometry: THREE.BufferGeometry | null;
  obstacles: CylinderObstacle[];
  lanternPositions: Array<{ x: number; y: number; z: number }>;
  lanternSpecs: LanternSpec[];
  fountains: FountainSpec[];
  braziers: BrazierSpec[];
  banners: BannerSpec[];
  gateSpec: GateSpec | null;
  bellSpec: BellSpec | null;
  property: PropertyMetadata | null;
}

interface CinematicPropCollectors {
  fountains: FountainSpec[];
  braziers: BrazierSpec[];
  banners: BannerSpec[];
}

interface MaterialPartBuckets {
  stone: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }>;
  timber: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }>;
  roofSlate: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }>;
  emissiveWarm: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }>;
}

function applyBoxWorldUVs(geo: THREE.BufferGeometry, metersPerTile: number): THREE.BufferGeometry {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const norm = geo.attributes.normal as THREE.BufferAttribute;
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  if (!pos || !norm || !uv) return geo;

  const inv = 1 / Math.max(0.2, metersPerTile);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const ax = Math.abs(norm.getX(i));
    const ay = Math.abs(norm.getY(i));
    const az = Math.abs(norm.getZ(i));
    if (ay >= ax && ay >= az) {
      uv.setXY(i, x * inv, z * inv);
    } else if (ax >= az) {
      uv.setXY(i, z * inv, y * inv);
    } else {
      uv.setXY(i, x * inv, y * inv);
    }
  }
  uv.needsUpdate = true;
  return geo;
}

function makeTransform(
  x: number,
  y: number,
  z: number,
  rotY = 0,
  rotX = 0,
  rotZ = 0
): THREE.Matrix4 {
  const m = new THREE.Matrix4().makeTranslation(x, y, z);
  if (rotY !== 0) m.multiply(new THREE.Matrix4().makeRotationY(rotY));
  if (rotX !== 0) m.multiply(new THREE.Matrix4().makeRotationX(rotX));
  if (rotZ !== 0) m.multiply(new THREE.Matrix4().makeRotationZ(rotZ));
  return m;
}

function addBoxPart(
  bucket: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }>,
  w: number,
  h: number,
  d: number,
  parentMatrix: THREE.Matrix4,
  lx: number,
  ly: number,
  lz: number,
  rotY = 0,
  rotX = 0,
  rotZ = 0,
  uvMetersPerTile = 1.6
): void {
  const geo = applyBoxWorldUVs(new THREE.BoxGeometry(w, h, d), uvMetersPerTile);
  const local = makeTransform(lx, ly, lz, rotY, rotX, rotZ);
  bucket.push({ geometry: geo, matrix: parentMatrix.clone().multiply(local) });
}

function addCylinderPart(
  bucket: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }>,
  rTop: number,
  rBot: number,
  h: number,
  radialSegs: number,
  parentMatrix: THREE.Matrix4,
  lx: number,
  ly: number,
  lz: number,
  rotY = 0,
  rotX = 0,
  rotZ = 0
): void {
  const geo = new THREE.CylinderGeometry(rTop, rBot, h, radialSegs);
  const local = makeTransform(lx, ly, lz, rotY, rotX, rotZ);
  bucket.push({ geometry: geo, matrix: parentMatrix.clone().multiply(local) });
}

function createCurvedRoofSlope(
  width: number,
  slopeLen: number,
  droop: number,
  thickness = 0.14
): THREE.BufferGeometry {
  const geo = new THREE.BoxGeometry(width, thickness, slopeLen, 6, 1, 5);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  const halfLen = slopeLen * 0.5;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const t = Math.max(0, Math.min(1, (z + halfLen) / Math.max(1e-4, slopeLen)));
    const edge = Math.max(0, Math.min(1, Math.abs(x) / Math.max(0.1, width * 0.5)));
    const curveDrop = Math.pow(t, 1.55) * droop;
    const cornerFlare = Math.pow(edge, 2.2) * Math.pow(t, 1.4) * 0.42;
    pos.setY(i, y - curveDrop + cornerFlare);
    if (uv) {
      uv.setXY(i, x / 1.5, z / 1.4);
    }
  }
  if (uv) uv.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

function addCurvedGableRoof(
  buckets: MaterialPartBuckets,
  parentMatrix: THREE.Matrix4,
  baseY: number,
  width: number,
  depth: number,
  ridgeHeight: number,
  eaveOverhang = 1.15
): void {
  const roofW = width + eaveOverhang * 2;
  const halfSpan = depth * 0.5 + eaveOverhang;
  const slopeLen = Math.hypot(halfSpan, ridgeHeight);
  const pitch = Math.atan2(ridgeHeight, halfSpan);
  const midZ = halfSpan * 0.5;
  const midY = baseY + ridgeHeight * 0.5 + 0.12;

  const frontSlope = createCurvedRoofSlope(roofW, slopeLen, ridgeHeight * 0.2, 0.14);
  buckets.roofSlate.push({
    geometry: frontSlope,
    matrix: parentMatrix.clone().multiply(makeTransform(0, midY, midZ, 0, pitch, 0)),
  });

  const backSlope = createCurvedRoofSlope(roofW, slopeLen, ridgeHeight * 0.2, 0.14);
  buckets.roofSlate.push({
    geometry: backSlope,
    matrix: parentMatrix.clone().multiply(makeTransform(0, midY, -midZ, Math.PI, pitch, 0)),
  });

  // Heavy decorative ridge beam & upturned end finials
  addBoxPart(buckets.roofSlate, roofW + 0.35, 0.28, 0.32, parentMatrix, 0, baseY + ridgeHeight + 0.24, 0);
  addBoxPart(buckets.roofSlate, 0.24, 0.42, 0.38, parentMatrix, -roofW * 0.5 - 0.1, baseY + ridgeHeight + 0.38, 0);
  addBoxPart(buckets.roofSlate, 0.24, 0.42, 0.38, parentMatrix, roofW * 0.5 + 0.1, baseY + ridgeHeight + 0.38, 0);
}

function addPagodaTierRoof(
  buckets: MaterialPartBuckets,
  parentMatrix: THREE.Matrix4,
  baseY: number,
  spanX: number,
  spanZ: number,
  rise: number,
  overhang = 1.25
): void {
  const wX = spanX + overhang * 2;
  const wZ = spanZ + overhang * 2;
  const slopeZ = Math.hypot(wZ * 0.5, rise);
  const pitchZ = Math.atan2(rise, wZ * 0.5);

  const front = createCurvedRoofSlope(wX, slopeZ, rise * 0.22, 0.14);
  buckets.roofSlate.push({
    geometry: front,
    matrix: parentMatrix.clone().multiply(makeTransform(0, baseY + rise * 0.45, wZ * 0.25, 0, pitchZ, 0)),
  });
  const back = createCurvedRoofSlope(wX, slopeZ, rise * 0.22, 0.14);
  buckets.roofSlate.push({
    geometry: back,
    matrix: parentMatrix.clone().multiply(makeTransform(0, baseY + rise * 0.45, -wZ * 0.25, Math.PI, pitchZ, 0)),
  });

  const slopeX = Math.hypot(wX * 0.5, rise);
  const pitchX = Math.atan2(rise, wX * 0.5);
  const right = createCurvedRoofSlope(wZ * 0.88, slopeX, rise * 0.22, 0.14);
  buckets.roofSlate.push({
    geometry: right,
    matrix: parentMatrix
      .clone()
      .multiply(makeTransform(wX * 0.25, baseY + rise * 0.45, 0, Math.PI * 0.5, pitchX, 0)),
  });
  const left = createCurvedRoofSlope(wZ * 0.88, slopeX, rise * 0.22, 0.14);
  buckets.roofSlate.push({
    geometry: left,
    matrix: parentMatrix
      .clone()
      .multiply(makeTransform(-wX * 0.25, baseY + rise * 0.45, 0, -Math.PI * 0.5, pitchX, 0)),
  });

  addBoxPart(buckets.roofSlate, wX * 0.54, 0.26, 0.3, parentMatrix, 0, baseY + rise + 0.12, 0);
}

/**
 * Adds a stone pedestal lantern with deep anti-float base and registers its toggleable core spec.
 */
function addStoneLantern(
  buckets: MaterialPartBuckets,
  lanternPositions: Array<{ x: number; y: number; z: number }>,
  lanternSpecs: LanternSpec[],
  obstacles: CylinderObstacle[],
  worldX: number,
  baseY: number,
  worldZ: number,
  id: string,
  lit: boolean,
  propertyId: string | null,
  height = 1.95
): void {
  const m = makeTransform(worldX, baseY, worldZ);
  // Deep anti-float stone footing extending 1.0m below baseY
  addBoxPart(buckets.stone, 0.72, 1.24, 0.72, m, 0, -0.38, 0, 0, 0, 0, 1.2);
  addCylinderPart(buckets.stone, 0.14, 0.2, height - 0.55, 6, m, 0, (height - 0.55) * 0.5 + 0.18, 0);
  addBoxPart(buckets.stone, 0.62, 0.14, 0.62, m, 0, height - 0.26, 0, 0, 0, 0, 1.1);
  addBoxPart(buckets.roofSlate, 0.86, 0.16, 0.86, m, 0, height + 0.22, 0, 0, 0, 0, 1.2);
  addBoxPart(buckets.roofSlate, 0.34, 0.14, 0.34, m, 0, height + 0.36, 0, 0, 0, 0, 1.0);

  const coreY = baseY + height - 0.02;
  lanternPositions.push({ x: worldX, y: coreY, z: worldZ });
  lanternSpecs.push({ id, x: worldX, y: coreY, z: worldZ, lit, propertyId });
  obstacles.push({ x: worldX, z: worldZ, radius: 0.44 });
}

/**
 * Adds a rustic timber post lantern (for huts, bridges, watchtowers).
 */
function addTimberPostLantern(
  buckets: MaterialPartBuckets,
  lanternPositions: Array<{ x: number; y: number; z: number }>,
  lanternSpecs: LanternSpec[],
  obstacles: CylinderObstacle[],
  worldX: number,
  baseY: number,
  worldZ: number,
  id: string,
  lit: boolean,
  propertyId: string | null,
  postHeight = 2.35
): void {
  const m = makeTransform(worldX, baseY, worldZ);
  // Buried stone footing + timber post + overhanging arm
  addBoxPart(buckets.stone, 0.44, 0.9, 0.44, m, 0, -0.35, 0, 0, 0, 0, 1.0);
  addBoxPart(buckets.timber, 0.16, postHeight, 0.16, m, 0, postHeight * 0.5, 0, 0, 0, 0, 1.2);
  addBoxPart(buckets.timber, 0.64, 0.12, 0.14, m, 0.24, postHeight - 0.12, 0, 0, 0, 0, 1.0);
  addBoxPart(buckets.roofSlate, 0.46, 0.1, 0.46, m, 0.48, postHeight - 0.14, 0, 0, 0, 0, 1.0);

  const coreY = baseY + postHeight - 0.38;
  lanternPositions.push({ x: worldX + 0.48, y: coreY, z: worldZ });
  lanternSpecs.push({ id, x: worldX + 0.48, y: coreY, z: worldZ, lit, propertyId });
  obstacles.push({ x: worldX, z: worldZ, radius: 0.34 });
}

/**
 * Builds a single-story *hanok* house with deep anti-float stone foundation, timber frame,
 * curved overhanging slate roof, and backlit shoji panels.
 */
function addHanokHouse(
  buckets: MaterialPartBuckets,
  obstacles: CylinderObstacle[],
  parentMatrix: THREE.Matrix4,
  w: number,
  d: number,
  wallH: number,
  foundationDepth = 1.6
): void {
  // Deep grounded stone plinth extending underground so corners never float on slopes
  const plinthH = 0.54 + foundationDepth;
  addBoxPart(
    buckets.stone,
    w + 0.72,
    plinthH,
    d + 0.72,
    parentMatrix,
    0,
    0.54 - plinthH * 0.5,
    0,
    0,
    0,
    0,
    1.8
  );
  // Front entry step
  addBoxPart(buckets.stone, 1.75, 0.34, 0.82, parentMatrix, 0, 0.17, d * 0.5 + 0.52, 0, 0, 0, 1.3);

  const baseY = 0.54;
  // Wall core & warm kumiko shoji windows on front/back/sides
  addBoxPart(buckets.timber, w - 0.22, wallH, d - 0.22, parentMatrix, 0, baseY + wallH * 0.5, 0);
  addBoxPart(buckets.emissiveWarm, w * 0.52, wallH * 0.62, 0.08, parentMatrix, 0, baseY + wallH * 0.5, d * 0.5 - 0.04);
  addBoxPart(buckets.emissiveWarm, w * 0.36, wallH * 0.46, 0.08, parentMatrix, 0, baseY + wallH * 0.52, -(d * 0.5 - 0.04));
  addBoxPart(buckets.emissiveWarm, 0.08, wallH * 0.48, d * 0.42, parentMatrix, w * 0.5 - 0.04, baseY + wallH * 0.52, 0);
  addBoxPart(buckets.emissiveWarm, 0.08, wallH * 0.48, d * 0.42, parentMatrix, -(w * 0.5 - 0.04), baseY + wallH * 0.52, 0);

  // Corner timber posts & upper eaves beams
  const px = w * 0.5;
  const pz = d * 0.5;
  addBoxPart(buckets.timber, 0.24, wallH + 0.12, 0.24, parentMatrix, -px, baseY + wallH * 0.5, -pz);
  addBoxPart(buckets.timber, 0.24, wallH + 0.12, 0.24, parentMatrix, px, baseY + wallH * 0.5, -pz);
  addBoxPart(buckets.timber, 0.24, wallH + 0.12, 0.24, parentMatrix, -px, baseY + wallH * 0.5, pz);
  addBoxPart(buckets.timber, 0.24, wallH + 0.12, 0.24, parentMatrix, px, baseY + wallH * 0.5, pz);
  addBoxPart(buckets.timber, w + 0.4, 0.2, 0.22, parentMatrix, 0, baseY + wallH + 0.02, pz);
  addBoxPart(buckets.timber, w + 0.4, 0.2, 0.22, parentMatrix, 0, baseY + wallH + 0.02, -pz);

  addCurvedGableRoof(buckets, parentMatrix, baseY + wallH + 0.08, w, d, 1.42, 1.05);

  const worldPos = new THREE.Vector3(0, 0, 0).applyMatrix4(parentMatrix);
  obstacles.push({ x: worldPos.x, z: worldPos.z, radius: Math.max(w, d) * 0.52 });
}

function addToriiGate(
  buckets: MaterialPartBuckets,
  obstacles: CylinderObstacle[],
  parentMatrix: THREE.Matrix4,
  span = 4.4,
  height = 4.2,
  foundationDepth = 1.4
): void {
  const half = span * 0.5;
  const totalH = height + foundationDepth;
  const centerY = height - totalH * 0.5;
  // Twin pillars anchored deep underground
  addCylinderPart(buckets.timber, 0.22, 0.28, totalH, 8, parentMatrix, -half, centerY, 0);
  addCylinderPart(buckets.timber, 0.22, 0.28, totalH, 8, parentMatrix, half, centerY, 0);
  // Stone pillar plinths
  addBoxPart(buckets.stone, 0.72, 0.85, 0.72, parentMatrix, -half, 0.12, 0, 0, 0, 0, 1.2);
  addBoxPart(buckets.stone, 0.72, 0.85, 0.72, parentMatrix, half, 0.12, 0, 0, 0, 0, 1.2);
  // Nuki lower tie beam & curved kasagi lintel
  addBoxPart(buckets.timber, span + 1.35, 0.24, 0.26, parentMatrix, 0, height - 0.82, 0);
  addBoxPart(buckets.roofSlate, span + 2.2, 0.34, 0.48, parentMatrix, 0, height + 0.04, 0);
  addBoxPart(buckets.timber, 0.32, 0.68, 0.28, parentMatrix, 0, height - 0.42, 0);

  const leftW = new THREE.Vector3(-half, 0, 0).applyMatrix4(parentMatrix);
  const rightW = new THREE.Vector3(half, 0, 0).applyMatrix4(parentMatrix);
  obstacles.push({ x: leftW.x, z: leftW.z, radius: 0.46 });
  obstacles.push({ x: rightW.x, z: rightW.z, radius: 0.46 });
}

function localToWorld(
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
 * Archetype 1: `hamlet_village` (`moonlit_plains`)
 * 2 to 4 varied single-story *hanok* houses around a stone courtyard, central stone well,
 * partial low rustic wall segment, and warm village lanterns.
 */
function buildHamletVillage(
  prop: PropertyPlacementSpec,
  heightfield: TerrainHeightfield,
  buckets: MaterialPartBuckets,
  obstacles: CylinderObstacle[],
  lanternPositions: Array<{ x: number; y: number; z: number }>,
  lanternSpecs: LanternSpec[],
  props: CinematicPropCollectors,
  rng: () => number
): { gateSpec: GateSpec | null; bellSpec: BellSpec | null } {
  const root = makeTransform(prop.centerX, prop.padHeight, prop.centerZ, prop.rotationY);

  // Wet flagstone village courtyard plaza
  addBoxPart(buckets.stone, 8.6, 0.72, 8.2, root, 0, -0.32, 0.4, 0, 0, 0, 2.2);

  // Central village Cyan-ASCII Stone Fountain replacing static well
  const fountainW = localToWorld(prop, 0.0, 0.6);
  props.fountains.push({
    x: fountainW.x,
    y: prop.padHeight + 0.04,
    z: fountainW.z,
    scale: 0.94,
  });
  obstacles.push({ x: fountainW.x, z: fountainW.z, radius: 1.78 });

  // Flat stepping stone path connecting gate -> central plaza courtyard
  for (let s = 0; s < 4; s++) {
    const sz = 4.5 + s * 1.15;
    addBoxPart(buckets.stone, 1.35 + (s % 2) * 0.18, 0.24, 0.72, root, (s % 2 === 0 ? -0.14 : 0.14), -0.06, sz, 0, 0, 0, 1.2);
  }

  // 2 to 4 varied hanok houses arranged organically around the well
  const houseCount = 2 + Math.floor(rng() * 3); // 2, 3, or 4
  const slots: Array<{ x: number; z: number; yaw: number }> = [
    { x: -4.8, z: -4.2, yaw: 0.18 + (rng() - 0.5) * 0.25 },
    { x: 4.9, z: -3.8, yaw: -0.22 + (rng() - 0.5) * 0.25 },
    { x: -5.4, z: 3.6, yaw: Math.PI * 0.5 + (rng() - 0.5) * 0.28 },
    { x: 5.5, z: 3.2, yaw: -Math.PI * 0.5 + (rng() - 0.5) * 0.28 },
  ];

  for (let i = 0; i < houseCount; i++) {
    const slot = slots[i];
    const w = 4.1 + rng() * 1.45;
    const d = 3.5 + rng() * 1.05;
    const wallH = 2.35 + rng() * 0.45;
    const houseMat = root.clone().multiply(makeTransform(slot.x, 0, slot.z, slot.yaw));
    addHanokHouse(buckets, obstacles, houseMat, w, d, wallH, 1.8);
  }

  // Covered Market Stall / Work Canopy along the west courtyard edge (keeps gate & fountain clear)
  const stallMat = root.clone().multiply(makeTransform(-3.6, 0, 0.6, Math.PI * 0.5));
  addBoxPart(buckets.timber, 2.8, 0.82, 0.72, stallMat, 0, 0.42, 0.28, 0, 0, 0, 1.2);
  addBoxPart(buckets.timber, 0.14, 2.25, 0.14, stallMat, -1.28, 1.12, -0.58);
  addBoxPart(buckets.timber, 0.14, 2.25, 0.14, stallMat, 1.28, 1.12, -0.58);
  addBoxPart(buckets.timber, 0.14, 2.02, 0.14, stallMat, -1.28, 1.0, 0.62);
  addBoxPart(buckets.timber, 0.14, 2.02, 0.14, stallMat, 1.28, 1.0, 0.62);
  addBoxPart(buckets.roofSlate, 3.2, 0.16, 1.9, stallMat, 0, 2.22, 0.04, 0, 0.18, 0, 1.3);
  addBoxPart(buckets.timber, 0.52, 0.46, 0.52, stallMat, -0.78, 0.23, -0.25, 0.12);
  addBoxPart(buckets.timber, 0.44, 0.38, 0.44, stallMat, 0.62, 0.19, -0.28, -0.2);
  const stallW = localToWorld(prop, -3.6, 0.6);
  obstacles.push({ x: stallW.x, z: stallW.z, radius: 1.05 });

  // Biome-adapted settlement craft: gardens, savanna shade pergola, coastal fishing rack, or cold windbreak
  if (prop.biome === 'coastal_beach') {
    const rackMat = root.clone().multiply(makeTransform(3.9, 0, 2.8, -0.28));
    addBoxPart(buckets.timber, 0.16, 2.1, 0.16, rackMat, -1.3, 1.05, 0);
    addBoxPart(buckets.timber, 0.16, 2.1, 0.16, rackMat, 1.3, 1.05, 0);
    addBoxPart(buckets.timber, 2.9, 0.12, 0.12, rackMat, 0, 1.92, 0);
    addBoxPart(buckets.timber, 2.7, 0.92, 0.06, rackMat, 0, 1.38, 0);
    addCylinderPart(buckets.timber, 0.12, 0.14, 1.2, 6, rackMat, -1.9, 0.6, 1.2);
    addCylinderPart(buckets.timber, 0.12, 0.14, 1.2, 6, rackMat, 1.9, 0.6, 1.2);
    const rackW = localToWorld(prop, 3.9, 2.8);
    obstacles.push({ x: rackW.x, z: rackW.z, radius: 0.9 });
  } else if (prop.biome === 'savanna') {
    const pergMat = root.clone().multiply(makeTransform(3.8, 0, 2.5, -0.22));
    for (const [px, pz] of [
      [-1.15, -0.95],
      [1.15, -0.95],
      [-1.15, 0.95],
      [1.15, 0.95],
    ]) {
      addBoxPart(buckets.timber, 0.14, 2.35, 0.14, pergMat, px, 1.18, pz);
    }
    for (let b = -2; b <= 2; b++) {
      addBoxPart(buckets.timber, 2.75, 0.1, 0.18, pergMat, 0, 2.38, b * 0.42);
    }
    addCylinderPart(buckets.stone, 0.24, 0.18, 0.62, 7, pergMat, 0.65, 0.31, 0.35);
    addCylinderPart(buckets.stone, 0.2, 0.15, 0.52, 7, pergMat, 0.28, 0.26, 0.48);
    const pergW = localToWorld(prop, 3.8, 2.5);
    obstacles.push({ x: pergW.x, z: pergW.z, radius: 0.85 });
  } else if (prop.biome === 'snowy_highlands') {
    const wbMat = root.clone().multiply(makeTransform(3.9, 0, 2.3, -0.35));
    addBoxPart(buckets.timber, 3.2, 1.85, 0.22, wbMat, 0, 0.92, -0.6);
    addBoxPart(buckets.roofSlate, 3.45, 0.14, 1.45, wbMat, 0, 1.88, -0.1, 0, 0.26, 0);
    for (let k = -2; k <= 2; k++) {
      addCylinderPart(buckets.timber, 0.13, 0.14, 0.95, 6, wbMat, k * 0.34, 0.24, -0.18, 0, Math.PI * 0.5, 0);
    }
    const wbW = localToWorld(prop, 3.9, 2.3);
    obstacles.push({ x: wbW.x, z: wbW.z, radius: 0.95 });
  } else {
    // Terraced vegetable garden beds (horta) for plains & forest villages
    const gardenMat = root.clone().multiply(makeTransform(3.85, 0, 2.6, 0.08));
    for (let row = 0; row < 2; row++) {
      const gz = (row - 0.5) * 1.25;
      addBoxPart(buckets.timber, 2.55, 0.28, 0.92, gardenMat, 0, 0.14, gz);
      addBoxPart(buckets.stone, 2.25, 0.22, 0.64, gardenMat, 0, 0.24, gz, 0, 0, 0, 0.9);
    }
    const gW = localToWorld(prop, 3.85, 2.6);
    obstacles.push({ x: gW.x, z: gW.z, radius: 0.85 });
  }

  // Low rustic front stone & timber wall segments flanking the village entrance
  const frontZ = prop.innerRadius - 1.1;
  const wallHalfLen = 3.6;
  const gateHalf = 1.95;
  addBoxPart(buckets.stone, wallHalfLen, 1.25, 0.55, root, -(gateHalf + wallHalfLen * 0.5), 0.12, frontZ, 0, 0, 0, 1.5);
  addBoxPart(buckets.timber, wallHalfLen + 0.1, 0.16, 0.64, root, -(gateHalf + wallHalfLen * 0.5), 0.78, frontZ);
  addBoxPart(buckets.stone, wallHalfLen, 1.25, 0.55, root, gateHalf + wallHalfLen * 0.5, 0.12, frontZ, 0, 0, 0, 1.5);
  addBoxPart(buckets.timber, wallHalfLen + 0.1, 0.16, 0.64, root, gateHalf + wallHalfLen * 0.5, 0.78, frontZ);

  // Wooden gate posts + interactive double gate
  addBoxPart(buckets.timber, 0.32, 3.0, 0.32, root, -gateHalf, 1.25, frontZ);
  addBoxPart(buckets.timber, 0.32, 3.0, 0.32, root, gateHalf, 1.25, frontZ);
  addBoxPart(buckets.roofSlate, gateHalf * 2 + 1.1, 0.22, 0.92, root, 0, 2.86, frontZ);
  const gLeft = localToWorld(prop, -gateHalf, frontZ);
  const gRight = localToWorld(prop, gateHalf, frontZ);
  obstacles.push({ x: gLeft.x, z: gLeft.z, radius: 0.42 });
  obstacles.push({ x: gRight.x, z: gRight.z, radius: 0.42 });

  const gateWorld = localToWorld(prop, 0, frontZ);
  const gateSpec: GateSpec = {
    id: `${prop.id}_gate`,
    x: gateWorld.x,
    y: heightfield.getHeight(gateWorld.x, gateWorld.z),
    z: gateWorld.z,
    rotationY: prop.rotationY,
    width: gateHalf * 2 - 0.18,
    propertyId: prop.id,
    propertyName: prop.name,
  };

  // Village lanterns: flanking entrance + courtyard well lantern
  const lanternCoords: Array<[number, number, boolean]> = [
    [-gateHalf - 0.8, frontZ + 0.9, true],
    [gateHalf + 0.8, frontZ + 0.9, true],
    [-1.8, 1.9, rng() < 0.75],
    [2.1, -1.6, true],
  ];
  for (let i = 0; i < lanternCoords.length; i++) {
    const [lx, lz, lit] = lanternCoords[i];
    const wPos = localToWorld(prop, lx, lz);
    const ly = heightfield.getHeight(wPos.x, wPos.z);
    if (i < 2) {
      addStoneLantern(
        buckets,
        lanternPositions,
        lanternSpecs,
        obstacles,
        wPos.x,
        ly,
        wPos.z,
        `${prop.id}_lantern_${i}`,
        lit,
        prop.id,
        1.9
      );
    } else {
      addTimberPostLantern(
        buckets,
        lanternPositions,
        lanternSpecs,
        obstacles,
        wPos.x,
        ly,
        wPos.z,
        `${prop.id}_lantern_${i}`,
        lit,
        prop.id,
        2.25
      );
    }
  }

  // Entrance Iron Braziers + Crimson Runic Banners framing the village gate
  for (const side of [-1, 1]) {
    const brazW = localToWorld(prop, side * (gateHalf + 1.55), frontZ - 1.2);
    props.braziers.push({
      x: brazW.x,
      y: heightfield.getHeight(brazW.x, brazW.z),
      z: brazW.z,
      scale: 0.95,
    });
    obstacles.push({ x: brazW.x, z: brazW.z, radius: 0.62 });

    const banW = localToWorld(prop, side * (gateHalf + 0.55), frontZ + 0.35);
    props.banners.push({
      x: banW.x,
      y: heightfield.getHeight(banW.x, banW.z),
      z: banW.z,
      yaw: prop.rotationY,
      scale: 0.92,
    });
  }

  return { gateSpec, bellSpec: null };
}

/**
 * Archetype 2: `grand_pagoda_shrine` (`highland_cliffs`, rare epic landmark ~15%)
 * 2-story monumental pagoda, grand 6-step staircase, ceremonial Torii entrance, cyan fountain, braziers, crimson banners, and swinging bronze bell.
 */
function buildGrandPagodaShrine(
  prop: PropertyPlacementSpec,
  heightfield: TerrainHeightfield,
  buckets: MaterialPartBuckets,
  obstacles: CylinderObstacle[],
  lanternPositions: Array<{ x: number; y: number; z: number }>,
  lanternSpecs: LanternSpec[],
  props: CinematicPropCollectors,
  rng: () => number
): { gateSpec: GateSpec | null; bellSpec: BellSpec | null } {
  const root = makeTransform(prop.centerX, prop.padHeight, prop.centerZ, prop.rotationY);

  // Monumental tiered wet flagstone terrace extending 2.4m underground
  addBoxPart(buckets.stone, 12.0, 3.1, 11.4, root, 0, -0.95, -1.2, 0, 0, 0, 2.0);
  addBoxPart(buckets.stone, 9.2, 1.4, 8.6, root, 0, 0.55, -1.6, 0, 0, 0, 1.8);

  // Wide monumental 6-step stone staircase ascending from south approach to upper terrace
  for (let s = 0; s < 6; s++) {
    const stepY = 0.12 + s * 0.21;
    const stepZ = 5.95 - s * 0.60;
    const stepW = 4.4 - s * 0.14;
    addBoxPart(buckets.stone, stepW, 0.52, 0.72, root, 0, stepY - 0.12, stepZ, 0, 0, 0, 1.35);
  }
  // Monumental beveled stone stair cheek walls & capping pedestals
  addBoxPart(buckets.stone, 0.48, 1.55, 4.2, root, -2.35, 0.66, 4.35, 0, -0.30, 0, 1.35);
  addBoxPart(buckets.stone, 0.48, 1.55, 4.2, root, 2.35, 0.66, 4.35, 0, -0.30, 0, 1.35);

  // 2-story Pagoda centered on upper terrace
  const pagodaMat = root.clone().multiply(makeTransform(0, 1.25, -1.8));
  const w1 = 6.2;
  const d1 = 6.0;
  const h1 = 3.15;
  addBoxPart(buckets.timber, w1 - 0.3, h1, d1 - 0.3, pagodaMat, 0, h1 * 0.5, 0);
  addBoxPart(buckets.emissiveWarm, w1 * 0.48, h1 * 0.62, 0.09, pagodaMat, 0, h1 * 0.5, d1 * 0.5 - 0.08);
  addBoxPart(buckets.emissiveWarm, w1 * 0.42, h1 * 0.52, 0.09, pagodaMat, 0, h1 * 0.5, -(d1 * 0.5 - 0.08));
  addBoxPart(buckets.emissiveWarm, 0.09, h1 * 0.54, d1 * 0.46, pagodaMat, w1 * 0.5 - 0.08, h1 * 0.5, 0);
  addBoxPart(buckets.emissiveWarm, 0.09, h1 * 0.54, d1 * 0.46, pagodaMat, -(w1 * 0.5 - 0.08), h1 * 0.5, 0);

  // Lower colonnade pillars
  const colPositions: Array<[number, number]> = [
    [-w1 * 0.5, -d1 * 0.5],
    [w1 * 0.5, -d1 * 0.5],
    [-w1 * 0.5, d1 * 0.5],
    [w1 * 0.5, d1 * 0.5],
  ];
  for (let i = 0; i < colPositions.length; i++) {
    addBoxPart(buckets.timber, 0.28, h1 + 0.16, 0.28, pagodaMat, colPositions[i][0], h1 * 0.5, colPositions[i][1]);
  }
  addPagodaTierRoof(buckets, pagodaMat, h1 + 0.06, w1, d1, 1.38, 1.45);

  // Second story core & curved upper roof + bronze spire finial
  const w2 = 4.2;
  const d2 = 4.0;
  const h2 = 2.45;
  const y2 = h1 + 1.1;
  addBoxPart(buckets.timber, w2 - 0.2, h2, d2 - 0.2, pagodaMat, 0, y2 + h2 * 0.5, 0);
  addBoxPart(buckets.emissiveWarm, w2 * 0.52, h2 * 0.54, 0.08, pagodaMat, 0, y2 + h2 * 0.5, d2 * 0.5 - 0.06);
  addBoxPart(buckets.emissiveWarm, w2 * 0.44, h2 * 0.48, 0.08, pagodaMat, 0, y2 + h2 * 0.5, -(d2 * 0.5 - 0.06));
  addBoxPart(buckets.emissiveWarm, 0.08, h2 * 0.48, d2 * 0.48, pagodaMat, w2 * 0.5 - 0.06, y2 + h2 * 0.5, 0);
  addBoxPart(buckets.emissiveWarm, 0.08, h2 * 0.48, d2 * 0.48, pagodaMat, -(w2 * 0.5 - 0.06), y2 + h2 * 0.5, 0);
  addPagodaTierRoof(buckets, pagodaMat, y2 + h2 + 0.04, w2, d2, 1.35, 1.25);
  addCylinderPart(buckets.roofSlate, 0.05, 0.18, 1.75, 6, pagodaMat, 0, y2 + h2 + 2.15, 0);

  const pagodaWorld = localToWorld(prop, 0, -1.8);
  obstacles.push({ x: pagodaWorld.x, z: pagodaWorld.z, radius: 3.7 });

  // Ceremonial Torii gate framing the grand approach
  const toriiZ = prop.innerRadius - 1.2;
  const toriiMat = root.clone().multiply(makeTransform(0, 0, toriiZ));
  addToriiGate(buckets, obstacles, toriiMat, 4.8, 4.5, 1.6);

  // Interactive Timber Belfry & Swinging Bronze Shrine Bell on the east side of the courtyard
  const bellSide = rng() < 0.5 ? 1 : -1;
  const bellLocalX = bellSide * 5.2;
  const bellLocalZ = 3.2;
  const belfryMat = root.clone().multiply(makeTransform(bellLocalX, 0, bellLocalZ));
  addBoxPart(buckets.stone, 2.5, 1.6, 2.5, belfryMat, 0, -0.55, 0, 0, 0, 0, 1.4);
  addBoxPart(buckets.timber, 0.2, 3.1, 0.2, belfryMat, -0.88, 1.7, -0.88);
  addBoxPart(buckets.timber, 0.2, 3.1, 0.2, belfryMat, 0.88, 1.7, -0.88);
  addBoxPart(buckets.timber, 0.2, 3.1, 0.2, belfryMat, -0.88, 1.7, 0.88);
  addBoxPart(buckets.timber, 0.2, 3.1, 0.2, belfryMat, 0.88, 1.7, 0.88);
  addBoxPart(buckets.timber, 2.1, 0.2, 0.2, belfryMat, 0, 3.08, 0);
  addCurvedGableRoof(buckets, belfryMat, 3.22, 2.4, 2.4, 0.78, 0.5);

  const bellWorld = localToWorld(prop, bellLocalX, bellLocalZ);
  const bellSpec: BellSpec = {
    id: `${prop.id}_bell`,
    x: bellWorld.x,
    y: prop.padHeight + 2.95,
    z: bellWorld.z,
    propertyId: prop.id,
    propertyName: prop.name,
  };
  obstacles.push({ x: bellWorld.x, z: bellWorld.z, radius: 1.15 });

  // Flanking stone lanterns along approach & terrace
  const lanternCoords: Array<[number, number, boolean]> = [
    [-3.1, toriiZ + 1.1, true],
    [3.1, toriiZ + 1.1, true],
    [-3.4, 3.8, true],
    [3.4, 3.8, rng() < 0.7],
  ];
  for (let i = 0; i < lanternCoords.length; i++) {
    const [lx, lz, lit] = lanternCoords[i];
    const wPos = localToWorld(prop, lx, lz);
    addStoneLantern(
      buckets,
      lanternPositions,
      lanternSpecs,
      obstacles,
      wPos.x,
      heightfield.getHeight(wPos.x, wPos.z),
      wPos.z,
      `${prop.id}_lantern_${i}`,
      lit,
      prop.id,
      2.15
    );
  }

  // Courtyard Cyan-ASCII Fountain opposite the belfry + flanking Braziers & Crimson Runic Banners
  const fountainW = localToWorld(prop, -bellSide * 5.2, 3.4);
  props.fountains.push({
    x: fountainW.x,
    y: heightfield.getHeight(fountainW.x, fountainW.z),
    z: fountainW.z,
    scale: 1.0,
  });
  obstacles.push({ x: fountainW.x, z: fountainW.z, radius: 1.85 });

  for (const side of [-1, 1]) {
    const stairBraz = localToWorld(prop, side * 2.85, 6.45);
    props.braziers.push({
      x: stairBraz.x,
      y: heightfield.getHeight(stairBraz.x, stairBraz.z),
      z: stairBraz.z,
      scale: 1.05,
    });
    obstacles.push({ x: stairBraz.x, z: stairBraz.z, radius: 0.64 });

    const toriiBanner = localToWorld(prop, side * 3.15, toriiZ - 0.35);
    props.banners.push({
      x: toriiBanner.x,
      y: heightfield.getHeight(toriiBanner.x, toriiBanner.z),
      z: toriiBanner.z,
      yaw: prop.rotationY,
      scale: 1.04,
    });

    const terraceBanner = localToWorld(prop, side * 4.15, 2.55);
    props.banners.push({
      x: terraceBanner.x,
      y: prop.padHeight + 0.62,
      z: terraceBanner.z,
      yaw: prop.rotationY,
      scale: 0.96,
    });
  }

  // Ceremonial stone incense offering table flanking the lower stair courtyard
  const tableMat = root.clone().multiply(makeTransform(3.25, 0, 4.9, -0.15));
  addBoxPart(buckets.stone, 1.65, 0.72, 0.72, tableMat, 0, 0.36, 0, 0, 0, 0, 1.2);
  addBoxPart(buckets.stone, 1.85, 0.14, 0.88, tableMat, 0, 0.76, 0, 0, 0, 0, 1.2);
  addBoxPart(buckets.emissiveWarm, 0.22, 0.16, 0.22, tableMat, 0, 0.9, 0);
  const tableW = localToWorld(prop, 3.25, 4.9);
  obstacles.push({ x: tableW.x, z: tableW.z, radius: 0.78 });

  return { gateSpec: null, bellSpec };
}

/**
 * Archetype 3: `forest_hermit_hut` (`shadow_forest`)
 * Small wooden hermit cabin nestled among trees, low stone campfire/brazier, stacked woodpile, and 1 Hermit.
 */
function buildForestHermitHut(
  prop: PropertyPlacementSpec,
  heightfield: TerrainHeightfield,
  buckets: MaterialPartBuckets,
  obstacles: CylinderObstacle[],
  lanternPositions: Array<{ x: number; y: number; z: number }>,
  lanternSpecs: LanternSpec[],
  rng: () => number
): { gateSpec: GateSpec | null; bellSpec: BellSpec | null } {
  const root = makeTransform(prop.centerX, prop.padHeight, prop.centerZ, prop.rotationY);

  // Compact rustic cabin tucked back slightly to leave room for campfire clearing
  const hutW = 4.1 + rng() * 0.7;
  const hutD = 3.5 + rng() * 0.6;
  const hutMat = root.clone().multiply(makeTransform(0, 0, -1.6, (rng() - 0.5) * 0.16));
  addHanokHouse(buckets, obstacles, hutMat, hutW, hutD, 2.35, 1.9);

  // Small front timber porch deck & lean-to awning posts
  addBoxPart(buckets.timber, hutW + 0.2, 0.22, 1.45, hutMat, 0, 0.42, hutD * 0.5 + 0.68);
  addBoxPart(buckets.stone, 0.36, 1.4, 0.36, hutMat, -hutW * 0.45, -0.28, hutD * 0.5 + 1.22);
  addBoxPart(buckets.stone, 0.36, 1.4, 0.36, hutMat, hutW * 0.45, -0.28, hutD * 0.5 + 1.22);
  addBoxPart(buckets.timber, 0.16, 2.15, 0.16, hutMat, -hutW * 0.45, 1.52, hutD * 0.5 + 1.22);
  addBoxPart(buckets.timber, 0.16, 2.15, 0.16, hutMat, hutW * 0.45, 1.52, hutD * 0.5 + 1.22);

  // Low stone campfire / brazier ring in front clearing
  const fireX = (rng() < 0.5 ? -1 : 1) * 1.1;
  const fireZ = 2.8;
  const fireMat = root.clone().multiply(makeTransform(fireX, 0, fireZ));
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    addBoxPart(buckets.stone, 0.42, 0.52, 0.36, fireMat, Math.cos(a) * 0.68, 0.12, Math.sin(a) * 0.68, a, 0, 0, 0.9);
  }
  // Crossed charred logs + warm ember core
  addBoxPart(buckets.timber, 0.85, 0.14, 0.16, fireMat, 0, 0.18, 0, 0.45, 0, 0.18);
  addBoxPart(buckets.timber, 0.85, 0.14, 0.16, fireMat, 0, 0.20, 0, -0.62, 0, -0.15);
  addBoxPart(buckets.emissiveWarm, 0.48, 0.24, 0.48, fireMat, 0, 0.26, 0, 0.3);

  const fireWorld = localToWorld(prop, fireX, fireZ);
  const fireY = heightfield.getHeight(fireWorld.x, fireWorld.z) + 0.45;
  lanternPositions.push({ x: fireWorld.x, y: fireY, z: fireWorld.z });
  lanternSpecs.push({
    id: `${prop.id}_campfire`,
    x: fireWorld.x,
    y: fireY,
    z: fireWorld.z,
    lit: true,
    propertyId: prop.id,
  });
  obstacles.push({ x: fireWorld.x, z: fireWorld.z, radius: 0.9 });

  // Stacked firewood pile + rustic log bench beside cabin
  const pileSide = -Math.sign(fireX || 1);
  const pileMat = root.clone().multiply(makeTransform(pileSide * 3.1, 0, 0.2, (rng() - 0.5) * 0.35));
  addBoxPart(buckets.timber, 0.14, 1.15, 0.14, pileMat, -0.85, 0.52, 0);
  addBoxPart(buckets.timber, 0.14, 1.15, 0.14, pileMat, 0.85, 0.52, 0);
  for (let row = 0; row < 3; row++) {
    const count = 4 - row;
    for (let k = 0; k < count; k++) {
      const ox = (k - (count - 1) * 0.5) * 0.36;
      addCylinderPart(buckets.timber, 0.14, 0.15, 0.92, 6, pileMat, ox, 0.18 + row * 0.26, 0, 0, Math.PI * 0.5, 0);
    }
  }
  const pileW = localToWorld(prop, pileSide * 3.1, 0.2);
  obstacles.push({ x: pileW.x, z: pileW.z, radius: 0.95 });

  // Rustic wooden bench facing the campfire
  const benchMat = root.clone().multiply(makeTransform(fireX + pileSide * 1.9, 0, fireZ + 0.6, pileSide * 0.4));
  addBoxPart(buckets.timber, 1.65, 0.14, 0.42, benchMat, 0, 0.48, 0);
  addBoxPart(buckets.timber, 0.2, 0.5, 0.36, benchMat, -0.62, 0.22, 0);
  addBoxPart(buckets.timber, 0.2, 0.5, 0.36, benchMat, 0.62, 0.22, 0);

  // Single hanging trail post lantern welcoming travelers
  const lanternW = localToWorld(prop, -fireX * 1.4, 4.6);
  addTimberPostLantern(
    buckets,
    lanternPositions,
    lanternSpecs,
    obstacles,
    lanternW.x,
    heightfield.getHeight(lanternW.x, lanternW.z),
    lanternW.z,
    `${prop.id}_lantern_0`,
    true,
    prop.id,
    2.2
  );

  // Small herb garden bed beside the hermit's cabin
  const herbMat = root.clone().multiply(makeTransform(-3.1, 0, 1.4, 0.24));
  addBoxPart(buckets.timber, 1.85, 0.24, 0.88, herbMat, 0, 0.12, 0);
  addBoxPart(buckets.stone, 1.6, 0.18, 0.64, herbMat, 0, 0.2, 0, 0, 0, 0, 0.8);

  return { gateSpec: null, bellSpec: null };
}

/**
 * Archetype 4: `ancient_ruins` (`shadow_forest` / `highland_cliffs`)
 * Broken stone pillars, fallen tilted Torii arch, mossy slabs, unlit interactive altar lanterns,
 * and zero NPCs (haunted by a patrolling Spirit Fox!).
 */
function buildAncientRuins(
  prop: PropertyPlacementSpec,
  heightfield: TerrainHeightfield,
  buckets: MaterialPartBuckets,
  obstacles: CylinderObstacle[],
  lanternPositions: Array<{ x: number; y: number; z: number }>,
  lanternSpecs: LanternSpec[],
  props: CinematicPropCollectors,
  rng: () => number
): { gateSpec: GateSpec | null; bellSpec: BellSpec | null } {
  const root = makeTransform(prop.centerX, prop.padHeight, prop.centerZ, prop.rotationY);

  // Scattered mossy weathered paving slabs (slightly uneven heights & gentle tilts, deep footings)
  const slabSpecs: Array<[number, number, number, number, number]> = [
    [0, 0, 4.8, 4.6, 0.0],
    [-3.6, -2.4, 3.2, 2.8, 0.14],
    [3.5, -2.1, 2.9, 3.1, -0.18],
    [-2.8, 3.4, 3.0, 2.5, -0.12],
    [2.9, 3.2, 2.8, 2.6, 0.22],
  ];
  for (let i = 0; i < slabSpecs.length; i++) {
    const [sx, sz, sw, sd, srot] = slabSpecs[i];
    addBoxPart(
      buckets.stone,
      sw,
      1.35,
      sd,
      root,
      sx,
      -0.55 + (i % 3) * 0.04,
      sz,
      srot,
      (rng() - 0.5) * 0.04,
      (rng() - 0.5) * 0.04,
      1.8
    );
  }

  // Central ancient unlit stone altar pedestal
  addBoxPart(buckets.stone, 2.3, 1.5, 1.75, root, 0, 0.25, -0.6, 0, 0, 0, 1.4);
  addBoxPart(buckets.stone, 2.6, 0.24, 2.05, root, 0, 1.08, -0.6, 0, 0, 0, 1.3);
  addBoxPart(buckets.stone, 0.9, 0.55, 0.72, root, 0, 1.44, -0.8, 0.08, 0, 0, 1.0);
  const altarW = localToWorld(prop, 0, -0.6);
  obstacles.push({ x: altarW.x, z: altarW.z, radius: 1.45 });

  // 5 broken stone pillars arranged in a weathered colonnade ring
  const pillarCoords: Array<[number, number, number]> = [
    [-4.2, -3.6, 3.4 + rng() * 1.1],
    [4.2, -3.4, 2.1 + rng() * 1.4],
    [-4.8, 1.8, 1.6 + rng() * 1.2],
    [4.6, 2.2, 3.1 + rng() * 1.0],
    [0.2, -4.8, 2.6 + rng() * 1.1],
  ];
  for (let i = 0; i < pillarCoords.length; i++) {
    const [px, pz, ph] = pillarCoords[i];
    const tiltX = (rng() - 0.5) * 0.09;
    const tiltZ = (rng() - 0.5) * 0.09;
    // Deep foundation + fractured cylinder column
    addBoxPart(buckets.stone, 1.05, 1.3, 1.05, root, px, -0.35, pz, 0, 0, 0, 1.2);
    addCylinderPart(buckets.stone, 0.34, 0.42, ph, 7, root, px, ph * 0.5 + 0.1, pz, 0, tiltX, tiltZ);
    const pw = localToWorld(prop, px, pz);
    obstacles.push({ x: pw.x, z: pw.z, radius: 0.62 });
  }

  // Fallen pillar drum resting on the mossy courtyard
  addCylinderPart(buckets.stone, 0.36, 0.39, 2.35, 7, root, -2.1, 0.38, -2.2, 0.68, Math.PI * 0.5, 0.06);

  // Fallen / tilted Torii arch framing the ruin entrance (iconic visual silhouette!)
  const toriiZ = 5.0;
  const toriiMat = root.clone().multiply(makeTransform(0, 0, toriiZ, (rng() - 0.5) * 0.22));
  // Left pillar intact & tilted; right pillar snapped short
  addBoxPart(buckets.stone, 0.85, 1.2, 0.85, toriiMat, -2.2, -0.25, 0, 0, 0, 0, 1.2);
  addCylinderPart(buckets.stone, 0.24, 0.31, 3.85, 8, toriiMat, -2.1, 1.85, 0, 0, 0.06, -0.14);
  addBoxPart(buckets.stone, 0.85, 1.2, 0.85, toriiMat, 2.2, -0.25, 0, 0, 0, 0, 1.2);
  addCylinderPart(buckets.stone, 0.26, 0.31, 1.35, 8, toriiMat, 2.2, 0.65, 0, 0, -0.05, 0.12);
  // Heavy stone kasagi crossbeam resting diagonally from left pillar top down onto the right stump!
  addBoxPart(buckets.roofSlate, 6.2, 0.42, 0.56, toriiMat, 0.35, 2.25, 0.18, 0.08, 0.06, -0.44, 1.5);
  const tLeft = localToWorld(prop, -2.2, toriiZ);
  const tRight = localToWorld(prop, 2.2, toriiZ);
  obstacles.push({ x: tLeft.x, z: tLeft.z, radius: 0.55 });
  obstacles.push({ x: tRight.x, z: tRight.z, radius: 0.55 });

  // 2 unlit interactive altar lanterns (player can rekindle them with [F]!)
  const altarLanternOffsets: Array<[number, number]> = [
    [-1.9, 0.5],
    [1.9, 0.5],
  ];
  for (let i = 0; i < altarLanternOffsets.length; i++) {
    const [lx, lz] = altarLanternOffsets[i];
    const wPos = localToWorld(prop, lx, lz);
    addStoneLantern(
      buckets,
      lanternPositions,
      lanternSpecs,
      obstacles,
      wPos.x,
      heightfield.getHeight(wPos.x, wPos.z),
      wPos.z,
      `${prop.id}_altar_lantern_${i}`,
      false,
      prop.id,
      1.75
    );
  }

  // Flickering ancient iron braziers + weathered crimson banners flanking the ruin sanctum
  for (const side of [-1, 1]) {
    const ruinBraz = localToWorld(prop, side * 2.85, 2.2);
    props.braziers.push({
      x: ruinBraz.x,
      y: heightfield.getHeight(ruinBraz.x, ruinBraz.z),
      z: ruinBraz.z,
      scale: 0.94,
    });
    obstacles.push({ x: ruinBraz.x, z: ruinBraz.z, radius: 0.62 });
  }
  const ruinBanner = localToWorld(prop, -2.9, toriiZ - 0.5);
  props.banners.push({
    x: ruinBanner.x,
    y: heightfield.getHeight(ruinBanner.x, ruinBanner.z),
    z: ruinBanner.z,
    yaw: prop.rotationY + 0.18,
    scale: 0.92,
  });

  return { gateSpec: null, bellSpec: null };
}

/**
 * Archetype 5: `watchtower_outpost` (`highland_cliffs` / plains border)
 * Tall dark timber watchtower (~9.2m) with elevated lookout deck, hanging top beacon lantern,
 * supply crates, barricade rails, crimson garrison banners, braziers, and 1 patrolling Guardian.
 */
function buildWatchtowerOutpost(
  prop: PropertyPlacementSpec,
  heightfield: TerrainHeightfield,
  buckets: MaterialPartBuckets,
  obstacles: CylinderObstacle[],
  lanternPositions: Array<{ x: number; y: number; z: number }>,
  lanternSpecs: LanternSpec[],
  props: CinematicPropCollectors,
  rng: () => number
): { gateSpec: GateSpec | null; bellSpec: BellSpec | null } {
  const root = makeTransform(prop.centerX, prop.padHeight, prop.centerZ, prop.rotationY);

  // Heavy battered stone foundation extending 2.4m below grade (ideal for cliff overlooks!)
  addBoxPart(buckets.stone, 4.8, 3.3, 4.8, root, 0, -0.75, -0.8, 0, 0, 0, 1.8);
  addBoxPart(buckets.stone, 4.0, 1.3, 4.0, root, 0, 1.05, -0.8, 0, 0, 0, 1.6);

  const towerMat = root.clone().multiply(makeTransform(0, 1.6, -0.8));
  const half = 1.48;
  const deckY = 4.1;
  const roofBaseY = 6.55;

  // 4 tall corner timber stilts rising from stone base to roof eaves
  const corners: Array<[number, number]> = [
    [-half, -half],
    [half, -half],
    [-half, half],
    [half, half],
  ];
  for (let i = 0; i < corners.length; i++) {
    const [cx, cz] = corners[i];
    addBoxPart(buckets.timber, 0.28, roofBaseY + 0.35, 0.28, towerMat, cx, roofBaseY * 0.5, cz);
  }

  // Horizontal structural girts + diagonal X-bracing on all 4 sides
  for (const gy of [1.9, deckY - 0.14]) {
    addBoxPart(buckets.timber, half * 2 + 0.3, 0.2, 0.2, towerMat, 0, gy, half);
    addBoxPart(buckets.timber, half * 2 + 0.3, 0.2, 0.2, towerMat, 0, gy, -half);
    addBoxPart(buckets.timber, 0.2, 0.2, half * 2 + 0.3, towerMat, half, gy, 0);
    addBoxPart(buckets.timber, 0.2, 0.2, half * 2 + 0.3, towerMat, -half, gy, 0);
  }
  const diagLen = Math.hypot(half * 2, deckY - 0.4);
  const diagAngle = Math.atan2(half * 2, deckY - 0.4);
  addBoxPart(buckets.timber, 0.14, diagLen, 0.14, towerMat, 0, deckY * 0.5, half, 0, 0, diagAngle);
  addBoxPart(buckets.timber, 0.14, diagLen, 0.14, towerMat, 0, deckY * 0.5, half, 0, 0, -diagAngle);
  addBoxPart(buckets.timber, 0.14, diagLen, 0.14, towerMat, 0, deckY * 0.5, -half, 0, 0, diagAngle);
  addBoxPart(buckets.timber, 0.14, diagLen, 0.14, towerMat, 0, deckY * 0.5, -half, 0, 0, -diagAngle);
  addBoxPart(buckets.timber, 0.14, diagLen, 0.14, towerMat, half, deckY * 0.5, 0, 0, diagAngle, 0);
  addBoxPart(buckets.timber, 0.14, diagLen, 0.14, towerMat, -half, deckY * 0.5, 0, 0, -diagAngle, 0);

  // Elevated lookout timber deck + cantilevered parapet railings + warm watch beacon room
  addBoxPart(buckets.timber, 4.35, 0.24, 4.35, towerMat, 0, deckY, 0);
  const railH = 1.05;
  addBoxPart(buckets.timber, 4.35, 0.16, 0.16, towerMat, 0, deckY + railH, 2.08);
  addBoxPart(buckets.timber, 4.35, 0.16, 0.16, towerMat, 0, deckY + railH, -2.08);
  addBoxPart(buckets.timber, 0.16, 0.16, 4.35, towerMat, 2.08, deckY + railH, 0);
  addBoxPart(buckets.timber, 0.16, 0.16, 4.35, towerMat, -2.08, deckY + railH, 0);
  // Warm signal glow box at lookout center
  addBoxPart(buckets.emissiveWarm, 1.25, 1.15, 1.25, towerMat, 0, deckY + 1.1, 0);

  // Steep 4-sided curved watch roof capping the tower
  addPagodaTierRoof(buckets, towerMat, roofBaseY, 3.6, 3.6, 1.55, 1.05);

  // Hanging signal lantern suspended off a projecting top beam at y = padHeight + 7.25m
  addBoxPart(buckets.timber, 0.16, 0.16, 1.65, towerMat, 0, roofBaseY - 0.15, 2.3);
  const topBeaconWorld = localToWorld(prop, 0, 2.15);
  const topBeaconY = prop.padHeight + 1.6 + roofBaseY - 0.65;
  lanternPositions.push({ x: topBeaconWorld.x, y: topBeaconY, z: topBeaconWorld.z });
  lanternSpecs.push({
    id: `${prop.id}_top_beacon`,
    x: topBeaconWorld.x,
    y: topBeaconY,
    z: topBeaconWorld.z,
    lit: true,
    propertyId: prop.id,
  });

  const towerW = localToWorld(prop, 0, -0.8);
  obstacles.push({ x: towerW.x, z: towerW.z, radius: 2.65 });

  // Ground supply crates & short timber barricade rails
  const crateSide = rng() < 0.5 ? -1 : 1;
  const crateMat = root.clone().multiply(makeTransform(crateSide * 3.3, 0, 1.8, (rng() - 0.5) * 0.4));
  addBoxPart(buckets.timber, 0.95, 0.85, 0.95, crateMat, 0, 0.42, 0);
  addBoxPart(buckets.timber, 0.72, 0.65, 0.72, crateMat, 0.85, 0.32, 0.22, 0.35);
  addBoxPart(buckets.timber, 0.64, 0.58, 0.64, crateMat, 0.15, 1.12, 0.06, -0.25);
  const crateW = localToWorld(prop, crateSide * 3.3, 1.8);
  obstacles.push({ x: crateW.x, z: crateW.z, radius: 1.05 });

  // Short rustic guard barricade + flanking post lanterns
  addBoxPart(buckets.timber, 3.2, 0.16, 0.16, root, -crateSide * 3.4, 0.95, 3.8, 0.12);
  addBoxPart(buckets.timber, 0.18, 1.45, 0.18, root, -crateSide * 4.8, 0.55, 3.6);
  addBoxPart(buckets.timber, 0.18, 1.45, 0.18, root, -crateSide * 2.0, 0.55, 4.0);

  const l1 = localToWorld(prop, -2.4, 4.4);
  const l2 = localToWorld(prop, 2.4, 4.4);
  addTimberPostLantern(
    buckets,
    lanternPositions,
    lanternSpecs,
    obstacles,
    l1.x,
    heightfield.getHeight(l1.x, l1.z),
    l1.z,
    `${prop.id}_lantern_0`,
    true,
    prop.id,
    2.3
  );
  addTimberPostLantern(
    buckets,
    lanternPositions,
    lanternSpecs,
    obstacles,
    l2.x,
    heightfield.getHeight(l2.x, l2.z),
    l2.z,
    `${prop.id}_lantern_1`,
    rng() < 0.7,
    prop.id,
    2.3
  );

  // Garrison Iron Braziers & Crimson Runic Banners at watchtower approach
  for (const side of [-1, 1]) {
    const wtBraz = localToWorld(prop, side * 3.1, 3.2);
    props.braziers.push({
      x: wtBraz.x,
      y: heightfield.getHeight(wtBraz.x, wtBraz.z),
      z: wtBraz.z,
      scale: 0.95,
    });
    obstacles.push({ x: wtBraz.x, z: wtBraz.z, radius: 0.62 });

    const wtBan = localToWorld(prop, side * 2.25, 2.25);
    props.banners.push({
      x: wtBan.x,
      y: heightfield.getHeight(wtBan.x, wtBan.z),
      z: wtBan.z,
      yaw: prop.rotationY,
      scale: 0.98,
    });
  }

  // Garrison supply crates tucked beside the watchtower plinth
  const garrisonCrateMat = root.clone().multiply(makeTransform(-3.1, 0, -0.6, 0.3));
  addBoxPart(buckets.timber, 0.74, 0.62, 0.74, garrisonCrateMat, 0, 0.31, 0);
  addBoxPart(buckets.timber, 0.58, 0.48, 0.58, garrisonCrateMat, 0.72, 0.24, 0.24, -0.25);
  const garrisonCrateW = localToWorld(prop, -3.1, -0.6);
  obstacles.push({ x: garrisonCrateW.x, z: garrisonCrateW.z, radius: 0.68 });

  return { gateSpec: null, bellSpec: null };
}

/**
 * Archetype 6: `river_crossing` (`misty_wetlands` / over shallow rivers)
 * Arched wooden bridge spanning the river, bankside stone lanterns, and small lakeside tea hut / pier.
 */
function buildRiverCrossing(
  prop: PropertyPlacementSpec,
  heightfield: TerrainHeightfield,
  buckets: MaterialPartBuckets,
  obstacles: CylinderObstacle[],
  lanternPositions: Array<{ x: number; y: number; z: number }>,
  lanternSpecs: LanternSpec[],
  rng: () => number
): { gateSpec: GateSpec | null; bellSpec: BellSpec | null } {
  // Anchor bridge arch relative to waterLevel so river flows visibly underneath!
  const waterBaseY = OPEN_WORLD_WATER_LEVEL + 0.14;
  const root = makeTransform(prop.centerX, waterBaseY, prop.centerZ, prop.rotationY);

  const spanLength = 12.2 + rng() * 1.4;
  const bridgeWidth = 2.75;
  const archCrown = 0.92;
  const segCount = 7;

  // Deep stone bridge abutments anchoring both ends into the riverbanks (-2.2m down)
  addBoxPart(buckets.stone, bridgeWidth + 0.9, 2.6, 1.75, root, 0, -1.12, -spanLength * 0.5 - 0.55, 0, 0, 0, 1.5);
  addBoxPart(buckets.stone, bridgeWidth + 0.9, 2.6, 1.75, root, 0, -1.12, spanLength * 0.5 + 0.55, 0, 0, 0, 1.5);

  // Segmented arched timber deck + side handrail posts + sweeping arch rails
  for (let i = 0; i < segCount; i++) {
    const t0 = i / segCount;
    const t1 = (i + 1) / segCount;
    const tm = (t0 + t1) * 0.5;
    const z0 = (t0 - 0.5) * spanLength;
    const z1 = (t1 - 0.5) * spanLength;
    const zm = (tm - 0.5) * spanLength;
    const y0 = Math.sin(t0 * Math.PI) * archCrown;
    const y1 = Math.sin(t1 * Math.PI) * archCrown;
    const ym = Math.sin(tm * Math.PI) * archCrown;
    const pitch = -Math.atan2(y1 - y0, z1 - z0);
    const pieceLen = Math.hypot(z1 - z0, y1 - y0) + 0.08;

    // Deck plank slab + twin support stringers
    addBoxPart(buckets.timber, bridgeWidth, 0.22, pieceLen, root, 0, ym, zm, 0, pitch, 0, 1.4);
    addBoxPart(buckets.timber, 0.22, 0.28, pieceLen, root, -bridgeWidth * 0.42, ym - 0.18, zm, 0, pitch, 0, 1.2);
    addBoxPart(buckets.timber, 0.22, 0.28, pieceLen, root, bridgeWidth * 0.42, ym - 0.18, zm, 0, pitch, 0, 1.2);

    // Side arched handrails
    addBoxPart(buckets.timber, 0.14, 0.14, pieceLen, root, -bridgeWidth * 0.46, ym + 0.92, zm, 0, pitch, 0, 1.0);
    addBoxPart(buckets.timber, 0.14, 0.14, pieceLen, root, bridgeWidth * 0.46, ym + 0.92, zm, 0, pitch, 0, 1.0);

    // Bridge rail posts at segment joins (plus deep riverbed support pilings near quarter-spans)
    addBoxPart(buckets.timber, 0.16, 1.02, 0.16, root, -bridgeWidth * 0.46, ym + 0.48, zm);
    addBoxPart(buckets.timber, 0.16, 1.02, 0.16, root, bridgeWidth * 0.46, ym + 0.48, zm);
    if (i === 1 || i === segCount - 2) {
      addCylinderPart(buckets.timber, 0.15, 0.18, 2.4, 6, root, -bridgeWidth * 0.42, ym - 1.2, zm);
      addCylinderPart(buckets.timber, 0.15, 0.18, 2.4, 6, root, bridgeWidth * 0.42, ym - 1.2, zm);
    }
  }

  // Bankside stone lanterns framing both bridge approaches
  const approachZ = spanLength * 0.5 + 1.6;
  const approachOffsets: Array<[number, number]> = [
    [-2.05, approachZ],
    [2.05, -approachZ],
  ];
  for (let i = 0; i < approachOffsets.length; i++) {
    const [lx, lz] = approachOffsets[i];
    const wPos = localToWorld(prop, lx, lz);
    const groundY = Math.max(OPEN_WORLD_WATER_LEVEL + 0.05, heightfield.getHeight(wPos.x, wPos.z));
    addStoneLantern(
      buckets,
      lanternPositions,
      lanternSpecs,
      obstacles,
      wPos.x,
      groundY,
      wPos.z,
      `${prop.id}_bridge_lantern_${i}`,
      true,
      prop.id,
      1.95
    );
  }

  // Small lakeside tea hut & wooden pier perched on the dry bank beside one bridge approach
  const hutSide = rng() < 0.5 ? 1 : -1;
  const hutLocalX = hutSide * 5.2;
  const hutLocalZ = approachZ - 0.6;
  const hutWorld = localToWorld(prop, hutLocalX, hutLocalZ);
  const hutDeckY = Math.max(OPEN_WORLD_WATER_LEVEL + 0.42, heightfield.getHeight(hutWorld.x, hutWorld.z) + 0.25);
  const hutMat = makeTransform(hutWorld.x, hutDeckY, hutWorld.z, prop.rotationY + hutSide * -0.35);

  // Wooden pier deck on 4 deep pilings descending -2.4m into bank/riverbed
  const pierW = 4.2;
  const pierD = 3.6;
  addBoxPart(buckets.timber, pierW, 0.22, pierD, hutMat, 0, 0, 0, 0, 0, 0, 1.4);
  for (const [px, pz] of [
    [-pierW * 0.44, -pierD * 0.44],
    [pierW * 0.44, -pierD * 0.44],
    [-pierW * 0.44, pierD * 0.44],
    [pierW * 0.44, pierD * 0.44],
  ]) {
    addCylinderPart(buckets.timber, 0.14, 0.17, 2.5, 6, hutMat, px, -1.25, pz);
  }
  // Open-sided tea pavilion posts, warm shoji screen back wall, counter & curved slate roof
  const pH = 2.35;
  addBoxPart(buckets.timber, 0.18, pH, 0.18, hutMat, -1.65, pH * 0.5, -1.35);
  addBoxPart(buckets.timber, 0.18, pH, 0.18, hutMat, 1.65, pH * 0.5, -1.35);
  addBoxPart(buckets.timber, 0.18, pH, 0.18, hutMat, -1.65, pH * 0.5, 1.35);
  addBoxPart(buckets.timber, 0.18, pH, 0.18, hutMat, 1.65, pH * 0.5, 1.35);
  addBoxPart(buckets.timber, 3.25, pH * 0.9, 0.16, hutMat, 0, pH * 0.46, -1.35);
  addBoxPart(buckets.emissiveWarm, 2.2, pH * 0.55, 0.08, hutMat, 0, pH * 0.52, -1.24);
  // Tea counter bench
  addBoxPart(buckets.timber, 2.6, 0.78, 0.55, hutMat, 0, 0.44, -0.45);
  addCurvedGableRoof(buckets, hutMat, pH + 0.04, 3.55, 3.05, 1.08, 0.78);
  obstacles.push({ x: hutWorld.x, z: hutWorld.z, radius: 2.0 });

  // Warm hanging tea-hut lantern
  const teaLanternX = hutWorld.x;
  const teaLanternY = hutDeckY + 2.05;
  const teaLanternZ = hutWorld.z;
  lanternPositions.push({ x: teaLanternX, y: teaLanternY, z: teaLanternZ });
  lanternSpecs.push({
    id: `${prop.id}_tea_lantern`,
    x: teaLanternX,
    y: teaLanternY,
    z: teaLanternZ,
    lit: true,
    propertyId: prop.id,
  });

  // Pier mooring bollards & supply crates for river fishermen/traders
  addCylinderPart(buckets.timber, 0.12, 0.14, 0.85, 6, hutMat, -1.75, 0.42, 1.55);
  addCylinderPart(buckets.timber, 0.12, 0.14, 0.85, 6, hutMat, 1.75, 0.42, 1.55);
  addBoxPart(buckets.timber, 0.56, 0.44, 0.56, hutMat, -1.2, 0.32, 0.65, 0.18);

  return { gateSpec: null, bellSpec: null };
}

/**
 * Generates merged per-material geometries for the chunk's macro-region structure (if any).
 * Pure wilderness chunks (~88%+ of the world) return immediately with zero structures & zero draw calls.
 */
export function buildChunkStructures(
  chunkX: number,
  chunkZ: number,
  heightfield: TerrainHeightfield
): ChunkStructureBuildResult {
  const propSpec = heightfield.getChunkPropertySpec(chunkX, chunkZ);
  if (!propSpec) {
    return {
      stoneGeometry: null,
      timberGeometry: null,
      roofSlateGeometry: null,
      emissiveWarmGeometry: null,
      obstacles: [],
      lanternPositions: [],
      lanternSpecs: [],
      fountains: [],
      braziers: [],
      banners: [],
      gateSpec: null,
      bellSpec: null,
      property: null,
    };
  }

  const buckets: MaterialPartBuckets = {
    stone: [],
    timber: [],
    roofSlate: [],
    emissiveWarm: [],
  };
  const obstacles: CylinderObstacle[] = [];
  const lanternPositions: Array<{ x: number; y: number; z: number }> = [];
  const lanternSpecs: LanternSpec[] = [];
  const props: CinematicPropCollectors = {
    fountains: [],
    braziers: [],
    banners: [],
  };
  const rng = mulberry32(propSpec.variantSeed);

  let built: { gateSpec: GateSpec | null; bellSpec: BellSpec | null };
  switch (propSpec.archetype) {
    case 'hamlet_village':
      built = buildHamletVillage(
        propSpec,
        heightfield,
        buckets,
        obstacles,
        lanternPositions,
        lanternSpecs,
        props,
        rng
      );
      break;
    case 'grand_pagoda_shrine':
      built = buildGrandPagodaShrine(
        propSpec,
        heightfield,
        buckets,
        obstacles,
        lanternPositions,
        lanternSpecs,
        props,
        rng
      );
      break;
    case 'forest_hermit_hut':
      built = buildForestHermitHut(
        propSpec,
        heightfield,
        buckets,
        obstacles,
        lanternPositions,
        lanternSpecs,
        rng
      );
      break;
    case 'ancient_ruins':
      built = buildAncientRuins(
        propSpec,
        heightfield,
        buckets,
        obstacles,
        lanternPositions,
        lanternSpecs,
        props,
        rng
      );
      break;
    case 'watchtower_outpost':
      built = buildWatchtowerOutpost(
        propSpec,
        heightfield,
        buckets,
        obstacles,
        lanternPositions,
        lanternSpecs,
        props,
        rng
      );
      break;
    case 'river_crossing':
      built = buildRiverCrossing(
        propSpec,
        heightfield,
        buckets,
        obstacles,
        lanternPositions,
        lanternSpecs,
        rng
      );
      break;
  }

  const property: PropertyMetadata = {
    id: propSpec.id,
    name: propSpec.name,
    type: propSpec.type,
    archetype: propSpec.archetype,
    faction: propSpec.faction,
    centerX: propSpec.centerX,
    centerZ: propSpec.centerZ,
    radius: propSpec.innerRadius,
    discovered: chunkX === 0 && chunkZ === 0,
    visited: false,
    lanternsLit: propSpec.archetype !== 'ancient_ruins',
  };

  return {
    stoneGeometry: buckets.stone.length > 0 ? mergeNormalizedGeometries(buckets.stone, true) : null,
    timberGeometry: buckets.timber.length > 0 ? mergeNormalizedGeometries(buckets.timber, true) : null,
    roofSlateGeometry:
      buckets.roofSlate.length > 0 ? mergeNormalizedGeometries(buckets.roofSlate, true) : null,
    emissiveWarmGeometry:
      buckets.emissiveWarm.length > 0
        ? mergeNormalizedGeometries(buckets.emissiveWarm, true)
        : null,
    obstacles,
    lanternPositions,
    lanternSpecs,
    fountains: props.fountains,
    braziers: props.braziers,
    banners: props.banners,
    gateSpec: built.gateSpec,
    bellSpec: built.bellSpec,
    property,
  };
}
