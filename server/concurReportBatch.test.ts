import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { IncomingMessage, ServerResponse } from 'node:http';

const { processReport, createConcurClient } = vi.hoisted(() => ({ processReport: vi.fn(), createConcurClient: vi.fn(() => ({})) }));
vi.mock('./reportBatchPipeline', () => ({ processReport }));
vi.mock('./reportBatchConcur', () => ({ createConcurClient }));

import {
  cancelReportBatch, deleteAllReportResults, deleteSelectedReportResults, handleCancelReportBatch, handleDeleteAllReportResults,
  handleDeleteReportBatch, handleDeleteSelectedReportResults, handleGetReportBatch, handleGetReportBatchResult,
  handleListReportBatches, handleResumeReportBatch, handleStartReportBatch, REPORT_BATCH_BODY_LIMIT, REPORT_BATCH_MAX_IDS,
  resumeReportBatch, startReportBatch, validateReportIds, waitForReportBatchIdle,
} from './concurReportBatch';
import { listRuns, readResult, readRun, writeResult, writeRun, REPORT_BATCH_STALL_MS, createRun } from './reportBatchStore';

/** A stored result for one report, as the runner would have written it. */
function writeResultForTest(reportId: string): void {
  writeResult('us-uat', {
    reportId, retrievedAt: '2026-12-04T00:00:00.000Z', ownerLoginId: 'o', identityUserId: null, headerV3: null, headerV4: { state: 'none' },
    reportExceptions: { state: 'none' }, reportComments: { state: 'none' }, expenses: [],
  });
}

let dataDirectory = '';

