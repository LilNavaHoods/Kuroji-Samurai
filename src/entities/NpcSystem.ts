import * as THREE from 'three';
import { AsciiSurfaceMaterial, SceneLightRegistry } from '../graphics/AsciiSurfaceMaterial';
import { GlyphAtlasGenerator } from '../graphics/GlyphAtlasGenerator';
import { mergeNormalizedGeometries } from '../graphics/EmissiveFxBuilder';
import type { ProceduralTextureLibrary } from '../graphics/ProceduralTextureLibrary';
import { SURFACE_HERO_RAMP } from '../graphics/asciiMath';
import { OPEN_WORLD_CHUNK_SIZE, TerrainHeightfield } from '../world/TerrainHeightfield';
import { hash2DInt, mulberry32 } from '../world/WorldSeed';
import {
  evaluateNpcState,
  generateNpcProfile,
  resolveNpcDailyRoutine,
  type NpcActionKind,
  type NpcAiState,
  type NpcArchetype,
  type NpcDailyRoutineContext,
  type NpcDialoguePayload,
  type NpcPropertyContext,
  type NpcRoutinePhase,
  type NpcStateSnapshot,
} from './npcAi';

export {
  evaluateNpcState,
  generateNpcProfile,
  resolveNpcDailyRoutine,
  type NpcActionKind,
  type NpcAiState,
  type NpcArchetype,
  type NpcDailyRoutineContext,
  type NpcDialoguePayload,
  type NpcPropertyContext,
  type NpcRoutinePhase,
  type NpcStateSnapshot,
};

export interface NpcSystemOptions {
  atlas?: GlyphAtlasGenerator;
  lightRegistry?: SceneLightRegistry;
  pbrTextures?: ProceduralTextureLibrary;
}

export interface ArticulatedNpcRig {
  root: THREE.Group;
  visualPivot: THREE.Group;
  torsoGroup: THREE.Group;
  headGroup: THREE.Group;
  haloMesh?: THREE.Mesh;
  haloBaseY?: number;
  leftShoulder: THREE.Group;
  rightShoulder: THREE.Group;
  propPivot: THREE.Group;
}

export interface SharedNpcRigResources {
  darkLegsGeo: THREE.BufferGeometry;
  neckHeadGeo: THREE.BufferGeometry;
  coatGeo: THREE.BufferGeometry;
  sleeveGeo: THREE.BufferGeometry;
  sashBeltGeo: THREE.BufferGeometry;
  hatWideGeo: THREE.BufferGeometry;
  hatGuardianGeo: THREE.BufferGeometry;
  haloGeo: THREE.TorusGeometry;
  staffGeo: THREE.BufferGeometry;
  lanternGeo: THREE.OctahedronGeometry;
  darkLegMat: AsciiSurfaceMaterial;
  darkNeckMat: AsciiSurfaceMaterial;
  hatMat: AsciiSurfaceMaterial;
  materials: Record<NpcArchetype, AsciiSurfaceMaterial>;
  accentEmissiveMat: THREE.MeshBasicMaterial;
  guardianLanternMat: THREE.MeshBasicMaterial;
  haloMat: THREE.MeshBasicMaterial;
}

export interface SpawnedNpc extends ArticulatedNpcRig {
  snapshot: NpcStateSnapshot;
  profile: NpcDialoguePayload;
  chunkKey: string;
  group: THREE.Group;
  animPhase: number;
}

const _tmpMat = new THREE.Matrix4();

function createNpcBellSkirtPanel(
  topRadius: number,
  botRadius: number,
  height: number,
  topY: number,
  thetaStart: number,
  thetaLength: number
): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(
    topRadius,
    botRadius,
    height,
    14,
    10,
    true,
    thetaStart,
    thetaLength
  );
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const t = THREE.MathUtils.clamp(0.5 - y / height, 0, 1);
    const curR = Math.hypot(x, z);
    if (curR > 0.0001) {
      const bellR = topRadius + (botRadius - topRadius) * Math.pow(t, 0.85);
      const scale = bellR / curR;
      pos.setX(i, x * scale);
      pos.setZ(i, z * scale);
    }
    const worldY = topY - t * height;
    pos.setY(i, worldY);
    if (uv) {
      // Map vUv.y continuously across full coat height [0.14 .. 1.84] -> [0.0 .. 1.0]
      const coatFrac = THREE.MathUtils.clamp((worldY - 0.14) / 1.7, 0, 1);
      const spanScale = thetaLength / (Math.PI * 2);
      uv.setXY(i, uv.getX(i) * spanScale * 1.4, coatFrac);
    }
  }
  if (uv) uv.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

