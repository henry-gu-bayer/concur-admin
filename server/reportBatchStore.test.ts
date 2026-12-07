import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  createRun, deleteAllResults, deleteResult, deleteResults, deleteRun, listAllReportRows, markResultsMissing, InvalidRunIdError, isValidRunId, listRuns, newRunId, readResult,
  readRun, REPORT_BATCH_STALL_MS, reportFilePath, reportFolderName, viewRun, writeReceipt, writeResult, writeRun, type ReportBatchResult,
} from './reportBatchStore';

let dataDirectory = '';

beforeEach(() => {
  dataDirectory = mkdtempSync(join(tmpdir(), 'concur-report-batch-'));
  process.env.DATA_DIR = dataDirectory;
});

afterEach(() => { rmSync(dataDirectory, { recursive: true, force: true }); });

function result(reportId: string): ReportBatchResult {
  return {
    reportId, retrievedAt: '2026-12-03T00:00:00.000Z', ownerLoginId: 'a@b.com', identityUserId: 'uuid',
    headerV3: { ID: reportId }, headerV4: { state: 'none' }, reportExceptions: { state: 'none' }, reportComments: { state: 'ok', data: [] }, expenses: [],
  };
}

const reportsRoot = () => join(dataDirectory, 'us-uat', 'reports');

describe('run IDs', () => {
  it('are compact, sortable, and Windows-safe', () => {
    const id = newRunId(new Date('2026-12-03T14:05:01.123Z'));
    expect(id).toMatch(/^20261203T140501Z-[a-z0-9]{6}$/);
    expect(isValidRunId(id)).toBe(true);
  });

  it('rejects traversal and malformed values', () => {
    for (const bad of ['..', '../x', '20261203T140501Z-abc/de', '%2e%2e', '20261203T140501Z-ABCDEF', '']) {
      expect(isValidRunId(bad)).toBe(false);
    }
    expect(() => readRun('us-uat', '../../etc')).toThrow(InvalidRunIdError);
    expect(() => deleteRun('us-uat', '..')).toThrow(InvalidRunIdError);
  });
});

describe('report folders', () => {
  it('uses the Report ID as the folder name when it is a safe Windows name', () => {
    expect(reportFolderName('gWk$1')).toBe('gWk$1');
    expect(reportFolderName('A936F95349584D38B4B1')).toBe('A936F95349584D38B4B1');
  });

  it('falls back to a readable prefix plus a hash for unsafe names', () => {
    for (const unsafe of ['gWk$1/x', 'a\\b', '..', '.hidden', 'trailing.', 'CON', 'com1', 'batches', 'x'.repeat(101)]) {
      const name = reportFolderName(unsafe);
      expect(name).toMatch(/^[A-Za-z0-9$._-]{1,100}~[0-9a-f]{16}$/);
      expect(name).not.toBe(unsafe);
      expect(name).not.toBe('batches');
      expect(reportFolderName(unsafe)).toBe(name);
    }
  });
});

