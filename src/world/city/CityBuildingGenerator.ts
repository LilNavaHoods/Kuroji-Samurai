import * as THREE from 'three';
import { CylinderObstacle } from '../../gameplay/player/PlayerMovement';
import {
  CityDistrictId,
  CityLandmarkSpec,
  CityLotSpec,
} from './CityDistrictPlanner';

/**
 * Kuroji Imperial City — Modular Architectural Building & Landmark Generator (Module 4).
 *
 * Batches geometry into shared material buckets so an entire 48×48 m urban chunk renders in
 * just a handful of draw calls (ZERO draw call per window, sign, or column!).
 * All primary solids feed the existing 3D Surface-Space ASCII material pipeline (`AsciiSurfaceMaterial`).
 * Emissive windows and neon signs are segregated so `DayNightController` (Module 5) can smoothly
 * dim/brighten them without duplicating any lighting loop here.
 */

export interface CityGeomPart {
  geometry: THREE.BufferGeometry;
  matrix: THREE.Matrix4;
}

export interface CityBuildingBuckets {
  concrete: CityGeomPart[];     // Urban walls, plinths, brutalist/imperial stone
  metalGlass: CityGeomPart[];   // Steel frames, skyscrapers, trusses, industrial tanks
  roofSlate: CityGeomPart[];    // Curved Japanese roofs, dark eaves, canopy roofs
  crimsonTrim: CityGeomPart[];  // Imperial torii, lacquered beams, shrines
  windowWarm: CityGeomPart[];   // Warm residential / shoji / imperial interior windows
  windowCool: CityGeomPart[];   // Cool cyan/blue office & tech tower facades
  neonCyan: CityGeomPart[];     // Cyberpunk cyan signage, skybridges, transit guides
  neonCrimson: CityGeomPart[];  // Crimson/magenta signs, commercial accents
  neonAmber: CityGeomPart[];    // Amber industrial/imperial lanterns & strips
  obstacles: CylinderObstacle[];
  lanternAnchors: Array<{ x: number; y: number; z: number }>;
  shadowCasters: Array<{ x: number; z: number; radius: number; opacity: number; height: number }>;
}

export function createCityBuildingBuckets(): CityBuildingBuckets {
  return {
    concrete: [],
    metalGlass: [],
    roofSlate: [],
    crimsonTrim: [],
    windowWarm: [],
    windowCool: [],
    neonCyan: [],
    neonCrimson: [],
    neonAmber: [],
    obstacles: [],
    lanternAnchors: [],
    shadowCasters: [],
  };
}

export type CityBuildingLod = 'near' | 'far';

function applyBoxWorldUVs(geo: THREE.BufferGeometry, metersPerTile = 2.0): THREE.BufferGeometry {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const norm = geo.attributes.normal as THREE.BufferAttribute;
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  if (!pos || !norm || !uv) return geo;
  const inv = 1 / Math.max(0.25, metersPerTile);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const ax = Math.abs(norm.getX(i));
    const ay = Math.abs(norm.getY(i));
    const az = Math.abs(norm.getZ(i));
    if (ay >= ax && ay >= az) uv.setXY(i, x * inv, z * inv);
    else if (ax >= az) uv.setXY(i, z * inv, y * inv);
    else uv.setXY(i, x * inv, y * inv);
  }
  uv.needsUpdate = true;
  return geo;
}

function makeLocalMatrix(
  lx: number,
  ly: number,
  lz: number,
  rotY = 0,
  rotX = 0,
  rotZ = 0
): THREE.Matrix4 {
  const m = new THREE.Matrix4().makeTranslation(lx, ly, lz);
  if (rotY !== 0) m.multiply(new THREE.Matrix4().makeRotationY(rotY));
  if (rotX !== 0) m.multiply(new THREE.Matrix4().makeRotationX(rotX));
  if (rotZ !== 0) m.multiply(new THREE.Matrix4().makeRotationZ(rotZ));
  return m;
}

function pushBox(
  bucket: CityGeomPart[],
  parent: THREE.Matrix4,
  w: number,
  h: number,
  d: number,
  lx: number,
  ly: number,
  lz: number,
  rotY = 0,
  rotX = 0,
  rotZ = 0,
  uvTile = 2.4
): void {
  const geo = applyBoxWorldUVs(new THREE.BoxGeometry(w, h, d), uvTile);
  bucket.push({
    geometry: geo,
    matrix: parent.clone().multiply(makeLocalMatrix(lx, ly, lz, rotY, rotX, rotZ)),
  });
}

