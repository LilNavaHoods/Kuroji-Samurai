import * as THREE from 'three';
import { AsciiSurfaceMaterial, SceneLightRegistry } from '../../graphics/AsciiSurfaceMaterial';
import { mergeNormalizedGeometries } from '../../graphics/EmissiveFxBuilder';
import { SurfaceAtlasBundle } from '../../graphics/GlyphAtlasGenerator';
import { ProceduralTextureLibrary } from '../../graphics/ProceduralTextureLibrary';
import { CylinderObstacle } from '../../gameplay/player/PlayerMovement';
import { WORLD_CHUNK_SIZE } from '../WorldLayout';
import {
  CityBuildingLod,
  appendCityLandmark,
  appendCityLotBuilding,
  createCityBuildingBuckets,
} from './CityBuildingGenerator';
import {
  CITY_DISTRICT_DEFS,
  CityDistrictId,
  CityDistrictPlanner,
  CityLandmarkSpec,
} from './CityDistrictPlanner';
import {
  CityRoadNetwork,
  SIDEWALK_HEIGHT,
} from './CityRoadNetwork';

export interface ImperialCityGeneratorOptions {
  planner: CityDistrictPlanner;
  roadNetwork: CityRoadNetwork;
  lightRegistry: SceneLightRegistry;
  surfaceBundle: SurfaceAtlasBundle;
  pbrTextures: ProceduralTextureLibrary;
  isSoftwareGl?: boolean;
}

export interface CityChunkBuildResult {
  district: CityDistrictId;
  group: THREE.Group;
  disposableGeometries: THREE.BufferGeometry[];
  instancedMeshes: THREE.InstancedMesh[];
  obstacles: CylinderObstacle[];
  shadowCasters: Array<{ x: number; z: number; radius: number; opacity: number; height: number }>;
  lanternPositions: Array<{ x: number; y: number; z: number }>;
  landmarks: CityLandmarkSpec[];
}

const _dummy = new THREE.Object3D();

/**
 * Shared resource manager & per-chunk builder for Kuroji Imperial City (Module 4).
 *
 * - Strictly chunk-scoped (`48 × 48 m` bounds clipping): never loads the whole 1,152 × 1,152 m
 *   city into memory at once.
 * - Uses the existing 3D Surface-Space ASCII material pipeline (`AsciiSurfaceMaterial`) for all
 *   structural architecture, roads, sidewalks, roofs, and viaducts.
 * - Batches geometry per material bucket and uses `InstancedMesh` for streetlamps, bollards,
 *   traffic signal poles, and viaduct piers.
 * - Exposes `setArtificialLightLevel(level)` so Module 5's `DayNightController` drives windows,
 *   neon signage, and streetlamp luminance without duplicating a day/night clock.
 */
export class ImperialCityGenerator {
  public readonly planner: CityDistrictPlanner;
  public readonly roadNetwork: CityRoadNetwork;
  private readonly isSoftwareGl: boolean;

  // Shared 3D ASCII surface materials
  private readonly concreteMaterial: AsciiSurfaceMaterial;
  private readonly metalGlassMaterial: AsciiSurfaceMaterial;
  private readonly roofSlateMaterial: AsciiSurfaceMaterial;
  private readonly crimsonTrimMaterial: AsciiSurfaceMaterial;
  private readonly sidewalkMaterial: AsciiSurfaceMaterial;
  private readonly asphaltMaterial: AsciiSurfaceMaterial;

  // Shared emissive materials scaled cleanly by Day/Night artificialLightLevel
  private readonly windowWarmMaterial: THREE.MeshBasicMaterial;
  private readonly windowCoolMaterial: THREE.MeshBasicMaterial;
  private readonly neonCyanMaterial: THREE.MeshBasicMaterial;
  private readonly neonCrimsonMaterial: THREE.MeshBasicMaterial;
  private readonly neonAmberMaterial: THREE.MeshBasicMaterial;
  private readonly roadMarkMaterial: THREE.MeshBasicMaterial;
  private readonly lampHeadMaterial: THREE.MeshBasicMaterial;

  // Shared instanced base geometries
  private readonly lampPoleGeo: THREE.BufferGeometry;
  private readonly lampHeadGeo: THREE.BufferGeometry;
  private readonly bollardGeo: THREE.BufferGeometry;
  private readonly busShelterGeo: THREE.BufferGeometry;
  private readonly signalGantryGeo: THREE.BufferGeometry;
  private readonly viaductPierGeo: THREE.BufferGeometry;

