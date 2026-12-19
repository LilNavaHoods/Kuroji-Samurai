import * as THREE from 'three';
import { AsciiSurfaceMaterial, SceneLightRegistry } from '../graphics/AsciiSurfaceMaterial';
import { GlyphAtlasGenerator } from '../graphics/GlyphAtlasGenerator';
import type { ProceduralTextureLibrary } from '../graphics/ProceduralTextureLibrary';
import { SURFACE_HERO_RAMP } from '../graphics/asciiMath';
import type { CylinderObstacle } from '../gameplay/player/PlayerMovement';
import type { BiomeId } from '../world/BiomeSystem';
import type { PropertyPlacementSpec } from '../world/StructurePlanner';
import { OPEN_WORLD_CHUNK_SIZE, TerrainHeightfield } from '../world/TerrainHeightfield';
import { hash2DInt, mulberry32 } from '../world/WorldSeed';
import {
  CITIZEN_ROLE_LABELS_PT,
  createScheduleDirective,
  resolveCitizenScheduleInto,
  type CitizenRole,
  type ResolvedScheduleDirective,
  type ScheduleActivity,
  type ScheduleWeatherContext,
} from './NpcScheduleSystem';
import {
  buildCitySidewalkNavGraph,
  buildVillageNavGraph,
  stepPedestrianWalker,
  type NavWalkerState,
  type PedestrianNavGraph,
} from './PedestrianNavGraph';

export const MAX_URBAN_ABSTRACT_RECORDS = 96;
export const MAX_URBAN_NEAR_RIGS = 14;
export const MAX_URBAN_MID_INSTANCES = 44;
export const URBAN_NEAR_RADIUS = 34;
export const URBAN_MID_RADIUS = 72;
const MAX_SAVED_CHUNK_STATES = 64;

export type UrbanLodTier = 'near' | 'mid' | 'far';

export interface SavedCitizenState {
  id: string;
  x: number;
  z: number;
  yaw: number;
  currentNodeIndex: number;
  targetNodeIndex: number;
  previousNodeIndex: number;
  activity: ScheduleActivity;
}

export interface UrbanCitizenRecord {
  readonly id: string;
  readonly chunkKey: string;
  readonly role: CitizenRole;
  readonly roleLabel: string;
  readonly name: string;
  readonly biome: BiomeId;
  readonly seedInt: number;
  readonly hourOffset: number;
  readonly scale: number;
  readonly coatVariant: 'silver' | 'crimson' | 'emerald' | 'indigo' | 'ochre';
  readonly hasHat: boolean;
  readonly hatTall: boolean;
  readonly propKind: 'none' | 'lantern' | 'parcel' | 'fishing_rod' | 'staff';
  readonly graph: PedestrianNavGraph;
  readonly nav: NavWalkerState;
  y: number;
  animPhase: number;
  moving: boolean;
  lod: UrbanLodTier;
  activity: ScheduleActivity;
  preferLantern: boolean;
  pooledRigIndex: number;
  lastMidTick: number;
  lastFarTick: number;
}

export interface UrbanPopulationOptions {
  atlas?: GlyphAtlasGenerator;
  lightRegistry?: SceneLightRegistry;
  pbrTextures?: ProceduralTextureLibrary;
}

interface PooledNearRig {
  root: THREE.Group;
  visualPivot: THREE.Group;
  torsoGroup: THREE.Group;
  headGroup: THREE.Group;
  coatMesh: THREE.Mesh;
  leftShoulder: THREE.Group;
  rightShoulder: THREE.Group;
  leftSleeveMesh: THREE.Mesh;
  rightSleeveMesh: THREE.Mesh;
  hatMesh: THREE.Mesh;
  scarfMesh: THREE.Mesh;
  lanternMesh: THREE.Mesh;
  parcelMesh: THREE.Mesh;
  rodMesh: THREE.Mesh;
  staffMesh: THREE.Mesh;
  inUseBy: string | null;
}

const CITIZEN_NAMES: Readonly<Record<string, readonly string[]>> = {
  civilian: ['Aki', 'Sora', 'Yui', 'Renji', 'Kana', 'Tsubasa', 'Mina', 'Fumiko'],
  worker: ['Daigo', 'Tetsu', 'Haruto', 'Shun', 'Rina', 'Nobu', 'Jiro', 'Emi'],
  urban_merchant: ['Hanae', 'Kojuro', 'Mei', 'Riku', 'Saki', 'Tomo'],
  urban_guard: ['Kuroda', 'Takeda', 'Yumi', 'Sato', 'Aoi', 'Hayate'],
  courier: ['Kaze', 'Shota', 'Nori', 'Hina', 'Ryo'],
  fisherman: ['Umi', 'Goro', 'Minato', 'Kaito', 'Sadao'],
  traveler: ['Asuka', 'Shinji', 'Rei', 'Makoto', 'Taro'],
  transit_staff: ['Akira', 'Keiko', 'Masanori', 'Chika'],
  monk: ['Irmão Ren', 'Monja Suki', 'Irmão Taro'],
  guardian: ['Vigia Ken', 'Sentinela Aoi'],
  merchant: ['Mercador Hideo', 'Mascate Jun'],
  hermit: ['Eremita Nao'],
};

const COAT_TINT_HEX: Readonly<Record<UrbanCitizenRecord['coatVariant'], number>> = {
  silver: 0x9aa9b8,
  crimson: 0x9f4b56,
  emerald: 0x4c8c78,
  indigo: 0x4c6896,
  ochre: 0xa6834e,
};