function pushCyl(
  bucket: CityGeomPart[],
  parent: THREE.Matrix4,
  rTop: number,
  rBot: number,
  h: number,
  segs: number,
  lx: number,
  ly: number,
  lz: number,
  rotX = 0,
  rotZ = 0
): void {
  const geo = new THREE.CylinderGeometry(rTop, rBot, h, segs);
  bucket.push({
    geometry: geo,
    matrix: parent.clone().multiply(makeLocalMatrix(lx, ly, lz, 0, rotX, rotZ)),
  });
}

/**
 * Upturned Japanese curved eave roof slab (4-sided pagoda / hip roof skirt).
 */
function createCurvedEaveRoofGeo(
  spanX: number,
  spanZ: number,
  rise: number,
  overhang = 1.05
): THREE.BufferGeometry {
  const w = spanX + overhang * 2;
  const d = spanZ + overhang * 2;
  const geo = new THREE.ConeGeometry(Math.hypot(w, d) * 0.5, rise, 4, 2);
  geo.rotateY(Math.PI * 0.25);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const scaleX = w / Math.max(0.1, Math.hypot(w, d) * Math.SQRT1_2);
  const scaleZ = d / Math.max(0.1, Math.hypot(w, d) * Math.SQRT1_2);
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i) * scaleX;
    let y = pos.getY(i);
    let z = pos.getZ(i) * scaleZ;
    // Slight concave curve & upturned eave corner flare for authentic imperial silhouette
    const t = Math.max(0, Math.min(1, 0.5 - y / Math.max(0.1, rise)));
    const edge = Math.max(Math.abs(x) / Math.max(0.1, w * 0.5), Math.abs(z) / Math.max(0.1, d * 0.5));
    y += Math.pow(edge, 2.1) * t * Math.min(0.65, rise * 0.24);
    pos.setXYZ(i, x, y, z);
  }
  geo.translate(0, rise * 0.5, 0);
  geo.computeVertexNormals();
  return geo;
}

function pushCurvedRoof(
  bucket: CityGeomPart[],
  parent: THREE.Matrix4,
  baseY: number,
  spanX: number,
  spanZ: number,
  rise: number,
  overhang = 1.05
): void {
  const geo = createCurvedEaveRoofGeo(spanX, spanZ, rise, overhang);
  bucket.push({
    geometry: geo,
    matrix: parent.clone().multiply(makeLocalMatrix(0, baseY, 0)),
  });
}

function pushNeonStrip(
  buckets: CityBuildingBuckets,
  variant: 0 | 1 | 2,
  parent: THREE.Matrix4,
  w: number,
  h: number,
  d: number,
  lx: number,
  ly: number,
  lz: number,
  rotY = 0
): void {
  const target =
    variant === 0 ? buckets.neonCyan : variant === 1 ? buckets.neonCrimson : buckets.neonAmber;
  pushBox(target, parent, w, h, d, lx, ly, lz, rotY, 0, 0, 1.0);
}

/**
 * Adds illuminated horizontal window bands around the perimeter of a building tier
 * (strictly batched — NO draw call per individual window!).
 */
function addWindowBands(
  target: CityGeomPart[],
  parent: THREE.Matrix4,
  w: number,
  d: number,
  baseY: number,
  floors: number,
  floorH: number,
  bandH: number
): void {
  const step = floors > 6 ? 2 : 1;
  for (let f = 0; f < floors; f += step) {
    const wy = baseY + f * floorH + floorH * 0.56;
    // Front & back window ribbons
    pushBox(target, parent, w * 0.80, bandH, 0.14, 0, wy, d * 0.5 + 0.04, 0, 0, 0, 1.5);
    pushBox(target, parent, w * 0.80, bandH, 0.14, 0, wy, -d * 0.5 - 0.04, 0, 0, 0, 1.5);
    // Left & right window ribbons
    pushBox(target, parent, 0.14, bandH, d * 0.80, w * 0.5 + 0.04, wy, 0, 0, 0, 0, 1.5);
    pushBox(target, parent, 0.14, bandH, d * 0.80, -w * 0.5 - 0.04, wy, 0, 0, 0, 0, 1.5);
  }
}

function addWallCollider(
  buckets: CityBuildingBuckets,
  wx: number,
  wz: number,
  w: number,
  d: number,
  height: number
): void {
  // Keep colliders strictly inside wall footprint so sidewalks & doors stay unobstructed
  const r = Math.max(1.2, Math.min(w, d) * 0.42);
  if (Math.max(w, d) > Math.min(w, d) * 1.45) {
    // Elongated building -> 2 tight interior cylinders instead of one oversized circle blocking sidewalks
    const longX = w >= d;
    const off = (Math.max(w, d) - Math.min(w, d)) * 0.28;
    buckets.obstacles.push({ x: wx + (longX ? off : 0), z: wz + (longX ? 0 : off), radius: r });
    buckets.obstacles.push({ x: wx - (longX ? off : 0), z: wz - (longX ? 0 : off), radius: r });
  } else {
    buckets.obstacles.push({ x: wx, z: wz, radius: r });
  }
  buckets.shadowCasters.push({
    x: wx,
    z: wz,
    radius: Math.max(w, d) * 0.58,
    opacity: 0.58,
    height,
  });
}