describe('runs and results', () => {
  it('round-trips a run with pending rows', () => {
    const run = createRun('us-uat', ['r1', 'r2']);
    expect(readRun('us-uat', run.id)).toMatchObject({ state: 'running', rows: [{ reportId: 'r1', status: 'pending' }, { reportId: 'r2', status: 'pending' }] });
    expect(existsSync(join(reportsRoot(), 'batches', run.id, 'run.json'))).toBe(true);
  });

  it('exports each report as its own folder, independent of any run', () => {
    const run = createRun('us-uat', ['gWk$1']);
    writeResult('us-uat', result('gWk$1'));
    const file = join(reportsRoot(), 'gWk$1', 'result.json');
    const text = readFileSync(file, 'utf-8');
    expect(JSON.parse(text).reportId).toBe('gWk$1');
    // Written indented with line breaks so the files are readable in an editor.
    expect(text).toContain('{\n  "reportId": "gWk$1",\n');
    expect(readFileSync(join(reportsRoot(), 'batches', run.id, 'run.json'), 'utf-8')).toContain('\n  "rows": [\n');
    expect(readResult('us-uat', 'gWk$1')?.headerV3).toEqual({ ID: 'gWk$1' });
    expect(readResult('us-uat', 'other')).toBeNull();
  });

  it('overwrites the folder when the same report is retrieved again', () => {
    writeResult('us-uat', result('r1'));
    writeResult('us-uat', { ...result('r1'), retrievedAt: '2026-12-04T00:00:00.000Z' });
    expect(readResult('us-uat', 'r1')?.retrievedAt).toBe('2026-12-04T00:00:00.000Z');
    expect(existsSync(join(reportsRoot(), 'r1'))).toBe(true);
  });

  it('keeps batch runs when a report folder is deleted', () => {
    const run = createRun('us-uat', ['r1']);
    writeResult('us-uat', result('r1'));
    deleteResult('us-uat', 'r1');
    expect(readResult('us-uat', 'r1')).toBeNull();
    expect(readRun('us-uat', run.id)).not.toBeNull();
  });

  it('deletes every exported report but not the batches directory', () => {
    createRun('us-uat', ['r1']);
    writeResult('us-uat', result('r1'));
    writeResult('us-uat', result('r2'));
    writeResult('us-uat', result('gWk$1/x'));
    mkdirSync(join(reportsRoot(), 'batches'), { recursive: true });
    writeFileSync(join(reportsRoot(), 'batches', 'keep.txt'), 'x');

    expect(deleteAllResults('us-uat')).toBe(3);
    expect(readResult('us-uat', 'r1')).toBeNull();
    expect(readResult('us-uat', 'r2')).toBeNull();
    expect(existsSync(join(reportsRoot(), 'batches', 'keep.txt'))).toBe(true);
    expect(deleteAllResults('us-uat')).toBe(0);
  });

  it('lists runs newest first with counts and without rows', () => {
    const older = createRun('us-uat', ['a'], new Date('2026-12-01T00:00:00Z'));
    const newer = createRun('us-uat', ['b', 'c'], new Date('2026-12-02T00:00:00Z'));
    newer.rows[0].status = 'complete';
    writeRun(newer);
    const runs = listRuns('us-uat', () => true);
    expect(runs.map((run) => run.id)).toEqual([newer.id, older.id]);
    expect(runs[0].counts).toMatchObject({ total: 2, complete: 1, pending: 1 });
    expect(runs[0]).not.toHaveProperty('rows');
  });

  it('derives interrupted from a stale heartbeat when the run is not active', () => {
    const run = createRun('us-uat', ['a', 'b']);
    run.rows[0].status = 'running';
    const later = Date.parse(run.lastHeartbeatAt) + REPORT_BATCH_STALL_MS + 1;
    const view = viewRun(run, false, later);
    expect(view.state).toBe('interrupted');
    expect(view.rows[0].status).toBe('pending');
    expect(view.counts.pending).toBe(2);
    expect(viewRun(run, true, later).state).toBe('running');
    expect(viewRun(run, false, Date.parse(run.lastHeartbeatAt) + 1000).state).toBe('running');
  });

  it('deletes a run directory', () => {
    const run = createRun('us-uat', ['a']);
    deleteRun('us-uat', run.id);
    expect(readRun('us-uat', run.id)).toBeNull();
  });
});
describe('receipts', () => {
  it('writes a receipt as a binary file in the report folder', () => {
    writeResult('us-uat', result('r1'));
    writeReceipt('us-uat', 'r1', 'r1.pdf', Buffer.from('%PDF-1.4 test'));
    expect(readFileSync(reportFilePath('us-uat', 'r1', 'r1.pdf'), 'utf-8')).toBe('%PDF-1.4 test');
  });

  it('never serializes a receipt body into result.json', () => {
    writeResult('us-uat', {
      ...result('r1'),
      expenses: [{
        expense: { expenseId: 'r1' }, entryId: 'entry-1',
        exceptions: { state: 'none' }, comments: { state: 'none' }, attendees: { state: 'none' },
        receipt: { state: 'ok', data: { fileName: 'r1.pdf', contentType: 'application/pdf', bytes: 9, body: Buffer.from('%PDF-1.4') } },
      }],
    });
    const text = readFileSync(join(reportsRoot(), 'r1', 'result.json'), 'utf-8');
    expect(text).not.toContain('body');
    expect(JSON.parse(text).expenses[0].receipt).toEqual({ state: 'ok', data: { fileName: 'r1.pdf', contentType: 'application/pdf', bytes: 9 } });
  });

  it('drops receipts the new result no longer produces', () => {
    writeResult('us-uat', {
      ...result('r1'),
      expenses: [{
        expense: {}, entryId: 'entry-1', exceptions: { state: 'none' }, comments: { state: 'none' }, attendees: { state: 'none' },
        receipt: { state: 'ok', data: { fileName: 'r1.pdf', contentType: 'application/pdf', bytes: 1 } },
      }],
    });
    writeReceipt('us-uat', 'r1', 'r1.pdf', Buffer.from('x'));
    writeReceipt('us-uat', 'r1', 'stale.pdf', Buffer.from('x'));

    writeResult('us-uat', result('r1'));
    expect(existsSync(reportFilePath('us-uat', 'r1', 'r1.pdf'))).toBe(false);
    expect(existsSync(reportFilePath('us-uat', 'r1', 'stale.pdf'))).toBe(false);
    expect(existsSync(reportFilePath('us-uat', 'r1', 'result.json'))).toBe(true);
  });
});