const _dummy = new THREE.Object3D();
const _tmpColor = new THREE.Color();
const _hatColor = new THREE.Color(0x28323e);
const _directiveScratch: ResolvedScheduleDirective = createScheduleDirective();
const _nearCandidateDist: number[] = [];
const _nearCandidateIdx: number[] = [];

function pickName(role: CitizenRole, seedInt: number): string {
  const list = CITIZEN_NAMES[role] ?? CITIZEN_NAMES.civilian;
  return list[Math.abs(seedInt) % list.length];
}

function chooseCoatVariant(role: CitizenRole, biome: BiomeId, rng: () => number): UrbanCitizenRecord['coatVariant'] {
  if (role === 'urban_guard' || role === 'guardian') return 'crimson';
  if (role === 'urban_merchant' || role === 'merchant') return 'emerald';
  if (role === 'courier' || role === 'transit_staff') return 'indigo';
  if (role === 'fisherman') return biome === 'coastal_beach' ? 'indigo' : 'emerald';
  if (role === 'worker') return biome === 'savanna' || biome === 'desert' ? 'ochre' : 'silver';
  if (biome === 'snowy_highlands') return rng() < 0.65 ? 'silver' : 'indigo';
  if (biome === 'savanna') return rng() < 0.55 ? 'ochre' : 'emerald';
  const r = rng();
  if (r < 0.36) return 'silver';
  if (r < 0.62) return 'indigo';
  if (r < 0.84) return 'ochre';
  return 'emerald';
}

function choosePropKind(role: CitizenRole): UrbanCitizenRecord['propKind'] {
  switch (role) {
    case 'courier':
    case 'worker':
      return 'parcel';
    case 'fisherman':
      return 'fishing_rod';
    case 'urban_guard':
    case 'guardian':
    case 'transit_staff':
      return 'lantern';
    case 'monk':
    case 'traveler':
    case 'hermit':
      return 'staff';
    default:
      return 'none';
  }
}

/**
 * Separate, pooled LOD urban & village population system (Module 6).
 * Preserves `NpcSystem` for hero interactive NPCs with full dialogue while filling
 * the Imperial Capital and biome villages with living schedules, clothing diversity,
 * and zero-duplication deterministic chunk streaming.
 */
export class UrbanPopulationSystem {
  public readonly group = new THREE.Group();

  private readonly heightfield: TerrainHeightfield;
  private readonly ownedAtlas: GlyphAtlasGenerator | null;
  private readonly ownsLightRegistry: boolean;
  private readonly lightRegistry: SceneLightRegistry;

  private readonly citizensByChunk = new Map<string, UrbanCitizenRecord[]>();
  private readonly allCitizens: UrbanCitizenRecord[] = [];
  private readonly savedChunkStates = new Map<string, SavedCitizenState[]>();
  private readonly navGraphByChunk = new Map<string, PedestrianNavGraph>();

  // Shared geometries
  private readonly legsGeo: THREE.BufferGeometry;
  private readonly coatGeo: THREE.BufferGeometry;
  private readonly sleeveGeo: THREE.BufferGeometry;
  private readonly headGeo: THREE.BufferGeometry;
  private readonly hatWideGeo: THREE.BufferGeometry;
  private readonly hatTallGeo: THREE.BufferGeometry;
  private readonly scarfGeo: THREE.BufferGeometry;
  private readonly parcelGeo: THREE.BufferGeometry;
  private readonly rodGeo: THREE.BufferGeometry;
  private readonly staffGeo: THREE.BufferGeometry;
  private readonly lanternGeo: THREE.BufferGeometry;
  private readonly midBodyGeo: THREE.BufferGeometry;
  private readonly midHatGeo: THREE.BufferGeometry;

  // Shared ASCII PBR materials (zero per-citizen material creation)
  private readonly legMat: AsciiSurfaceMaterial;
  private readonly headMat: AsciiSurfaceMaterial;
  private readonly hatMat: AsciiSurfaceMaterial;
  private readonly coatMats: Record<UrbanCitizenRecord['coatVariant'], AsciiSurfaceMaterial>;
  private readonly lanternEmissiveMat: THREE.MeshBasicMaterial;
  private readonly midBodyMat: AsciiSurfaceMaterial;
  private readonly midHatMat: AsciiSurfaceMaterial;

  // Pooled Near articulated rigs + Mid instanced silhouettes (2 DC total)
  private readonly nearRigPool: PooledNearRig[] = [];
  private readonly midBodyInstanced: THREE.InstancedMesh;
  private readonly midHatInstanced: THREE.InstancedMesh;

  private nearCount = 0;
  private midCount = 0;
  private farCount = 0;
  private disposed = false;

