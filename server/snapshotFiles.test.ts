import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CorruptSnapshotError, readJsonSnapshot, setSnapshotRenameForTests, writeJsonSnapshot } from './snapshotFiles';

const directories: string[] = [];

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'concur-snapshot-'));
  directories.push(directory);
  return directory;
}

afterEach(() => {
  vi.restoreAllMocks();
  setSnapshotRenameForTests();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe('snapshot files', () => {
  it('returns null only when the snapshot is absent', () => {
    expect(readJsonSnapshot(join(temporaryDirectory(), 'missing.json'))).toBeNull();
  });

  it('reports malformed JSON instead of treating it as a cache miss', () => {
    const file = join(temporaryDirectory(), 'broken.json');
    writeFileSync(file, '{partial');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(() => readJsonSnapshot(file)).toThrow(CorruptSnapshotError);
  });

  it('atomically replaces a snapshot and leaves no temporary file', () => {
    const directory = temporaryDirectory();
    const file = join(directory, 'nested', 'snapshot.json');
    writeJsonSnapshot(file, { count: 2 }, true);
    expect(JSON.parse(readFileSync(file, 'utf-8'))).toEqual({ count: 2 });
    expect(existsSync(`${file}.tmp`)).toBe(false);
  });

  it('retries a transient rename rejection instead of failing the write', () => {
    // Windows rejects the rename while antivirus or the indexer holds the
    // destination open. The write must survive that window: it used to surface
    // as EPERM from a snapshot save (and, in retryPage, as a lost attempt).
    const directory = temporaryDirectory();
    const file = join(directory, 'snapshot.json');
    writeJsonSnapshot(file, { count: 1 });
    let rejections = 2;
    let calls = 0;
    setSnapshotRenameForTests((from, to) => {
      calls += 1;
      if (rejections > 0) {
        rejections -= 1;
        throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
      }
      renameSync(from, to);
    });

    writeJsonSnapshot(file, { count: 2 });

    expect(calls).toBe(3);
    expect(JSON.parse(readFileSync(file, 'utf-8'))).toEqual({ count: 2 });
  });

  it('gives up on a rename error that is not transient', () => {
    const directory = temporaryDirectory();
    const file = join(directory, 'snapshot.json');
    let calls = 0;
    setSnapshotRenameForTests(() => {
      calls += 1;
      throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    });

    expect(() => writeJsonSnapshot(file, { count: 1 })).toThrow(/ENOSPC/);
    // A deterministic failure is not retried.
    expect(calls).toBe(1);
  });
});
