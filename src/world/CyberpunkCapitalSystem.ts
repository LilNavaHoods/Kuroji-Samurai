import * as THREE from 'three';
import { AsciiSurfaceMaterial, SceneLightRegistry } from '../graphics/AsciiSurfaceMaterial';
import { mergeNormalizedGeometries } from '../graphics/EmissiveFxBuilder';
import { SurfaceAtlasBundle } from '../graphics/GlyphAtlasGenerator';
import { ProceduralTextureLibrary } from '../graphics/ProceduralTextureLibrary';
import { CylinderObstacle } from '../gameplay/player/PlayerMovement';
import { CAPITAL_GROUND_Y, CAPITAL_RADIUS, CAPITAL_RING_ROAD_RADIUS } from './TerrainHeightfield';

/**
 * @deprecated Legacy pre-Module 4/7 capital prototype retained only for reference.
 * Active world generation and mobility use `ImperialCityGenerator`, `CityRoadNetwork`,
 * `TrafficSystem`, `PublicTransitSystem`, and `BoatSystem`.
 */
export interface CyberpunkCapitalOptions {
  lightRegistry: SceneLightRegistry;
  surfaceBundle: SurfaceAtlasBundle;
  pbrTextures: ProceduralTextureLibrary;
  isSoftwareGl?: boolean;
}

interface VehicleAgent {
  mode: 'ns' | 'ew' | 'ring';
  laneOffset: number;
  dir: 1 | -1;
  pos: number; // linear coordinate (-80..80) or ring angle (0..2PI)
  speed: number;
  maxSpeed: number;
  x: number;
  z: number;
  yaw: number;
  length: number;
  width: number;
  colorIndex: number;
}

interface SidewalkPedestrian {
  axis: 'ns' | 'ew';
  sideSign: 1 | -1;
  laneCoord: number;
  pos: number;
  dir: 1 | -1;
  speed: number;
  stridePhase: number;
}

interface CapitalTowerSpec {
  x: number;
  z: number;
  w: number;
  d: number;
  h: number;
  neonColorHex: number;
  hasSpire: boolean;
}

const _dummy = new THREE.Object3D();
const _tmpColor = new THREE.Color();

// Neo-Imperial Cyberpunk skyline layout:
// Inner SE tower intentionally pushed outward to (33, 31) so the isometric camera (+X,+Y,+Z)
// ALWAYS has a completely clear, dramatic view of spawn (0,2), crosswalks, and central shrine.
const CAPITAL_TOWERS: readonly CapitalTowerSpec[] = [
  // NW inner/mid district (background backdrop for isometric camera!)
  { x: -19, z: -19, w: 8.5, d: 8.5, h: 24, neonColorHex: 0x38bdf8, hasSpire: true },
  { x: -34, z: -18, w: 9.0, d: 8.0, h: 29, neonColorHex: 0xf43f5e, hasSpire: true },
  { x: -18, z: -36, w: 8.5, d: 9.0, h: 32, neonColorHex: 0x22d3ee, hasSpire: true },
  { x: -38, z: -36, w: 10.0, d: 10.0, h: 36, neonColorHex: 0xa855f7, hasSpire: true },
  // NE district (behind starter shrine courtyard at 11.5, -13.5)
  { x: 35, z: -19, w: 8.5, d: 8.5, h: 25, neonColorHex: 0xf59e0b, hasSpire: true },
  { x: 18, z: -37, w: 9.0, d: 8.5, h: 28, neonColorHex: 0x38bdf8, hasSpire: true },
  { x: 38, z: -37, w: 9.5, d: 9.5, h: 34, neonColorHex: 0xf43f5e, hasSpire: true },
  // SW district
  { x: -19, z: 35, w: 8.5, d: 8.5, h: 22, neonColorHex: 0x22d3ee, hasSpire: false },
  { x: -36, z: 18, w: 8.5, d: 8.5, h: 26, neonColorHex: 0xf59e0b, hasSpire: true },
  { x: -38, z: 36, w: 9.5, d: 9.5, h: 28, neonColorHex: 0x38bdf8, hasSpire: true },
  // SE outer district (pushed outward so spawn crossing stays framed cleanly)
  { x: 33, z: 31, w: 8.0, d: 8.0, h: 19, neonColorHex: 0xf43f5e, hasSpire: false },
  { x: 42, z: 17, w: 8.5, d: 8.5, h: 23, neonColorHex: 0x22d3ee, hasSpire: false },
  { x: 17, z: 42, w: 8.5, d: 8.5, h: 21, neonColorHex: 0xa855f7, hasSpire: false },
  // Outer ring boulevard sentinel towers
  { x: -64, z: -20, w: 9.0, d: 9.0, h: 24, neonColorHex: 0x38bdf8, hasSpire: true },
  { x: 64, z: -20, w: 9.0, d: 9.0, h: 24, neonColorHex: 0xf43f5e, hasSpire: true },
  { x: -20, z: -64, w: 9.0, d: 9.0, h: 27, neonColorHex: 0x22d3ee, hasSpire: true },
  { x: 20, z: -64, w: 9.0, d: 9.0, h: 25, neonColorHex: 0xf59e0b, hasSpire: true },
  { x: -64, z: 22, w: 8.5, d: 8.5, h: 21, neonColorHex: 0xa855f7, hasSpire: false },
  { x: 64, z: 22, w: 8.5, d: 8.5, h: 20, neonColorHex: 0x38bdf8, hasSpire: false },
];

const MONORAIL_RADIUS = 46.0;
const MONORAIL_HEIGHT = CAPITAL_GROUND_Y + 5.8;

