import * as THREE from 'three';
import { BridgeGeometryBuckets, WalkableDeckBox } from './BridgeGenerator';
import { CoastalFeatureSpec, HarborDescriptor } from './HydrologySystem';
import { OPEN_WORLD_WATER_LEVEL } from './TerrainHeightfield';

/**
 * Generates coastal harbor piers, stone quay seawalls, cargo cranes, mooring bollards,
 * glyph lighthouses, rural fishing docks, and rocky sea-stacks/headland outcrops.
 * All geometry batches cleanly into `BridgeGeometryBuckets` for minimal draw calls.
 */
export function appendCoastalHarborGeometry(
  harbor: HarborDescriptor,
  buckets: BridgeGeometryBuckets,
  outDecks: WalkableDeckBox[]
): { mooredAnchorX: number; mooredAnchorZ: number; ferryAnchorX: number; ferryAnchorZ: number } {
  const cosY = Math.cos(harbor.seaYaw);
  const sinY = Math.sin(harbor.seaYaw);
  const pierLen = harbor.pierLength;
  const pierW = harbor.pierWidth;
  const deckY = OPEN_WORLD_WATER_LEVEL + 0.72;
  const pierCx = harbor.x + sinY * 6.5;
  const pierCz = harbor.z + cosY * 6.5;

  outDecks.push({
    id: harbor.id,
    cx: pierCx,
    cz: pierCz,
    cosYaw: cosY,
    sinYaw: sinY,
    halfW: pierW * 0.5 + 0.25,
    halfL: pierLen * 0.5 + 0.9,
    bankAY: deckY,
    bankBY: deckY,
    archHeight: 0,
    thicknessOffset: 0.16,
  });

  const pierMat = new THREE.Matrix4()
    .makeTranslation(pierCx, deckY, pierCz)
    .multiply(new THREE.Matrix4().makeRotationY(harbor.seaYaw));

  // Main timber pier deck + stone quay seawall abutment
  buckets.timber.push({
    geometry: new THREE.BoxGeometry(pierW, 0.34, pierLen),
    matrix: pierMat.clone(),
  });
  buckets.stone.push({
    geometry: new THREE.BoxGeometry(pierW + 5.2, 1.9, 7.6),
    matrix: pierMat.clone().multiply(new THREE.Matrix4().makeTranslation(0, -0.72, -pierLen * 0.5 - 1.4)),
  });

  // Pilings & mooring bollards along both pier edges
  for (const side of [-pierW * 0.44, pierW * 0.44]) {
    for (let zOff = -pierLen * 0.42; zOff <= pierLen * 0.44; zOff += 4.2) {
      buckets.timber.push({
        geometry: new THREE.CylinderGeometry(0.18, 0.22, 3.6, 6),
        matrix: pierMat.clone().multiply(new THREE.Matrix4().makeTranslation(side, -1.2, zOff)),
      });
      // Above-deck mooring bollard cap
      buckets.timber.push({
        geometry: new THREE.CylinderGeometry(0.16, 0.18, 0.52, 6),
        matrix: pierMat.clone().multiply(new THREE.Matrix4().makeTranslation(side, 0.36, zOff)),
      });
    }
  }

  // Harbor Lighthouse / Glyph Beacon Tower + Cargo Crane at quay flank
  buckets.stone.push({
    geometry: new THREE.CylinderGeometry(0.95, 1.48, 9.4, 8),
    matrix: pierMat.clone().multiply(new THREE.Matrix4().makeTranslation(-pierW * 0.5 - 2.4, 4.5, -pierLen * 0.5 + 0.5)),
  });
  buckets.beaconWarm.push({
    geometry: new THREE.CylinderGeometry(0.84, 0.84, 1.15, 8),
    matrix: pierMat.clone().multiply(new THREE.Matrix4().makeTranslation(-pierW * 0.5 - 2.4, 9.6, -pierLen * 0.5 + 0.5)),
  });
  buckets.timber.push({
    geometry: new THREE.BoxGeometry(0.45, 5.4, 0.45),
    matrix: pierMat.clone().multiply(new THREE.Matrix4().makeTranslation(pierW * 0.5 + 1.6, 2.7, -pierLen * 0.5 + 2.5)),
  });
  buckets.timber.push({
    geometry: new THREE.BoxGeometry(0.32, 0.32, 5.8),
    matrix: pierMat
      .clone()
      .multiply(new THREE.Matrix4().makeTranslation(pierW * 0.5 + 1.6, 5.2, -pierLen * 0.5 + 4.8))
      .multiply(new THREE.Matrix4().makeRotationX(-0.26)),
  });

  // Pier end warm beacons
  for (const side of [-pierW * 0.42, pierW * 0.42]) {
    buckets.beaconWarm.push({
      geometry: new THREE.BoxGeometry(0.34, 0.38, 0.34),
      matrix: pierMat.clone().multiply(new THREE.Matrix4().makeTranslation(side, 1.25, pierLen * 0.48)),
    });
  }

  return {
    mooredAnchorX: pierCx + cosY * (pierW * 0.5 + 2.5) + sinY * 2.0,
    mooredAnchorZ: pierCz - sinY * (pierW * 0.5 + 2.5) + cosY * 2.0,
    ferryAnchorX: pierCx + sinY * 32.0,
    ferryAnchorZ: pierCz + cosY * 32.0,
  };
}

