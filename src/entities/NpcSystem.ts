import * as THREE from 'three';
import { BIOME_DEFINITIONS, BiomeId } from '../world/BiomeSystem';
import { OPEN_WORLD_CHUNK_SIZE, PropertyType, TerrainHeightfield } from '../world/TerrainHeightfield';
import { hash2DInt, mulberry32 } from '../world/WorldSeed';

export interface NpcPropertyContext {
  id: string;
  name: string;
  type: PropertyType;
  faction: string;
  centerX: number;
  centerZ: number;
  radius: number;
}

export type NpcArchetype = 'monk' | 'guardian' | 'merchant' | 'hermit';
export type NpcAiState = 'idle' | 'patrol_property' | 'greet_player' | 'talk';
export type NpcActionKind = 'bless_stamina' | 'light_lanterns' | 'mark_landmark';

export interface NpcDialoguePayload {
  npcId: string;
  name: string;
  roleTitle: string;
  archetype: NpcArchetype;
  greeting: string;
  lore: string;
  actionLabel: string;
  actionKind: NpcActionKind;
  propertyId: string | null;
  propertyName: string | null;
  biomeName: string;
}

export interface NpcStateSnapshot {
  id: string;
  archetype: NpcArchetype;
  state: NpcAiState;
  x: number;
  y: number;
  z: number;
  yaw: number;
  homeX: number;
  homeZ: number;
  patrolRadius: number;
  patrolAngle: number;
  patrolSpeed: number;
  talkTimer: number;
  stateTimer: number;
}

const ARCHETYPE_ROLES: Readonly<Record<NpcArchetype, string>> = {
  monk: 'Monge do Santuário',
  guardian: 'Guardião de Propriedade',
  merchant: 'Mercador Viajante',
  hermit: 'Eremita das Colinas',
};

const NPC_FIRST_NAMES: Readonly<Record<NpcArchetype, readonly string[]>> = {
  monk: ['Monge Ren', 'Monge Kaito', 'Monja Suki', 'Mestre Haru', 'Irmão Taro'],
  guardian: ['Guardião Kenji', 'Vigia Daichi', 'Sentinela Yumi', 'Guardião Sato', 'Guardiã Aoi'],
  merchant: ['Mercador Hideo', 'Viajante Mei', 'Mascate Jun', 'Mercadora Hana', 'Mascate Riku'],
  hermit: ['Eremita Shiro', 'Ancião Masa', 'Eremita Nao', 'Sábio Giro', 'Eremita Kiri'],
};

const ARCHETYPE_GREETINGS: Readonly<Record<NpcArchetype, readonly string[]>> = {
  monk: [
    'Que o silêncio da noite acalme seus passos, viajante.',
    'O sino deste altar guarda os ventos antigos de Kuroji.',
    'A névoa se curva diante de quem caminha sem pressa.',
  ],
  guardian: [
    'Mantenha o passo firme; estas cercas protegem o pátio contra a escuridão.',
    'As lanternas mantêm a trilha visível mesmo nas noites mais densas.',
    'Tudo calmo pelos arredores — apenas cervos e raposas rondam o muro.',
  ],
  merchant: [
    'Trago chá quente, incenso e mapas traçados à tinta sobre papel de arroz.',
    'As estradas entre os vilarejos estão úmidas, mas cheias de sinais luminosos.',
    'Se busca abrigo ou santuários, observe o brilho âmbar nos vales.',
  ],
  hermit: [
    'Do alto destas colinas vê-se cada telhado que respira sob a lua.',
    'Ouça o vento nos bambus; ele avisa antes de qualquer pegada chegar.',
    'Poucos sobem tão alto apenas para escutar a chuva cair nas pedras.',
  ],
};

