import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CombatSystem,
  ENEMY_ARCHETYPE_SPECS,
  ENEMY_DISSOLVE_DURATION,
  ENEMY_HIT_FLASH_DURATION,
  MAX_ACTIVE_ENEMIES,
  evaluatePlayerAttackHitIndices,
  isPointInCircle2D,
  isPointInCone2D,
  isPointInOrientedBox2D,
  resolvePlayerDefense,
  type CombatCallbacks,
  type CombatPlayerContext,
  type EnemyHitEvent,
  type PlayerHitEvent,
} from './CombatSystem';
import { PlayerVitals } from '../gameplay/survival/PlayerVitals';
import type { FloatingCombatTextKind, SpellCastPayload } from '../core/EventBus';

function makePlayer(overrides: Partial<CombatPlayerContext> = {}): CombatPlayerContext {
  return {
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vz: 0,
    yaw: 0,
    isDashing: false,
    radius: 0.55,
    ...overrides,
  };
}

function makeSpellPayload(
  type: SpellCastPayload['type'],
  overrides: Partial<SpellCastPayload> = {}
): SpellCastPayload {
  return {
    type,
    origin: { x: 0, y: 0, z: 0 },
    target: { x: 0, y: 0, z: 6 },
    direction: { x: 0, z: 1 },
    radius: type === 'sword_slash' ? 2.8 : type === 'flame_curtain' ? 9.0 : type === 'spirit_pillars' ? 4.8 : 6.4,
    damage: type === 'sword_slash' ? 22 : type === 'flame_curtain' ? 32 : type === 'spirit_pillars' ? 36 : 48,
    knockback: type === 'sword_slash' ? 4.5 : 8.5,
    comboStep: type === 'sword_slash' ? 1 : undefined,
    ...overrides,
  };
}

describe('CombatSystem — Geometry & Defense Primitives', () => {
  it('evaluates 2D circle, forward cone, and oriented lunge box hit tests accurately', () => {
    assert.equal(isPointInCircle2D(2.0, 0, 0, 0, 2.0, 0.5), true);
    assert.equal(isPointInCircle2D(3.1, 0, 0, 0, 2.0, 0.5), false);

    // Forward cone along +Z
    assert.equal(isPointInCone2D(0.5, 2.2, 0, 0, 0, 1, 3.0, 0.5, 0.4), true);
    assert.equal(isPointInCone2D(0, -2.2, 0, 0, 0, 1, 3.0, 0.5, 0.4), false);

    // Oriented lunge strip along +X
    assert.equal(isPointInOrientedBox2D(3.5, 0.4, 0, 0, 1, 0, 4.9, 0.68, 0.45), true);
    assert.equal(isPointInOrientedBox2D(3.5, 2.2, 0, 0, 1, 0, 4.9, 0.68, 0.45), false);
    assert.equal(isPointInOrientedBox2D(-2.0, 0.0, 0, 0, 1, 0, 4.9, 0.68, 0.45), false);
  });

  it('resolvePlayerDefense grants i-frames & Perfect Dodge during Dash and post-hit invulnerability', () => {
    const dodged = resolvePlayerDefense(true, 24, 0);
    assert.deepEqual(dodged, { blocked: true, perfectDodge: true, finalDamage: 0 });

    const invuln = resolvePlayerDefense(false, 24, 0.25);
    assert.deepEqual(invuln, { blocked: true, perfectDodge: false, finalDamage: 0 });

    const directHit = resolvePlayerDefense(false, 24, 0);
    assert.deepEqual(directHit, { blocked: false, perfectDodge: false, finalDamage: 24 });
  });
});