function createNpcDurumagiCoatGeo(): THREE.BufferGeometry {
  const torsoProfile = [
    new THREE.Vector2(0.205, 1.02),
    new THREE.Vector2(0.225, 1.24),
    new THREE.Vector2(0.258, 1.48),
    new THREE.Vector2(0.278, 1.66),
    new THREE.Vector2(0.165, 1.78),
    new THREE.Vector2(0.116, 1.84),
  ];
  const torsoGeo = new THREE.LatheGeometry(torsoProfile, 22);
  const tPos = torsoGeo.attributes.position as THREE.BufferAttribute;
  const tUv = torsoGeo.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < tPos.count; i++) {
    tPos.setZ(i, tPos.getZ(i) * 0.86);
    if (tUv) {
      const coatFrac = THREE.MathUtils.clamp((tPos.getY(i) - 0.14) / 1.7, 0, 1);
      tUv.setXY(i, tUv.getX(i) * 1.12, coatFrac);
    }
  }
  if (tUv) tUv.needsUpdate = true;
  torsoGeo.computeVertexNormals();

  const leftSkirt = createNpcBellSkirtPanel(0.205, 0.415, 0.92, 1.06, Math.PI * 0.06, Math.PI * 0.88);
  const rightSkirt = createNpcBellSkirtPanel(0.205, 0.415, 0.92, 1.06, Math.PI * 1.06, Math.PI * 0.88);

  const lapelLeft = new THREE.BoxGeometry(0.06, 0.32, 0.04);
  const lapelRight = new THREE.BoxGeometry(0.06, 0.32, 0.04);

  return mergeNormalizedGeometries(
    [
      { geometry: torsoGeo, matrix: _tmpMat.makeTranslation(0, 0, 0).clone() },
      { geometry: leftSkirt, matrix: _tmpMat.makeTranslation(0, 0, 0).clone() },
      { geometry: rightSkirt, matrix: _tmpMat.makeTranslation(0, 0, 0).clone() },
      {
        geometry: lapelLeft,
        matrix: new THREE.Matrix4()
          .makeTranslation(-0.07, 1.63, 0.2)
          .multiply(new THREE.Matrix4().makeRotationZ(-0.32)),
      },
      {
        geometry: lapelRight,
        matrix: new THREE.Matrix4()
          .makeTranslation(0.07, 1.63, 0.2)
          .multiply(new THREE.Matrix4().makeRotationZ(0.32)),
      },
    ],
    true
  );
}

function createNpcWideSleeveGeo(): THREE.BufferGeometry {
  const height = 0.65;
  const geo = new THREE.CylinderGeometry(0.09, 0.155, height, 12, 8, false);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const t = THREE.MathUtils.clamp(0.5 - y / height, 0, 1);
    const drape = Math.sin(t * Math.PI * 0.85);
    const shoulderCap = t < 0.16 ? 0.62 + 0.38 * (t / 0.16) : 1.0;
    const domeLift = t < 0.16 ? (1.0 - t / 0.16) * 0.03 : 0.0;
    const nx = x * (0.88 + t * 0.14) * shoulderCap;
    const backBias = z < 0 ? 1.0 + drape * 0.85 : 1.0 - drape * 0.12;
    const nz = (z * backBias - drape * 0.098) * shoulderCap;
    const ny = y - height * 0.5 - (z < 0 ? Math.min(0.1, -z * 0.45) * t : 0) + domeLift;
    pos.setXYZ(i, nx, ny, nz);
    if (uv) {
      // Map [0..0.40] so hem accent trims only the wide hanging cuff edge
      uv.setXY(i, uv.getX(i) * 0.65, (1.0 - t) * 0.4);
    }
  }
  if (uv) uv.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

function createNpcArchedGatGeo(tallCrown: boolean): THREE.BufferGeometry {
  const brimOuterR = tallCrown ? 0.49 : 0.54;
  const crownTopY = tallCrown ? 0.61 : 0.56;
  const profile = [
    new THREE.Vector2(0.132, 0.315),
    new THREE.Vector2(0.28, 0.285),
    new THREE.Vector2(0.42, 0.25),
    new THREE.Vector2(brimOuterR, 0.218),
    new THREE.Vector2(brimOuterR + 0.012, 0.228),
    new THREE.Vector2(brimOuterR + 0.006, 0.238),
    new THREE.Vector2(0.42, 0.264),
    new THREE.Vector2(0.28, 0.302),
    new THREE.Vector2(0.15, 0.332),
    new THREE.Vector2(0.146, 0.352),
    new THREE.Vector2(0.142, crownTopY - 0.08),
    new THREE.Vector2(0.128, crownTopY),
    new THREE.Vector2(0.0, crownTopY + 0.006),
  ];
  const geo = new THREE.LatheGeometry(profile, 28);
  geo.computeVertexNormals();
  return geo;
}

