import test from 'node:test';
import assert from 'node:assert/strict';
import { InputManager, isTextInputTarget } from './InputManager';

test('InputManager tracks key press, suppresses repeat, and releases cleanly', () => {
  const input = new InputManager();

  assert.equal(input.isActionDown('moveForward'), false);
  assert.equal(input.wasActionJustPressed('moveForward'), false);

  input.handleKeyDown({ code: 'KeyW', repeat: false });
  assert.equal(input.isActionDown('moveForward'), true);
  assert.equal(input.wasActionJustPressed('moveForward'), true);

  input.endFrame();
  assert.equal(input.isActionDown('moveForward'), true);
  assert.equal(input.wasActionJustPressed('moveForward'), false);

  // Repeat keydown should not re-trigger justPressed
  input.handleKeyDown({ code: 'KeyW', repeat: true });
  assert.equal(input.wasActionJustPressed('moveForward'), false);

  input.handleKeyUp({ code: 'KeyW' });
  assert.equal(input.isActionDown('moveForward'), false);
  assert.equal(input.wasActionJustReleased('moveForward'), true);

  input.endFrame();
  assert.equal(input.wasActionJustReleased('moveForward'), false);
});

test('InputManager normalizes diagonal movement axes without exceeding length 1', () => {
  const input = new InputManager();
  input.handleKeyDown({ code: 'KeyW' });
  input.handleKeyDown({ code: 'KeyD' });

  const axes = input.getMovementAxes();
  const len = Math.hypot(axes.forward, axes.right);
  assert.ok(Math.abs(len - 1) < 1e-6);
  assert.ok(axes.forward > 0 && axes.right > 0);
});

test('InputManager ignores keyboard input when focused on text fields', () => {
  const input = new InputManager();
  assert.equal(isTextInputTarget({ tagName: 'INPUT', type: 'text' }), true);
  assert.equal(isTextInputTarget({ tagName: 'TEXTAREA' }), true);
  assert.equal(isTextInputTarget({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(isTextInputTarget({ tagName: 'INPUT', type: 'range' }), false);

  const handled = input.handleKeyDown({
    code: 'KeyW',
    target: { tagName: 'INPUT', type: 'text' },
  });
  assert.equal(handled, false);
  assert.equal(input.isActionDown('moveForward'), false);
});

test('InputManager accumulates and resets mouse delta on consume', () => {
  const input = new InputManager();
  input.handleMouseMove({ movementX: 12, movementY: -4, clientX: 0, clientY: 0 }, true);
  input.handleMouseMove({ movementX: 8, movementY: 6, clientX: 0, clientY: 0 }, true);

  const delta1 = input.consumeMouseDelta();
  assert.equal(delta1.dx, 20);
  assert.equal(delta1.dy, 2);

  const delta2 = input.consumeMouseDelta();
  assert.equal(delta2.dx, 0);
  assert.equal(delta2.dy, 0);
});

test('InputManager tracks keyboard camera turn (Z/C, [/]), zoom (+/-), and spell hotkeys (Q/E/R)', () => {
  const input = new InputManager();
  assert.equal(input.getCameraTurnAxis(), 0);
  assert.equal(input.getCameraZoomAxis(), 0);

  input.handleKeyDown({ code: 'KeyZ' });
  assert.equal(input.getCameraTurnAxis(), -1);
  input.handleKeyDown({ code: 'KeyC' });
  assert.equal(input.getCameraTurnAxis(), 0);
  input.handleKeyUp({ code: 'KeyZ' });
  assert.equal(input.getCameraTurnAxis(), 1);
  input.handleKeyUp({ code: 'KeyC' });
  assert.equal(input.getCameraTurnAxis(), 0);

  input.handleKeyDown({ code: 'BracketLeft' });
  assert.equal(input.getCameraTurnAxis(), -1);
  input.handleKeyUp({ code: 'BracketLeft' });
  input.handleKeyDown({ code: 'BracketRight' });
  assert.equal(input.getCameraTurnAxis(), 1);
  input.handleKeyUp({ code: 'BracketRight' });
  assert.equal(input.getCameraTurnAxis(), 0);

  // Q / E / R map cleanly to spells without moving the camera
  input.handleKeyDown({ code: 'KeyQ' });
  assert.equal(input.wasActionJustPressed('spellFlame'), true);
  assert.equal(input.getCameraTurnAxis(), 0);
  input.handleKeyDown({ code: 'KeyE' });
  assert.equal(input.wasActionJustPressed('spellPillars'), true);
  input.handleKeyDown({ code: 'KeyR' });
  assert.equal(input.wasActionJustPressed('spellNova'), true);
  input.endFrame();
  input.handleKeyUp({ code: 'KeyQ' });
  input.handleKeyUp({ code: 'KeyE' });
  input.handleKeyUp({ code: 'KeyR' });

  input.handleKeyDown({ code: 'Equal' });
  assert.equal(input.getCameraZoomAxis(), -1);
  input.handleKeyUp({ code: 'Equal' });
  input.handleKeyDown({ code: 'Minus' });
  assert.equal(input.getCameraZoomAxis(), 1);
  input.handleKeyUp({ code: 'Minus' });
  assert.equal(input.getCameraZoomAxis(), 0);
});

test('InputManager defaults mouseLook to false while keeping keyboard and zoom controls active', () => {
  const input = new InputManager();
  assert.equal(input.isMouseLookEnabled(), false);

  input.setMouseLookEnabled(true);
  assert.equal(input.isMouseLookEnabled(), true);
  input.setMouseLookEnabled(false);
  assert.equal(input.isMouseLookEnabled(), false);

  input.handleKeyDown({ code: 'ArrowUp' });
  assert.equal(input.getMovementAxes().forward, 1);

  input.handleMouseMove({ movementX: 15, movementY: -5, clientX: 10, clientY: 10 }, false);
  const delta = input.consumeMouseDelta();
  assert.equal(delta.dx, 0);
  assert.equal(delta.dy, 0);
});