describe('CombatSystem — Wave Spawning & Pool Integrity', () => {
  it('spawnTestWave summons 1 Iron Juggernaut, 1 Void Channeler, and 2 Shadow Stalkers in front of player', () => {
    const combat = new CombatSystem();
    const spawned = combat.spawnTestWave(10, -4, 0);

    assert.equal(spawned.length, 4);
    assert.equal(combat.getActiveEnemyCount(), 4);

    const counts: Record<string, number> = {};
    for (const enemy of spawned) {
      counts[enemy.archetype] = (counts[enemy.archetype] ?? 0) + 1;
      assert.ok(enemy.z > -4, 'Wave enemies should spawn ahead of facing yaw 0 (+Z)');
      assert.equal(enemy.hp, ENEMY_ARCHETYPE_SPECS[enemy.archetype].maxHp);
    }

    assert.equal(counts.iron_juggernaut, 1);
    assert.equal(counts.void_channeler, 1);
    assert.equal(counts.shadow_stalker, 2);
  });

  it('enforces MAX_ACTIVE_ENEMIES pool cap and supports chunk-scoped despawning', () => {
    const combat = new CombatSystem();
    for (let i = 0; i < MAX_ACTIVE_ENEMIES + 4; i++) {
      combat.spawnEnemy('shadow_stalker', i * 2, 5, {
        chunkKey: i < 3 ? 'chunk_1_2' : 'chunk_3_4',
      });
    }
    assert.equal(combat.getActiveEnemyCount(), MAX_ACTIVE_ENEMIES);

    combat.despawnByChunk('chunk_1_2');
    assert.equal(combat.getActiveEnemyCount(), MAX_ACTIVE_ENEMIES - 3);
  });
});

describe('CombatSystem — Sword Combo & Monumental ASCII Abilities ([Q]/[E]/[R])', () => {
  it('applies sword combo damage, directional knockback, hit-flash, stagger, and combo-3 micro-hitstop', () => {
    const combat = new CombatSystem();
    const stalker = combat.spawnEnemy('shadow_stalker', 0, 2.0, { initialCooldown: 5 });
    assert.ok(stalker);
    const initialHp = stalker.hp;

    const hits: EnemyHitEvent[] = [];
    let hitstopTriggered = false;
    const callbacks: CombatCallbacks = {
      onEnemyHit: (ev) => hits.push(ev),
      onHitstopTriggered: () => {
        hitstopTriggered = true;
      },
    };

    // Combo step 1: deals damage, triggers hit-flash & stagger, no heavy hitstop
    const hitCount1 = combat.handlePlayerSpellCast(
      makeSpellPayload('sword_slash', { comboStep: 1, damage: 20, knockback: 4.0 }),
      callbacks
    );
    assert.equal(hitCount1, 1);
    assert.equal(stalker.hp, initialHp - 20);
    assert.equal(stalker.hitFlashTimer, ENEMY_HIT_FLASH_DURATION);
    assert.equal(stalker.state, 'stagger');
    assert.ok(stalker.vz > 1.5, 'Enemy should receive forward knockback along +Z');
    assert.equal(hitstopTriggered, false);

    // Combo step 3 finisher: heavy strike triggers micro-hitstop (simDt === 0)
    const hitCount3 = combat.handlePlayerSpellCast(
      makeSpellPayload('sword_slash', { comboStep: 3, damage: 30, knockback: 7.0 }),
      callbacks
    );
    assert.equal(hitCount3, 1);
    assert.equal(hitstopTriggered, true);
    assert.ok(combat.getHitstopTimer() >= 0.035);

    const freezeStep = combat.step(0.016, makePlayer());
    assert.equal(freezeStep.hitstopActive, true);
    assert.equal(freezeStep.simDt, 0);
    assert.equal(hits.length, 2);
  });

  it('resolves [Q] Flame Curtain cone, [E] Spirit Pillars delayed target circle, and [R] Rune Nova radial blast', () => {
    const combat = new CombatSystem();
    const front = combat.spawnEnemy('iron_juggernaut', 0, 6.0, { initialCooldown: 10 });
    const side = combat.spawnEnemy('void_channeler', -9.0, 0.0, { initialCooldown: 10 });
    const near = combat.spawnEnemy('shadow_stalker', 4.0, 0.0, { initialCooldown: 10 });
    assert.ok(front && side && near);

    // Verify evaluatePlayerAttackHitIndices excludes enemies outside Flame Curtain cone
    const scratch: number[] = [];
    evaluatePlayerAttackHitIndices(makeSpellPayload('flame_curtain'), combat.enemies, scratch);
    assert.deepEqual(scratch, [front.poolIndex]);

    // Cast [Q] Flame Curtain: hits front enemy immediately and again at 0.22s
    const jugHpStart = front.hp;
    const immediateHits = combat.handlePlayerSpellCast(
      makeSpellPayload('flame_curtain', { damage: 30 })
    );
    assert.equal(immediateHits, 1);
    const hpAfterPulse1 = front.hp;
    assert.ok(hpAfterPulse1 < jugHpStart);

    // Step 0.30s in small frames to clear hitstop + trigger 0.22s second pulse
    for (let i = 0; i < 20; i++) {
      combat.step(0.02, makePlayer());
    }
    assert.ok(front.hp < hpAfterPulse1, 'Flame Curtain second pulse at 0.22s should deal follow-up damage');

    // Cast [E] Spirit Pillars centered directly on side Void Channeler (-9, 0)
    const channelerHpStart = side.hp;
    combat.handlePlayerSpellCast(
      makeSpellPayload('spirit_pillars', {
        target: { x: side.x, y: 0, z: side.z },
        radius: 4.8,
        damage: 28,
      })
    );
    // Immediate HP unchanged until 0.18s cascade lands
    assert.equal(side.hp, channelerHpStart);
    for (let i = 0; i < 30; i++) {
      combat.step(0.02, makePlayer());
    }
    assert.ok(side.hp < channelerHpStart, 'Spirit Pillars should strike enemies inside target circle');

    // Cast [R] Rune Nova centered at player origin (0, 0), radius 6.4 -> hits near Shadow Stalker
    const stalkerHpStart = near.hp;
    combat.handlePlayerSpellCast(
      makeSpellPayload('rune_nova', {
        origin: { x: 0, y: 0, z: 0 },
        radius: 6.4,
        damage: 42,
      })
    );
    assert.equal(near.hp, stalkerHpStart);
    for (let i = 0; i < 25; i++) {
      combat.step(0.02, makePlayer());
    }
    assert.ok(near.hp < stalkerHpStart, 'Rune Nova should detonate at 0.35s and damage nearby enemies');
  });
});