  private readonly disposables: Array<{ dispose: () => void }> = [];
  private artificialLightLevel = 0.85;
  private disposed = false;

  constructor(options: ImperialCityGeneratorOptions) {
    this.planner = options.planner;
    this.roadNetwork = options.roadNetwork;
    this.isSoftwareGl = options.isSoftwareGl ?? false;

    const stoneAtlas = options.surfaceBundle.stoneAtlas;

    this.concreteMaterial = new AsciiSurfaceMaterial({
      atlas: stoneAtlas,
      lightRegistry: options.lightRegistry,
      preset: 'stonePaver',
      baseColor: 0x424c5c,
      rimColor: 0x7dd3fc,
      rimStrength: 0.36,
      lumScale: 0.56,
      wetSpecularity: 0.52,
      pbrSet: options.pbrTextures.wetFlagstone,
      normalScale: 0.88,
    });

    this.metalGlassMaterial = new AsciiSurfaceMaterial({
      atlas: stoneAtlas,
      lightRegistry: options.lightRegistry,
      preset: 'samuraiDarkIron',
      baseColor: 0x3b536e,
      rimColor: 0x38bdf8,
      rimStrength: 0.58,
      lumScale: 0.62,
      metallicSheen: 0.72,
      wetSpecularity: 0.78,
      pbrSet: options.pbrTextures.wetCobbleStone,
      normalScale: 0.84,
    });

    this.roofSlateMaterial = new AsciiSurfaceMaterial({
      atlas: stoneAtlas,
      lightRegistry: options.lightRegistry,
      preset: 'roofSlate',
      baseColor: 0x263140,
      rimColor: 0x67e8f9,
      rimStrength: 0.44,
      lumScale: 0.50,
      wetSpecularity: 0.64,
      side: THREE.DoubleSide,
      pbrSet: options.pbrTextures.roofTiles,
      normalScale: 0.96,
    });

    this.crimsonTrimMaterial = new AsciiSurfaceMaterial({
      atlas: stoneAtlas,
      lightRegistry: options.lightRegistry,
      preset: 'stonePaver',
      baseColor: 0x9d2b36,
      rimColor: 0xffb84d,
      rimStrength: 0.45,
      lumScale: 0.68,
      wetSpecularity: 0.48,
      pbrSet: options.pbrTextures.darkTimber,
      normalScale: 0.85,
    });

    this.sidewalkMaterial = new AsciiSurfaceMaterial({
      atlas: stoneAtlas,
      lightRegistry: options.lightRegistry,
      preset: 'wetFlagstone',
      baseColor: 0x667688,
      lumScale: 0.52,
      wetSpecularity: 0.72,
      wetPuddleReflect: 0.62,
      pbrSet: options.pbrTextures.wetFlagstone,
      normalScale: 0.86,
    });

    this.asphaltMaterial = new AsciiSurfaceMaterial({
      atlas: stoneAtlas,
      lightRegistry: options.lightRegistry,
      preset: 'wetFlagstone',
      baseColor: 0x202732,
      lumScale: 0.42,
      wetSpecularity: 0.86,
      wetPuddleReflect: 0.88,
      pbrSet: options.pbrTextures.wetCobbleStone,
      normalScale: 0.74,
    });

    this.windowWarmMaterial = new THREE.MeshBasicMaterial({ color: 0xffcf78, toneMapped: false });
    this.windowCoolMaterial = new THREE.MeshBasicMaterial({ color: 0x72d8ff, toneMapped: false });
    this.neonCyanMaterial = new THREE.MeshBasicMaterial({ color: 0x38e4ff, toneMapped: false });
    this.neonCrimsonMaterial = new THREE.MeshBasicMaterial({ color: 0xff426a, toneMapped: false });
    this.neonAmberMaterial = new THREE.MeshBasicMaterial({ color: 0xffb84d, toneMapped: false });
    this.roadMarkMaterial = new THREE.MeshBasicMaterial({
      color: 0x96aab8,
      toneMapped: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    this.lampHeadMaterial = new THREE.MeshBasicMaterial({ color: 0xffe4a8, toneMapped: false });

    // Instanced geometries (centered bottom-pivot so y=0 sits flush on sidewalk/ground)
    this.lampPoleGeo = mergeNormalizedGeometries([
      {
        geometry: new THREE.CylinderGeometry(0.08, 0.13, 4.4, 6),
        matrix: new THREE.Matrix4().makeTranslation(0, 2.2, 0),
      },
      {
        geometry: new THREE.BoxGeometry(1.1, 0.12, 0.16),
        matrix: new THREE.Matrix4().makeTranslation(0.45, 4.32, 0),
      },
    ]);
    this.lampHeadGeo = new THREE.BoxGeometry(0.65, 0.16, 0.30);
    this.lampHeadGeo.translate(0.75, 4.22, 0);

    this.bollardGeo = new THREE.CylinderGeometry(0.11, 0.13, 0.82, 6);
    this.bollardGeo.translate(0, 0.41, 0);

    this.busShelterGeo = mergeNormalizedGeometries([
      {
        geometry: new THREE.BoxGeometry(4.4, 0.18, 2.0),
        matrix: new THREE.Matrix4().makeTranslation(0, 2.75, 0),
      },
      {
        geometry: new THREE.BoxGeometry(4.2, 2.2, 0.14),
        matrix: new THREE.Matrix4().makeTranslation(0, 1.35, -0.82),
      },
      {
        geometry: new THREE.BoxGeometry(0.14, 2.65, 0.14),
        matrix: new THREE.Matrix4().makeTranslation(-2.0, 1.32, 0.72),
      },
      {
        geometry: new THREE.BoxGeometry(0.14, 2.65, 0.14),
        matrix: new THREE.Matrix4().makeTranslation(2.0, 1.32, 0.72),
      },
    ]);

    this.signalGantryGeo = mergeNormalizedGeometries([
      {
        geometry: new THREE.CylinderGeometry(0.11, 0.15, 5.2, 6),
        matrix: new THREE.Matrix4().makeTranslation(0, 2.6, 0),
      },
      {
        geometry: new THREE.BoxGeometry(3.8, 0.22, 0.22),
        matrix: new THREE.Matrix4().makeTranslation(1.8, 5.05, 0),
      },
      {
        geometry: new THREE.BoxGeometry(0.42, 1.0, 0.34),
        matrix: new THREE.Matrix4().makeTranslation(2.8, 4.65, 0),
      },
    ]);

    this.viaductPierGeo = mergeNormalizedGeometries([
      {
        geometry: new THREE.BoxGeometry(1.8, 6.2, 2.2),
        matrix: new THREE.Matrix4().makeTranslation(0, 3.1, 0),
      },
      {
        geometry: new THREE.BoxGeometry(2.6, 0.9, 8.6),
        matrix: new THREE.Matrix4().makeTranslation(0, 5.75, 0),
      },
    ]);

    this.disposables.push(
      this.concreteMaterial,
      this.metalGlassMaterial,
      this.roofSlateMaterial,
      this.crimsonTrimMaterial,
      this.sidewalkMaterial,
      this.asphaltMaterial,
      this.windowWarmMaterial,
      this.windowCoolMaterial,
      this.neonCyanMaterial,
      this.neonCrimsonMaterial,
      this.neonAmberMaterial,
      this.roadMarkMaterial,
      this.lampHeadMaterial,
      this.lampPoleGeo,
      this.lampHeadGeo,
      this.bollardGeo,
      this.busShelterGeo,
      this.signalGantryGeo,
      this.viaductPierGeo
    );

    this.setArtificialLightLevel(this.artificialLightLevel);
  }

  /**
   * Scales window, neon, and streetlamp luminance cleanly for future `DayNightController` (Module 5).
   * Keeps subtle neon accent visible during daytime and vibrant cyberpunk glow at night/storm.
   */
  public setArtificialLightLevel(level: number): void {
    const t = Math.max(0, Math.min(1, level));
    this.artificialLightLevel = t;
    const winScale = 0.24 + t * 0.88;
    const neonScale = 0.45 + t * 0.72;
    this.windowWarmMaterial.color.setRGB(1.0 * winScale, 0.81 * winScale, 0.47 * winScale);
    this.windowCoolMaterial.color.setRGB(0.45 * winScale, 0.85 * winScale, 1.0 * winScale);
    this.neonCyanMaterial.color.setRGB(0.22 * neonScale, 0.90 * neonScale, 1.0 * neonScale);
    this.neonCrimsonMaterial.color.setRGB(1.0 * neonScale, 0.26 * neonScale, 0.42 * neonScale);
    this.neonAmberMaterial.color.setRGB(1.0 * neonScale, 0.72 * neonScale, 0.30 * neonScale);
    this.lampHeadMaterial.color.setRGB(1.0 * (0.35 + t * 0.65), 0.90 * (0.35 + t * 0.65), 0.66 * (0.35 + t * 0.65));
  }

  public setWireframe(wireframe: boolean): void {
    this.concreteMaterial.wireframe = wireframe;
    this.metalGlassMaterial.wireframe = wireframe;
    this.roofSlateMaterial.wireframe = wireframe;
    this.crimsonTrimMaterial.wireframe = wireframe;
    this.sidewalkMaterial.wireframe = wireframe;
    this.asphaltMaterial.wireframe = wireframe;
    this.windowWarmMaterial.wireframe = wireframe;
    this.windowCoolMaterial.wireframe = wireframe;
    this.neonCyanMaterial.wireframe = wireframe;
    this.neonCrimsonMaterial.wireframe = wireframe;
    this.neonAmberMaterial.wireframe = wireframe;
    this.roadMarkMaterial.wireframe = wireframe;
    this.lampHeadMaterial.wireframe = wireframe;
  }

  /**
   * Builds ONLY the roads, sidewalks, crosswalks, rail viaduct, street furniture, buildings,
   * and landmarks that intersect chunk `(chunkX, chunkZ)` (`[minX, maxX] × [minZ, maxZ]`).
   */
  public buildChunk(
    chunkX: number,
    chunkZ: number,
    sampleGroundHeight: (x: number, z: number) => number,
    lod: CityBuildingLod = 'near'
  ): CityChunkBuildResult | null {
    if (this.disposed || !this.planner.intersectsChunk(chunkX, chunkZ)) {
      return null;
    }

    const size = WORLD_CHUNK_SIZE;
    const minX = chunkX * size;
    const minZ = chunkZ * size;
    const maxX = minX + size;
    const maxZ = minZ + size;
    const cx = minX + size * 0.5;
    const cz = minZ + size * 0.5;
    const district = this.planner.getDistrictAt(cx, cz);
    const baseY = sampleGroundHeight(cx, cz);

    const group = new THREE.Group();
    const disposableGeometries: THREE.BufferGeometry[] = [];
    const instancedMeshes: THREE.InstancedMesh[] = [];
    const buckets = createCityBuildingBuckets();

    const sidewalkParts: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
    const asphaltParts: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
    const roadMarkParts: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
    const lampMatrices: THREE.Matrix4[] = [];
    const bollardMatrices: THREE.Matrix4[] = [];
    const busShelterMatrices: THREE.Matrix4[] = [];
    const signalMatrices: THREE.Matrix4[] = [];
    const viaductPierMatrices: THREE.Matrix4[] = [];

    const pushFlat = (
      arr: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }>,
      w: number,
      h: number,
      d: number,
      x: number,
      y: number,
      z: number
    ): void => {
      arr.push({
        geometry: new THREE.BoxGeometry(w, h, d),
        matrix: new THREE.Matrix4().makeTranslation(x, y, z),
      });
    };

    // 1. Roads, Raised Sidewalks, Lane Dashes & Crosswalks clipped strictly to chunk bounds
    const segs = this.roadNetwork.getRoadSegmentsInBounds(minX, minZ, maxX, maxZ);
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (s.tier === 'alley') continue;
      const isX = s.axis === 'x';
      const clippedStart = Math.max(s.start, isX ? minX : minZ);
      const clippedEnd = Math.min(s.end, isX ? maxX : maxZ);
      const segLen = clippedEnd - clippedStart;
      if (segLen < 0.5) continue;

      const mid = (clippedStart + clippedEnd) * 0.5;
      const roadW = s.halfRoadWidth * 2;
      const sw = s.sidewalkWidth;
      const segY = isX ? sampleGroundHeight(mid, s.coord) : sampleGroundHeight(s.coord, mid);

      // Asphalt carriageway slab
      if (isX) {
        pushFlat(asphaltParts, segLen, 0.08, roadW, mid, segY + 0.02, s.coord);
      } else {
        pushFlat(asphaltParts, roadW, 0.08, segLen, s.coord, segY + 0.02, mid);
      }

      // Raised sidewalks flanking both sides of the road (skip Arrival Plaza inner roundabout!)
      for (const side of [-1, 1] as const) {
        const edgeDist = s.halfRoadWidth + sw * 0.5;
        const sx = isX ? mid : s.coord + side * edgeDist;
        const sz = isX ? s.coord + side * edgeDist : mid;
        if (sx * sx + sz * sz < 18 * 18) continue;

        if (isX) {
          pushFlat(sidewalkParts, segLen, SIDEWALK_HEIGHT, sw, mid, segY + SIDEWALK_HEIGHT * 0.5, sz);
        } else {
          pushFlat(sidewalkParts, sw, SIDEWALK_HEIGHT, segLen, sx, segY + SIDEWALK_HEIGHT * 0.5, mid);
        }

        // Instanced streetlamps along outer curb edge of arterials & collectors
        if (s.tier !== 'local' && segLen >= 16) {
          const lampStep = this.isSoftwareGl ? 24 : 18;
          for (let lp = clippedStart + 8; lp <= clippedEnd - 8; lp += lampStep) {
            const lx = isX ? lp : s.coord + side * (s.halfRoadWidth + 0.72);
            const lz = isX ? s.coord + side * (s.halfRoadWidth + 0.72) : lp;
            if (Math.hypot(lx, lz) < 19) continue;
            const rotY = isX ? (side === 1 ? Math.PI * 0.5 : -Math.PI * 0.5) : (side === 1 ? Math.PI : 0);
            _dummy.position.set(lx, segY + SIDEWALK_HEIGHT, lz);
            _dummy.rotation.set(0, rotY, 0);
            _dummy.scale.set(1, 1, 1);
            _dummy.updateMatrix();
            lampMatrices.push(_dummy.matrix.clone());
            buckets.lanternAnchors.push({ x: lx, y: segY + 4.35, z: lz });
          }
        }
      }

      // Dashed centerline lane markings on arterials & collectors
      if (s.tier !== 'local') {
        for (let dp = clippedStart + 3; dp <= clippedEnd - 3; dp += 6) {
          if (Math.hypot(isX ? dp : s.coord, isX ? s.coord : dp) < 20) continue;
          if (isX) pushFlat(roadMarkParts, 2.8, 0.04, 0.22, dp, segY + 0.075, s.coord);
          else pushFlat(roadMarkParts, 0.22, 0.04, 2.8, s.coord, segY + 0.075, dp);
        }
      }
    }

    // 2. Intersections, Zebra Crosswalks, Roundabout Arrival Plaza & Traffic Signals
    const inters = this.roadNetwork.getIntersectionsInBounds(minX, minZ, maxX, maxZ);
    for (let i = 0; i < inters.length; i++) {
      const ix = inters[i];
      const iy = sampleGroundHeight(ix.x, ix.z);

      if (ix.isRoundabout) {
        // Paved Imperial Arrival Plaza floor (flat at ground level, zero step snag at spawn (0, 2)!)
        const plazaGeo = new THREE.CylinderGeometry(18.5, 19.2, 0.10, 24);
        sidewalkParts.push({
          geometry: plazaGeo,
          matrix: new THREE.Matrix4().makeTranslation(ix.x, iy + 0.01, ix.z),
        });
        // Subtle perimeter bollards keeping center square completely open around spawn (0,2)
        for (let b = 0; b < 16; b++) {
          const ang = (b / 16) * Math.PI * 2;
          // Leave N, S, E, W grand crosswalk entrances completely unobstructed
          if (
            Math.abs(Math.cos(ang)) > 0.92 ||
            Math.abs(Math.sin(ang)) > 0.92
          ) {
            continue;
          }
          const bx = ix.x + Math.cos(ang) * 16.2;
          const bz = ix.z + Math.sin(ang) * 16.2;
          _dummy.position.set(bx, iy, bz);
          _dummy.rotation.set(0, 0, 0);
          _dummy.scale.set(1, 1, 1);
          _dummy.updateMatrix();
          bollardMatrices.push(_dummy.matrix.clone());
          buckets.obstacles.push({ x: bx, z: bz, radius: 0.22 });
        }
        continue;
      }

      if (ix.hasCrosswalks) {
        // Zebra stripes on all 4 approaches of the intersection
        for (let st = -3; st <= 3; st++) {
          const off = st * 1.15;
          pushFlat(roadMarkParts, 0.55, 0.04, 2.8, ix.x + off, iy + 0.08, ix.z - ix.halfSpanZ - 1.7);
          pushFlat(roadMarkParts, 0.55, 0.04, 2.8, ix.x + off, iy + 0.08, ix.z + ix.halfSpanZ + 1.7);
          pushFlat(roadMarkParts, 2.8, 0.04, 0.55, ix.x - ix.halfSpanX - 1.7, iy + 0.08, ix.z + off);
          pushFlat(roadMarkParts, 2.8, 0.04, 0.55, ix.x + ix.halfSpanX + 1.7, iy + 0.08, ix.z + off);
        }
      }

      if (ix.hasTrafficSignals && ix.x >= minX && ix.x <= maxX && ix.z >= minZ && ix.z <= maxZ) {
        const sx = ix.x + ix.halfSpanX + 1.1;
        const sz = ix.z + ix.halfSpanZ + 1.1;
        _dummy.position.set(sx, iy + SIDEWALK_HEIGHT, sz);
        _dummy.rotation.set(0, Math.PI, 0);
        _dummy.scale.set(1, 1, 1);
        _dummy.updateMatrix();
        signalMatrices.push(_dummy.matrix.clone());
        buckets.obstacles.push({ x: sx, z: sz, radius: 0.28 });
      }
    }

    // 3. Bus Stop Shelters & Loading Bays
    const stops = this.roadNetwork.getBusStopsInBounds(minX, minZ, maxX, maxZ);
    for (let i = 0; i < stops.length; i++) {
      const st = stops[i];
      if (st.x < minX || st.x > maxX || st.z < minZ || st.z > maxZ) continue;
      const sy = sampleGroundHeight(st.x, st.z);
      _dummy.position.set(st.x, sy + SIDEWALK_HEIGHT, st.z);
      _dummy.rotation.set(0, st.yaw, 0);
      _dummy.scale.set(1, 1, 1);
      _dummy.updateMatrix();
      busShelterMatrices.push(_dummy.matrix.clone());
      buckets.lanternAnchors.push({ x: st.x, y: sy + 2.8, z: st.z });
    }

    // 4. Elevated Transit Viaduct Structure (static Module 7 infrastructure)
    const rails = this.roadNetwork.getTransitSegmentsInBounds(minX, minZ, maxX, maxZ);
    for (let i = 0; i < rails.length; i++) {
      const seg = rails[i];
      const len = seg.x2 - seg.x1;
      const mx = (seg.x1 + seg.x2) * 0.5;
      const ry = sampleGroundHeight(mx, seg.z1);
      // Viaduct girder beam deck
      pushFlat(
        buckets.concrete,
        len + 0.1,
        1.1,
        seg.halfWidth * 2,
        mx,
        ry + seg.deckHeightOffset - 0.55,
        seg.z1
      );
      // Cyan luminous rail guide edge strips
      pushFlat(
        buckets.neonCyan,
        len + 0.1,
        0.24,
        0.22,
        mx,
        ry + seg.deckHeightOffset + 0.12,
        seg.z1 - seg.halfWidth + 0.15
      );
      pushFlat(
        buckets.neonCyan,
        len + 0.1,
        0.24,
        0.22,
        mx,
        ry + seg.deckHeightOffset + 0.12,
        seg.z1 + seg.halfWidth - 0.15
      );
      // Support piers spaced every 24 m (skip center of arterial road intersections!)
      const pierX = Math.round(mx / 24) * 24;
      if (Math.abs(pierX) % 192 !== 0 && pierX >= minX && pierX <= maxX) {
        _dummy.position.set(pierX, ry, seg.z1);
        _dummy.rotation.set(0, 0, 0);
        _dummy.scale.set(1, 1, 1);
        _dummy.updateMatrix();
        viaductPierMatrices.push(_dummy.matrix.clone());
        buckets.obstacles.push({ x: pierX, z: seg.z1, radius: 1.35 });
      }
    }

    // 5. Exclusive Landmarks anchored inside this chunk
    const landmarks = this.planner.getLandmarksInBounds(minX, minZ, maxX, maxZ);
    for (let i = 0; i < landmarks.length; i++) {
      const lm = landmarks[i];
      // Build each landmark once inside its owning center chunk to prevent duplicates
      if (lm.x >= minX && lm.x < maxX && lm.z >= minZ && lm.z < maxZ) {
        appendCityLandmark(lm, sampleGroundHeight(lm.x, lm.z), buckets);
      }
    }

    // 6. Modular District Parcel Buildings inside this chunk
    const lots = this.planner.getBlockLots(chunkX, chunkZ);
    for (let i = 0; i < lots.length; i++) {
      const lot = lots[i];
      if (lot.isPark) {
        // Subtle low park perimeter stone bench plinth (keeps park green & walkable)
        const py = sampleGroundHeight(lot.x, lot.z);
        pushFlat(sidewalkParts, 3.2, 0.42, 0.72, lot.x, py + 0.21, lot.z - 2.2);
        continue;
      }
      const lotBaseY = sampleGroundHeight(lot.x, lot.z);
      appendCityLotBuilding(lot, lotBaseY, lod, buckets);
    }

    // 7. Merge material buckets into minimal chunk draw calls
    const commitBucket = (
      parts: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }>,
      material: THREE.Material,
      castShadow: boolean,
      receiveShadow: boolean,
      skipNormalPass: boolean
    ): void => {
      if (parts.length === 0) return;
      const merged = mergeNormalizedGeometries(parts);
      disposableGeometries.push(merged);
      const mesh = new THREE.Mesh(merged, material);
      mesh.castShadow = castShadow;
      mesh.receiveShadow = receiveShadow;
      if (skipNormalPass) mesh.userData.skipNormalPass = true;
      group.add(mesh);
    };

