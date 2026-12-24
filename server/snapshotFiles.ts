import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

let temporarySequence = 0;

export class CorruptSnapshotError extends Error {
  constructor(public readonly filePath: string, cause: unknown) {
    super(`Local snapshot is corrupt: ${filePath}. Refresh it explicitly to replace the damaged file.`, { cause });
    this.name = 'CorruptSnapshotError';
  }
}

/** Missing and malformed snapshots are intentionally different states. */
export function readJsonSnapshot<T>(filePath: string): T | null {
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, 'utf-8')) as T;
  } catch (error) {
    console.warn(`[concur:snapshot] corrupt JSON snapshot: ${filePath}`);
    throw new CorruptSnapshotError(filePath, error);
  }
}

/** Write beside the destination, then rename so readers never see partial JSON. */
export function writeJsonSnapshot(filePath: string, value: unknown, pretty = false): void {
  writeFileAtomically(filePath, JSON.stringify(value, null, pretty ? 2 : undefined), 'utf-8');
}

/** Same atomic write for a downloaded file (a receipt image). */
export function writeBinarySnapshot(filePath: string, body: Buffer): void {
  writeFileAtomically(filePath, body, undefined);
}

/**
 * Windows can reject the rename with EPERM/EACCES/EBUSY when another process
 * momentarily holds the destination open — antivirus and the search indexer do
 * this routinely, and it also happens when two of our own writers land at once.
 * The window is milliseconds and the rename is idempotent, so retrying a few
 * times is safe; POSIX never needs it but the same code path is harmless there.
 */
const RENAME_RETRY_DELAYS_MS = [5, 15, 40, 100, 250];
const TRANSIENT_RENAME_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);

/** Blocking sleep: `writeFileAtomically` is synchronous by contract. */
function sleepSync(milliseconds: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

/**
 * The rename primitive. It is swappable only so a test can simulate the
 * transient Windows rejections below without spying on a frozen ESM namespace.
 */
let rename = renameSync;

/** Test hook: replace the rename primitive; call with nothing to restore it. */
export function setSnapshotRenameForTests(next?: (from: string, to: string) => void): void {
  rename = next ?? renameSync;
}

function renameWithRetry(from: string, to: string): void {
  for (let attempt = 0; ; attempt += 1) {
    try {
      rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const delay = RENAME_RETRY_DELAYS_MS[attempt];
      if (!code || !TRANSIENT_RENAME_CODES.has(code) || delay === undefined) throw error;
      sleepSync(delay);
    }
  }
}

function writeFileAtomically(filePath: string, content: string | Buffer, encoding: 'utf-8' | undefined): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const temporaryFile = `${filePath}.tmp-${process.pid}-${Date.now()}-${++temporarySequence}`;
  try {
    if (encoding) writeFileSync(temporaryFile, content as string, encoding);
    else writeFileSync(temporaryFile, content as Buffer);
    renameWithRetry(temporaryFile, filePath);
  } catch (error) {
    try { unlinkSync(temporaryFile); } catch { /* The temporary file may not have been created. */ }
    throw error;
  }
}