describe('CombatSystem — 3 Archetype AI Telegraphs, Dash i-Frames & Dissolve', () => {
  it('Iron Juggernaut approaches, raises a 0.75s circle telegraph, slams player, and enters recover', () => {
    const combat = new CombatSystem();
    const jug = combat.spawnEnemy('iron_juggernaut', 0, 3.0, { initialCooldown: 0 });
    assert.ok(jug);
    jug.state = 'approach';

    const playerHits: PlayerHitEvent[] = [];
    const callbacks: CombatCallbacks = {
      onPlayerHit: (ev) => playerHits.push(ev),
    };

    // First step transitions Juggernaut into circle telegraph
    combat.step(0.016, makePlayer(), () => 0, callbacks);
    assert.equal(jug.state, 'telegraph');
    assert.equal(jug.telegraphKind, 'circle');
    assert.equal(combat.getActiveTelegraphCount(), 1);

    // Step across full 0.75s telegraph duration -> slam executes & deals 24 damage
    for (let i = 0; i < 20; i++) {
      combat.step(0.04, makePlayer(), () => 0, callbacks);
    }
    assert.equal(playerHits.length, 1);
    assert.equal(playerHits[0].source, 'iron_juggernaut');
    assert.equal(playerHits[0].damage, ENEMY_ARCHETYPE_SPECS.iron_juggernaut.damage);
    assert.equal(playerHits[0].perfectDodge, false);

    // Finish 0.34s attack follow-through -> enters recover window
    for (let i = 0; i < 12; i++) {
      combat.step(0.04, makePlayer(), () => 0, callbacks);
    }
    assert.equal(jug.state, 'recover');
  });

  it('Void Channeler projects a violet circle telegraph under the player and fires a homing projectile', () => {
    const combat = new CombatSystem();
    const chan = combat.spawnEnemy('void_channeler', 0, 9.0, { initialCooldown: 0 });
    assert.ok(chan);
    chan.state = 'kite';

    // Begin telegraph
    combat.step(0.016, makePlayer());
    assert.equal(chan.state, 'telegraph');
    assert.equal(chan.telegraphKind, 'circle');
    assert.ok(Math.hypot(chan.telegraphX, chan.telegraphZ) < 0.2, 'Rune circle should target player position');

    // Step past 0.85s telegraph -> executes burst & spawns homing projectile
    for (let i = 0; i < 24; i++) {
      combat.step(0.04, makePlayer({ x: 5, z: 0 }));
    }
    const activeProjectiles = combat.projectiles.filter((p) => p.active);
    assert.equal(activeProjectiles.length, 1, 'Void Channeler should spawn a homing projectile on cast');
    assert.equal(activeProjectiles[0].ownerId, chan.id);
  });

  it('Shadow Stalker telegraphs a cyan dashed lunge strip and lunges forward across it', () => {
    const combat = new CombatSystem();
    const stalker = combat.spawnEnemy('shadow_stalker', 0, 3.6, { initialCooldown: 0 });
    assert.ok(stalker);
    stalker.state = 'approach';

    combat.step(0.016, makePlayer());
    assert.equal(stalker.state, 'telegraph');
    assert.equal(stalker.telegraphKind, 'line');
    const startZ = stalker.z;

    const playerHits: PlayerHitEvent[] = [];
    for (let i = 0; i < 18; i++) {
      combat.step(0.04, makePlayer(), () => 0, {
        onPlayerHit: (ev) => playerHits.push(ev),
      });
    }

    assert.ok(stalker.z < startZ - 2.0, 'Shadow Stalker should physically lunge toward player along telegraphYaw');
    assert.equal(playerHits.length, 1);
    assert.equal(playerHits[0].source, 'shadow_stalker');
    assert.equal(playerHits[0].damage, ENEMY_ARCHETYPE_SPECS.shadow_stalker.damage);
  });

  it('Dash i-frames negate enemy attacks, trigger ESQUIVA! Perfect Dodge, and PlayerVitals tracks real damage', () => {
    const combat = new CombatSystem();
    const vitals = new PlayerVitals({ initialHealth: 100, initialStamina: 60 });
    const jug = combat.spawnEnemy('iron_juggernaut', 0, 2.8, { initialCooldown: 0 });
    assert.ok(jug);
    jug.state = 'approach';

    const playerHits: PlayerHitEvent[] = [];
    const floatingTexts: Array<{ text: string; kind: FloatingCombatTextKind }> = [];
    const callbacks: CombatCallbacks = {
      onPlayerHit: (ev) => {
        playerHits.push(ev);
        if (ev.perfectDodge) {
          vitals.restoreStamina(24);
        } else if (!ev.blocked && ev.damage > 0) {
          vitals.takeDamage(ev.damage);
        }
      },
      onFloatingText: (_x, _y, _z, text, kind) => {
        floatingTexts.push({ text, kind });
      },
    };

    // Player dashes right through the Juggernaut slam
    for (let i = 0; i < 22; i++) {
      combat.step(0.04, makePlayer({ isDashing: true }), () => 0, callbacks);
    }

    assert.equal(playerHits.length, 1);
    assert.equal(playerHits[0].perfectDodge, true);
    assert.equal(playerHits[0].damage, 0);
    assert.equal(vitals.getHealth(), 100);
    assert.equal(vitals.getStamina(), 84);
    assert.ok(floatingTexts.some((ft) => ft.text === 'ESQUIVA!' && ft.kind === 'dodge'));

    // Now test taking real un-dodged damage via PlayerVitals
    const dealt = vitals.takeDamage(24);
    assert.equal(dealt, 24);
    assert.equal(vitals.getHealth(), 76);
  });

  it('transitions defeated enemies through a 0.5s ASCII dissolve before recycling the pool slot', () => {
    const combat = new CombatSystem();
    const stalker = combat.spawnEnemy('shadow_stalker', 0, 2.0, { initialCooldown: 10 });
    assert.ok(stalker);

    let killedCallbackCount = 0;
    combat.handlePlayerSpellCast(
      makeSpellPayload('sword_slash', { comboStep: 3, damage: 95, knockback: 6 }),
      {
        onEnemyKilled: () => {
          killedCallbackCount++;
        },
      }
    );

    assert.equal(killedCallbackCount, 1);
    assert.equal(combat.getDefeatedCount(), 1);
    assert.equal(stalker.state, 'dissolving');
    assert.equal(stalker.active, true);
    assert.equal(combat.getAliveEnemyCount(), 0);
    assert.equal(combat.getActiveEnemyCount(), 1);

    // Clear 0.055s kill hitstop, then advance ~halfway through 0.5s dissolve
    for (let i = 0; i < 8; i++) {
      combat.step(0.04, makePlayer());
    }
    assert.equal(stalker.state, 'dissolving');
    assert.ok(stalker.dissolveProgress > 0.3 && stalker.dissolveProgress < 0.95);

    // Advance past full ENEMY_DISSOLVE_DURATION -> enemy deactivates and slot returns to pool
    const remainingSteps = Math.ceil((ENEMY_DISSOLVE_DURATION + 0.2) / 0.04);
    for (let i = 0; i < remainingSteps; i++) {
      combat.step(0.04, makePlayer());
    }
    assert.equal(stalker.active, false);
    assert.equal(stalker.state, 'dead');
    assert.equal(combat.getActiveEnemyCount(), 0);
  });
});