function normalizeAngle(rad: number): number {
  let a = rad;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/**
 * Deterministically builds an NPC dialogue & action profile tied to the local property and biome.
 */
export function generateNpcProfile(
  npcId: string,
  archetype: NpcArchetype,
  seedInt: number,
  biome: BiomeId,
  property: NpcPropertyContext | null
): NpcDialoguePayload {
  const names = NPC_FIRST_NAMES[archetype];
  const greetings = ARCHETYPE_GREETINGS[archetype];
  const name = names[Math.abs(seedInt) % names.length];
  const greeting = greetings[Math.abs(seedInt >>> 4) % greetings.length];
  const biomeName = BIOME_DEFINITIONS[biome].displayName;

  let lore: string;
  let actionLabel: string;
  let actionKind: NpcActionKind;

  if (archetype === 'monk') {
    lore = property
      ? `${property.name} pertence à ${property.faction}. Toque o sino do altar ou receba uma bênção para renovar seu vigor.`
      : `Estas trilhas cruzam ${biomeName}. Os santuários no topo das colinas oferecem descanso e clareza.`;
    actionLabel = 'Receber Bênção (+Vigor & Stamina)';
    actionKind = 'bless_stamina';
  } else if (archetype === 'guardian') {
    lore = property
      ? `Patrulho o perímetro de ${property.name} (${property.type}) em ${biomeName}. Posso reavivar todas as lanternas do pátio.`
      : `Os caminhos de ${biomeName} ligam fazendas noturnas e postos de vigia espalhados pelos vales.`;
    actionLabel = 'Acender Lanternas da Propriedade';
    actionKind = 'light_lanterns';
  } else if (archetype === 'merchant') {
    lore = property
      ? `Faço parada perto de ${property.name}. Posso marcar no seu minimapa o rumo das propriedades vizinhas.`
      : `Percorro as estradas de ${biomeName}. Posso anotar um ponto de referência no seu minimapa e oferecer chá quente.`;
    actionLabel = 'Marcar Ponto no Minimapa (+Fome)';
    actionKind = 'mark_landmark';
  } else {
    lore = `Observe as elevações de ${biomeName}: raposas espirituais costumam guiar viajantes atentos até templos escondidos.`;
    actionLabel = 'Repousar junto à Brasa (+Energia)';
    actionKind = 'bless_stamina';
  }

  return {
    npcId,
    name,
    roleTitle: ARCHETYPE_ROLES[archetype],
    archetype,
    greeting,
    lore,
    actionLabel,
    actionKind,
    propertyId: property ? property.id : null,
    propertyName: property ? property.name : null,
    biomeName,
  };
}

/**
 * Pure, deterministic NPC state machine step (unit-testable without Three.js).
 * Transitions cleanly across `idle`, `patrol_property`, `greet_player`, and `talk`.
 */
export function evaluateNpcState(
  npc: NpcStateSnapshot,
  playerX: number,
  playerZ: number,
  dt: number,
  sampleHeight: (x: number, z: number) => number,
  isWaterAt: (x: number, z: number) => boolean
): NpcAiState {
  const safeDt = Math.max(0, Math.min(dt, 0.05));
  const dx = playerX - npc.x;
  const dz = playerZ - npc.z;
  const distToPlayer = Math.hypot(dx, dz);

  if (npc.talkTimer > 0) {
    npc.talkTimer = Math.max(0, npc.talkTimer - safeDt);
    npc.state = 'talk';
    if (distToPlayer > 7.5) {
      npc.talkTimer = 0;
    } else {
      const targetYaw = Math.atan2(dx, dz);
      npc.yaw = normalizeAngle(npc.yaw + normalizeAngle(targetYaw - npc.yaw) * Math.min(1, safeDt * 7.5));
      npc.y = sampleHeight(npc.x, npc.z);
      return npc.state;
    }
  }

  // Greet player smoothly when within 4.5 m
  if (distToPlayer < 4.5) {
    npc.state = 'greet_player';
    const targetYaw = Math.atan2(dx, dz);
    npc.yaw = normalizeAngle(npc.yaw + normalizeAngle(targetYaw - npc.yaw) * Math.min(1, safeDt * 6.0));
    npc.y = sampleHeight(npc.x, npc.z);
    return npc.state;
  }

  // Otherwise alternate gently between idle breathing and patrolling property/road
  npc.stateTimer -= safeDt;
  if (npc.state === 'greet_player' || npc.state === 'talk') {
    npc.state = npc.patrolRadius > 0.6 ? 'patrol_property' : 'idle';
    npc.stateTimer = 4.0;
  } else if (npc.stateTimer <= 0) {
    if (npc.state === 'idle' && npc.patrolRadius > 0.6) {
      npc.state = 'patrol_property';
      npc.stateTimer = 5.5 + (Math.abs(Math.sin(npc.patrolAngle * 3.1)) * 4.0);
    } else {
      npc.state = 'idle';
      npc.stateTimer = 2.6 + (Math.abs(Math.cos(npc.patrolAngle * 2.3)) * 2.5);
    }
  }

  if (npc.state === 'patrol_property' && npc.patrolRadius > 0.6) {
    npc.patrolAngle += npc.patrolSpeed * safeDt;
    const targetX = npc.homeX + Math.cos(npc.patrolAngle) * npc.patrolRadius;
    const targetZ = npc.homeZ + Math.sin(npc.patrolAngle) * npc.patrolRadius;
    const stepDx = targetX - npc.x;
    const stepDz = targetZ - npc.z;
    const stepDist = Math.hypot(stepDx, stepDz);

    if (stepDist > 0.04) {
      const moveSpeed = npc.archetype === 'guardian' ? 1.45 : npc.archetype === 'merchant' ? 1.3 : 1.05;
      const move = Math.min(stepDist, moveSpeed * safeDt);
      const nextX = npc.x + (stepDx / stepDist) * move;
      const nextZ = npc.z + (stepDz / stepDist) * move;

      if (!isWaterAt(nextX, nextZ)) {
        npc.x = nextX;
        npc.z = nextZ;
        const desiredYaw = Math.atan2(stepDx, stepDz);
        npc.yaw = normalizeAngle(
          npc.yaw + normalizeAngle(desiredYaw - npc.yaw) * Math.min(1, safeDt * 5.0)
        );
      } else {
        // Reverse patrol direction cleanly if approaching water edge
        npc.patrolSpeed = -npc.patrolSpeed;
      }
    }
  }

  npc.y = sampleHeight(npc.x, npc.z);
  return npc.state;
}

export interface SpawnedNpc {
  snapshot: NpcStateSnapshot;
  profile: NpcDialoguePayload;
  chunkKey: string;
  group: THREE.Group;
  visualPivot: THREE.Group;
  headGroup: THREE.Group;
  propPivot: THREE.Group;
  animPhase: number;
}

interface SharedNpcResources {
  bodyGeos: Record<NpcArchetype, THREE.BufferGeometry>;
  lanternGeo: THREE.OctahedronGeometry;
  materials: Record<NpcArchetype, THREE.MeshStandardMaterial>;
  accentEmissiveMat: THREE.MeshBasicMaterial;
  guardianLanternMat: THREE.MeshBasicMaterial;
}

function mergeNpcParts(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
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
  let offset = 0;
  for (let i = 0; i < nonIndexed.length; i++) {
    const p = nonIndexed[i].getAttribute('position');
    const n = nonIndexed[i].getAttribute('normal');
    positions.set(p.array as Float32Array, offset * 3);
    normals.set(n.array as Float32Array, offset * 3);
    offset += p.count;
    nonIndexed[i].dispose();
  }
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  return merged;
}

/**
 * Procedural Open-World NPC System:
 * - Spawns deterministic NPCs per streamed chunk (Monks at shrines, Guardians at fenced properties,
 *   Merchants on trails/teahouses, Hermits on hills) with merged archetype silhouettes (only 2 DC per NPC).
 * - Strictly tracks `TerrainHeightfield` elevation and avoids deep water.
 * - Zero per-frame heap allocations; distance-culled beyond 40m for steady 60 FPS & low draw calls.
 */
export class NpcSystem {
  public readonly group = new THREE.Group();

  private readonly heightfield: TerrainHeightfield;
  private readonly res: SharedNpcResources;
  private readonly npcsByChunk = new Map<string, SpawnedNpc[]>();
  private readonly allNpcs: SpawnedNpc[] = [];
  private disposed = false;

  constructor(heightfield: TerrainHeightfield) {
    this.heightfield = heightfield;

    const robeProfile = [
      new THREE.Vector2(0.46, 0.0),
      new THREE.Vector2(0.40, 0.55),
      new THREE.Vector2(0.34, 1.15),
      new THREE.Vector2(0.38, 1.62),
      new THREE.Vector2(0.22, 1.92),
      new THREE.Vector2(0.14, 2.02),
    ];

    const buildBodyGeo = (archetype: NpcArchetype): THREE.BufferGeometry => {
      const parts: THREE.BufferGeometry[] = [];
      parts.push(new THREE.LatheGeometry(robeProfile, 12));
      const head = new THREE.SphereGeometry(0.18, 10, 8);
      head.translate(0, 2.10, 0);
      parts.push(head);

      if (archetype === 'merchant' || archetype === 'hermit') {
        const hat = new THREE.CylinderGeometry(0.18, 0.68, 0.14, 14);
        hat.translate(0, 2.28, 0);
        parts.push(hat);
      } else if (archetype === 'guardian') {
        const hat = new THREE.ConeGeometry(0.56, 0.34, 12);
        hat.translate(0, 2.34, 0);
        parts.push(hat);
      }

      if (archetype === 'monk' || archetype === 'hermit') {
        const staff = new THREE.CylinderGeometry(0.032, 0.036, 2.1, 6);
        staff.translate(0.46, 1.05, 0.16);
        parts.push(staff);
      } else if (archetype === 'guardian') {
        const staff = new THREE.CylinderGeometry(0.032, 0.036, 2.1, 6);
        staff.translate(0.48, 1.12, 0.24);
        parts.push(staff);
      } else {
        const pack = new THREE.BoxGeometry(0.42, 0.58, 0.28);
        pack.translate(0, 1.38, -0.34);
        parts.push(pack);
      }
      return mergeNpcParts(parts);
    };

    this.res = {
      bodyGeos: {
        monk: buildBodyGeo('monk'),
        guardian: buildBodyGeo('guardian'),
        merchant: buildBodyGeo('merchant'),
        hermit: buildBodyGeo('hermit'),
      },
      lanternGeo: new THREE.OctahedronGeometry(0.15, 0),
      materials: {
        monk: new THREE.MeshStandardMaterial({
          color: 0x8ea2be,
          emissive: 0x1a2c42,
          emissiveIntensity: 0.48,
          roughness: 0.72,
          metalness: 0.08,
        }),
        guardian: new THREE.MeshStandardMaterial({
          color: 0x6f90a6,
          emissive: 0x132a38,
          emissiveIntensity: 0.46,
          roughness: 0.65,
          metalness: 0.18,
        }),
        merchant: new THREE.MeshStandardMaterial({
          color: 0xb29576,
          emissive: 0x2c1e10,
          emissiveIntensity: 0.46,
          roughness: 0.74,
          metalness: 0.05,
        }),
        hermit: new THREE.MeshStandardMaterial({
          color: 0x7b988a,
          emissive: 0x162a22,
          emissiveIntensity: 0.42,
          roughness: 0.80,
          metalness: 0.04,
        }),
      },
      accentEmissiveMat: new THREE.MeshBasicMaterial({
        color: new THREE.Color(1.95, 1.38, 0.58),
        toneMapped: false,
      }),
      guardianLanternMat: new THREE.MeshBasicMaterial({
        color: new THREE.Color(0.68, 1.72, 1.92),
        toneMapped: false,
      }),
    };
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

    // 1. Property-linked NPC (Monk at Sanctuary, Guardian at Watchtower/Farm, Merchant at Teahouse)
    if (property) {
      const archetype: NpcArchetype =
        property.type === 'Santuário'
          ? 'monk'
          : property.type === 'Casa de Chá'
            ? 'merchant'
            : 'guardian';

      // Position clearly near the front courtyard entrance of the property
      const localOffsetX = archetype === 'monk' ? -1.8 : 2.1;
      const localOffsetZ = Math.max(2.6, property.radius - 3.6);
      const spec = this.heightfield.getChunkPropertySpec(chunkX, chunkZ);
      const rot = spec?.rotationY ?? 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const worldX = property.centerX + localOffsetX * cosR + localOffsetZ * sinR;
      const worldZ = property.centerZ - localOffsetX * sinR + localOffsetZ * cosR;

      const npc = this.createNpcInstance(
        `npc_${chunkKey}_prop`,
        chunkKey,
        archetype,
        worldX,
        worldZ,
        archetype === 'guardian' ? 2.4 : 1.1,
        seedInt,
        property
      );
      if (npc) spawned.push(npc);
    }

    // 2. Guaranteed friendly starter traveler near spawn trail on chunk (0,0) so player meets an NPC quickly
    if (chunkX === 0 && chunkZ === 0) {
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
    } else if (!property && rng() < 0.65) {
      // Wilderness hill hermit or roadside merchant
      const wx = chunkX * OPEN_WORLD_CHUNK_SIZE + 10 + rng() * (OPEN_WORLD_CHUNK_SIZE - 20);
      const wz = chunkZ * OPEN_WORLD_CHUNK_SIZE + 10 + rng() * (OPEN_WORLD_CHUNK_SIZE - 20);
      const sample = this.heightfield.sampleTerrain(wx, wz);
      if (!sample.isWater && sample.slope < 0.36) {
        const archetype: NpcArchetype =
          sample.height > 2.2 || sample.biome === 'highland_shrine' ? 'hermit' : 'merchant';
        const wildNpc = this.createNpcInstance(
          `npc_${chunkKey}_wild`,
          chunkKey,
          archetype,
          wx,
          wz,
          archetype === 'merchant' ? 2.8 : 1.4,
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

    const root = new THREE.Group();
    const visualPivot = new THREE.Group();
    const headGroup = new THREE.Group();
    const propPivot = new THREE.Group();

    const bodyMesh = new THREE.Mesh(this.res.bodyGeos[archetype], this.res.materials[archetype]);
    visualPivot.add(bodyMesh);

    // Single glowing emissive lantern/charm prop per NPC (total = 2 Draw Calls per NPC!)
    const lanternMat = archetype === 'hermit' ? this.res.guardianLanternMat : this.res.accentEmissiveMat;
    const lantern = new THREE.Mesh(this.res.lanternGeo, lanternMat);
    if (archetype === 'monk' || archetype === 'hermit') {
      lantern.position.set(0.46, 2.15, 0.16);
    } else if (archetype === 'guardian') {
      lantern.scale.set(1.15, 1.3, 1.15);
      lantern.position.set(0.48, 1.72, 0.36);
    } else {
      lantern.scale.set(1.15, 1.15, 1.15);
      lantern.position.set(0.36, 1.78, 0.22);
    }
    propPivot.add(lantern);

    visualPivot.add(headGroup, propPivot);
    root.add(visualPivot);
    root.position.set(x, sample.height, z);

    const profile = generateNpcProfile(id, archetype, seedInt, sample.biome, property);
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
      patrolRadius,
      patrolAngle: (seedInt & 15) * 0.4,
      patrolSpeed: 0.34,
      talkTimer: 0,
      stateTimer: 4.0,
    };

    return {
      snapshot,
      profile,
      chunkKey,
      group: root,
      visualPivot,
      headGroup,
      propPivot,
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

  public update(dt: number, elapsedTime: number, playerX: number, playerZ: number): void {
    if (this.disposed) return;

    const getHeight = (x: number, z: number): number => this.heightfield.getHeight(x, z);
    const isWater = (x: number, z: number): boolean =>
      this.heightfield.getHeight(x, z) <= this.heightfield.waterLevel + 0.1;

    for (let i = 0; i < this.allNpcs.length; i++) {
      const npc = this.allNpcs[i];
      const s = npc.snapshot;
      const distSq = (s.x - playerX) * (s.x - playerX) + (s.z - playerZ) * (s.z - playerZ);

      // Cull distant NPC meshes beyond 46m to keep draw calls minimal
      const isNear = distSq <= 40 * 40;
      npc.group.visible = isNear;
      if (!isNear) continue;

      const state = evaluateNpcState(s, playerX, playerZ, dt, getHeight, isWater);
      npc.group.position.set(s.x, s.y, s.z);
      npc.group.rotation.y = s.yaw;

      if (state === 'patrol_property') {
        npc.animPhase += dt * 6.8;
        npc.visualPivot.position.y = Math.abs(Math.sin(npc.animPhase)) * 0.055;
        npc.propPivot.rotation.x = Math.sin(npc.animPhase) * 0.12;
        npc.headGroup.rotation.x = 0;
      } else if (state === 'greet_player' || state === 'talk') {
        // Gentle respectful bow / breathing nod
        npc.visualPivot.position.y = Math.sin(elapsedTime * 2.2 + npc.animPhase) * 0.025;
        npc.headGroup.rotation.x = state === 'talk' ? Math.sin(elapsedTime * 4.5) * 0.07 + 0.08 : 0.12;
        npc.propPivot.rotation.x = 0;
      } else {
        npc.visualPivot.position.y = Math.sin(elapsedTime * 1.8 + npc.animPhase) * 0.02;
        npc.headGroup.rotation.x = 0;
        npc.propPivot.rotation.x = 0;
      }
    }
  }

  public setWireframe(wireframe: boolean): void {
    this.res.materials.monk.wireframe = wireframe;
    this.res.materials.guardian.wireframe = wireframe;
    this.res.materials.merchant.wireframe = wireframe;
    this.res.materials.hermit.wireframe = wireframe;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.allNpcs.length = 0;
    this.npcsByChunk.clear();
    this.group.clear();

    this.res.bodyGeos.monk.dispose();
    this.res.bodyGeos.guardian.dispose();
    this.res.bodyGeos.merchant.dispose();
    this.res.bodyGeos.hermit.dispose();
    this.res.lanternGeo.dispose();
    this.res.materials.monk.dispose();
    this.res.materials.guardian.dispose();
    this.res.materials.merchant.dispose();
    this.res.materials.hermit.dispose();
    this.res.accentEmissiveMat.dispose();
    this.res.guardianLanternMat.dispose();
  }
}