/**
 * Batched Cyberpunk Imperial Capital centered at (0, 0):
 * - Neo-imperial tiered skyscrapers + holographic glyph billboards + neon Torii gates
 * - Raised pedestrian sidewalks, zebra crosswalks, cycling intersection traffic lights & streetlamps
 * - Circular elevated public transit monorail (`r = 46m`) with 2 stations & 2 articulated 3-car trains
 * - 14 lane-respecting autonomous vehicles (obeying traffic lights + yielding to player)
 * - 12 sidewalk pedestrians strolling along the central avenues
 * - Strictly batched via merged geometries & `InstancedMesh` (<= 14 total draw calls!).
 */
export class CyberpunkCapitalSystem {
  public readonly group = new THREE.Group();
  public readonly obstacles: CylinderObstacle[] = [];

  private readonly towerMaterial: AsciiSurfaceMaterial;
  private readonly sidewalkMaterial: AsciiSurfaceMaterial;
  private readonly roofAccentMaterial: AsciiSurfaceMaterial;
  private readonly neonCyanMaterial: THREE.MeshBasicMaterial;
  private readonly neonCrimsonMaterial: THREE.MeshBasicMaterial;
  private readonly neonAmberMaterial: THREE.MeshBasicMaterial;
  private readonly crosswalkMaterial: THREE.MeshBasicMaterial;
  private readonly vehicleBodyMaterial: AsciiSurfaceMaterial;
  private readonly vehicleGlowMaterial: THREE.MeshBasicMaterial;
  private readonly trafficGreenMat: THREE.MeshBasicMaterial;
  private readonly trafficRedMat: THREE.MeshBasicMaterial;
  private readonly pedMaterial: AsciiSurfaceMaterial;

  private readonly vehicleBodyMesh: THREE.InstancedMesh;
  private readonly vehicleHeadlightMesh: THREE.InstancedMesh;
  private readonly trainBodyMesh: THREE.InstancedMesh;
  private readonly trainGlowMesh: THREE.InstancedMesh;
  private readonly pedMesh: THREE.InstancedMesh;
  private readonly trafficNsLightMesh: THREE.Mesh;
  private readonly trafficEwLightMesh: THREE.Mesh;

  private readonly vehicles: VehicleAgent[] = [];
  private readonly pedestrians: SidewalkPedestrian[] = [];
  private readonly neonLightAnchors: Array<{ x: number; y: number; z: number; color: number }> = [];
  private readonly disposables: Array<{ dispose: () => void }> = [];

  private trafficPhase = 0;
  private nsGreen = true;
  private monorailAngle = 0;
  private artificialLightLevel = 0.85;
  private disposed = false;

