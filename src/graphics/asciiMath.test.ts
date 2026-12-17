import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ASCII_CHARSETS,
  DEFAULT_ASCII_CALIBRATION,
  DEFAULT_ASCII_RAMP,
  DEFAULT_BLOOM_CONFIG,
  FOLIAGE_GLYPH_CHARS,
  PRECISION_ATLAS_COLS,
  SEMANTIC_ASCII_ROWS,
  SEMANTIC_ATLAS_COLS,
  SEMANTIC_ATLAS_ROWS,
  SPELL_DEFINITIONS,
  SURFACE_BARK_RAMP,
  SURFACE_CRIMSON_RAMP,
  SURFACE_DASH_RAMP,
  SURFACE_FLAME_RAMP,
  SURFACE_FOOTPRINT_RAMP,
  SURFACE_GOLD_RAMP,
  SURFACE_HERO_RAMP,
  SURFACE_INDIGO_RAMP,
  SURFACE_SPELL_RAMP,
  SURFACE_STONE_RAMP,
  SURFACE_WATER_RAMP,
  WaterRippleSlot,
  applyHighlightSoftKnee,
  calibrateLuminance,
  classifyArmorZoneFromRgb,
  classifyEdgeDirectionIndex,
  computeAimYawFromPoints,
  computeAsciiGridDimensions,
  computeBrazierFlicker,
  computeChromaticPulseEnvelope,
  computeClampedSpellTarget,
  computeGlitchPulseEnvelope,
  computeLuminance,
  computeNormalizedGlbScale,
  computePointLightAttenuation,
  computeSpellZoomMultiplier,
  createInitialSpellCooldowns,
  evaluateWaterRippleAmplitude,
  getCharsetSemanticRows,
  mapClipNameToStateKey,
  mapLuminanceToChar,
  mapLuminanceToGlyphBand,
  mapLuminanceToGlyphIndex,
  pushWaterRipple,
  stepSpellCooldowns,
  triggerSpellCooldown,
  worldToChunkCoords,
  wrapToroidalCoord,
} from './asciiMath';

test('computeLuminance uses Rec.709 weights and clamps negatives', () => {
  assert.equal(computeLuminance(0, 0, 0), 0);
  assert.ok(Math.abs(computeLuminance(1, 1, 1) - 1) < 1e-6);
  assert.ok(computeLuminance(0, 1, 0) > computeLuminance(1, 0, 0));
  assert.ok(computeLuminance(1, 0, 0) > computeLuminance(0, 0, 1));
  assert.equal(computeLuminance(-0.5, 0, 0), 0);
});

test('calibrateLuminance applies gamma and contrast within [0, 1]', () => {
  assert.equal(calibrateLuminance(0, 0.9, 1.25), 0);
  assert.equal(calibrateLuminance(1, 0.9, 1.25), 1);
  const boosted = calibrateLuminance(0.5, 0.85, 1.25);
  assert.ok(boosted > 0.5 && boosted <= 1);
});

test('applyHighlightSoftKnee compresses bright peaks smoothly to preserve internal glyph detail', () => {
  assert.equal(applyHighlightSoftKnee(0, 0.5), 0);
  const mid = applyHighlightSoftKnee(0.55, 0.5);
  const high = applyHighlightSoftKnee(0.95, 0.5);
  const hdr = applyHighlightSoftKnee(1.8, 0.5);
  assert.ok(mid > 0.55 && mid < high);
  assert.ok(high < 0.98, 'high SDR values stay below flat top-glyph blowout');
  assert.ok(hdr > high && hdr <= 1.0);
});

test('mapLuminanceToGlyphIndex maps edges and midpoint deterministically', () => {
  const len = DEFAULT_ASCII_RAMP.length;
  assert.equal(mapLuminanceToGlyphIndex(0, len), 0);
  assert.equal(mapLuminanceToGlyphIndex(1, len), len - 1);
  assert.equal(mapLuminanceToChar(0), ' ');
  assert.equal(mapLuminanceToChar(1), '@');
  assert.equal(mapLuminanceToChar(0.52), '+');
});

test('mapLuminanceToGlyphBand constrains indices cleanly within preset bands', () => {
  assert.equal(mapLuminanceToGlyphBand(0, 2, 18, 24), 2);
  assert.equal(mapLuminanceToGlyphBand(1, 2, 18, 24), 18);
  assert.equal(mapLuminanceToGlyphBand(0.5, 2, 18, 24), 10);
  assert.equal(mapLuminanceToGlyphBand(1, 0, 99, 24), 23);
});

