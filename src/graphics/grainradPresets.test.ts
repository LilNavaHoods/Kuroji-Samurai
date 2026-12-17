import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  GRAINRAD_CHARACTER_SETS,
  GRAINRAD_COLOR_MODE_INDEX,
  GRAINRAD_DITHER_ALGO_INDEX,
  GRAINRAD_MONO_TINT_RGB,
  GRAINRAD_PRESETS,
  GRAINRAD_RENDER_MODE_INDEX,
  computeGrainradCellSize,
  getGrainradPresetSettings,
  sampleBayer4x4,
  sanitizeGrainradSettings,
  selectStabilizedGlyphIndex,
  sortGlyphsByDensity,
  type GrainradCharsetId,
  type GrainradPresetId,
  type GrainradSettings,
} from './grainradPresets';

describe('grainradPresets — Presets, Charsets & Sanitization', () => {
  it('defines all 7 required presets with valid in-range parameters and all 5 calibrated charsets', () => {
    const expectedPresets: GrainradPresetId[] = [
      'dark_fantasy',
      'grainrad_classic',
      'high_density',
      'cinematic',
      'monochrome_dither',
      'high_contrast',
      'color_ascii',
    ];
    assert.deepEqual(Object.keys(GRAINRAD_PRESETS).sort(), [...expectedPresets].sort());

    for (const presetId of expectedPresets) {
      const preset = GRAINRAD_PRESETS[presetId];
      assert.equal(preset.presetId, presetId);
      assert.ok(preset.asciiScale >= 3.0 && preset.asciiScale <= 14.0);
      assert.ok(preset.characterSpacing >= 0.75 && preset.characterSpacing <= 1.4);
      assert.ok(preset.outputWidth >= 80 && preset.outputWidth <= 440);
      assert.ok(preset.characterSetId in GRAINRAD_CHARACTER_SETS);
      assert.ok(preset.colorMode in GRAINRAD_COLOR_MODE_INDEX);
      assert.ok(preset.renderMode in GRAINRAD_RENDER_MODE_INDEX);
      assert.ok(preset.ditherAlgorithm in GRAINRAD_DITHER_ALGO_INDEX);
      assert.ok(preset.monochromeTint in GRAINRAD_MONO_TINT_RGB);
      // Presets must round-trip identically through sanitizeGrainradSettings
      assert.deepEqual(sanitizeGrainradSettings(preset), preset);
    }

    const expectedCharsets: GrainradCharsetId[] = [
      'grainrad',
      'dense',
      'classic',
      'blocks',
      'runic',
    ];
    assert.deepEqual(Object.keys(GRAINRAD_CHARACTER_SETS).sort(), [...expectedCharsets].sort());

    for (const charsetId of expectedCharsets) {
      const def = GRAINRAD_CHARACTER_SETS[charsetId];
      assert.equal(def.id, charsetId);
      assert.ok(def.label.length > 0);
      assert.equal(def.chars[0], ' ', `charset ${charsetId} must start with space`);
      assert.ok(def.chars.length >= 10, `charset ${charsetId} must have at least 10 glyphs`);
    }

    // getGrainradPresetSettings returns independent clones and falls back to dark_fantasy
    const cloneA = getGrainradPresetSettings('cinematic');
    cloneA.asciiScale = 9.9;
    assert.notEqual(GRAINRAD_PRESETS.cinematic.asciiScale, 9.9);
    assert.deepEqual(
      getGrainradPresetSettings('nonexistent_preset' as GrainradPresetId),
      GRAINRAD_PRESETS.dark_fantasy
    );
  });

  it('sanitizeGrainradSettings clamps out-of-range values, guards NaN/Infinity, and falls back to dark_fantasy', () => {
    assert.deepEqual(sanitizeGrainradSettings(undefined), GRAINRAD_PRESETS.dark_fantasy);
    assert.deepEqual(sanitizeGrainradSettings(null), GRAINRAD_PRESETS.dark_fantasy);

    const lowClamped = sanitizeGrainradSettings({
      presetId: 'unknown_id' as GrainradPresetId,
      asciiScale: -5,
      characterSpacing: 0.1,
      outputWidth: 10,
      brightness: -10,
      contrast: 0,
      saturation: -3,
      hue: -999,
      sharpness: -2,
      gamma: 0.01,
      ditheringIntensity: -1,
      edgeDetectionIntensity: -0.5,
      backgroundIntensity: -0.2,
      temporalStability: -1,
      bloomIntensity: -5,
    });
    assert.equal(lowClamped.presetId, 'dark_fantasy');
    assert.equal(lowClamped.asciiScale, 3.0);
    assert.equal(lowClamped.characterSpacing, 0.75);
    assert.equal(lowClamped.outputWidth, 80);
    assert.equal(lowClamped.brightness, -0.35);
    assert.equal(lowClamped.contrast, 0.6);
    assert.equal(lowClamped.saturation, 0);
    assert.equal(lowClamped.hue, -180);
    assert.equal(lowClamped.sharpness, 0);
    assert.equal(lowClamped.gamma, 0.5);
    assert.equal(lowClamped.ditheringIntensity, 0);
    assert.equal(lowClamped.edgeDetectionIntensity, 0);
    assert.equal(lowClamped.backgroundIntensity, 0);
    assert.equal(lowClamped.temporalStability, 0);
    assert.equal(lowClamped.bloomIntensity, 0);

    const highClamped = sanitizeGrainradSettings({
      presetId: 'color_ascii',
      asciiScale: 99,
      characterSpacing: 9.5,
      outputWidth: 1200,
      brightness: 4,
      contrast: 10,
      saturation: 9,
      hue: 540,
      sharpness: 8,
      gamma: 9,
      ditheringIntensity: 5,
      edgeDetectionIntensity: 9,
      backgroundIntensity: 2,
      temporalStability: 2,
      bloomIntensity: 7,
    });
    assert.equal(highClamped.presetId, 'color_ascii');
    assert.equal(highClamped.asciiScale, 14.0);
    assert.equal(highClamped.characterSpacing, 1.4);
    assert.equal(highClamped.outputWidth, 440);
    assert.equal(highClamped.brightness, 0.35);
    assert.equal(highClamped.contrast, 2.2);
    assert.equal(highClamped.saturation, 2.2);
    assert.equal(highClamped.hue, 180);
    assert.equal(highClamped.sharpness, 2.0);
    assert.equal(highClamped.gamma, 2.2);
    assert.equal(highClamped.ditheringIntensity, 1.0);
    assert.equal(highClamped.edgeDetectionIntensity, 1.5);
    assert.equal(highClamped.backgroundIntensity, 0.45);
    assert.equal(highClamped.temporalStability, 0.92);
    assert.equal(highClamped.bloomIntensity, 1.2);

    const nanGuarded = sanitizeGrainradSettings({
      presetId: 'high_density',
      asciiScale: Number.NaN,
      characterSpacing: Number.POSITIVE_INFINITY,
      outputWidth: Number.NEGATIVE_INFINITY,
      brightness: Number.NaN,
      contrast: Number.NaN,
      gamma: Number.NaN,
      temporalStability: Number.NaN,
      colorMode: 'invalid_color' as GrainradSettings['colorMode'],
      renderMode: 'invalid_render' as GrainradSettings['renderMode'],
      ditherAlgorithm: 'invalid_dither' as GrainradSettings['ditherAlgorithm'],
      characterSetId: 'invalid_charset' as GrainradCharsetId,
      monochromeTint: 'invalid_tint' as GrainradSettings['monochromeTint'],
    });
    assert.equal(nanGuarded.asciiScale, GRAINRAD_PRESETS.high_density.asciiScale);
    assert.equal(nanGuarded.characterSpacing, GRAINRAD_PRESETS.high_density.characterSpacing);
    assert.equal(nanGuarded.outputWidth, GRAINRAD_PRESETS.high_density.outputWidth);
    assert.equal(nanGuarded.brightness, GRAINRAD_PRESETS.high_density.brightness);
    assert.equal(nanGuarded.contrast, GRAINRAD_PRESETS.high_density.contrast);
    assert.equal(nanGuarded.gamma, GRAINRAD_PRESETS.high_density.gamma);
    assert.equal(nanGuarded.temporalStability, GRAINRAD_PRESETS.high_density.temporalStability);
    assert.equal(nanGuarded.colorMode, GRAINRAD_PRESETS.high_density.colorMode);
    assert.equal(nanGuarded.renderMode, GRAINRAD_PRESETS.high_density.renderMode);
    assert.equal(nanGuarded.ditherAlgorithm, GRAINRAD_PRESETS.high_density.ditherAlgorithm);
    assert.equal(nanGuarded.characterSetId, GRAINRAD_PRESETS.high_density.characterSetId);
    assert.equal(nanGuarded.monochromeTint, GRAINRAD_PRESETS.high_density.monochromeTint);
  });
});

