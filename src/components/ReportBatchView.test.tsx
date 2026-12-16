import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReceiptExtractionStatus, ReportBatchResult, ReportBatchRow, ReportBatchRunView } from '../types';
import { WorkspaceVisible } from '../state/workspaceVisibility';

const api = vi.hoisted(() => ({
  startReportBatch: vi.fn(),
  listReportBatches: vi.fn(),
  getReportBatch: vi.fn(),
  listAllReportRows: vi.fn(),
  getReportBatchResult: vi.fn(),
  cancelReportBatch: vi.fn(),
  resumeReportBatch: vi.fn(),
  deleteSelectedReportResults: vi.fn(),
  deleteAllReportResults: vi.fn(),
  fetchReportBatchReceiptFile: vi.fn(async () => ({
    blob: new Blob(['%PDF-1.4'], { type: 'application/pdf' }),
    contentType: 'application/pdf',
    fileName: 'E1.pdf',
  })),
}));

vi.mock('../api/reportBatchApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/reportBatchApi')>()),
  ...api,
}));

const aiApi = vi.hoisted(() => ({
  getAiStatus: vi.fn(async () => ({ configured: true, defaultModel: 'text', imageModel: 'vision' })),
  getReceiptExtraction: vi.fn(async (reportId: string): Promise<ReceiptExtractionStatus> => ({ reportId, running: false, expenseIds: [], items: {}, updatedAt: null })),
  startReceiptExtraction: vi.fn(),
  cancelReceiptExtraction: vi.fn(),
  receiptPageUrl: (reportId: string, expenseId: string, page: number) => `/api/local/ai/receipt-pages/${reportId}/${expenseId}/${page}`,
  RECEIPT_EXTRACT_POLL_MS: 3_000,
}));

vi.mock('../api/aiApi', () => aiApi);

vi.mock('../api/reportFormFieldsApi', () => ({
  fetchReportFormFields: vi.fn().mockResolvedValue([
    { fieldId: 'Name', fieldName: 'Report name', fieldSequence: 1 },
    { fieldId: 'OwnerLoginID', fieldName: 'Owner login ID', fieldSequence: 2 },
  ]),
  fetchLinkedReportValue: vi.fn(),
}));

vi.mock('../api/expenseFormFieldsApi', () => ({
  fetchExpenseFormFields: vi.fn().mockResolvedValue([
    { fieldId: 'ExpName', fieldName: 'Expense type', fieldSequence: 1 },
    { fieldId: 'TxnAmount', fieldName: 'Amount', fieldSequence: 2 },
    { fieldId: 'BusinessPurpose', fieldName: 'Business purpose', fieldSequence: 3 },
  ]),
}));

import { ReportBatchActiveError } from '../api/reportBatchApi';
import { ReportBatchView, REPORT_BATCH_POLL_MS } from './ReportBatchView';
import { clearReportBatchResultCache } from './ReportBatchDetail';
import { reportBatchViewSessions } from './reportBatchSessionCache';
import { setActiveEntity } from '../entities/entityStore';

const RUN_ID = '20261203T140501Z-abcdef';

