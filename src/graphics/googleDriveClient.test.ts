import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDriveListQuery,
  createKurojiPresetJson,
  formatDriveFileSize,
  parseKurojiDrivePresetPayload,
} from '../../lib/googleDriveClient';
import { getGrainradPresetSettings } from './grainradPresets';

describe('googleDriveClient — Query Builder, Serialization & Formatting', () => {
  it('buildDriveListQuery escapes quotes/backslashes and filters presets cleanly', () => {
    assert.equal(buildDriveListQuery('', false), 'trashed = false');
    assert.equal(
      buildDriveListQuery("ronin's\\preset", false),
      "trashed = false and name contains 'ronin\\'s\\\\preset'"
    );
    assert.equal(
      buildDriveListQuery('dark', true),
      "trashed = false and name contains 'dark' and (mimeType = 'application/json' or name contains '.json')"
    );
  });

  it('createKurojiPresetJson and parseKurojiDrivePresetPayload round-trip valid presets and reject invalid JSON', () => {
    const preset = getGrainradPresetSettings('monochrome_dither');
    preset.monochromeTint = 'jade';
    const raw = createKurojiPresetJson(preset, 'PURE_ASCII');

    const parsed = parseKurojiDrivePresetPayload(raw);
    assert.ok(parsed);
    assert.equal(parsed.renderMode, 'PURE_ASCII');
    assert.equal(parsed.settings.presetId, 'monochrome_dither');
    assert.equal(parsed.settings.monochromeTint, 'jade');

    // Also supports direct raw GrainradSettings JSON objects
    const direct = parseKurojiDrivePresetPayload(
      JSON.stringify({ presetId: 'color_ascii', asciiScale: 99 })
    );
    assert.ok(direct);
    assert.equal(direct.settings.presetId, 'color_ascii');
    assert.equal(direct.settings.asciiScale, 14.0);

    // Rejects unrelated or malformed payloads safely
    assert.equal(parseKurojiDrivePresetPayload('{bad json'), null);
    assert.equal(parseKurojiDrivePresetPayload(JSON.stringify({ hello: 'world' })), null);
    assert.equal(parseKurojiDrivePresetPayload('[]'), null);
  });

  it('formatDriveFileSize formats bytes, KB, MB, and handles missing values', () => {
    assert.equal(formatDriveFileSize(undefined), '—');
    assert.equal(formatDriveFileSize('512'), '512 B');
    assert.equal(formatDriveFileSize('2048'), '2.0 KB');
    assert.equal(formatDriveFileSize(String(2 * 1024 * 1024)), '2.00 MB');
  });
});
