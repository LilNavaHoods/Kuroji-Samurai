import type { NpcActionKind, NpcDialoguePayload } from '../entities/NpcSystem';
import type { ActiveInteractionPrompt } from '../gameplay/InteractionSystem';
import type { SpellCooldownMap, SpellType } from '../graphics/asciiMath';
import type { MinimapSnapshot } from '../world/OpenWorldChunkManager';

export type DangerLevel = 'SAFE' | 'CAUTION' | 'CRITICAL';

export type PlayerMovementState =
  | 'IDLE'
  | 'WALKING'
  | 'RUNNING'
  | 'JUMPING'
  | 'FALLING'
  | 'LANDING'
  | 'DASHING'
  | 'ATTACK_1'
  | 'ATTACK_2'
  | 'ATTACK_3'
  | 'CAST_ABILITY'
  | 'INTERACT';

export interface VitalsSnapshot {
  health: number;
  hunger: number;
  stamina: number;
  energy: number;
  dangerLevel: DangerLevel;
  dangerReason: string;
}

export interface SpellCastPayload {
  type: SpellType;
  origin: { x: number; y: number; z: number };
  target: { x: number; y: number; z: number };
  direction: { x: number; z: number };
  radius: number;
  damage: number;
  knockback: number;
  comboStep?: 1 | 2 | 3;
}

export interface CombatStatsSnapshot {
  activeEnemies: number;
  defeatedEnemies: number;
  inCombat: boolean;
  activeTelegraphs: number;
}

export interface PlayerDamagedPayload {
  amount: number;
  source: string;
  remainingHealth: number;
  maxHealth: number;
  perfectDodge: boolean;
  x: number;
  y: number;
  z: number;
}

export type FloatingCombatTextKind =
  | 'damage'
  | 'heavy'
  | 'spell'
  | 'dodge'
  | 'player_hurt'
  | 'kill';

export interface FloatingCombatTextPayload {
  worldX: number;
  worldY: number;
  worldZ: number;
  text: string;
  kind: FloatingCombatTextKind;
}

export interface CombatTelemetrySnapshot {
  state: PlayerMovementState;
  comboStep: 0 | 1 | 2 | 3;
  dashCooldownRatio: number;
  dashReady: boolean;
  cameraFov: number;
  spells?: SpellCooldownMap;
  activeSpell?: SpellType | null;
}

export interface MinimapEntityPoint {
  x: number;
  z: number;
}

export interface MinimapEventPayload {
  snapshot: MinimapSnapshot;
  playerX: number;
  playerZ: number;
  playerYaw: number;
  biomeName: string;
  propertyName: string | null;
  enemies: readonly MinimapEntityPoint[];
  allies: readonly MinimapEntityPoint[];
  npcs: readonly MinimapEntityPoint[];
  clockLabel?: string;
  weatherLabel?: string;
  timeScale?: number;
}

export type KurojiEventMap = {
  'scene:changed': { sceneId: string };
  'player:stateChanged': { previous: PlayerMovementState; current: PlayerMovementState };
  'player:interact': { x: number; y: number; z: number };
  'player:action': { x: number; y: number; z: number };
  'player:dash': { x: number; y: number; z: number; dirX: number; dirZ: number };
  'player:attack': { step: 1 | 2 | 3; x: number; y: number; z: number; yaw: number };
  'combat:spellCast': SpellCastPayload;
  'combat:statsChanged': CombatStatsSnapshot;
  'combat:playerDamaged': PlayerDamagedPayload;
  'combat:floatingText': FloatingCombatTextPayload;
  'combat:enemyKilled': { archetype: string; x: number; y: number; z: number; totalDefeated: number };
  'vfx:chromaticPulse': { strength: number; duration: number };
  'player:landed': { x: number; y: number; z: number; impactSpeed: number };
  'player:footstep': {
    x: number;
    y: number;
    z: number;
    isRunning: boolean;
    foot: 'left' | 'right';
  };
  'player:combatTelemetry': CombatTelemetrySnapshot;
  'vitals:changed': VitalsSnapshot;
  'location:changed': {
    zoneName: string;
    x: number;
    y?: number;
    z: number;
    yaw?: number;
    biomeName?: string;
    propertyName?: string | null;
    propertyType?: string | null;
    minimapAscii?: string;
    minimapLegend?: string;
  };
  'minimap:snapshot': MinimapEventPayload;
  'interaction:promptChanged': {
    prompt: Readonly<ActiveInteractionPrompt> | null;
  };
  'dialogue:changed': {
    dialogue: NpcDialoguePayload | null;
  };
  'dialogue:actionRequested': {
    npcId: string;
    actionKind: NpcActionKind;
    propertyId: string | null;
  };
  'interaction:feedback': {
    message: string;
  };
};

export type EventHandler<T> = (payload: T) => void;

/**
 * Lightweight, strongly-typed publish/subscribe EventBus decoupling gameplay rules,
 * survival systems, scene lifecycle, and DOM HUD views.
 */
export class EventBus<Events extends Record<string, unknown> = KurojiEventMap> {
  private readonly listeners = new Map<keyof Events, Set<EventHandler<unknown>>>();

  public on<K extends keyof Events>(event: K, handler: EventHandler<Events[K]>): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(handler as EventHandler<unknown>);
    return () => this.off(event, handler);
  }

  public off<K extends keyof Events>(event: K, handler: EventHandler<Events[K]>): void {
    const set = this.listeners.get(event);
    if (!set) return;
    set.delete(handler as EventHandler<unknown>);
    if (set.size === 0) {
      this.listeners.delete(event);
    }
  }

  public emit<K extends keyof Events>(event: K, payload: Events[K]): void {
    const set = this.listeners.get(event);
    if (!set || set.size === 0) return;
    set.forEach((handler) => {
      (handler as EventHandler<Events[K]>)(payload);
    });
  }

  public clear(): void {
    this.listeners.clear();
  }
}
