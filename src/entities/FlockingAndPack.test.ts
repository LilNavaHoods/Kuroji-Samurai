import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BIOME_FLOCK_TUNING,
  FlockingBirdState,
  stepBirdFlock,
} from './BirdFlockingSystem';
import {
  stepWolfPack,
  WolfPackData,
} from './WolfPackSystem';
import type { WildlifeStimulus } from './WildlifeSystem';

const farStimulus: WildlifeStimulus = {
  playerX: 120,
  playerY: 0,
  playerZ: 120,
  playerSprinting: false,
  playerSpeed: 0,
  abilityPulseActive: false,
};

describe('BirdFlockingSystem 3D Boids simulation', () => {
  const flatGround = (): number => 1.0;

  it('enforces separation so overcrowded birds push apart cleanly', () => {
    const birds: FlockingBirdState[] = [
      {
        id: 'b0',
        flockId: 'f0',
        biome: 'bamboo_forest',
        style: 'canopy_crows',
        x: 0.0,
        y: 9.0,
        z: 0.0,
        vx: 5.0,
        vy: 0.0,
        vz: 0.0,
        homeX: 0,
        homeZ: 0,
        preferredAltitude: 8.0,
        orbitRadius: 14.0,
        wingPhase: 0,
        bankAngle: 0,
        scatterTimer: 0,
      },
      {
        id: 'b1',
        flockId: 'f0',
        biome: 'bamboo_forest',
        style: 'canopy_crows',
        x: 0.35,
        y: 9.0,
        z: 0.0,
        vx: 5.0,
        vy: 0.0,
        vz: 0.0,
        homeX: 0,
        homeZ: 0,
        preferredAltitude: 8.0,
        orbitRadius: 14.0,
        wingPhase: 1,
        bankAngle: 0,
        scatterTimer: 0,
      },
    ];

    const initialDist = Math.hypot(birds[1].x - birds[0].x, birds[1].z - birds[0].z);
    for (let step = 0; step < 15; step++) {
      stepBirdFlock(birds, farStimulus, 0.03, flatGround);
    }
    const finalDist = Math.hypot(birds[1].x - birds[0].x, birds[1].z - birds[0].z);
    assert.ok(finalDist > initialDist + 0.6, `expected birds to separate (${initialDist} -> ${finalDist})`);
  });

  it('aligns headings, pulls cohesion outliers inward, and enforces terrain clearance', () => {
    const birds: FlockingBirdState[] = [
      {
        id: 'b0',
        flockId: 'f1',
        biome: 'misty_valley',
        style: 'crane_glide',
        x: 0,
        y: 2.0, // dangerously low near terrain (ground = 1.0)
        z: 0,
        vx: 5.5,
        vy: -2.0,
        vz: 0,
        homeX: 0,
        homeZ: 0,
        preferredAltitude: 8.2,
        orbitRadius: 18.0,
        wingPhase: 0,
        bankAngle: 0,
        scatterTimer: 0,
      },
      {
        id: 'b1',
        flockId: 'f1',
        biome: 'misty_valley',
        style: 'crane_glide',
        x: 3.5,
        y: 9.5,
        z: 1.0,
        vx: 5.5,
        vy: 0,
        vz: 0.2,
        homeX: 0,
        homeZ: 0,
        preferredAltitude: 8.2,
        orbitRadius: 18.0,
        wingPhase: 1,
        bankAngle: 0,
        scatterTimer: 0,
      },
      {
        id: 'b2',
        flockId: 'f1',
        biome: 'misty_valley',
        style: 'crane_glide',
        x: 3.0,
        y: 9.8,
        z: -2.0,
        vx: 5.5,
        vy: 0,
        vz: -0.2,
        homeX: 0,
        homeZ: 0,
        preferredAltitude: 8.2,
        orbitRadius: 18.0,
        wingPhase: 2,
        bankAngle: 0,
        scatterTimer: 0,
      },
    ];

    for (let step = 0; step < 25; step++) {
      stepBirdFlock(birds, farStimulus, 0.03, flatGround, BIOME_FLOCK_TUNING.misty_valley.tuning);
    }

    assert.ok(birds[0].y >= flatGround() + 3.6, 'low bird must climb cleanly above terrain clearance floor');
    for (const b of birds) {
      const spd = Math.hypot(b.vx, b.vy, b.vz);
      assert.ok(spd >= 3.8 && spd <= 7.5, `bird speed ${spd} should remain bounded`);
    }
  });

  it('scatters birds outward & upward when [E] Crimson Ability pulse fires nearby', () => {
    const birds: FlockingBirdState[] = [
      {
        id: 'b0',
        flockId: 'f2',
        biome: 'highland_shrine',
        style: 'shrine_ravens',
        x: 4.0,
        y: 9.0,
        z: 0.0,
        vx: 0.0,
        vy: 0.0,
        vz: 5.0,
        homeX: 4,
        homeZ: 0,
        preferredAltitude: 9.6,
        orbitRadius: 15.0,
        wingPhase: 0,
        bankAngle: 0,
        scatterTimer: 0,
      },
    ];

    const abilityStimulus: WildlifeStimulus = {
      playerX: 0,
      playerY: 1,
      playerZ: 0,
      playerSprinting: false,
      playerSpeed: 0,
      abilityPulseActive: true,
    };

    const triggered = stepBirdFlock(birds, abilityStimulus, 0.05, flatGround);
    assert.equal(triggered, true, 'expected scatter sound cue trigger on ability pulse');
    assert.ok(birds[0].scatterTimer > 0, 'scatterTimer should be active');
    assert.ok(birds[0].vx > 0.2, 'bird should accelerate away from player along +X');
  });
});