  constructor(heightfield: TerrainHeightfield, options: UrbanPopulationOptions = {}) {
    this.heightfield = heightfield;

    if (options.lightRegistry) {
      this.lightRegistry = options.lightRegistry;
      this.ownsLightRegistry = false;
    } else {
      this.lightRegistry = new SceneLightRegistry();
      this.ownsLightRegistry = true;
    }

    if (options.atlas) {
      this.ownedAtlas = null;
    } else {
      this.ownedAtlas = GlyphAtlasGenerator.createSurfaceStripAtlas(SURFACE_HERO_RAMP, 2);
    }
    const surfaceAtlas = options.atlas ?? this.ownedAtlas!;
    const clothPbr = options.pbrTextures?.wovenHakamaCloth;
    const hatPbr = options.pbrTextures?.darkTimber;

    // Shared compact procedural geometries (ASCII surface-space friendly)
    this.legsGeo = new THREE.CylinderGeometry(0.16, 0.14, 0.92, 8);
    this.legsGeo.translate(0, 0.46, 0);
    this.coatGeo = new THREE.CylinderGeometry(0.24, 0.36, 1.38, 12);
    this.coatGeo.translate(0, 1.04, 0);
    this.sleeveGeo = new THREE.CylinderGeometry(0.08, 0.13, 0.56, 8);
    this.sleeveGeo.translate(0, -0.28, 0);
    this.headGeo = new THREE.SphereGeometry(0.135, 10, 8);
    this.headGeo.translate(0, 0.15, 0);
    this.hatWideGeo = new THREE.ConeGeometry(0.46, 0.22, 14);
    this.hatWideGeo.translate(0, 0.30, 0);
    this.hatTallGeo = new THREE.CylinderGeometry(0.18, 0.22, 0.32, 12);
    this.hatTallGeo.translate(0, 0.34, 0);
    this.scarfGeo = new THREE.TorusGeometry(0.20, 0.048, 6, 12);
    this.scarfGeo.rotateX(Math.PI * 0.5);
    this.scarfGeo.translate(0, 1.66, 0);
    this.parcelGeo = new THREE.BoxGeometry(0.32, 0.26, 0.28);
    this.rodGeo = new THREE.CylinderGeometry(0.014, 0.024, 2.25, 5);
    this.rodGeo.rotateX(Math.PI * 0.22);
    this.rodGeo.translate(0, 0.72, 0.42);
    this.staffGeo = new THREE.CylinderGeometry(0.022, 0.026, 1.9, 6);
    this.lanternGeo = new THREE.OctahedronGeometry(0.11, 0);

    this.midBodyGeo = new THREE.CylinderGeometry(0.20, 0.34, 1.68, 8);
    this.midBodyGeo.translate(0, 0.84, 0);
    this.midHatGeo = new THREE.ConeGeometry(0.42, 0.24, 8);
    this.midHatGeo.translate(0, 1.78, 0);

    this.legMat = new AsciiSurfaceMaterial({
      atlas: surfaceAtlas,
      lightRegistry: this.lightRegistry,
      preset: 'heroLegDark',
      pbrSet: clothPbr,
      normalScale: 0.85,
    });
    this.headMat = new AsciiSurfaceMaterial({
      atlas: surfaceAtlas,
      lightRegistry: this.lightRegistry,
      preset: 'heroNeckDark',
      pbrSet: clothPbr,
      normalScale: 0.7,
    });
    this.hatMat = new AsciiSurfaceMaterial({
      atlas: surfaceAtlas,
      lightRegistry: this.lightRegistry,
      preset: 'heroHat',
      mappingMode: 'polar',
      pbrSet: hatPbr,
      normalScale: 0.9,
      side: THREE.DoubleSide,
    });

    const makeCoatMat = (
      preset: 'npcSilver' | 'npcCrimson' | 'npcEmerald',
      accentHex?: number
    ): AsciiSurfaceMaterial =>
      new AsciiSurfaceMaterial({
        atlas: surfaceAtlas,
        lightRegistry: this.lightRegistry,
        preset,
        pbrSet: clothPbr,
        accentColor: accentHex,
        accentStrength: accentHex !== undefined ? 0.78 : undefined,
        normalScale: 0.95,
        tileScale: [16, 18],
        underlayStrength: 0.16,
        lumScale: 1.02,
        side: THREE.DoubleSide,
      });

    this.coatMats = {
      silver: makeCoatMat('npcSilver'),
      crimson: makeCoatMat('npcCrimson'),
      emerald: makeCoatMat('npcEmerald'),
      indigo: makeCoatMat('npcSilver', 0x456b9c),
      ochre: makeCoatMat('npcSilver', 0xb38b48),
    };

    this.lanternEmissiveMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(1.45, 0.98, 0.42),
      toneMapped: false,
    });

    this.midBodyMat = new AsciiSurfaceMaterial({
      atlas: surfaceAtlas,
      lightRegistry: this.lightRegistry,
      preset: 'npcSilver',
      pbrSet: clothPbr,
      normalScale: 0.8,
      tileScale: [14, 16],
      underlayStrength: 0.18,
      lumScale: 1.0,
    });
    this.midHatMat = new AsciiSurfaceMaterial({
      atlas: surfaceAtlas,
      lightRegistry: this.lightRegistry,
      preset: 'heroHat',
      pbrSet: hatPbr,
      normalScale: 0.75,
    });

    // Pre-allocate Near articulated rig pool
    for (let i = 0; i < MAX_URBAN_NEAR_RIGS; i++) {
      const rig = this.createPooledRig();
      rig.root.visible = false;
      this.nearRigPool.push(rig);
      this.group.add(rig.root);
    }

    // Batched Mid-distance crowd silhouettes (2 draw calls total)
    this.midBodyInstanced = new THREE.InstancedMesh(
      this.midBodyGeo,
      this.midBodyMat,
      MAX_URBAN_MID_INSTANCES
    );
    this.midBodyInstanced.count = 0;
    this.midBodyInstanced.frustumCulled = false;
    this.midBodyInstanced.userData.skipNormalPass = true;

    this.midHatInstanced = new THREE.InstancedMesh(
      this.midHatGeo,
      this.midHatMat,
      MAX_URBAN_MID_INSTANCES
    );
    this.midHatInstanced.count = 0;
    this.midHatInstanced.frustumCulled = false;
    this.midHatInstanced.userData.skipNormalPass = true;

    this.group.add(this.midBodyInstanced, this.midHatInstanced);
  }

  private createPooledRig(): PooledNearRig {
    const root = new THREE.Group();
    const visualPivot = new THREE.Group();
    const legs = new THREE.Mesh(this.legsGeo, this.legMat);
    legs.userData.skipNormalPass = true;
    visualPivot.add(legs);

    const torsoGroup = new THREE.Group();
    const coatMesh = new THREE.Mesh(this.coatGeo, this.coatMats.silver);
    coatMesh.userData.skipNormalPass = true;
    torsoGroup.add(coatMesh);

    const scarfMesh = new THREE.Mesh(this.scarfGeo, this.coatMats.crimson);
    scarfMesh.userData.skipNormalPass = true;
    torsoGroup.add(scarfMesh);

    const leftShoulder = new THREE.Group();
    leftShoulder.position.set(-0.26, 1.62, 0);
    leftShoulder.rotation.z = -0.22;
    const leftSleeveMesh = new THREE.Mesh(this.sleeveGeo, this.coatMats.silver);
    leftSleeveMesh.userData.skipNormalPass = true;
    leftShoulder.add(leftSleeveMesh);
    torsoGroup.add(leftShoulder);

    const rightShoulder = new THREE.Group();
    rightShoulder.position.set(0.26, 1.62, 0);
    rightShoulder.rotation.z = 0.22;
    const rightSleeveMesh = new THREE.Mesh(this.sleeveGeo, this.coatMats.silver);
    rightSleeveMesh.userData.skipNormalPass = true;
    rightShoulder.add(rightSleeveMesh);
    torsoGroup.add(rightShoulder);

    const headGroup = new THREE.Group();
    headGroup.position.set(0, 1.72, 0);
    const headMesh = new THREE.Mesh(this.headGeo, this.headMat);
    headMesh.userData.skipNormalPass = true;
    headGroup.add(headMesh);

    const hatMesh = new THREE.Mesh(this.hatWideGeo, this.hatMat);
    hatMesh.userData.skipNormalPass = true;
    headGroup.add(hatMesh);
    torsoGroup.add(headGroup);

    const parcelMesh = new THREE.Mesh(this.parcelGeo, this.hatMat);
    parcelMesh.position.set(0, 1.08, 0.34);
    parcelMesh.userData.skipNormalPass = true;
    torsoGroup.add(parcelMesh);

    const rodMesh = new THREE.Mesh(this.rodGeo, this.hatMat);
    rodMesh.position.set(0.32, 0.96, 0.14);
    rodMesh.userData.skipNormalPass = true;
    torsoGroup.add(rodMesh);

    const staffMesh = new THREE.Mesh(this.staffGeo, this.legMat);
    staffMesh.position.set(0.38, 0.95, 0.14);
    staffMesh.userData.skipNormalPass = true;
    torsoGroup.add(staffMesh);

    const lanternMesh = new THREE.Mesh(this.lanternGeo, this.lanternEmissiveMat);
    lanternMesh.position.set(0.38, 1.38, 0.36);
    lanternMesh.userData.skipNormalPass = true;
    torsoGroup.add(lanternMesh);

    visualPivot.add(torsoGroup);
    root.add(visualPivot);

    return {
      root,
      visualPivot,
      torsoGroup,
      headGroup,
      coatMesh,
      leftShoulder,
      rightShoulder,
      leftSleeveMesh,
      rightSleeveMesh,
      hatMesh,
      scarfMesh,
      lanternMesh,
      parcelMesh,
      rodMesh,
      staffMesh,
      inUseBy: null,
    };
  }

  public onChunkLoaded(
    chunkKey: string,
    chunkX: number,
    chunkZ: number,
    biome: BiomeId,
    property: PropertyPlacementSpec | null
  ): void {
    if (this.disposed || this.citizensByChunk.has(chunkKey)) return;
    if (this.allCitizens.length >= MAX_URBAN_ABSTRACT_RECORDS) return;

    const minX = chunkX * OPEN_WORLD_CHUNK_SIZE;
    const minZ = chunkZ * OPEN_WORLD_CHUNK_SIZE;
    const maxX = minX + OPEN_WORLD_CHUNK_SIZE;
    const maxZ = minZ + OPEN_WORLD_CHUNK_SIZE;
    const centerX = (minX + maxX) * 0.5;
    const centerZ = (minZ + maxZ) * 0.5;

    const seedInt = hash2DInt(chunkX, chunkZ, (this.heightfield.seed + 83417) | 0);
    const rng = mulberry32(seedInt);

    const inCapital = this.heightfield.cityDistricts.isInsideCity(centerX, centerZ, 8);
    let graph: PedestrianNavGraph | null = null;
    const rolesToSpawn: CitizenRole[] = [];

    if (inCapital) {
      graph = buildCitySidewalkNavGraph(this.heightfield.cityRoads, minX, minZ, maxX, maxZ);
      if (graph.nodes.length >= 2) {
        const district = this.heightfield.cityDistricts.getDistrictAt(centerX, centerZ);
        if (chunkX === 0 && chunkZ === 0) {
          rolesToSpawn.push('civilian', 'urban_merchant', 'courier', 'urban_guard');
        } else if (district === 'commercial') {
          rolesToSpawn.push('urban_merchant', 'civilian', 'courier');
          if (rng() < 0.65) rolesToSpawn.push('civilian');
        } else if (district === 'industrial') {
          rolesToSpawn.push('worker', 'courier', 'worker');
        } else if (district === 'residential') {
          rolesToSpawn.push('civilian', 'civilian');
          if (rng() < 0.55) rolesToSpawn.push('worker');
        } else if (district === 'imperial') {
          rolesToSpawn.push('urban_guard', 'civilian', 'monk');
        } else if (district === 'transport') {
          rolesToSpawn.push('transit_staff', 'courier', 'traveler');
        } else if (district === 'financial') {
          rolesToSpawn.push('urban_merchant', 'civilian', 'courier');
        } else {
          rolesToSpawn.push('civilian', 'traveler');
        }
      }
    } else if (property) {
      graph = buildVillageNavGraph(property);
      switch (property.archetype) {
        case 'hamlet_village':
          if (biome === 'coastal_beach') {
            rolesToSpawn.push('fisherman', 'fisherman', 'civilian', 'worker');
          } else if (biome === 'savanna') {
            rolesToSpawn.push('civilian', 'worker', 'merchant', 'traveler');
          } else if (biome === 'snowy_highlands') {
            rolesToSpawn.push('worker', 'civilian', 'urban_guard');
          } else {
            rolesToSpawn.push('civilian', 'worker', 'merchant', 'traveler');
          }
          break;
        case 'river_crossing':
          rolesToSpawn.push('fisherman', 'traveler');
          break;
        case 'grand_pagoda_shrine':
          rolesToSpawn.push('monk', 'civilian');
          break;
        case 'watchtower_outpost':
          rolesToSpawn.push('urban_guard', 'courier');
          break;
        case 'forest_hermit_hut':
          if (rng() < 0.45) rolesToSpawn.push('traveler');
          break;
        case 'ancient_ruins':
          // Intentionally uninhabited
          break;
      }
    }

    if (!graph || graph.nodes.length === 0 || rolesToSpawn.length === 0) {
      return;
    }

    const savedList = this.savedChunkStates.get(chunkKey);
    const savedById = new Map<string, SavedCitizenState>();
    if (savedList) {
      for (let i = 0; i < savedList.length; i++) {
        savedById.set(savedList[i].id, savedList[i]);
      }
    }

    const created: UrbanCitizenRecord[] = [];
    for (let i = 0; i < rolesToSpawn.length; i++) {
      if (this.allCitizens.length + created.length >= MAX_URBAN_ABSTRACT_RECORDS) break;
      const role = rolesToSpawn[i];
      const citizenId = `urb_${chunkKey}_${role}_${i}`;
      const cSeed = (seedInt ^ ((i + 1) * 0x9e3779b1)) | 0;
      const startNodeIdx = i % graph.nodes.length;
      const startNode = graph.nodes[startNodeIdx];
      const nextNodeIdx =
        startNode.neighbors.length > 0 ? startNode.neighbors[0] : startNodeIdx;

      const restored = savedById.get(citizenId);
      const sx = restored ? restored.x : startNode.x;
      const sz = restored ? restored.z : startNode.z;

      // Never spawn on arrival spawn pad (0, 2) or in deep water
      if (Math.hypot(sx, sz - 2.0) < 2.4) continue;
      const sample = this.heightfield.sampleTerrain(sx, sz);
      if (sample.isWater && !(property?.archetype === 'river_crossing')) continue;

      const record: UrbanCitizenRecord = {
        id: citizenId,
        chunkKey,
        role,
        roleLabel: CITIZEN_ROLE_LABELS_PT[role],
        name: pickName(role, cSeed),
        biome,
        seedInt: cSeed,
        hourOffset: ((cSeed & 7) - 3.5) * 0.22,
        scale: 0.92 + (((cSeed >>> 4) & 15) / 15) * 0.16,
        coatVariant: chooseCoatVariant(role, biome, rng),
        hasHat: role !== 'monk' || rng() < 0.4,
        hatTall: role === 'urban_guard' || role === 'guardian' || role === 'transit_staff',
        propKind: choosePropKind(role),
        graph,
        nav: {
          x: sx,
          z: sz,
          yaw: restored ? restored.yaw : rng() * Math.PI * 2,
          currentNodeIndex: restored ? Math.min(restored.currentNodeIndex, graph.nodes.length - 1) : startNodeIdx,
          targetNodeIndex: restored ? Math.min(restored.targetNodeIndex, graph.nodes.length - 1) : nextNodeIdx,
          previousNodeIndex: restored ? Math.min(restored.previousNodeIndex, graph.nodes.length - 1) : startNodeIdx,
          dwellTimer: rng() * 1.6,
          stuckTimer: 0,
          lastProgressX: sx,
          lastProgressZ: sz,
          visitMask: 1 << (startNodeIdx & 30),
        },
        y: Math.max(sample.height, this.heightfield.waterLevel + 0.04),
        animPhase: rng() * Math.PI * 2,
        moving: false,
        lod: 'far',
        activity: restored ? restored.activity : 'work',
        preferLantern: false,
        pooledRigIndex: -1,
        lastMidTick: -1,
        lastFarTick: -1,
      };
      created.push(record);
    }

    if (created.length === 0) return;

    this.navGraphByChunk.set(chunkKey, graph);
    this.citizensByChunk.set(chunkKey, created);
    for (let i = 0; i < created.length; i++) {
      this.allCitizens.push(created[i]);
    }
  }

  public onChunkUnloaded(chunkKey: string): void {
    const list = this.citizensByChunk.get(chunkKey);
    if (!list) return;

    const saved: SavedCitizenState[] = [];
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      if (c.pooledRigIndex !== -1) {
        const rig = this.nearRigPool[c.pooledRigIndex];
        if (rig) {
          rig.inUseBy = null;
          rig.root.visible = false;
        }
        c.pooledRigIndex = -1;
      }
      saved.push({
        id: c.id,
        x: c.nav.x,
        z: c.nav.z,
        yaw: c.nav.yaw,
        currentNodeIndex: c.nav.currentNodeIndex,
        targetNodeIndex: c.nav.targetNodeIndex,
        previousNodeIndex: c.nav.previousNodeIndex,
        activity: c.activity,
      });
      const idx = this.allCitizens.indexOf(c);
      if (idx !== -1) this.allCitizens.splice(idx, 1);
    }

    // Bounded LRU cache preserves citizen progress across chunk reloads without leaks
    this.savedChunkStates.delete(chunkKey);
    if (this.savedChunkStates.size >= MAX_SAVED_CHUNK_STATES) {
      const oldest = this.savedChunkStates.keys().next().value;
      if (oldest !== undefined) this.savedChunkStates.delete(oldest);
    }
    this.savedChunkStates.set(chunkKey, saved);
    this.citizensByChunk.delete(chunkKey);
    this.navGraphByChunk.delete(chunkKey);
  }

  public getNavGraphForChunk(chunkKey: string): PedestrianNavGraph | null {
    return this.navGraphByChunk.get(chunkKey) ?? null;
  }

  public getAllCitizens(): readonly UrbanCitizenRecord[] {
    return this.allCitizens;
  }

  public getPopulationCounts(): { abstract: number; near: number; mid: number; far: number } {
    return {
      abstract: this.allCitizens.length,
      near: this.nearCount,
      mid: this.midCount,
      far: this.farCount,
    };
  }

  public getSavedChunkCount(): number {
    return this.savedChunkStates.size;
  }

  public getNearbyResident(x: number, z: number, maxDist = 4.2): UrbanCitizenRecord | null {
    let best: UrbanCitizenRecord | null = null;
    let bestSq = maxDist * maxDist;
    for (let i = 0; i < this.allCitizens.length; i++) {
      const c = this.allCitizens[i];
      if (c.lod !== 'near') continue;
      const dx = c.nav.x - x;
      const dz = c.nav.z - z;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestSq) {
        bestSq = dSq;
        best = c;
      }
    }
    return best;
  }

  private bindRigToCitizen(rig: PooledNearRig, c: UrbanCitizenRecord): void {
    rig.inUseBy = c.id;
    rig.visualPivot.scale.setScalar(c.scale);
    const coatMat = this.coatMats[c.coatVariant];
    rig.coatMesh.material = coatMat;
    rig.leftSleeveMesh.material = coatMat;
    rig.rightSleeveMesh.material = coatMat;
    rig.hatMesh.visible = c.hasHat;
    rig.hatMesh.geometry = c.hatTall ? this.hatTallGeo : this.hatWideGeo;
    rig.scarfMesh.visible = c.biome === 'snowy_highlands' || c.biome === 'highland_cliffs' || c.role === 'traveler';
    rig.parcelMesh.visible = c.propKind === 'parcel';
    rig.rodMesh.visible = c.propKind === 'fishing_rod';
    rig.staffMesh.visible = c.propKind === 'staff';
    rig.lanternMesh.visible = c.propKind === 'lantern' || c.preferLantern;
    rig.root.visible = true;
  }

  public update(
    dt: number,
    elapsedTime: number,
    playerX: number,
    playerZ: number,
    scheduleCtx: ScheduleWeatherContext,
    nearbyObstacles?: readonly CylinderObstacle[]
  ): void {
    if (this.disposed) return;
    if (this.ownsLightRegistry) {
      this.lightRegistry.update(dt, elapsedTime);
    }

    const isBlocked = (x: number, z: number): boolean =>
      this.heightfield.getHeight(x, z) <= this.heightfield.waterLevel + 0.08 &&
      !this.heightfield.cityDistricts.isInsideCity(x, z, -2);

    const nearSq = URBAN_NEAR_RADIUS * URBAN_NEAR_RADIUS;
    const midSq = URBAN_MID_RADIUS * URBAN_MID_RADIUS;

    _nearCandidateDist.length = 0;
    _nearCandidateIdx.length = 0;

    // 1. Classify LOD tiers & find closest `MAX_URBAN_NEAR_RIGS` candidates
    for (let i = 0; i < this.allCitizens.length; i++) {
      const c = this.allCitizens[i];
      const dx = c.nav.x - playerX;
      const dz = c.nav.z - playerZ;
      const dSq = dx * dx + dz * dz;

      if (dSq <= nearSq) {
        _nearCandidateDist.push(dSq);
        _nearCandidateIdx.push(i);
        c.lod = 'mid'; // promoted to 'near' below if inside closest rig pool budget
      } else if (dSq <= midSq) {
        c.lod = 'mid';
      } else {
        c.lod = 'far';
      }
    }

    // Simple insertion selection keeping the closest MAX_URBAN_NEAR_RIGS candidates
    const keepNear = Math.min(MAX_URBAN_NEAR_RIGS, _nearCandidateIdx.length);
    for (let a = 0; a < keepNear; a++) {
      let bestPos = a;
      for (let b = a + 1; b < _nearCandidateIdx.length; b++) {
        if (_nearCandidateDist[b] < _nearCandidateDist[bestPos]) {
          bestPos = b;
        }
      }
      if (bestPos !== a) {
        const tmpD = _nearCandidateDist[a];
        _nearCandidateDist[a] = _nearCandidateDist[bestPos];
        _nearCandidateDist[bestPos] = tmpD;
        const tmpI = _nearCandidateIdx[a];
        _nearCandidateIdx[a] = _nearCandidateIdx[bestPos];
        _nearCandidateIdx[bestPos] = tmpI;
      }
      this.allCitizens[_nearCandidateIdx[a]].lod = 'near';
    }

    // 2. Release rigs no longer assigned to a `near` citizen
    for (let r = 0; r < this.nearRigPool.length; r++) {
      const rig = this.nearRigPool[r];
      if (!rig.inUseBy) continue;
      let stillNear = false;
      for (let a = 0; a < keepNear; a++) {
        const c = this.allCitizens[_nearCandidateIdx[a]];
        if (c.id === rig.inUseBy) {
          stillNear = true;
          c.pooledRigIndex = r;
          break;
        }
      }
      if (!stillNear) {
        rig.inUseBy = null;
        rig.root.visible = false;
      }
    }

    // Reset stale pooledRigIndex on non-near citizens
    for (let i = 0; i < this.allCitizens.length; i++) {
      const c = this.allCitizens[i];
      if (c.lod !== 'near') {
        c.pooledRigIndex = -1;
      }
    }

    // 3. Step citizens by LOD cadence & populate Near rigs / Mid instanced buffer
    let nearPlaced = 0;
    let midPlaced = 0;
    let farCount = 0;

    for (let i = 0; i < this.allCitizens.length; i++) {
      const c = this.allCitizens[i];

      if (c.lod === 'far') {
        farCount++;
        // Low-frequency schedule update (~1 Hz) without mesh or obstacle queries
        if (c.lastFarTick < 0 || elapsedTime - c.lastFarTick >= 1.0) {
          const stepDt = c.lastFarTick < 0 ? 0.1 : Math.min(1.0, elapsedTime - c.lastFarTick);
          c.lastFarTick = elapsedTime;
          resolveCitizenScheduleInto(c.role, scheduleCtx, _directiveScratch, c.hourOffset);
          c.activity = _directiveScratch.activity;
          c.preferLantern = _directiveScratch.preferLantern;
          stepPedestrianWalker(c.graph, c.nav, _directiveScratch.anchor, c.seedInt, {
            speed: 1.35 * _directiveScratch.speedMultiplier,
            dt: stepDt,
            isBlockedAt: isBlocked,
          });
        }
        continue;
      }

      if (c.lod === 'mid') {
        if (c.lastMidTick < 0 || elapsedTime - c.lastMidTick >= 0.1) {
          const stepDt = c.lastMidTick < 0 ? dt : Math.min(0.2, elapsedTime - c.lastMidTick);
          c.lastMidTick = elapsedTime;
          resolveCitizenScheduleInto(c.role, scheduleCtx, _directiveScratch, c.hourOffset);
          c.activity = _directiveScratch.activity;
          c.preferLantern = _directiveScratch.preferLantern;
          c.moving = stepPedestrianWalker(c.graph, c.nav, _directiveScratch.anchor, c.seedInt, {
            speed: 1.42 * _directiveScratch.speedMultiplier,
            dt: stepDt,
            isBlockedAt: isBlocked,
          });
          c.y = this.heightfield.getHeight(c.nav.x, c.nav.z);
          if (c.moving) c.animPhase += stepDt * 6.0;
        }
        if (midPlaced < MAX_URBAN_MID_INSTANCES) {
          const bob = c.moving ? Math.abs(Math.sin(c.animPhase)) * 0.04 : 0;
          _dummy.position.set(c.nav.x, c.y + bob, c.nav.z);
          _dummy.rotation.set(0, c.nav.yaw, 0);
          _dummy.scale.setScalar(c.scale);
          _dummy.updateMatrix();
          this.midBodyInstanced.setMatrixAt(midPlaced, _dummy.matrix);
          _tmpColor.setHex(COAT_TINT_HEX[c.coatVariant]);
          this.midBodyInstanced.setColorAt(midPlaced, _tmpColor);
          this.midHatInstanced.setMatrixAt(midPlaced, _dummy.matrix);
          this.midHatInstanced.setColorAt(midPlaced, _hatColor);
          midPlaced++;
        }
        continue;
      }

      // Near LOD: full frame-rate schedule + steering + obstacle avoidance + articulated rig animation
      resolveCitizenScheduleInto(c.role, scheduleCtx, _directiveScratch, c.hourOffset);
      c.activity = _directiveScratch.activity;
      c.preferLantern = _directiveScratch.preferLantern;
      c.moving = stepPedestrianWalker(c.graph, c.nav, _directiveScratch.anchor, c.seedInt, {
        speed: 1.48 * _directiveScratch.speedMultiplier,
        dt,
        avoidObstacles: nearbyObstacles,
        isBlockedAt: isBlocked,
      });
      c.y = this.heightfield.getHeight(c.nav.x, c.nav.z);

      let rigIdx = c.pooledRigIndex;
      if (rigIdx === -1) {
        for (let r = 0; r < this.nearRigPool.length; r++) {
          if (this.nearRigPool[r].inUseBy === null) {
            rigIdx = r;
            c.pooledRigIndex = r;
            this.bindRigToCitizen(this.nearRigPool[r], c);
            break;
          }
        }
      }
      if (rigIdx === -1) continue;

      const rig = this.nearRigPool[rigIdx];
      rig.lanternMesh.visible = c.propKind === 'lantern' || c.preferLantern;
      rig.root.position.set(c.nav.x, c.y, c.nav.z);
      rig.root.rotation.y = c.nav.yaw;

      const breath = Math.sin(elapsedTime * 2.0 + c.seedInt * 0.13);
      if (c.moving) {
        c.animPhase += dt * (6.4 * _directiveScratch.speedMultiplier);
        const stride = Math.sin(c.animPhase);
        rig.visualPivot.position.y = Math.abs(stride) * 0.045;
        rig.torsoGroup.rotation.x = 0.05;
        rig.torsoGroup.rotation.y = stride * 0.07;
        rig.leftShoulder.rotation.x = -stride * 0.36;
        rig.rightShoulder.rotation.x = stride * 0.28;
        rig.headGroup.rotation.x = -0.02;
        rig.headGroup.rotation.y = Math.sin(elapsedTime * 0.9 + c.seedInt) * 0.08;
      } else if (c.activity === 'work' || c.activity === 'prepare_shop' || c.activity === 'fish_dock') {
        const workWave = Math.sin(elapsedTime * 2.8 + c.seedInt);
        rig.visualPivot.position.y = breath * 0.014;
        rig.torsoGroup.rotation.x = 0.08 + workWave * 0.04;
        rig.leftShoulder.rotation.x = -0.25 + workWave * 0.12;
        rig.rightShoulder.rotation.x = -0.32 - workWave * 0.14;
        rig.headGroup.rotation.x = 0.12;
        rig.headGroup.rotation.y = workWave * 0.09;
      } else {
        rig.visualPivot.position.y = breath * 0.015;
        rig.torsoGroup.rotation.x = 0.02 + breath * 0.015;
        rig.torsoGroup.rotation.y = 0;
        rig.leftShoulder.rotation.x = breath * 0.04;
        rig.rightShoulder.rotation.x = -breath * 0.03;
        rig.headGroup.rotation.x = -breath * 0.02;
        rig.headGroup.rotation.y = Math.sin(elapsedTime * 0.7 + c.seedInt) * 0.14;
      }
      nearPlaced++;
    }

    this.midBodyInstanced.count = midPlaced;
    this.midBodyInstanced.instanceMatrix.needsUpdate = true;
    if (this.midBodyInstanced.instanceColor) this.midBodyInstanced.instanceColor.needsUpdate = true;

    this.midHatInstanced.count = midPlaced;
    this.midHatInstanced.instanceMatrix.needsUpdate = true;
    if (this.midHatInstanced.instanceColor) this.midHatInstanced.instanceColor.needsUpdate = true;

    this.nearCount = nearPlaced;
    this.midCount = midPlaced;
    this.farCount = farCount;
  }

  public setWireframe(wireframe: boolean): void {
    this.legMat.wireframe = wireframe;
    this.headMat.wireframe = wireframe;
    this.hatMat.wireframe = wireframe;
    this.coatMats.silver.wireframe = wireframe;
    this.coatMats.crimson.wireframe = wireframe;
    this.coatMats.emerald.wireframe = wireframe;
    this.coatMats.indigo.wireframe = wireframe;
    this.coatMats.ochre.wireframe = wireframe;
    this.lanternEmissiveMat.wireframe = wireframe;
    this.midBodyMat.wireframe = wireframe;
    this.midHatMat.wireframe = wireframe;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.allCitizens.length = 0;
    this.citizensByChunk.clear();
    this.savedChunkStates.clear();
    this.navGraphByChunk.clear();
    this.nearRigPool.length = 0;
    this.group.clear();

    this.legsGeo.dispose();
    this.coatGeo.dispose();
    this.sleeveGeo.dispose();
    this.headGeo.dispose();
    this.hatWideGeo.dispose();
    this.hatTallGeo.dispose();
    this.scarfGeo.dispose();
    this.parcelGeo.dispose();
    this.rodGeo.dispose();
    this.staffGeo.dispose();
    this.lanternGeo.dispose();
    this.midBodyGeo.dispose();
    this.midHatGeo.dispose();

    this.legMat.dispose();
    this.headMat.dispose();
    this.hatMat.dispose();
    this.coatMats.silver.dispose();
    this.coatMats.crimson.dispose();
    this.coatMats.emerald.dispose();
    this.coatMats.indigo.dispose();
    this.coatMats.ochre.dispose();
    this.lanternEmissiveMat.dispose();
    this.midBodyMat.dispose();
    this.midHatMat.dispose();

    if (this.ownedAtlas) {
      this.ownedAtlas.dispose();
    }
    if (this.ownsLightRegistry) {
      this.lightRegistry.dispose();
    }
  }
}
