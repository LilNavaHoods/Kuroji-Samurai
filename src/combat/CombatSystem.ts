import type { FloatingCombatTextKind, SpellCastPayload } from '../core/EventBus';

export type EnemyArchetype = 'iron_juggernaut' | 'void_channeler' | 'shadow_stalker';

export type EnemyAIState =
  | 'idle'
  | 'approach'
  | 'kite'
  | 'flank'
  | 'telegraph'
  | 'attack'
  | 'recover'
  | 'stagger'
  | 'dissolving'
  | 'dead';

export type TelegraphShape = 'none' | 'circle' | 'line';

export interface EnemyArchetypeSpec {
  readonly id: EnemyArchetype;
  readonly displayName: string;
  readonly maxHp: number;
  readonly radius: number;
  readonly height: number;
  readonly moveSpeed: number;
  readonly aggroRange: number;
  readonly leashRange: number;
  readonly attackRange: number;
  readonly preferredMinRange: number;
  readonly preferredMaxRange: number;
  readonly telegraphDuration: number;
  readonly attackDuration: number;
  readonly recoverDuration: number;
  readonly damage: number;
  readonly telegraphRadius: number;
  readonly lungeLength: number;
  readonly lungeWidth: number;
  readonly staggerResist: number;
  readonly telegraphColorHex: number;
  readonly accentColorHex: number;
}

export const ENEMY_ARCHETYPE_SPECS: Readonly<Record<EnemyArchetype, EnemyArchetypeSpec>> = {
  iron_juggernaut: {
    id: 'iron_juggernaut',
    displayName: 'COLOSSO BLINDADO',
    maxHp: 140,
    radius: 0.92,
    height: 2.55,
    moveSpeed: 2.35,
    aggroRange: 22.0,
    leashRange: 38.0,
    attackRange: 3.45,
    preferredMinRange: 0.0,
    preferredMaxRange: 3.1,
    telegraphDuration: 0.75,
    attackDuration: 0.34,
    recoverDuration: 1.05,
    damage: 24,
    telegraphRadius: 3.45,
    lungeLength: 0,
    lungeWidth: 0,
    staggerResist: 0.55,
    telegraphColorHex: 0xff5a36,
    accentColorHex: 0xff3b2f,
  },
  void_channeler: {
    id: 'void_channeler',
    displayName: 'CONJURADOR ESPECTRAL',
    maxHp: 85,
    radius: 0.62,
    height: 2.25,
    moveSpeed: 3.15,
    aggroRange: 25.0,
    leashRange: 42.0,
    attackRange: 13.5,
    preferredMinRange: 7.0,
    preferredMaxRange: 11.0,
    telegraphDuration: 0.85,
    attackDuration: 0.32,
    recoverDuration: 1.25,
    damage: 18,
    telegraphRadius: 2.45,
    lungeLength: 0,
    lungeWidth: 0,
    staggerResist: 0.15,
    telegraphColorHex: 0xc084fc,
    accentColorHex: 0xa855f7,
  },
  shadow_stalker: {
    id: 'shadow_stalker',
    displayName: 'BATEDOR SOMBRIO',
    maxHp: 70,
    radius: 0.56,
    height: 1.85,
    moveSpeed: 5.15,
    aggroRange: 20.0,
    leashRange: 36.0,
    attackRange: 4.75,
    preferredMinRange: 2.2,
    preferredMaxRange: 4.5,
    telegraphDuration: 0.45,
    attackDuration: 0.24,
    recoverDuration: 0.72,
    damage: 14,
    telegraphRadius: 1.1,
    lungeLength: 4.9,
    lungeWidth: 1.35,
    staggerResist: 0.0,
    telegraphColorHex: 0x38bdf8,
    accentColorHex: 0x22d3ee,
  },
};

export const MAX_ACTIVE_ENEMIES = 10;
export const MAX_VOID_PROJECTILES = 8;
export const ENEMY_DISSOLVE_DURATION = 0.5;
export const ENEMY_HIT_FLASH_DURATION = 0.11;
export const PLAYER_POST_HIT_INVULN_DURATION = 0.55;

export interface EnemyRuntimeState {
  readonly poolIndex: number;
  id: number;
  active: boolean;
  archetype: EnemyArchetype;
  chunkKey: string | null;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  yaw: number;
  hp: number;
  maxHp: number;
  state: EnemyAIState;
  stateTimer: number;
  stateDuration: number;
  attackCooldown: number;
  hitFlashTimer: number;
  staggerTimer: number;
  dissolveProgress: number;
  flankSign: number;
  homeX: number;
  homeZ: number;
  telegraphKind: TelegraphShape;
  telegraphX: number;
  telegraphZ: number;
  telegraphYaw: number;
  telegraphRadius: number;
  telegraphLength: number;
  telegraphWidth: number;
  telegraphProgress: number;
  telegraphColorHex: number;
  attackResolved: boolean;
  animPhase: number;
  castBurstFlag: boolean;
}

export interface VoidProjectileState {
  readonly poolIndex: number;
  active: boolean;
  ownerId: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  speed: number;
  damage: number;
  radius: number;
  life: number;
  maxLife: number;
}

interface PendingPlayerStrike {
  active: boolean;
  delay: number;
  payload: SpellCastPayload;
  hitMask: number;
  damageScale: number;
  isSecondPulse: boolean;
}

export interface CombatPlayerContext {
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  yaw: number;
  isDashing: boolean;
  radius?: number;
}

export interface EnemyHitEvent {
  enemy: EnemyRuntimeState;
  damage: number;
  killed: boolean;
  heavy: boolean;
  sourceType: SpellCastPayload['type'];
  x: number;
  y: number;
  z: number;
}

export interface PlayerHitEvent {
  damage: number;
  source: EnemyArchetype | 'void_projectile';
  perfectDodge: boolean;
  blocked: boolean;
  x: number;
  y: number;
  z: number;
}

