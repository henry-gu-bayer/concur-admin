import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fetchSpendProfilesSnapshot,
  getSpendProfileDetail,
  getSpendProfilesProgress,
  handleExportSpendProfiles,
  querySpendProfiles,
  readSpendProfilesSummary,
  type SpendFilterGroup,
} from './concurSpendProfiles';
import { activeUserValues, type ActiveUserProfile } from './concurUsers';
import { readShardedManifest, ShardedSnapshotWriter } from './shardedIdentitySnapshot';
import { buildSpendProfilesBrowseIndex, setSpendBrowseRunner, waitForSpendBrowseIdle } from './spendProfilesBrowseIndex';
import { runSpendBrowseJob } from './spendProfilesBrowseWorker.mjs';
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
vi.mock('./entities', () => ({ createEntityRegistry: () => ({ require: () => ({ baseUrl: 'https://us2.api.concursolutions.com' }) }) }));

const spendSchema = 'urn:ietf:params:scim:schemas:extension:spend:2.0:User';
const enterpriseSchema = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';
let dataDirectory: string;

function jsonResponse(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: () => Promise.resolve(JSON.stringify(body)), headers: { forEach: (callback: (value: string, key: string) => void) => callback('application/json', 'content-type') } };
}

function writeIdentitySnapshot(entityId = 'us-production') {
  const directory = join(dataDirectory, entityId, 'identity');
  mkdirSync(directory, { recursive: true });
  const profiles = [
    { id: 'one', userName: 'alice@example.com', preferredName: 'Alice', emails: [{ value: 'alice@example.com', type: 'work' }], [enterpriseSchema]: { employeeNumber: '100' } },
    { id: 'two', userName: 'bruno@example.com', preferredName: 'Bruno', emails: [{ value: 'bruno@example.com', type: 'work' }], [enterpriseSchema]: { employeeNumber: '200' } },
    { id: 'three', userName: 'carla@example.com', preferredName: 'Carla', emails: [{ value: 'carla@example.com', type: 'work' }], [enterpriseSchema]: { employeeNumber: '300' } },
  ];
  writeFileSync(join(directory, 'active-users.json'), JSON.stringify({ entityId, retrievedAt: '2026-08-30T00:00:00Z', count: 3, pageCount: 1, profiles }));
}

function writeShardedIdentitySnapshot(entityId = 'us-production') {
  const profiles: ActiveUserProfile[] = [{ id: 'one', userName: 'alice@example.com', preferredName: 'Alice', emails: [{ value: 'alice@example.com', type: 'work' }], [enterpriseSchema]: { employeeNumber: '100' } }];
  const writer = new ShardedSnapshotWriter(join(dataDirectory, entityId, 'identity', 'active-users'), entityId, ['id', 'login', 'employee', 'email', 'preferredName'], activeUserValues);
  writer.append(profiles);
  return writer.finalize(new Date().toISOString(), 1).generation;
}

function exportResponse() {
  let body = '';
  return {
    writeHead: vi.fn(),
    write: vi.fn((chunk: string) => { body += chunk; return true; }),
    once: vi.fn(),
    end: vi.fn((chunk?: string) => { if (chunk) body += chunk; }),
    csv: () => body,
  };
}

beforeEach(() => {
  // resetAllMocks also drops queued mockResolvedValueOnce values.
  vi.resetAllMocks();
  // Build the browse index in-process: the worker thread races the temp
  // directory cleanup and leaves ENOTEMPTY behind.
  setSpendBrowseRunner((options, onProgress) => runSpendBrowseJob({
    ...options,
    post: (message: { type?: string; job?: never }) => {
      if (message.type === 'progress' && message.job) onProgress?.(message.job);
    },
  }) as Promise<never>);
  dataDirectory = mkdtempSync(join(tmpdir(), 'concur-spend-profiles-'));
  vi.stubEnv('DATA_DIR', dataDirectory);
  getServerAccessToken.mockResolvedValue('server-token');
  refreshServerAccessToken.mockResolvedValue('refreshed-token');
});