/**
 * Generates secondary coastal landmarks: sea-stacks, rocky headland outcrops, and small rural docks
 * strictly positioned along the organic continent coastline SDF.
 */
export function appendCoastalFeatureGeometry(
  feature: CoastalFeatureSpec,
  buckets: BridgeGeometryBuckets,
  outDecks: WalkableDeckBox[]
): void {
  const cosY = Math.cos(feature.yaw);
  const sinY = Math.sin(feature.yaw);

  if (feature.kind === 'sea_stack') {
    const h = 4.2 + (feature.radius % 3.5);
    const m = new THREE.Matrix4().compose(
      new THREE.Vector3(feature.x, OPEN_WORLD_WATER_LEVEL + h * 0.32 - 0.8, feature.z),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(0.08, feature.yaw, -0.06)),
      new THREE.Vector3(feature.radius * 0.72, h * 0.65, feature.radius * 0.64)
    );
    buckets.stone.push({ geometry: new THREE.DodecahedronGeometry(1.0, 0), matrix: m });
    return;
  }

  if (feature.kind === 'headland_rocks') {
    for (let i = 0; i < 3; i++) {
      const ang = feature.yaw + (i - 1) * 0.65;
      const ox = feature.x + Math.cos(ang) * feature.radius * 0.48;
      const oz = feature.z + Math.sin(ang) * feature.radius * 0.48;
      const s = 1.6 + (i === 1 ? 1.1 : 0.4);
      const m = new THREE.Matrix4().compose(
        new THREE.Vector3(ox, OPEN_WORLD_WATER_LEVEL + s * 0.35, oz),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(0.15 * i, ang, 0.1)),
        new THREE.Vector3(s * 1.25, s * 0.85, s)
      );
      buckets.stone.push({ geometry: new THREE.DodecahedronGeometry(1.0, 0), matrix: m });
    }
    return;
  }

  if (feature.kind === 'rural_dock') {
    const dockLen = 10.5;
    const dockW = 2.6;
    const deckY = OPEN_WORLD_WATER_LEVEL + 0.56;
    const cx = feature.x + sinY * 3.8;
    const cz = feature.z + cosY * 3.8;

    outDecks.push({
      id: feature.id,
      cx,
      cz,
      cosYaw: cosY,
      sinYaw: sinY,
      halfW: dockW * 0.5 + 0.2,
      halfL: dockLen * 0.5 + 0.6,
      bankAY: deckY,
      bankBY: deckY,
      archHeight: 0,
      thicknessOffset: 0.14,
    });

    const dockMat = new THREE.Matrix4()
      .makeTranslation(cx, deckY, cz)
      .multiply(new THREE.Matrix4().makeRotationY(feature.yaw));
    buckets.timber.push({
      geometry: new THREE.BoxGeometry(dockW, 0.24, dockLen),
      matrix: dockMat.clone(),
    });
    for (const side of [-dockW * 0.42, dockW * 0.42]) {
      for (const zOff of [-4.2, 0, 4.2]) {
        buckets.timber.push({
          geometry: new THREE.CylinderGeometry(0.12, 0.15, 2.8, 6),
          matrix: dockMat.clone().multiply(new THREE.Matrix4().makeTranslation(side, -1.0, zOff)),
        });
      }
      buckets.beaconWarm.push({
        geometry: new THREE.BoxGeometry(0.24, 0.28, 0.24),
        matrix: dockMat.clone().multiply(new THREE.Matrix4().makeTranslation(side, 0.85, dockLen * 0.46)),
      });
    }
  }
}
