import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { GAME_CONFIG } from '../core/GameConfig';
import {
  stepWeaponCombatStance,
  WEAPON_COMBAT_HOLD_SECONDS,
} from '../gameplay/player/PlayerStateMachine';
import * as THREE from 'three';
import { DEFAULT_BLOOM_CONFIG, wrapToroidalCoord } from './asciiMath';
import { FakeShadowMap } from './FakeShadowMap';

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

test('GAME_CONFIG.camera uses ARPG telephoto isometric framing with 16m-44m zoom and 0.66-0.785 dynamic pitch', () => {
  assert.equal(GAME_CONFIG.defaultScene, 'openworld');
  assert.equal(GAME_CONFIG.camera.isometricLocked, true);
  assert.equal(GAME_CONFIG.camera.distance, 28.0);
  assert.equal(GAME_CONFIG.camera.minDistance, 16.0);
  assert.equal(GAME_CONFIG.camera.maxDistance, 44.0);
  assert.equal(GAME_CONFIG.camera.minPitch, 0.66);
  assert.equal(GAME_CONFIG.camera.maxPitch, 0.785);
  assert.equal(GAME_CONFIG.camera.fixedPitch, 0.74);
  assert.equal(GAME_CONFIG.camera.baseFov, 34);
});

test('Module 02 crisp DoF-free ASCII output, single centered Bayer 4x4, nocturnal shadow floor, and WebGL2 pipeline invariants', () => {
  const graphicsDir = path.resolve(process.cwd(), 'src/graphics');
  const rendererSrc = fs.readFileSync(path.join(graphicsDir, 'Renderer.ts'), 'utf8');
  const postSrc = fs.readFileSync(path.join(graphicsDir, 'AsciiPostProcess.ts'), 'utf8');
  const fragSrc = fs.readFileSync(path.join(graphicsDir, 'shaders/asciiSurface.frag.glsl'), 'utf8');
  const vertSrc = fs.readFileSync(path.join(graphicsDir, 'shaders/asciiSurface.vert.glsl'), 'utf8');
  const matSrc = fs.readFileSync(path.join(graphicsDir, 'AsciiSurfaceMaterial.ts'), 'utf8');

  // Renderer single-owner final grade defaults, C1 shoulder, outer-only vignette & crisp DoF-free output
  assert.ok(rendererSrc.includes('vignetteIntensity: 0.14'));
  assert.ok(rendererSrc.includes('grainIntensity: 0.016'));
  assert.ok(rendererSrc.includes('exposure: 1.10'));
  assert.ok(rendererSrc.includes('dofStrength: 0.0'));
  assert.ok(rendererSrc.includes('float knee = 0.82;'));
  assert.ok(rendererSrc.includes('float vig = smoothstep(0.54, 1.04, dist) * uVignetteIntensity;'));
  assert.ok(rendererSrc.includes('srgb = mix(srgb, voidBg, clamp(vig, 0.0, 0.58));'));
  assert.ok(rendererSrc.includes('uDofFocusY: { value: 0.48 }'));
  assert.ok(rendererSrc.includes('uDofBandWidth: { value: 0.24 }'));
  assert.ok(rendererSrc.includes('uResolution: { value: new THREE.Vector2(1, 1) }'));
  assert.ok(rendererSrc.includes('float coc = smoothstep(0.0, 0.34, focusDist) * uDofStrength;'));

  // Renderer WebGL2 MSAA safety and decoupled updateFinalGradeConfig (no circular updateCalibration call)
  assert.ok(rendererSrc.includes('gl2.getInternalformatParameter'));
  const updateFinalGradeMatch = rendererSrc.match(
    /public updateFinalGradeConfig\([\s\S]*?\n  \}/
  );
  assert.ok(updateFinalGradeMatch, 'updateFinalGradeConfig method must exist');
  assert.ok(
    !updateFinalGradeMatch[0].includes('updateCalibration'),
    'updateFinalGradeConfig must not call updateCalibration'
  );

  // AsciiPostProcess ping-pong clear, Pass 5 grain=0.0 delegation, and try/finally restoration
  assert.ok(postSrc.includes('private needsStabilizeClear = true;'));
  assert.ok(postSrc.includes('uGrainIntensity: { value: 0.0 }'));
  assert.ok(postSrc.includes('g.uGrainIntensity.value = 0.0;'));
  assert.ok(postSrc.includes('renderer.autoClear = prevAutoClear;'));
  assert.ok(postSrc.includes('if (u.uUseExternalDepth) u.uUseExternalDepth.value = 0.0;'));

  // Surface fragment shader: single centered Bayer 4x4, nocturnal shadow floor, early-out lights, clamped folds
  assert.ok(fragSrc.includes('return (v + 0.5) / 16.0;'));
  assert.ok(fragSrc.includes('float shadowMul = mix(0.36, 1.0, fakeShadow);'));
  assert.ok(fragSrc.includes('if (distSq >= maxDist * maxDist) continue;'));
  assert.ok(fragSrc.includes('if (atten <= 1e-4) continue;'));
  assert.ok(fragSrc.includes('float haloFalloff = smoothFalloff * smoothstep(1.0, 0.06, normDist);'));
  assert.ok(fragSrc.includes('clamp(1.0 + (foldCrestPos * 0.34 - foldTrough * 0.78) * safeFoldContrast, 0.16, 1.44)'));
  assert.ok(fragSrc.includes('clamp((foldCrestPos * 0.22 - foldTrough * 0.44) * safeFoldContrast, -0.45, 0.35)'));
  assert.ok(fragSrc.includes('float solidFillWeight = effZoneId > 0.5 ? 0.18 : 0.14;'));
  assert.ok(fragSrc.includes('float underlayCap = effZoneId > 0.5 ? 0.36 : 0.24;'));
  assert.ok(fragSrc.includes('uLumScale < 0.45'));
  assert.ok(fragSrc.includes('float bayerOffset = (bayer4x4(cellId) - 0.5)'));
  assert.ok(!fragSrc.includes('calibratedLuma = clamp(calibratedLuma + (bayer4x4(cellId) - 0.5) * 0.12, 0.0, 1.0);'));

  // Surface vertex shader: NaN-safe normal/radial guards & clamped fold crest
  assert.ok(vertSrc.includes('vec3 safeNormalize(vec3 v, vec3 fallback)'));
  assert.ok(vertSrc.includes('float safeRXZ = max(rXZ, 0.0001);'));
  assert.ok(vertSrc.includes('float swayRadialMask = smoothstep(0.005, 0.06, rXZ);'));
  assert.ok(vertSrc.includes('vFoldCrest = clamp(foldWave * crestWeight, -1.0, 1.0);'));

  // Fine Micro-ASCII presets
  assert.ok(matSrc.includes('triplanarScale: 9.5'));
  assert.ok(matSrc.includes('triplanarScale: 10.5'));
  assert.ok(matSrc.includes('triplanarScale: 10.0'));
  assert.ok(matSrc.includes('baseColor: 0x4c6858'));
  assert.ok(matSrc.includes('underlayColor: 0x0b1612'));
});