export interface CombatCallbacks {
  onEnemyHit?: (ev: EnemyHitEvent) => void;
  onEnemyKilled?: (enemy: EnemyRuntimeState, totalDefeated: number) => void;
  onEnemyAttackExecute?: (enemy: EnemyRuntimeState) => void;
  onPlayerHit?: (ev: PlayerHitEvent) => void;
  onFloatingText?: (
    x: number,
    y: number,
    z: number,
    text: string,
    kind: FloatingCombatTextKind
  ) => void;
  onHitstopTriggered?: (duration: number, shakeIntensity: number) => void;
}

export interface CombatStepResult {
  simDt: number;
  hitstopActive: boolean;
  activeEnemies: number;
  defeatedEnemies: number;
  activeTelegraphs: number;
  inCombat: boolean;
}

export interface PlayerDefenseResult {
  blocked: boolean;
  perfectDodge: boolean;
  finalDamage: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function normalizeAngle(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function rotateTowardYaw(current: number, target: number, maxStep: number): number {
  const diff = normalizeAngle(target - current);
  if (Math.abs(diff) <= maxStep) return normalizeAngle(target);
  return normalizeAngle(current + Math.sign(diff) * maxStep);
}

/**
 * Pure 2D circle hit test used for Juggernaut slams, Void bursts, Spirit Pillars, and Rune Nova.
 */
export function isPointInCircle2D(
  px: number,
  pz: number,
  cx: number,
  cz: number,
  radius: number,
  targetRadius = 0
): boolean {
  const dx = px - cx;
  const dz = pz - cz;
  const total = Math.max(0, radius) + Math.max(0, targetRadius);
  return dx * dx + dz * dz <= total * total;
}

/**
 * Pure 2D forward cone/arc hit test used for sword slashes and Flame Curtain sweeps.
 */
export function isPointInCone2D(
  px: number,
  pz: number,
  ox: number,
  oz: number,
  dirX: number,
  dirZ: number,
  maxRange: number,
  minCosHalfAngle: number,
  targetRadius = 0
): boolean {
  const dx = px - ox;
  const dz = pz - oz;
  const distSq = dx * dx + dz * dz;
  const reach = Math.max(0, maxRange) + Math.max(0, targetRadius);
  if (distSq > reach * reach) return false;
  if (distSq < (targetRadius + 0.45) * (targetRadius + 0.45)) return true;

  const dist = Math.sqrt(distSq);
  const dirLen = Math.hypot(dirX, dirZ);
  const ndx = dirLen > 1e-5 ? dirX / dirLen : 0;
  const ndz = dirLen > 1e-5 ? dirZ / dirLen : 1;
  const dot = (dx / dist) * ndx + (dz / dist) * ndz;
  return dot >= minCosHalfAngle;
}

/**
 * Pure 2D oriented rectangle hit test used for Shadow Stalker lunging line strikes.
 */
export function isPointInOrientedBox2D(
  px: number,
  pz: number,
  ox: number,
  oz: number,
  dirX: number,
  dirZ: number,
  length: number,
  halfWidth: number,
  targetRadius = 0
): boolean {
  const dirLen = Math.hypot(dirX, dirZ);
  const fx = dirLen > 1e-5 ? dirX / dirLen : 0;
  const fz = dirLen > 1e-5 ? dirZ / dirLen : 1;
  const rx = fz;
  const rz = -fx;

  const dx = px - ox;
  const dz = pz - oz;
  const along = dx * fx + dz * fz;
  const lateral = Math.abs(dx * rx + dz * rz);

  return (
    along >= -targetRadius * 0.65 &&
    along <= length + targetRadius &&
    lateral <= halfWidth + targetRadius
  );
}

/**
 * Resolves incoming enemy attack damage against Dash i-frames and post-hit invulnerability.
 */
export function resolvePlayerDefense(
  playerIsDashing: boolean,
  rawDamage: number,
  postHitInvulnTimer: number
): PlayerDefenseResult {
  const dmg = Math.max(0, Math.round(rawDamage));
  if (playerIsDashing) {
    return { blocked: true, perfectDodge: true, finalDamage: 0 };
  }
  if (postHitInvulnTimer > 0) {
    return { blocked: true, perfectDodge: false, finalDamage: 0 };
  }
  return { blocked: false, perfectDodge: false, finalDamage: dmg };
}

/**
 * Evaluates which active alive enemies are hit by a given player SpellCastPayload.
 */
export function evaluatePlayerAttackHitIndices(
  payload: SpellCastPayload,
  enemies: readonly EnemyRuntimeState[],
  outIndices: number[]
): number[] {
  outIndices.length = 0;

  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    if (!e.active || e.state === 'dissolving' || e.state === 'dead' || e.hp <= 0) continue;
    const spec = ENEMY_ARCHETYPE_SPECS[e.archetype];

    let hit = false;
    if (payload.type === 'sword_slash') {
      const step = payload.comboStep ?? 1;
      const reach = Math.max(payload.radius, step === 3 ? 3.55 : 2.65);
      // Wide forgiving 130° arc for combo 1/2, near-360° whirlwind sweep for finisher 3
      const minCos = step === 3 ? -0.35 : 0.22;
      hit = isPointInCone2D(
        e.x,
        e.z,
        payload.origin.x,
        payload.origin.z,
        payload.direction.x,
        payload.direction.z,
        reach,
        minCos,
        spec.radius
      );
    } else if (payload.type === 'flame_curtain') {
      const reach = Math.max(payload.radius, 8.8);
      // 76° forward flame curtain cone
      hit = isPointInCone2D(
        e.x,
        e.z,
        payload.origin.x,
        payload.origin.z,
        payload.direction.x,
        payload.direction.z,
        reach,
        0.58,
        spec.radius + 0.35
      );
    } else if (payload.type === 'spirit_pillars') {
      const radius = Math.max(payload.radius, 4.6);
      hit = isPointInCircle2D(
        e.x,
        e.z,
        payload.target.x,
        payload.target.z,
        radius,
        spec.radius + 0.25
      );
    } else if (payload.type === 'rune_nova') {
      const radius = Math.max(payload.radius, 6.2);
      hit = isPointInCircle2D(
        e.x,
        e.z,
        payload.origin.x,
        payload.origin.z,
        radius,
        spec.radius + 0.25
      );
    }

    if (hit) {
      outIndices.push(i);
    }
  }

  return outIndices;
}

function createEmptyEnemySlot(poolIndex: number): EnemyRuntimeState {
  return {
    poolIndex,
    id: 0,
    active: false,
    archetype: 'shadow_stalker',
    chunkKey: null,
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vz: 0,
    yaw: 0,
    hp: 0,
    maxHp: 100,
    state: 'dead',
    stateTimer: 0,
    stateDuration: 0,
    attackCooldown: 0,
    hitFlashTimer: 0,
    staggerTimer: 0,
    dissolveProgress: 0,
    flankSign: poolIndex % 2 === 0 ? 1 : -1,
    homeX: 0,
    homeZ: 0,
    telegraphKind: 'none',
    telegraphX: 0,
    telegraphZ: 0,
    telegraphYaw: 0,
    telegraphRadius: 0,
    telegraphLength: 0,
    telegraphWidth: 0,
    telegraphProgress: 0,
    telegraphColorHex: 0xff5a36,
    attackResolved: false,
    animPhase: poolIndex * 1.17,
    castBurstFlag: false,
  };
}

function createEmptyProjectileSlot(poolIndex: number): VoidProjectileState {
  return {
    poolIndex,
    active: false,
    ownerId: 0,
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vz: 0,
    speed: 9.2,
    damage: 14,
    radius: 0.45,
    life: 0,
    maxLife: 3.4,
  };
}

function createEmptyPendingStrike(): PendingPlayerStrike {
  return {
    active: false,
    delay: 0,
    payload: {
      type: 'sword_slash',
      origin: { x: 0, y: 0, z: 0 },
      target: { x: 0, y: 0, z: 0 },
      direction: { x: 0, z: 1 },
      radius: 2.3,
      damage: 18,
      knockback: 3.2,
      comboStep: 1,
    },
    hitMask: 0,
    damageScale: 1,
    isSecondPulse: false,
  };
}

/**
 * Pure, decoupled tactical combat & enemy AI simulation engine (zero DOM / Three.js deps).
 * Manages:
 * - Pooled enemy slots (max 10) across 3 distinct archetypes
 * - Sword combo + [Q]/[E]/[R] hit detection, knockback, stagger, hit-flash & micro-hitstop
 * - Enemy ground telegraphs, attacks, Void Channeler homing projectiles, and Dash i-frame Perfect Dodges
 * - Stylized 0.5s dissolve lifecycle before returning defeated enemies to pool
 */
export class CombatSystem {
  public readonly enemies: EnemyRuntimeState[];
  public readonly projectiles: VoidProjectileState[];

