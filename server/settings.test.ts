import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_RETRIEVAL_SETTINGS, normalizeRetrievalSettings, readRetrievalSettings, writeRetrievalSettings,
} from './settings';

let directory = '';

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'concur-settings-'));
  process.env.DATA_DIR = directory;
});
afterEach(() => { rmSync(directory, { recursive: true, force: true }); });

describe('retrieval settings', () => {
  it('returns the documented defaults when nothing is saved', () => {
    expect(readRetrievalSettings('us-uat')).toEqual(DEFAULT_RETRIEVAL_SETTINGS);
  });

  it('round-trips a saved value per entity', () => {
    writeRetrievalSettings('us-uat', { lookbackDays: 30, maxReports: 25, maxRequests: 500, candidateCountry: 'de', scanReports: false, listItems: true });
    expect(readRetrievalSettings('us-uat')).toEqual({
      lookbackDays: 30, maxReports: 25, maxRequests: 500, candidateCountry: 'DE', scanReports: false, listItems: true,
    });
    // Another entity keeps its own file.
    expect(readRetrievalSettings('eu-uat')).toEqual(DEFAULT_RETRIEVAL_SETTINGS);
  });

  it('coerces out-of-range and mistyped values instead of storing them', () => {
    // An out-of-range number falls back rather than clamping, matching bounded()
    // elsewhere; a country is trimmed to the two-letter code it must be.
    const settings = normalizeRetrievalSettings({
      lookbackDays: 9_999, maxReports: 0, maxRequests: 'abc', candidateCountry: ' austria ', scanReports: 'yes', listItems: 1,
    });
    expect(settings.lookbackDays).toBe(DEFAULT_RETRIEVAL_SETTINGS.lookbackDays);
    expect(settings.maxReports).toBe(DEFAULT_RETRIEVAL_SETTINGS.maxReports);
    expect(settings.maxRequests).toBe(DEFAULT_RETRIEVAL_SETTINGS.maxRequests);
    expect(settings.candidateCountry).toBe('AU');
    // Only an explicit false disables the report search; anything else keeps it.
    expect(settings.scanReports).toBe(true);
    // Only an explicit true enables list items, because they are expensive.
    expect(settings.listItems).toBe(false);
  });

  it('falls back to the defaults when the saved file is unreadable', () => {
    writeRetrievalSettings('us-uat', { lookbackDays: 30 });
    const path = join(directory, 'us-uat', 'settings.json');
    // Corrupt the file the way a half-written snapshot would look.
    require('node:fs').writeFileSync(path, '{not json', 'utf-8');
    expect(readRetrievalSettings('us-uat')).toEqual(DEFAULT_RETRIEVAL_SETTINGS);
  });
});