test('FakeShadowMap updates safely and SceneLightRegistry wires fake shadow uniforms', () => {
  const shadowMap = new FakeShadowMap(128, 64.0);
  const lightDir = new THREE.Vector3(-0.4, 0.8, 0.35).normalize();
  shadowMap.update(12.5, -8.25, lightDir, [
    { x: 12.5, z: -8.25, radius: 1.0, opacity: 0.65, height: 1.8 },
    { x: 16.0, z: -4.0, radius: 3.2, opacity: 0.72, height: 5.5 },
  ]);

  assert.equal(shadowMap.center.x, 12.5);
  assert.equal(shadowMap.center.y, -8.25);
  assert.equal(shadowMap.extent, 64.0);
  assert.ok(shadowMap.texture instanceof THREE.Texture);
  assert.equal(shadowMap.texture.flipY, false);
  assert.equal(shadowMap.texture.generateMipmaps, false);

  const graphicsDir = path.resolve(process.cwd(), 'src/graphics');
  const matSrc = fs.readFileSync(path.join(graphicsDir, 'AsciiSurfaceMaterial.ts'), 'utf8');
  assert.ok(matSrc.includes('setFakeShadowMap('));
  assert.ok(matSrc.includes('uFakeShadowMap'));
  assert.ok(matSrc.includes('uFakeShadowCenter'));
  assert.ok(matSrc.includes('uFakeShadowExtent'));

  shadowMap.dispose();
});