function makeRun(rows: ReportBatchRow[], state: ReportBatchRunView['state'] = 'complete', id = RUN_ID, createdAt = '2026-12-03T14:05:01.000Z'): ReportBatchRunView {
  const counts = { total: rows.length, pending: 0, running: 0, complete: 0, partial: 0, failed: 0 };
  for (const row of rows) counts[row.status] += 1;
  return { version: 1, id, entityId: 'us-uat', createdAt, updatedAt: createdAt, state, lastHeartbeatAt: createdAt, rows, counts };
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

/**
 * The all-reports view is the default. Unless a test set its own rows, mirror
 * whatever run mock is active so existing single-batch tests keep working.
 */
let customAllRows = false;

function renderView(visible = true) {
  if (!customAllRows) {
    api.listAllReportRows.mockImplementation(async () => {
      const run = await api.getReportBatch();
      return run.rows.map((row: ReportBatchRow) => ({ ...row, runId: run.id, runCreatedAt: run.createdAt }));
    });
  }
  return render(<WorkspaceVisible.Provider value={visible}><ReportBatchView /></WorkspaceVisible.Provider>);
}

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  for (const fn of Object.values(aiApi)) if (typeof fn === 'function' && 'mockReset' in fn) (fn as ReturnType<typeof vi.fn>).mockReset();
  aiApi.getAiStatus.mockResolvedValue({ configured: true, defaultModel: 'text', imageModel: 'vision' });
  aiApi.getReceiptExtraction.mockResolvedValue({ reportId: 'R1', running: false, expenseIds: [], items: {}, updatedAt: null });
  api.fetchReportBatchReceiptFile.mockResolvedValue({
    blob: new Blob(['%PDF-1.4'], { type: 'application/pdf' }),
    contentType: 'application/pdf',
    fileName: 'E1.pdf',
  });
  api.listAllReportRows.mockResolvedValue([]);
  customAllRows = false;
  reportBatchViewSessions.clear();
  clearReportBatchResultCache();
  setActiveEntity('us-uat');
  if (typeof URL.createObjectURL !== 'function') {
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: () => 'blob:mock-receipt' });
  }
  if (typeof URL.revokeObjectURL !== 'function') {
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: () => undefined });
  }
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
    expect((await screen.findAllByRole('alert')).some((node) => node.textContent?.includes('big.txt is larger than 2 MB.'))).toBe(true);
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
    // Reads before the poll see it running; the poll sees it done.
    let polled = false;
    api.getReportBatch.mockImplementation(async () => (polled ? done : running));
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderView();

    await user.type(await screen.findByLabelText('Report IDs'), 'R1 R2');
    await user.click(screen.getByRole('button', { name: 'Start retrieval' }));
    expect(api.startReportBatch).toHaveBeenCalledWith(['R1', 'R2']);
    expect(await screen.findByText('0 of 2 reports · 0 failed · 0 partial')).toBeInTheDocument();

    api.listReportBatches.mockResolvedValue([summary(done)]);
    polled = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(REPORT_BATCH_POLL_MS); });
    expect(await screen.findByText(/2 of 2 reports retrieved/)).toBeInTheDocument();
    const polls = api.getReportBatch.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(REPORT_BATCH_POLL_MS * 3); });
    expect(api.getReportBatch.mock.calls.length).toBe(polls);
  });

  it('shows the run elapsed time in the progress bar and after it completes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-12-03T14:06:46.000Z')); // 105s after createdAt
    const running = makeRun([{ reportId: 'R1', status: 'running' }], 'running');
    api.listReportBatches.mockResolvedValue([summary(running)]);
    api.getReportBatch.mockResolvedValue(running);
    const { unmount } = renderView();
    expect(await screen.findByText('1m 45s')).toBeInTheDocument(); // the progress bar's own clock
    unmount();

    // 2m 05s after its start, an hour later, so reopening shows the real duration.
    vi.setSystemTime(new Date('2026-12-03T14:07:06.000Z'));
    const complete = makeRun([ROWS[0]], 'complete');
    api.listReportBatches.mockResolvedValue([summary(complete)]);
    api.getReportBatch.mockResolvedValue(complete);
    renderView();
    expect(await screen.findByText((_, node) => node?.textContent === '1 of 1 reports retrieved · 1 complete · 0 partial · 0 failed · 2m 05s elapsed')).toBeInTheDocument();
  });

  it('does not poll while the workspace is hidden', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const running = makeRun([{ reportId: 'R1', status: 'running' }], 'running');
    api.listReportBatches.mockResolvedValue([summary(running)]);
    api.getReportBatch.mockResolvedValue(running);
    renderView(false);
    await waitFor(() => expect(api.getReportBatch).toHaveBeenCalled());
    const initial = api.getReportBatch.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(REPORT_BATCH_POLL_MS * 3); });
    // Hidden means no polling — only the one-off loads, none repeating.
    expect(api.getReportBatch.mock.calls.length).toBe(initial);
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
    expect(screen.queryByRole('button', { name: /^Delete run/ })).not.toBeInTheDocument();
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

  it('no longer offers Delete run', async () => {
    const run = makeRun(ROWS, 'complete');
    api.listReportBatches.mockResolvedValue([summary(run)]);
    api.getReportBatch.mockResolvedValue(run);
    renderView();
    await screen.findByRole('table', { name: 'Batch reports' });
    expect(screen.queryByRole('button', { name: /Delete run/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete all reports' })).toBeInTheDocument();
  });

  it('checks reports and deletes only the selected ones', async () => {
    const run = makeRun(ROWS, 'complete');
    api.listReportBatches.mockResolvedValue([summary(run)]);
    api.getReportBatch.mockResolvedValue(run);
    api.deleteSelectedReportResults.mockResolvedValue(['R1', 'R3']);
    const user = userEvent.setup();
    renderView();

    await screen.findByRole('table', { name: 'Batch reports' });
    expect(screen.queryByRole('button', { name: /^Delete selected/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Select R1 for deletion' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select R3 for deletion' }));

    const trigger = screen.getByRole('button', { name: 'Delete selected (2)' });
    await user.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Delete the selected reports?' });
    expect(within(dialog).getByText('R1, R3')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Delete 2 reports' }));

    expect(api.deleteSelectedReportResults).toHaveBeenCalledWith(['R1', 'R3']);
    expect(await screen.findByText('2 exported reports deleted. Resume a batch to retrieve them again.')).toBeInTheDocument();
    // The checkboxes clear after the delete.
    expect(screen.queryByRole('button', { name: /^Delete selected/ })).not.toBeInTheDocument();
  });

  it('selects every report in view with the header checkbox', async () => {
    const run = makeRun(ROWS, 'complete');
    api.listReportBatches.mockResolvedValue([summary(run)]);
    api.getReportBatch.mockResolvedValue(run);
    const user = userEvent.setup();
    renderView();

    await screen.findByRole('table', { name: 'Batch reports' });
    await user.click(screen.getByRole('checkbox', { name: 'Select all reports in view' }));
    expect(screen.getByRole('button', { name: 'Delete selected (3)' })).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Select all reports in view' }));
    expect(screen.queryByRole('button', { name: /^Delete selected/ })).not.toBeInTheDocument();
  });

  it('disables Delete selected while a batch is running', async () => {
    const running = makeRun([{ reportId: 'R1', status: 'running' }, { ...ROWS[0], reportId: 'R9' }], 'running');
    api.listReportBatches.mockResolvedValue([summary(running)]);
    api.getReportBatch.mockResolvedValue(running);
    const user = userEvent.setup();
    renderView();
    await screen.findByRole('table', { name: 'Batch reports' });
    await user.click(screen.getByRole('checkbox', { name: 'Select R1 for deletion' }));
    expect(screen.getByRole('button', { name: 'Delete selected (1)' })).toBeDisabled();
  });
});

describe('ReportBatchView all reports', () => {
  it('opens on every exported report, not just the newest batch', async () => {
    const newer = makeRun([{ reportId: 'N1', status: 'complete', retrievedAt: '2026-12-05T00:00:00.000Z' }], 'complete', '20261205T000000Z-bbbbbb', '2026-12-05T00:00:00.000Z');
    const older = makeRun([{ reportId: 'O1', status: 'complete', retrievedAt: '2026-12-01T00:00:00.000Z' }], 'complete', '20261201T000000Z-aaaaaa', '2026-12-01T00:00:00.000Z');
    api.listReportBatches.mockResolvedValue([summary(newer), summary(older)]);
    api.getReportBatch.mockImplementation(async (id: string) => (id === newer.id ? newer : older));
    customAllRows = true;
    api.listAllReportRows.mockResolvedValue([
      { ...newer.rows[0], runId: newer.id, runCreatedAt: newer.createdAt },
      { ...older.rows[0], runId: older.id, runCreatedAt: older.createdAt },
    ]);
    renderView();

    const table = await screen.findByRole('table', { name: 'Batch reports' });
    expect(within(table).getByText('N1')).toBeInTheDocument();
    expect(within(table).getByText('O1')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Batch run' })).toHaveValue('__all__');
    expect(within(screen.getByRole('combobox', { name: 'Batch run' })).getByText('All reports · 2')).toBeInTheDocument();
  });

  it('switches to one batch and back to all reports', async () => {
    const run = makeRun(ROWS, 'complete');
    api.listReportBatches.mockResolvedValue([summary(run)]);
    customAllRows = true;
    api.getReportBatch.mockResolvedValue(run);
    api.listAllReportRows.mockResolvedValue([{ ...ROWS[0], runId: run.id, runCreatedAt: run.createdAt }]);
    const user = userEvent.setup();
    renderView();

    await screen.findByRole('table', { name: 'Batch reports' });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Batch run' }), run.id);
    expect(within(screen.getByRole('table', { name: 'Batch reports' })).getByText('R3')).toBeInTheDocument();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Batch run' }), '__all__');
    await waitFor(() => expect(within(screen.getByRole('table', { name: 'Batch reports' })).queryByText('R3')).not.toBeInTheDocument());
  });

  it('keeps the all-reports view after starting a new batch', async () => {
    const existing = makeRun([{ reportId: 'OLD', status: 'complete' }], 'complete', '20261201T000000Z-aaaaaa');
    const started = makeRun([{ reportId: 'NEW', status: 'running' }], 'running', '20261207T000000Z-cccccc', '2026-12-07T00:00:00.000Z');
    customAllRows = true;
    api.listReportBatches.mockResolvedValue([summary(existing)]);
    api.getReportBatch.mockResolvedValue(existing);
    api.listAllReportRows.mockResolvedValue([{ ...existing.rows[0], runId: existing.id, runCreatedAt: existing.createdAt }]);
    api.startReportBatch.mockResolvedValue(started);
    const user = userEvent.setup();
    renderView();

    await user.click(await screen.findByRole('button', { name: 'New batch' }));
    await user.type(await screen.findByLabelText('Report IDs'), 'NEW');
    await user.click(screen.getByRole('button', { name: 'Start retrieval' }));
    expect(screen.getByRole('combobox', { name: 'Batch run' })).toHaveValue('__all__');
    expect(within(screen.getByRole('table', { name: 'Batch reports' })).getByText('OLD')).toBeInTheDocument();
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

  it('shows the configured report header form, with raw fields and related lists behind actions', async () => {
    const user = await renderComplete();
    await user.click(screen.getByText('Berlin trip'));
    const detail = screen.getByRole('region', { name: 'Report batch detail' });

    expect(await within(detail).findByRole('region', { name: 'Report header form' })).toBeInTheDocument();
    expect(within(detail).getByText('Report name')).toBeInTheDocument();
    expect(within(detail).getAllByText('alice@x.com').length).toBeGreaterThan(0);
    const headerActions = within(detail).getByRole('group', { name: 'Report actions' });
    expect(within(headerActions).getByRole('button', { name: 'API details' })).toHaveClass('text-action');
    expect(within(headerActions).getByRole('button', { name: 'Exceptions (1)' })).toHaveClass('text-action');
    expect(within(headerActions).getByRole('button', { name: 'Comments (1)' })).toHaveClass('text-action');
    const viewEntries = within(headerActions).getByRole('button', { name: 'View entries (1)' });
    expect(viewEntries).toHaveClass('bg-primary', 'text-primary-foreground');
    expect(viewEntries).not.toHaveClass('text-action');
    expect(within(detail).queryByRole('table', { name: /Entries for/ })).not.toBeInTheDocument();

    await user.click(within(detail).getByRole('button', { name: 'API details' }));
    const apiDialog = screen.getByRole('dialog', { name: /Report API details/ });
    expect(within(apiDialog).getByText('RN-1')).toBeInTheDocument();
    await user.click(within(apiDialog).getAllByRole('button', { name: 'Close' })[1]);

    await user.click(within(detail).getByRole('button', { name: 'Exceptions (1)' }));
    const exceptionsDialog = screen.getByRole('dialog', { name: /Report exceptions/ });
    expect(within(exceptionsDialog).getByText('Report level warning')).toBeInTheDocument();
    await user.click(within(exceptionsDialog).getAllByRole('button', { name: 'Close' })[1]);

    await user.click(within(detail).getByRole('button', { name: 'Comments (1)' }));
    const commentsDialog = screen.getByRole('dialog', { name: /Report comments/ });
    expect(within(commentsDialog).getByText('Header note')).toBeInTheDocument();
  });

  async function openEntries(user: Awaited<ReturnType<typeof renderComplete>>) {
    await user.click(screen.getByText('Berlin trip'));
    const detail = screen.getByRole('region', { name: 'Report batch detail' });
    await user.click(await within(detail).findByRole('button', { name: 'View entries (1)' }));
    // Full-screen entries remount the detail outside the batch list split.
    return screen.getByRole('region', { name: 'Report batch detail' });
  }

  it('opens a full-screen entries workspace from View entries, and Back to report restores the header', async () => {
    const user = await renderComplete();
    const detail = await openEntries(user);

    expect(within(detail).getByRole('region', { name: 'Expense entries for Berlin trip' })).toBeInTheDocument();
    expect(within(detail).queryByRole('region', { name: 'Report header form' })).not.toBeInTheDocument();
    // The batch list is hidden while entries fill the category, like Expense Reports.
    expect(screen.queryByRole('region', { name: 'Report batch results' })).not.toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'Batch reports' })).not.toBeInTheDocument();

    const entryActions = within(detail).getByRole('navigation', { name: 'Report actions' });
    expect(within(entryActions).getByRole('button', { name: 'Report header' })).toHaveClass('text-action');
    expect(within(entryActions).getByRole('button', { name: 'Comments (1)' })).toHaveClass('text-action');
    expect(within(entryActions).getByRole('button', { name: 'Exceptions (1)' })).toHaveClass('text-action');

    const list = within(detail).getByRole('table', { name: 'Entries for Berlin trip' });
    expect(within(list).getAllByRole('row')).toHaveLength(2); // header + one expense
    expect(within(detail).getByRole('button', { name: /View entry Hotel details from type/ })).toBeInTheDocument();

    const pane = within(detail).getByLabelText('Entry details');
    expect(await within(pane).findByRole('region', { name: 'Expense entry form' })).toBeInTheDocument();
    expect(within(pane).getByText('Customer visit')).toBeInTheDocument();
    expect(within(pane).getByLabelText('Receipt preview')).toBeInTheDocument();
    expect(within(pane).getByRole('region', { name: 'AI receipt analysis' })).toBeInTheDocument();
    expect(await within(pane).findByLabelText(/Receipt PDF for Hotel/)).toBeInTheDocument();
    expect(api.fetchReportBatchReceiptFile).toHaveBeenCalledWith('R1', 'E1.pdf');

    await user.click(within(pane).getByRole('button', { name: 'Attendees (1)' }));
    const attendeesDialog = screen.getByRole('dialog', { name: /Expense attendees/ });
    expect(within(attendeesDialog).getByText('Ann Lee')).toBeInTheDocument();
    await user.click(within(attendeesDialog).getAllByRole('button', { name: 'Close' })[1]);

    await user.click(within(pane).getByRole('button', { name: 'Exceptions (1)' }));
    const expenseExceptionsDialog = screen.getByRole('dialog', { name: /Expense exceptions/ });
    expect(within(expenseExceptionsDialog).getByText('Missing receipt')).toBeInTheDocument();
    await user.click(within(expenseExceptionsDialog).getAllByRole('button', { name: 'Close' })[1]);

    await user.click(within(detail).getByRole('button', { name: 'Back to report' }));
    const headerDetail = screen.getByRole('region', { name: 'Report batch detail' });
    expect(await within(headerDetail).findByRole('region', { name: 'Report header form' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Report batch results' })).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Batch reports' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Expense entries for Berlin trip' })).not.toBeInTheDocument();
  });

  it('shows the report amount and statuses in the header', async () => {
    const user = await renderComplete();
    await user.click(screen.getByText('Berlin trip'));
    const detail = screen.getByRole('region', { name: 'Report batch detail' });
    const header = within(detail).getAllByRole('banner')[0];
    expect(within(header).getByText('120.00 EUR')).toBeInTheDocument();
    expect(within(header).getByText('Approved')).toBeInTheDocument();
  });

  it('offers Extract all receipts once in the entries workspace header', async () => {
    const user = await renderComplete();
    const detail = await openEntries(user);
    expect(await within(detail).findByRole('button', { name: 'Extract all receipts with AI' })).toBeInTheDocument();
    expect(within(detail).getAllByRole('button', { name: 'Extract all receipts with AI' })).toHaveLength(1);
  });

  it('extracts a single entry from its own section', async () => {
    aiApi.startReceiptExtraction.mockResolvedValue({ reportId: 'R1', running: true, expenseIds: ['E1'], items: {}, updatedAt: null });
    const user = await renderComplete();
    const detail = await openEntries(user);
    await user.click(within(detail).getByRole('button', { name: 'Extract with AI' }));
    expect(aiApi.startReceiptExtraction).toHaveBeenCalledWith('R1', ['E1']);
  });

  it('extracts every receipt from the entries workspace header', async () => {
    aiApi.startReceiptExtraction.mockResolvedValue({ reportId: 'R1', running: true, expenseIds: ['E1'], items: {}, updatedAt: null });
    const user = await renderComplete();
    const detail = await openEntries(user);
    await user.click(await within(detail).findByRole('button', { name: 'Extract all receipts with AI' }));
    expect(aiApi.startReceiptExtraction).toHaveBeenCalledWith('R1');
    expect(await within(detail).findByText(/0 of 1 processed/)).toBeInTheDocument();
  });

  it('fills an entry in as the running job reports it', async () => {
    const completed = {
      expenseId: 'E1', state: 'ok' as const, pages: [1], totalPages: 1, source: 'images' as const, model: 'vision', elapsedMs: 1000,
      fields: { documentType: 'VAT invoice', supplier: 'Shop', transactionAmount: '120.00', currency: 'EUR', matchesExpense: 'yes' as const },
    };
    aiApi.getReceiptExtraction.mockResolvedValue({ reportId: 'R1', running: false, expenseIds: ['E1'], items: { E1: completed }, updatedAt: 'now' });
    const user = await renderComplete();
    const detail = await openEntries(user);
    expect(await within(detail).findByText('Shop')).toBeInTheDocument();
    expect(within(detail).getByText('Matches entry')).toBeInTheDocument();
    // Shown on the entry and again in the extracted receipt, so compare across both.
    expect(within(detail).getAllByText('120.00 EUR').length).toBeGreaterThan(0);
  });

  it('reads a stored result once and reuses it on re-select', async () => {
    const user = await renderComplete();
    await user.click(screen.getByText('Berlin trip'));
    await screen.findByRole('region', { name: 'Report header form' });
    await user.click(screen.getByText('Paris'));
    await user.click(screen.getByText('Berlin trip'));
    await screen.findByRole('region', { name: 'Report header form' });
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
    await user.click(within(detail).getByRole('button', { name: 'View entries (1)' }));
    const entriesDetail = screen.getByRole('region', { name: 'Report batch detail' });
    const pane = await within(entriesDetail).findByLabelText('Entry details');
    expect(within(pane).getByRole('button', { name: 'Attendees N/A' })).toBeDisabled();
    expect(within(entriesDetail).queryByText(/Accept-Language/)).not.toBeInTheDocument();
    expect(within(entriesDetail).queryByText(/boom|HTTP 400 — raw/)).not.toBeInTheDocument();
  });

  it('opens the raw JSON in a dialog', async () => {
    const user = await renderComplete();
    await user.click(screen.getByText('Berlin trip'));
    await user.click(await screen.findByRole('button', { name: 'View raw JSON' }));
    expect(within(screen.getByRole('dialog', { name: 'Raw result · R1' })).getByText(/"reportNumber": "RN-1"/)).toBeInTheDocument();
  });
});
