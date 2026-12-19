import * as THREE from 'three';
import { BridgeDescriptor } from './HydrologySystem';
import { OPEN_WORLD_WATER_LEVEL, TerrainHeightfield } from './TerrainHeightfield';

export interface WalkableDeckBox {
  readonly id: string;
  readonly cx: number;
  readonly cz: number;
  readonly cosYaw: number;
  readonly sinYaw: number;
  readonly halfW: number;
  readonly halfL: number;
  /** Deck elevation at local `z = -halfL` (bank A approach). */
  readonly bankAY: number;
  /** Deck elevation at local `z = +halfL` (bank B approach). */
  readonly bankBY: number;
  readonly archHeight: number;
  readonly thicknessOffset: number;
}

export interface BridgeGeometryBuckets {
  timber: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }>;
  stone: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }>;
  techSteel: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }>;
  beaconWarm: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }>;
  beaconCyan: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }>;
}

/**
 * Computes exact surface height at world `(x, z)` for a bank-aligned arched bridge or flat pier.
 * Zero allocations.
 */
export function sampleDeckBoxHeightAt(d: WalkableDeckBox, x: number, z: number): number | null {
  const dx = x - d.cx;
  const dz = z - d.cz;
  const localX = dx * d.cosYaw - dz * d.sinYaw;
  const localZ = dx * d.sinYaw + dz * d.cosYaw;
  if (Math.abs(localX) <= d.halfW && Math.abs(localZ) <= d.halfL) {
    const t = Math.max(0, Math.min(1, (localZ + d.halfL) / Math.max(0.1, d.halfL * 2.0)));
    const u = t * 2.0 - 1.0; // -1 at bank A, +1 at bank B
    const linearY = d.bankAY + (d.bankBY - d.bankAY) * t;
    return linearY + (1.0 - u * u) * d.archHeight + d.thicknessOffset;
  }
  return null;
}

/**
 * Generates multi-part procedural bridges & elevated boardwalks across all 5 Module 3 styles:
 * - `'wood_village'`: curved cedar arch deck, timber railings, stone bank abutments, warm end lanterns
 * - `'stone_ancient'`: curved masonry arch voussoirs, solid stone parapets & bank piers
 * - `'tech_reinforced'`: dark steel truss deck, concrete abutments & cyan/amber perimeter beacons
 * - `'swamp_boardwalk'`: slightly-elevated weathered timber stilts & staggered boardwalk over deltas
 * - `'stream_crossing'`: compact curved rustic log/plank footbridge over forest/highland creeks
 *
 * Every bridge adapts to REAL bank elevations (`bankAY` / `bankBY`) without flattening the riverbed
 * and places pilings near bank edges so the central water channel remains navigable.
 */