export function createSharedNpcRigResources(
  surfaceAtlas: GlyphAtlasGenerator,
  lightRegistry: SceneLightRegistry,
  pbrTextures?: ProceduralTextureLibrary
): SharedNpcRigResources {
  const thighL = new THREE.CylinderGeometry(0.125, 0.145, 0.46, 12);
  const shinL = new THREE.CylinderGeometry(0.105, 0.072, 0.44, 12);
  const footSole = new THREE.BoxGeometry(0.128, 0.032, 0.245);
  const footInstep = new THREE.BoxGeometry(0.114, 0.056, 0.185);
  const footToe = new THREE.SphereGeometry(0.058, 8, 6);
  const kneeTie = new THREE.TorusGeometry(0.092, 0.014, 5, 12);
  kneeTie.rotateX(Math.PI * 0.5);

  const darkLegsGeo = mergeNormalizedGeometries(
    [
      { geometry: new THREE.CylinderGeometry(0.195, 0.22, 0.22, 12), matrix: _tmpMat.makeTranslation(0, 0.94, 0).clone() },
      { geometry: thighL, matrix: _tmpMat.makeTranslation(-0.135, 0.68, 0).clone() },
      { geometry: thighL, matrix: _tmpMat.makeTranslation(0.135, 0.68, 0).clone() },
      { geometry: shinL, matrix: _tmpMat.makeTranslation(-0.135, 0.26, 0).clone() },
      { geometry: shinL, matrix: _tmpMat.makeTranslation(0.135, 0.26, 0).clone() },
      { geometry: kneeTie, matrix: _tmpMat.makeTranslation(-0.135, 0.43, 0.006).clone() },
      { geometry: kneeTie, matrix: _tmpMat.makeTranslation(0.135, 0.43, 0.006).clone() },
      { geometry: footSole, matrix: _tmpMat.makeTranslation(-0.135, 0.016, 0.048).clone() },
      { geometry: footSole, matrix: _tmpMat.makeTranslation(0.135, 0.016, 0.048).clone() },
      { geometry: footInstep, matrix: _tmpMat.makeTranslation(-0.135, 0.052, 0.038).clone() },
      { geometry: footInstep, matrix: _tmpMat.makeTranslation(0.135, 0.052, 0.038).clone() },
      {
        geometry: footToe,
        matrix: new THREE.Matrix4().makeTranslation(-0.135, 0.036, 0.145).multiply(new THREE.Matrix4().makeScale(1.0, 0.62, 1.05)),
      },
      {
        geometry: footToe,
        matrix: new THREE.Matrix4().makeTranslation(0.135, 0.036, 0.145).multiply(new THREE.Matrix4().makeScale(1.0, 0.62, 1.05)),
      },
    ],
    true
  );

  const neckHeadGeo = mergeNormalizedGeometries(
    [
      {
        geometry: new THREE.CylinderGeometry(0.062, 0.076, 0.15, 10),
        matrix: _tmpMat.makeTranslation(0, 0.075, 0).clone(),
      },
      {
        geometry: new THREE.SphereGeometry(0.134, 12, 9),
        matrix: new THREE.Matrix4()
          .makeTranslation(0, 0.21, 0.01)
          .multiply(new THREE.Matrix4().makeScale(0.92, 1.06, 0.96)),
      },
    ],
    true
  );

  const obiRing = new THREE.TorusGeometry(0.218, 0.026, 8, 22);
  obiRing.rotateX(Math.PI * 0.5);
  const obiKnot = new THREE.SphereGeometry(0.038, 8, 6);
  const obiTailL = new THREE.BoxGeometry(0.036, 0.26, 0.018);
  const obiTailR = new THREE.BoxGeometry(0.036, 0.22, 0.018);
  const sashBeltGeo = mergeNormalizedGeometries(
    [
      { geometry: obiRing, matrix: _tmpMat.makeTranslation(0, 1.05, 0).clone() },
      {
        geometry: obiKnot,
        matrix: new THREE.Matrix4().makeTranslation(0, 1.05, 0.215).multiply(new THREE.Matrix4().makeScale(1.25, 0.85, 0.85)),
      },
      {
        geometry: obiTailL,
        matrix: new THREE.Matrix4().makeTranslation(-0.03, 0.91, 0.225).multiply(new THREE.Matrix4().makeRotationZ(0.16)),
      },
      {
        geometry: obiTailR,
        matrix: new THREE.Matrix4().makeTranslation(0.032, 0.93, 0.225).multiply(new THREE.Matrix4().makeRotationZ(-0.18)),
      },
    ],
    true
  );

  const clothPbr = pbrTextures?.wovenHakamaCloth;
  const hatPbr = pbrTextures?.darkTimber;

  const haloGeo = new THREE.TorusGeometry(0.30, 0.022, 10, 32);
  haloGeo.rotateX(Math.PI * 0.5);

  return {
    darkLegsGeo,
    neckHeadGeo,
    coatGeo: createNpcDurumagiCoatGeo(),
    sleeveGeo: createNpcWideSleeveGeo(),
    sashBeltGeo,
    hatWideGeo: createNpcArchedGatGeo(false),
    hatGuardianGeo: createNpcArchedGatGeo(true),
    haloGeo,
    staffGeo: new THREE.CylinderGeometry(0.024, 0.028, 2.02, 7),
    lanternGeo: new THREE.OctahedronGeometry(0.135, 0),
    darkLegMat: new AsciiSurfaceMaterial({
      atlas: surfaceAtlas,
      lightRegistry,
      preset: 'heroLegDark',
      pbrSet: clothPbr,
      normalScale: 0.9,
      side: THREE.FrontSide,
    }),
    darkNeckMat: new AsciiSurfaceMaterial({
      atlas: surfaceAtlas,
      lightRegistry,
      preset: 'heroNeckDark',
      pbrSet: clothPbr,
      normalScale: 0.75,
      side: THREE.FrontSide,
    }),
    hatMat: new AsciiSurfaceMaterial({
      atlas: surfaceAtlas,
      lightRegistry,
      preset: 'heroHat',
      mappingMode: 'polar',
      pbrSet: hatPbr,
      normalScale: 0.95,
      side: THREE.DoubleSide,
    }),
    materials: {
      monk: new AsciiSurfaceMaterial({
        atlas: surfaceAtlas,
        lightRegistry,
        preset: 'npcSilver',
        pbrSet: clothPbr,
        normalScale: 1.05,
        tileScale: [18, 22],
        underlayStrength: 0.16,
        lumScale: 1.04,
        contrast: 1.56,
        gamma: 0.80,
        side: THREE.DoubleSide,
      }),
      guardian: new AsciiSurfaceMaterial({
        atlas: surfaceAtlas,
        lightRegistry,
        preset: 'npcCrimson',
        pbrSet: clothPbr,
        normalScale: 1.05,
        tileScale: [18, 22],
        underlayStrength: 0.16,
        lumScale: 1.04,
        contrast: 1.56,
        gamma: 0.80,
        side: THREE.DoubleSide,
      }),
      merchant: new AsciiSurfaceMaterial({
        atlas: surfaceAtlas,
        lightRegistry,
        preset: 'npcEmerald',
        pbrSet: clothPbr,
        normalScale: 1.05,
        tileScale: [18, 22],
        underlayStrength: 0.16,
        lumScale: 1.04,
        contrast: 1.56,
        gamma: 0.80,
        side: THREE.DoubleSide,
      }),
      hermit: new AsciiSurfaceMaterial({
        atlas: surfaceAtlas,
        lightRegistry,
        preset: 'npcSilver',
        pbrSet: clothPbr,
        normalScale: 1.05,
        accentColor: 0x4d748a,
        accentStrength: 0.82,
        tileScale: [18, 22],
        underlayStrength: 0.16,
        lumScale: 0.98,
        side: THREE.DoubleSide,
      }),
    },
    accentEmissiveMat: new THREE.MeshBasicMaterial({
      color: new THREE.Color(0.55, 0.42, 0.20),
      toneMapped: false,
    }),
    guardianLanternMat: new THREE.MeshBasicMaterial({
      color: new THREE.Color(0.45, 0.82, 0.95),
      toneMapped: false,
    }),
    haloMat: new THREE.MeshBasicMaterial({
      color: new THREE.Color(1.72, 1.34, 0.36),
      toneMapped: false,
    }),
  };
}