function buildImperialBuilding(
  lot: CityLotSpec,
  baseY: number,
  lod: CityBuildingLod,
  buckets: CityBuildingBuckets
): void {
  const mat = makeLocalMatrix(lot.x, baseY, lot.z, lot.rotationY);
  const w = lot.width;
  const d = lot.depth;
  const h = lot.height;

  // Raised stone plinth
  pushBox(buckets.concrete, mat, w + 0.9, 1.1, d + 0.9, 0, 0.55, 0);
  // Main dark imperial hall
  pushBox(buckets.concrete, mat, w, h * 0.62, d, 0, 1.1 + h * 0.31, 0);
  // First curved eave roof skirt
  pushCurvedRoof(buckets.roofSlate, mat, 1.0 + h * 0.58, w, d, 1.9, 1.35);

  if (lod === 'near') {
    // Crimson corner columns & front entrance framing
    const cx = w * 0.46;
    const cz = d * 0.46;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        pushBox(buckets.crimsonTrim, mat, 0.55, h * 0.62, 0.55, sx * cx, 1.1 + h * 0.31, sz * cz);
      }
    }
    pushBox(buckets.crimsonTrim, mat, Math.min(3.8, w * 0.45), 3.1, 0.65, 0, 2.4, d * 0.5 + 0.25);
    addWindowBands(buckets.windowWarm, mat, w, d, 1.4, Math.max(1, Math.min(3, lot.floors)), 3.2, 1.15);
    pushNeonStrip(buckets, 2, mat, w * 0.52, 0.22, 0.22, 0, 1.35 + h * 0.56, d * 0.5 + 0.32);
    buckets.lanternAnchors.push({ x: lot.x + 1.8, y: baseY + 2.8, z: lot.z + d * 0.55 });
  }

  // Stepped upper pagoda pavilion
  if (lot.floors >= 2) {
    const topW = w * 0.64;
    const topD = d * 0.64;
    const midY = 1.1 + h * 0.62;
    const topH = h * 0.38;
    pushBox(buckets.concrete, mat, topW, topH, topD, 0, midY + topH * 0.5, 0);
    pushCurvedRoof(buckets.roofSlate, mat, midY + topH - 0.15, topW, topD, 2.3, 1.25);
    pushCyl(buckets.crimsonTrim, mat, 0.08, 0.22, 2.6, 6, 0, midY + topH + 3.2, 0);
  }
}

function buildCommercialBuilding(
  lot: CityLotSpec,
  baseY: number,
  lod: CityBuildingLod,
  buckets: CityBuildingBuckets
): void {
  const mat = makeLocalMatrix(lot.x, baseY, lot.z, lot.rotationY);
  const w = lot.width;
  const d = lot.depth;
  const h = lot.height;
  const podiumH = Math.min(4.2, h * 0.42);
  const upperH = Math.max(2.6, h - podiumH);
  const upperW = w * (0.82 + ((lot.seed >>> 5) % 10) * 0.015);
  const upperD = d * (0.82 + ((lot.seed >>> 7) % 10) * 0.015);

  // Ground-floor retail podium
  pushBox(buckets.concrete, mat, w, podiumH, d, 0, podiumH * 0.5, 0);
  // Upper commercial tower with slight setback
  pushBox(buckets.metalGlass, mat, upperW, upperH, upperD, 0, podiumH + upperH * 0.5, 0);
  // Dark slate cap / parapet
  pushBox(buckets.roofSlate, mat, upperW + 0.5, 0.55, upperD + 0.5, 0, h + 0.27, 0);

  if (lod === 'near') {
    // Storefront awning + illuminated shop window band
    pushBox(buckets.roofSlate, mat, w * 0.96, 0.26, 1.45, 0, 3.1, d * 0.5 + 0.65, 0, 0.22, 0);
    pushBox(buckets.windowWarm, mat, w * 0.72, 2.1, 0.16, 0, 1.55, d * 0.5 + 0.05);
    addWindowBands(
      lot.neonVariant === 1 ? buckets.windowWarm : buckets.windowCool,
      mat,
      upperW,
      upperD,
      podiumH + 0.2,
      Math.max(1, lot.floors - 1),
      3.1,
      0.95
    );
    // Hanging vertical neon signboard (iconic cyberpunk commercial silhouette)
    const signSide = (lot.seed & 1) === 0 ? 1 : -1;
    const signH = Math.min(upperH * 0.82, 7.6);
    pushBox(
      buckets.metalGlass,
      mat,
      0.26,
      signH + 0.3,
      1.15,
      signSide * (upperW * 0.5 + 0.68),
      podiumH + signH * 0.5 + 0.6,
      upperD * 0.32
    );
    pushNeonStrip(
      buckets,
      lot.neonVariant,
      mat,
      0.32,
      signH,
      0.86,
      signSide * (upperW * 0.5 + 0.68),
      podiumH + signH * 0.5 + 0.6,
      upperD * 0.32
    );
    // Horizontal storefront neon fascia
    pushNeonStrip(
      buckets,
      ((lot.neonVariant + 1) % 3) as 0 | 1 | 2,
      mat,
      w * 0.86,
      0.28,
      0.24,
      0,
      3.55,
      d * 0.5 + 0.14
    );
    // Rooftop AC unit
    pushBox(buckets.concrete, mat, upperW * 0.32, 1.15, upperD * 0.28, -upperW * 0.18, h + 1.05, -upperD * 0.14);
  }
}