test('computePointLightAttenuation falls off smoothly and zeroes beyond maxDistance', () => {
  assert.equal(computePointLightAttenuation(0, 10, 1.5), 1);
  const mid = computePointLightAttenuation(5, 10, 1.5);
  assert.ok(mid > 0 && mid < 1);
  assert.equal(computePointLightAttenuation(10, 10, 1.5), 0);
  assert.equal(computePointLightAttenuation(15, 10, 1.5), 0);
});

test('computeAsciiGridDimensions calculates cols, rows, and total cells including Micro-HD default', () => {
  const grid = computeAsciiGridDimensions(1440, 900, 8, 12);
  assert.equal(grid.cols, 180);
  assert.equal(grid.rows, 75);
  assert.equal(grid.totalCells, 13500);

  const microHd = computeAsciiGridDimensions(
    1440,
    900,
    DEFAULT_ASCII_CALIBRATION.cellWidth,
    DEFAULT_ASCII_CALIBRATION.cellHeight
  );
  assert.ok(microHd.cols >= 400, `expected >= 400 cols, got ${microHd.cols}`);
  assert.ok(microHd.rows >= 180, `expected >= 180 rows, got ${microHd.rows}`);
});

test('worldToChunkCoords handles positive and negative coordinates for 32x32 chunks', () => {
  assert.deepEqual(worldToChunkCoords(0, 0, 32), { chunkX: 0, chunkZ: 0 });
  assert.deepEqual(worldToChunkCoords(31.9, 15, 32), { chunkX: 0, chunkZ: 0 });
  assert.deepEqual(worldToChunkCoords(32, 0, 32), { chunkX: 1, chunkZ: 0 });
  assert.deepEqual(worldToChunkCoords(-0.1, -33, 32), { chunkX: -1, chunkZ: -2 });
});

test('SEMANTIC_ASCII_ROWS defines 5 rows x 16 cols with space prefix and directional edges', () => {
  assert.equal(SEMANTIC_ASCII_ROWS.length, SEMANTIC_ATLAS_ROWS);
  assert.equal(SEMANTIC_ATLAS_ROWS, 5);
  assert.equal(SEMANTIC_ATLAS_COLS, 16);
  for (let r = 0; r < 4; r++) {
    assert.equal(SEMANTIC_ASCII_ROWS[r].length, SEMANTIC_ATLAS_COLS);
    assert.equal(SEMANTIC_ASCII_ROWS[r][0], ' ');
  }
  assert.equal(SEMANTIC_ASCII_ROWS[4].slice(0, 4), '|_/\\');
});

test('multi-charset definitions and foliage glyph sheet are properly structured', () => {
  assert.ok(ASCII_CHARSETS.precision.length >= 24);
  assert.equal(ASCII_CHARSETS.precision[0], ' ');
  assert.equal(ASCII_CHARSETS.classic[0], ' ');
  assert.equal(ASCII_CHARSETS.minimal[0], ' ');
  assert.equal(ASCII_CHARSETS.blocks[0], ' ');

  const prec = getCharsetSemanticRows('precision');
  assert.equal(prec.rows.length, 5);
  assert.equal(prec.activeCols, 32);
  assert.equal(prec.rows[4].slice(0, 4), '|_/\\');

  const blocks = getCharsetSemanticRows('blocks');
  assert.equal(blocks.rows.length, 5);
  assert.equal(blocks.activeCols, ASCII_CHARSETS.blocks.length);

  assert.equal(FOLIAGE_GLYPH_CHARS[0], 'I');
  assert.equal(FOLIAGE_GLYPH_CHARS[1], '|');
  assert.equal(FOLIAGE_GLYPH_CHARS[2], 'i');
});

test('classifyEdgeDirectionIndex maps Sobel gradients to |, _, /, \\ indices', () => {
  assert.equal(classifyEdgeDirectionIndex(1, 0), 0); // vertical contour '|'
  assert.equal(classifyEdgeDirectionIndex(0, 1), 1); // horizontal contour '_'
  assert.equal(classifyEdgeDirectionIndex(1, -1), 2); // slash '/'
  assert.equal(classifyEdgeDirectionIndex(1, 1), 3); // backslash '\'
});

test('computeGlitchPulseEnvelope rises quickly and decays smoothly over 0.35s', () => {
  assert.equal(computeGlitchPulseEnvelope(-0.1, 0.35), 0);
  assert.equal(computeGlitchPulseEnvelope(0.35, 0.35), 0);
  const peak = computeGlitchPulseEnvelope(0.05, 0.35);
  const tail = computeGlitchPulseEnvelope(0.28, 0.35);
  assert.ok(peak > 0.7 && peak <= 1);
  assert.ok(tail > 0 && tail < peak);
});

