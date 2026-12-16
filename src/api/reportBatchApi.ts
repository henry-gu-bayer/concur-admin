/**
 * Report Batch local routes. The batch itself runs server-side
 * (server/concurReportBatch.ts); the browser only starts, polls, and reads
 * persisted runs, so no Concur call is made from here.
 */
import { entityRequestHeaders } from '../entities/entityStore';
import type { ReportBatchAllRow, ReportBatchResult, ReportBatchRunSummary, ReportBatchRunView } from '../types';

const BASE = '/api/local/report-batch';

/** Start/resume was refused because another run is active for this entity. */
export class ReportBatchActiveError extends Error {
  constructor(message: string, readonly run: ReportBatchRunView) {
    super(message);
    this.name = 'ReportBatchActiveError';
  }
}

async function request<T>(path: string, method: 'GET' | 'POST' = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: body === undefined ? entityRequestHeaders() : { ...entityRequestHeaders(), 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    cache: 'no-store',
  });
  const payload = await response.json().catch(() => null) as ({ error?: string; run?: ReportBatchRunView } & T) | null;
  if (response.status === 409 && payload?.run) {
    throw new ReportBatchActiveError(payload.error ?? 'A report batch is already running for this entity', payload.run);
  }
  if (!response.ok) throw new Error(payload?.error ?? `Report batch request failed: HTTP ${response.status}`);
  return payload as T;
}

function runPath(runId: string): string {
  return `/runs/${encodeURIComponent(runId)}`;
}

export async function startReportBatch(reportIds: string[]): Promise<ReportBatchRunView> {
  return (await request<{ run: ReportBatchRunView }>('/start', 'POST', { reportIds })).run;
}

export async function listReportBatches(): Promise<ReportBatchRunSummary[]> {
  return (await request<{ runs: ReportBatchRunSummary[] }>('/runs')).runs;
}

/** Every report across every run, one row per Report ID, newest retrieval first. */
export async function listAllReportRows(): Promise<ReportBatchAllRow[]> {
  return (await request<{ rows: ReportBatchAllRow[] }>('/reports')).rows;
}

export async function getReportBatch(runId: string): Promise<ReportBatchRunView> {
  return (await request<{ run: ReportBatchRunView }>(runPath(runId))).run;
}

export async function getReportBatchResult(runId: string, reportId: string): Promise<ReportBatchResult> {
  return (await request<{ result: ReportBatchResult }>(`${runPath(runId)}/reports/${encodeURIComponent(reportId)}`)).result;
}

export async function cancelReportBatch(runId: string): Promise<ReportBatchRunView> {
  return (await request<{ run: ReportBatchRunView }>(`${runPath(runId)}/cancel`, 'POST', {})).run;
}

export async function resumeReportBatch(runId: string): Promise<ReportBatchRunView> {
  return (await request<{ run: ReportBatchRunView }>(`${runPath(runId)}/resume`, 'POST', {})).run;
}

export async function deleteReportBatch(runId: string): Promise<void> {
  await request<{ deleted: string }>(`${runPath(runId)}/delete`, 'POST', {});
}

/**
 * Delete every exported report folder for this entity. Batch runs are kept;
 * the reports read as not retrieved until a run is resumed.
 */
export async function deleteAllReportResults(): Promise<number> {
  return (await request<{ deleted: number }>('/reports/delete-all', 'POST', {})).deleted;
}

/**
 * Delete the exported folders for the selected Report IDs. Every batch row
 * holding one of them becomes "not retrieved" server-side. Returns the IDs
 * actually removed (an ID with no exported folder is not in the list).
 */
export async function deleteSelectedReportResults(reportIds: string[]): Promise<string[]> {
  return (await request<{ deleted: string[] }>('/reports/delete', 'POST', { reportIds })).deleted;
}

/**
 * Download a stored receipt for inline preview. Browser `<object>` / `<img>`
 * tags cannot send `X-Concur-Entity`, so the entry view fetches the bytes here
 * and renders a blob URL — the same pattern Expense Reports uses for Image v1.
 */
export async function fetchReportBatchReceiptFile(
  reportId: string,
  fileName: string,
): Promise<{ blob: Blob; contentType: string; fileName: string }> {
  const response = await fetch(
    `${BASE}/reports/${encodeURIComponent(reportId)}/files/${encodeURIComponent(fileName)}`,
    { method: 'GET', headers: entityRequestHeaders(), cache: 'no-store' },
  );
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(payload?.error ?? `Could not load the receipt: HTTP ${response.status}`);
  }
  const contentType = response.headers.get('Content-Type') || 'application/pdf';
  return { blob: await response.blob(), contentType, fileName };
}