export function appendStyledBridgeGeometry(
  bridge: BridgeDescriptor,
  heightfield: TerrainHeightfield,
  buckets: BridgeGeometryBuckets,
  outDecks: WalkableDeckBox[]
): void {
  const cosY = Math.cos(bridge.yaw);
  const sinY = Math.sin(bridge.yaw);
  const halfL = bridge.length * 0.5;

  // Sample actual opposing dry bank heights (never flattening riverbed)
  const bankARaw = heightfield.getHeight(
    bridge.x - sinY * halfL,
    bridge.z - cosY * halfL
  );
  const bankBRaw = heightfield.getHeight(
    bridge.x + sinY * halfL,
    bridge.z + cosY * halfL
  );
  const minClearY =
    bridge.style === 'swamp_boardwalk'
      ? OPEN_WORLD_WATER_LEVEL + 0.52
      : OPEN_WORLD_WATER_LEVEL + 0.64;

  const bankAY = Math.max(minClearY, bankARaw + 0.06);
  const bankBY = Math.max(minClearY, bankBRaw + 0.06);
  const avgBaseY = (bankAY + bankBY) * 0.5;

  const archH =
    bridge.style === 'swamp_boardwalk'
      ? 0.14
      : bridge.style === 'tech_reinforced'
        ? 0.42
        : bridge.style === 'stone_ancient'
          ? 0.88
          : bridge.style === 'wood_village'
            ? 0.68
            : 0.46;

  outDecks.push({
    id: bridge.id,
    cx: bridge.x,
    cz: bridge.z,
    cosYaw: cosY,
    sinYaw: sinY,
    halfW: bridge.width * 0.5 + 0.25,
    halfL: halfL + 0.85,
    bankAY,
    bankBY,
    archHeight: archH,
    thicknessOffset: 0.15,
  });

  const baseRot = new THREE.Matrix4().makeRotationY(bridge.yaw);
  const segs = bridge.style === 'swamp_boardwalk' ? 9 : 7;
  const segLen = bridge.length / segs + 0.12;

  const placeAtU = (u: number, xOff: number, yExtra: number, pitchExtra = 0) => {
    const t = (u + 1.0) * 0.5;
    const zOff = u * halfL;
    const baseY = bankAY + (bankBY - bankAY) * t + (1.0 - u * u) * archH;
    const slope = Math.atan2(
      (bankBY - bankAY) * 0.5 - 2.0 * u * archH,
      halfL
    );
    const localM = new THREE.Matrix4()
      .makeTranslation(xOff, yExtra, zOff)
      .multiply(new THREE.Matrix4().makeRotationX(-(slope + pitchExtra)));
    return new THREE.Matrix4()
      .makeTranslation(bridge.x, baseY, bridge.z)
      .multiply(baseRot)
      .multiply(localM);
  };

  if (bridge.style === 'stone_ancient') {
    for (let s = 0; s < segs; s++) {
      const u = ((s + 0.5) / segs) * 2.0 - 1.0;
      buckets.stone.push({
        geometry: new THREE.BoxGeometry(bridge.width, 0.34, segLen),
        matrix: placeAtU(u, 0, -0.02),
      });
      // Solid low masonry parapets
      for (const side of [-1, 1]) {
        buckets.stone.push({
          geometry: new THREE.BoxGeometry(0.42, 0.78, segLen + 0.04),
          matrix: placeAtU(u, side * (bridge.width * 0.5 - 0.18), 0.42),
        });
      }
      // Arch rib underside accents
      buckets.stone.push({
        geometry: new THREE.BoxGeometry(bridge.width + 0.24, 0.26, segLen * 0.9),
        matrix: placeAtU(u, 0, -0.26),
      });
    }
    // Heavy stone abutments near banks (keeps central channel open)
    for (const endU of [-0.94, 0.94]) {
      buckets.stone.push({
        geometry: new THREE.BoxGeometry(bridge.width + 1.0, 2.8, 2.1),
        matrix: placeAtU(endU, 0, -1.42),
      });
      for (const side of [-1, 1]) {
        const px = side * (bridge.width * 0.5 - 0.16);
        buckets.stone.push({
          geometry: new THREE.BoxGeometry(0.56, 1.32, 0.56),
          matrix: placeAtU(endU, px, 0.66),
        });
        buckets.beaconWarm.push({
          geometry: new THREE.BoxGeometry(0.32, 0.36, 0.32),
          matrix: placeAtU(endU, px, 1.48),
        });
      }
    }
    return;
  }

  if (bridge.style === 'tech_reinforced') {
    for (let s = 0; s < segs; s++) {
      const u = ((s + 0.5) / segs) * 2.0 - 1.0;
      // Dark steel road deck + side curb beams
      buckets.techSteel.push({
        geometry: new THREE.BoxGeometry(bridge.width, 0.32, segLen),
        matrix: placeAtU(u, 0, 0),
      });
      for (const side of [-1, 1]) {
        const xOff = side * (bridge.width * 0.5 - 0.16);
        buckets.techSteel.push({
          geometry: new THREE.BoxGeometry(0.26, 0.96, segLen * 0.94),
          matrix: placeAtU(u, xOff, 0.48),
        });
        // Subtle glowing cyan edge markers along truss
        if (s % 2 === 0) {
          buckets.beaconCyan.push({
            geometry: new THREE.BoxGeometry(0.14, 0.14, 0.85),
            matrix: placeAtU(u, xOff, 0.98),
          });
        }
      }
    }
    // Reinforced concrete bank abutments + angled truss portals
    for (const endU of [-0.92, 0.92]) {
      buckets.stone.push({
        geometry: new THREE.BoxGeometry(bridge.width + 1.2, 2.9, 2.2),
        matrix: placeAtU(endU, 0, -1.45),
      });
      for (const side of [-1, 1]) {
        buckets.techSteel.push({
          geometry: new THREE.BoxGeometry(0.38, 2.8, 0.38),
          matrix: placeAtU(endU, side * (bridge.width * 0.5 - 0.18), 1.38),
        });
        buckets.beaconCyan.push({
          geometry: new THREE.BoxGeometry(0.28, 0.24, 0.28),
          matrix: placeAtU(endU, side * (bridge.width * 0.5 - 0.18), 2.9),
        });
      }
    }
    // Quarter-span outer support piers (central channel remains clear for boats)
    for (const pierU of [-0.58, 0.58]) {
      for (const side of [-1, 1]) {
        buckets.stone.push({
          geometry: new THREE.CylinderGeometry(0.32, 0.40, 3.0, 8),
          matrix: placeAtU(pierU, side * (bridge.width * 0.42), -1.55),
        });
      }
    }
    return;
  }

  if (bridge.style === 'swamp_boardwalk') {
    for (let s = 0; s < segs; s++) {
      const u = ((s + 0.5) / segs) * 2.0 - 1.0;
      const swayX = Math.sin(u * Math.PI) * 0.12;
      buckets.timber.push({
        geometry: new THREE.BoxGeometry(bridge.width, 0.18, segLen * 0.92),
        matrix: placeAtU(u, swayX, 0.04),
      });
      // Elevated stilts descending deep into marsh delta bed (spaced to let water flow freely)
      if (s % 2 === 0) {
        for (const side of [-1, 1]) {
          const px = swayX + side * (bridge.width * 0.42);
          buckets.timber.push({
            geometry: new THREE.CylinderGeometry(0.11, 0.14, 2.6, 6),
            matrix: placeAtU(u, px, -1.2),
          });
          buckets.timber.push({
            geometry: new THREE.BoxGeometry(0.14, 0.92, 0.14),
            matrix: placeAtU(u, px, 0.48),
          });
          if (s === 0 || s === segs - 1 || s === Math.floor(segs / 2)) {
            buckets.beaconWarm.push({
              geometry: new THREE.BoxGeometry(0.22, 0.26, 0.22),
              matrix: placeAtU(u, px, 1.04),
            });
          }
        }
      }
    }
    return;
  }

  // `'wood_village'` and `'stream_crossing'` (rustic arched timber bridge)
  const isRustic = bridge.style === 'stream_crossing';
  for (let s = 0; s < segs; s++) {
    const u = ((s + 0.5) / segs) * 2.0 - 1.0;
    buckets.timber.push({
      geometry: new THREE.BoxGeometry(bridge.width, 0.24, segLen),
      matrix: placeAtU(u, 0, 0),
    });
    // Twin under-deck stringer beams
    for (const side of [-1, 1]) {
      buckets.timber.push({
        geometry: new THREE.BoxGeometry(0.20, 0.24, segLen + 0.04),
        matrix: placeAtU(u, side * (bridge.width * 0.40), -0.18),
      });
    }
  }

  const postCount = isRustic ? 4 : 5;
  for (const side of [-1, 1]) {
    const xOff = side * (bridge.width * 0.5 - 0.14);
    for (let p = 0; p < postCount; p++) {
      const u = (p / (postCount - 1)) * 2.0 - 1.0;
      buckets.timber.push({
        geometry: new THREE.BoxGeometry(isRustic ? 0.14 : 0.18, isRustic ? 0.88 : 1.08, isRustic ? 0.14 : 0.18),
        matrix: placeAtU(u, xOff, isRustic ? 0.44 : 0.55),
      });
      // Outer bank abutment pilings only (no central channel blockage)
      if (p === 0 || p === postCount - 1) {
        buckets.stone.push({
          geometry: new THREE.BoxGeometry(0.54, 2.4, 0.72),
          matrix: placeAtU(u, xOff, -1.2),
        });
        if (!isRustic || side === 1) {
          buckets.beaconWarm.push({
            geometry: new THREE.BoxGeometry(0.26, 0.30, 0.26),
            matrix: placeAtU(u, xOff, isRustic ? 1.0 : 1.22),
          });
        }
      }
    }
    // Sweeping handrail beam connecting posts
    const handMat = new THREE.Matrix4()
      .makeTranslation(bridge.x, avgBaseY + archH * 0.62 + (isRustic ? 0.78 : 0.94), bridge.z)
      .multiply(baseRot)
      .multiply(new THREE.Matrix4().makeTranslation(xOff, 0, 0));
    buckets.timber.push({
      geometry: new THREE.BoxGeometry(0.12, 0.12, bridge.length - 0.5),
      matrix: handMat,
    });
  }
}
