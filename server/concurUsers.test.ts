import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { activeUsersCsv, activeUserValues, fetchActiveUsersSnapshot, getActiveUsersProgress, queryActiveUsers, readActiveUsersSnapshot, resetActiveUsersStateForTests, resolveActiveUserReferences, restartActiveUsersRetrieval } from './concurUsers';
import { runBrowseJob } from './activeUsersBrowseWorker.mjs';
import { ShardedSnapshotWriter } from './shardedIdentitySnapshot';
// The browse index normally builds in a worker thread. Under Vitest that adds
// seconds of start-up and races the test's own temp-directory cleanup, so the
// tests run the same job in-process through the injectable runner.
import { setBrowseIndexRunner, waitForBrowseIndexIdle } from './activeUsersBrowseIndex';
import { createRetrievalJob, readRetrievalJob, saveRetrievalPage, writeRetrievalJob } from './retrievalJobs';

const { getServerAccessToken, refreshServerAccessToken, upstreamFetch, logApiCall, logApiCallFailure } = vi.hoisted(() => ({
  getServerAccessToken: vi.fn(),
  refreshServerAccessToken: vi.fn(),
  upstreamFetch: vi.fn(),
  logApiCall: vi.fn(),
  logApiCallFailure: vi.fn(),
}));

vi.mock('./concurAuth', () => ({ getServerAccessToken, refreshServerAccessToken }));
vi.mock('./upstreamFetch', () => ({ upstreamFetch }));
vi.mock('./logger', () => ({ logApiCall, logApiCallFailure }));
vi.mock('./entities', () => ({
  createEntityRegistry: () => ({ require: () => ({ baseUrl: 'https://us2.api.concursolutions.com' }) }),
}));

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: () => Promise.resolve(JSON.stringify(body)),
    headers: { forEach: (callback: (value: string, key: string) => void) => callback('application/json', 'content-type') },
  };
}

let dataDirectory: string;

function generationsDirectory(entityId = 'us-production'): string {
  return join(dataDirectory, entityId, 'identity', 'active-users', 'generations');
}

function writeSpendProfilesPin(identityGeneration: string | undefined, entityId = 'us-production'): void {
  const identity = join(dataDirectory, entityId, 'identity');
  writeFileSync(join(identity, 'spend-profiles.json'), JSON.stringify({ entityId, retrievedAt: 'old', count: 0, pageCount: 1, profiles: [], identityGeneration }));
  writeFileSync(join(identity, 'spend-profiles-summary.json'), JSON.stringify({ entityId, retrievedAt: 'old', count: 0, pageCount: 1, identityGeneration }));
}

beforeEach(() => {
  // resetAllMocks also drops queued mockResolvedValueOnce values; clearAllMocks
  // keeps them, so a case that queued more responses than it consumed leaked
  // them into the next case.
  vi.resetAllMocks();
  // These maps live as long as the module, not the temp directory.
  resetActiveUsersStateForTests();
  // Build the browse index in-process: the worker thread adds seconds of
  // start-up under Vitest and races the temp-directory cleanup below.
  setBrowseIndexRunner((options, onProgress) => runBrowseJob({
    ...options,
    post: (message: { type?: string; job?: never }) => {
      if (message.type === 'progress' && message.job) onProgress?.(message.job);
    },
  }) as Promise<never>);
  dataDirectory = mkdtempSync(join(tmpdir(), 'concur-users-'));
  vi.stubEnv('DATA_DIR', dataDirectory);
  getServerAccessToken.mockResolvedValue('server-token');
  refreshServerAccessToken.mockResolvedValue('refreshed-token');
});