  private readonly pendingStrikes: PendingPlayerStrike[];
  private readonly hitIndicesScratch: number[] = [];
  private readonly stepResultScratch: CombatStepResult = {
    simDt: 0,
    hitstopActive: false,
    activeEnemies: 0,
    defeatedEnemies: 0,
    activeTelegraphs: 0,
    inCombat: false,
  };

  private nextEnemyId = 1;
  private defeatedCount = 0;
  private lastDamageDealt = 0;
  private hitstopTimer = 0;
  private playerInvulnTimer = 0;
  private perfectDodgeCooldown = 0;
  private maxActiveEnemies: number;

  constructor(maxActiveEnemies = MAX_ACTIVE_ENEMIES) {
    this.maxActiveEnemies = Math.max(1, Math.min(MAX_ACTIVE_ENEMIES, maxActiveEnemies));
    this.enemies = Array.from({ length: this.maxActiveEnemies }, (_, i) => createEmptyEnemySlot(i));
    this.projectiles = Array.from({ length: MAX_VOID_PROJECTILES }, (_, i) =>
      createEmptyProjectileSlot(i)
    );
    this.pendingStrikes = Array.from({ length: 6 }, () => createEmptyPendingStrike());
  }

  public getActiveEnemyCount(): number {
    let count = 0;
    for (let i = 0; i < this.enemies.length; i++) {
      if (this.enemies[i].active) count++;
    }
    return count;
  }

  public getAliveEnemyCount(): number {
    let count = 0;
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (e.active && e.state !== 'dissolving' && e.state !== 'dead') count++;
    }
    return count;
  }

  public getDefeatedCount(): number {
    return this.defeatedCount;
  }

  public getLastDamageDealt(): number {
    return this.lastDamageDealt;
  }

  public getHitstopTimer(): number {
    return this.hitstopTimer;
  }

  public getPlayerInvulnTimer(): number {
    return this.playerInvulnTimer;
  }

  public getActiveTelegraphCount(): number {
    let count = 0;
    for (let i = 0; i < this.enemies.length; i++) {
      if (this.enemies[i].active && this.enemies[i].telegraphKind !== 'none') count++;
    }
    return count;
  }

  public spawnEnemy(
    archetype: EnemyArchetype,
    x: number,
    z: number,
    options?: {
      y?: number;
      yaw?: number;
      chunkKey?: string | null;
      initialCooldown?: number;
    }
  ): EnemyRuntimeState | null {
    let slot: EnemyRuntimeState | null = null;
    for (let i = 0; i < this.enemies.length; i++) {
      if (!this.enemies[i].active) {
        slot = this.enemies[i];
        break;
      }
    }
    if (!slot) return null;

    const spec = ENEMY_ARCHETYPE_SPECS[archetype];
    slot.id = this.nextEnemyId++;
    slot.active = true;
    slot.archetype = archetype;
    slot.chunkKey = options?.chunkKey ?? null;
    slot.x = x;
    slot.y = options?.y ?? 0;
    slot.z = z;
    slot.vx = 0;
    slot.vz = 0;
    slot.yaw = options?.yaw ?? 0;
    slot.hp = spec.maxHp;
    slot.maxHp = spec.maxHp;
    slot.state = 'idle';
    slot.stateTimer = 0;
    slot.stateDuration = 0;
    slot.attackCooldown = options?.initialCooldown ?? 0.55 + (slot.poolIndex % 3) * 0.25;
    slot.hitFlashTimer = 0;
    slot.staggerTimer = 0;
    slot.dissolveProgress = 0;
    slot.flankSign = slot.id % 2 === 0 ? 1 : -1;
    slot.homeX = x;
    slot.homeZ = z;
    slot.telegraphKind = 'none';
    slot.telegraphX = x;
    slot.telegraphZ = z;
    slot.telegraphYaw = slot.yaw;
    slot.telegraphRadius = spec.telegraphRadius;
    slot.telegraphLength = spec.lungeLength;
    slot.telegraphWidth = spec.lungeWidth;
    slot.telegraphProgress = 0;
    slot.telegraphColorHex = spec.telegraphColorHex;
    slot.attackResolved = false;
    slot.animPhase = slot.id * 1.37;
    slot.castBurstFlag = false;
    return slot;
  }

