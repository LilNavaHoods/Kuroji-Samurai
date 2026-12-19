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

test('ThirdPersonCamera enforces ARPG telephoto isometric framing, dynamic pitch, non-pullback occlusion ray, and +12% spell zoom', () => {
  const blockingObstacles = [
    { x: 4.0, z: 4.0, radius: 2.2 },
    { x: 10.0, z: 10.0, radius: 3.0 },
  ];
  const cam = new ThirdPersonCamera(16 / 9, () => 0, blockingObstacles, false, { distance: 28.0 });
  const expectedIsoPitch = 0.74;
  const expectedIsoYaw = Math.PI * 0.25;
  assert.equal(cam.camera.far, 260, 'expected ARPG camera far plane of 260');
  assert.ok(Math.abs(cam.getPitch() - expectedIsoPitch) < 1e-5, `expected initial isometric pitch 0.74, got ${cam.getPitch()}`);
  assert.ok(Math.abs(cam.getYaw() - expectedIsoYaw) < 1e-5, `expected isometric yaw PI/4, got ${cam.getYaw()}`);

  // Rotation attempts must not unlock the isometric yaw
  cam.applyLookDelta(180, 90);
  cam.setOrientation(1.2, 0.15);
  cam.resetBehindYaw(1.4);
  assert.ok(Math.abs(cam.getPitch() - expectedIsoPitch) < 1e-5);
  assert.ok(Math.abs(cam.getYaw() - expectedIsoYaw) < 1e-5);

  // Isometric mode must NOT pull back on cylindrical obstacles (uses Bayer 4x4 shader cutout instead)
  const anchor = { x: 0, y: 0, z: 0 };
  for (let i = 0; i < 40; i++) cam.update(0.016, anchor);
  const baseDist = cam.getActiveDistance();
  assert.ok(
    Math.abs(baseDist - 28.0) < 0.15,
    `expected no destructive obstacle pullback in isometric mode, got ${baseDist.toFixed(2)}`
  );

  // getOcclusionRaySegment writes exact camera & target positions without allocations
  const rayCam = { x: 0, y: 0, z: 0, copy(v: { x: number; y: number; z: number }) { this.x = v.x; this.y = v.y; this.z = v.z; return this; } };
  const rayTarget = { x: 0, y: 0, z: 0, copy(v: { x: number; y: number; z: number }) { this.x = v.x; this.y = v.y; this.z = v.z; return this; } };
  cam.getOcclusionRaySegment(rayCam as never, rayTarget as never);
  assert.ok(rayCam.y > 15.0 && rayCam.x > 10.0 && rayCam.z > 10.0, 'expected isometric camera position above +X/+Z');
  assert.ok(Math.abs(rayTarget.x) < 0.05 && Math.abs(rayTarget.z) < 0.05 && rayTarget.y > 0.9, 'expected target on player torso');

  // Spell cast zooms out +12% and returns smoothly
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
    Math.abs(cam.getActiveDistance() - baseDist) < 0.12,
    `expected camera distance to settle back to ${baseDist.toFixed(2)}, got ${cam.getActiveDistance().toFixed(2)}`
  );

  // Dynamic zoom-coupled pitch: zooming in to 16m lowers pitch toward 0.66, zooming out to 44m raises pitch toward 0.785
  cam.applyZoomDelta(-2000); // 0.012 * -2000 = -24 -> clamps to minDistance 16.0
  for (let i = 0; i < 120; i++) cam.update(0.016, anchor);
  assert.ok(Math.abs(cam.getDistance() - 16.0) < 0.1, `expected min zoom 16.0, got ${cam.getDistance()}`);
  assert.ok(Math.abs(cam.getPitch() - 0.66) < 0.02, `expected close-up pitch ~0.66, got ${cam.getPitch()}`);

  cam.applyZoomDelta(3000); // 0.012 * 3000 = +36 -> clamps to maxDistance 44.0
  for (let i = 0; i < 120; i++) cam.update(0.016, anchor);
  assert.ok(Math.abs(cam.getDistance() - 44.0) < 0.1, `expected max zoom 44.0, got ${cam.getDistance()}`);
  assert.ok(Math.abs(cam.getPitch() - 0.785) < 0.02, `expected tactical pitch ~0.785, got ${cam.getPitch()}`);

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

  // Check reserved central chunk (0,0) has no random rural props, plus scan outer rural continent chunks
  // (Requirement change in Module 1: central 1,152x1,152m [-12, 11] is reserved for Kuroji Imperial City)
  const sampleChunks: Array<[number, number]> = [[0, 0]];
  for (let cz = -18; cz <= 18; cz += 2) {
    for (let cx = 12; cx <= 28; cx += 2) {
      sampleChunks.push([cx, cz]);
    }
  }

  for (const [cx, cz] of sampleChunks) {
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

  assert.ok(sawWildernessZeroProps, 'should test pure wilderness chunks with zero props');
  assert.ok(sawLandmarkWithProps, 'should find at least one village or grand pagoda with Module 4 props');
});
