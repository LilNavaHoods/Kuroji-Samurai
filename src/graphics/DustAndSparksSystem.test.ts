import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  DustAndSparksSystem,
  stepSparkStateInPlace,
  wrapCoordRelativeToFocus,
} from './DustAndSparksSystem';
import type { GlyphAtlasGenerator } from './GlyphAtlasGenerator';

function createStubAtlas(): GlyphAtlasGenerator {
  const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  tex.needsUpdate = true;
  return {
    ramp: " .',*+/\\#",
    rows: [" .',*+/\\#"],
    glyphCount: 9,
    rowCount: 1,
    glyphWidth: 16,
    glyphHeight: 16,
    surfaceTexture: tex,
    screenTexture: tex,
    texture: tex,
    dispose: () => tex.dispose(),
  } as unknown as GlyphAtlasGenerator;
}

test('wrapCoordRelativeToFocus wraps arbitrary world coordinates into centered focus window', () => {
  const half = 15;
  for (const focus of [0, 42.5, -128.75, 512]) {
    for (const coord of [-300, -16.2, -0.5, 0, 15.1, 77.3, 490]) {
      const wrapped = wrapCoordRelativeToFocus(coord, focus, half);
      assert.ok(
        wrapped >= focus - half - 1e-6 && wrapped <= focus + half + 1e-6,
        `wrapped ${wrapped} outside [${focus - half}, ${focus + half}]`
      );
    }
  }
  assert.equal(wrapCoordRelativeToFocus(10, 25, 0), 25);
});

test('stepSparkStateInPlace applies gravity, drag, ground bounce, and lifecycle expiration', () => {
  const state = {
    x: 0,
    y: 0.1,
    z: 0,
    vx: 4,
    vy: -6,
    vz: 2,
    age: 0,
    maxLife: 0.4,
    gravity: 14,
    drag: 2.0,
    bounce: 0.5,
    groundY: 0,
    dt: 0.03,
  };

  const aliveAfterBounce = stepSparkStateInPlace(state);
  assert.equal(aliveAfterBounce, true);
  assert.ok(state.y >= state.groundY + 0.04 - 1e-6, 'spark should clamp above ground surface');
  assert.ok(state.vy > 0, 'downward impact should reflect upward via bounce');
  assert.ok(state.x > 0 && state.z > 0, 'horizontal velocity integrates forward');

  state.age = 0.39;
  state.dt = 0.02;
  const alivePastMax = stepSparkStateInPlace(state);
  assert.equal(alivePastMax, false);
});

test('DustAndSparksSystem wires ASCII depth-occluded overlay flags, emits/expires sparks, and disposes cleanly', () => {
  const stubAtlas = createStubAtlas();
  const sys = new DustAndSparksSystem({
    atlas: stubAtlas,
    dustCount: 48,
    maxSparks: 24,
    groundHeightSampler: () => 1.5,
  });

  // AsciiPostProcess Layer-2 overlay integration flags
  assert.equal(sys.dustMesh.userData.isAsciiOverlayLayer, true);
  assert.equal(sys.dustMesh.userData.skipNormalPass, true);
  assert.equal(sys.dustMesh.userData.skipWaterReflection, true);
  assert.equal(sys.sparksMesh.userData.isAsciiOverlayLayer, true);
  assert.equal(sys.sparksMesh.userData.skipNormalPass, true);
  assert.equal(sys.sparksMesh.userData.skipWaterReflection, true);
  assert.equal((sys.dustMesh.material as THREE.ShaderMaterial).userData.usesSceneDepthOcclusion, true);
  assert.equal((sys.sparksMesh.material as THREE.ShaderMaterial).userData.usesSceneDepthOcclusion, true);

  assert.equal(sys.getDustCount(), 48);
  assert.equal(sys.getActiveSparkCount(), 0);
  assert.equal(sys.sparksMesh.count, 0);

  // Emit sparks and verify GPU instance count + bounded circular pool overwrite
  sys.setFocusPosition(10, 2, -6);
  sys.setWindVelocity(1.2, -0.4);
  sys.emitImpactSparks(10, 2.5, -6, {
    count: 16,
    palette: 'crimson',
    directionYaw: 0.5,
    lifeMin: 0.12,
    lifeMax: 0.16,
  });
  assert.equal(sys.getActiveSparkCount(), 16);
  assert.equal(sys.sparksMesh.count, 16);

  // Exceed maxSparks (24) to confirm zero-allocation pool caps cleanly
  sys.emitImpactSparks(11, 2.5, -5, {
    count: 16,
    palette: 'cyan',
    lifeMin: 0.12,
    lifeMax: 0.16,
  });
  assert.equal(sys.getActiveSparkCount(), 24);
  assert.equal(sys.sparksMesh.count, 24);

  // Step enough frames for all short-lived sparks to expire back to 0
  let t = 0;
  for (let i = 0; i < 12; i++) {
    t += 0.03;
    sys.update(0.03, t);
  }
  assert.equal(sys.getActiveSparkCount(), 0);
  assert.equal(sys.sparksMesh.count, 0);

  sys.setDustVisible(false);
  assert.equal(sys.dustMesh.visible, false);
  sys.setWireframe(true);

  sys.dispose();
  // Safe idempotent dispose & post-dispose emit/update no-op
  sys.emitImpactSparks(0, 0, 0, { count: 4 });
  sys.update(0.016, 1.0);
  sys.dispose();
  stubAtlas.dispose();
});