function outcome(reportId: string, status: 'complete' | 'failed' | 'partial' = 'complete') {
  return {
    row: { reportId, status, ...(status === 'failed' ? { failedStep: 'header-v3', error: 'boom' } : { expenseCount: 0 }) },
    result: {
      reportId, retrievedAt: '2026-12-03T00:00:00.000Z', ownerLoginId: 'o', identityUserId: null, headerV3: null, headerV4: null,
      reportExceptions: { state: 'skipped' }, reportComments: { state: 'skipped' }, expenses: [],
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

function fakeRes() {
  const res = { status: 0, body: undefined as any, writeHead: vi.fn((code: number) => { res.status = code; }), end: vi.fn((text: string) => { res.body = JSON.parse(text); }) };
  return res as typeof res & ServerResponse;
}

function fakeReq(body: string | Buffer[]): IncomingMessage {
  const req = Object.assign(new EventEmitter(), { destroy: vi.fn() });
  queueMicrotask(() => {
    for (const chunk of Array.isArray(body) ? body : [Buffer.from(body)]) req.emit('data', chunk);
    req.emit('end');
  });
  return req as unknown as IncomingMessage;
}

async function settle(res: ReturnType<typeof fakeRes>) {
  await vi.waitFor(() => expect(res.end).toHaveBeenCalled());
}

beforeEach(() => {
  dataDirectory = mkdtempSync(join(tmpdir(), 'concur-report-batch-runner-'));
  process.env.DATA_DIR = dataDirectory;
  processReport.mockReset();
  processReport.mockImplementation(async (reportId: string) => outcome(reportId));
});

afterEach(async () => {
  await waitForReportBatchIdle('us-uat');
  await waitForReportBatchIdle('eu-uat');
  rmSync(dataDirectory, { recursive: true, force: true });
});

describe('validateReportIds', () => {
  it('trims, drops blanks, and dedupes in order', () => {
    expect(validateReportIds({ reportIds: [' b ', 'a', '', 'b', 'gWk$1'] })).toEqual({ ok: true, ids: ['b', 'a', 'gWk$1'] });
  });

  it('rejects bad shapes, invalid tokens, empty lists, and the cap', () => {
    expect(validateReportIds({})).toMatchObject({ ok: false });
    expect(validateReportIds({ reportIds: 'a' })).toMatchObject({ ok: false });
    expect(validateReportIds({ reportIds: ['ok', 'a/b'] })).toMatchObject({ ok: false, error: expect.stringContaining('a/b') });
    expect(validateReportIds({ reportIds: ['x'.repeat(65)] })).toMatchObject({ ok: false });
    expect(validateReportIds({ reportIds: ['  '] })).toMatchObject({ ok: false, error: expect.stringMatching(/At least one/) });
    const tooMany = Array.from({ length: REPORT_BATCH_MAX_IDS + 1 }, (_, i) => `r${i}`);
    expect(validateReportIds({ reportIds: tooMany })).toMatchObject({ ok: false, error: expect.stringMatching(/At most 500/) });
  });
});

describe('report batch runner', () => {
  it('processes every report, writing results and final row states', async () => {
    processReport.mockImplementation(async (id: string) => outcome(id, id === 'bad' ? 'failed' : 'complete'));
    const view = startReportBatch('us-uat', ['r1', 'bad', 'r3']);
    expect(view.state).toBe('running');
    await waitForReportBatchIdle('us-uat');

    const run = readRun('us-uat', view.id)!;
    expect(run.state).toBe('complete');
    expect(run.rows.map((row) => row.status)).toEqual(['complete', 'failed', 'complete']);
    expect(readResult('us-uat', 'r3')?.reportId).toBe('r3');
    expect(existsSync(join(dataDirectory, 'us-uat', 'reports', 'bad', 'result.json'))).toBe(true);
    expect(existsSync(join(dataDirectory, 'us-uat', 'reports', 'batches', view.id, 'reports'))).toBe(false);
  });

  it('allows one active run per entity but runs entities independently', async () => {
    const gate = deferred<void>();
    processReport.mockImplementation(async (id: string) => { await gate.promise; return outcome(id); });
    const first = startReportBatch('us-uat', ['r1']);
    expect(() => startReportBatch('us-uat', ['r2'])).toThrow(/already running/);
    expect(() => startReportBatch('eu-uat', ['r2'])).not.toThrow();
    gate.resolve();
    await waitForReportBatchIdle('us-uat');
    expect(readRun('us-uat', first.id)?.state).toBe('complete');
  });

  it('cancel stops scheduling new reports and lets in-flight ones finish', async () => {
    const gate = deferred<void>();
    processReport.mockImplementation(async (id: string) => { await gate.promise; return outcome(id); });
    const view = startReportBatch('us-uat', ['r1', 'r2', 'r3', 'r4']);
    await vi.waitFor(() => expect(processReport).toHaveBeenCalledTimes(2));
    expect(cancelReportBatch('us-uat', view.id).state).toBe('cancelling');
    gate.resolve();
    await waitForReportBatchIdle('us-uat');

    const run = readRun('us-uat', view.id)!;
    expect(run.state).toBe('cancelled');
    expect(run.rows.map((row) => row.status)).toEqual(['complete', 'complete', 'pending', 'pending']);
  });

  it('resume re-processes only non-complete rows', async () => {
    processReport.mockImplementation(async (id: string) => outcome(id, id === 'r2' ? 'failed' : id === 'r3' ? 'partial' : 'complete'));
    const view = startReportBatch('us-uat', ['r1', 'r2', 'r3']);
    await waitForReportBatchIdle('us-uat');
    processReport.mockClear();
    processReport.mockImplementation(async (id: string) => outcome(id));

    resumeReportBatch('us-uat', view.id);
    await waitForReportBatchIdle('us-uat');
    expect(processReport.mock.calls.map((call) => call[0]).sort()).toEqual(['r2', 'r3']);
    expect(readRun('us-uat', view.id)?.rows.every((row) => row.status === 'complete')).toBe(true);
  });

  it('reads a stale running run as interrupted and resumes it', async () => {
    const run = createRun('us-uat', ['r1', 'r2']);
    run.rows[0] = { reportId: 'r1', status: 'complete' };
    run.rows[1] = { reportId: 'r2', status: 'running' };
    writeRun(run);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + REPORT_BATCH_STALL_MS + 1000);
    const res = fakeRes();
    handleGetReportBatch(res, 'us-uat', run.id);
    vi.useRealTimers();
    expect(res.body.run).toMatchObject({ state: 'interrupted', counts: { pending: 1, complete: 1 } });

    resumeReportBatch('us-uat', run.id);
    await waitForReportBatchIdle('us-uat');
    expect(processReport.mock.calls.map((call) => call[0])).toEqual(['r2']);
  });

  it('marks the run resumable when a local failure stops it', async () => {
    createConcurClient.mockImplementationOnce(() => { throw new Error('Unknown Concur entity'); });
    const view = startReportBatch('us-uat', ['r1']);
    await waitForReportBatchIdle('us-uat');
    expect(readRun('us-uat', view.id)).toMatchObject({ state: 'cancelled', lastError: 'Unknown Concur entity', rows: [{ status: 'pending' }] });
  });
});

describe('report batch HTTP handlers', () => {
  it('starts a run (202), then lists, reads, and serves results', async () => {
    const start = fakeRes();
    handleStartReportBatch(fakeReq(JSON.stringify({ reportIds: ['r1'] })), start, 'us-uat');
    await settle(start);
    expect(start.status).toBe(202);
    const runId = start.body.run.id;
    await waitForReportBatchIdle('us-uat');

    const list = fakeRes();
    handleListReportBatches(list, 'us-uat');
    expect(list.body.runs).toEqual([expect.objectContaining({ id: runId, state: 'complete' })]);

    const result = fakeRes();
    handleGetReportBatchResult(result, 'us-uat', runId, 'r1');
    expect(result.status).toBe(200);
    expect(result.body.result.reportId).toBe('r1');

    const missing = fakeRes();
    handleGetReportBatchResult(missing, 'us-uat', runId, 'nope');
    expect(missing.status).toBe(404);
  });

  it('returns 409 with the active run on a second start', async () => {
    const gate = deferred<void>();
    processReport.mockImplementation(async (id: string) => { await gate.promise; return outcome(id); });
    const first = startReportBatch('us-uat', ['r1']);
    const res = fakeRes();
    handleStartReportBatch(fakeReq(JSON.stringify({ reportIds: ['r2'] })), res, 'us-uat');
    await settle(res);
    expect(res.status).toBe(409);
    expect(res.body.run.id).toBe(first.id);
    gate.resolve();
  });

  it('rejects invalid JSON, invalid IDs, and oversized bodies', async () => {
    const badJson = fakeRes();
    handleStartReportBatch(fakeReq('{'), badJson, 'us-uat');
    await settle(badJson);
    expect(badJson.status).toBe(400);

    const badIds = fakeRes();
    handleStartReportBatch(fakeReq(JSON.stringify({ reportIds: ['a?b'] })), badIds, 'us-uat');
    await settle(badIds);
    expect(badIds.status).toBe(400);

    const big = fakeRes();
    handleStartReportBatch(fakeReq([Buffer.alloc(REPORT_BATCH_BODY_LIMIT + 1, 'a')]), big, 'us-uat');
    await settle(big);
    expect(big.status).toBe(413);
  });

  it('rejects traversal run IDs with 400 and unknown runs with 404', () => {
    for (const handler of [handleGetReportBatch, handleCancelReportBatch, handleResumeReportBatch, handleDeleteReportBatch]) {
      const res = fakeRes();
      handler(res, 'us-uat', '../../secrets');
      expect(res.status).toBe(400);
    }
    const res = fakeRes();
    handleGetReportBatch(res, 'us-uat', '20261203T140501Z-abcdef');
    expect(res.status).toBe(404);
  });

  it('refuses to delete an active run and deletes a finished one', async () => {
    const gate = deferred<void>();
    processReport.mockImplementation(async (id: string) => { await gate.promise; return outcome(id); });
    const view = startReportBatch('us-uat', ['r1']);
    const active = fakeRes();
    handleDeleteReportBatch(active, 'us-uat', view.id);
    expect(active.status).toBe(409);
    gate.resolve();
    await waitForReportBatchIdle('us-uat');

    const done = fakeRes();
    handleDeleteReportBatch(done, 'us-uat', view.id);
    expect(done.status).toBe(200);
    expect(readRun('us-uat', view.id)).toBeNull();
  });

  it('writes downloaded receipts beside the report and keeps binary data out of result.json', async () => {
    processReport.mockResolvedValueOnce({
      row: { reportId: 'r1', status: 'complete', expenseCount: 1 },
      result: {
        reportId: 'r1', retrievedAt: '2026-12-04T00:00:00.000Z', ownerLoginId: 'o', identityUserId: null, headerV3: null,
        headerV4: { state: 'none' }, reportExceptions: { state: 'none' }, reportComments: { state: 'none' },
        expenses: [{
          expense: { expenseId: 'E1' }, entryId: 'entry-1', exceptions: { state: 'none' }, comments: { state: 'none' },
          attendees: { state: 'none' },
          receipt: { state: 'ok', data: { fileName: 'E1.pdf', contentType: 'application/pdf', bytes: 8, body: Buffer.from('%PDF-1.4') } },
        }],
      },
    });
    const view = startReportBatch('us-uat', ['r1']);
    await waitForReportBatchIdle('us-uat');

    expect(readFileSync(join(dataDirectory, 'us-uat', 'reports', 'r1', 'E1.pdf'), 'utf-8')).toBe('%PDF-1.4');
    expect(readFileSync(join(dataDirectory, 'us-uat', 'reports', 'r1', 'result.json'), 'utf-8')).not.toContain('body');
    expect(readRun('us-uat', view.id)?.rows[0].status).toBe('complete');
  });

  it('deletes every exported report once idle, keeping the runs', async () => {
    const view = startReportBatch('us-uat', ['r1', 'r2']);
    await waitForReportBatchIdle('us-uat');

    const res = fakeRes();
    handleDeleteAllReportResults(res, 'us-uat');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ deleted: 2 });
    expect(readResult('us-uat', 'r1')).toBeNull();
    expect(readRun('us-uat', view.id)?.rows.every((row) => row.status === 'complete')).toBe(true);
  });

  it('deletes only the selected reports and marks their rows not retrieved', async () => {
    startReportBatch('us-uat', ['r1', 'r2']);
    await waitForReportBatchIdle('us-uat');
    writeResultForTest('r1');
    writeResultForTest('r2');

    const res = fakeRes();
    handleDeleteSelectedReportResults(fakeReq(JSON.stringify({ reportIds: ['r1', 'unknown'] })), res, 'us-uat');
    await settle(res);
    expect(res).toMatchObject({ status: 200, body: { deleted: ['r1'], requested: 2 } });
    expect(readResult('us-uat', 'r1')).toBeNull();
    expect(readResult('us-uat', 'r2')).not.toBeNull();
    expect(listRuns('us-uat', () => false)[0].counts.pending).toBe(1);
  });

  it('rejects an invalid selected-delete body', async () => {
    for (const body of ['{', JSON.stringify({ reportIds: [] }), JSON.stringify({ reportIds: ['a/b'] }), JSON.stringify({})]) {
      const res = fakeRes();
      handleDeleteSelectedReportResults(fakeReq(body), res, 'us-uat');
      await settle(res);
      expect(res.status).toBe(400);
    }
  });

  it('refuses to delete all reports while a run is active', async () => {
    const gate = deferred<void>();
    processReport.mockImplementation(async (id: string) => { await gate.promise; return outcome(id); });
    const view = startReportBatch('us-uat', ['r1']);
    expect(() => deleteAllReportResults('us-uat')).toThrow(/already running/);
    gate.resolve();
    await waitForReportBatchIdle('us-uat');
    expect(readRun('us-uat', view.id)).not.toBeNull();
  });
});
