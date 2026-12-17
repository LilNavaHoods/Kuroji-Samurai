import test from 'node:test';
import assert from 'node:assert/strict';
import { PlayerMovement } from './PlayerMovement';
import { evaluatePlayerState, PlayerStateMachine } from './PlayerStateMachine';

test('PlayerMovement moves forward relative to horizontal camera yaw', () => {
  const movement = new PlayerMovement({ x: 0, y: 0, z: 0 });
  // At cameraYaw = 0, forward is -Z
  for (let i = 0; i < 24; i++) {
    movement.step(0.016, {
      forwardAxis: 1,
      rightAxis: 0,
      cameraYaw: 0,
      wantsSprint: false,
      canSprint: true,
      wantsJump: false,
    });
  }
  assert.ok(movement.position.z < -0.8, `expected z < -0.8, got ${movement.position.z}`);
  assert.ok(Math.abs(movement.position.x) < 1e-4);

  // Rotate camera 90 deg (+PI/2 -> forward is -X)
  const movementLeft = new PlayerMovement({ x: 0, y: 0, z: 0 });
  for (let i = 0; i < 24; i++) {
    movementLeft.step(0.016, {
      forwardAxis: 1,
      rightAxis: 0,
      cameraYaw: Math.PI * 0.5,
      wantsSprint: false,
      canSprint: true,
      wantsJump: false,
    });
  }
  assert.ok(movementLeft.position.x < -0.8, `expected x < -0.8, got ${movementLeft.position.x}`);
  assert.ok(Math.abs(movementLeft.position.z) < 1e-4);
});

test('PlayerMovement applies jump impulse, gravity, and terrain landing cleanly', () => {
  const movement = new PlayerMovement({ x: 0, y: 0, z: 0 }, () => 0);

  const first = movement.step(0.016, {
    forwardAxis: 0,
    rightAxis: 0,
    cameraYaw: 0,
    wantsSprint: false,
    canSprint: true,
    wantsJump: true,
  });
  assert.equal(first.jumpedThisStep, true);
  assert.equal(first.grounded, false);
  assert.ok(movement.position.y > 0.05);

  // Simulate flight until landing back on ground y = 0
  let sawFalling = false;
  for (let i = 0; i < 80; i++) {
    const res = movement.step(0.016, {
      forwardAxis: 0,
      rightAxis: 0,
      cameraYaw: 0,
      wantsSprint: false,
      canSprint: true,
      wantsJump: false,
    });
    if (!res.grounded && res.verticalVelocity < -0.5) {
      sawFalling = true;
    }
  }
  assert.equal(sawFalling, true);
  assert.equal(movement.grounded, true);
  assert.equal(movement.position.y, 0);
});

test('PlayerMovement enforces cylindrical obstacle collision and world boundary clamps', () => {
  const movement = new PlayerMovement(
    { x: 0, y: 0, z: 2.0 },
    () => 0,
    [{ x: 0, z: 0, radius: 1.0 }],
    { worldHalfExtent: 10.0, playerRadius: 0.5 }
  );

  // Walk straight into obstacle at (0, 0)
  for (let i = 0; i < 60; i++) {
    movement.step(0.016, {
      forwardAxis: 1,
      rightAxis: 0,
      cameraYaw: 0,
      wantsSprint: true,
      canSprint: true,
      wantsJump: false,
    });
  }
  const distToObstacle = Math.hypot(movement.position.x, movement.position.z);
  assert.ok(distToObstacle >= 1.49, `expected >= 1.49, got ${distToObstacle}`);

  // Push past boundary wall
  const boundaryMove = new PlayerMovement({ x: 9.2, y: 0, z: 0 }, () => 0, [], {
    worldHalfExtent: 10.0,
    playerRadius: 0.5,
  });
  for (let i = 0; i < 30; i++) {
    boundaryMove.step(0.016, {
      forwardAxis: 0,
      rightAxis: 1,
      cameraYaw: 0,
      wantsSprint: true,
      canSprint: true,
      wantsJump: false,
    });
  }
  assert.ok(boundaryMove.position.x <= 9.5 + 1e-6);
});

