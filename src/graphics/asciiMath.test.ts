import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ASCII_CHARSETS,
  DEFAULT_ASCII_CALIBRATION,
  DEFAULT_ASCII_RAMP,
  FOLIAGE_GLYPH_CHARS,
  SEMANTIC_ASCII_ROWS,
  SEMANTIC_ATLAS_COLS,
  SEMANTIC_ATLAS_ROWS,
  applyHighlightSoftKnee,
  calibrateLuminance,
  classifyEdgeDirectionIndex,
  computeAsciiGridDimensions,
  computeGlitchPulseEnvelope,
  computeLuminance,
  computePointLightAttenuation,
  getCharsetSemanticRows,
  mapLuminanceToChar,
  mapLuminanceToGlyphBand,
  mapLuminanceToGlyphIndex,
  worldToChunkCoords,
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