describe('grainradPresets — Bayer 4x4, Glyph Density & Temporal Stability', () => {
  it('sampleBayer4x4 covers all 16 distinct levels in [0, 1), is periodic mod 4, and handles negative coords', () => {
    const levels = new Set<number>();
    for (let y = 0; y < 4; y++) {
      for (let x = 0; x < 4; x++) {
        const val = sampleBayer4x4(x, y);
        assert.ok(val >= 0 && val < 1, `expected [0, 1), got ${val}`);
        levels.add(Math.round(val * 16));
      }
    }
    assert.equal(levels.size, 16);
    for (let i = 0; i < 16; i++) {
      assert.ok(levels.has(i), `missing Bayer level ${i}/16`);
    }

    // Periodicity mod 4 across positive and negative coordinates
    for (let y = -12; y <= 12; y++) {
      for (let x = -12; x <= 12; x++) {
        assert.equal(sampleBayer4x4(x, y), sampleBayer4x4(x + 4, y));
        assert.equal(sampleBayer4x4(x, y), sampleBayer4x4(x, y + 4));
        assert.equal(sampleBayer4x4(x, y), sampleBayer4x4(x - 8, y - 12));
      }
    }

    // Negative coordinate wrap check: (-1, -1) === (3, 3)
    assert.equal(sampleBayer4x4(-1, -1), sampleBayer4x4(3, 3));
    assert.equal(sampleBayer4x4(-4, -8), sampleBayer4x4(0, 0));
  });

  it('sortGlyphsByDensity always anchors space at index 0 and sorts strictly by ascending ink density', () => {
    const sorted = sortGlyphsByDensity([
      { char: '@', density: 0.72 },
      { char: '.', density: 0.08 },
      { char: ' ', density: 0.99 },
      { char: '#', density: 0.56 },
      { char: ':', density: 0.14 },
      { char: 'x', density: 0.31 },
    ]);

    assert.equal(sorted[0].char, ' ');
    assert.equal(sorted[0].density, 0);
    assert.deepEqual(
      sorted.map((g) => g.char),
      [' ', '.', ':', 'x', '#', '@']
    );

    for (let i = 1; i < sorted.length; i++) {
      assert.ok(
        sorted[i].density >= sorted[i - 1].density,
        `expected non-decreasing density at index ${i}`
      );
    }
  });

  it('selectStabilizedGlyphIndex suppresses micro-jitter via hysteresis yet responds immediately to large luminance jumps', () => {
    const glyphCount = 21; // maxIndex = 20, step = 0.05 per glyph
    const prevIndex = 10; // exact luminance = 0.50

    // With temporal stability = 0.60, hysteresisHalfBand = 0.5 + 0.60 * 0.45 = 0.77 glyph steps (~0.0385 luma)
    // A small luminance jitter (+0.032 -> continuous 10.64) would normally round to 11,
    // but hysteresis holds prevIndex = 10 to eliminate character flicker.
    assert.equal(selectStabilizedGlyphIndex(0.532, prevIndex, glyphCount, 0.6), prevIndex);
    assert.equal(selectStabilizedGlyphIndex(0.468, prevIndex, glyphCount, 0.6), prevIndex);

    // With stability = 0, micro-variation immediately advances to index 11
    assert.equal(selectStabilizedGlyphIndex(0.532, prevIndex, glyphCount, 0.0), 11);

    // Large luminance jump (e.g., slash flash or sudden shadow) responds immediately even at high stability
    assert.equal(selectStabilizedGlyphIndex(0.95, prevIndex, glyphCount, 0.85), 19);
    assert.equal(selectStabilizedGlyphIndex(0.05, prevIndex, glyphCount, 0.85), 1);
  });

  it('computeGrainradCellSize preserves cellH === cellW * 1.32, enforces cellW >= 3.0, and responds to width/scale/spacing', () => {
    const base = computeGrainradCellSize(1440, 1440, {
      outputWidth: 280,
      asciiScale: 6.0,
      characterSpacing: 1.0,
    });
    assert.ok(base.cellW >= 3.0);
    assert.ok(Math.abs(base.cellH - base.cellW * 1.32) < 1e-9);

    // Minimum floor check even under tiny viewport & extreme compression
    const floored = computeGrainradCellSize(320, 320, {
      outputWidth: 440,
      asciiScale: 3.0,
      characterSpacing: 0.75,
    });
    assert.equal(floored.cellW, 3.0);
    assert.ok(Math.abs(floored.cellH - floored.cellW * 1.32) < 1e-9);

    // Higher outputWidth => smaller cells (denser columns)
    const denserCols = computeGrainradCellSize(1440, 1440, {
      outputWidth: 420,
      asciiScale: 6.0,
      characterSpacing: 1.0,
    });
    assert.ok(denserCols.cellW < base.cellW);

    // Higher asciiScale => larger cells
    const largerScale = computeGrainradCellSize(1440, 1440, {
      outputWidth: 280,
      asciiScale: 10.0,
      characterSpacing: 1.0,
    });
    assert.ok(largerScale.cellW > base.cellW);

    // Higher characterSpacing => wider cells proportionally
    const widerSpacing = computeGrainradCellSize(1440, 1440, {
      outputWidth: 280,
      asciiScale: 6.0,
      characterSpacing: 1.25,
    });
    assert.ok(widerSpacing.cellW > base.cellW);
    assert.ok(Math.abs(widerSpacing.cellW / base.cellW - 1.25) < 1e-9);
    assert.ok(Math.abs(widerSpacing.cellH - widerSpacing.cellW * 1.32) < 1e-9);
  });
});