test('SURFACE_* glyph ramps expose space-prefixed character palettes for hero, stone, water, dash, flame', () => {
  assert.equal(SURFACE_HERO_RAMP[0], ' ');
  assert.ok(SURFACE_HERO_RAMP.includes('@') && SURFACE_HERO_RAMP.includes('H'));
  assert.equal(SURFACE_STONE_RAMP[0], ' ');
  assert.ok(SURFACE_STONE_RAMP.includes('c') && SURFACE_STONE_RAMP.includes('0'));
  assert.equal(SURFACE_WATER_RAMP[0], ' ');
  assert.ok(SURFACE_WATER_RAMP.includes('#') && SURFACE_WATER_RAMP.includes('G'));
  assert.equal(SURFACE_DASH_RAMP, ' ZSMN');
  assert.equal(SURFACE_FLAME_RAMP[0], ' ');
  assert.ok(SURFACE_FLAME_RAMP.includes('*') && SURFACE_FLAME_RAMP.includes('#'));
});

test('computeAimYawFromPoints aligns yaw with target XZ vector and rejects zero-length deltas', () => {
  assert.equal(computeAimYawFromPoints(2, 3, 2, 3), null);
  assert.ok(Math.abs((computeAimYawFromPoints(0, 0, 0, 5) ?? 99) - 0) < 1e-6);
  assert.ok(Math.abs((computeAimYawFromPoints(0, 0, 5, 0) ?? 99) - Math.PI * 0.5) < 1e-6);
  assert.ok(Math.abs((computeAimYawFromPoints(0, 0, -5, 0) ?? 99) + Math.PI * 0.5) < 1e-6);
});

test('pushWaterRipple wraps ring indices and evaluateWaterRippleAmplitude tracks expanding ring crest', () => {
  const ring: WaterRippleSlot[] = Array.from({ length: 4 }, () => ({
    x: 0,
    z: 0,
    startTime: -100,
    strength: 0,
  }));
  let nextIdx = 0;
  for (let i = 0; i < 6; i++) {
    nextIdx = pushWaterRipple(ring, nextIdx, i, 0, i * 0.2, 1.0);
  }
  assert.equal(nextIdx, 2);
  assert.equal(ring[0].x, 4);
  assert.equal(ring[1].x, 5);

  const single: WaterRippleSlot[] = [{ x: 0, z: 0, startTime: 1.0, strength: 1.0 }];
  // At elapsedTime = 1.4, wave radius = 0.4 * 2.75 + 0.14 = 1.24
  const atCrest = evaluateWaterRippleAmplitude(1.24, 0, 1.4, single);
  const farAway = evaluateWaterRippleAmplitude(6.0, 0, 1.4, single);
  const expired = evaluateWaterRippleAmplitude(1.24, 0, 3.0, single);
  assert.ok(atCrest > 0.5, `expected strong crest amplitude, got ${atCrest}`);
  assert.ok(farAway < 0.05, `expected near-zero far amplitude, got ${farAway}`);
  assert.equal(expired, 0);
});

test('all legacy asciiMath exports remain intact alongside Grainrad integration', () => {
  assert.equal(PRECISION_ATLAS_COLS, 32);
  assert.equal(SURFACE_BARK_RAMP[0], ' ');
  assert.equal(SURFACE_CRIMSON_RAMP[0], ' ');
  assert.equal(SURFACE_INDIGO_RAMP[0], ' ');
  assert.equal(SURFACE_GOLD_RAMP[0], ' ');
  assert.equal(SURFACE_FOOTPRINT_RAMP[0], ' ');
  assert.equal(SURFACE_SPELL_RAMP[0], ' ');
  assert.ok(DEFAULT_BLOOM_CONFIG.threshold > 0);
  assert.equal(typeof wrapToroidalCoord(10, 0, 8), 'number');
  assert.equal(classifyArmorZoneFromRgb(0.85, 0.12, 0.12), 'crimson');
  assert.ok(computeNormalizedGlbScale(2.0, 1.85) > 0);
  assert.equal(mapClipNameToStateKey('Run_Forward'), 'run');
  assert.ok('flameCurtain' in SPELL_DEFINITIONS);
  const cd = createInitialSpellCooldowns();
  assert.equal(triggerSpellCooldown(cd, 'flameCurtain'), true);
  assert.equal(typeof stepSpellCooldowns(cd, 0.1), 'boolean');
  assert.ok(computeClampedSpellTarget(0, 0, 10, 0, 5, 0).x <= 5);
  assert.ok(computeChromaticPulseEnvelope(0.05, 0.28) > 0);
  assert.ok(computeBrazierFlicker(1.2, 0.5) > 0);
  assert.ok(computeSpellZoomMultiplier(12, 16) > 0);
});