function buildFinancialTower(
  lot: CityLotSpec,
  baseY: number,
  lod: CityBuildingLod,
  buckets: CityBuildingBuckets
): void {
  const mat = makeLocalMatrix(lot.x, baseY, lot.z, lot.rotationY);
  const w = lot.width;
  const d = lot.depth;
  const h = lot.height;
  const podiumH = Math.min(7.5, h * 0.22);
  const shaftH = h * 0.56;
  const crownH = h - podiumH - shaftH;

  // Podium base
  pushBox(buckets.concrete, mat, w, podiumH, d, 0, podiumH * 0.5, 0);
  // Primary steel/glass tower shaft
  pushBox(buckets.metalGlass, mat, w * 0.84, shaftH, d * 0.84, 0, podiumH + shaftH * 0.5, 0);
  // Stepped setback crown
  pushBox(buckets.metalGlass, mat, w * 0.62, crownH, d * 0.62, 0, podiumH + shaftH + crownH * 0.5, 0);
  pushBox(buckets.roofSlate, mat, w * 0.66, 0.65, d * 0.66, 0, h + 0.32, 0);

  // Rooftop telecom spire
  if (h >= 24) {
    pushCyl(buckets.metalGlass, mat, 0.08, 0.28, 7.5, 6, 0, h + 4.1, 0);
    pushNeonStrip(buckets, lot.neonVariant === 2 ? 2 : 0, mat, 0.45, 0.9, 0.45, 0, h + 7.6, 0);
  }

  if (lod === 'near') {
    // Cool glass curtain-wall glowing floor bands
    addWindowBands(
      buckets.windowCool,
      mat,
      w * 0.84,
      d * 0.84,
      podiumH + 0.4,
      Math.max(2, Math.floor(shaftH / 3.6)),
      3.6,
      1.05
    );
    // Vertical architectural neon corner fins
    const neonVar = (lot.seed & 1) === 0 ? 0 : 2;
    const finH = shaftH + crownH * 0.8;
    const finY = podiumH + finH * 0.5;
    pushNeonStrip(buckets, neonVar, mat, 0.28, finH, 0.28, w * 0.42, finY, d * 0.42);
    pushNeonStrip(buckets, neonVar, mat, 0.28, finH, 0.28, -w * 0.42, finY, d * 0.42);
    pushNeonStrip(buckets, 0, mat, w * 0.66, 0.35, d * 0.66, 0, podiumH + shaftH + 0.2, 0);
  }
}

function buildResidentialBuilding(
  lot: CityLotSpec,
  baseY: number,
  lod: CityBuildingLod,
  buckets: CityBuildingBuckets
): void {
  const mat = makeLocalMatrix(lot.x, baseY, lot.z, lot.rotationY);
  const w = lot.width;
  const d = lot.depth;
  const h = lot.height;
  const isMachiya = lot.floors <= 2;

  pushBox(buckets.concrete, mat, w, h, d, 0, h * 0.5, 0);
  if (isMachiya) {
    pushCurvedRoof(buckets.roofSlate, mat, h - 0.1, w, d, 1.85, 0.92);
  } else {
    pushBox(buckets.roofSlate, mat, w + 0.45, 0.45, d + 0.45, 0, h + 0.22, 0);
  }

  if (lod === 'near') {
    addWindowBands(buckets.windowWarm, mat, w, d, 0.9, Math.max(1, lot.floors), 3.1, 0.95);
    // Exterior balcony ledges on multi-story apartments
    if (!isMachiya) {
      for (let f = 1; f < lot.floors; f++) {
        pushBox(buckets.concrete, mat, w * 0.86, 0.22, 0.72, 0, f * 3.1, d * 0.5 + 0.35);
      }
    }
    // Small doorway timber frame & warm porch glow
    pushBox(buckets.crimsonTrim, mat, 1.65, 2.3, 0.28, 0, 1.15, d * 0.5 + 0.1);
    pushNeonStrip(buckets, 2, mat, 0.42, 0.52, 0.36, 1.1, 2.2, d * 0.5 + 0.32);
  }
}