  constructor(options: CyberpunkCapitalOptions) {
    const stoneAtlas = options.surfaceBundle.stoneAtlas;
    const isSoftwareGl = options.isSoftwareGl ?? false;

    this.towerMaterial = new AsciiSurfaceMaterial({
      atlas: stoneAtlas,
      lightRegistry: options.lightRegistry,
      preset: 'stonePaver',
      baseColor: 0x3b4a5e,
      rimColor: 0x7dd3fc,
      rimStrength: 0.42,
      lumScale: 0.56,
      wetSpecularity: 0.58,
      pbrSet: options.pbrTextures.wetFlagstone,
      normalScale: 0.92,
    });

    this.sidewalkMaterial = new AsciiSurfaceMaterial({
      atlas: stoneAtlas,
      lightRegistry: options.lightRegistry,
      preset: 'wetFlagstone',
      baseColor: 0x627386,
      lumScale: 0.48,
      wetSpecularity: 0.72,
      wetPuddleReflect: 0.65,
      pbrSet: options.pbrTextures.wetFlagstone,
      normalScale: 0.85,
    });

    this.roofAccentMaterial = new AsciiSurfaceMaterial({
      atlas: stoneAtlas,
      lightRegistry: options.lightRegistry,
      preset: 'roofSlate',
      baseColor: 0x263242,
      rimColor: 0x38bdf8,
      rimStrength: 0.52,
      lumScale: 0.52,
      pbrSet: options.pbrTextures.roofTiles,
    });

    this.vehicleBodyMaterial = new AsciiSurfaceMaterial({
      atlas: stoneAtlas,
      lightRegistry: options.lightRegistry,
      preset: 'samuraiDarkIron',
      surfaceRole: 'character',
      baseColor: 0x8ea8c4,
      rimColor: 0x38bdf8,
      rimStrength: 0.76,
      lumScale: 0.86,
      metallicSheen: 0.72,
    });

    this.pedMaterial = new AsciiSurfaceMaterial({
      atlas: options.surfaceBundle.heroAtlas,
      lightRegistry: options.lightRegistry,
      preset: 'npcSilver',
      surfaceRole: 'character',
      baseColor: 0x9ec5e6,
      rimColor: 0x67e8f9,
      lumScale: 0.92,
    });

    this.neonCyanMaterial = new THREE.MeshBasicMaterial({ color: 0x38e4ff, toneMapped: false });
    this.neonCrimsonMaterial = new THREE.MeshBasicMaterial({ color: 0xff426a, toneMapped: false });
    this.neonAmberMaterial = new THREE.MeshBasicMaterial({ color: 0xffb84d, toneMapped: false });
    this.crosswalkMaterial = new THREE.MeshBasicMaterial({ color: 0x7b90a6, toneMapped: false });
    this.vehicleGlowMaterial = new THREE.MeshBasicMaterial({ color: 0x7df3ff, toneMapped: false });
    this.trafficGreenMat = new THREE.MeshBasicMaterial({ color: 0x34d399, toneMapped: false });
    this.trafficRedMat = new THREE.MeshBasicMaterial({ color: 0xf43f5e, toneMapped: false });

    this.disposables.push(
      this.towerMaterial,
      this.sidewalkMaterial,
      this.roofAccentMaterial,
      this.vehicleBodyMaterial,
      this.pedMaterial,
      this.neonCyanMaterial,
      this.neonCrimsonMaterial,
      this.neonAmberMaterial,
      this.crosswalkMaterial,
      this.vehicleGlowMaterial,
      this.trafficGreenMat,
      this.trafficRedMat
    );

    // 1. Build merged static architecture (skyscrapers, monorail viaduct, stations, neon Torii gates)
    this.buildStaticArchitecture();

    // 2. Build raised sidewalks, zebra crosswalks, streetlamps & traffic signal gantries
    const { nsMesh, ewMesh } = this.buildStreetsAndSignals();
    this.trafficNsLightMesh = nsMesh;
    this.trafficEwLightMesh = ewMesh;

    // 3. Instanced Autonomous Vehicles (14 vehicles respecting N-S, E-W & ring boulevard lanes)
    const vehicleCount = isSoftwareGl ? 10 : 14;
    const carGeo = this.buildVehicleGeometry();
    const carGlowGeo = new THREE.BoxGeometry(1.56, 0.22, 3.35);
    carGlowGeo.translate(0, 0.42, 0);
    this.disposables.push(carGeo, carGlowGeo);

    this.vehicleBodyMesh = new THREE.InstancedMesh(carGeo, this.vehicleBodyMaterial, vehicleCount);
    this.vehicleHeadlightMesh = new THREE.InstancedMesh(
      carGlowGeo,
      this.vehicleGlowMaterial,
      vehicleCount
    );
    this.vehicleBodyMesh.castShadow = true;
    this.vehicleHeadlightMesh.userData.skipNormalPass = true;
    this.group.add(this.vehicleBodyMesh, this.vehicleHeadlightMesh);

    this.initVehicles(vehicleCount);

    // 4. Instanced Articulated Elevated Public Transit Monorail (2 trains x 3 cars = 6 instances)
    const trainCarGeo = new THREE.BoxGeometry(2.3, 2.2, 6.2);
    const trainStripGeo = new THREE.BoxGeometry(2.42, 0.46, 5.8);
    this.disposables.push(trainCarGeo, trainStripGeo);
    this.trainBodyMesh = new THREE.InstancedMesh(trainCarGeo, this.vehicleBodyMaterial, 6);
    this.trainGlowMesh = new THREE.InstancedMesh(trainStripGeo, this.neonCyanMaterial, 6);
    this.trainGlowMesh.userData.skipNormalPass = true;
    this.group.add(this.trainBodyMesh, this.trainGlowMesh);

    // 5. Instanced Sidewalk Cyber-Pedestrians (12 pedestrians strolling raised sidewalks)
    const pedCount = isSoftwareGl ? 8 : 12;
    const pedGeo = this.buildPedestrianGeometry();
    this.disposables.push(pedGeo);
    this.pedMesh = new THREE.InstancedMesh(pedGeo, this.pedMaterial, pedCount);
    this.pedMesh.userData.skipNormalPass = true;
    this.group.add(this.pedMesh);
    this.initPedestrians(pedCount);
  }

  private buildVehicleGeometry(): THREE.BufferGeometry {
    const entries: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
    // Sleek cyber-sedan lower chassis + tapered cabin
    const chassis = new THREE.BoxGeometry(1.64, 0.56, 3.45);
    entries.push({ geometry: chassis, matrix: new THREE.Matrix4().makeTranslation(0, 0.48, 0) });
    const cabin = new THREE.BoxGeometry(1.38, 0.48, 1.85);
    entries.push({ geometry: cabin, matrix: new THREE.Matrix4().makeTranslation(0, 0.96, -0.15) });
    return mergeNormalizedGeometries(entries);
  }

  private buildPedestrianGeometry(): THREE.BufferGeometry {
    const entries: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
    const coat = new THREE.CylinderGeometry(0.18, 0.28, 1.15, 6);
    entries.push({ geometry: coat, matrix: new THREE.Matrix4().makeTranslation(0, 0.62, 0) });
    const head = new THREE.SphereGeometry(0.16, 6, 5);
    entries.push({ geometry: head, matrix: new THREE.Matrix4().makeTranslation(0, 1.36, 0) });
    const visorHat = new THREE.ConeGeometry(0.32, 0.14, 6);
    entries.push({ geometry: visorHat, matrix: new THREE.Matrix4().makeTranslation(0, 1.48, 0) });
    return mergeNormalizedGeometries(entries);
  }

  private buildStaticArchitecture(): void {
    const bodyEntries: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
    const roofEntries: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
    const cyanEntries: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
    const crimsonEntries: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
    const amberEntries: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];

    const pushNeon = (hex: number, geo: THREE.BufferGeometry, mat: THREE.Matrix4): void => {
      if (hex === 0xf43f5e || hex === 0xa855f7) crimsonEntries.push({ geometry: geo, matrix: mat });
      else if (hex === 0xf59e0b) amberEntries.push({ geometry: geo, matrix: mat });
      else cyanEntries.push({ geometry: geo, matrix: mat });
    };

