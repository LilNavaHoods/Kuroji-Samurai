import * as THREE from 'three';
import { AsciiSurfaceMaterial, SceneLightRegistry } from '../graphics/AsciiSurfaceMaterial';
import { mergeNormalizedGeometries } from '../graphics/EmissiveFxBuilder';
import { SurfaceAtlasBundle } from '../graphics/GlyphAtlasGenerator';
import { ProceduralTextureLibrary } from '../graphics/ProceduralTextureLibrary';
import { CylinderObstacle } from '../gameplay/player/PlayerMovement';
import {
  LakeSpec,
  evaluateLakeContourRadius,
  sampleLakeSignedDistance,
} from './HydrologySystem';
import { OPEN_WORLD_WATER_LEVEL, TerrainHeightfield } from './TerrainHeightfield';
import { hash2D, mulberry32 } from './WorldSeed';

/**
 * Creates an organic asymmetric `BufferGeometry` in local XY plane (ready for `Reflector` which
 * sits on XY and is rotated `-Math.PI / 2` around X) matching the exact contour SDF of `LakeSpec`.
 */
export function createOrganicLakeSurfaceGeometry(
  lake: LakeSpec,
  radialRings = 6,
  angularSegments = 72,
  edgeExpand = 2.6
): THREE.BufferGeometry {
  const verts: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const cosR = Math.cos(lake.rotation);
  const sinR = Math.sin(lake.rotation);

  // Center vertex (index 0)
  verts.push(0, 0, 0);
  uvs.push(0.5, 0.5);

  const maxSpan = lake.maxRadius + edgeExpand;

  for (let r = 1; r <= radialRings; r++) {
    const ringT = r / radialRings;
    for (let s = 0; s <= angularSegments; s++) {
      const theta = (s / angularSegments) * Math.PI * 2;
      const contourR = evaluateLakeContourRadius(lake, theta) + edgeExpand * ringT;
      const rx = Math.cos(theta) * contourR * ringT * lake.aspectX;
      const rz = Math.sin(theta) * contourR * ringT * lake.aspectZ;

      // Rotate into world offset relative to lake center
      const wx = rx * cosR - rz * sinR;
      const wz = rx * sinR + rz * cosR;

      // Reflector plane lives in local XY and is rotated -PI/2 on X -> localY = -worldZ
      verts.push(wx, -wz, 0);
      uvs.push(0.5 + wx / (maxSpan * 2.0), 0.5 + wz / (maxSpan * 2.0));
    }
  }

  const stride = angularSegments + 1;
  // Inner fan
  for (let s = 0; s < angularSegments; s++) {
    indices.push(0, 1 + s, 1 + s + 1);
  }
  // Outer rings
  for (let r = 1; r < radialRings; r++) {
    const rowA = 1 + (r - 1) * stride;
    const rowB = 1 + r * stride;
    for (let s = 0; s < angularSegments; s++) {
      const a = rowA + s;
      const b = rowA + s + 1;
      const c = rowB + s;
      const d = rowB + s + 1;
      indices.push(a, c, b);
      indices.push(b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

export interface LakeShorePropsOptions {
  lake: LakeSpec;
  heightfield: TerrainHeightfield;
  lightRegistry: SceneLightRegistry;
  surfaceBundle: SurfaceAtlasBundle;
  pbrTextures: ProceduralTextureLibrary;
  isSoftwareGl?: boolean;
}

/**
 * Procedural shoreline dressing for the landmark Forest Mirror Lake:
 * - Mossy shore boulders, half-submerged cove rocks, and stepping ledges
 * - Exposed gnarled roots & weathered driftwood along asymmetric banks
 * - Shallow cove reeds/cattails & framing multi-height shoreline trees (leaving south pier & visual vista open!)
 * - All batched cleanly into a tiny number of draw calls with proper GPU `dispose()`.
 */
export class LakeShoreProps {
  public readonly group = new THREE.Group();
  public readonly obstacles: CylinderObstacle[] = [];

  private readonly rockMaterial: AsciiSurfaceMaterial;
  private readonly barkMaterial: AsciiSurfaceMaterial;
  private readonly canopyMaterial: AsciiSurfaceMaterial;
  private readonly reedMaterial: AsciiSurfaceMaterial;
  private readonly disposables: Array<{ dispose: () => void }> = [];
  private disposed = false;

  constructor(options: LakeShorePropsOptions) {
    const { lake, heightfield } = options;
    const stoneAtlas = options.surfaceBundle.stoneAtlas;
    const rng = mulberry32((heightfield.seed + Math.round(hash2D(lake.centerX, lake.centerZ, heightfield.seed) * 99991)) | 0);

    this.rockMaterial = new AsciiSurfaceMaterial({
      atlas: stoneAtlas,
      lightRegistry: options.lightRegistry,
      preset: 'wetFlagstone',
      baseColor: 0x3b4952,
      rimColor: 0x76b2c8,
      lumScale: 0.62,
      wetSpecularity: 0.85,
      wetPuddleReflect: 0.68,
      pbrSet: options.pbrTextures.wetFlagstone,
      normalScale: 1.0,
    });

    this.barkMaterial = new AsciiSurfaceMaterial({
      atlas: stoneAtlas,
      lightRegistry: options.lightRegistry,
      preset: 'darkTimber',
      baseColor: 0x3a2e26,
      rimColor: 0x6f94a8,
      lumScale: 0.56,
      pbrSet: options.pbrTextures.darkTimber,
      normalScale: 0.92,
    });

    this.canopyMaterial = new AsciiSurfaceMaterial({
      atlas: stoneAtlas,
      lightRegistry: options.lightRegistry,
      preset: 'terrainDark',
      baseColor: 0x204031,
      rimColor: 0x73c4a4,
      lumScale: 0.72,
    });

    this.reedMaterial = new AsciiSurfaceMaterial({
      atlas: stoneAtlas,
      lightRegistry: options.lightRegistry,
      preset: 'terrainDark',
      baseColor: 0x3a5c3d,
      rimColor: 0x86b891,
      lumScale: 0.68,
    });

    this.disposables.push(
      this.rockMaterial,
      this.barkMaterial,
      this.canopyMaterial,
      this.reedMaterial
    );

    const rockEntries: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
    const barkEntries: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
    const canopyEntries: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
    const reedEntries: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];

    const cosR = Math.cos(lake.rotation);
    const sinR = Math.sin(lake.rotation);
    const toWorld = (angle: number, extraDist: number) => {
      const baseR = evaluateLakeContourRadius(lake, angle) + extraDist;
      const rx = Math.cos(angle) * baseR * lake.aspectX;
      const rz = Math.sin(angle) * baseR * lake.aspectZ;
      return {
        x: lake.centerX + rx * cosR - rz * sinR,
        z: lake.centerZ + rx * sinR + rz * cosR,
      };
    };

    const isPierOrVistaCorridor = (wx: number, wz: number): boolean => {
      // Keep South Pier landing & approach trail wide open
      const dxPier = Math.abs(wx - lake.centerX);
      if (dxPier < 6.5 && wz > lake.centerZ + lake.meanRadius * 0.65) return true;
      // Keep SE outlet stream clear under footbridge
      if (Math.hypot(wx - (lake.centerX + 36), wz - (lake.centerZ + 36)) < 11.5) return true;
      return false;
    };

    // 1. Shoreline Boulders, Cove Rocks & Half-Submerged Ledges
    const rockCount = options.isSoftwareGl ? 24 : 38;
    for (let i = 0; i < rockCount; i++) {
      const angle = (i / rockCount) * Math.PI * 2 + (rng() - 0.5) * 0.14;
      const extra = -1.8 + rng() * 6.2;
      const { x, z } = toWorld(angle, extra);
      if (isPierOrVistaCorridor(x, z)) continue;

      const y = heightfield.getHeight(x, z);
      const scale = 0.65 + rng() * 1.45;
      const heightS = 0.42 + rng() * 0.62;
      const m = new THREE.Matrix4().compose(
        new THREE.Vector3(x, Math.max(y, OPEN_WORLD_WATER_LEVEL - 0.25) + scale * heightS * 0.22, z),
        new THREE.Quaternion().setFromEuler(new THREE.Euler((rng() - 0.5) * 0.35, rng() * Math.PI * 2, (rng() - 0.5) * 0.35)),
        new THREE.Vector3(scale * (0.9 + rng() * 0.45), scale * heightS, scale * (0.85 + rng() * 0.4))
      );
      rockEntries.push({ geometry: new THREE.DodecahedronGeometry(1.0, 0), matrix: m });
      if (scale > 0.95 && y > OPEN_WORLD_WATER_LEVEL - 0.1) {
        this.obstacles.push({ x, z, radius: scale * 0.68 });
      }
    }

    // 2. Exposed Roots & Weathered Bank Driftwood
    const rootCount = options.isSoftwareGl ? 10 : 18;
    for (let i = 0; i < rootCount; i++) {
      const angle = (i / rootCount) * Math.PI * 2 + (rng() - 0.5) * 0.28;
      const { x, z } = toWorld(angle, 0.4 + rng() * 2.8);
      if (isPierOrVistaCorridor(x, z)) continue;
      const y = Math.max(OPEN_WORLD_WATER_LEVEL + 0.04, heightfield.getHeight(x, z));
      const yawToCenter = Math.atan2(lake.centerX - x, lake.centerZ - z) + (rng() - 0.5) * 0.65;
      const len = 1.8 + rng() * 2.2;
      const m = new THREE.Matrix4().compose(
        new THREE.Vector3(x, y + 0.12, z),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.PI * 0.48 + 0.12, yawToCenter, (rng() - 0.5) * 0.25)),
        new THREE.Vector3(1, 1, 1)
      );
      barkEntries.push({ geometry: new THREE.CylinderGeometry(0.08, 0.22, len, 6), matrix: m });
    }

    // 3. Shallow Cove Reeds & Cattail Clusters
    const reedClusters = options.isSoftwareGl ? 22 : 42;
    for (let i = 0; i < reedClusters; i++) {
      const angle = (i / reedClusters) * Math.PI * 2 + (rng() - 0.5) * 0.18;
      const { x, z } = toWorld(angle, -1.6 + rng() * 2.8);
      if (isPierOrVistaCorridor(x, z)) continue;
      const sdf = sampleLakeSignedDistance(lake, x, z);
      if (sdf < -4.2) continue;
      const y = heightfield.getHeight(x, z);
      if (y < OPEN_WORLD_WATER_LEVEL - 0.62) continue;
      const blades = 3 + Math.floor(rng() * 3);
      for (let b = 0; b < blades; b++) {
        const bx = x + (rng() - 0.5) * 0.9;
        const bz = z + (rng() - 0.5) * 0.9;
        const h = 0.85 + rng() * 0.95;
        const m = new THREE.Matrix4().compose(
          new THREE.Vector3(bx, Math.max(y, OPEN_WORLD_WATER_LEVEL - 0.2) + h * 0.45, bz),
          new THREE.Quaternion().setFromEuler(new THREE.Euler((rng() - 0.5) * 0.28, rng() * Math.PI, (rng() - 0.5) * 0.28)),
          new THREE.Vector3(1, 1, 1)
        );
        reedEntries.push({ geometry: new THREE.CylinderGeometry(0.02, 0.055, h, 4), matrix: m });
      }
    }

    // 4. Framing Multi-Height Shoreline Trees (silhouettes reflected vividly on the mirror lake!)
    // Leaves scenic clearings open along south approach & NW reflection sightline
    const treeCount = options.isSoftwareGl ? 14 : 22;
    for (let i = 0; i < treeCount; i++) {
      const angle = (i / treeCount) * Math.PI * 2 + (rng() - 0.5) * 0.18;
      const normAngle = ((angle % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      // Leave natural visual clearings at ~90 deg (South pier) and ~205 deg (inflow valley)
      if (Math.abs(normAngle - Math.PI * 0.5) < 0.28) continue;
      if (Math.abs(normAngle - Math.PI * 1.18) < 0.22) continue;

      const extra = 3.8 + rng() * 9.5;
      const { x, z } = toWorld(angle, extra);
      if (isPierOrVistaCorridor(x, z)) continue;
      const y = heightfield.getHeight(x, z);
      if (y < OPEN_WORLD_WATER_LEVEL + 0.22) continue;

      const isTallConifer = rng() < 0.52;
      const trunkH = isTallConifer ? 6.2 + rng() * 4.4 : 3.8 + rng() * 2.8;
      const leanTowardWater = isTallConifer ? 0.04 : 0.18 + rng() * 0.16;
      const yawToLake = Math.atan2(lake.centerX - x, lake.centerZ - z);

      const trunkMat = new THREE.Matrix4().compose(
        new THREE.Vector3(x, y + trunkH * 0.46, z),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(leanTowardWater, yawToLake, (rng() - 0.5) * 0.1)),
        new THREE.Vector3(1, 1, 1)
      );
      barkEntries.push({
        geometry: new THREE.CylinderGeometry(isTallConifer ? 0.16 : 0.22, isTallConifer ? 0.34 : 0.42, trunkH + 0.8, 6),
        matrix: trunkMat,
      });

      const crownX = x + Math.sin(yawToLake) * Math.sin(leanTowardWater) * trunkH * 0.72;
      const crownZ = z + Math.cos(yawToLake) * Math.sin(leanTowardWater) * trunkH * 0.72;
      if (isTallConifer) {
        for (let tier = 0; tier < 3; tier++) {
          const tierY = y + trunkH * (0.48 + tier * 0.24);
          const tierR = (2.8 - tier * 0.65) * (0.85 + rng() * 0.3);
          const tierH = 2.6 - tier * 0.3;
          canopyEntries.push({
            geometry: new THREE.ConeGeometry(tierR, tierH, 7),
            matrix: new THREE.Matrix4().makeTranslation(crownX, tierY, crownZ),
          });
        }
      } else {
        // Layered rounded grove canopy (casts iconic curved silhouette onto mirror reflection)
        const baseR = 2.2 + rng() * 1.1;
        canopyEntries.push({
          geometry: new THREE.DodecahedronGeometry(baseR, 1),
          matrix: new THREE.Matrix4().compose(
            new THREE.Vector3(crownX, y + trunkH * 0.96, crownZ),
            new THREE.Quaternion().setFromEuler(new THREE.Euler(0, rng() * Math.PI, 0)),
            new THREE.Vector3(1.18, 0.74, 1.12)
          ),
        });
        canopyEntries.push({
          geometry: new THREE.DodecahedronGeometry(baseR * 0.68, 1),
          matrix: new THREE.Matrix4().compose(
            new THREE.Vector3(crownX + Math.sin(yawToLake) * 1.2, y + trunkH * 0.84, crownZ + Math.cos(yawToLake) * 1.2),
            new THREE.Quaternion().setFromEuler(new THREE.Euler(0, rng() * Math.PI, 0)),
            new THREE.Vector3(1.05, 0.68, 1.05)
          ),
        });
      }

      this.obstacles.push({ x, z, radius: 0.56 });
    }

    const addMerged = (
      entries: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }>,
      mat: AsciiSurfaceMaterial,
      castShadow: boolean,
      skipNormal = true
    ) => {
      if (entries.length === 0) return;
      const merged = mergeNormalizedGeometries(entries);
      this.disposables.push(merged);
      const mesh = new THREE.Mesh(merged, mat);
      mesh.castShadow = castShadow;
      mesh.receiveShadow = true;
      mesh.userData.skipNormalPass = skipNormal;
      this.group.add(mesh);
    };

    addMerged(rockEntries, this.rockMaterial, true, true);
    addMerged(barkEntries, this.barkMaterial, true, true);
    addMerged(canopyEntries, this.canopyMaterial, true, false);
    addMerged(reedEntries, this.reedMaterial, false, true);
  }

  public setWireframe(wireframe: boolean): void {
    this.rockMaterial.wireframe = wireframe;
    this.barkMaterial.wireframe = wireframe;
    this.canopyMaterial.wireframe = wireframe;
    this.reedMaterial.wireframe = wireframe;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (let i = 0; i < this.disposables.length; i++) {
      this.disposables[i].dispose();
    }
    this.group.clear();
  }
}