export function disposeSharedNpcRigResources(res: SharedNpcRigResources): void {
  res.darkLegsGeo.dispose();
  res.neckHeadGeo.dispose();
  res.coatGeo.dispose();
  res.sleeveGeo.dispose();
  res.sashBeltGeo.dispose();
  res.hatWideGeo.dispose();
  res.hatGuardianGeo.dispose();
  res.haloGeo.dispose();
  res.staffGeo.dispose();
  res.lanternGeo.dispose();
  res.darkLegMat.dispose();
  res.darkNeckMat.dispose();
  res.hatMat.dispose();
  res.materials.monk.dispose();
  res.materials.guardian.dispose();
  res.materials.merchant.dispose();
  res.materials.hermit.dispose();
  res.accentEmissiveMat.dispose();
  res.guardianLanternMat.dispose();
  res.haloMat.dispose();
}

export function instantiateArticulatedNpcRig(
  res: SharedNpcRigResources,
  archetype: NpcArchetype,
  scale = 1.0
): ArticulatedNpcRig {
  const root = new THREE.Group();
  const visualPivot = new THREE.Group();
  visualPivot.scale.setScalar(scale);

  const coatMat = res.materials[archetype];

  const legsMesh = new THREE.Mesh(res.darkLegsGeo, res.darkLegMat);
  legsMesh.userData.skipNormalPass = true;
  visualPivot.add(legsMesh);

  const torsoGroup = new THREE.Group();
  const coatMesh = new THREE.Mesh(res.coatGeo, coatMat);
  coatMesh.userData.skipNormalPass = true;
  torsoGroup.add(coatMesh);

  const sashMesh = new THREE.Mesh(res.sashBeltGeo, res.darkLegMat);
  sashMesh.userData.skipNormalPass = true;
  torsoGroup.add(sashMesh);

  // Articulated wide hanging durumagi sleeves (negative Z on left, positive Z on right -> flared outward!)
  const leftShoulder = new THREE.Group();
  leftShoulder.position.set(-0.265, 1.65, 0.01);
  leftShoulder.rotation.z = -0.24;
  const leftSleeve = new THREE.Mesh(res.sleeveGeo, coatMat);
  leftSleeve.userData.skipNormalPass = true;
  leftShoulder.add(leftSleeve);
  torsoGroup.add(leftShoulder);

  const rightShoulder = new THREE.Group();
  rightShoulder.position.set(0.265, 1.65, 0.01);
  rightShoulder.rotation.z = 0.24;
  const rightSleeve = new THREE.Mesh(res.sleeveGeo, coatMat);
  rightSleeve.userData.skipNormalPass = true;
  rightShoulder.add(rightSleeve);
  torsoGroup.add(rightShoulder);

  // Dark shadowed neck gap + recessed head + arched polar-UV gat hat
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 1.81, 0);
  const neckHeadMesh = new THREE.Mesh(res.neckHeadGeo, res.darkNeckMat);
  neckHeadMesh.userData.skipNormalPass = true;
  headGroup.add(neckHeadMesh);

  if (archetype !== 'monk' || scale > 0.92) {
    const hatGeo = archetype === 'guardian' ? res.hatGuardianGeo : res.hatWideGeo;
    const hatMesh = new THREE.Mesh(hatGeo, res.hatMat);
    hatMesh.userData.skipNormalPass = true;
    headGroup.add(hatMesh);
  }

  let haloMesh: THREE.Mesh | undefined;
  let haloBaseY: number | undefined;
  if (archetype === 'guardian' || archetype === 'monk' || archetype === 'merchant') {
    haloBaseY = archetype === 'guardian' ? 0.74 : 0.68;
    haloMesh = new THREE.Mesh(res.haloGeo, res.haloMat);
    haloMesh.position.set(0, haloBaseY, 0);
    haloMesh.userData.skipNormalPass = true;
    headGroup.add(haloMesh);
  }
  torsoGroup.add(headGroup);

  // Archetype handheld staff & glowing lantern
  const propPivot = new THREE.Group();
  propPivot.position.set(0.45, 1.06, 0.18);
  const staffMesh = new THREE.Mesh(res.staffGeo, res.darkLegMat);
  staffMesh.userData.skipNormalPass = true;
  propPivot.add(staffMesh);

  const lanternMat = archetype === 'hermit' ? res.guardianLanternMat : res.accentEmissiveMat;
  const lantern = new THREE.Mesh(res.lanternGeo, lanternMat);
  lantern.userData.skipNormalPass = true;
  lantern.position.set(0, archetype === 'guardian' ? 0.48 : 0.62, 0.04);
  lantern.scale.setScalar(0.38);
  propPivot.add(lantern);

  torsoGroup.add(propPivot);
  visualPivot.add(torsoGroup);
  root.add(visualPivot);

  return {
    root,
    visualPivot,
    torsoGroup,
    headGroup,
    haloMesh,
    haloBaseY,
    leftShoulder,
    rightShoulder,
    propPivot,
  };
}