describe('WolfPackSystem hierarchical pack dynamics', () => {
  const terrainHeight = (x: number, z: number): number => 1.0 + Math.sin(x * 0.05 + z * 0.05) * 0.5;
  const openWild = (): boolean => false;

  function makeTestPack(): WolfPackData {
    return {
      id: 'pack_0',
      chunkKey: '0,0',
      biome: 'bamboo_forest',
      homeX: 0,
      homeZ: 0,
      patrolRadius: 8.0,
      patrolAngle: 0,
      packState: 'patrol',
      stateTimer: 6.0,
      howlCooldown: 12.0,
      snarlCooldown: 0,
      members: [
        { id: 'w0', packId: 'pack_0', role: 'alpha', slotIndex: 0, state: 'patrol', x: 0, y: 1, z: 0, vx: 0, vz: 0, yaw: 0, animPhase: 0, headPitch: 0 },
        { id: 'w1', packId: 'pack_0', role: 'beta', slotIndex: 1, state: 'patrol', x: -2.2, y: 1, z: -2.0, vx: 0, vz: 0, yaw: 0, animPhase: 1, headPitch: 0 },
        { id: 'w2', packId: 'pack_0', role: 'beta', slotIndex: 2, state: 'patrol', x: 2.2, y: 1, z: -2.0, vx: 0, vz: 0, yaw: 0, animPhase: 2, headPitch: 0 },
        { id: 'w3', packId: 'pack_0', role: 'beta', slotIndex: 3, state: 'patrol', x: 0, y: 1, z: -4.2, vx: 0, vz: 0, yaw: 0, animPhase: 3, headPitch: 0 },
      ],
    };
  }

  it('maintains Alpha-led patrol and Beta formation separation without stacking', () => {
    const pack = makeTestPack();
    const startAlphaX = pack.members[0].x;
    const startAlphaZ = pack.members[0].z;

    for (let i = 0; i < 40; i++) {
      stepWolfPack(pack, farStimulus, 0.05, terrainHeight, openWild);
    }

    assert.equal(pack.packState, 'patrol');
    const movedDist = Math.hypot(pack.members[0].x - startAlphaX, pack.members[0].z - startAlphaZ);
    assert.ok(movedDist > 1.5, 'Alpha should actively patrol along its territorial route');

    // Verify no two wolves stack on top of each other
    for (let i = 0; i < pack.members.length; i++) {
      for (let j = i + 1; j < pack.members.length; j++) {
        const d = Math.hypot(
          pack.members[i].x - pack.members[j].x,
          pack.members[i].z - pack.members[j].z
        );
        assert.ok(d > 1.0, `wolves ${i} and ${j} should maintain pack separation (dist=${d.toFixed(2)})`);
      }
      assert.ok(
        Math.abs(pack.members[i].y - terrainHeight(pack.members[i].x, pack.members[i].z)) < 1e-6
      );
    }
  });

  it('triggers Alpha howl_rally with wolf_howl audio cue when patrol timer expires', () => {
    const pack = makeTestPack();
    pack.stateTimer = 0.02;
    pack.howlCooldown = 0;

    const cue = stepWolfPack(pack, farStimulus, 0.05, terrainHeight, openWild);
    assert.equal(pack.packState, 'howl_rally');
    assert.equal(cue, 'wolf_howl');
    assert.ok(pack.members[0].headPitch < -0.4, 'Alpha should raise snout skyward while howling');
  });

  it('coordinates Alpha stalk and Beta encircle flanking when player enters wild territory, then scatters on [E]', () => {
    const pack = makeTestPack();
    const playerNear: WildlifeStimulus = {
      playerX: 11.0,
      playerY: 1.0,
      playerZ: 0.0,
      playerSprinting: false,
      playerSpeed: 3.0,
      abilityPulseActive: false,
    };

    const alertCue = stepWolfPack(pack, playerNear, 0.05, terrainHeight, openWild);
    assert.equal(alertCue, 'wolf_snarl');
    assert.equal(pack.packState, 'stalk');

    // Step closer into encircle distance
    for (let i = 0; i < 30; i++) {
      stepWolfPack(pack, playerNear, 0.05, terrainHeight, openWild);
    }
    assert.equal(pack.packState, 'encircle');
    assert.equal(pack.members[0].state, 'stalk');
    assert.equal(pack.members[1].state, 'encircle');
    assert.equal(pack.members[2].state, 'encircle');

    // Betas should spread to opposite flanking sides of the player (+Z and -Z)
    assert.ok(
      Math.sign(pack.members[1].z) !== Math.sign(pack.members[2].z) ||
        Math.abs(pack.members[1].z - pack.members[2].z) > 3.0,
      'flanking Betas should diverge around the player'
    );

    // Firing `[E]` Crimson Ability pulse breaks formation into coordinated flee
    pack.snarlCooldown = 0;
    const abilityPulse: WildlifeStimulus = {
      ...playerNear,
      abilityPulseActive: true,
    };
    const alphaBeforeDist = Math.hypot(pack.members[0].x - playerNear.playerX, pack.members[0].z - playerNear.playerZ);
    const fleeCue = stepWolfPack(pack, abilityPulse, 0.05, terrainHeight, openWild);
    assert.equal(fleeCue, 'wolf_snarl');
    assert.equal(pack.packState, 'flee');

    for (let i = 0; i < 20; i++) {
      stepWolfPack(pack, playerNear, 0.05, terrainHeight, openWild);
    }
    const alphaAfterDist = Math.hypot(pack.members[0].x - playerNear.playerX, pack.members[0].z - playerNear.playerZ);
    assert.ok(alphaAfterDist > alphaBeforeDist + 2.0, 'Alpha & pack should flee away from player after [E]');
  });

  it('prevents wolves from entering blocked water or safe sanctuary pads', () => {
    const pack = makeTestPack();
    const startX = pack.members[0].x;
    const startZ = pack.members[0].z;

    stepWolfPack(pack, farStimulus, 0.05, terrainHeight, () => true);
    assert.equal(pack.members[0].x, startX);
    assert.equal(pack.members[0].z, startZ);
  });
});
