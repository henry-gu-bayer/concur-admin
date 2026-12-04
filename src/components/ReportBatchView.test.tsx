import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReportBatchResult, ReportBatchRow, ReportBatchRunView } from '../types';
import { WorkspaceVisible } from '../state/workspaceVisibility';

const api = vi.hoisted(() => ({
  startReportBatch: vi.fn(),
  listReportBatches: vi.fn(),
  getReportBatch: vi.fn(),
  getReportBatchResult: vi.fn(),
  cancelReportBatch: vi.fn(),
  resumeReportBatch: vi.fn(),
  deleteReportBatch: vi.fn(),
  deleteAllReportResults: vi.fn(),
}));

vi.mock('../api/reportBatchApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/reportBatchApi')>()),
  ...api,
}));

import { ReportBatchActiveError } from '../api/reportBatchApi';
import { ReportBatchView, REPORT_BATCH_POLL_MS } from './ReportBatchView';
import { clearReportBatchResultCache } from './ReportBatchDetail';
import { reportBatchViewSessions } from './reportBatchSessionCache';

function makeRun(rows: ReportBatchRow[], state: ReportBatchRunView['state'] = 'complete', id = '20261203T140501Z-abcdef'): ReportBatchRunView {
  const counts = { total: rows.length, pending: 0, running: 0, complete: 0, partial: 0, failed: 0 };
  for (const row of rows) counts[row.status] += 1;
  return { version: 1, id, entityId: 'us-uat', createdAt: '2026-12-03T14:05:01.000Z', updatedAt: '2026-12-03T14:05:01.000Z', state, lastHeartbeatAt: '2026-12-03T14:05:01.000Z', rows, counts };
}

function summary(run: ReportBatchRunView) {
  const { rows: _rows, ...rest } = run;
  return rest;
}

const ROWS: ReportBatchRow[] = [
  { reportId: 'R1', status: 'complete', ownerLoginId: 'alice@x.com', reportName: 'Berlin trip', approvalStatus: 'Approved', total: 120, currencyCode: 'EUR', expenseCount: 2, retrievedAt: 't1' },
  { reportId: 'R2', status: 'failed', ownerLoginId: 'bob@x.com', failedStep: 'header-v3', error: 'Report not found', retrievedAt: 't2' },
  { reportId: 'R3', status: 'partial', ownerLoginId: 'carol@x.com', reportName: 'Paris', sectionErrors: 1, expenseCount: 0, retrievedAt: 't3' },
];

const RESULT_R1: ReportBatchResult = {
  reportId: 'R1', retrievedAt: 't1', ownerLoginId: 'alice@x.com', identityUserId: 'uuid',
  headerV3: { ID: 'R1', Name: 'Berlin trip', OwnerLoginID: 'alice@x.com', Total: 120, CurrencyCode: 'EUR', ApprovalStatusName: 'Approved' },
  headerV4: { state: 'ok', data: { reportNumber: 'RN-1' } },
  reportExceptions: { state: 'ok', data: [{ exceptionCode: 'RPTX', message: 'Report level warning' }] },
  reportComments: { state: 'ok', data: [{ comment: 'Header note' }] },
  expenses: [
    {
      expense: { expenseId: 'E1', expenseType: { name: 'Hotel' }, transactionDate: '2026-11-02', transactionAmount: { value: 100, currencyCode: 'EUR' }, businessPurpose: 'Customer visit' },
      exceptions: { state: 'ok', data: [{ exceptionCode: 'EXPX', message: 'Missing receipt', isBlocking: true }] },
      comments: { state: 'unavailable', status: 400 },
      receipt: { state: 'ok', data: { fileName: 'E1.pdf', contentType: 'application/pdf', bytes: 2048 } },
      attendees: { state: 'ok', data: { noShowAttendeeCount: 0, attendees: [{ id: 'A1', firstName: 'Ann', lastName: 'Lee', attendeeTypeCode: 'BUSGUEST', association: {} }] } },
    },
  ],
};

const RESULT_R2: ReportBatchResult = {
  reportId: 'R2', retrievedAt: 't2', ownerLoginId: 'bob@x.com', identityUserId: null, headerV3: null, headerV4: { state: 'none' },
  reportExceptions: { state: 'none' }, reportComments: { state: 'none' }, expenses: [], failedStep: 'header-v3', error: 'Report not found',
};