test('PlayerStateMachine transitions across IDLE, WALKING, RUNNING, JUMPING, and FALLING', () => {
  const sm = new PlayerStateMachine();
  assert.equal(sm.getState(), 'IDLE');

  assert.equal(
    sm.update({ grounded: true, verticalVelocity: 0, horizontalSpeed: 3.5, isSprinting: false }),
    'WALKING'
  );
  assert.equal(
    sm.update({ grounded: true, verticalVelocity: 0, horizontalSpeed: 7.8, isSprinting: true }),
    'RUNNING'
  );
  assert.equal(
    sm.update({ grounded: false, verticalVelocity: 5.0, horizontalSpeed: 4.0, isSprinting: false }),
    'JUMPING'
  );
  assert.equal(
    sm.update({ grounded: false, verticalVelocity: -3.2, horizontalSpeed: 4.0, isSprinting: false }),
    'FALLING'
  );
  assert.equal(
    evaluatePlayerState({ grounded: true, verticalVelocity: 0, horizontalSpeed: 0, isSprinting: false }),
    'IDLE'
  );
});

test('PlayerMovement supports Coyote Time (0.12s) after stepping off a ledge', () => {
  // Elevated plateau for z >= 0, steep drop-off for z < -0.5
  const ledgeTerrain = (_x: number, z: number) => (z >= -0.5 ? 2.0 : 0.0);
  const movement = new PlayerMovement({ x: 0, y: 2.0, z: -0.4 }, ledgeTerrain);

  // Walk forward off the ledge for 4 frames (~0.064s, well within 0.12s coyote window)
  let becameAirborne = false;
  for (let i = 0; i < 6; i++) {
    const res = movement.step(0.016, {
      forwardAxis: 1,
      rightAxis: 0,
      cameraYaw: 0,
      wantsSprint: true,
      canSprint: true,
      wantsJump: false,
    });
    if (!res.grounded) {
      becameAirborne = true;
      break;
    }
  }
  assert.equal(becameAirborne, true, 'expected player to step off ledge and become airborne');

  // Press jump within coyote window (0.016s after leaving ledge)
  const coyoteJump = movement.step(0.016, {
    forwardAxis: 1,
    rightAxis: 0,
    cameraYaw: 0,
    wantsSprint: false,
    canSprint: true,
    wantsJump: true,
  });
  assert.equal(coyoteJump.jumpedThisStep, true, 'expected coyote jump to succeed');
  assert.ok(coyoteJump.verticalVelocity > 6.5, 'expected full jump impulse velocity');
});

test('PlayerMovement buffers early jump input right before landing (Jump Buffering)', () => {
  const movement = new PlayerMovement({ x: 0, y: 0, z: 0 }, () => 0);

  // Jump up
  movement.step(0.016, {
    forwardAxis: 0,
    rightAxis: 0,
    cameraYaw: 0,
    wantsSprint: false,
    canSprint: true,
    wantsJump: true,
  });

  // Fall down until just above the ground (y < 0.25 and descending)
  for (let i = 0; i < 60; i++) {
    movement.step(0.016, {
      forwardAxis: 0,
      rightAxis: 0,
      cameraYaw: 0,
      wantsSprint: false,
      canSprint: true,
      wantsJump: false,
    });
    if (!movement.grounded && movement.velocity.y < -2.0 && movement.position.y < 0.22) {
      break;
    }
  }
  assert.equal(movement.grounded, false, 'expected to still be slightly above ground before buffer');

  // Press jump 1 frame before touchdown -> should buffer and fire immediately on landing!
  let bufferedJumpFired = false;
  for (let i = 0; i < 8; i++) {
    const res = movement.step(0.016, {
      forwardAxis: 0,
      rightAxis: 0,
      cameraYaw: 0,
      wantsSprint: false,
      canSprint: true,
      wantsJump: i === 0,
    });
    if (res.jumpedThisStep) {
      bufferedJumpFired = true;
      break;
    }
  }
  assert.equal(bufferedJumpFired, true, 'expected jump buffer to execute on touchdown');
});

