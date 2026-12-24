import { mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRetrievalJob, profilePageSignal, retrievalIsStalled, retryPage, UpstreamPageError } from './retrievalJobs';
import { setSnapshotRenameForTests } from './snapshotFiles';

let dataDirectory: string;

beforeEach(() => {
  dataDirectory = mkdtempSync(join(tmpdir(), 'concur-retrieval-jobs-'));
  vi.stubEnv('DATA_DIR', dataDirectory);
});

afterEach(() => {
  setSnapshotRenameForTests();
  rmSync(dataDirectory, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

describe('profile retrieval safeguards', () => {
  it('applies a hard timeout signal to an upstream page request', async () => {
    const signal = profilePageSignal(5);

    await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));

    expect(signal.aborted).toBe(true);
    expect(signal.reason?.name).toBe('TimeoutError');
  });

  it('retries a transient page failure at most five times', async () => {
    const job = createRetrievalJob('us-uat', 'active-users');
    const request = vi.fn().mockRejectedValue(new UpstreamPageError('busy', 503));

    await expect(retryPage(job, request)).rejects.toThrow('busy');

    expect(request).toHaveBeenCalledTimes(5);
    expect(job.retryAttempt).toBe(4);
  });

  it('reports a bookkeeping write failure as itself instead of masking it as an upstream error', async () => {
    // The job write used to sit inside the retry `try`, so a failed snapshot
    // write was caught as if the page request had failed: it consumed a retry
    // and the caller saw "busy" instead of the real IO problem.
    const job = createRetrievalJob('us-uat', 'active-users');
    const request = vi.fn().mockRejectedValue(new UpstreamPageError('busy', 503));
    let writes = 0;
    setSnapshotRenameForTests((from, to) => {
      writes += 1;
      if (writes === 2) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
      renameSync(from, to);
    });

    await expect(retryPage(job, request)).rejects.toThrow(/ENOSPC/);
  });

  it('recognizes a missing heartbeat after 180 seconds', () => {
    const job = createRetrievalJob('us-uat', 'spend-profiles');
    job.lastHeartbeatAt = '2026-09-05T00:00:00.000Z';

    expect(retrievalIsStalled(job, Date.parse('2026-09-05T00:03:00.000Z'))).toBe(true);
    expect(retrievalIsStalled(job, Date.parse('2026-09-05T00:02:59.999Z'))).toBe(false);
  });
});