  /**
   * Summons a balanced 4-enemy tactical formation in front of the player:
   * 1 Iron Juggernaut + 1 Void Channeler + 2 Shadow Stalkers.
   */
  public spawnTestWave(
    centerX: number,
    centerZ: number,
    facingYaw: number,
    groundSampler: (x: number, z: number) => number = () => 0
  ): EnemyRuntimeState[] {
    // Clear previous arena wave enemies (non-chunk enemies) if pool is near capacity
    if (this.getActiveEnemyCount() > this.maxActiveEnemies - 4) {
      for (let i = 0; i < this.enemies.length; i++) {
        if (this.enemies[i].active && this.enemies[i].chunkKey === null) {
          this.deactivateEnemy(this.enemies[i]);
        }
      }
    }

    const fx = Math.sin(facingYaw);
    const fz = Math.cos(facingYaw);
    const rx = fz;
    const rz = -fx;

    const formation: ReadonlyArray<{
      archetype: EnemyArchetype;
      forward: number;
      right: number;
      cooldown: number;
    }> = [
      { archetype: 'iron_juggernaut', forward: 4.8, right: 0.7, cooldown: 0.25 },
      { archetype: 'void_channeler', forward: 6.2, right: -2.5, cooldown: 0.32 },
      { archetype: 'shadow_stalker', forward: 3.9, right: -2.8, cooldown: 0.42 },
      { archetype: 'shadow_stalker', forward: 4.0, right: 2.9, cooldown: 0.65 },
    ];

    const spawned: EnemyRuntimeState[] = [];
    for (let i = 0; i < formation.length; i++) {
      const f = formation[i];
      const wx = centerX + fx * f.forward + rx * f.right;
      const wz = centerZ + fz * f.forward + rz * f.right;
      const wy = groundSampler(wx, wz);
      const yawToPlayer = Math.atan2(centerX - wx, centerZ - wz);
      const enemy = this.spawnEnemy(f.archetype, wx, wz, {
        y: wy,
        yaw: yawToPlayer,
        chunkKey: null,
        initialCooldown: f.cooldown,
      });
      if (enemy) {
        enemy.state = 'approach';
        spawned.push(enemy);
      }
    }

    return spawned;
  }