test('PlayerMovement directional dash triggers fast burst, enforces 0.85s cooldown, and recovers', () => {
  const movement = new PlayerMovement({ x: 0, y: 0, z: 0 }, () => 0);

  const dashStep = movement.step(0.016, {
    forwardAxis: 1,
    rightAxis: 0,
    cameraYaw: 0,
    wantsSprint: false,
    canSprint: true,
    wantsJump: false,
    wantsDash: true,
    canDash: true,
  });
  assert.equal(dashStep.dashedThisStep, true);
  assert.equal(dashStep.isDashing, true);
  assert.ok(dashStep.horizontalSpeed > 13.0, `expected high dash burst speed, got ${dashStep.horizontalSpeed}`);
  assert.equal(movement.isDashReady(), false);

  // Attempting to dash again immediately must be blocked by cooldown
  const blocked = movement.step(0.016, {
    forwardAxis: 1,
    rightAxis: 0,
    cameraYaw: 0,
    wantsSprint: false,
    canSprint: true,
    wantsJump: false,
    wantsDash: true,
    canDash: true,
  });
  assert.equal(blocked.dashedThisStep, false);

  // Advance past 0.85s cooldown
  for (let i = 0; i < 60; i++) {
    movement.step(0.016, {
      forwardAxis: 0,
      rightAxis: 0,
      cameraYaw: 0,
      wantsSprint: false,
      canSprint: true,
      wantsJump: false,
    });
  }
  assert.equal(movement.isDashReady(), true);
});

test('PlayerMovement computes terrain slope alignment and lateral banking during turns', () => {
  // Smooth uphill slope rising along -Z
  const slopeTerrain = (_x: number, z: number) => -z * 0.35;
  const movement = new PlayerMovement({ x: 0, y: 0, z: 0 }, slopeTerrain);

  // Move forward up the slope, then pivot sharply right to induce lateral banking
  for (let i = 0; i < 20; i++) {
    movement.step(0.016, {
      forwardAxis: 1,
      rightAxis: 0,
      cameraYaw: 0,
      wantsSprint: true,
      canSprint: true,
      wantsJump: false,
    });
  }
  assert.ok(Math.abs(movement.slopePitch) > 0.04, `expected non-zero slopePitch, got ${movement.slopePitch}`);

  let maxAbsBank = 0;
  for (let i = 0; i < 12; i++) {
    const res = movement.step(0.016, {
      forwardAxis: 0,
      rightAxis: 1,
      cameraYaw: 0,
      wantsSprint: true,
      canSprint: true,
      wantsJump: false,
    });
    maxAbsBank = Math.max(maxAbsBank, Math.abs(res.bankAngle));
  }
  assert.ok(maxAbsBank > 0.02, `expected lateral bankAngle during sharp turn, got ${maxAbsBank}`);
});