export function animateArticulatedNpcRig(
  rig: ArticulatedNpcRig,
  state: NpcAiState,
  elapsedTime: number,
  animPhase: number
): void {
  const breath = Math.sin(elapsedTime * 1.9 + animPhase);
  const slowLook = Math.sin(elapsedTime * 0.72 + animPhase * 1.7);

  if (rig.haloMesh && rig.haloBaseY !== undefined) {
    rig.haloMesh.position.y = rig.haloBaseY + Math.sin(elapsedTime * 2.4 + animPhase) * 0.045;
    rig.haloMesh.rotation.z = Math.sin(elapsedTime * 1.3 + animPhase) * 0.06;
    rig.haloMesh.rotation.y = elapsedTime * 0.55 + animPhase;
  }

  if (state === 'patrol_property') {
    const stride = Math.sin(animPhase);
    rig.visualPivot.position.y = Math.abs(stride) * 0.048;
    rig.torsoGroup.rotation.x = 0.05;
    rig.torsoGroup.rotation.y = stride * 0.08;
    rig.leftShoulder.rotation.x = -stride * 0.34;
    rig.leftShoulder.rotation.z = -0.24;
    rig.rightShoulder.rotation.x = stride * 0.24;
    rig.rightShoulder.rotation.z = 0.24;
    rig.headGroup.rotation.x = -0.02;
    rig.headGroup.rotation.y = slowLook * 0.08;
    rig.propPivot.rotation.x = stride * 0.14;
  } else if (state === 'greet_player' || state === 'talk') {
    rig.visualPivot.position.y = breath * 0.018;
    rig.torsoGroup.rotation.x = 0.04 + breath * 0.02;
    rig.torsoGroup.rotation.y = Math.sin(elapsedTime * 1.1 + animPhase) * 0.04;
    rig.leftShoulder.rotation.x = -0.12 + breath * 0.04;
    rig.leftShoulder.rotation.z = -0.26 - breath * 0.025;
    rig.rightShoulder.rotation.x = -0.16 - breath * 0.04;
    rig.rightShoulder.rotation.z = 0.26 + breath * 0.025;
    rig.headGroup.rotation.x =
      state === 'talk' ? Math.sin(elapsedTime * 4.2 + animPhase) * 0.065 + 0.06 : 0.09;
    rig.headGroup.rotation.y = slowLook * 0.09;
    rig.propPivot.rotation.x = breath * 0.03;
  } else {
    rig.visualPivot.position.y = breath * 0.016;
    rig.torsoGroup.rotation.x = 0.015 + breath * 0.022;
    rig.torsoGroup.rotation.y = Math.sin(elapsedTime * 0.65 + animPhase) * 0.045;
    rig.leftShoulder.rotation.x = breath * 0.045;
    rig.leftShoulder.rotation.z = -0.24 - breath * 0.022;
    rig.rightShoulder.rotation.x = -breath * 0.035;
    rig.rightShoulder.rotation.z = 0.24 + breath * 0.022;
    rig.headGroup.rotation.x = -breath * 0.024;
    rig.headGroup.rotation.y = slowLook * 0.14;
    rig.propPivot.rotation.x = breath * 0.025;
  }
}

