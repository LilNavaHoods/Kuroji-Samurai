import * as THREE from 'three';
import { AsciiSurfaceMaterial, SceneLightRegistry } from '../graphics/AsciiSurfaceMaterial';
import { GlyphAtlasGenerator } from '../graphics/GlyphAtlasGenerator';
import type { ProceduralTextureLibrary } from '../graphics/ProceduralTextureLibrary';
import { SURFACE_HERO_RAMP } from '../graphics/asciiMath';
import { BiomeId } from '../world/BiomeSystem';
import {
  OPEN_WORLD_CHUNK_SIZE,
  OPEN_WORLD_WATER_LEVEL,
  StructureArchetypeId,
  TerrainHeightfield,
} from '../world/TerrainHeightfield';
import { hash2DInt, mulberry32 } from '../world/WorldSeed';
import {
  stepWildlifeEntityAi,
  type WildlifeAiState,
  type WildlifeEntityState,
  type WildlifeSoundCue,
  type WildlifeSpecies,
  type WildlifeStimulus,
} from './wildlifeAi';

export {
  stepWildlifeEntityAi,
  type WildlifeAiState,
  type WildlifeEntityState,
  type WildlifeSoundCue,
  type WildlifeSpecies,
  type WildlifeStimulus,
};

export interface WildlifeSystemOptions {
  atlas?: GlyphAtlasGenerator;
  lightRegistry?: SceneLightRegistry;
  pbrTextures?: ProceduralTextureLibrary;
  onSoundCue?: (cue: WildlifeSoundCue) => void;
}

interface ActiveAnimalVisual {
  entity: WildlifeEntityState;
  chunkKey: string;
  group: THREE.Group;
  bodyMesh?: THREE.Mesh;
  headPivot?: THREE.Group;
  tailPivot?: THREE.Group;
}

const MAX_ACTIVE_VERTEBRATES = 22;
const MAX_GLOW_INSTANCES = 88;
const _dummy = new THREE.Object3D();
const _tmpColor = new THREE.Color();

/**
 * Pure Three.js non-indexed geometry merger preserving position, normal & UV attributes
 * so every animal silhouette renders crisply under `AsciiSurfaceMaterial`.
 */