function buildIndustrialBuilding(
  lot: CityLotSpec,
  baseY: number,
  lod: CityBuildingLod,
  buckets: CityBuildingBuckets
): void {
  const mat = makeLocalMatrix(lot.x, baseY, lot.z, lot.rotationY);
  const w = lot.width;
  const d = lot.depth;
  const h = lot.height;
  const isSiloYard = (lot.seed % 3) === 0;

  if (isSiloYard) {
    // Warehouse bay + twin cylindrical storage tanks
    pushBox(buckets.metalGlass, mat, w * 0.62, h * 0.78, d * 0.86, -w * 0.16, h * 0.39, 0);
    pushBox(buckets.roofSlate, mat, w * 0.66, 0.5, d * 0.9, -w * 0.16, h * 0.78 + 0.25, 0);
    pushCyl(buckets.concrete, mat, d * 0.24, d * 0.26, h * 1.15, 10, w * 0.28, h * 0.575, -d * 0.2);
    pushCyl(buckets.concrete, mat, d * 0.22, d * 0.24, h * 0.95, 10, w * 0.28, h * 0.475, d * 0.24);
  } else {
    // Sawtooth truss factory bay + smokestack
    pushBox(buckets.concrete, mat, w, h * 0.72, d, 0, h * 0.36, 0);
    pushBox(buckets.roofSlate, mat, w + 0.35, 0.45, d * 0.52, 0, h * 0.78, -d * 0.22, 0, 0.24, 0);
    pushBox(buckets.roofSlate, mat, w + 0.35, 0.45, d * 0.52, 0, h * 0.78, d * 0.22, 0, 0.24, 0);
    pushCyl(buckets.metalGlass, mat, 0.58, 0.82, h * 0.9, 8, w * 0.36, h * 1.05, -d * 0.32);
    if (lod === 'near') {
      pushNeonStrip(buckets, 2, mat, 1.45, 0.35, 1.45, w * 0.36, h * 1.48, -d * 0.32);
    }
  }

  if (lod === 'near') {
    // Amber hazard strip & service door framing
    pushNeonStrip(buckets, 2, mat, w * 0.65, 0.22, 0.16, 0, 3.8, d * 0.5 + 0.08);
    pushBox(buckets.metalGlass, mat, 3.2, 3.2, 0.25, -w * 0.1, 1.6, d * 0.5 + 0.1);
  }
}

function buildTransportBuilding(
  lot: CityLotSpec,
  baseY: number,
  lod: CityBuildingLod,
  buckets: CityBuildingBuckets
): void {
  const mat = makeLocalMatrix(lot.x, baseY, lot.z, lot.rotationY);
  const w = lot.width;
  const d = lot.depth;
  const h = lot.height;
  // Sleek steel transit depot with overhanging curved canopy
  pushBox(buckets.metalGlass, mat, w * 0.88, h * 0.75, d * 0.78, 0, h * 0.375, 0);
  pushBox(buckets.roofSlate, mat, w + 1.2, 0.55, d + 1.0, 0, h * 0.82, 0);
  if (lod === 'near') {
    addWindowBands(buckets.windowCool, mat, w * 0.88, d * 0.78, 1.0, Math.max(1, lot.floors), 3.4, 1.35);
    pushNeonStrip(buckets, 0, mat, w * 0.92, 0.28, 0.22, 0, h * 0.84, d * 0.5 + 0.5);
  }
}

/**
 * Dispatches modular architectural assembly for any urban lot parcel.
 */
export function appendCityLotBuilding(
  lot: CityLotSpec,
  baseY: number,
  lod: CityBuildingLod,
  buckets: CityBuildingBuckets
): void {
  if (lot.isPark) return;

  switch (lot.district as CityDistrictId) {
    case 'imperial':
      buildImperialBuilding(lot, baseY, lod, buckets);
      break;
    case 'commercial':
      buildCommercialBuilding(lot, baseY, lod, buckets);
      break;
    case 'financial':
      buildFinancialTower(lot, baseY, lod, buckets);
      break;
    case 'residential':
      buildResidentialBuilding(lot, baseY, lod, buckets);
      break;
    case 'industrial':
      buildIndustrialBuilding(lot, baseY, lod, buckets);
      break;
    case 'transport':
      buildTransportBuilding(lot, baseY, lod, buckets);
      break;
  }

  addWallCollider(buckets, lot.x, lot.z, lot.width, lot.depth, lot.height);
}