test('PlayerStateMachine chains 3-hit combo (ATTACK_1 -> ATTACK_2 -> ATTACK_3), supports dash cancel & all 12 states', () => {
  const sm = new PlayerStateMachine();
  const advance = (totalSeconds: number): 0 | 2 | 3 => {
    let chained: 0 | 2 | 3 = 0;
    let remaining = totalSeconds;
    while (remaining > 1e-6) {
      const step = Math.min(0.05, remaining);
      const res = sm.tickTimers(step);
      if (res !== 0) chained = res;
      remaining -= step;
    }
    return chained;
  };

  // Start Attack 1
  const a1 = sm.requestAttack();
  assert.equal(a1.started, true);
  assert.equal(a1.step, 1);
  assert.equal(
    sm.update({ grounded: true, verticalVelocity: 0, horizontalSpeed: 1.0, isSprinting: false }),
    'ATTACK_1'
  );

  // Advance halfway into Attack 1 and queue Attack 2
  advance(0.18);
  const q2 = sm.requestAttack();
  assert.equal(q2.queued, true);

  // Finish Attack 1 -> should automatically chain into Attack 2
  const chained2 = advance(0.2);
  assert.equal(chained2, 2);
  assert.equal(
    sm.update({ grounded: true, verticalVelocity: 0, horizontalSpeed: 1.2, isSprinting: false }),
    'ATTACK_2'
  );

  // Advance halfway into Attack 2 and queue Attack 3 finisher
  advance(0.18);
  const q3 = sm.requestAttack();
  assert.equal(q3.queued, true);

  const chained3 = advance(0.22);
  assert.equal(chained3, 3);
  assert.equal(
    sm.update({ grounded: true, verticalVelocity: 0, horizontalSpeed: 1.4, isSprinting: false }),
    'ATTACK_3'
  );

  // Dash immediately cancels active attack recovery
  sm.notifyDashStarted();
  assert.equal(
    sm.update({
      grounded: true,
      verticalVelocity: 0,
      horizontalSpeed: 14.0,
      isSprinting: false,
      isDashing: true,
    }),
    'DASHING'
  );

  // Landing, Cast Ability, and Interact states
  sm.notifyLanded(8.5);
  assert.equal(
    sm.update({ grounded: true, verticalVelocity: 0, horizontalSpeed: 0.4, isSprinting: false }),
    'LANDING'
  );

  sm.notifyInteract();
  assert.equal(
    sm.update({ grounded: true, verticalVelocity: 0, horizontalSpeed: 0, isSprinting: false }),
    'INTERACT'
  );

  sm.notifyCastAbility();
  assert.equal(
    sm.update({ grounded: true, verticalVelocity: 0, horizontalSpeed: 0, isSprinting: false }),
    'CAST_ABILITY'
  );
});

test('PlayerMovement setFacingYaw and cursor-aimed attack lunge propel hero along aimYaw', () => {
  const movement = new PlayerMovement({ x: 0, y: 0, z: 0 }, () => 0);
  movement.setFacingYaw(Math.PI * 0.5);
  assert.ok(Math.abs(movement.yaw - Math.PI * 0.5) < 1e-6);

  // Trigger an attack lunge aimed toward -X (-PI/2) while no WASD movement is pressed
  const res = movement.step(0.016, {
    forwardAxis: 0,
    rightAxis: 0,
    cameraYaw: 0,
    wantsSprint: false,
    canSprint: true,
    wantsJump: false,
    lungeImpulse: 6.0,
    aimYaw: -Math.PI * 0.5,
  });
  assert.ok(movement.velocity.x < -4.0, `expected negative X lunge velocity, got ${movement.velocity.x}`);
  assert.ok(Math.abs(movement.velocity.z) < 0.25);
  assert.ok(res.horizontalSpeed > 4.0);
});

test('PlayerMovement decelerates with exponential damping to zero and clamps bankAngle cleanly', () => {
  const movement = new PlayerMovement({ x: 0, y: 0, z: 0 }, () => 0);

  for (let i = 0; i < 25; i++) {
    movement.step(0.016, {
      forwardAxis: 1,
      rightAxis: 0,
      cameraYaw: Math.PI * 0.25,
      wantsSprint: true,
      canSprint: true,
      wantsJump: false,
    });
  }
  const runSpeed = Math.hypot(movement.velocity.x, movement.velocity.z);
  assert.ok(runSpeed > 7.5, `expected near-sprint speed, got ${runSpeed}`);

  // Sharp diagonal reversal should keep bankAngle smoothly bounded <= 0.20
  for (let i = 0; i < 6; i++) {
    const turnRes = movement.step(0.016, {
      forwardAxis: 1,
      rightAxis: -1,
      cameraYaw: Math.PI * 0.25,
      wantsSprint: true,
      canSprint: true,
      wantsJump: false,
    });
    assert.ok(Math.abs(turnRes.bankAngle) <= 0.20 + 1e-6);
  }

  // Release input and verify smooth exponential deceleration snaps cleanly to 0
  let prevSpeed = Math.hypot(movement.velocity.x, movement.velocity.z);
  for (let i = 0; i < 45; i++) {
    movement.step(0.016, {
      forwardAxis: 0,
      rightAxis: 0,
      cameraYaw: Math.PI * 0.25,
      wantsSprint: false,
      canSprint: true,
      wantsJump: false,
    });
    const curSpeed = Math.hypot(movement.velocity.x, movement.velocity.z);
    assert.ok(curSpeed <= prevSpeed + 1e-6);
    prevSpeed = curSpeed;
  }
  assert.equal(movement.velocity.x, 0);
  assert.equal(movement.velocity.z, 0);
});