function mergeSimpleGeometries(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const nonIndexed = parts.map((g) => {
    const ni = g.index ? g.toNonIndexed() : g.clone();
    if (!ni.getAttribute('normal')) ni.computeVertexNormals();
    g.dispose();
    return ni;
  });

  let totalVerts = 0;
  for (let i = 0; i < nonIndexed.length; i++) {
    totalVerts += nonIndexed[i].getAttribute('position').count;
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  let offset = 0;

  for (let i = 0; i < nonIndexed.length; i++) {
    const posAttr = nonIndexed[i].getAttribute('position');
    const normAttr = nonIndexed[i].getAttribute('normal');
    const uvAttr = nonIndexed[i].getAttribute('uv');
    positions.set(posAttr.array as Float32Array, offset * 3);
    normals.set(normAttr.array as Float32Array, offset * 3);
    if (uvAttr) {
      uvs.set(uvAttr.array as Float32Array, offset * 2);
    }
    offset += posAttr.count;
    nonIndexed[i].dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  return merged;
}

/**
 * Biome-Bound 100% ASCII Surface Wildlife System:
 * - `moonlit_plains`: small grazing deer groups (`wildlifeDarkCoat` ASCII fur)
 * - `shadow_forest`: perched nocturnal crow flocks (`ravenSilhouette`) that burst into circling flight
 * - `highland_cliffs` (and `ancient_ruins`): solitary spirit foxes (`spiritFoxAmber`) with subtle amber-glowing tail tip
 * - `misty_wetlands`: luminous fireflies & shallow-river koi (batched 1 DC `InstancedMesh`)
 */
export class WildlifeSystem {
  public readonly group = new THREE.Group();

  private readonly heightfield: TerrainHeightfield;
  private readonly onSoundCue?: (cue: WildlifeSoundCue) => void;
  private readonly ownedAtlas: GlyphAtlasGenerator | null;
  private readonly ownsLightRegistry: boolean;
  private readonly lightRegistry: SceneLightRegistry;

  private readonly animalsByChunk = new Map<string, ActiveAnimalVisual[]>();
  private readonly allAnimals: ActiveAnimalVisual[] = [];
  private readonly glowEntitiesByChunk = new Map<string, WildlifeEntityState[]>();
  private readonly allGlowEntities: WildlifeEntityState[] = [];

  // Merged shared silhouettes (1-2 DC per vertebrate)
  private readonly deerTorsoLegsGeo: THREE.BufferGeometry;
  private readonly deerHeadAntlersGeo: THREE.BufferGeometry;
  private readonly foxBodyHeadGeo: THREE.BufferGeometry;
  private readonly foxTailGeo: THREE.BufferGeometry;
  private readonly foxTailTipGeo: THREE.BufferGeometry;
  private readonly crowSilhouetteGeo: THREE.BufferGeometry;
  private readonly hareGeo: THREE.BufferGeometry;
  private readonly boarGeo: THREE.BufferGeometry;
  private readonly heronGeo: THREE.BufferGeometry;
  private readonly lizardGeo: THREE.BufferGeometry;
  private readonly seabirdGeo: THREE.BufferGeometry;

  private readonly glowGeo = new THREE.OctahedronGeometry(0.11, 0);
  private readonly glowInstanced: THREE.InstancedMesh;

  private readonly deerMat: AsciiSurfaceMaterial;
  private readonly foxMat: AsciiSurfaceMaterial;
  private readonly foxTailMat: AsciiSurfaceMaterial;
  private readonly foxTailTipEmberMat: THREE.MeshBasicMaterial;
  private readonly crowMat: AsciiSurfaceMaterial;
  private readonly hareMat: AsciiSurfaceMaterial;
  private readonly seabirdMat: AsciiSurfaceMaterial;
  private readonly lizardMat: AsciiSurfaceMaterial;
  private readonly glowMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    toneMapped: false,
  });

  private disposed = false;

  constructor(
    heightfield: TerrainHeightfield,
    optionsOrCallback?: WildlifeSystemOptions | ((cue: WildlifeSoundCue) => void)
  ) {
    this.heightfield = heightfield;
    const opts: WildlifeSystemOptions =
      typeof optionsOrCallback === 'function'
        ? { onSoundCue: optionsOrCallback }
        : (optionsOrCallback ?? {});
    this.onSoundCue = opts.onSoundCue;

    if (opts.lightRegistry) {
      this.lightRegistry = opts.lightRegistry;
      this.ownsLightRegistry = false;
    } else {
      this.lightRegistry = new SceneLightRegistry();
      this.ownsLightRegistry = true;
    }

    if (opts.atlas) {
      this.ownedAtlas = null;
    } else {
      this.ownedAtlas = GlyphAtlasGenerator.createSurfaceStripAtlas(SURFACE_HERO_RAMP, 2);
    }
    const surfaceAtlas = opts.atlas ?? this.ownedAtlas!;

    const furPbr = opts.pbrTextures?.organicFurFeather;

    // 100% AsciiSurfaceMaterial fauna presets with 512 PBR fur/plumage relief (zero smooth/plastic white meshes!)
    this.deerMat = new AsciiSurfaceMaterial({
      atlas: surfaceAtlas,
      lightRegistry: this.lightRegistry,
      preset: 'wildlifeDarkCoat',
      pbrSet: furPbr,
      normalScale: 1.12,
      baseColor: 0x877b6f,
      rimColor: 0xc2d4e2,
      triplanarScale: 8.4,
    });

    this.foxMat = new AsciiSurfaceMaterial({
      atlas: surfaceAtlas,
      lightRegistry: this.lightRegistry,
      preset: 'spiritFoxAmber',
      pbrSet: furPbr,
      normalScale: 1.15,
      triplanarScale: 9.2,
    });

    this.foxTailMat = new AsciiSurfaceMaterial({
      atlas: surfaceAtlas,
      lightRegistry: this.lightRegistry,
      preset: 'spiritFoxAmber',
      pbrSet: furPbr,
      normalScale: 1.1,
      baseColor: 0xf0a65a,
      rimColor: 0xffe09c,
      rimStrength: 1.08,
      lumScale: 1.06,
      triplanarScale: 10.0,
    });

    // Subtle restrained warm amber ember tip on the Spirit Fox's tail
    this.foxTailTipEmberMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(1.45, 0.88, 0.34),
      toneMapped: false,
    });

    this.crowMat = new AsciiSurfaceMaterial({
      atlas: surfaceAtlas,
      lightRegistry: this.lightRegistry,
      preset: 'ravenSilhouette',
      pbrSet: furPbr,
      normalScale: 1.05,
      side: THREE.DoubleSide,
    });

    this.hareMat = new AsciiSurfaceMaterial({
      atlas: surfaceAtlas,
      lightRegistry: this.lightRegistry,
      preset: 'wildlifeDarkCoat',
      pbrSet: furPbr,
      normalScale: 1.0,
      baseColor: 0xc8d2db,
      rimColor: 0xe6f0fa,
      triplanarScale: 10.5,
    });

    this.seabirdMat = new AsciiSurfaceMaterial({
      atlas: surfaceAtlas,
      lightRegistry: this.lightRegistry,
      preset: 'wildlifeDarkCoat',
      pbrSet: furPbr,
      normalScale: 0.9,
      baseColor: 0xd0dce8,
      rimColor: 0xf4f9ff,
      side: THREE.DoubleSide,
    });

    this.lizardMat = new AsciiSurfaceMaterial({
      atlas: surfaceAtlas,
      lightRegistry: this.lightRegistry,
      preset: 'spiritFoxAmber',
      pbrSet: furPbr,
      normalScale: 1.15,
      baseColor: 0xa68f5d,
      rimColor: 0xd8c38c,
      triplanarScale: 11.2,
    });

    // 1. Merged Deer torso + 4 slender legs + short tail (1 DC)
    const deerBody = new THREE.CylinderGeometry(0.24, 0.21, 1.18, 9);
    deerBody.rotateX(Math.PI * 0.5);
    deerBody.scale(0.95, 1.08, 1.0);
    deerBody.translate(0, 0.86, 0);
    const deerTail = new THREE.ConeGeometry(0.08, 0.24, 5);
    deerTail.rotateX(-Math.PI * 0.35);
    deerTail.translate(0, 0.96, -0.62);
    const legCoords: Array<[number, number]> = [
      [-0.16, 0.42],
      [0.16, 0.42],
      [-0.16, -0.42],
      [0.16, -0.42],
    ];
    const deerParts: THREE.BufferGeometry[] = [deerBody, deerTail];
    for (let i = 0; i < legCoords.length; i++) {
      const upperLeg = new THREE.CylinderGeometry(0.068, 0.050, 0.35, 6);
      upperLeg.translate(legCoords[i][0], 0.52, legCoords[i][1]);
      const lowerLeg = new THREE.CylinderGeometry(0.044, 0.036, 0.36, 6);
      lowerLeg.translate(legCoords[i][0], 0.18, legCoords[i][1]);
      deerParts.push(upperLeg, lowerLeg);
    }
    this.deerTorsoLegsGeo = mergeSimpleGeometries(deerParts);

    // 2. Merged Deer neck + tapered head/muzzle + branching 2-tine antlers (1 DC)
    const neck = new THREE.CylinderGeometry(0.11, 0.15, 0.56, 8);
    neck.rotateX(0.22);
    neck.translate(0, 0.24, 0.08);
    const head = new THREE.BoxGeometry(0.22, 0.22, 0.32);
    head.translate(0, 0.54, 0.18);
    const deerSnout = new THREE.ConeGeometry(0.09, 0.22, 6);
    deerSnout.rotateX(Math.PI * 0.5);
    deerSnout.translate(0, 0.51, 0.40);
    const deerEarL = new THREE.ConeGeometry(0.045, 0.14, 4);
    deerEarL.rotateZ(0.45);
    deerEarL.translate(-0.14, 0.65, 0.08);
    const deerEarR = new THREE.ConeGeometry(0.045, 0.14, 4);
    deerEarR.rotateZ(-0.45);
    deerEarR.translate(0.14, 0.65, 0.08);
    const leftAntler = new THREE.CylinderGeometry(0.018, 0.028, 0.50, 5);
    leftAntler.rotateZ(0.34);
    leftAntler.translate(-0.14, 0.82, 0.14);
    const leftTine = new THREE.CylinderGeometry(0.012, 0.018, 0.24, 5);
    leftTine.rotateX(0.42);
    leftTine.rotateZ(0.15);
    leftTine.translate(-0.18, 0.88, 0.22);
    const rightAntler = new THREE.CylinderGeometry(0.018, 0.028, 0.50, 5);
    rightAntler.rotateZ(-0.34);
    rightAntler.translate(0.14, 0.82, 0.14);
    const rightTine = new THREE.CylinderGeometry(0.012, 0.018, 0.24, 5);
    rightTine.rotateX(0.42);
    rightTine.rotateZ(-0.15);
    rightTine.translate(0.18, 0.88, 0.22);
    this.deerHeadAntlersGeo = mergeSimpleGeometries([
      neck,
      head,
      deerSnout,
      deerEarL,
      deerEarR,
      leftAntler,
      leftTine,
      rightAntler,
      rightTine,
    ]);

    // 3. Merged Spirit Fox body + neck ruff + 4 slim legs + pointed ears + snout
    const fBody = new THREE.CylinderGeometry(0.155, 0.135, 0.78, 8);
    fBody.rotateX(Math.PI * 0.5);
    fBody.translate(0, 0.44, 0);
    const fRuff = new THREE.ConeGeometry(0.18, 0.24, 7);
    fRuff.rotateX(-Math.PI * 0.36);
    fRuff.translate(0, 0.50, 0.26);
    const fHead = new THREE.ConeGeometry(0.15, 0.38, 7);
    fHead.rotateX(Math.PI * 0.5);
    fHead.translate(0, 0.54, 0.48);
    const fEarL = new THREE.ConeGeometry(0.05, 0.16, 4);
    fEarL.translate(-0.08, 0.71, 0.34);
    const fEarR = new THREE.ConeGeometry(0.05, 0.16, 4);
    fEarR.translate(0.08, 0.71, 0.34);
    const foxParts: THREE.BufferGeometry[] = [fBody, fRuff, fHead, fEarL, fEarR];
    for (const [lx, lz] of [
      [-0.1, 0.26],
      [0.1, 0.26],
      [-0.1, -0.26],
      [0.1, -0.26],
    ]) {
      const fLeg = new THREE.CylinderGeometry(0.044, 0.034, 0.36, 6);
      fLeg.translate(lx, 0.18, lz);
      foxParts.push(fLeg);
    }
    this.foxBodyHeadGeo = mergeSimpleGeometries(foxParts);

    const fTail = new THREE.ConeGeometry(0.14, 0.60, 7);
    fTail.rotateX(-Math.PI * 0.36);
    fTail.translate(0, 0.12, -0.22);
    this.foxTailGeo = fTail;

    const fTailTip = new THREE.OctahedronGeometry(0.095, 0);
    fTailTip.translate(0, 0.24, -0.44);
    this.foxTailTipGeo = fTailTip;

    // 4. Merged Nocturnal Crow silhouette (body + head + beak + swept wings + tail fan)
    const cBody = new THREE.ConeGeometry(0.12, 0.44, 7);
    cBody.rotateX(Math.PI * 0.5);
    const cHead = new THREE.SphereGeometry(0.075, 7, 6);
    cHead.translate(0, 0.03, 0.22);
    const cBeak = new THREE.ConeGeometry(0.032, 0.14, 5);
    cBeak.rotateX(Math.PI * 0.5);
    cBeak.translate(0, 0.02, 0.32);
    const cTail = new THREE.BoxGeometry(0.22, 0.03, 0.18);
    cTail.translate(0, 0.01, -0.26);
    const cLeft = new THREE.BoxGeometry(0.48, 0.04, 0.22);
    cLeft.rotateZ(0.18);
    cLeft.translate(-0.26, 0.05, 0);
    const cRight = new THREE.BoxGeometry(0.48, 0.04, 0.22);
    cRight.rotateZ(-0.18);
    cRight.translate(0.26, 0.05, 0);
    this.crowSilhouetteGeo = mergeSimpleGeometries([cBody, cHead, cBeak, cTail, cLeft, cRight]);

    // 5. Hare silhouette (compact hunched body, tall swept ears, round cottontail)
    const hBody = new THREE.SphereGeometry(0.18, 8, 6);
    hBody.scale(0.85, 0.8, 1.25);
    hBody.translate(0, 0.18, 0);
    const hHead = new THREE.SphereGeometry(0.11, 7, 6);
    hHead.translate(0, 0.28, 0.19);
    const hEarL = new THREE.ConeGeometry(0.036, 0.24, 5);
    hEarL.rotateX(-0.28);
    hEarL.translate(-0.055, 0.44, 0.14);
    const hEarR = new THREE.ConeGeometry(0.036, 0.24, 5);
    hEarR.rotateX(-0.28);
    hEarR.translate(0.055, 0.44, 0.14);
    const hTail = new THREE.SphereGeometry(0.065, 6, 5);
    hTail.translate(0, 0.19, -0.24);
    this.hareGeo = mergeSimpleGeometries([hBody, hHead, hEarL, hEarR, hTail]);

    // 6. Boar silhouette (stout low barrel body, snout, tusks, dorsal ridge, short legs)
    const bBody = new THREE.CylinderGeometry(0.28, 0.26, 0.96, 8);
    bBody.rotateX(Math.PI * 0.5);
    bBody.scale(0.95, 1.08, 1.0);
    bBody.translate(0, 0.52, 0);
    const bRidge = new THREE.BoxGeometry(0.12, 0.18, 0.72);
    bRidge.translate(0, 0.82, 0.06);
    const bSnout = new THREE.ConeGeometry(0.18, 0.42, 7);
    bSnout.rotateX(Math.PI * 0.5);
    bSnout.translate(0, 0.48, 0.62);
    const bTuskL = new THREE.ConeGeometry(0.025, 0.16, 4);
    bTuskL.rotateX(0.45);
    bTuskL.translate(-0.11, 0.46, 0.72);
    const bTuskR = new THREE.ConeGeometry(0.025, 0.16, 4);
    bTuskR.rotateX(0.45);
    bTuskR.translate(0.11, 0.46, 0.72);
    const boarParts: THREE.BufferGeometry[] = [bBody, bRidge, bSnout, bTuskL, bTuskR];
    for (const [lx, lz] of [
      [-0.18, 0.3],
      [0.18, 0.3],
      [-0.18, -0.3],
      [0.18, -0.3],
    ]) {
      const bLeg = new THREE.CylinderGeometry(0.068, 0.052, 0.38, 6);
      bLeg.translate(lx, 0.19, lz);
      boarParts.push(bLeg);
    }
    this.boarGeo = mergeSimpleGeometries(boarParts);

    // 7. Heron silhouette (stilt legs, slender body, curved neck, dagger beak)
    const hrBody = new THREE.SphereGeometry(0.18, 8, 6);
    hrBody.scale(0.8, 0.9, 1.4);
    hrBody.translate(0, 0.78, 0);
    const hrNeck = new THREE.CylinderGeometry(0.04, 0.065, 0.62, 6);
    hrNeck.rotateX(0.28);
    hrNeck.translate(0, 1.12, 0.22);
    const hrHead = new THREE.SphereGeometry(0.075, 6, 5);
    hrHead.translate(0, 1.42, 0.34);
    const hrBeak = new THREE.ConeGeometry(0.026, 0.28, 5);
    hrBeak.rotateX(Math.PI * 0.5);
    hrBeak.translate(0, 1.41, 0.50);
    const hrLegL = new THREE.CylinderGeometry(0.022, 0.018, 0.76, 5);
    hrLegL.translate(-0.08, 0.38, 0);
    const hrLegR = new THREE.CylinderGeometry(0.022, 0.018, 0.76, 5);
    hrLegR.translate(0.08, 0.38, 0);
    const hrWingL = new THREE.BoxGeometry(0.06, 0.22, 0.44);
    hrWingL.translate(-0.15, 0.78, -0.02);
    const hrWingR = new THREE.BoxGeometry(0.06, 0.22, 0.44);
    hrWingR.translate(0.15, 0.78, -0.02);
    this.heronGeo = mergeSimpleGeometries([hrBody, hrNeck, hrHead, hrBeak, hrLegL, hrLegR, hrWingL, hrWingR]);

    // 8. Desert/Savanna Lizard silhouette (flat body, splayed legs, long tapered tail)
    const lzBody = new THREE.CylinderGeometry(0.08, 0.095, 0.44, 6);
    lzBody.rotateX(Math.PI * 0.5);
    lzBody.scale(1.2, 0.55, 1.0);
    lzBody.translate(0, 0.09, 0);
    const lzHead = new THREE.ConeGeometry(0.07, 0.18, 5);
    lzHead.rotateX(Math.PI * 0.5);
    lzHead.translate(0, 0.10, 0.29);
    const lzTail = new THREE.ConeGeometry(0.06, 0.46, 5);
    lzTail.rotateX(-Math.PI * 0.5);
    lzTail.translate(0, 0.07, -0.44);
    this.lizardGeo = mergeSimpleGeometries([lzBody, lzHead, lzTail]);

    // 9. Seabird / Gull silhouette (wider soaring wings)
    const sbBody = new THREE.ConeGeometry(0.11, 0.46, 7);
    sbBody.rotateX(Math.PI * 0.5);
    const sbHead = new THREE.SphereGeometry(0.07, 6, 5);
    sbHead.translate(0, 0.03, 0.22);
    const sbLeft = new THREE.BoxGeometry(0.68, 0.035, 0.2);
    sbLeft.rotateZ(0.14);
    sbLeft.translate(-0.36, 0.05, 0);
    const sbRight = new THREE.BoxGeometry(0.68, 0.035, 0.2);
    sbRight.rotateZ(-0.14);
    sbRight.translate(0.36, 0.05, 0);
    this.seabirdGeo = mergeSimpleGeometries([sbBody, sbHead, sbLeft, sbRight]);

    this.glowInstanced = new THREE.InstancedMesh(this.glowGeo, this.glowMat, MAX_GLOW_INSTANCES);
    this.glowInstanced.count = 0;
    this.glowInstanced.frustumCulled = false;
    this.glowInstanced.userData.skipNormalPass = true;
    this.group.add(this.glowInstanced);
  }

  public onChunkLoaded(
    chunkKey: string,
    chunkX: number,
    chunkZ: number,
    biome: BiomeId,
    propertyArchetype?: StructureArchetypeId | null
  ): void {
    if (this.disposed || this.animalsByChunk.has(chunkKey)) return;

    const rng = mulberry32(hash2DInt(chunkX, chunkZ, (this.heightfield.seed + 77317) | 0));
    const chunkAnimals: ActiveAnimalVisual[] = [];
    const chunkGlows: WildlifeEntityState[] = [];
    const minX = chunkX * OPEN_WORLD_CHUNK_SIZE;
    const minZ = chunkZ * OPEN_WORLD_CHUNK_SIZE;

    const canAddVertebrate = (): boolean =>
      this.allAnimals.length + chunkAnimals.length < MAX_ACTIVE_VERTEBRATES;

    // Starter chunk (0,0) spawns rooftop birds inside the reserved central capital core
    if (chunkX === 0 && chunkZ === 0) {
      const birdA = this.spawnCrow('crow_0,0_a', chunkKey, -16.5, -17.5, true, rng(), biome);
      if (canAddVertebrate()) chunkAnimals.push(birdA);
      const birdB = this.spawnCrow('crow_0,0_b', chunkKey, 16.5, -18.5, true, rng(), biome);
      if (canAddVertebrate()) chunkAnimals.push(birdB);
    } else {
      // Regional Continent Biome-Bound Fauna Rules across all 8 canonical biomes:
      // 1. Plains / Snowy Highlands / Savanna: grazing stags & regional deer herds
      if (
        (biome === 'moonlit_plains' || biome === 'snowy_highlands' || biome === 'savanna') &&
        rng() < 0.72
      ) {
        const herdX = minX + 12 + rng() * (OPEN_WORLD_CHUNK_SIZE - 24);
        const herdZ = minZ + 12 + rng() * (OPEN_WORLD_CHUNK_SIZE - 24);
        const herdSize = 2 + (rng() < 0.35 ? 1 : 0);
        for (let i = 0; i < herdSize && canAddVertebrate(); i++) {
          const ox = herdX + (rng() - 0.5) * 6.0;
          const oz = herdZ + (rng() - 0.5) * 6.0;
          const deer = this.spawnDeer(`deer_${chunkKey}_${i}`, chunkKey, ox, oz, rng(), biome);
          if (deer) chunkAnimals.push(deer);
        }
      }

      // 2. Shadow Forest / Coastal Beach / Desert / Wetlands: regional birds (crows, gulls, hawks)
      if (
        (biome === 'shadow_forest' ||
          biome === 'coastal_beach' ||
          biome === 'desert' ||
          biome === 'misty_wetlands') &&
        rng() < 0.72
      ) {
        const roostX = minX + 12 + rng() * (OPEN_WORLD_CHUNK_SIZE - 24);
        const roostZ = minZ + 12 + rng() * (OPEN_WORLD_CHUNK_SIZE - 24);
        const startFly = biome === 'coastal_beach' || biome === 'desert';
        const crowCount = 2 + (rng() < 0.3 ? 1 : 0);
        for (let i = 0; i < crowCount && canAddVertebrate(); i++) {
          const cx = roostX + (rng() - 0.5) * 5.0;
          const cz = roostZ + (rng() - 0.5) * 5.0;
          chunkAnimals.push(
            this.spawnCrow(`crow_${chunkKey}_${i}`, chunkKey, cx, cz, startFly, rng(), biome)
          );
        }
      }

      // 3. Highland Cliffs / Snowy Highlands / Desert / Savanna / Shadow Forest edges: regional foxes
      if (
        (biome === 'highland_cliffs' ||
          biome === 'snowy_highlands' ||
          biome === 'desert' ||
          biome === 'savanna' ||
          biome === 'shadow_forest') &&
        rng() < 0.62 &&
        canAddVertebrate()
      ) {
        const fx = minX + 12 + rng() * (OPEN_WORLD_CHUNK_SIZE - 24);
        const fz = minZ + 12 + rng() * (OPEN_WORLD_CHUNK_SIZE - 24);
        const fox = this.spawnFox(`fox_${chunkKey}_0`, chunkKey, fx, fz, rng(), biome, false);
        if (fox) chunkAnimals.push(fox);
      }

      // 4. Module 6 Biome-Specialist Fauna (within exact MAX_ACTIVE_VERTEBRATES cap)
      if (
        (biome === 'snowy_highlands' || biome === 'moonlit_plains' || biome === 'shadow_forest' || biome === 'highland_cliffs') &&
        rng() < 0.48 &&
        canAddVertebrate()
      ) {
        const hx = minX + 10 + rng() * (OPEN_WORLD_CHUNK_SIZE - 20);
        const hz = minZ + 10 + rng() * (OPEN_WORLD_CHUNK_SIZE - 20);
        const hare = this.spawnSmallGroundSpecies('hare', `hare_${chunkKey}_0`, chunkKey, hx, hz, rng(), biome);
        if (hare) chunkAnimals.push(hare);
      }

      if ((biome === 'shadow_forest' || biome === 'savanna') && rng() < 0.42 && canAddVertebrate()) {
        const bx = minX + 12 + rng() * (OPEN_WORLD_CHUNK_SIZE - 24);
        const bz = minZ + 12 + rng() * (OPEN_WORLD_CHUNK_SIZE - 24);
        const boar = this.spawnSmallGroundSpecies('boar', `boar_${chunkKey}_0`, chunkKey, bx, bz, rng(), biome);
        if (boar) chunkAnimals.push(boar);
      }

      if ((biome === 'desert' || biome === 'savanna') && rng() < 0.36 && canAddVertebrate()) {
        const lx = minX + 12 + rng() * (OPEN_WORLD_CHUNK_SIZE - 24);
        const lz = minZ + 12 + rng() * (OPEN_WORLD_CHUNK_SIZE - 24);
        const lizard = this.spawnSmallGroundSpecies('lizard', `lizard_${chunkKey}_0`, chunkKey, lx, lz, rng(), biome);
        if (lizard) chunkAnimals.push(lizard);
      }

      if ((biome === 'misty_wetlands' || biome === 'coastal_beach') && rng() < 0.55 && canAddVertebrate()) {
        const sx = minX + 10 + rng() * (OPEN_WORLD_CHUNK_SIZE - 20);
        const sz = minZ + 10 + rng() * (OPEN_WORLD_CHUNK_SIZE - 20);
        if (biome === 'coastal_beach' && rng() < 0.5) {
          chunkAnimals.push(this.spawnSeabird(`seabird_${chunkKey}_0`, chunkKey, sx, sz, rng(), biome));
        } else {
          const heron = this.spawnHeron(`heron_${chunkKey}_0`, chunkKey, sx, sz, rng(), biome);
          if (heron) chunkAnimals.push(heron);
        }
      }
    }

    // Special Structure Hook: `ancient_ruins` has a patrolling spirit fox; `hamlet_village` has a friendly domestic companion!
    if (
      (propertyArchetype === 'ancient_ruins' || propertyArchetype === 'hamlet_village') &&
      canAddVertebrate()
    ) {
      const prop = this.heightfield.getChunkPropertySpec(chunkX, chunkZ);
      if (prop) {
        const isDomestic = propertyArchetype === 'hamlet_village';
        const specialFox = this.spawnFox(
          `fox_${chunkKey}_${isDomestic ? 'village' : 'ruins'}`,
          chunkKey,
          prop.centerX + (isDomestic ? 1.9 : 2.8),
          prop.centerZ + (isDomestic ? 2.6 : 2.4),
          rng(),
          biome,
          isDomestic
        );
        if (specialFox) chunkAnimals.push(specialFox);
      }
    }

    // 4. Fireflies & Koi (wetlands, forest streams, coastal coves)
    const glowAttempts =
      biome === 'misty_wetlands'
        ? 16
        : biome === 'shadow_forest' || biome === 'coastal_beach'
          ? 10
          : 5;
    const maxChunkGlows =
      biome === 'misty_wetlands' ? 14 : biome === 'shadow_forest' ? 10 : 4;
    for (let i = 0; i < glowAttempts && chunkGlows.length < maxChunkGlows; i++) {
      const gx = minX + 6 + rng() * (OPEN_WORLD_CHUNK_SIZE - 12);
      const gz = minZ + 6 + rng() * (OPEN_WORLD_CHUNK_SIZE - 12);
      const s = this.heightfield.sampleTerrain(gx, gz);
      if (
        biome !== 'misty_wetlands' &&
        biome !== 'shadow_forest' &&
        !s.isShallowWater &&
        s.height > OPEN_WORLD_WATER_LEVEL + 0.55
      ) {
        continue;
      }
      const species: WildlifeSpecies = s.isWater ? 'koi' : 'firefly';
      chunkGlows.push({
        id: `${species}_${chunkKey}_${i}`,
        species,
        state: 'swim_glow',
        x: gx,
        y: s.isWater ? OPEN_WORLD_WATER_LEVEL - 0.06 : s.height + 0.85,
        z: gz,
        yaw: rng() * Math.PI * 2,
        vx: 0,
        vz: 0,
        homeX: gx,
        homeZ: gz,
        baseAltitude: s.height + 0.85,
        stateTimer: 0,
        animPhase: rng() * Math.PI * 2,
        soundCooldown: 0,
      });
    }

    this.animalsByChunk.set(chunkKey, chunkAnimals);
    for (let i = 0; i < chunkAnimals.length; i++) {
      this.allAnimals.push(chunkAnimals[i]);
      this.group.add(chunkAnimals[i].group);
    }

    this.glowEntitiesByChunk.set(chunkKey, chunkGlows);
    for (let i = 0; i < chunkGlows.length; i++) {
      this.allGlowEntities.push(chunkGlows[i]);
    }
  }

  public onChunkUnloaded(chunkKey: string): void {
    const animals = this.animalsByChunk.get(chunkKey);
    if (animals) {
      for (let i = 0; i < animals.length; i++) {
        this.group.remove(animals[i].group);
        const idx = this.allAnimals.indexOf(animals[i]);
        if (idx !== -1) this.allAnimals.splice(idx, 1);
      }
      this.animalsByChunk.delete(chunkKey);
    }

    const glows = this.glowEntitiesByChunk.get(chunkKey);
    if (glows) {
      for (let i = 0; i < glows.length; i++) {
        const idx = this.allGlowEntities.indexOf(glows[i]);
        if (idx !== -1) this.allGlowEntities.splice(idx, 1);
      }
      this.glowEntitiesByChunk.delete(chunkKey);
    }
  }

  private spawnDeer(
    id: string,
    chunkKey: string,
    x: number,
    z: number,
    phaseSeed: number,
    biome: BiomeId = 'moonlit_plains'
  ): ActiveAnimalVisual | null {
    const sample = this.heightfield.sampleTerrain(x, z);
    if (sample.isWater || sample.padBlend > 0.55) return null;

    const root = new THREE.Group();
    const scale = biome === 'snowy_highlands' ? 1.12 : biome === 'savanna' ? 0.94 : 1.0;
    root.scale.setScalar(scale);
    const body = new THREE.Mesh(this.deerTorsoLegsGeo, this.deerMat);
    body.userData.skipNormalPass = true;
    root.add(body);

    const headPivot = new THREE.Group();
    headPivot.position.set(0, 1.06, 0.52);
    const headMesh = new THREE.Mesh(this.deerHeadAntlersGeo, this.deerMat);
    headMesh.userData.skipNormalPass = true;
    headPivot.add(headMesh);
    root.add(headPivot);

    root.position.set(x, sample.height, z);

    return {
      entity: {
        id,
        species: 'deer',
        state: 'graze',
        x,
        y: sample.height,
        z,
        yaw: phaseSeed * Math.PI * 2,
        vx: 0,
        vz: 0,
        homeX: x,
        homeZ: z,
        baseAltitude: sample.height,
        stateTimer: 2.5 + phaseSeed * 3.0,
        animPhase: phaseSeed * 6.28,
        soundCooldown: 0,
        biomeVariant: biome,
      },
      chunkKey,
      group: root,
      bodyMesh: body,
      headPivot,
    };
  }

  private spawnFox(
    id: string,
    chunkKey: string,
    x: number,
    z: number,
    phaseSeed: number,
    biome: BiomeId = 'highland_cliffs',
    domestic = false
  ): ActiveAnimalVisual | null {
    const sample = this.heightfield.sampleTerrain(x, z);
    if (sample.isWater) return null;

    const root = new THREE.Group();
    root.scale.setScalar(domestic ? 0.92 : biome === 'snowy_highlands' ? 1.04 : 1.0);
    const body = new THREE.Mesh(this.foxBodyHeadGeo, this.foxMat);
    body.userData.skipNormalPass = true;
    root.add(body);

    const tailPivot = new THREE.Group();
    tailPivot.position.set(0, 0.44, -0.36);
    const tail = new THREE.Mesh(this.foxTailGeo, this.foxTailMat);
    tail.userData.skipNormalPass = true;
    tailPivot.add(tail);

    const tailTip = new THREE.Mesh(this.foxTailTipGeo, this.foxTailTipEmberMat);
    tailTip.userData.skipNormalPass = true;
    tailPivot.add(tailTip);
    root.add(tailPivot);

    root.position.set(x, sample.height, z);

    return {
      entity: {
        id,
        species: 'fox',
        state: 'wander',
        x,
        y: sample.height,
        z,
        yaw: phaseSeed * Math.PI * 2,
        vx: 0,
        vz: 0,
        homeX: x,
        homeZ: z,
        baseAltitude: sample.height,
        stateTimer: 3.0,
        animPhase: phaseSeed * 6.28,
        soundCooldown: 0,
        biomeVariant: biome,
        domestic,
      },
      chunkKey,
      group: root,
      bodyMesh: body,
      tailPivot,
    };
  }

  private spawnCrow(
    id: string,
    chunkKey: string,
    x: number,
    z: number,
    startFlying: boolean,
    phaseSeed: number,
    biome: BiomeId = 'shadow_forest'
  ): ActiveAnimalVisual {
    const groundY = this.heightfield.getHeight(x, z);
    const baseAltitude =
      groundY + (biome === 'coastal_beach' || biome === 'desert' ? 8.2 : 6.5) + phaseSeed * 3.0;

    const root = new THREE.Group();
    root.scale.setScalar(biome === 'coastal_beach' ? 1.18 : biome === 'desert' ? 1.24 : 1.0);
    const body = new THREE.Mesh(this.crowSilhouetteGeo, this.crowMat);
    body.userData.skipNormalPass = true;
    root.add(body);

    root.position.set(x, startFlying ? baseAltitude : groundY + 3.4, z);

    return {
      entity: {
        id,
        species: 'crow',
        state: startFlying ? 'circle_fly' : 'perch',
        x,
        y: startFlying ? baseAltitude : groundY + 3.4,
        z,
        yaw: phaseSeed * Math.PI * 2,
        vx: 0,
        vz: 0,
        homeX: x,
        homeZ: z,
        baseAltitude,
        stateTimer: startFlying ? 12.0 : 0,
        animPhase: phaseSeed * 6.28,
        soundCooldown: 0,
        biomeVariant: biome,
      },
      chunkKey,
      group: root,
      bodyMesh: body,
    };
  }

  private spawnSmallGroundSpecies(
    species: 'hare' | 'boar' | 'lizard',
    id: string,
    chunkKey: string,
    x: number,
    z: number,
    phaseSeed: number,
    biome: BiomeId
  ): ActiveAnimalVisual | null {
    const sample = this.heightfield.sampleTerrain(x, z);
    if (sample.isWater || sample.padBlend > 0.55) return null;

    const geo = species === 'hare' ? this.hareGeo : species === 'boar' ? this.boarGeo : this.lizardGeo;
    const mat =
      species === 'hare' && biome === 'snowy_highlands'
        ? this.hareMat
        : species === 'lizard'
          ? this.lizardMat
          : this.deerMat;

    const root = new THREE.Group();
    const body = new THREE.Mesh(geo, mat);
    body.userData.skipNormalPass = true;
    root.add(body);
    root.position.set(x, sample.height, z);

    return {
      entity: {
        id,
        species,
        state: 'graze',
        x,
        y: sample.height,
        z,
        yaw: phaseSeed * Math.PI * 2,
        vx: 0,
        vz: 0,
        homeX: x,
        homeZ: z,
        baseAltitude: sample.height,
        stateTimer: 2.0 + phaseSeed * 3.0,
        animPhase: phaseSeed * 6.28,
        soundCooldown: 0,
        biomeVariant: biome,
      },
      chunkKey,
      group: root,
      bodyMesh: body,
    };
  }

  private spawnHeron(
    id: string,
    chunkKey: string,
    x: number,
    z: number,
    phaseSeed: number,
    biome: BiomeId
  ): ActiveAnimalVisual | null {
    const sample = this.heightfield.sampleTerrain(x, z);
    if (sample.waterDepth > 0.45) return null;

    const root = new THREE.Group();
    const body = new THREE.Mesh(this.heronGeo, this.seabirdMat);
    body.userData.skipNormalPass = true;
    root.add(body);
    const y = Math.max(sample.height, OPEN_WORLD_WATER_LEVEL - 0.04);
    root.position.set(x, y, z);

    return {
      entity: {
        id,
        species: 'heron',
        state: 'drink',
        x,
        y,
        z,
        yaw: phaseSeed * Math.PI * 2,
        vx: 0,
        vz: 0,
        homeX: x,
        homeZ: z,
        baseAltitude: y + 7.4,
        stateTimer: 4.0,
        animPhase: phaseSeed * 6.28,
        soundCooldown: 0,
        biomeVariant: biome,
      },
      chunkKey,
      group: root,
      bodyMesh: body,
    };
  }

  private spawnSeabird(
    id: string,
    chunkKey: string,
    x: number,
    z: number,
    phaseSeed: number,
    biome: BiomeId
  ): ActiveAnimalVisual {
    const groundY = this.heightfield.getHeight(x, z);
    const baseAltitude = Math.max(groundY, OPEN_WORLD_WATER_LEVEL) + 8.6 + phaseSeed * 3.2;

    const root = new THREE.Group();
    const body = new THREE.Mesh(this.seabirdGeo, this.seabirdMat);
    body.userData.skipNormalPass = true;
    root.add(body);
    root.position.set(x, baseAltitude, z);

    return {
      entity: {
        id,
        species: 'seabird',
        state: 'circle_fly',
        x,
        y: baseAltitude,
        z,
        yaw: phaseSeed * Math.PI * 2,
        vx: 0,
        vz: 0,
        homeX: x,
        homeZ: z,
        baseAltitude,
        stateTimer: 14.0,
        animPhase: phaseSeed * 6.28,
        soundCooldown: 0,
        biomeVariant: biome,
      },
      chunkKey,
      group: root,
      bodyMesh: body,
    };
  }

  public getActiveCount(): number {
    return this.allAnimals.length + Math.min(this.allGlowEntities.length, MAX_GLOW_INSTANCES);
  }

  public getFleeingCount(): number {
    let count = 0;
    for (let i = 0; i < this.allAnimals.length; i++) {
      if (this.allAnimals[i].entity.state === 'flee') count++;
    }
    return count;
  }

  public update(dt: number, elapsedTime: number, stimulus: WildlifeStimulus): void {
    if (this.disposed) return;
    if (this.ownsLightRegistry) {
      this.lightRegistry.update(dt, elapsedTime);
    }

    const getHeight = (x: number, z: number): number => this.heightfield.getHeight(x, z);
    const isWater = (x: number, z: number): boolean =>
      this.heightfield.getHeight(x, z) <= this.heightfield.waterLevel + 0.1;

    // 1. Update Vertebrate Animals (Deer, Spirit Foxes, Perched Crows)
    for (let i = 0; i < this.allAnimals.length; i++) {
      const animal = this.allAnimals[i];
      const e = animal.entity;
      const distSq = (e.x - stimulus.playerX) ** 2 + (e.z - stimulus.playerZ) ** 2;
      const visible = distSq <= 42 * 42;
      animal.group.visible = visible;
      if (!visible) continue;

      const triggerCue = stepWildlifeEntityAi(e, stimulus, dt, getHeight, isWater);
      if (
        triggerCue &&
        this.onSoundCue &&
        (e.species === 'deer' || e.species === 'fox' || e.species === 'crow')
      ) {
        this.onSoundCue({ species: e.species, x: e.x, y: e.y, z: e.z });
      }

      animal.group.position.set(e.x, e.y, e.z);
      animal.group.rotation.y = e.yaw;

      if (e.species === 'deer') {
        if (animal.headPivot) {
          const targetPitch =
            e.state === 'graze'
              ? 0.82 + Math.sin(e.animPhase) * 0.1
              : e.state === 'alert'
                ? -0.12
                : 0.06;
          animal.headPivot.rotation.x +=
            (targetPitch - animal.headPivot.rotation.x) * Math.min(1, dt * 8.0);
        }
        if (animal.bodyMesh) {
          animal.bodyMesh.position.y =
            e.state === 'flee'
              ? Math.abs(Math.sin(e.animPhase)) * 0.22
              : e.state === 'wander'
                ? Math.abs(Math.sin(e.animPhase)) * 0.05
                : 0;
        }
      } else if (e.species === 'fox' && animal.tailPivot) {
        animal.tailPivot.rotation.y = Math.sin(elapsedTime * 4.5 + e.animPhase) * 0.28;
      } else if (e.species === 'crow' || e.species === 'seabird' || e.species === 'heron') {
        if (animal.bodyMesh) {
          const flying = e.state === 'circle_fly';
          animal.bodyMesh.rotation.z = flying
            ? Math.sin(elapsedTime * (e.species === 'seabird' ? 5.8 : 8.5) + e.animPhase) * 0.28
            : 0.0;
          animal.bodyMesh.scale.y = flying
            ? 0.8 + Math.abs(Math.sin(elapsedTime * (e.species === 'seabird' ? 7.4 : 11.5) + e.animPhase)) * 0.65
            : 1.0;
        }
      } else if (e.species === 'hare' && animal.bodyMesh) {
        animal.bodyMesh.position.y =
          e.state === 'flee'
            ? Math.abs(Math.sin(e.animPhase)) * 0.26
            : e.state === 'wander' || e.state === 'return_home'
              ? Math.abs(Math.sin(e.animPhase)) * 0.14
              : 0;
      } else if (e.species === 'boar' && animal.bodyMesh) {
        animal.bodyMesh.position.y =
          e.state === 'flee'
            ? Math.abs(Math.sin(e.animPhase)) * 0.12
            : e.state === 'wander' || e.state === 'return_home'
              ? Math.abs(Math.sin(e.animPhase)) * 0.04
              : 0;
      } else if (e.species === 'lizard' && animal.bodyMesh) {
        animal.bodyMesh.rotation.y =
          e.state === 'flee' || e.state === 'wander'
            ? Math.sin(e.animPhase * 2.2) * 0.16
            : 0;
      }
    }

    // 2. Update Batched Fireflies & Shallow-River Koi (1 InstancedMesh DC total)
    const hour = stimulus.hour24 ?? 21.0;
    const isBrightDay = hour >= 8.0 && hour <= 16.8;
    let placed = 0;
    for (let i = 0; i < this.allGlowEntities.length && placed < MAX_GLOW_INSTANCES; i++) {
      const g = this.allGlowEntities[i];
      if (g.species === 'firefly' && (isBrightDay || stimulus.isStorming)) continue;
      const distSq = (g.x - stimulus.playerX) ** 2 + (g.z - stimulus.playerZ) ** 2;
      if (distSq > 42 * 42) continue;

      stepWildlifeEntityAi(g, stimulus, dt, getHeight, isWater);
      const pulse = 0.72 + 0.38 * Math.sin(elapsedTime * 3.8 + g.animPhase);
      _dummy.position.set(g.x, g.y, g.z);
      _dummy.rotation.set(0, g.animPhase, 0);
      if (g.species === 'koi') {
        _dummy.scale.set(0.75, 0.45, 2.2);
        _tmpColor.setRGB(1.85, 0.76, 0.28);
      } else {
        _dummy.scale.set(pulse, pulse, pulse);
        _tmpColor.setRGB(1.38 * pulse, 1.85 * pulse, 0.82 * pulse);
      }
      _dummy.updateMatrix();
      this.glowInstanced.setMatrixAt(placed, _dummy.matrix);
      this.glowInstanced.setColorAt(placed, _tmpColor);
      placed++;
    }

    this.glowInstanced.count = placed;
    this.glowInstanced.instanceMatrix.needsUpdate = true;
    if (this.glowInstanced.instanceColor) this.glowInstanced.instanceColor.needsUpdate = true;
  }

  public setWireframe(wireframe: boolean): void {
    this.deerMat.wireframe = wireframe;
    this.foxMat.wireframe = wireframe;
    this.foxTailMat.wireframe = wireframe;
    this.crowMat.wireframe = wireframe;
    this.hareMat.wireframe = wireframe;
    this.seabirdMat.wireframe = wireframe;
    this.lizardMat.wireframe = wireframe;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.allAnimals.length = 0;
    this.animalsByChunk.clear();
    this.allGlowEntities.length = 0;
    this.glowEntitiesByChunk.clear();
    this.group.clear();

    this.deerTorsoLegsGeo.dispose();
    this.deerHeadAntlersGeo.dispose();
    this.foxBodyHeadGeo.dispose();
    this.foxTailGeo.dispose();
    this.foxTailTipGeo.dispose();
    this.crowSilhouetteGeo.dispose();
    this.hareGeo.dispose();
    this.boarGeo.dispose();
    this.heronGeo.dispose();
    this.lizardGeo.dispose();
    this.seabirdGeo.dispose();
    this.glowGeo.dispose();
    this.deerMat.dispose();
    this.foxMat.dispose();
    this.foxTailMat.dispose();
    this.foxTailTipEmberMat.dispose();
    this.crowMat.dispose();
    this.hareMat.dispose();
    this.seabirdMat.dispose();
    this.lizardMat.dispose();
    this.glowMat.dispose();

    if (this.ownedAtlas) {
      this.ownedAtlas.dispose();
    }
    if (this.ownsLightRegistry) {
      this.lightRegistry.dispose();
    }
  }
}