function renderView(visible = true) {
  return render(<WorkspaceVisible.Provider value={visible}><ReportBatchView /></WorkspaceVisible.Provider>);
}

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  reportBatchViewSessions.clear();
  clearReportBatchResultCache();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('ReportBatchView input', () => {
  it('opens the input when no batch exists and summarises the pasted IDs', async () => {
    api.listReportBatches.mockResolvedValue([]);
    const user = userEvent.setup();
    renderView();

    const textarea = await screen.findByLabelText('Report IDs');
    const start = screen.getByRole('button', { name: 'Start retrieval' });
    expect(start).toBeDisabled();

    await user.type(textarea, 'R1, R2{enter}R1 a/b');
    expect(screen.getByText('2 report IDs · 1 duplicate removed · 1 invalid')).toBeInTheDocument();
    expect(screen.getByText(/Invalid tokens are excluded \(1\)/)).toBeInTheDocument();
    expect(start).toBeEnabled();
  });

  it('loads a CSV upload into the textarea using the Report ID column', async () => {
    api.listReportBatches.mockResolvedValue([]);
    const user = userEvent.setup();
    renderView();
    await screen.findByLabelText('Report IDs');

    await user.upload(screen.getByLabelText('Report ID file'), new File(['Owner,Report ID\nalice,R1\nbob,R2\nbob,R2\n'], 'ids.csv', { type: 'text/csv' }));
    await waitFor(() => expect(screen.getByLabelText('Report IDs')).toHaveValue('R1\nR2'));
    expect(screen.getByText('ids.csv: 2 report IDs · 1 duplicate removed')).toBeInTheDocument();
  });

  it('rejects files over 2 MB', async () => {
    api.listReportBatches.mockResolvedValue([]);
    const user = userEvent.setup();
    renderView();
    await screen.findByLabelText('Report IDs');
    const file = new File(['R1'], 'big.txt', { type: 'text/plain' });
    Object.defineProperty(file, 'size', { value: 3 * 1024 * 1024 });

    await user.upload(screen.getByLabelText('Report ID file'), file);
    expect(await screen.findByRole('alert')).toHaveTextContent('big.txt is larger than 2 MB.');
  });

  it('blocks Start over the cap', async () => {
    api.listReportBatches.mockResolvedValue([]);
    const user = userEvent.setup();
    renderView();
    const textarea = await screen.findByLabelText('Report IDs');
    await user.click(textarea);
    await user.paste(Array.from({ length: 501 }, (_, i) => `R${i}`).join('\n'));
    expect(screen.getByText(/at most 500 per batch/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start retrieval' })).toBeDisabled();
  });
});

describe('ReportBatchView runs', () => {
  it('starts a batch, polls progress, and stops polling once complete', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.listReportBatches.mockResolvedValue([]);
    const running = makeRun([{ reportId: 'R1', status: 'running' }, { reportId: 'R2', status: 'pending' }], 'running');
    const done = makeRun([ROWS[0], { ...ROWS[0], reportId: 'R2' }], 'complete');
    api.startReportBatch.mockResolvedValue(running);
    // The first read (selecting the started run) still sees it running; the poll sees it done.
    api.getReportBatch.mockResolvedValueOnce(running).mockResolvedValue(done);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderView();

    await user.type(await screen.findByLabelText('Report IDs'), 'R1 R2');
    await user.click(screen.getByRole('button', { name: 'Start retrieval' }));
    expect(api.startReportBatch).toHaveBeenCalledWith(['R1', 'R2']);
    expect(await screen.findByText('0 of 2 reports · 0 failed · 0 partial')).toBeInTheDocument();

    api.listReportBatches.mockResolvedValue([summary(done)]);
    await act(async () => { await vi.advanceTimersByTimeAsync(REPORT_BATCH_POLL_MS); });
    expect(await screen.findByText(/2 of 2 reports retrieved/)).toBeInTheDocument();
    const polls = api.getReportBatch.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(REPORT_BATCH_POLL_MS * 3); });
    expect(api.getReportBatch.mock.calls.length).toBe(polls);
  });

  it('does not poll while the workspace is hidden', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const running = makeRun([{ reportId: 'R1', status: 'running' }], 'running');
    api.listReportBatches.mockResolvedValue([summary(running)]);
    api.getReportBatch.mockResolvedValue(running);
    renderView(false);
    await waitFor(() => expect(api.getReportBatch).toHaveBeenCalledTimes(1));
    await act(async () => { await vi.advanceTimersByTimeAsync(REPORT_BATCH_POLL_MS * 3); });
    expect(api.getReportBatch).toHaveBeenCalledTimes(1);
  });

  it('selects the active run when another batch is already running', async () => {
    api.listReportBatches.mockResolvedValue([]);
    const active = makeRun([{ reportId: 'X1', status: 'running' }], 'running', '20261203T100000Z-zzzzzz');
    api.startReportBatch.mockRejectedValue(new ReportBatchActiveError('busy', active));
    api.getReportBatch.mockResolvedValue(active);
    const user = userEvent.setup();
    renderView();

    await user.type(await screen.findByLabelText('Report IDs'), 'R1');
    await user.click(screen.getByRole('button', { name: 'Start retrieval' }));
    expect(await screen.findByText('A batch is already running for this entity.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  });

  it('offers Retry failed, Resume, and Delete by state', async () => {
    const complete = makeRun(ROWS, 'complete');
    api.listReportBatches.mockResolvedValue([summary(complete)]);
    api.getReportBatch.mockResolvedValue(complete);
    api.resumeReportBatch.mockResolvedValue(makeRun(ROWS.map((row) => ({ ...row, status: row.status === 'complete' ? 'complete' : 'pending' })), 'running'));
    const user = userEvent.setup();
    renderView();

    await user.click(await screen.findByRole('button', { name: 'Retry failed' }));
    expect(api.resumeReportBatch).toHaveBeenCalledWith(complete.id);
    expect(await screen.findByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete run' })).not.toBeInTheDocument();
  });

  it('labels an interrupted run Resume', async () => {
    const interrupted = makeRun([{ reportId: 'R1', status: 'pending' }], 'interrupted');
    api.listReportBatches.mockResolvedValue([summary(interrupted)]);
    api.getReportBatch.mockResolvedValue(interrupted);
    renderView();
    expect(await screen.findByRole('button', { name: 'Resume' })).toBeInTheDocument();
  });

  it('deletes every exported report after confirmation and keeps the runs', async () => {
    const run = makeRun(ROWS, 'complete');
    api.listReportBatches.mockResolvedValue([summary(run)]);
    api.getReportBatch.mockResolvedValue(run);
    api.deleteAllReportResults.mockResolvedValue(3);
    const user = userEvent.setup();
    renderView();

    await user.click(await screen.findByRole('button', { name: 'Delete all reports' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete all exported reports?' });
    await user.click(within(dialog).getByRole('button', { name: 'Delete all reports' }));
    expect(api.deleteAllReportResults).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('3 exported reports deleted. Resume a batch to retrieve them again.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('disables Delete all reports while a batch is running', async () => {
    const running = makeRun([{ reportId: 'R1', status: 'running' }], 'running');
    api.listReportBatches.mockResolvedValue([summary(running)]);
    api.getReportBatch.mockResolvedValue(running);
    renderView();
    expect(await screen.findByRole('button', { name: 'Delete all reports' })).toBeDisabled();
  });

  it('deletes a run after confirmation and selects the next one', async () => {
    const newer = makeRun(ROWS, 'complete', '20261203T140501Z-bbbbbb');
    const older = makeRun([ROWS[0]], 'complete', '20261202T140501Z-aaaaaa');
    api.listReportBatches.mockResolvedValueOnce([summary(newer), summary(older)]).mockResolvedValue([summary(older)]);
    api.getReportBatch.mockImplementation(async (id: string) => (id === newer.id ? newer : older));
    api.deleteReportBatch.mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderView();

    await user.click(await screen.findByRole('button', { name: 'Delete run' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete this batch run?' });
    await user.click(within(dialog).getByRole('button', { name: 'Delete run' }));
    expect(api.deleteReportBatch).toHaveBeenCalledWith(newer.id);
    await waitFor(() => expect(api.getReportBatch).toHaveBeenLastCalledWith(older.id));
  });
});

describe('ReportBatchView results', () => {
  async function renderComplete() {
    const run = makeRun(ROWS, 'complete');
    api.listReportBatches.mockResolvedValue([summary(run)]);
    api.getReportBatch.mockResolvedValue(run);
    api.getReportBatchResult.mockImplementation(async (_runId: string, reportId: string) => (reportId === 'R1' ? RESULT_R1 : RESULT_R2));
    const user = userEvent.setup();
    renderView();
    await screen.findByRole('table', { name: 'Batch reports' });
    return user;
  }

  it('filters rows by status and text, with Clear filters', async () => {
    const user = await renderComplete();
    const table = screen.getByRole('table', { name: 'Batch reports' });
    expect(within(table).getAllByRole('row')).toHaveLength(4);

    await user.click(screen.getByRole('button', { name: 'Failed 1' }));
    expect(within(table).getByText('R2')).toBeInTheDocument();
    expect(within(table).queryByText('R1')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'All 3' }));
    await user.type(screen.getByLabelText('Filter reports'), 'nobody');
    expect(screen.getByText('No reports match')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(within(screen.getByRole('table', { name: 'Batch reports' })).getAllByRole('row')).toHaveLength(4);
  });

  it('shows header, v4 supplement, report and expense sections for a selected report', async () => {
    const user = await renderComplete();
    await user.click(screen.getByText('Berlin trip'));
    const detail = screen.getByRole('region', { name: 'Report batch detail' });

    expect(await within(detail).findByRole('button', { name: 'Collapse Report header (Reports v3)' })).toBeInTheDocument();
    expect(within(detail).getAllByText('alice@x.com').length).toBeGreaterThan(0);
    await user.click(within(detail).getByRole('button', { name: 'Expand Reports v4 supplement' }));
    expect(within(detail).getByText('RN-1')).toBeInTheDocument();
    await user.click(within(detail).getByRole('button', { name: 'Expand Report exceptions (v4)' }));
    expect(within(detail).getByText('Report level warning')).toBeInTheDocument();
    await user.click(within(detail).getByRole('button', { name: 'Expand Report comments (v4)' }));
    expect(within(detail).getByText('Header note')).toBeInTheDocument();

    await user.click(within(detail).getByRole('button', { name: 'Expand expense 1: Hotel' }));
    expect(within(detail).getByText('Ann Lee')).toBeInTheDocument();
    expect(within(detail).getByText('Missing receipt')).toBeInTheDocument();
    expect(within(detail).getByText('Not available (HTTP 400) — see API Logs for the Concur response.')).toBeInTheDocument();
    expect(within(detail).getByText(/Expense 1 comments/)).toBeInTheDocument();
    expect(within(detail).getByText('Customer visit')).toBeInTheDocument();
    expect(within(detail).getByRole('link', { name: /E1.pdf/ })).toHaveAttribute('href', '/api/local/report-batch/reports/E1/files/E1.pdf');
  });

  it('reads a stored result once and reuses it on re-select', async () => {
    const user = await renderComplete();
    await user.click(screen.getByText('Berlin trip'));
    await screen.findByRole('button', { name: 'Collapse Report header (Reports v3)' });
    await user.click(screen.getByText('Paris'));
    await user.click(screen.getByText('Berlin trip'));
    await screen.findByRole('button', { name: 'Collapse Report header (Reports v3)' });
    expect(api.getReportBatchResult.mock.calls.filter((call) => call[1] === 'R1')).toHaveLength(1);
  });

  it('shows the failed step and message for a failed report', async () => {
    const user = await renderComplete();
    await user.click(screen.getByText('R2'));
    const alert = await within(screen.getByRole('region', { name: 'Report batch detail' })).findByRole('alert');
    expect(alert).toHaveTextContent('Failed at Report header (Reports v3)');
    expect(alert).toHaveTextContent('Report not found');
  });

  it('reads results stored in the earlier shape without showing their error payloads', async () => {
    const run = makeRun([ROWS[0]], 'complete');
    api.listReportBatches.mockResolvedValue([summary(run)]);
    api.getReportBatch.mockResolvedValue(run);
    api.getReportBatchResult.mockResolvedValue({
      ...RESULT_R1,
      headerV4: null,
      headerV4Error: 'HTTP 500 — {"errorMessage":"boom"}',
      reportComments: { state: 'error', error: 'HTTP 400 — {"errorMessage":"Accept-Language provided is invalid"}' },
      expenses: [{ ...RESULT_R1.expenses[0], comments: { state: 'skipped' }, attendees: { state: 'error', error: 'HTTP 400 — raw' } }],
    });
    const user = userEvent.setup();
    renderView();
    await user.click(await screen.findByText('Berlin trip'));
    const detail = screen.getByRole('region', { name: 'Report batch detail' });
    expect(await within(detail).findByText(/Reports v4 header, Report comments, Expense 1 attendees/)).toBeInTheDocument();
    await user.click(within(detail).getByRole('button', { name: 'Expand expense 1: Hotel' }));
    expect(within(detail).queryByText(/Accept-Language/)).not.toBeInTheDocument();
    expect(within(detail).queryByText(/boom|HTTP 400 — raw/)).not.toBeInTheDocument();
  });

  it('opens the raw JSON in a dialog', async () => {
    const user = await renderComplete();
    await user.click(screen.getByText('Berlin trip'));
    await user.click(await screen.findByRole('button', { name: 'View raw JSON' }));
    expect(within(screen.getByRole('dialog', { name: 'Raw result · R1' })).getByText(/"reportNumber": "RN-1"/)).toBeInTheDocument();
  });
});