afterEach(async () => {
  await waitForSpendBrowseIdle();
  setSpendBrowseRunner();
  rmSync(dataDirectory, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

describe('Spend Profile snapshots', () => {
  it('requires the complete local active-user snapshot', async () => {
    await expect(fetchSpendProfilesSnapshot('us-production')).rejects.toThrow('User Profiles snapshot');
    expect(upstreamFetch).not.toHaveBeenCalled();
  });

  it('retrieves every page, stores the snapshot, and reports elapsed progress', async () => {
    writeIdentitySnapshot();
    upstreamFetch
      .mockResolvedValueOnce(jsonResponse({ totalResults: 3, startIndex: 1, itemsPerPage: 2, Resources: [
        { id: 'one', [spendSchema]: { country: 'PT', reimbursementCurrency: 'EUR', customData: [{ id: 'custom19', value: '1344' }] } },
        { id: 'two', [spendSchema]: { country: 'PT', reimbursementCurrency: 'EUR', customData: [{ id: 'custom19', value: '0913' }] } },
      ] }))
      .mockResolvedValueOnce(jsonResponse({ totalResults: 3, startIndex: 3, itemsPerPage: 2, Resources: [
        { id: 'three', [spendSchema]: { country: 'DE', reimbursementCurrency: 'EUR', customData: [{ id: 'custom21', value: 'Bayer Germany' }] } },
      ] }));

    const snapshot = await fetchSpendProfilesSnapshot('us-production');

    expect(snapshot).toMatchObject({ count: 3, pageCount: 2 });
    expect(upstreamFetch.mock.calls[0][0]).toContain('startIndex=1');
    expect(upstreamFetch.mock.calls[0][0]).toContain('count=100');
    expect(upstreamFetch.mock.calls[1][0]).toContain('startIndex=3');
    expect(logApiCall).toHaveBeenCalledTimes(2);
    const spendDirectory = join(dataDirectory, 'us-production', 'identity', 'spend-profiles');
    const current = JSON.parse(readFileSync(join(spendDirectory, 'current.json'), 'utf-8')) as { generation: string };
    expect(JSON.parse(readFileSync(join(spendDirectory, 'generations', current.generation, 'manifest.json'), 'utf-8'))).toMatchObject({ count: 3, pageCount: 2, shardCount: 256 });
    expect(existsSync(join(dataDirectory, 'us-production', 'identity', 'spend-profiles.json'))).toBe(false);
    expect(readSpendProfilesSummary('us-production')).toMatchObject({ count: 3, identityCount: 3, customFields: ['custom19', 'custom21'] });
    expect(getSpendProfilesProgress('us-production')).toMatchObject({ state: 'complete', retrievedCount: 3, percent: 100 });
  });

  it('joins Identity values and evaluates nested AND/OR filters locally', async () => {
    writeIdentitySnapshot();
    upstreamFetch.mockResolvedValueOnce(jsonResponse({ totalResults: 4, startIndex: 1, itemsPerPage: 100, Resources: [
      { id: 'one', [spendSchema]: { country: 'PT', customData: [{ id: 'custom19', value: '1344' }] } },
      { id: 'two', [spendSchema]: { country: 'PT', customData: [{ id: 'custom19', value: '0913' }] } },
      { id: 'three', [spendSchema]: { country: 'DE', customData: [{ id: 'custom19', value: '1344' }] } },
      { id: 'orphan', [spendSchema]: { country: 'PT', customData: [{ id: 'custom19', value: '1344' }] } },
    ] }));
    await fetchSpendProfilesSnapshot('us-production');
    const filters: SpendFilterGroup = {
      id: 'root', kind: 'group', logic: 'and', items: [
        { id: 'country', kind: 'condition', field: 'country', operator: 'eq', value: 'PT' },
        { id: 'custom-values', kind: 'group', logic: 'or', items: [
          { id: 'custom-a', kind: 'condition', field: 'custom19', operator: 'eq', value: '1344' },
          { id: 'custom-b', kind: 'condition', field: 'custom19', operator: 'eq', value: '0913' },
        ] },
      ],
    };

    const result = querySpendProfiles('us-production', { offset: 0, limit: 200, filters, sortBy: 'loginId', sortDir: 'asc' });

    expect(result?.total).toBe(2);
    expect(result?.rows.map((row) => row.loginId)).toEqual(['alice@example.com', 'bruno@example.com']);
    expect(result?.rows[0]).toMatchObject({ employeeNumber: '100', preferredName: 'Alice', values: { country: 'PT', custom19: '1344' } });
    expect(querySpendProfiles('us-production', { offset: 0, limit: 200, filters: { id: 'root', kind: 'group', logic: 'and', items: [] }, sortBy: 'loginId', sortDir: 'asc', includeOrphans: true })?.total).toBe(4);
    expect(getSpendProfileDetail('us-production', 'one')).toMatchObject({ identity: { userName: 'alice@example.com' }, spend: { id: 'one' } });
    expect(upstreamFetch).toHaveBeenCalledTimes(1);
  });

  it('indexes approver login IDs and flags a company-code mismatch', async () => {
    writeIdentitySnapshot();
    upstreamFetch.mockResolvedValueOnce(jsonResponse({ totalResults: 3, Resources: [
      { id: 'one', [spendSchema]: { customData: [{ id: 'custom11', value: '1000' }] }, 'urn:ietf:params:scim:schemas:extension:spend:2.0:Approver': { report: [{ approver: { value: 'two' }, primary: true }] } },
      { id: 'two', [spendSchema]: { customData: [{ id: 'custom11', value: '2000' }] } },
      { id: 'three', [spendSchema]: { customData: [{ id: 'custom11', value: '1000' }] } },
    ] }));
    await fetchSpendProfilesSnapshot('us-production');

    const result = querySpendProfiles('us-production', {
      offset: 0, limit: 200, sortBy: 'loginId', sortDir: 'asc',
      filters: { id: 'root', kind: 'group', logic: 'and', items: [{ id: 'approver', kind: 'condition', field: 'approverLoginId', operator: 'eq', value: 'bruno@example.com' }] },
    });

    expect(result?.rows).toHaveLength(1);
    expect(result?.rows[0].values).toMatchObject({ companyCode: '1000', approverLoginId: 'bruno@example.com', approverCompanyCode: '2000', approverDifferentCompanyCode: 'true' });
    expect(getSpendProfileDetail('us-production', 'one')).toMatchObject({ companyCodeCustomField: 'custom11', approverCompanyCodes: { two: '2000' } });
  });

  it('exports requested approver columns for every matching local profile', async () => {
    writeIdentitySnapshot();
    upstreamFetch.mockResolvedValueOnce(jsonResponse({ totalResults: 3, Resources: [
      { id: 'one', [spendSchema]: { customData: [{ id: 'custom11', value: '1000' }] }, 'urn:ietf:params:scim:schemas:extension:spend:2.0:Approver': { report: [{ approver: { value: 'two' } }] } },
      { id: 'two', [spendSchema]: { customData: [{ id: 'custom11', value: '2000' }] } },
      { id: 'three', [spendSchema]: { customData: [{ id: 'custom11', value: '1000' }] }, 'urn:ietf:params:scim:schemas:extension:spend:2.0:Approver': { report: [{ approver: { value: 'two' } }] } },
    ] }));
    await fetchSpendProfilesSnapshot('us-production');
    const spendDirectory = join(dataDirectory, 'us-production', 'identity', 'spend-profiles');
    const manifest = readShardedManifest(spendDirectory)!;
    await buildSpendProfilesBrowseIndex(spendDirectory, 'us-production', manifest.generation);
    const response = exportResponse();

    await handleExportSpendProfiles(response as never, 'us-production', {
      filters: { id: 'root', kind: 'group', logic: 'and', items: [
        { id: 'different-company', kind: 'condition', field: 'approverDifferentCompanyCode', operator: 'eq', value: 'true' },
      ] },
      sortBy: 'loginId', sortDir: 'asc',
      columns: ['id', 'loginId', 'employeeNumber', 'approverLoginId', 'approverCompanyCode', 'approverDifferentCompanyCode'],
    });

    expect(response.csv().split('\r\n')).toEqual([
      '﻿"id","loginId","employeeNumber","approverLoginId","approverCompanyCode","approverDifferentCompanyCode"',
      '"one","alice@example.com","100","bruno@example.com","2000","true"',
      '"three","carla@example.com","300","bruno@example.com","2000","true"',
    ]);
  });

  it('locally reindexes approver fields when an older Spend snapshot lacks them', async () => {
    writeIdentitySnapshot();
    upstreamFetch.mockResolvedValueOnce(jsonResponse({ totalResults: 3, Resources: [
      { id: 'one', [spendSchema]: { customData: [{ id: 'custom11', value: '1000' }] }, 'urn:ietf:params:scim:schemas:extension:spend:2.0:Approver': { report: [{ approver: { value: 'two' } }, { approver: { value: 'three' } }] } },
      { id: 'two', [spendSchema]: { customData: [{ id: 'custom11', value: '2000' }] } },
      { id: 'three', [spendSchema]: { customData: [{ id: 'custom11', value: '3000' }] } },
    ] }));
    await fetchSpendProfilesSnapshot('us-production');

    const spendDirectory = join(dataDirectory, 'us-production', 'identity', 'spend-profiles');
    const current = JSON.parse(readFileSync(join(spendDirectory, 'current.json'), 'utf-8')) as { generation: string };
    const manifestPath = join(spendDirectory, 'generations', current.generation, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8')) as { fields: string[]; spendFields: string[] };
    manifest.fields = manifest.fields.filter((field) => !['companyCode', 'approverLoginId', 'approverCompanyCode', 'approverDifferentCompanyCode'].includes(field));
    manifest.spendFields = manifest.spendFields.filter((field) => !['companyCode', 'approverLoginId', 'approverCompanyCode', 'approverDifferentCompanyCode'].includes(field));
    writeFileSync(manifestPath, JSON.stringify(manifest));
    for (const field of ['companyCode', 'approverLoginId', 'approverCompanyCode', 'approverDifferentCompanyCode']) rmSync(join(spendDirectory, 'generations', current.generation, 'indexes', `${field}.ndjson`), { force: true });

    const byCompany = querySpendProfiles('us-production', {
      offset: 0, limit: 200, sortBy: 'loginId', sortDir: 'asc',
      filters: { id: 'root', kind: 'group', logic: 'and', items: [{ id: 'company', kind: 'condition', field: 'approverCompanyCode', operator: 'eq', value: '3000' }] },
    });
    const differentCompany = querySpendProfiles('us-production', {
      offset: 0, limit: 200, sortBy: 'loginId', sortDir: 'asc',
      filters: { id: 'root', kind: 'group', logic: 'and', items: [{ id: 'different', kind: 'condition', field: 'approverDifferentCompanyCode', operator: 'eq', value: 'true' }] },
    });

    expect(byCompany?.rows.map((row) => row.id)).toEqual(['one']);
    expect(differentCompany?.rows.map((row) => row.id)).toEqual(['one']);
    expect(existsSync(join(spendDirectory, 'generations', current.generation, 'indexes', 'approverCompanyCode.ndjson'))).toBe(true);
  });

  it('pins Spend Profiles to the Identity generation used during retrieval and reports a newer Identity snapshot', async () => {
    const firstGeneration = writeShardedIdentitySnapshot();
    upstreamFetch.mockResolvedValueOnce(jsonResponse({ totalResults: 1, Resources: [{ id: 'one', [spendSchema]: { country: 'PT' } }] }));

    await fetchSpendProfilesSnapshot('us-production');
    expect(readSpendProfilesSummary('us-production')).toMatchObject({ identityGeneration: firstGeneration, identityStale: false });

    writeShardedIdentitySnapshot();
    expect(readSpendProfilesSummary('us-production')).toMatchObject({ identityGeneration: firstGeneration, identityStale: true });
    expect(getSpendProfileDetail('us-production', 'one')?.identity?.userName).toBe('alice@example.com');
  });

  it('verifies the saved Spend page before resuming from its next offset', async () => {
    writeIdentitySnapshot();
    upstreamFetch
      .mockResolvedValueOnce(jsonResponse({ totalResults: 2, startIndex: 1, itemsPerPage: 1, Resources: [{ id: 'one', [spendSchema]: { country: 'PT' } }] }))
      .mockResolvedValueOnce(jsonResponse({ error: 'request rejected' }, 400));

    await expect(fetchSpendProfilesSnapshot('us-production')).rejects.toThrow('HTTP 400');
    expect(readRetrievalJob('us-production', 'spend-profiles')).toMatchObject({ state: 'paused', pageCount: 1, nextOffset: 2 });

    upstreamFetch
      .mockResolvedValueOnce(jsonResponse({ totalResults: 2, startIndex: 1, itemsPerPage: 1, Resources: [{ id: 'one', [spendSchema]: { country: 'PT' } }] }))
      .mockResolvedValueOnce(jsonResponse({ totalResults: 2, startIndex: 2, itemsPerPage: 1, Resources: [{ id: 'two', [spendSchema]: { country: 'DE' } }] }));
    await expect(fetchSpendProfilesSnapshot('us-production')).resolves.toMatchObject({ count: 2, pageCount: 2 });

    expect(upstreamFetch.mock.calls).toHaveLength(4);
    expect(upstreamFetch.mock.calls[2][0]).toContain('startIndex=1');
    expect(upstreamFetch.mock.calls[3][0]).toContain('startIndex=2');
  });

  it('queries and opens checkpointed Spend Profiles before the complete snapshot is committed', () => {
    writeIdentitySnapshot();
    const job = createRetrievalJob('us-production', 'spend-profiles');
    const page = saveRetrievalPage(job, {
      request: { startIndex: 1 },
      resources: [
        { id: 'two', [spendSchema]: { country: 'DE' } },
        { id: 'one', [spendSchema]: { country: 'PT' } },
      ],
      totalResults: 10, startIndex: 1, itemsPerPage: 100, nextCursor: null,
    });
    Object.assign(job, {
      state: 'paused', pageCount: page.sequence, retrievedCount: 2, totalResults: 10, nextOffset: 101,
      materializedPageCount: 1, viewableCount: 2, spendFields: ['country'], customFields: [],
    });
    writeRetrievalJob(job);

    const result = querySpendProfiles('us-production', {
      offset: 0, limit: 1, filters: { id: 'root', kind: 'group', logic: 'and', items: [] },
      sortBy: 'loginId', sortDir: 'asc', includeOrphans: false, source: 'latest',
    });
    expect(result).toMatchObject({ complete: false, jobId: job.id, total: 2, downloadedCount: 2, viewableCount: 2 });
    expect(result?.rows[0]).toMatchObject({ id: 'one', loginId: 'alice@example.com' });
    expect(getSpendProfileDetail('us-production', 'one')).toMatchObject({ complete: false, jobId: job.id, spend: { id: 'one' } });
    expect(querySpendProfiles('us-production', {
      offset: 0, limit: 1, filters: { id: 'root', kind: 'group', logic: 'and', items: [] },
      sortBy: 'loginId', sortDir: 'asc', includeOrphans: false, source: 'complete',
    })).toBeNull();
  });

  it('refreshes the server token once after a 401 and continues the Spend page', async () => {
    writeIdentitySnapshot();
    upstreamFetch
      .mockResolvedValueOnce(jsonResponse({ error: 'expired token' }, 401))
      .mockResolvedValueOnce(jsonResponse({ totalResults: 1, Resources: [{ id: 'one', [spendSchema]: { country: 'PT' } }] }));

    await expect(fetchSpendProfilesSnapshot('us-production')).resolves.toMatchObject({ count: 1 });
    expect(refreshServerAccessToken).toHaveBeenCalledWith('us-production');
    expect(upstreamFetch.mock.calls[1][1].headers.Authorization).toBe('Bearer refreshed-token');
  });
});