/**
 * Procedural Open-World NPC System (3D Surface ASCII):
 * - Monochrome silver *durumagi* coats with restrained faction accents (`npcSilver` Monk/Hermit,
 *   `npcCrimson` Guardian, `npcEmerald` Merchant) along lower hems, wide sleeve cuffs, and trim.
 * - Articulated arms/sleeves, shadowed neck gap, arched polar-UV *gat* hats, and living idle motion.
 */
export class NpcSystem {
  public readonly group = new THREE.Group();

  private readonly heightfield: TerrainHeightfield;
  private readonly res: SharedNpcRigResources;
  private readonly ownedAtlas: GlyphAtlasGenerator | null;
  private readonly ownsLightRegistry: boolean;
  private readonly lightRegistry: SceneLightRegistry;
  private readonly npcsByChunk = new Map<string, SpawnedNpc[]>();
  private readonly allNpcs: SpawnedNpc[] = [];
  private disposed = false;

  constructor(heightfield: TerrainHeightfield, options: NpcSystemOptions = {}) {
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

    this.res = createSharedNpcRigResources(surfaceAtlas, this.lightRegistry, options.pbrTextures);
  }

  public onChunkLoaded(
    chunkKey: string,
    chunkX: number,
    chunkZ: number,
    property: NpcPropertyContext | null
  ): void {
    if (this.disposed || this.npcsByChunk.has(chunkKey)) return;

    const spawned: SpawnedNpc[] = [];
    const rng = mulberry32(hash2DInt(chunkX, chunkZ, (this.heightfield.seed + 44101) | 0));
    const seedInt = hash2DInt(chunkX, chunkZ, (this.heightfield.seed + 51827) | 0);

    if (property) {
      const spec = this.heightfield.getChunkPropertySpec(chunkX, chunkZ);
      const archetypeId = property.archetype ?? spec?.archetype;
      const rot = spec?.rotationY ?? 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);

      const spawnAtLocal = (
        suffix: string,
        npcType: NpcArchetype,
        lx: number,
        lz: number,
        patrolRadius: number,
        salt: number
      ): void => {
        const wx = property.centerX + lx * cosR + lz * sinR;
        const wz = property.centerZ - lx * sinR + lz * cosR;
        const npc = this.createNpcInstance(
          `npc_${chunkKey}_${suffix}`,
          chunkKey,
          npcType,
          wx,
          wz,
          patrolRadius,
          seedInt ^ salt,
          property
        );
        if (npc) spawned.push(npc);
      };

      if (archetypeId === 'hamlet_village') {
        // Hamlet Village: 3 NPCs with work/market + night/storm shelter routines
        spawnAtLocal('villager_a', 'merchant', -1.8, 2.2, 1.45, 0x1141);
        spawnAtLocal('villager_b', 'guardian', 2.4, Math.max(3.2, property.radius - 2.6), 2.5, 0x2a79);
        spawnAtLocal('villager_c', 'monk', -2.8, -1.6, 1.15, 0x3c91);
      } else if (archetypeId === 'grand_pagoda_shrine') {
        // Grand Pagoda Shrine: 1 Monk tending the shrine & bronze bell
        spawnAtLocal('monk', 'monk', -2.0, 4.4, 1.2, 0x1731);
      } else if (archetypeId === 'forest_hermit_hut') {
        // Forest Hermit Hut: 1 Hermit beside the campfire clearing
        spawnAtLocal('hermit', 'hermit', 1.6, 3.4, 0.9, 0x2293);
      } else if (archetypeId === 'watchtower_outpost') {
        // Watchtower Outpost: 1 Guardian patrolling the tower perimeter
        spawnAtLocal('guardian', 'guardian', 2.6, 3.6, 2.8, 0x3517);
      } else if (archetypeId === 'river_crossing') {
        // River Crossing: 1 Merchant tending the bankside tea hut
        spawnAtLocal('tea_keeper', 'merchant', 4.6, 6.2, 0.85, 0x4129);
      } else if (archetypeId === 'ancient_ruins') {
        // Ancient Ruins: intentionally 0 NPCs (patrolled by a Spirit Fox instead!)
      } else {
        const fallbackRole: NpcArchetype =
          property.type === 'Santuário'
            ? 'monk'
            : property.type === 'Casa de Chá'
              ? 'merchant'
              : 'guardian';
        spawnAtLocal(
          'prop',
          fallbackRole,
          fallbackRole === 'monk' ? -1.8 : 2.1,
          Math.max(2.6, property.radius - 3.6),
          fallbackRole === 'guardian' ? 2.4 : 1.1,
          0x101
        );
      }
    }

