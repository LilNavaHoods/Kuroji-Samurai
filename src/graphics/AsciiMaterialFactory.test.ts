import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ASCII_WORLD_PRESET_IDS,
  ASCII_WORLD_PRESETS,
  resolveAsciiWorldPreset,
} from './asciiWorldPresets';
import { resolveSceneIdFromSearch } from '../core/GameConfig';

test('All 8 required Full-ASCII world presets exist with valid independent parameters', () => {
  const required = [
    'GROUND',
    'GRASS',
    'TREE',
    'ROCK',
    'CHARACTER',
    'CREATURE',
    'STRUCTURE',
    'EFFECT',
  ] as const;

  assert.deepEqual([...ASCII_WORLD_PRESET_IDS], [...required]);

  for (const id of required) {
    const cfg = ASCII_WORLD_PRESETS[id];
    assert.ok(cfg, `Missing preset ${id}`);
    assert.ok(cfg.density > 0);
    assert.ok(cfg.contrast > 0);
    assert.ok(cfg.gamma > 0);
    assert.ok(cfg.charScale > 0);
    assert.ok(cfg.lightIntensity > 0);
    assert.ok(cfg.lightResponse >= 0 && cfg.lightResponse <= 1);
    assert.ok(cfg.opacity > 0 && cfg.opacity <= 1);
    assert.ok(cfg.glyphVariation >= 0 && cfg.glyphVariation <= 0.6);
  }

  // Distinct visual identities across categories
  assert.notEqual(ASCII_WORLD_PRESETS.GROUND.primaryColor, ASCII_WORLD_PRESETS.GRASS.primaryColor);
  assert.notEqual(ASCII_WORLD_PRESETS.CHARACTER.primaryColor, ASCII_WORLD_PRESETS.CREATURE.primaryColor);
  assert.ok((ASCII_WORLD_PRESETS.GRASS.windStrength ?? 0) > 0);
  assert.ok((ASCII_WORLD_PRESETS.EFFECT.emissiveLift ?? 0) > 0);
});

test('resolveAsciiWorldPreset merges overrides and clamps out-of-range inputs safely', () => {
  const custom = resolveAsciiWorldPreset('ROCK', {
    density: 99,
    contrast: -5,
    opacity: 5,
    charScale: 0,
    lightResponse: 2.4,
  });

  assert.equal(custom.density, 8.0);
  assert.equal(custom.contrast, 0.3);
  assert.equal(custom.opacity, 1.0);
  assert.equal(custom.charScale, 0.05);
  assert.equal(custom.lightResponse, 1.0);
  assert.equal(custom.primaryColor, ASCII_WORLD_PRESETS.ROCK.primaryColor);
});

test('resolveSceneIdFromSearch defaults to openworld scene and routes test, survival, and openworld cleanly', () => {
  assert.equal(resolveSceneIdFromSearch(''), 'openworld');
  assert.equal(resolveSceneIdFromSearch('?foo=bar'), 'openworld');
  assert.equal(resolveSceneIdFromSearch('?scene=test'), 'test');
  assert.equal(resolveSceneIdFromSearch('?scene=TEST'), 'test');
  assert.equal(resolveSceneIdFromSearch('?scene=survival'), 'survival');
  assert.equal(resolveSceneIdFromSearch('?scene=SURVIVAL'), 'survival');
  assert.equal(resolveSceneIdFromSearch('?scene=openworld'), 'openworld');
});