/**
 * Builds an iconic cyberpunk-imperial Torii gate framing a ceremonial plaza approach.
 */
function appendToriiGate(
  buckets: CityBuildingBuckets,
  parent: THREE.Matrix4,
  lx: number,
  ly: number,
  lz: number,
  rotY: number,
  span = 7.2,
  height = 6.2
): void {
  const m = parent.clone().multiply(makeLocalMatrix(lx, ly, lz, rotY));
  // Twin lacquered pillars (far outside spawn path!)
  pushCyl(buckets.crimsonTrim, m, 0.34, 0.42, height, 8, -span * 0.5, height * 0.5, 0);
  pushCyl(buckets.crimsonTrim, m, 0.34, 0.42, height, 8, span * 0.5, height * 0.5, 0);
  // Lower tie beam (nuki) + upper lintel (kasagi) with upturned dark slate cap
  pushBox(buckets.crimsonTrim, m, span + 2.4, 0.48, 0.52, 0, height - 1.25, 0);
  pushBox(buckets.crimsonTrim, m, span + 3.8, 0.62, 0.78, 0, height + 0.1, 0);
  pushBox(buckets.roofSlate, m, span + 4.3, 0.36, 1.05, 0, height + 0.56, 0);
  // Subtle cyber-imperial glowing center crest
  pushNeonStrip(buckets, 2, m, 1.15, 0.85, 0.25, 0, height - 0.58, 0.32);
}

/**
 * Builds each exclusive Kuroji Imperial City Landmark with distinctive monumental silhouette.
 */
