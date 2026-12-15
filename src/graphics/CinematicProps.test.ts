import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeBrazierFlicker,
  computeSpellZoomMultiplier,
} from './asciiMath';
import { resolveAsciiMaterialPreset } from './asciiWorldPresets';
import { ThirdPersonCamera } from '../engine/ThirdPersonCamera';
import { TerrainHeightfield } from '../world/TerrainHeightfield';
import { buildChunkStructures } from '../world/BuildingGenerator';

test('computeBrazierFlicker stays deterministically bounded within [0.80, 1.24] across time', () => {
  let minVal = Infinity;
  let maxVal = -Infinity;
  for (let i = 0; i < 200; i++) {
    const val = computeBrazierFlicker(i * 0.07, 1.618);
    assert.ok(val >= 0.8 && val <= 1.24, `expected flicker in [0.80, 1.24], got ${val}`);
    if (val < minVal) minVal = val;
    if (val > maxVal) maxVal = val;
  }
  assert.ok(maxVal - minVal > 0.12, 'brazier flicker should oscillate visibly over time');
  assert.equal(computeBrazierFlicker(1.5, 2.3), computeBrazierFlicker(1.5, 2.3));
});

test('computeSpellZoomMultiplier reaches +12% peak during spell hold and returns cleanly to 1.0', () => {
  assert.equal(computeSpellZoomMultiplier(0, 1.2, 0.12), 1.0);
  assert.equal(computeSpellZoomMultiplier(-0.2, 1.2, 0.12), 1.0);
  assert.equal(computeSpellZoomMultiplier(1.2, 1.2, 0.12), 1.0);
  assert.equal(computeSpellZoomMultiplier(1.8, 1.2, 0.12), 1.0);

  const rise = computeSpellZoomMultiplier(0.1, 1.2, 0.12);
  const peak = computeSpellZoomMultiplier(0.45, 1.2, 0.12);
  const tail = computeSpellZoomMultiplier(0.95, 1.2, 0.12);

  assert.ok(rise > 1.0 && rise < 1.12, `expected smooth onset zoom, got ${rise}`);
  assert.ok(Math.abs(peak - 1.12) < 1e-6, `expected +12% peak zoom (1.12), got ${peak}`);
  assert.ok(tail > 1.0 && tail < 1.12, `expected smooth return zoom, got ${tail}`);
});

test('ThirdPersonCamera enforces locked isometric framing and zooms out +12% during spell cast', () => {
  const cam = new ThirdPersonCamera(16 / 9, () => 0, [], false, { distance: 14.5 });
  const expectedIsoPitch = Math.atan(Math.SQRT1_2);
  const expectedIsoYaw = Math.PI * 0.25;
  assert.ok(Math.abs(cam.getPitch() - expectedIsoPitch) < 1e-5, `expected isometric pitch ~0.6155, got ${cam.getPitch()}`);
  assert.ok(Math.abs(cam.getYaw() - expectedIsoYaw) < 1e-5, `expected isometric yaw PI/4, got ${cam.getYaw()}`);

  // Rotation attempts must not unlock the isometric angle
  cam.applyLookDelta(180, 90);
  cam.setOrientation(1.2, 0.15);
  cam.resetBehindYaw(1.4);
  assert.ok(Math.abs(cam.getPitch() - expectedIsoPitch) < 1e-5);
  assert.ok(Math.abs(cam.getYaw() - expectedIsoYaw) < 1e-5);

  const anchor = { x: 0, y: 0, z: 0 };
  for (let i = 0; i < 30; i++) cam.update(0.016, anchor);
  const baseDist = cam.getActiveDistance();

  cam.triggerSpellZoom(1.2, 0.12);
  for (let i = 0; i < 30; i++) cam.update(0.016, anchor); // ~0.48s into 1.2s spell
  const zoomedDist = cam.getActiveDistance();

  assert.ok(
    cam.getSpellZoomMultiplier() > 1.10,
    `expected spell zoom multiplier near 1.12, got ${cam.getSpellZoomMultiplier()}`
  );
  assert.ok(
    zoomedDist > baseDist * 1.08,
    `expected active camera distance to expand during spell (${baseDist.toFixed(2)} -> ${zoomedDist.toFixed(2)})`
  );

  // Advance past spell completion and verify smooth return
  for (let i = 0; i < 80; i++) cam.update(0.016, anchor);
  assert.equal(cam.getSpellZoomMultiplier(), 1.0);
  assert.ok(
    Math.abs(cam.getActiveDistance() - baseDist) < 0.08,
    `expected camera distance to settle back to ${baseDist.toFixed(2)}, got ${cam.getActiveDistance().toFixed(2)}`
  );

  // Explicit unlocked mode still honors resetBehindYaw when requested
  const freeCam = new ThirdPersonCamera(16 / 9, () => 0, [], false, {
    isometricLocked: false,
    distance: 6.2,
  });
  freeCam.resetBehindYaw(0);
  assert.ok(freeCam.getPitch() >= 0.30 && freeCam.getPitch() <= 0.36);
});

test('wetFlagstone preset resolves with high wet specularity and dark slate base', () => {
  const preset = resolveAsciiMaterialPreset('wetFlagstone');
  assert.ok((preset.wetSpecularity ?? 0) >= 0.9, 'wetFlagstone should expose high wetSpecularity');
  assert.equal(preset.spaceMode, 'world');
  assert.ok(preset.contrast >= 1.35);
});

test('BuildingGenerator emits fountains/braziers/banners on landmarks and none in wilderness chunks', () => {
  const hf = new TerrainHeightfield(1337);
  let sawLandmarkWithProps = false;
  let sawWildernessZeroProps = false;

  for (let cz = -6; cz <= 6; cz++) {
    for (let cx = -6; cx <= 6; cx++) {
      const built = buildChunkStructures(cx, cz, hf);
      if (!built.property) {
        assert.equal(built.fountains.length, 0);
        assert.equal(built.braziers.length, 0);
        assert.equal(built.banners.length, 0);
        sawWildernessZeroProps = true;
      } else if (
        built.property.archetype === 'hamlet_village' ||
        built.property.archetype === 'grand_pagoda_shrine'
      ) {
        assert.ok(built.fountains.length >= 1, `${built.property.archetype} should emit a cyan fountain`);
        assert.ok(built.braziers.length >= 2, `${built.property.archetype} should emit iron braziers`);
        assert.ok(built.banners.length >= 2, `${built.property.archetype} should emit crimson banners`);
        sawLandmarkWithProps = true;
      }
      built.stoneGeometry?.dispose();
      built.timberGeometry?.dispose();
      built.roofSlateGeometry?.dispose();
      built.emissiveWarmGeometry?.dispose();
    }
  }

  assert.ok(sawWildernessZeroProps, 'should test pure wilderness chunks with zero props');
  assert.ok(sawLandmarkWithProps, 'should find at least one village or grand pagoda with Module 4 props');
});