    // Tiered Neo-Imperial Cyberpunk Skyscrapers + Holo-Billboards
    for (let i = 0; i < CAPITAL_TOWERS.length; i++) {
      const t = CAPITAL_TOWERS[i];
      const baseH = t.h * 0.58;
      const upperH = t.h * 0.42;

      bodyEntries.push({
        geometry: new THREE.BoxGeometry(t.w, baseH, t.d),
        matrix: new THREE.Matrix4().makeTranslation(t.x, CAPITAL_GROUND_Y + baseH * 0.5, t.z),
      });
      bodyEntries.push({
        geometry: new THREE.BoxGeometry(t.w * 0.72, upperH, t.d * 0.72),
        matrix: new THREE.Matrix4().makeTranslation(
          t.x,
          CAPITAL_GROUND_Y + baseH + upperH * 0.5,
          t.z
        ),
      });

      // Flared Neo-Edo pagoda roof eaves separating lower & upper tower tiers
      roofEntries.push({
        geometry: new THREE.BoxGeometry(t.w + 1.4, 0.55, t.d + 1.4),
        matrix: new THREE.Matrix4().makeTranslation(t.x, CAPITAL_GROUND_Y + baseH + 0.25, t.z),
      });
      roofEntries.push({
        geometry: new THREE.BoxGeometry(t.w * 0.86, 0.55, t.d * 0.86),
        matrix: new THREE.Matrix4().makeTranslation(t.x, CAPITAL_GROUND_Y + t.h + 0.25, t.z),
      });

      if (t.hasSpire) {
        roofEntries.push({
          geometry: new THREE.CylinderGeometry(0.14, 0.45, 5.2, 6),
          matrix: new THREE.Matrix4().makeTranslation(t.x, CAPITAL_GROUND_Y + t.h + 2.8, t.z),
        });
      }

      // Luminous vertical neon trim + horizontal holo-sign strip facing the central avenues
      const signY = CAPITAL_GROUND_Y + baseH * 0.72;
      const signGeo = new THREE.BoxGeometry(t.w + 0.28, 1.05, 0.28);
      pushNeon(
        t.neonColorHex,
        signGeo,
        new THREE.Matrix4().makeTranslation(t.x, signY, t.z + (t.z < 0 ? t.d * 0.5 + 0.12 : -t.d * 0.5 - 0.12))
      );

      // Vertical glowing window accent bar along front-facing corner
      const vertGeo = new THREE.BoxGeometry(0.32, t.h * 0.76, 0.32);
      pushNeon(
        t.neonColorHex,
        vertGeo,
        new THREE.Matrix4().makeTranslation(
          t.x + (t.x < 0 ? t.w * 0.48 : -t.w * 0.48),
          CAPITAL_GROUND_Y + t.h * 0.44,
          t.z + (t.z < 0 ? t.d * 0.48 : -t.d * 0.48)
        )
      );

      this.obstacles.push({ x: t.x, z: t.z, radius: Math.max(t.w, t.d) * 0.56 });
      this.neonLightAnchors.push({
        x: t.x + (t.x < 0 ? t.w * 0.58 : -t.w * 0.58),
        y: CAPITAL_GROUND_Y + 4.4,
        z: t.z + (t.z < 0 ? t.d * 0.58 : -t.d * 0.58),
        color: t.neonColorHex,
      });
    }

    // 4 Iconic Cyber-Torii Gates straddling the 4 cardinal approaches into the Imperial Capital
    const gatePositions: ReadonlyArray<{ x: number; z: number; rotY: number; color: number }> = [
      { x: 0, z: -76, rotY: 0, color: 0xf43f5e },
      { x: 0, z: 76, rotY: 0, color: 0x38bdf8 },
      { x: 76, z: 0, rotY: Math.PI * 0.5, color: 0xf43f5e },
      { x: -76, z: 0, rotY: Math.PI * 0.5, color: 0xf59e0b },
    ];
    for (let i = 0; i < gatePositions.length; i++) {
      const g = gatePositions[i];
      const baseMat = new THREE.Matrix4()
        .makeTranslation(g.x, CAPITAL_GROUND_Y, g.z)
        .multiply(new THREE.Matrix4().makeRotationY(g.rotY));
      for (const side of [-5.2, 5.2]) {
        const pillarMat = baseMat.clone().multiply(new THREE.Matrix4().makeTranslation(side, 4.4, 0));
        roofEntries.push({ geometry: new THREE.CylinderGeometry(0.42, 0.52, 8.8, 8), matrix: pillarMat });
        // World-space obstacle for gate pillar
        const px = g.x + Math.cos(g.rotY) * side;
        const pz = g.z - Math.sin(g.rotY) * side;
        this.obstacles.push({ x: px, z: pz, radius: 0.72 });
      }
      const lintelMat = baseMat.clone().multiply(new THREE.Matrix4().makeTranslation(0, 8.8, 0));
      roofEntries.push({ geometry: new THREE.BoxGeometry(13.2, 0.9, 1.3), matrix: lintelMat });
      const neonBarMat = baseMat.clone().multiply(new THREE.Matrix4().makeTranslation(0, 7.6, 0));
      pushNeon(g.color, new THREE.BoxGeometry(11.6, 0.34, 0.55), neonBarMat);
      this.neonLightAnchors.push({ x: g.x, y: CAPITAL_GROUND_Y + 6.2, z: g.z, color: g.color });
    }

    // Elevated Public Transit Monorail Viaduct Ring (r = 46m, 24 segmented spans + piers + 2 stations)
    const segs = 28;
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2;
      const a1 = ((i + 1) / segs) * Math.PI * 2;
      const midA = (a0 + a1) * 0.5;
      const segLen = 2 * MONORAIL_RADIUS * Math.sin(Math.PI / segs) + 0.35;
      const mx = Math.cos(midA) * MONORAIL_RADIUS;
      const mz = Math.sin(midA) * MONORAIL_RADIUS;
      const mat = new THREE.Matrix4()
        .makeTranslation(mx, MONORAIL_HEIGHT - 1.25, mz)
        .multiply(new THREE.Matrix4().makeRotationY(-midA));
      bodyEntries.push({ geometry: new THREE.BoxGeometry(1.5, 0.75, segLen), matrix: mat });