test('Isometric fixedYaw (PI/4) keeps W=up, S=down, A=left, D=right on XZ and turnSpeed is FPS-independent', () => {
  const fixedYaw = Math.PI * 0.25;

  // W (+forward) -> straight up-screen (-X, -Z)
  const moveW = new PlayerMovement({ x: 0, y: 0, z: 0 });
  for (let i = 0; i < 16; i++) {
    moveW.step(0.016, {
      forwardAxis: 1,
      rightAxis: 0,
      cameraYaw: fixedYaw,
      wantsSprint: false,
      canSprint: true,
      wantsJump: false,
    });
  }
  assert.ok(moveW.position.x < -0.5 && moveW.position.z < -0.5);
  assert.ok(Math.abs(moveW.position.x - moveW.position.z) < 1e-4);

  // S (-forward) -> straight down-screen (+X, +Z)
  const moveS = new PlayerMovement({ x: 0, y: 0, z: 0 });
  for (let i = 0; i < 16; i++) {
    moveS.step(0.016, {
      forwardAxis: -1,
      rightAxis: 0,
      cameraYaw: fixedYaw,
      wantsSprint: false,
      canSprint: true,
      wantsJump: false,
    });
  }
  assert.ok(moveS.position.x > 0.5 && moveS.position.z > 0.5);
  assert.ok(Math.abs(moveS.position.x - moveS.position.z) < 1e-4);

  // A (-right) -> straight left-screen (-X, +Z)
  const moveA = new PlayerMovement({ x: 0, y: 0, z: 0 });
  for (let i = 0; i < 16; i++) {
    moveA.step(0.016, {
      forwardAxis: 0,
      rightAxis: -1,
      cameraYaw: fixedYaw,
      wantsSprint: false,
      canSprint: true,
      wantsJump: false,
    });
  }
  assert.ok(moveA.position.x < -0.5 && moveA.position.z > 0.5);
  assert.ok(Math.abs(moveA.position.x + moveA.position.z) < 1e-4);

  // D (+right) -> straight right-screen (+X, -Z)
  const moveD = new PlayerMovement({ x: 0, y: 0, z: 0 });
  for (let i = 0; i < 16; i++) {
    moveD.step(0.016, {
      forwardAxis: 0,
      rightAxis: 1,
      cameraYaw: fixedYaw,
      wantsSprint: false,
      canSprint: true,
      wantsJump: false,
    });
  }
  assert.ok(moveD.position.x > 0.5 && moveD.position.z < -0.5);
  assert.ok(Math.abs(moveD.position.x + moveD.position.z) < 1e-4);

  // Exponential turn interpolation (1 - exp(-turnSpeed * dt)) is consistent across 60fps vs 120fps
  const rot60 = new PlayerMovement({ x: 0, y: 0, z: 0 });
  const rot120 = new PlayerMovement({ x: 0, y: 0, z: 0 });
  for (let i = 0; i < 10; i++) {
    rot60.step(0.016, {
      forwardAxis: 0,
      rightAxis: 1,
      cameraYaw: fixedYaw,
      wantsSprint: true,
      canSprint: true,
      wantsJump: false,
    });
    rot120.step(0.008, {
      forwardAxis: 0,
      rightAxis: 1,
      cameraYaw: fixedYaw,
      wantsSprint: true,
      canSprint: true,
      wantsJump: false,
    });
    rot120.step(0.008, {
      forwardAxis: 0,
      rightAxis: 1,
      cameraYaw: fixedYaw,
      wantsSprint: true,
      canSprint: true,
      wantsJump: false,
    });
  }
  assert.ok(
    Math.abs(rot60.yaw - rot120.yaw) < 0.03,
    `expected FPS-independent turn yaw, got 60fps=${rot60.yaw} vs 120fps=${rot120.yaw}`
  );
});



