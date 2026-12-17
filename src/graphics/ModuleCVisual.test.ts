import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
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

test('GAME_CONFIG.camera uses ARPG telephoto isometric framing with 16m-44m zoom and 0.64-0.86 dynamic pitch', () => {
  assert.equal(GAME_CONFIG.defaultScene, 'openworld');
  assert.equal(GAME_CONFIG.camera.isometricLocked, true);
  assert.equal(GAME_CONFIG.camera.distance, 28.0);
  assert.equal(GAME_CONFIG.camera.minDistance, 16.0);
  assert.equal(GAME_CONFIG.camera.maxDistance, 44.0);
  assert.equal(GAME_CONFIG.camera.minPitch, 0.64);
  assert.equal(GAME_CONFIG.camera.maxPitch, 0.86);
  assert.equal(GAME_CONFIG.camera.fixedPitch, 0.78);
  assert.equal(GAME_CONFIG.camera.baseFov, 27);
});

test('Module 02 Tilt-Shift DoF, underlayCap lift, Bayer 4x4 micro-dither, and micro-ASCII scale are configured', () => {
  const graphicsDir = path.resolve(process.cwd(), 'src/graphics');
  const rendererSrc = fs.readFileSync(path.join(graphicsDir, 'Renderer.ts'), 'utf8');
  const fragSrc = fs.readFileSync(path.join(graphicsDir, 'shaders/asciiSurface.frag.glsl'), 'utf8');
  const matSrc = fs.readFileSync(path.join(graphicsDir, 'AsciiSurfaceMaterial.ts'), 'utf8');

  // Renderer Tilt-Shift DoF uniforms, default config & 4-tap blur
  assert.ok(rendererSrc.includes('dofStrength: 0.34'));
  assert.ok(rendererSrc.includes('uDofFocusY: { value: 0.48 }'));
  assert.ok(rendererSrc.includes('uDofBandWidth: { value: 0.24 }'));
  assert.ok(rendererSrc.includes('uResolution: { value: new THREE.Vector2(1, 1) }'));
  assert.ok(rendererSrc.includes('float coc = smoothstep(0.0, 0.34, focusDist) * uDofStrength;'));

  // Surface ASCII shader underlayCap, solidFillWeight, terrainBreakup & Bayer micro-dither
  assert.ok(fragSrc.includes('float solidFillWeight = effZoneId > 0.5 ? 0.18 : 0.14;'));
  assert.ok(fragSrc.includes('float underlayCap = effZoneId > 0.5 ? 0.36 : 0.24;'));
  assert.ok(fragSrc.includes('uLumScale < 0.42'));
  assert.ok(fragSrc.includes('calibratedLuma = clamp(calibratedLuma + (bayer4x4(cellId) - 0.5) * 0.12, 0.0, 1.0);'));

  // Fine Micro-ASCII presets
  assert.ok(matSrc.includes('triplanarScale: 9.5'));
  assert.ok(matSrc.includes('triplanarScale: 10.5'));
  assert.ok(matSrc.includes('triplanarScale: 10.0'));
  assert.ok(matSrc.includes('baseColor: 0x4c6858'));
  assert.ok(matSrc.includes('underlayColor: 0x0b1612'));
});
