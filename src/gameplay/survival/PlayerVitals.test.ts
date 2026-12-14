import test from 'node:test';
import assert from 'node:assert/strict';
import { clampVital, PlayerVitals } from './PlayerVitals';

test('clampVital strictly constrains values into [0, 100]', () => {
  assert.equal(clampVital(-25), 0);
  assert.equal(clampVital(140), 100);
  assert.equal(clampVital(42.5), 42.5);
  assert.equal(clampVital(Number.NaN), 0);
});

test('PlayerVitals drains hunger progressively and drains stamina while sprinting', () => {
  const vitals = new PlayerVitals({
    initialHealth: 100,
    initialHunger: 100,
    initialStamina: 100,
    initialEnergy: 80,
    hungerDecayPerSecond: 1.0,
    staminaRunDrainPerSecond: 20.0,
    staminaRecoveryPerSecond: 15.0,
    staminaRecoveryDelay: 0.2,
  });

  vitals.update(1.0, { isSprinting: true });
  assert.ok(vitals.getHunger() < 99);
  assert.ok(vitals.getStamina() <= 80.01);

  // Resting past recovery delay restores stamina smoothly
  vitals.update(0.25, { isSprinting: false });
  const afterDelay = vitals.getStamina();
  vitals.update(1.0, { isSprinting: false });
  assert.ok(vitals.getStamina() > afterDelay);
  assert.ok(vitals.getStamina() <= 100);
});

test('PlayerVitals drains health during critical starvation and flags CRITICAL danger', () => {
  const vitals = new PlayerVitals({
    initialHealth: 50,
    initialHunger: 0,
    starvationHealthDrainPerSecond: 5.0,
  });

  vitals.update(1.0, { isSprinting: false });
  assert.equal(vitals.getHunger(), 0);
  assert.equal(vitals.getHealth(), 45);
  assert.equal(vitals.getDangerLevel(), 'CRITICAL');

  // Cannot drop below 0 even after prolonged starvation
  for (let i = 0; i < 20; i++) {
    vitals.update(1.0, { isSprinting: false });
  }
  assert.equal(vitals.getHealth(), 0);
  assert.equal(vitals.isAlive(), false);
});

test('PlayerVitals enforces energy consumption and upper/lower setter bounds', () => {
  const vitals = new PlayerVitals({ initialEnergy: 30 });
  assert.equal(vitals.consumeEnergy(40), false);
  assert.equal(vitals.getEnergy(), 30);
  assert.equal(vitals.consumeEnergy(20), true);
  assert.equal(vitals.getEnergy(), 10);

  vitals.setHealth(999);
  vitals.setHunger(-50);
  vitals.setStamina(120);
  vitals.setEnergy(-1);
  assert.equal(vitals.getHealth(), 100);
  assert.equal(vitals.getHunger(), 0);
  assert.equal(vitals.getStamina(), 100);
  assert.equal(vitals.getEnergy(), 0);
});