    if (chunkX === 0 && chunkZ === 0) {
      // Characteristic Imperial Capital NPCs on central sidewalks/plaza (clear of vehicle lanes!)
      const starterNpc = this.createNpcInstance(
        'npc_0,0_starter_guide',
        chunkKey,
        'merchant',
        1.85,
        -0.35,
        0.0,
        seedInt ^ 0x3b71,
        property
      );
      if (starterNpc) spawned.push(starterNpc);

      const capitalGuard = this.createNpcInstance(
        'npc_0,0_capital_guard',
        chunkKey,
        'guardian',
        -9.6,
        -10.2,
        1.6,
        seedInt ^ 0x4e19,
        null
      );
      if (capitalGuard) spawned.push(capitalGuard);

      const transitTech = this.createNpcInstance(
        'npc_0,0_transit_tech',
        chunkKey,
        'hermit',
        -9.6,
        10.8,
        1.1,
        seedInt ^ 0x5923,
        null
      );
      if (transitTech) spawned.push(transitTech);
    } else if (!property && rng() < 0.12) {
      // Sparse lone wandering travelers on wild trails so ~88%+ wilderness truly feels wild
      const wx = chunkX * OPEN_WORLD_CHUNK_SIZE + 10 + rng() * (OPEN_WORLD_CHUNK_SIZE - 20);
      const wz = chunkZ * OPEN_WORLD_CHUNK_SIZE + 10 + rng() * (OPEN_WORLD_CHUNK_SIZE - 20);
      const sample = this.heightfield.sampleTerrain(wx, wz);
      if (!sample.isWater && sample.slope < 0.36) {
        const archetype: NpcArchetype =
          sample.height > 2.2 || sample.biome === 'highland_cliffs' ? 'hermit' : 'merchant';
        const wildNpc = this.createNpcInstance(
          `npc_${chunkKey}_wild`,
          chunkKey,
          archetype,
          wx,
          wz,
          archetype === 'merchant' ? 2.6 : 1.3,
          seedInt + 911,
          null
        );
        if (wildNpc) spawned.push(wildNpc);
      }
    }