  public despawnByChunk(chunkKey: string): void {
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (e.active && e.chunkKey === chunkKey) {
        this.deactivateEnemy(e);
      }
    }
  }

  public clearAll(): void {
    for (let i = 0; i < this.enemies.length; i++) {
      this.deactivateEnemy(this.enemies[i]);
    }
    for (let i = 0; i < this.projectiles.length; i++) {
      this.projectiles[i].active = false;
    }
    for (let i = 0; i < this.pendingStrikes.length; i++) {
      this.pendingStrikes[i].active = false;
    }
    this.hitstopTimer = 0;
  }

  /**
   * Queues or immediately evaluates a player sword slash or monumental ASCII spell cast.
   */
  public handlePlayerSpellCast(payload: SpellCastPayload, callbacks?: CombatCallbacks): number {
    if (payload.type === 'sword_slash') {
      return this.resolvePlayerStrike(payload, 1.0, false, callbacks);
    }

    if (payload.type === 'flame_curtain') {
      // Immediate front ignition + sweeping second wave at 0.22s
      const hitsNow = this.resolvePlayerStrike(payload, 0.7, false, callbacks);
      this.schedulePendingStrike(payload, 0.22, 0.55, true);
      return hitsNow;
    }

    if (payload.type === 'spirit_pillars') {
      // First pillar cascade hits at 0.18s, final slam at 0.44s
      this.schedulePendingStrike(payload, 0.18, 0.65, false);
      this.schedulePendingStrike(payload, 0.44, 0.55, true);
      return 0;
    }

    // rune_nova detonates at 0.35s matching AsciiSpellVfx convergence charge
    this.schedulePendingStrike(payload, 0.35, 1.0, false);
    return 0;
  }

  private schedulePendingStrike(
    payload: SpellCastPayload,
    delay: number,
    damageScale: number,
    isSecondPulse: boolean
  ): void {
    for (let i = 0; i < this.pendingStrikes.length; i++) {
      const slot = this.pendingStrikes[i];
      if (!slot.active) {
        slot.active = true;
        slot.delay = delay;
        slot.damageScale = damageScale;
        slot.isSecondPulse = isSecondPulse;
        slot.hitMask = 0;
        slot.payload.type = payload.type;
        slot.payload.origin.x = payload.origin.x;
        slot.payload.origin.y = payload.origin.y;
        slot.payload.origin.z = payload.origin.z;
        slot.payload.target.x = payload.target.x;
        slot.payload.target.y = payload.target.y;
        slot.payload.target.z = payload.target.z;
        slot.payload.direction.x = payload.direction.x;
        slot.payload.direction.z = payload.direction.z;
        slot.payload.radius = payload.radius;
        slot.payload.damage = payload.damage;
        slot.payload.knockback = payload.knockback;
        slot.payload.comboStep = payload.comboStep;
        return;
      }
    }
  }

  private resolvePlayerStrike(
    payload: SpellCastPayload,
    damageScale: number,
    isSecondPulse: boolean,
    callbacks?: CombatCallbacks
  ): number {
    const indices = evaluatePlayerAttackHitIndices(payload, this.enemies, this.hitIndicesScratch);
    if (indices.length === 0) return 0;

    const isHeavy =
      payload.type === 'rune_nova' ||
      payload.type === 'spirit_pillars' ||
      (payload.type === 'flame_curtain' && !isSecondPulse) ||
      (payload.type === 'sword_slash' && payload.comboStep === 3);

    let anyKilled = false;

    for (let k = 0; k < indices.length; k++) {
      const e = this.enemies[indices[k]];
      const spec = ENEMY_ARCHETYPE_SPECS[e.archetype];
      const dmg = Math.max(1, Math.round(payload.damage * damageScale));
      e.hp = Math.max(0, e.hp - dmg);
      this.lastDamageDealt = dmg;
      e.hitFlashTimer = ENEMY_HIT_FLASH_DURATION;

      // Directional knockback away from origin (or spell target center for pillars)
      const refX = payload.type === 'spirit_pillars' ? payload.target.x : payload.origin.x;
      const refZ = payload.type === 'spirit_pillars' ? payload.target.z : payload.origin.z;
      let kx = e.x - refX;
      let kz = e.z - refZ;
      const kLen = Math.hypot(kx, kz);
      if (kLen > 0.001) {
        kx /= kLen;
        kz /= kLen;
      } else {
        kx = payload.direction.x;
        kz = payload.direction.z;
      }
      const kbResist = 1.0 - spec.staggerResist * 0.65;
      const kbImpulse = Math.max(1.8, payload.knockback) * kbResist;
      e.vx += kx * kbImpulse;
      e.vz += kz * kbImpulse;

      const killed = e.hp <= 0;
      if (killed) {
        anyKilled = true;
        e.state = 'dissolving';
        e.stateTimer = 0;
        e.stateDuration = ENEMY_DISSOLVE_DURATION;
        e.dissolveProgress = 0;
        e.telegraphKind = 'none';
        e.telegraphProgress = 0;
        this.defeatedCount++;
        callbacks?.onEnemyKilled?.(e, this.defeatedCount);
        callbacks?.onFloatingText?.(e.x, e.y + spec.height + 0.35, e.z, `-${dmg} ✕`, 'kill');
      } else {
        // Stagger/interrupt non-juggernaut enemies or heavy blows
        const canInterrupt = isHeavy || spec.staggerResist < 0.4;
        if (canInterrupt && e.state !== 'stagger') {
          e.state = 'stagger';
          e.stateTimer = 0;
          e.stateDuration = isHeavy ? 0.34 : 0.22;
          e.staggerTimer = e.stateDuration;
          e.telegraphKind = 'none';
          e.telegraphProgress = 0;
        }
        const textKind: FloatingCombatTextKind =
          payload.type !== 'sword_slash' ? 'spell' : isHeavy ? 'heavy' : 'damage';
        callbacks?.onFloatingText?.(e.x, e.y + spec.height + 0.2, e.z, `-${dmg}`, textKind);
      }

      callbacks?.onEnemyHit?.({
        enemy: e,
        damage: dmg,
        killed,
        heavy: isHeavy,
        sourceType: payload.type,
        x: e.x,
        y: e.y + spec.height * 0.55,
        z: e.z,
      });
    }

    // Trigger crisp micro-hitstop on heavy strikes or kills (0.035s - 0.055s)
    if (anyKilled || isHeavy) {
      const hitstopDur = anyKilled ? 0.055 : 0.04;
      this.hitstopTimer = Math.max(this.hitstopTimer, hitstopDur);
      callbacks?.onHitstopTriggered?.(hitstopDur, anyKilled ? 0.16 : 0.11);
    }

    return indices.length;
  }

  /**
   * Advances hitstop, delayed spell strikes, enemy AI, ground telegraphs, and projectiles.
   */
  public step(
    dt: number,
    player: CombatPlayerContext,
    groundSampler: (x: number, z: number) => number = () => 0,
    callbacks?: CombatCallbacks
  ): Readonly<CombatStepResult> {
    const safeDt = Math.max(0, Math.min(dt, 0.05));
    const playerRadius = player.radius ?? 0.55;

    // Tick real-time invulnerability & hit-flash even during micro-hitstop
    if (this.playerInvulnTimer > 0) {
      this.playerInvulnTimer = Math.max(0, this.playerInvulnTimer - safeDt);
    }
    if (this.perfectDodgeCooldown > 0) {
      this.perfectDodgeCooldown = Math.max(0, this.perfectDodgeCooldown - safeDt);
    }
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (e.active && e.hitFlashTimer > 0) {
        e.hitFlashTimer = Math.max(0, e.hitFlashTimer - safeDt);
      }
    }

    let hitstopActive = false;
    let simDt = safeDt;
    if (this.hitstopTimer > 0) {
      this.hitstopTimer = Math.max(0, this.hitstopTimer - safeDt);
      hitstopActive = true;
      simDt = 0;
    }

    if (simDt > 0) {
      // 1. Step delayed player spell strikes
      for (let i = 0; i < this.pendingStrikes.length; i++) {
        const s = this.pendingStrikes[i];
        if (!s.active) continue;
        s.delay -= simDt;
        if (s.delay <= 0) {
          s.active = false;
          this.resolvePlayerStrike(s.payload, s.damageScale, s.isSecondPulse, callbacks);
        }
      }

      // 2. Count active telegraphs to pace crowd attacks cleanly (max 2 simultaneous telegraphs)
      let activeTelegraphSlots = this.getActiveTelegraphCount();

      // 3. Update each enemy archetype AI
      for (let i = 0; i < this.enemies.length; i++) {
        const e = this.enemies[i];
        if (!e.active) continue;
        activeTelegraphSlots = this.stepSingleEnemy(
          e,
          simDt,
          player,
          playerRadius,
          groundSampler,
          activeTelegraphSlots,
          callbacks
        );
      }

      // 4. Soft enemy-enemy separation so squads fan out cleanly instead of stacking
      for (let i = 0; i < this.enemies.length; i++) {
        const a = this.enemies[i];
        if (!a.active || a.state === 'dissolving' || a.state === 'dead') continue;
        const radA = ENEMY_ARCHETYPE_SPECS[a.archetype].radius;
        for (let j = i + 1; j < this.enemies.length; j++) {
          const b = this.enemies[j];
          if (!b.active || b.state === 'dissolving' || b.state === 'dead') continue;
          const radB = ENEMY_ARCHETYPE_SPECS[b.archetype].radius;
          const minSep = radA + radB + 0.35;
          const dx = b.x - a.x;
          const dz = b.z - a.z;
          const dSq = dx * dx + dz * dz;
          if (dSq > 1e-5 && dSq < minSep * minSep) {
            const d = Math.sqrt(dSq);
            const push = (minSep - d) * 0.45;
            const nx = dx / d;
            const nz = dz / d;
            a.x -= nx * push;
            a.z -= nz * push;
            b.x += nx * push;
            b.z += nz * push;
          }
        }
      }

      // 5. Update Void Channeler homing projectiles
      this.stepProjectiles(simDt, player, playerRadius, groundSampler, callbacks);
    }

    let activeEnemies = 0;
    let activeTelegraphs = 0;
    let inCombat = false;
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.active) continue;
      activeEnemies++;
      if (e.telegraphKind !== 'none') activeTelegraphs++;
      if (e.state !== 'idle' && e.state !== 'dissolving' && e.state !== 'dead') {
        inCombat = true;
      }
    }

    this.stepResultScratch.simDt = simDt;
    this.stepResultScratch.hitstopActive = hitstopActive;
    this.stepResultScratch.activeEnemies = activeEnemies;
    this.stepResultScratch.defeatedEnemies = this.defeatedCount;
    this.stepResultScratch.activeTelegraphs = activeTelegraphs;
    this.stepResultScratch.inCombat = inCombat;
    return this.stepResultScratch;
  }

  private stepSingleEnemy(
    e: EnemyRuntimeState,
    dt: number,
    player: CombatPlayerContext,
    playerRadius: number,
    groundSampler: (x: number, z: number) => number,
    activeTelegraphSlots: number,
    callbacks?: CombatCallbacks
  ): number {
    const spec = ENEMY_ARCHETYPE_SPECS[e.archetype];
    e.animPhase += dt * (e.archetype === 'shadow_stalker' ? 7.5 : 4.2);

    // Dissolving state (0.5s stylized ASCII glyph disintegration)
    if (e.state === 'dissolving') {
      e.stateTimer += dt;
      e.dissolveProgress = clamp(e.stateTimer / ENEMY_DISSOLVE_DURATION, 0, 1);
      // Apply knockback drift while dissolving
      const damp = Math.exp(-6.5 * dt);
      e.x += e.vx * dt;
      e.z += e.vz * dt;
      e.vx *= damp;
      e.vz *= damp;
      e.y = groundSampler(e.x, e.z);
      if (e.stateTimer >= ENEMY_DISSOLVE_DURATION) {
        this.deactivateEnemy(e);
      }
      return activeTelegraphSlots;
    }

    if (e.attackCooldown > 0) {
      e.attackCooldown = Math.max(0, e.attackCooldown - dt);
    }

    const toPlayerX = player.x - e.x;
    const toPlayerZ = player.z - e.z;
    const distToPlayer = Math.hypot(toPlayerX, toPlayerZ);
    const dirX = distToPlayer > 1e-4 ? toPlayerX / distToPlayer : Math.sin(e.yaw);
    const dirZ = distToPlayer > 1e-4 ? toPlayerZ / distToPlayer : Math.cos(e.yaw);
    const yawToPlayer = Math.atan2(dirX, dirZ);

    // Dampen knockback velocity cleanly
    const kbDamp = Math.exp(-8.5 * dt);
    e.vx *= kbDamp;
    e.vz *= kbDamp;

    // Stagger state
    if (e.state === 'stagger') {
      e.stateTimer += dt;
      e.staggerTimer = Math.max(0, e.stateDuration - e.stateTimer);
      e.x += e.vx * dt;
      e.z += e.vz * dt;
      e.y = groundSampler(e.x, e.z);
      if (e.stateTimer >= e.stateDuration) {
        e.state = 'approach';
        e.stateTimer = 0;
      }
      return activeTelegraphSlots;
    }

    // Telegraph state (locked ground shape filling from 0 -> 1)
    if (e.state === 'telegraph') {
      e.stateTimer += dt;
      e.telegraphProgress = clamp(e.stateTimer / Math.max(0.05, e.stateDuration), 0, 1);
      // Slight tracking only during first 25% of telegraph so Dash cleanly dodges!
      if (e.telegraphProgress < 0.25) {
        e.yaw = rotateTowardYaw(e.yaw, yawToPlayer, 4.5 * dt);
        if (e.archetype === 'shadow_stalker') {
          e.telegraphYaw = e.yaw;
        }
      }
      e.x += e.vx * dt * 0.4;
      e.z += e.vz * dt * 0.4;
      e.y = groundSampler(e.x, e.z);

      if (e.stateTimer >= e.stateDuration) {
        e.state = 'attack';
        e.stateTimer = 0;
        e.stateDuration = spec.attackDuration;
        e.attackResolved = false;
        this.executeEnemyAttack(e, player, playerRadius, groundSampler, callbacks);
      }
      return activeTelegraphSlots;
    }

    // Attack execution & lunge follow-through
    if (e.state === 'attack') {
      e.stateTimer += dt;
      if (e.archetype === 'shadow_stalker') {
        const lungeSpeed = spec.lungeLength / Math.max(0.12, spec.attackDuration);
        e.x += Math.sin(e.telegraphYaw) * lungeSpeed * dt;
        e.z += Math.cos(e.telegraphYaw) * lungeSpeed * dt;
      } else {
        e.x += e.vx * dt * 0.35;
        e.z += e.vz * dt * 0.35;
      }
      e.y = groundSampler(e.x, e.z);

      // Keep telegraph faintly visible during first half of attack impact flash
      if (e.stateTimer > e.stateDuration * 0.45 && e.telegraphKind !== 'none') {
        e.telegraphKind = 'none';
        e.telegraphProgress = 0;
        activeTelegraphSlots = Math.max(0, activeTelegraphSlots - 1);
      }

      if (e.stateTimer >= e.stateDuration) {
        e.state = 'recover';
        e.stateTimer = 0;
        e.stateDuration = spec.recoverDuration;
        e.telegraphKind = 'none';
        e.telegraphProgress = 0;
      }
      return activeTelegraphSlots;
    }

    // Recover window (vulnerable punishment window for player)
    if (e.state === 'recover') {
      e.stateTimer += dt;
      e.yaw = rotateTowardYaw(e.yaw, yawToPlayer, 2.2 * dt);
      e.x += e.vx * dt;
      e.z += e.vz * dt;
      e.y = groundSampler(e.x, e.z);
      if (e.stateTimer >= e.stateDuration) {
        e.state = 'approach';
        e.stateTimer = 0;
        e.attackCooldown = 0.35 + (e.poolIndex % 3) * 0.2;
      }
      return activeTelegraphSlots;
    }

    // Idle until player enters aggro range
    if (e.state === 'idle') {
      e.y = groundSampler(e.x, e.z);
      if (distToPlayer <= spec.aggroRange) {
        e.state = e.archetype === 'void_channeler' ? 'kite' : 'approach';
        e.stateTimer = 0;
      }
      return activeTelegraphSlots;
    }

    // Active combat locomotion per archetype
    let moveX = 0;
    let moveZ = 0;
    const canStartTelegraph = e.attackCooldown <= 0 && activeTelegraphSlots < 3;

    if (e.archetype === 'iron_juggernaut') {
      e.yaw = rotateTowardYaw(e.yaw, yawToPlayer, 3.6 * dt);
      if (distToPlayer <= spec.attackRange && canStartTelegraph) {
        this.beginEnemyTelegraph(e, player, yawToPlayer);
        return activeTelegraphSlots + 1;
      }
      if (distToPlayer > spec.radius + playerRadius + 0.65) {
        moveX = dirX * spec.moveSpeed;
        moveZ = dirZ * spec.moveSpeed;
      }
    } else if (e.archetype === 'void_channeler') {
      e.yaw = rotateTowardYaw(e.yaw, yawToPlayer, 5.2 * dt);
      if (distToPlayer <= spec.attackRange && canStartTelegraph) {
        this.beginEnemyTelegraph(e, player, yawToPlayer);
        return activeTelegraphSlots + 1;
      }
      // Kite logic: maintain 7-11m tactical distance while strafing gently
      const perpX = -dirZ * e.flankSign;
      const perpZ = dirX * e.flankSign;
      if (distToPlayer < spec.preferredMinRange) {
        e.state = 'kite';
        moveX = (-dirX * 0.85 + perpX * 0.45) * spec.moveSpeed;
        moveZ = (-dirZ * 0.85 + perpZ * 0.45) * spec.moveSpeed;
      } else if (distToPlayer > spec.preferredMaxRange) {
        e.state = 'approach';
        moveX = (dirX * 0.85 + perpX * 0.35) * spec.moveSpeed;
        moveZ = (dirZ * 0.85 + perpZ * 0.35) * spec.moveSpeed;
      } else {
        e.state = 'kite';
        moveX = perpX * spec.moveSpeed * 0.65;
        moveZ = perpZ * spec.moveSpeed * 0.65;
      }
    } else {
      // shadow_stalker: agile flanking & fast telegraphed lunge slashes
      e.yaw = rotateTowardYaw(e.yaw, yawToPlayer, 7.5 * dt);
      if (distToPlayer <= spec.attackRange && distToPlayer >= 1.5 && canStartTelegraph) {
        this.beginEnemyTelegraph(e, player, yawToPlayer);
        return activeTelegraphSlots + 1;
      }
      const perpX = -dirZ * e.flankSign;
      const perpZ = dirX * e.flankSign;
      if (distToPlayer > spec.preferredMaxRange) {
        e.state = 'approach';
        moveX = (dirX * 0.88 + perpX * 0.42) * spec.moveSpeed;
        moveZ = (dirZ * 0.88 + perpZ * 0.42) * spec.moveSpeed;
      } else {
        e.state = 'flank';
        const radial = distToPlayer < spec.preferredMinRange ? -0.45 : 0.2;
        moveX = (dirX * radial + perpX * 0.88) * spec.moveSpeed * 0.82;
        moveZ = (dirZ * radial + perpZ * 0.88) * spec.moveSpeed * 0.82;
      }
    }

    e.x += (moveX + e.vx) * dt;
    e.z += (moveZ + e.vz) * dt;
    e.y = groundSampler(e.x, e.z);
    return activeTelegraphSlots;
  }

  private beginEnemyTelegraph(
    e: EnemyRuntimeState,
    player: CombatPlayerContext,
    yawToPlayer: number
  ): void {
    const spec = ENEMY_ARCHETYPE_SPECS[e.archetype];
    e.state = 'telegraph';
    e.stateTimer = 0;
    e.stateDuration = spec.telegraphDuration;
    e.telegraphProgress = 0;
    e.telegraphColorHex = spec.telegraphColorHex;
    e.attackResolved = false;
    e.yaw = yawToPlayer;

    if (e.archetype === 'iron_juggernaut') {
      // Red-gold circular AoE slam centered slightly in front of the Juggernaut
      const fx = Math.sin(yawToPlayer);
      const fz = Math.cos(yawToPlayer);
      e.telegraphKind = 'circle';
      e.telegraphX = e.x + fx * 1.1;
      e.telegraphZ = e.z + fz * 1.1;
      e.telegraphRadius = spec.telegraphRadius;
      e.telegraphYaw = yawToPlayer;
    } else if (e.archetype === 'void_channeler') {
      // Violet rune circle projected under player's slightly predicted position
      e.telegraphKind = 'circle';
      e.telegraphX = player.x + clamp(player.vx * 0.25, -1.6, 1.6);
      e.telegraphZ = player.z + clamp(player.vz * 0.25, -1.6, 1.6);
      e.telegraphRadius = spec.telegraphRadius;
      e.telegraphYaw = yawToPlayer;
    } else {
      // Shadow Stalker short crisp dashed lunge line strip
      e.telegraphKind = 'line';
      e.telegraphX = e.x;
      e.telegraphZ = e.z;
      e.telegraphYaw = yawToPlayer;
      e.telegraphLength = spec.lungeLength;
      e.telegraphWidth = spec.lungeWidth;
    }
  }

  private executeEnemyAttack(
    e: EnemyRuntimeState,
    player: CombatPlayerContext,
    playerRadius: number,
    groundSampler: (x: number, z: number) => number,
    callbacks?: CombatCallbacks
  ): void {
    const spec = ENEMY_ARCHETYPE_SPECS[e.archetype];
    e.attackResolved = true;
    callbacks?.onEnemyAttackExecute?.(e);

    let hitsPlayer = false;
    if (e.archetype === 'iron_juggernaut') {
      hitsPlayer = isPointInCircle2D(
        player.x,
        player.z,
        e.telegraphX,
        e.telegraphZ,
        e.telegraphRadius,
        playerRadius
      );
    } else if (e.archetype === 'void_channeler') {
      hitsPlayer = isPointInCircle2D(
        player.x,
        player.z,
        e.telegraphX,
        e.telegraphZ,
        e.telegraphRadius,
        playerRadius
      );
      // Also fire a homing runic projectile toward the player!
      this.spawnVoidProjectile(e, player, groundSampler);
    } else {
      const fx = Math.sin(e.telegraphYaw);
      const fz = Math.cos(e.telegraphYaw);
      hitsPlayer = isPointInOrientedBox2D(
        player.x,
        player.z,
        e.telegraphX,
        e.telegraphZ,
        fx,
        fz,
        e.telegraphLength,
        e.telegraphWidth * 0.5,
        playerRadius
      );
    }

    if (hitsPlayer) {
      this.applyEnemyHitToPlayer(spec.damage, e.archetype, player, callbacks);
    }
  }

  private spawnVoidProjectile(
    owner: EnemyRuntimeState,
    player: CombatPlayerContext,
    groundSampler: (x: number, z: number) => number
  ): void {
    for (let i = 0; i < this.projectiles.length; i++) {
      const p = this.projectiles[i];
      if (p.active) continue;
      const dx = player.x - owner.x;
      const dz = player.z - owner.z;
      const len = Math.hypot(dx, dz) || 1;
      const speed = 9.0;
      p.active = true;
      p.ownerId = owner.id;
      p.x = owner.x + (dx / len) * 0.85;
      p.z = owner.z + (dz / len) * 0.85;
      p.y = groundSampler(p.x, p.z) + 1.35;
      p.vx = (dx / len) * speed;
      p.vz = (dz / len) * speed;
      p.speed = speed;
      p.damage = 14;
      p.radius = 0.46;
      p.life = 0;
      p.maxLife = 3.2;
      return;
    }
  }

  private stepProjectiles(
    dt: number,
    player: CombatPlayerContext,
    playerRadius: number,
    groundSampler: (x: number, z: number) => number,
    callbacks?: CombatCallbacks
  ): void {
    for (let i = 0; i < this.projectiles.length; i++) {
      const p = this.projectiles[i];
      if (!p.active) continue;
      p.life += dt;
      if (p.life >= p.maxLife) {
        p.active = false;
        continue;
      }

      // Gentle homing steering (easily dodgeable with Dash or side-strafe)
      const dx = player.x - p.x;
      const dz = player.z - p.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.2) {
        const desiredVx = (dx / dist) * p.speed;
        const desiredVz = (dz / dist) * p.speed;
        const turnAlpha = Math.min(1, 2.2 * dt);
        p.vx += (desiredVx - p.vx) * turnAlpha;
        p.vz += (desiredVz - p.vz) * turnAlpha;
        const curSpd = Math.hypot(p.vx, p.vz) || 1;
        p.vx = (p.vx / curSpd) * p.speed;
        p.vz = (p.vz / curSpd) * p.speed;
      }

      p.x += p.vx * dt;
      p.z += p.vz * dt;
      p.y = groundSampler(p.x, p.z) + 1.25;

      if (isPointInCircle2D(player.x, player.z, p.x, p.z, p.radius, playerRadius)) {
        this.applyEnemyHitToPlayer(p.damage, 'void_projectile', player, callbacks);
        p.active = false;
      }
    }
  }

  private applyEnemyHitToPlayer(
    damage: number,
    source: EnemyArchetype | 'void_projectile',
    player: CombatPlayerContext,
    callbacks?: CombatCallbacks
  ): void {
    const def = resolvePlayerDefense(player.isDashing, damage, this.playerInvulnTimer);

    if (def.perfectDodge) {
      if (this.perfectDodgeCooldown <= 0) {
        this.perfectDodgeCooldown = 0.45;
        callbacks?.onPlayerHit?.({
          damage: 0,
          source,
          perfectDodge: true,
          blocked: true,
          x: player.x,
          y: player.y + 1.5,
          z: player.z,
        });
        callbacks?.onFloatingText?.(
          player.x,
          player.y + 2.25,
          player.z,
          'ESQUIVA!',
          'dodge'
        );
      }
      return;
    }

    if (def.blocked || def.finalDamage <= 0) return;

    this.playerInvulnTimer = PLAYER_POST_HIT_INVULN_DURATION;
    callbacks?.onPlayerHit?.({
      damage: def.finalDamage,
      source,
      perfectDodge: false,
      blocked: false,
      x: player.x,
      y: player.y + 1.25,
      z: player.z,
    });
    callbacks?.onFloatingText?.(
      player.x,
      player.y + 2.15,
      player.z,
      `-${def.finalDamage}`,
      'player_hurt'
    );
  }

  private deactivateEnemy(e: EnemyRuntimeState): void {
    e.active = false;
    e.state = 'dead';
    e.hp = 0;
    e.telegraphKind = 'none';
    e.telegraphProgress = 0;
    e.hitFlashTimer = 0;
    e.dissolveProgress = 0;
    e.chunkKey = null;
  }
}
