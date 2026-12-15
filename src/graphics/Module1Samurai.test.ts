import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SURFACE_CRIMSON_RAMP,
  SURFACE_FOOTPRINT_RAMP,
  SURFACE_GOLD_RAMP,
  SURFACE_INDIGO_RAMP,
  classifyArmorZoneFromRgb,
  computeNormalizedGlbScale,
  mapClipNameToStateKey,
} from './asciiMath';
import {
  ASCII_MATERIAL_PRESETS,
  ASCII_MATERIAL_PRESET_IDS,
} from './asciiWorldPresets';

test('Module 1: all 4 Samurai multi-zone armor presets are registered with distinct palettes', () => {
  const requiredPresets = [
    'samuraiCrimsonLacquer',
    'samuraiIndigoSteel',
    'samuraiAgedGold',
    'samuraiDarkIron',
  ] as const;

  for (const id of requiredPresets) {
    assert.ok(
      ASCII_MATERIAL_PRESET_IDS.includes(id),
      `Expected preset "${id}" in ASCII_MATERIAL_PRESET_IDS`
    );
    const preset = ASCII_MATERIAL_PRESETS[id];
    assert.ok(preset, `Preset "${id}" must exist in ASCII_MATERIAL_PRESETS`);
    assert.ok(preset.density > 0 && preset.uvTileScale && preset.uvTileScale[0] > 0);
  }

  // Verify distinct hue identities: crimson > red, indigo > blue, gold > warm yellow
  const crimson = ASCII_MATERIAL_PRESETS.samuraiCrimsonLacquer;
  const indigo = ASCII_MATERIAL_PRESETS.samuraiIndigoSteel;
  const gold = ASCII_MATERIAL_PRESETS.samuraiAgedGold;

  assert.ok(((crimson.primaryColor >> 16) & 0xff) > ((crimson.primaryColor >> 8) & 0xff));
  assert.ok((indigo.primaryColor & 0xff) > ((indigo.primaryColor >> 16) & 0xff));
  assert.ok(((gold.primaryColor >> 16) & 0xff) > 0xd0);
  assert.ok(((gold.primaryColor >> 8) & 0xff) > 0xa0);
});

test('Module 1: Samurai glyph ramps start with blank space and carry signature ASCII characters', () => {
  assert.equal(SURFACE_CRIMSON_RAMP[0], ' ');
  assert.ok(SURFACE_CRIMSON_RAMP.includes('#') && SURFACE_CRIMSON_RAMP.includes('%') && SURFACE_CRIMSON_RAMP.includes('$'));

  assert.equal(SURFACE_INDIGO_RAMP[0], ' ');
  assert.ok(SURFACE_INDIGO_RAMP.includes('X') && SURFACE_INDIGO_RAMP.includes('='));

  assert.equal(SURFACE_GOLD_RAMP[0], ' ');
  assert.ok(SURFACE_GOLD_RAMP.includes('+') && SURFACE_GOLD_RAMP.includes(':'));

  assert.equal(SURFACE_FOOTPRINT_RAMP[0], ' ');
  assert.ok(SURFACE_FOOTPRINT_RAMP.includes('0') && SURFACE_FOOTPRINT_RAMP.includes('8') && SURFACE_FOOTPRINT_RAMP.includes('$'));
});

test('Module 1: classifyArmorZoneFromRgb accurately separates crimson, indigo, gold, and iron zones', () => {
  assert.equal(classifyArmorZoneFromRgb(0.78, 0.14, 0.10), 'crimson');
  assert.equal(classifyArmorZoneFromRgb(0.10, 0.28, 0.68), 'indigo');
  assert.equal(classifyArmorZoneFromRgb(0.95, 0.76, 0.24), 'gold');
  assert.equal(classifyArmorZoneFromRgb(0.18, 0.20, 0.22), 'iron');
  assert.equal(classifyArmorZoneFromRgb(0.05, 0.05, 0.06), 'iron');
});

test('Module 1: computeNormalizedGlbScale normalizes arbitrary Blender/Mixamo heights to 1.85m', () => {
  assert.ok(Math.abs(computeNormalizedGlbScale(185, 1.85) - 0.01) < 1e-6);
  assert.ok(Math.abs(computeNormalizedGlbScale(1.85, 1.85) - 1.0) < 1e-6);
  assert.ok(Math.abs(computeNormalizedGlbScale(3.7, 1.85) - 0.5) < 1e-6);
  assert.equal(computeNormalizedGlbScale(0, 1.85), 1.0);
  assert.equal(computeNormalizedGlbScale(-5, 1.85), 1.0);
  assert.equal(computeNormalizedGlbScale(Number.NaN, 1.85), 1.0);
});

test('Module 1: mapClipNameToStateKey maps Mixamo & Blender clip names to Kuroji animation slots', () => {
  assert.equal(mapClipNameToStateKey('Sword And Shield Idle'), 'idle');
  assert.equal(mapClipNameToStateKey('mixamorig|Walk_Forward'), 'walk');
  assert.equal(mapClipNameToStateKey('Sprint_Fast_Loop'), 'run');
  assert.equal(mapClipNameToStateKey('Jump_Up_01'), 'jump');
  assert.equal(mapClipNameToStateKey('Dodge_Roll_Fwd'), 'dash');
  assert.equal(mapClipNameToStateKey('Katana_Slash_Combo_1'), 'attack');
  assert.equal(mapClipNameToStateKey('Magic_Spell_Cast'), 'cast');
  assert.equal(mapClipNameToStateKey('Unknown_Prop_Clip'), null);
});