afterEach(async () => {
  // A job started without awaiting it (ensure*/resume*) must finish before the
  // temp directory is removed and before the runner is restored.
  await waitForBrowseIndexIdle();
  resetActiveUsersStateForTests();
  setBrowseIndexRunner();
  rmSync(dataDirectory, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

/**
 * Two cases here retrieve twice in a row and each retrieval builds a full
 * browse index (11 sort fields over the snapshot), so they need more than the
 * default 5 s. They are not hangs: a single case finishes in well under a
 * second.
 */
describe('active Identity user snapshots', () => {
  it('resolves compact user references directly from the requested local generation', () => {
    const directory = join(dataDirectory, 'us-production', 'identity', 'active-users');
    const writer = new ShardedSnapshotWriter(directory, 'us-production', ['id'], activeUserValues);
    writer.append([
      { id: 'manager-id', userName: 'manager@example.com', displayName: 'Morgan Lee', name: { givenName: 'Morgan', familyName: 'Lee' } },
      { id: 'other-id', userName: 'other@example.com' },
    ]);
    const manifest = writer.finalize('2026-09-06T00:00:00.000Z', 1);

    expect(resolveActiveUserReferences('us-production', ['manager-id', 'missing-id'], manifest.generation)).toEqual({
      snapshotAvailable: true,
      generation: manifest.generation,
      users: [{ id: 'manager-id', userName: 'manager@example.com', displayName: 'Morgan Lee', name: { formatted: undefined, givenName: 'Morgan', familyName: 'Lee' }, preferredName: undefined }],
    });
  });

  it('follows nextCursor and atomically saves the complete result', async () => {
    upstreamFetch
      .mockResolvedValueOnce(jsonResponse({ Resources: [{ id: 'one', userName: 'one@example.com' }], nextCursor: 'cursor-2', totalResults: 2, startIndex: 1, itemsPerPage: 100 }))
      .mockResolvedValueOnce(jsonResponse({ Resources: [{ id: 'two', userName: 'two@example.com' }], totalResults: 2, startIndex: 2, itemsPerPage: 100 }));

    const snapshot = await fetchActiveUsersSnapshot('us-production');

    expect(snapshot).toMatchObject({ entityId: 'us-production', count: 2, pageCount: 2 });
    expect(logApiCall).toHaveBeenCalledTimes(2);
    const firstBody = JSON.parse(upstreamFetch.mock.calls[0][1].body);
    const secondBody = JSON.parse(upstreamFetch.mock.calls[1][1].body);
    expect(firstBody).toMatchObject({ count: 100 });
    expect(firstBody).not.toHaveProperty('filter');
    expect(firstBody.attributes).toContain('name.formatted');
    expect(secondBody).toEqual(expect.objectContaining({ count: 100, cursor: 'cursor-2' }));
    expect(secondBody).not.toHaveProperty('filter');

    const snapshotDirectory = join(dataDirectory, 'us-production', 'identity', 'active-users');
    expect(existsSync(join(snapshotDirectory, 'current.json'))).toBe(true);
    expect(existsSync(join(dataDirectory, 'us-production', 'identity', 'active-users-summary.json'))).toBe(true);
    expect(readFileSync(join(snapshotDirectory, 'current.json'), 'utf-8')).toContain('generation');
    expect(readActiveUsersSnapshot('us-production')?.profiles).toHaveLength(2);
    expect(getActiveUsersProgress('us-production')).toMatchObject({
      state: 'complete', retrievedCount: 2, totalResults: 2, pageCount: 2,
      startIndex: 2, itemsPerPage: 100, percent: 100,
    });
  });

  it('treats changing totalResults as a progress estimate while continuing the cursor traversal', async () => {
    upstreamFetch
      .mockResolvedValueOnce(jsonResponse({ Resources: [{ id: 'one' }], nextCursor: 'cursor-2', totalResults: 3 }))
      .mockResolvedValueOnce(jsonResponse({ Resources: [{ id: 'two' }], nextCursor: 'cursor-3', totalResults: 4 }))
      .mockResolvedValueOnce(jsonResponse({ Resources: [{ id: 'three' }], totalResults: 2 }));

    await expect(fetchActiveUsersSnapshot('us-production')).resolves.toMatchObject({ count: 3, pageCount: 3 });

    expect(readRetrievalJob('us-production', 'active-users')).toMatchObject({ state: 'complete', retrievedCount: 3, totalResults: 3 });
    expect(readActiveUsersSnapshot('us-production')?.profiles.map((profile) => profile.id).sort()).toEqual(['one', 'three', 'two']);
  });

  it('restarts a job saved with the former total-changed failure and completes normally', async () => {
    const failed = createRetrievalJob('us-production', 'active-users');
    failed.state = 'restart-required';
    failed.lastError = 'Active user total changed during retrieval. Restart retrieval to keep a stable snapshot.';
    writeRetrievalJob(failed);
    upstreamFetch
      .mockResolvedValueOnce(jsonResponse({ Resources: [{ id: 'one' }], nextCursor: 'cursor-2', totalResults: 2 }))
      .mockResolvedValueOnce(jsonResponse({ Resources: [{ id: 'two' }], totalResults: 3 }));

    const restarted = restartActiveUsersRetrieval('us-production');
    await expect(fetchActiveUsersSnapshot('us-production')).resolves.toMatchObject({ count: 2 });

    expect(restarted.id).not.toBe(failed.id);
    expect(readRetrievalJob('us-production', 'active-users')).toMatchObject({ state: 'complete' });
    expect(readRetrievalJob('us-production', 'active-users')?.lastError).toBeUndefined();
  });

  it('promotes a complete sharded generation and removes the legacy file only afterwards', async () => {
    const legacy = join(dataDirectory, 'us-production', 'identity', 'active-users.json');
    mkdirSync(join(dataDirectory, 'us-production', 'identity'), { recursive: true });
    writeFileSync(legacy, JSON.stringify({ entityId: 'us-production', retrievedAt: 'old', count: 1, pageCount: 1, profiles: [{ id: 'old' }] }));
    upstreamFetch.mockResolvedValueOnce(jsonResponse({ totalResults: 1, Resources: [{ id: 'new', userName: 'new@example.com' }] }));

    const snapshot = await fetchActiveUsersSnapshot('us-production');

    expect(snapshot.generation).toBeTruthy();
    expect(existsSync(legacy)).toBe(false);
    const current = JSON.parse(readFileSync(join(dataDirectory, 'us-production', 'identity', 'active-users', 'current.json'), 'utf-8')) as { generation: string };
    expect(readFileSync(join(dataDirectory, 'us-production', 'identity', 'active-users', 'generations', current.generation, 'manifest.json'), 'utf-8')).toContain('concur-sharded-identity-v1');
  });

  it('collects the superseded generation once the new pointer is committed', async () => {
    upstreamFetch.mockResolvedValueOnce(jsonResponse({ totalResults: 1, Resources: [{ id: 'one', userName: 'one@example.com' }] }));
    await fetchActiveUsersSnapshot('us-production');
    upstreamFetch.mockResolvedValueOnce(jsonResponse({ totalResults: 1, Resources: [{ id: 'two', userName: 'two@example.com' }] }));
    const current = await fetchActiveUsersSnapshot('us-production');

    expect(readdirSync(generationsDirectory())).toEqual([current.generation]);
    expect(readActiveUsersSnapshot('us-production')?.profiles).toHaveLength(1);
  });

  it('keeps the Identity generation a Spend Profiles snapshot pins', async () => {
    upstreamFetch.mockResolvedValueOnce(jsonResponse({ totalResults: 1, Resources: [{ id: 'one', userName: 'one@example.com' }] }));
    const pinned = await fetchActiveUsersSnapshot('us-production');
    writeSpendProfilesPin(pinned.generation);

    upstreamFetch.mockResolvedValueOnce(jsonResponse({ totalResults: 1, Resources: [{ id: 'two', userName: 'two@example.com' }] }));
    const current = await fetchActiveUsersSnapshot('us-production');

    expect(readdirSync(generationsDirectory()).sort()).toEqual([pinned.generation, current.generation].sort());
    expect(readActiveUsersSnapshot('us-production', pinned.generation)?.profiles).toHaveLength(1);
  });

  it('keeps generations pinned by both the complete Spend snapshot and an in-progress Spend job', async () => {
    upstreamFetch.mockResolvedValueOnce(jsonResponse({ totalResults: 1, Resources: [{ id: 'one' }] }));
    const completeSpendPin = await fetchActiveUsersSnapshot('us-production');
    const spendWriter = new ShardedSnapshotWriter(join(dataDirectory, 'us-production', 'identity', 'spend-profiles'), 'us-production', ['id'], (record: { id: string }) => ({ id: record.id }));
    spendWriter.finalize('2026-09-05T00:00:00.000Z', 0, { identityGeneration: completeSpendPin.generation });

    upstreamFetch.mockResolvedValueOnce(jsonResponse({ totalResults: 1, Resources: [{ id: 'two' }] }));
    const inProgressPin = await fetchActiveUsersSnapshot('us-production');
    createRetrievalJob('us-production', 'spend-profiles', { identityGeneration: inProgressPin.generation });

    upstreamFetch.mockResolvedValueOnce(jsonResponse({ totalResults: 1, Resources: [{ id: 'three' }] }));
    const current = await fetchActiveUsersSnapshot('us-production');

    expect(readdirSync(generationsDirectory()).sort()).toEqual([completeSpendPin.generation, inProgressPin.generation, current.generation].sort());
  });

  it('retains every generation when the Spend Profiles pin cannot be read', async () => {
    upstreamFetch.mockResolvedValueOnce(jsonResponse({ totalResults: 1, Resources: [{ id: 'one', userName: 'one@example.com' }] }));
    const pinned = await fetchActiveUsersSnapshot('us-production');
    writeSpendProfilesPin(pinned.generation);
    writeFileSync(join(dataDirectory, 'us-production', 'identity', 'spend-profiles-summary.json'), '{ not json');

    upstreamFetch.mockResolvedValueOnce(jsonResponse({ totalResults: 1, Resources: [{ id: 'two', userName: 'two@example.com' }] }));
    const current = await fetchActiveUsersSnapshot('us-production');

    expect(readdirSync(generationsDirectory()).sort()).toEqual([pinned.generation, current.generation].sort());
  });

  it('logs a transport failure and does not create a partial snapshot', async () => {
    upstreamFetch.mockRejectedValue(new Error('proxy unavailable'));

    await expect(fetchActiveUsersSnapshot('us-production')).rejects.toThrow('proxy unavailable');
    expect(logApiCallFailure).toHaveBeenCalledWith('us-production', expect.objectContaining({ error: 'proxy unavailable' }));
    expect(readActiveUsersSnapshot('us-production')).toBeNull();
  });

  it('persists completed pages and resumes from the saved cursor after an interruption', async () => {
    upstreamFetch
      .mockResolvedValueOnce(jsonResponse({ Resources: [{ id: 'one', userName: 'one@example.com' }], nextCursor: 'cursor-2', totalResults: 2, startIndex: 1, itemsPerPage: 100 }))
      .mockRejectedValueOnce(new Error('network interrupted'))
      .mockRejectedValueOnce(new Error('network interrupted'))
      .mockRejectedValueOnce(new Error('network interrupted'))
      .mockRejectedValueOnce(new Error('network interrupted'))
      .mockRejectedValueOnce(new Error('network interrupted'));

    await expect(fetchActiveUsersSnapshot('us-production')).rejects.toThrow('network interrupted');
    expect(readRetrievalJob('us-production', 'active-users')).toMatchObject({ state: 'paused', pageCount: 1, nextCursor: 'cursor-2' });

    upstreamFetch.mockResolvedValueOnce(jsonResponse({ Resources: [{ id: 'two', userName: 'two@example.com' }], totalResults: 2, startIndex: 2, itemsPerPage: 100 }));
    await expect(fetchActiveUsersSnapshot('us-production')).resolves.toMatchObject({ count: 2, pageCount: 2 });

    expect(upstreamFetch.mock.calls).toHaveLength(7);
    expect(JSON.parse(upstreamFetch.mock.calls[6][1].body)).toMatchObject({ cursor: 'cursor-2' });
    expect(readActiveUsersSnapshot('us-production')?.profiles.map((profile) => profile.id).sort()).toEqual(['one', 'two']);
  });

  it('queries a checkpointed incomplete retrieval and keeps the complete source separate', () => {
    const job = createRetrievalJob('us-production', 'active-users');
    const page = saveRetrievalPage(job, {
      request: { cursor: null },
      resources: [{ id: 'two', displayName: 'Bruno' }, { id: 'one', displayName: 'Alice' }],
      totalResults: 10, startIndex: 1, itemsPerPage: 100, nextCursor: 'next',
    });
    Object.assign(job, { state: 'paused', pageCount: page.sequence, retrievedCount: 2, totalResults: 10, nextCursor: 'next', materializedPageCount: 1, viewableCount: 2 });
    writeRetrievalJob(job);

    expect(queryActiveUsers('us-production', { offset: 0, limit: 1, q: '', sortBy: 'name', sortDir: 'asc', source: 'latest' })).toMatchObject({
      complete: false, jobId: job.id, total: 2, downloadedCount: 2, viewableCount: 2,
      users: [{ id: 'one' }],
    });
    expect(queryActiveUsers('us-production', { offset: 0, limit: 1, q: '', sortBy: 'name', sortDir: 'asc', source: 'complete' })).toBeNull();
  });

  it('resumes snapshot indexing from its committed file offsets', async () => {
    const job = createRetrievalJob('us-production', 'active-users');
    const firstUser = { id: 'one', displayName: 'Alice', userName: 'alice@example.com' };
    const secondUser = { id: 'two', displayName: 'Bruno', userName: 'bruno@example.com' };
    const first = saveRetrievalPage(job, { request: { cursor: null }, resources: [firstUser], totalResults: 2, startIndex: 1, itemsPerPage: 1, nextCursor: 'next' });
    job.pageCount = first.sequence;
    const second = saveRetrievalPage(job, { request: { cursor: 'next' }, resources: [secondUser], totalResults: 2, startIndex: 2, itemsPerPage: 1, nextCursor: null });
    const fields = ['id', 'name', 'preferredName', 'firstName', 'lastName', 'login', 'employee', 'email', 'active', 'costCenter', 'startDate', 'loginId', 'employeeNumber'];
    const directory = join(dataDirectory, 'us-production', 'identity', 'active-users');
    const writer = new ShardedSnapshotWriter(directory, 'us-production', fields, activeUserValues);
    await writer.appendAsync([firstUser]);
    Object.assign(job, {
      state: 'paused', pageCount: second.sequence, retrievedCount: 2, totalResults: 2, nextCursor: null,
      materializedPageCount: 2, viewableCount: 2, stagingGeneration: writer.generation,
      finalizedPageCount: 1, finalizedRecordCount: 1, materializationOffsets: writer.captureOffsets(),
    });
    writeRetrievalJob(job);

    await expect(fetchActiveUsersSnapshot('us-production')).resolves.toMatchObject({ count: 2, pageCount: 2 });
    expect(readActiveUsersSnapshot('us-production')?.profiles.map((profile) => profile.id).sort()).toEqual(['one', 'two']);
  });

  it('rejects a repeated cursor instead of looping forever', async () => {
    upstreamFetch
      .mockResolvedValueOnce(jsonResponse({ Resources: [{ id: 'one' }], nextCursor: 'repeat' }))
      .mockResolvedValueOnce(jsonResponse({ Resources: [{ id: 'two' }], nextCursor: 'repeat' }));

    await expect(fetchActiveUsersSnapshot('us-production')).rejects.toThrow('repeated a pagination cursor');
    expect(readActiveUsersSnapshot('us-production')).toBeNull();
  });

  it('requires a restart when Concur rejects a saved cursor', async () => {
    upstreamFetch
      .mockResolvedValueOnce(jsonResponse({ Resources: [{ id: 'one' }], nextCursor: 'expired-cursor', totalResults: 2 }))
      .mockResolvedValueOnce(jsonResponse({ error: 'cursor expired' }, 400));

    await expect(fetchActiveUsersSnapshot('us-production')).rejects.toThrow('HTTP 400');
    expect(readRetrievalJob('us-production', 'active-users')).toMatchObject({ state: 'restart-required', nextCursor: 'expired-cursor' });
    await expect(fetchActiveUsersSnapshot('us-production')).rejects.toThrow('Restart retrieval instead');
  });

  it('refreshes the server token once after a 401 and continues the saved page', async () => {
    upstreamFetch
      .mockResolvedValueOnce(jsonResponse({ error: 'expired token' }, 401))
      .mockResolvedValueOnce(jsonResponse({ totalResults: 1, Resources: [{ id: 'one', userName: 'one@example.com' }] }));

    await expect(fetchActiveUsersSnapshot('us-production')).resolves.toMatchObject({ count: 1 });
    expect(refreshServerAccessToken).toHaveBeenCalledWith('us-production');
    expect(upstreamFetch.mock.calls[1][1].headers.Authorization).toBe('Bearer refreshed-token');
  });

  it('queries, sorts, filters, and paginates the local snapshot without another upstream call', async () => {
    const enterprise = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';
    upstreamFetch.mockResolvedValueOnce(jsonResponse({
      totalResults: 3,
      itemsPerPage: 100,
      Resources: [
        { id: 'three', displayName: 'Zoe Li', name: { givenName: 'Zoe', familyName: 'Li' }, userName: 'zoe@example.com', emails: [{ value: 'zoe@example.com', type: 'work' }], [enterprise]: { employeeNumber: '300' } },
        { id: 'one', displayName: 'Alice Chen', name: { givenName: 'Alice', familyName: 'Chen' }, userName: 'alice@example.com', emails: [{ value: 'alice@example.com', type: 'work' }], [enterprise]: { employeeNumber: '100' } },
        { id: 'two', displayName: 'Henry Gu', name: { givenName: 'Henry', familyName: 'Gu' }, userName: 'henry@example.com', emails: [{ value: 'henry@example.com', type: 'work' }], [enterprise]: { employeeNumber: '200' } },
      ],
    }));
    await fetchActiveUsersSnapshot('us-production');

    const firstPage = queryActiveUsers('us-production', { offset: 0, limit: 2, q: '', sortBy: 'name', sortDir: 'asc' });
    const byLastName = queryActiveUsers('us-production', { offset: 0, limit: 3, q: '', sortBy: 'lastName', sortDir: 'desc' });
    const filtered = queryActiveUsers('us-production', { offset: 0, limit: 200, q: 'henry@example', sortBy: 'login', sortDir: 'desc' });

    expect(firstPage).toMatchObject({ total: 3, snapshotCount: 3, hasMore: true });
    expect(firstPage?.users.map((user) => user.displayName)).toEqual(['Alice Chen', 'Henry Gu']);
    expect(byLastName?.users.map((user) => user.name?.familyName)).toEqual(['Li', 'Gu', 'Chen']);
    expect(filtered?.users.map((user) => user.id)).toEqual(['two']);
    expect(upstreamFetch).toHaveBeenCalledTimes(1);
  });

  it('exports the complete filtered local result instead of a loaded UI page', async () => {
    upstreamFetch.mockResolvedValueOnce(jsonResponse({
      totalResults: 2,
      Resources: [
        { id: 'one', displayName: 'Alice Chen', name: { givenName: 'Alice', familyName: 'Chen' }, userName: 'alice@example.com' },
        { id: 'two', displayName: 'Henry Gu', name: { givenName: 'Henry', familyName: 'Gu' }, userName: 'henry@example.com' },
      ],
    }));
    await fetchActiveUsersSnapshot('us-production');

    const csv = activeUsersCsv('us-production', { q: 'henry', sortBy: 'name', sortDir: 'asc' });

    expect(csv.split('\n')[0].trimEnd()).toBe('"Login ID","Employee Number","Name","Preferred Name","First Name","Last Name","Email","Active"');
    expect(csv).toContain('"Henry Gu"');
    expect(csv).toContain('"Henry","Gu"');
    expect(csv).not.toContain('Cost Center');
    expect(csv).not.toContain('Start Date');
    expect(csv).not.toContain('"Alice Chen"');
  });

  it('returns only a 200-row local page from a 100,000-user snapshot', () => {
    const entityId = 'scale-entity';
    const file = join(dataDirectory, entityId, 'identity', 'active-users.json');
    mkdirSync(join(dataDirectory, entityId, 'identity'), { recursive: true });
    const profiles = Array.from({ length: 100000 }, (_, index) => {
      const id = String(index).padStart(6, '0');
      return { id, displayName: `User ${id}`, userName: `user-${id}@example.com` };
    });
    writeFileSync(file, JSON.stringify({
      entityId,
      retrievedAt: '2026-08-29T12:00:00.000Z',
      count: profiles.length,
      pageCount: 1000,
      profiles,
    }));

    const page = queryActiveUsers(entityId, { offset: 400, limit: 200, q: '', sortBy: 'login', sortDir: 'asc' });
    const filtered = queryActiveUsers(entityId, { offset: 0, limit: 200, q: 'user-099999@example.com', sortBy: 'login', sortDir: 'asc' });

    expect(page).toMatchObject({ total: 100000, snapshotCount: 100000, offset: 400, limit: 200, hasMore: true });
    expect(page?.users).toHaveLength(200);
    expect(filtered?.users.map((user) => user.id)).toEqual(['099999']);
  });

  it('evaluates nested User Profile filters locally', async () => {
    const enterprise = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';
    upstreamFetch.mockResolvedValueOnce(jsonResponse({ totalResults: 3, Resources: [
      { id: 'one', userName: 'alice.pt@example.com', displayName: 'Alice', [enterprise]: { employeeNumber: '100', costCenter: 'PT' } },
      { id: 'two', userName: 'bruno.pt@example.com', displayName: 'Bruno', [enterprise]: { employeeNumber: '200', costCenter: 'PT' } },
      { id: 'three', userName: 'carla.de@example.com', displayName: 'Carla', [enterprise]: { employeeNumber: '300', costCenter: 'DE' } },
    ] }));
    await fetchActiveUsersSnapshot('us-production');

    const result = queryActiveUsers('us-production', {
      offset: 0, limit: 200, sortBy: 'login', sortDir: 'asc',
      filters: { id: 'root', kind: 'group', logic: 'and', items: [
        { id: 'country', kind: 'condition', field: 'costCenter', operator: 'eq', value: 'PT' },
        { id: 'employees', kind: 'group', logic: 'or', items: [
          { id: 'one', kind: 'condition', field: 'employee', operator: 'eq', value: '100' },
          { id: 'two', kind: 'condition', field: 'employee', operator: 'eq', value: '200' },
        ] },
      ] },
    });

    expect(result?.users.map((user) => user.id)).toEqual(['one', 'two']);
    expect(upstreamFetch).toHaveBeenCalledTimes(1);
  });

  it('filters Active as a boolean and compares Start Date as an ISO date', async () => {
    const enterprise = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';
    upstreamFetch.mockResolvedValueOnce(jsonResponse({ totalResults: 3, Resources: [
      { id: 'one', userName: 'one@example.com', active: true, [enterprise]: { startDate: '2025-01-15' } },
      { id: 'two', userName: 'two@example.com', active: false, [enterprise]: { startDate: '2026-01-15T08:30:00Z' } },
      { id: 'three', userName: 'three@example.com', active: true, [enterprise]: { startDate: '2027-01-15' } },
    ] }));
    await fetchActiveUsersSnapshot('us-production');

    const filtered = (operator: 'eq' | 'before' | 'after', value: string, field = 'startDate') => queryActiveUsers('us-production', {
      offset: 0, limit: 200, sortBy: 'login', sortDir: 'asc',
      filters: { id: 'root', kind: 'group', logic: 'and', items: [{ id: 'condition', kind: 'condition', field, operator, value }] },
    })?.users.map((user) => user.id);

    expect(filtered('eq', 'false', 'active')).toEqual(['two']);
    expect(filtered('before', '2026-01-15')).toEqual(['one']);
    expect(filtered('eq', '2026-01-15')).toEqual(['two']);
    expect(filtered('after', '2026-01-15')).toEqual(['three']);
  });
});