    this.npcsByChunk.set(chunkKey, spawned);
    for (let i = 0; i < spawned.length; i++) {
      this.allNpcs.push(spawned[i]);
      this.group.add(spawned[i].group);
    }
  }

  public onChunkUnloaded(chunkKey: string): void {
    const list = this.npcsByChunk.get(chunkKey);
    if (!list) return;

    for (let i = 0; i < list.length; i++) {
      const npc = list[i];
      this.group.remove(npc.group);
      const idx = this.allNpcs.indexOf(npc);
      if (idx !== -1) this.allNpcs.splice(idx, 1);
    }
    this.npcsByChunk.delete(chunkKey);
  }

  private createNpcInstance(
    id: string,
    chunkKey: string,
    archetype: NpcArchetype,
    x: number,
    z: number,
    patrolRadius: number,
    seedInt: number,
    property: NpcPropertyContext | null
  ): SpawnedNpc | null {
    const sample = this.heightfield.sampleTerrain(x, z);
    if (sample.isWater) return null;

    const rig = instantiateArticulatedNpcRig(this.res, archetype, 1.0);
    rig.root.position.set(x, sample.height, z);

    const shelterX = property ? property.centerX + (x - property.centerX) * 0.45 : x;
    const shelterZ = property ? property.centerZ + (z - property.centerZ) * 0.45 : z;

    const isCapitalContext =
      this.heightfield.getCityReservationWeight(x, z) > 0.5 && Math.hypot(x, z) < 92;
    const profile = generateNpcProfile(
      id,
      archetype,
      seedInt,
      sample.biome,
      property,
      isCapitalContext
    );
    const snapshot: NpcStateSnapshot = {
      id,
      archetype,
      state: patrolRadius > 0.6 ? 'patrol_property' : 'idle',
      x,
      y: sample.height,
      z,
      yaw: (seedInt & 7) * 0.78,
      homeX: x,
      homeZ: z,
      workX: x,
      workZ: z,
      shelterX,
      shelterZ,
      patrolRadius,
      patrolAngle: (seedInt & 15) * 0.4,
      patrolSpeed: 0.34,
      talkTimer: 0,
      stateTimer: 4.0,
      routinePhase: 'work_market',
    };

    return {
      ...rig,
      snapshot,
      profile,
      chunkKey,
      group: rig.root,
      animPhase: (seedInt & 31) * 0.2,
    };
  }

  public getAllNpcs(): readonly SpawnedNpc[] {
    return this.allNpcs;
  }

  public getNpcById(id: string): SpawnedNpc | null {
    for (let i = 0; i < this.allNpcs.length; i++) {
      if (this.allNpcs[i].snapshot.id === id) return this.allNpcs[i];
    }
    return null;
  }

  public beginConversation(npcId: string): NpcDialoguePayload | null {
    const npc = this.getNpcById(npcId);
    if (!npc) return null;
    npc.snapshot.talkTimer = 14.0;
    npc.snapshot.state = 'talk';
    return npc.profile;
  }

  public endConversation(npcId: string): void {
    const npc = this.getNpcById(npcId);
    if (!npc) return;
    npc.snapshot.talkTimer = 0;
  }

  public update(
    dt: number,
    elapsedTime: number,
    playerX: number,
    playerZ: number,
    routine?: NpcDailyRoutineContext
  ): void {
    if (this.disposed) return;

    if (this.ownsLightRegistry) {
      this.lightRegistry.update(dt, elapsedTime);
    }

    this.res.materials.monk.setClothMotion(0, 0, 0, elapsedTime * 1.4, 0.15, 0);
    this.res.materials.guardian.setClothMotion(0, 0, 0, elapsedTime * 1.6, 0.2, 0);
    this.res.materials.merchant.setClothMotion(0, 0, 0, elapsedTime * 1.5, 0.18, 0);
    this.res.materials.hermit.setClothMotion(0, 0, 0, elapsedTime * 1.3, 0.15, 0);

    const getHeight = (x: number, z: number): number => this.heightfield.getHeight(x, z);
    const isWater = (x: number, z: number): boolean =>
      this.heightfield.getHeight(x, z) <= this.heightfield.waterLevel + 0.1;

    for (let i = 0; i < this.allNpcs.length; i++) {
      const npc = this.allNpcs[i];
      const s = npc.snapshot;
      const distSq = (s.x - playerX) * (s.x - playerX) + (s.z - playerZ) * (s.z - playerZ);

      const isNear = distSq <= 40 * 40;
      npc.group.visible = isNear;
      if (!isNear) continue;

      const state = evaluateNpcState(s, playerX, playerZ, dt, getHeight, isWater, routine);
      npc.group.position.set(s.x, s.y, s.z);
      npc.group.rotation.y = s.yaw;

      if (state === 'patrol_property') {
        npc.animPhase += dt * 6.8;
      }
      animateArticulatedNpcRig(npc, state, elapsedTime, npc.animPhase);
    }
  }

  public setWireframe(wireframe: boolean): void {
    this.res.materials.monk.wireframe = wireframe;
    this.res.materials.guardian.wireframe = wireframe;
    this.res.materials.merchant.wireframe = wireframe;
    this.res.materials.hermit.wireframe = wireframe;
    this.res.darkLegMat.wireframe = wireframe;
    this.res.darkNeckMat.wireframe = wireframe;
    this.res.hatMat.wireframe = wireframe;
    this.res.haloMat.wireframe = wireframe;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.allNpcs.length = 0;
    this.npcsByChunk.clear();
    this.group.clear();

    disposeSharedNpcRigResources(this.res);
    if (this.ownedAtlas) {
      this.ownedAtlas.dispose();
    }
    if (this.ownsLightRegistry) {
      this.lightRegistry.dispose();
    }
  }
}