describe('delete selected results', () => {
  it('removes only the requested folders, including hashed names', () => {
    writeResult('us-uat', result('r1'));
    writeResult('us-uat', result('r2'));
    writeResult('us-uat', result('gWk$1/x'));
    expect(deleteResults('us-uat', ['r1', 'gWk$1/x', 'missing'])).toEqual(['r1', 'gWk$1/x']);
    expect(readResult('us-uat', 'r1')).toBeNull();
    expect(readResult('us-uat', 'gWk$1/x')).toBeNull();
    expect(readResult('us-uat', 'r2')).not.toBeNull();
  });

  it('marks deleted rows as not retrieved and keeps the run', () => {
    const run = createRun('us-uat', ['r1', 'r2']);
    run.rows = [{ reportId: 'r1', status: 'complete' }, { reportId: 'r2', status: 'complete' }];
    writeRun(run);
    expect(markResultsMissing(run, ['r1'])).toBe(true);
    expect(readRun('us-uat', run.id)?.rows).toEqual([{ reportId: 'r1', status: 'pending' }, { reportId: 'r2', status: 'complete' }]);
    expect(markResultsMissing(run, ['unknown'])).toBe(false);
  });
});

describe('all reports', () => {
  it('merges runs into one row per report, newest run winning', () => {
    const older = createRun('us-uat', ['r1', 'r2'], new Date('2026-12-01T00:00:00Z'));
    older.rows = [{ reportId: 'r1', status: 'failed', retrievedAt: '2026-12-01T01:00:00.000Z' }, { reportId: 'r2', status: 'complete', retrievedAt: '2026-12-01T01:00:00.000Z' }];
    writeRun(older);
    const newer = createRun('us-uat', ['r1'], new Date('2026-12-05T00:00:00Z'));
    newer.rows = [{ reportId: 'r1', status: 'complete', retrievedAt: '2026-12-05T01:00:00.000Z' }];
    writeRun(newer);

    const rows = listAllReportRows('us-uat', () => false);
    expect(rows.map((row) => [row.reportId, row.status, row.runId])).toEqual([
      ['r1', 'complete', newer.id],
      ['r2', 'complete', older.id],
    ]);
  });

  it('includes exported folders that no listed run mentions', () => {
    writeResult('us-uat', result('orphan'));
    const rows = listAllReportRows('us-uat', () => false);
    expect(rows).toEqual([expect.objectContaining({ reportId: 'orphan', runId: null, status: 'complete' })]);
  });

  it('returns an empty list for an entity with nothing exported', () => {
    expect(listAllReportRows('us-uat', () => false)).toEqual([]);
  });
});
