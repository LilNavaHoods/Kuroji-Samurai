import test from 'node:test';
import assert from 'node:assert/strict';
import { EventBus, KurojiEventMap, SpellCastPayload } from '../core/EventBus';
import { InputManager } from '../engine/InputManager';
import {
  SPELL_DEFINITIONS,
  SURFACE_SPELL_RAMP,
  computeChromaticPulseEnvelope,
  computeClampedSpellTarget,
  createInitialSpellCooldowns,
  stepSpellCooldowns,
  triggerSpellCooldown,
} from './asciiMath';

test('SURFACE_SPELL_RAMP has 16 crisp glyphs covering flame, rune dome, pillars, and sparks', () => {
  assert.equal(SURFACE_SPELL_RAMP.length, 16);
  const required = [' ', '-', '=', '/', '\\', '|', 'I', '[', ']', '0', '8', '#', '%', '@', '*', '+'];
  for (const ch of required) {
    assert.ok(SURFACE_SPELL_RAMP.includes(ch), `Missing required spell glyph "${ch}"`);
  }
});

test('Spell cooldowns initialize ready, gate repeated casts, and recover cleanly over time', () => {
  const cds = createInitialSpellCooldowns();
  assert.equal(cds.flameCurtain.ready, true);
  assert.equal(cds.spiritPillars.ready, true);
  assert.equal(cds.runeNova.ready, true);

  // First trigger succeeds; immediate second trigger is gated by cooldown
  assert.equal(triggerSpellCooldown(cds, 'flameCurtain'), true);
  assert.equal(cds.flameCurtain.ready, false);
  assert.equal(cds.flameCurtain.remaining, SPELL_DEFINITIONS.flameCurtain.cooldown);
  assert.equal(triggerSpellCooldown(cds, 'flameCurtain'), false);

  // Other spells remain independent and ready
  assert.equal(triggerSpellCooldown(cds, 'spiritPillars'), true);
  assert.equal(cds.spiritPillars.ready, false);
  assert.equal(cds.runeNova.ready, true);

  // Step 2.0s in 0.1s frame increments (stepSpellCooldowns clamps dt <= 0.1s)
  for (let i = 0; i < 20; i++) stepSpellCooldowns(cds, 0.1);
  assert.equal(cds.flameCurtain.ready, false);
  assert.ok(Math.abs(cds.flameCurtain.remaining - (SPELL_DEFINITIONS.flameCurtain.cooldown - 2.0)) < 1e-4);

  // Step another 1.6s: flameCurtain (3.5s) is ready while spiritPillars (4.5s) still cools down
  for (let i = 0; i < 16; i++) stepSpellCooldowns(cds, 0.1);
  assert.equal(cds.flameCurtain.ready, true);
  assert.equal(cds.flameCurtain.remaining, 0);
  assert.equal(cds.spiritPillars.ready, false);

  // Step another 1.0s: spiritPillars finishes recovering
  for (let i = 0; i < 10; i++) stepSpellCooldowns(cds, 0.1);
  assert.equal(cds.spiritPillars.ready, true);
  assert.equal(cds.spiritPillars.remaining, 0);
});

test('computeClampedSpellTarget clamps distant cursor targets to maxRange and falls back forward when no cursor', () => {
  // Fallback forward along yaw = 0 (+Z)
  const fallback = computeClampedSpellTarget(10, 5, 0, undefined, undefined, 13.5, 5.2);
  assert.ok(Math.abs(fallback.x - 10) < 1e-6);
  assert.ok(Math.abs(fallback.z - 10.2) < 1e-6);

  // Within range cursor is preserved verbatim
  const inside = computeClampedSpellTarget(0, 0, 0, 3, 4, 13.5, 5.2);
  assert.ok(Math.abs(inside.x - 3) < 1e-6);
  assert.ok(Math.abs(inside.z - 4) < 1e-6);

  // Beyond maxRange cursor is clamped onto radius maxRange along cursor direction
  const clamped = computeClampedSpellTarget(0, 0, 0, 30, 40, 10.0, 5.2);
  assert.ok(Math.abs(clamped.x - 6.0) < 1e-5);
  assert.ok(Math.abs(clamped.z - 8.0) < 1e-5);
});

test('computeChromaticPulseEnvelope peaks cleanly after attack and decays to 0 by duration', () => {
  assert.equal(computeChromaticPulseEnvelope(-0.1, 0.34), 0);
  assert.equal(computeChromaticPulseEnvelope(0, 0.34), 0);
  const peak = computeChromaticPulseEnvelope(0.05, 0.34);
  assert.ok(peak > 0.5 && peak <= 1.0, `Expected normalized peak in (0.5, 1.0], got ${peak}`);
  const mid = computeChromaticPulseEnvelope(0.18, 0.34);
  assert.ok(mid > 0 && mid < peak);
  assert.equal(computeChromaticPulseEnvelope(0.35, 0.34), 0);
});

test('InputManager routes Q/E/R to distinct spell actions without colliding with camera turn', () => {
  const input = new InputManager();
  input.handleKeyDown({ code: 'KeyQ' });
  input.handleKeyDown({ code: 'KeyE' });
  input.handleKeyDown({ code: 'KeyR' });

  assert.equal(input.wasActionJustPressed('spellFlame'), true);
  assert.equal(input.wasActionJustPressed('spellPillars'), true);
  assert.equal(input.wasActionJustPressed('spellNova'), true);
  assert.equal(input.getCameraTurnAxis(), 0);
});

test('EventBus delivers spatial combat:spellCast payloads for all 4 Module 2 abilities', () => {
  const bus = new EventBus<KurojiEventMap>();
  const received: SpellCastPayload[] = [];
  bus.on('combat:spellCast', (p) => received.push(p));

  const sampleTypes: Array<SpellCastPayload['type']> = [
    'sword_slash',
    'flame_curtain',
    'spirit_pillars',
    'rune_nova',
  ];

  for (const type of sampleTypes) {
    bus.emit('combat:spellCast', {
      type,
      origin: { x: 1, y: 0, z: 2 },
      target: { x: 5, y: 0, z: 6 },
      direction: { x: 0.707, z: 0.707 },
      radius: 4.5,
      damage: 42,
      knockback: 8.5,
      comboStep: type === 'sword_slash' ? 3 : undefined,
    });
  }

  assert.equal(received.length, 4);
  assert.deepEqual(
    received.map((r) => r.type),
    sampleTypes
  );
  assert.equal(received[0].comboStep, 3);
  assert.equal(received[3].damage, 42);
});
