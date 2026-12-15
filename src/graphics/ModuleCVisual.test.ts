import test from 'node:test';
import assert from 'node:assert/strict';
import { GAME_CONFIG } from '../core/GameConfig';
import {
  stepWeaponCombatStance,
  WEAPON_COMBAT_HOLD_SECONDS,
} from '../gameplay/player/PlayerStateMachine';
import { DEFAULT_BLOOM_CONFIG, wrapToroidalCoord } from './asciiMath';

test('DEFAULT_BLOOM_CONFIG stays within calibrated selective-bloom bounds (zero hat blowout)', () => {
  assert.ok(
    DEFAULT_BLOOM_CONFIG.threshold >= 0.92 && DEFAULT_BLOOM_CONFIG.threshold <= 1.05,
    `threshold ${DEFAULT_BLOOM_CONFIG.threshold} out of [0.92, 1.05]`
  );
  assert.ok(
    DEFAULT_BLOOM_CONFIG.strength >= 0.28 && DEFAULT_BLOOM_CONFIG.strength <= 0.42,
    `strength ${DEFAULT_BLOOM_CONFIG.strength} out of [0.28, 0.42]`
  );
  assert.ok(
    DEFAULT_BLOOM_CONFIG.radius >= 0.35 && DEFAULT_BLOOM_CONFIG.radius <= 0.5,
    `radius ${DEFAULT_BLOOM_CONFIG.radius} out of [0.35, 0.50]`
  );
});

test('stepWeaponCombatStance keeps katana sheathed during casual movement and auto-sheathes after 2.5s', () => {
  assert.equal(WEAPON_COMBAT_HOLD_SECONDS, 2.5);

  // Casual idle/walk/run keeps ignite strictly 0
  let state = stepWeaponCombatStance(0, 0, false, 0.016);
  assert.equal(state.timer, 0);
  assert.equal(state.ignite, 0);

  // Entering combat stance ignites rapidly
  for (let i = 0; i < 12; i++) {
    state = stepWeaponCombatStance(state.timer, state.ignite, true, 0.016);
  }
  assert.ok(state.ignite > 0.85, `expected ignited blade > 0.85, got ${state.ignite}`);
  assert.equal(state.timer, WEAPON_COMBAT_HOLD_SECONDS);

  // Remains lit during the 2.5s post-attack hold window
  for (let i = 0; i < 120; i++) {
    state = stepWeaponCombatStance(state.timer, state.ignite, false, 0.016);
  }
  assert.ok(state.timer > 0.5, 'still inside hold window at ~1.92s');
  assert.ok(state.ignite > 0.9, 'blade remains lit during hold window');

  // After 2.5s hold expires + smooth fadeout, returns cleanly to 0
  for (let i = 0; i < 160; i++) {
    state = stepWeaponCombatStance(state.timer, state.ignite, false, 0.016);
  }
  assert.equal(state.timer, 0);
  assert.equal(state.ignite, 0);
});

test('wrapToroidalCoord maps every slot bijectively inside centered window across positive and negative coordinates', () => {
  const span = 40;
  for (const center of [0, 17, -23, 1024, -513]) {
    const seen = new Set<number>();
    const minExpected = center - Math.floor(span / 2);
    const maxExpected = minExpected + span - 1;
    for (let slot = 0; slot < span; slot++) {
      const worldCell = wrapToroidalCoord(slot, center, span);
      assert.ok(
        worldCell >= minExpected && worldCell <= maxExpected,
        `worldCell ${worldCell} outside [${minExpected}, ${maxExpected}]`
      );
      seen.add(worldCell);
    }
    assert.equal(seen.size, span, `expected ${span} unique wrapped cells around ${center}`);
  }
});

test('GAME_CONFIG.camera uses locked isometric framing with bounded zoom range', () => {
  assert.equal(GAME_CONFIG.camera.isometricLocked, true);
  assert.ok(GAME_CONFIG.camera.distance >= 12.5 && GAME_CONFIG.camera.distance <= 17.5);
  assert.ok(GAME_CONFIG.camera.minDistance >= 8.0 && GAME_CONFIG.camera.minDistance <= 11.0);
  assert.ok(GAME_CONFIG.camera.maxDistance >= 20.0);
  assert.ok((GAME_CONFIG.camera.baseFov ?? 48) <= 30);
});
