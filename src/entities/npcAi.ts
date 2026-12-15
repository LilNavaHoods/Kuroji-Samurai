import { BIOME_DEFINITIONS, BiomeId } from '../world/BiomeSystem';
import { PropertyType, StructureArchetypeId } from '../world/TerrainHeightfield';

export interface NpcPropertyContext {
  id: string;
  name: string;
  type: PropertyType;
  archetype?: StructureArchetypeId;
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

  if (distToPlayer < 4.5) {
    npc.state = 'greet_player';
    const targetYaw = Math.atan2(dx, dz);
    npc.yaw = normalizeAngle(npc.yaw + normalizeAngle(targetYaw - npc.yaw) * Math.min(1, safeDt * 6.0));
    npc.y = sampleHeight(npc.x, npc.z);
    return npc.state;
  }

  npc.stateTimer -= safeDt;
  if (npc.state === 'greet_player' || npc.state === 'talk') {
    npc.state = npc.patrolRadius > 0.6 ? 'patrol_property' : 'idle';
    npc.stateTimer = 4.0;
  } else if (npc.stateTimer <= 0) {
    if (npc.state === 'idle' && npc.patrolRadius > 0.6) {
      npc.state = 'patrol_property';
      npc.stateTimer = 5.5 + Math.abs(Math.sin(npc.patrolAngle * 3.1)) * 4.0;
    } else {
      npc.state = 'idle';
      npc.stateTimer = 2.6 + Math.abs(Math.cos(npc.patrolAngle * 2.3)) * 2.5;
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
        npc.patrolSpeed = -npc.patrolSpeed;
      }
    }
  }

  npc.y = sampleHeight(npc.x, npc.z);
  return npc.state;
}