export function appendCityLandmark(
  lm: CityLandmarkSpec,
  baseY: number,
  buckets: CityBuildingBuckets
): void {
  const m = makeLocalMatrix(lm.x, baseY, lm.z, lm.rotationY);

  switch (lm.id) {
    case 'arrival_plaza': {
      // Iconic ceremonial Torii gates framing the N & S edges of the safe Arrival Plaza (0, 2)
      // Spawn (0, 2) & starter NPCs (1.85, -0.35), (-9.6, -10.2), (-9.6, 10.8) stay 100% clear!
      appendToriiGate(buckets, m, 0, 0, -14.2, 0, 9.2, 6.8);
      appendToriiGate(buckets, m, 0, 0, 14.2, Math.PI, 9.2, 6.8);
      // Four corner plinth pedestals with warm imperial glow outside player walkway
      const off = 13.0;
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          pushBox(buckets.concrete, m, 1.4, 2.2, 1.4, sx * off, 1.1, sz * off);
          pushBox(buckets.roofSlate, m, 1.9, 0.45, 1.9, sx * off, 2.42, sz * off);
          pushNeonStrip(buckets, 2, m, 0.65, 0.65, 0.65, sx * off, 1.9, sz * off);
          buckets.obstacles.push({ x: lm.x + sx * off, z: lm.z + sz * off, radius: 0.95 });
        }
      }
      // Pillars for the two Torii gates (wide 9.2m clear center passage!)
      for (const tz of [-14.2, 14.2]) {
        buckets.obstacles.push({ x: lm.x - 4.6, z: lm.z + tz, radius: 0.55 });
        buckets.obstacles.push({ x: lm.x + 4.6, z: lm.z + tz, radius: 0.55 });
      }
      break;
    }

    case 'imperial_palace': {
      // Grand elevated terrace + central 4-tier pagoda keep + twin flanking imperial halls
      pushBox(buckets.concrete, m, 30, 2.6, 28, 0, 1.3, 0);
      pushBox(buckets.concrete, m, 16, 1.4, 7, 0, 0.7, 15.2); // front ceremonial steps base
      // Flanking wings
      pushBox(buckets.concrete, m, 6.5, 9.5, 18, -11, 7.35, -1);
      pushBox(buckets.concrete, m, 6.5, 9.5, 18, 11, 7.35, -1);
      pushCurvedRoof(buckets.roofSlate, m, 11.8, 6.5, 18, 2.6, 1.4);
      pushCurvedRoof(buckets.roofSlate, m, 11.8, 6.5, 18, 2.6, 1.4);
      // Central 4-tier Keep
      let ty = 2.6;
      const tiers = [
        { w: 16, d: 15, h: 7.5 },
        { w: 12.6, d: 11.8, h: 6.2 },
        { w: 9.4, d: 8.8, h: 5.2 },
        { w: 6.4, d: 6.0, h: 4.4 },
      ];
      for (let i = 0; i < tiers.length; i++) {
        const t = tiers[i];
        pushBox(buckets.concrete, m, t.w, t.h, t.d, 0, ty + t.h * 0.5, -1.5);
        pushBox(buckets.crimsonTrim, m, t.w + 0.3, 0.55, t.d + 0.3, 0, ty + 0.45, -1.5);
        addWindowBands(buckets.windowWarm, m, t.w, t.d, ty + 0.6, 1, t.h * 0.65, 1.35);
        pushCurvedRoof(buckets.roofSlate, m, ty + t.h - 0.15, t.w, t.d, 2.45 - i * 0.2, 1.85);
        ty += t.h + 1.0;
      }
      pushNeonStrip(buckets, 2, m, 12.2, 0.45, 0.45, 0, 10.6, 6.4);
      // Golden cyber-imperial spire finial
      pushCyl(buckets.crimsonTrim, m, 0.16, 0.45, 8.2, 8, 0, ty + 5.2, -1.5);
      pushNeonStrip(buckets, 2, m, 0.85, 0.85, 0.85, 0, ty + 8.9, -1.5);
      addWallCollider(buckets, lm.x, lm.z, 26, 24, lm.height);
      break;
    }

    case 'grand_pagoda_east': {
      pushBox(buckets.concrete, m, 18, 2.0, 18, 0, 1.0, 0);
      let py = 2.0;
      for (let i = 0; i < 5; i++) {
        const s = 12.5 - i * 1.9;
        const h = 4.6 - i * 0.25;
        pushBox(buckets.crimsonTrim, m, s, h, s, 0, py + h * 0.5, 0);
        addWindowBands(buckets.windowWarm, m, s, s, py + 0.5, 1, h * 0.6, 1.05);
        pushCurvedRoof(buckets.roofSlate, m, py + h - 0.1, s, s, 2.0, 1.65);
        py += h + 0.85;
      }
      pushCyl(buckets.crimsonTrim, m, 0.12, 0.32, 6.4, 8, 0, py + 3.8, 0);
      pushNeonStrip(buckets, 1, m, 0.62, 0.62, 0.62, 0, py + 6.9, 0);
      addWallCollider(buckets, lm.x, lm.z, 15, 15, lm.height);
      break;
    }

    case 'sky_tower_alpha': {
      // Iconic stepped financial megatower soaring 58 m above the NE skyline
      pushBox(buckets.concrete, m, 24, 9.0, 24, 0, 4.5, 0);
      pushBox(buckets.metalGlass, m, 18.5, 24, 18.5, 0, 21, 0);
      pushBox(buckets.metalGlass, m, 13.5, 16, 13.5, 0, 41, 0);
      pushBox(buckets.metalGlass, m, 9.0, 9.0, 9.0, 0, 53.5, 0);
      addWindowBands(buckets.windowCool, m, 18.5, 18.5, 9.5, 6, 3.8, 1.45);
      addWindowBands(buckets.windowCool, m, 13.5, 13.5, 33.5, 4, 3.7, 1.35);
      // Four soaring cyan vertical ribs
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          pushNeonStrip(buckets, 0, m, 0.55, 48, 0.55, sx * 9.3, 33, sz * 9.3);
        }
      }
      pushCyl(buckets.metalGlass, m, 0.12, 0.55, 14, 8, 0, 65, 0);
      pushNeonStrip(buckets, 1, m, 1.1, 1.1, 1.1, 0, 72, 0);
      addWallCollider(buckets, lm.x, lm.z, 21, 21, lm.height);
      break;
    }

    case 'market_arcade': {
      // Covered lantern commercial arcade spanning a vibrant inner plaza
      pushBox(buckets.concrete, m, 26, 1.0, 22, 0, 0.5, 0);
      for (const sx of [-1, 1]) {
        pushBox(buckets.concrete, m, 6.2, 10.5, 20, sx * 9.2, 6.25, 0);
        pushBox(buckets.roofSlate, m, 7.2, 0.65, 21, sx * 9.2, 11.75, 0);
        pushNeonStrip(buckets, sx === -1 ? 1 : 0, m, 0.45, 7.8, 0.9, sx * 5.8, 7.2, 0);
      }
      // Vaulted central arcade glass roof spanning between side buildings (walkable beneath!)
      pushBox(buckets.metalGlass, m, 13.0, 0.65, 20, 0, 12.2, 0);
      pushNeonStrip(buckets, 2, m, 12.0, 0.42, 0.42, 0, 11.6, 9.6);
      pushNeonStrip(buckets, 1, m, 12.0, 0.42, 0.42, 0, 11.6, -9.6);
      buckets.obstacles.push({ x: lm.x - 9.2, z: lm.z, radius: 5.4 });
      buckets.obstacles.push({ x: lm.x + 9.2, z: lm.z, radius: 5.4 });
      break;
    }

    case 'central_station': {
      // Monumental arched station hall spanning elevated rail tracks at z = 264 (walkable concourse!)
      const hallW = 42;
      const hallD = 24;
      // Outer structural pillars (clear central transit hall)
      for (const px of [-18, -6, 6, 18]) {
        pushBox(buckets.concrete, m, 1.8, 12.5, 1.8, px, 6.25, -10.5);
        pushBox(buckets.concrete, m, 1.8, 12.5, 1.8, px, 6.25, 10.5);
        buckets.obstacles.push({ x: lm.x + px, z: lm.z - 10.5, radius: 1.3 });
        buckets.obstacles.push({ x: lm.x + px, z: lm.z + 10.5, radius: 1.3 });
      }
      // Vaulted roof arch slabs
      pushBox(buckets.roofSlate, m, hallW, 1.1, 14.5, 0, 14.8, -5.8, 0, -0.26, 0);
      pushBox(buckets.roofSlate, m, hallW, 1.1, 14.5, 0, 14.8, 5.8, 0, 0.26, 0);
      pushBox(buckets.metalGlass, m, hallW + 0.6, 1.1, 3.6, 0, 16.5, 0);
      // Glowing station departure fascia facing North toward the city center
      pushNeonStrip(buckets, 0, m, hallW * 0.78, 0.85, 0.45, 0, 11.4, -11.4);
      pushNeonStrip(buckets, 2, m, hallW * 0.56, 0.52, 0.45, 0, 11.4, 11.4);
      // Elevated dual platforms (deck offset ≈ 6.2 m matching RAIL_CORRIDOR_Z)
      pushBox(buckets.concrete, m, hallW - 2, 0.9, 4.2, 0, 5.8, -6.2);
      pushBox(buckets.concrete, m, hallW - 2, 0.9, 4.2, 0, 5.8, 6.2);
      break;
    }

    case 'bus_terminal': {
      // Wide cantilevered steel canopy sheltering 4 bus bays
      pushBox(buckets.concrete, m, 30, 1.0, 6.5, 0, 0.5, -7.2); // ticket pavilion base
      pushBox(buckets.metalGlass, m, 18, 4.8, 5.2, 0, 3.4, -7.2); // central ticket booth
      pushBox(buckets.roofSlate, m, 34, 0.85, 19.5, 0, 7.6, 0.5);
      for (const px of [-14, -5, 5, 14]) {
        pushCyl(buckets.metalGlass, m, 0.34, 0.42, 7.4, 8, px, 3.7, 7.5);
        buckets.obstacles.push({ x: lm.x + px, z: lm.z + 7.5, radius: 0.6 });
      }
      pushNeonStrip(buckets, 0, m, 32, 0.48, 0.42, 0, 7.85, 10.1);
      pushNeonStrip(buckets, 2, m, 16, 0.42, 0.32, 0, 6.1, -4.4);
      addWallCollider(buckets, lm.x, lm.z - 7.2, 16, 4.8, 6.0);
      break;
    }

    case 'industrial_reactor': {
      // Twin cooling towers + central containment dome + amber/cyan hazard beacons
      pushBox(buckets.concrete, m, 28, 1.6, 28, 0, 0.8, 0);
      pushCyl(buckets.concrete, m, 4.2, 6.2, 19.5, 12, -7.4, 10.5, -6.5);
      pushCyl(buckets.concrete, m, 3.8, 5.6, 16.5, 12, 7.8, 9.0, -6.5);
      pushCyl(buckets.metalGlass, m, 6.8, 7.4, 10.5, 14, 0, 6.8, 6.2);
      pushNeonStrip(buckets, 0, m, 15.2, 0.72, 1.1, 0, 9.8, 6.2);
      pushNeonStrip(buckets, 2, m, 8.6, 0.48, 8.6, -7.4, 20.1, -6.5);
      addWallCollider(buckets, lm.x - 7.4, lm.z - 6.5, 10.5, 10.5, 20);
      addWallCollider(buckets, lm.x + 7.8, lm.z - 6.5, 9.5, 9.5, 17);
      addWallCollider(buckets, lm.x, lm.z + 6.2, 12.5, 12.5, 11);
      break;
    }
  }
}