      // Glowing underside transit guideway strip
      const railGlowMat = new THREE.Matrix4()
        .makeTranslation(mx, MONORAIL_HEIGHT - 1.66, mz)
        .multiply(new THREE.Matrix4().makeRotationY(-midA));
      cyanEntries.push({ geometry: new THREE.BoxGeometry(0.32, 0.14, segLen), matrix: railGlowMat });

      // Support piers every 2 segments (skipping cardinal highway centerlines!)
      if (i % 2 === 0 && Math.abs(mx) > 7.5 && Math.abs(mz) > 7.5) {
        const pierH = MONORAIL_HEIGHT - 1.5 - CAPITAL_GROUND_Y;
        bodyEntries.push({
          geometry: new THREE.CylinderGeometry(0.48, 0.65, pierH, 6),
          matrix: new THREE.Matrix4().makeTranslation(mx, CAPITAL_GROUND_Y + pierH * 0.5, mz),
        });
        this.obstacles.push({ x: mx, z: mz, radius: 0.8 });
      }
    }

    // Two Elevated Transit Stations (North & West-South ring hubs)
    const stations = [
      { x: 0, z: -MONORAIL_RADIUS, rotY: Math.PI * 0.5 },
      { x: -MONORAIL_RADIUS, z: 0, rotY: 0 },
    ];
    for (let i = 0; i < stations.length; i++) {
      const st = stations[i];
      const sm = new THREE.Matrix4()
        .makeTranslation(st.x, MONORAIL_HEIGHT + 0.4, st.z)
        .multiply(new THREE.Matrix4().makeRotationY(st.rotY));
      roofEntries.push({
        geometry: new THREE.BoxGeometry(4.6, 0.5, 13.5),
        matrix: sm.clone().multiply(new THREE.Matrix4().makeTranslation(0, 2.2, 0)),
      });
      bodyEntries.push({
        geometry: new THREE.BoxGeometry(5.2, 0.5, 14.0),
        matrix: sm.clone().multiply(new THREE.Matrix4().makeTranslation(0, -1.6, 0)),
      });
      amberEntries.push({
        geometry: new THREE.BoxGeometry(4.9, 0.28, 12.8),
        matrix: sm.clone().multiply(new THREE.Matrix4().makeTranslation(0, 1.9, 0)),
      });
    }

    const addMerged = (
      entries: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }>,
      mat: THREE.Material,
      castShadow: boolean,
      skipNormal = false
    ): void => {
      if (entries.length === 0) return;
      const geo = mergeNormalizedGeometries(entries);
      this.disposables.push(geo);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = castShadow;
      mesh.receiveShadow = true;
      if (skipNormal) mesh.userData.skipNormalPass = true;
      this.group.add(mesh);
    };

    addMerged(bodyEntries, this.towerMaterial, true, false);
    addMerged(roofEntries, this.roofAccentMaterial, true, false);
    addMerged(cyanEntries, this.neonCyanMaterial, false, true);
    addMerged(crimsonEntries, this.neonCrimsonMaterial, false, true);
    addMerged(amberEntries, this.neonAmberMaterial, false, true);
  }

  private buildStreetsAndSignals(): { nsMesh: THREE.Mesh; ewMesh: THREE.Mesh } {
    const sidewalkEntries: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
    const crosswalkEntries: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
    const poleEntries: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
    const lampGlowEntries: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];

    // Raised pedestrian sidewalks bordering the central N-S and E-W avenues (calçadas)
    const sidewalkSpans: ReadonlyArray<[number, number]> = [
      [-74, -9],
      [9, 74],
    ];
    for (const [start, end] of sidewalkSpans) {
      const len = end - start;
      const mid = (start + end) * 0.5;
      for (const side of [-6.6, 6.6]) {
        // Alongside N-S avenue
        sidewalkEntries.push({
          geometry: new THREE.BoxGeometry(2.6, 0.16, len),
          matrix: new THREE.Matrix4().makeTranslation(side, CAPITAL_GROUND_Y + 0.08, mid),
        });
        // Alongside E-W avenue
        sidewalkEntries.push({
          geometry: new THREE.BoxGeometry(len, 0.16, 2.6),
          matrix: new THREE.Matrix4().makeTranslation(mid, CAPITAL_GROUND_Y + 0.08, side),
        });
      }
    }

    // Zebra crosswalk stripes around the central intersection (0, 0)
    const stripeOffsets = [-3.6, -2.4, -1.2, 0, 1.2, 2.4, 3.6];
    for (const off of stripeOffsets) {
      // North & South crosswalks
      crosswalkEntries.push({
        geometry: new THREE.BoxGeometry(0.55, 0.04, 2.2),
        matrix: new THREE.Matrix4().makeTranslation(off, CAPITAL_GROUND_Y + 0.03, -7.2),
      });
      crosswalkEntries.push({
        geometry: new THREE.BoxGeometry(0.55, 0.04, 2.2),
        matrix: new THREE.Matrix4().makeTranslation(off, CAPITAL_GROUND_Y + 0.03, 7.2),
      });
      // East & West crosswalks
      crosswalkEntries.push({
        geometry: new THREE.BoxGeometry(2.2, 0.04, 0.55),
        matrix: new THREE.Matrix4().makeTranslation(-7.2, CAPITAL_GROUND_Y + 0.03, off),
      });
      crosswalkEntries.push({
        geometry: new THREE.BoxGeometry(2.2, 0.04, 0.55),
        matrix: new THREE.Matrix4().makeTranslation(7.2, CAPITAL_GROUND_Y + 0.03, off),
      });
    }

    // Cyber streetlamps along N-S and E-W sidewalks
    const lampCoords = [-62, -40, -18, 18, 40, 62];
    for (const c of lampCoords) {
      for (const side of [-6.8, 6.8]) {
        // N-S lamps
        poleEntries.push({
          geometry: new THREE.CylinderGeometry(0.09, 0.13, 4.8, 6),
          matrix: new THREE.Matrix4().makeTranslation(side, CAPITAL_GROUND_Y + 2.4, c),
        });
        lampGlowEntries.push({
          geometry: new THREE.BoxGeometry(0.62, 0.18, 0.34),
          matrix: new THREE.Matrix4().makeTranslation(
            side + (side > 0 ? -0.35 : 0.35),
            CAPITAL_GROUND_Y + 4.78,
            c
          ),
        });
        // E-W lamps
        poleEntries.push({
          geometry: new THREE.CylinderGeometry(0.09, 0.13, 4.8, 6),
          matrix: new THREE.Matrix4().makeTranslation(c, CAPITAL_GROUND_Y + 2.4, side),
        });
        lampGlowEntries.push({
          geometry: new THREE.BoxGeometry(0.34, 0.18, 0.62),
          matrix: new THREE.Matrix4().makeTranslation(
            c,
            CAPITAL_GROUND_Y + 4.78,
            side + (side > 0 ? -0.35 : 0.35)
          ),
        });
      }
    }

    // 4 Traffic light poles at central crossing corners
    const corners: ReadonlyArray<[number, number]> = [
      [-6.8, -6.8],
      [6.8, -6.8],
      [-6.8, 6.8],
      [6.8, 6.8],
    ];
    for (const [cx, cz] of corners) {
      poleEntries.push({
        geometry: new THREE.CylinderGeometry(0.11, 0.14, 4.4, 6),
        matrix: new THREE.Matrix4().makeTranslation(cx, CAPITAL_GROUND_Y + 2.2, cz),
      });
      this.obstacles.push({ x: cx, z: cz, radius: 0.32 });
    }

    const sidewalkGeo = mergeNormalizedGeometries(sidewalkEntries);
    const crosswalkGeo = mergeNormalizedGeometries(crosswalkEntries);
    const poleGeo = mergeNormalizedGeometries(poleEntries);
    const lampGlowGeo = mergeNormalizedGeometries(lampGlowEntries);
    this.disposables.push(sidewalkGeo, crosswalkGeo, poleGeo, lampGlowGeo);

    const sidewalkMesh = new THREE.Mesh(sidewalkGeo, this.sidewalkMaterial);
    sidewalkMesh.receiveShadow = true;
    const crosswalkMesh = new THREE.Mesh(crosswalkGeo, this.crosswalkMaterial);
    crosswalkMesh.userData.skipNormalPass = true;
    const poleMesh = new THREE.Mesh(poleGeo, this.roofAccentMaterial);
    poleMesh.userData.skipNormalPass = true;
    const lampGlowMesh = new THREE.Mesh(lampGlowGeo, this.neonAmberMaterial);
    lampGlowMesh.userData.skipNormalPass = true;
    this.group.add(sidewalkMesh, crosswalkMesh, poleMesh, lampGlowMesh);

    // Dynamic Traffic Light Heads (2 meshes whose material swaps red/green on cycle!)
    const nsSignalGeo = mergeNormalizedGeometries([
      {
        geometry: new THREE.BoxGeometry(0.45, 0.72, 0.45),
        matrix: new THREE.Matrix4().makeTranslation(-6.8, CAPITAL_GROUND_Y + 4.4, -6.8),
      },
      {
        geometry: new THREE.BoxGeometry(0.45, 0.72, 0.45),
        matrix: new THREE.Matrix4().makeTranslation(6.8, CAPITAL_GROUND_Y + 4.4, 6.8),
      },
    ]);
    const ewSignalGeo = mergeNormalizedGeometries([
      {
        geometry: new THREE.BoxGeometry(0.45, 0.72, 0.45),
        matrix: new THREE.Matrix4().makeTranslation(6.8, CAPITAL_GROUND_Y + 4.4, -6.8),
      },
      {
        geometry: new THREE.BoxGeometry(0.45, 0.72, 0.45),
        matrix: new THREE.Matrix4().makeTranslation(-6.8, CAPITAL_GROUND_Y + 4.4, 6.8),
      },
    ]);
    this.disposables.push(nsSignalGeo, ewSignalGeo);

    const nsMesh = new THREE.Mesh(nsSignalGeo, this.trafficGreenMat);
    const ewMesh = new THREE.Mesh(ewSignalGeo, this.trafficRedMat);
    nsMesh.userData.skipNormalPass = true;
    ewMesh.userData.skipNormalPass = true;
    this.group.add(nsMesh, ewMesh);

    return { nsMesh, ewMesh };
  }

  private initVehicles(count: number): void {
    const palette = [0x60a5fa, 0xf43f5e, 0xfbbf24, 0x34d399, 0xa78bfa, 0x38bdf8];
    for (let i = 0; i < count; i++) {
      const mode: VehicleAgent['mode'] = i < 4 ? 'ns' : i < 8 ? 'ew' : 'ring';
      const dir: 1 | -1 = i % 2 === 0 ? 1 : -1;
      const laneOffset = mode === 'ring' ? (dir === 1 ? CAPITAL_RING_ROAD_RADIUS + 2.2 : CAPITAL_RING_ROAD_RADIUS - 2.2) : dir * 2.4;
      const pos =
        mode === 'ring'
          ? ((i - 8) / Math.max(1, count - 8)) * Math.PI * 2
          : -68 + ((i % 4) * 42);
      const maxSpeed = mode === 'ring' ? 8.5 + (i % 3) * 1.4 : 7.8 + (i % 3) * 1.2;

      this.vehicles.push({
        mode,
        laneOffset,
        dir,
        pos,
        speed: maxSpeed * 0.7,
        maxSpeed,
        x: 0,
        z: 0,
        yaw: 0,
        length: 3.45,
        width: 1.64,
        colorIndex: i % palette.length,
      });

      _tmpColor.setHex(palette[i % palette.length]);
      this.vehicleBodyMesh.setColorAt(i, _tmpColor);
    }
    if (this.vehicleBodyMesh.instanceColor) {
      this.vehicleBodyMesh.instanceColor.needsUpdate = true;
    }
  }

  private initPedestrians(count: number): void {
    const robeTints = [0x93c5fd, 0xfda4af, 0xfde68a, 0x6ee7b7, 0xd8b4fe];
    for (let i = 0; i < count; i++) {
      const axis: 'ns' | 'ew' = i % 2 === 0 ? 'ns' : 'ew';
      const sideSign: 1 | -1 = i % 4 < 2 ? 1 : -1;
      const dir: 1 | -1 = i % 3 === 0 ? 1 : -1;
      const pos = (i % 2 === 0 ? 1 : -1) * (12 + ((i * 11) % 52));
      this.pedestrians.push({
        axis,
        sideSign,
        laneCoord: sideSign * (6.2 + (i % 2) * 0.8),
        pos,
        dir,
        speed: 1.35 + (i % 3) * 0.25,
        stridePhase: i * 1.37,
      });
      _tmpColor.setHex(robeTints[i % robeTints.length]);
      this.pedMesh.setColorAt(i, _tmpColor);
    }
    if (this.pedMesh.instanceColor) {
      this.pedMesh.instanceColor.needsUpdate = true;
    }
  }

  public setArtificialLightLevel(level: number): void {
    this.artificialLightLevel = Math.max(0.25, Math.min(1.25, level));
    const s = this.artificialLightLevel;
    this.neonCyanMaterial.color.setRGB(0.22 * s, 0.89 * s, 1.0 * s);
    this.neonCrimsonMaterial.color.setRGB(1.0 * s, 0.26 * s, 0.42 * s);
    this.neonAmberMaterial.color.setRGB(1.0 * s, 0.72 * s, 0.30 * s);
    this.vehicleGlowMaterial.color.setRGB(0.55 * s, 0.94 * s, 1.0 * s);
  }

  public collectNearestNeonLights(
    px: number,
    pz: number,
    maxCount: number,
    out: Array<{ x: number; y: number; z: number; color: number; distSq: number }>
  ): void {
    out.length = 0;
    if (px * px + pz * pz > (CAPITAL_RADIUS + 40) ** 2) return;
    for (let i = 0; i < this.neonLightAnchors.length; i++) {
      const a = this.neonLightAnchors[i];
      const dx = a.x - px;
      const dz = a.z - pz;
      const dSq = dx * dx + dz * dz;
      if (dSq > 46 * 46) continue;
      out.push({ x: a.x, y: a.y, z: a.z, color: a.color, distSq: dSq });
    }
    out.sort((a, b) => a.distSq - b.distSq);
    if (out.length > maxCount) out.length = maxCount;
  }

  public update(dt: number, elapsedTime: number, playerX: number, playerZ: number): void {
    if (this.disposed) return;
    const safeDt = Math.min(dt, 0.05);

    // Distance throttle: hide/pause fine animation updates if player is far from the capital
    const distFromCapSq = playerX * playerX + playerZ * playerZ;
    const active = distFromCapSq < (CAPITAL_RADIUS + 115) ** 2;
    this.group.visible = active;
    if (!active) return;

    // 1. Traffic signal cycle (9s per phase)
    this.trafficPhase += safeDt;
    const nextNsGreen = Math.floor(this.trafficPhase / 9.0) % 2 === 0;
    if (nextNsGreen !== this.nsGreen) {
      this.nsGreen = nextNsGreen;
      this.trafficNsLightMesh.material = this.nsGreen ? this.trafficGreenMat : this.trafficRedMat;
      this.trafficEwLightMesh.material = this.nsGreen ? this.trafficRedMat : this.trafficGreenMat;
    }

    // 2. Update Elevated Public Transit Monorail (2 articulated 3-car trains)
    this.monorailAngle = (this.monorailAngle + safeDt * 0.22) % (Math.PI * 2);
    let carIdx = 0;
    for (let train = 0; train < 2; train++) {
      const headAngle = this.monorailAngle + train * Math.PI;
      for (let seg = 0; seg < 3; seg++) {
        const a = headAngle - seg * 0.148;
        const cx = Math.cos(a) * MONORAIL_RADIUS;
        const cz = Math.sin(a) * MONORAIL_RADIUS;
        const yaw = -a;
        _dummy.position.set(cx, MONORAIL_HEIGHT + 0.15, cz);
        _dummy.rotation.set(0, yaw, 0);
        _dummy.scale.set(1, 1, 1);
        _dummy.updateMatrix();
        this.trainBodyMesh.setMatrixAt(carIdx, _dummy.matrix);
        this.trainGlowMesh.setMatrixAt(carIdx, _dummy.matrix);
        carIdx++;
      }
    }
    this.trainBodyMesh.instanceMatrix.needsUpdate = true;
    this.trainGlowMesh.instanceMatrix.needsUpdate = true;

    // 3. Update Lane-Respecting Autonomous Vehicles (stop at red lights + yield to player)
    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      let targetSpeed = v.maxSpeed;

      // Red traffic light stop-line at central crossing (-10.5..-7.5 or +7.5..+10.5)
      if (v.mode === 'ns' && !this.nsGreen) {
        const distToStop = v.dir === 1 ? -9.5 - v.pos : v.pos - 9.5;
        if (distToStop > 0 && distToStop < 11.0) {
          targetSpeed = distToStop < 2.2 ? 0 : v.maxSpeed * (distToStop / 11.0);
        }
      } else if (v.mode === 'ew' && this.nsGreen) {
        const distToStop = v.dir === 1 ? -9.5 - v.pos : v.pos - 9.5;
        if (distToStop > 0 && distToStop < 11.0) {
          targetSpeed = distToStop < 2.2 ? 0 : v.maxSpeed * (distToStop / 11.0);
        }
      }

      // Compute current world coordinates & forward heading
      if (v.mode === 'ns') {
        v.x = v.laneOffset;
        v.z = v.pos;
        v.yaw = v.dir === 1 ? 0 : Math.PI;
      } else if (v.mode === 'ew') {
        v.x = v.pos;
        v.z = v.laneOffset;
        v.yaw = v.dir === 1 ? Math.PI * 0.5 : -Math.PI * 0.5;
      } else {
        v.x = Math.cos(v.pos) * v.laneOffset;
        v.z = Math.sin(v.pos) * v.laneOffset;
        v.yaw = -v.pos + (v.dir === 1 ? 0 : Math.PI);
      }

      // Yield gently if player steps into the lane directly ahead
      const fwdX = Math.sin(v.yaw);
      const fwdZ = Math.cos(v.yaw);
      const pdx = playerX - v.x;
      const pdz = playerZ - v.z;
      const forwardDot = pdx * fwdX + pdz * fwdZ;
      const sideDot = Math.abs(pdx * fwdZ - pdz * fwdX);
      if (forwardDot > 0.4 && forwardDot < 7.5 && sideDot < 2.1) {
        targetSpeed = 0;
      }

      const accel = targetSpeed < v.speed ? 14.0 : 5.5;
      v.speed += (targetSpeed - v.speed) * Math.min(1, safeDt * accel);

      if (v.mode === 'ring') {
        v.pos = (v.pos + (v.speed / v.laneOffset) * v.dir * safeDt + Math.PI * 2) % (Math.PI * 2);
      } else {
        v.pos += v.speed * v.dir * safeDt;
        if (v.pos > 76) v.pos = -76;
        else if (v.pos < -76) v.pos = 76;
      }

      const hoverBob = Math.sin(elapsedTime * 3.8 + i * 1.1) * 0.04;
      _dummy.position.set(v.x, CAPITAL_GROUND_Y + 0.08 + hoverBob, v.z);
      _dummy.rotation.set(0, v.yaw, 0);
      _dummy.scale.set(1, 1, 1);
      _dummy.updateMatrix();
      this.vehicleBodyMesh.setMatrixAt(i, _dummy.matrix);
      this.vehicleHeadlightMesh.setMatrixAt(i, _dummy.matrix);
    }
    this.vehicleBodyMesh.instanceMatrix.needsUpdate = true;
    this.vehicleHeadlightMesh.instanceMatrix.needsUpdate = true;

    // 4. Update Sidewalk Pedestrians (strolling raised sidewalks, pausing at crosswalks)
    for (let i = 0; i < this.pedestrians.length; i++) {
      const p = this.pedestrians[i];
      p.pos += p.dir * p.speed * safeDt;
      if (p.pos > 68) p.dir = -1;
      else if (p.pos < -68) p.dir = 1;
      // Avoid crossing the center road on red by reversing cleanly at curb edge
      if (Math.abs(p.pos) < 8.5) {
        p.dir = p.pos >= 0 ? 1 : -1;
        p.pos = p.dir * 8.6;
      }
      p.stridePhase += safeDt * p.speed * 4.2;

      const px = p.axis === 'ns' ? p.laneCoord : p.pos;
      const pz = p.axis === 'ns' ? p.pos : p.laneCoord;
      const yaw = p.axis === 'ns' ? (p.dir === 1 ? 0 : Math.PI) : p.dir === 1 ? Math.PI * 0.5 : -Math.PI * 0.5;
      const bob = Math.abs(Math.sin(p.stridePhase)) * 0.06;

      _dummy.position.set(px, CAPITAL_GROUND_Y + 0.16 + bob, pz);
      _dummy.rotation.set(0, yaw, 0);
      _dummy.scale.set(1, 1, 1);
      _dummy.updateMatrix();
      this.pedMesh.setMatrixAt(i, _dummy.matrix);
    }
    this.pedMesh.instanceMatrix.needsUpdate = true;
  }

  public setWireframe(wireframe: boolean): void {
    this.towerMaterial.wireframe = wireframe;
    this.sidewalkMaterial.wireframe = wireframe;
    this.roofAccentMaterial.wireframe = wireframe;
    this.vehicleBodyMaterial.wireframe = wireframe;
    this.pedMaterial.wireframe = wireframe;
    this.neonCyanMaterial.wireframe = wireframe;
    this.neonCrimsonMaterial.wireframe = wireframe;
    this.neonAmberMaterial.wireframe = wireframe;
  }

  public getInstanceBudget(): {
    towers: number;
    vehicles: number;
    monorailCars: number;
    pedestrians: number;
  } {
    return {
      towers: CAPITAL_TOWERS.length,
      vehicles: this.vehicles.length,
      monorailCars: 6,
      pedestrians: this.pedestrians.length,
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.vehicleBodyMesh.dispose();
    this.vehicleHeadlightMesh.dispose();
    this.trainBodyMesh.dispose();
    this.trainGlowMesh.dispose();
    this.pedMesh.dispose();
    for (let i = 0; i < this.disposables.length; i++) {
      this.disposables[i].dispose();
    }
    this.group.clear();
  }
}