    commitBucket(asphaltParts, this.asphaltMaterial, false, true, true);
    commitBucket(sidewalkParts, this.sidewalkMaterial, false, true, true);
    commitBucket(roadMarkParts, this.roadMarkMaterial, false, false, true);
    commitBucket(buckets.concrete, this.concreteMaterial, true, true, false);
    commitBucket(buckets.metalGlass, this.metalGlassMaterial, true, true, false);
    commitBucket(buckets.roofSlate, this.roofSlateMaterial, true, true, false);
    commitBucket(buckets.crimsonTrim, this.crimsonTrimMaterial, true, true, true);
    commitBucket(buckets.windowWarm, this.windowWarmMaterial, false, false, true);
    commitBucket(buckets.windowCool, this.windowCoolMaterial, false, false, true);
    commitBucket(buckets.neonCyan, this.neonCyanMaterial, false, false, true);
    commitBucket(buckets.neonCrimson, this.neonCrimsonMaterial, false, false, true);
    commitBucket(buckets.neonAmber, this.neonAmberMaterial, false, false, true);

    // 8. Commit Instanced street furniture
    const commitInstanced = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      matrices: THREE.Matrix4[],
      skipNormalPass = true
    ): void => {
      if (matrices.length === 0) return;
      const im = new THREE.InstancedMesh(geo, mat, matrices.length);
      im.userData.skipNormalPass = skipNormalPass;
      for (let i = 0; i < matrices.length; i++) {
        im.setMatrixAt(i, matrices[i]);
      }
      im.instanceMatrix.needsUpdate = true;
      im.computeBoundingSphere();
      group.add(im);
      instancedMeshes.push(im);
    };

    commitInstanced(this.lampPoleGeo, this.metalGlassMaterial, lampMatrices, true);
    commitInstanced(this.lampHeadGeo, this.lampHeadMaterial, lampMatrices, true);
    commitInstanced(this.bollardGeo, this.concreteMaterial, bollardMatrices, true);
    commitInstanced(this.busShelterGeo, this.metalGlassMaterial, busShelterMatrices, true);
    commitInstanced(this.signalGantryGeo, this.metalGlassMaterial, signalMatrices, true);
    commitInstanced(this.viaductPierGeo, this.concreteMaterial, viaductPierMatrices, false);

    // Ensure valid district metadata on group for debugging & tests
    group.userData.cityDistrict = district;
    group.userData.cityDistrictName = CITY_DISTRICT_DEFS[district].displayName;
    group.userData.chunkBaseY = baseY;

    return {
      district,
      group,
      disposableGeometries,
      instancedMeshes,
      obstacles: buckets.obstacles,
      shadowCasters: buckets.shadowCasters,
      lanternPositions: buckets.lanternAnchors,
      landmarks,
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (let i = 0; i < this.disposables.length; i++) {
      this.disposables[i].dispose();
    }
  }
}
