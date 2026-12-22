/**
 * Report Batch retrieval — job runner and local HTTP handlers.
 *
 * The admin submits a list of Report IDs; a background job resolves each
 * report through `processReport` (see reportBatchPipeline.ts) and persists
 * every result as soon as it is retrieved (see reportBatchStore.ts). The
 * client polls the run instead of holding a stream open, so progress survives
 * page switches and reloads, and a dev-server restart leaves a run that reads
 * as 'interrupted' and can be resumed.
 *
 * One run at a time per entity: report calls fan out (a report with 10
 * expenses costs ~20–45 Concur calls), and the Concur rate limit — not local
 * CPU — is the binding constraint.
 */
import { existsSync, readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { reportFilePath } from './reportBatchStore';
import { detectReceiptFormat, RECEIPT_MIME_BY_FORMAT } from './receiptImage';
import { createConcurClient } from './reportBatchConcur';
import { processReport } from './reportBatchPipeline';
import {
  deleteAllResults, deleteResults, deleteRun, InvalidRunIdError, isValidRunId, listAllReportRows, listRuns, markResultsMissing, readResult,
  readRun, viewRun, writeReceipt,
  writeResult, writeRun, createRun,
  type ReportBatchRun, type ReportBatchRunView,
} from './reportBatchStore';

export const REPORT_BATCH_MAX_IDS = 500;
export const REPORT_BATCH_CONCURRENCY = 2;
export const REPORT_BATCH_EXPENSE_CONCURRENCY = 4;
export const REPORT_BATCH_BODY_LIMIT = 256 * 1024;
export const REPORT_BATCH_MAX_ID_LENGTH = 64;
/** A slow report must not look stalled: refresh the heartbeat while a run is active. */
const HEARTBEAT_MS = 30_000;

interface ActiveRun {
  run: ReportBatchRun;
  cancelled: boolean;
  done: Promise<void>;
}

const activeRuns = new Map<string, ActiveRun>();

function entityKey(entityId: string): string {
  return entityId.trim().toLowerCase();
}

function isActive(entityId: string, runId: string): boolean {
  return activeRuns.get(entityKey(entityId))?.run.id === runId;
}

export class ActiveRunError extends Error {
  constructor(readonly run: ReportBatchRunView) {
    super('A report batch is already running for this entity');
    this.name = 'ActiveRunError';
  }
}

export class RunNotFoundError extends Error {
  constructor() {
    super('The report batch run was not found');
    this.name = 'RunNotFoundError';
  }
}

/**
 * Same normalization as `src/components/reportBatchInput.ts` (server/ cannot
 * import src/). The client already drops invalid tokens, so any here mean the
 * client was bypassed: reject rather than silently skip.
 */
export function validateReportIds(raw: unknown): { ok: true; ids: string[] } | { ok: false; error: string } {
  const list = raw && typeof raw === 'object' ? (raw as { reportIds?: unknown }).reportIds : undefined;
  if (!Array.isArray(list)) return { ok: false, error: 'Body must be { "reportIds": string[] }' };
  const ids: string[] = [];
  const seen = new Set<string>();
  const invalid: string[] = [];
  for (const value of list) {
    if (typeof value !== 'string') { invalid.push(String(value)); continue; }
    const id = value.trim();
    if (!id) continue;
    if (!isValidReportId(id)) { invalid.push(id); continue; }
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  if (invalid.length) return { ok: false, error: `Invalid report IDs: ${invalid.slice(0, 5).map((id) => id.slice(0, 70)).join(', ')}` };
  if (ids.length === 0) return { ok: false, error: 'At least one report ID is required' };
  if (ids.length > REPORT_BATCH_MAX_IDS) return { ok: false, error: `At most ${REPORT_BATCH_MAX_IDS} report IDs per batch (${ids.length} given)` };
  return { ok: true, ids };
}

export function isValidReportId(id: string): boolean {
  return id.length <= REPORT_BATCH_MAX_ID_LENGTH && !/[\s\x00-\x1f\x7f/\\?#]/.test(id);
}

function requireRun(entityId: string, runId: string): ReportBatchRun {
  const run = readRun(entityId, runId);
  if (!run) throw new RunNotFoundError();
  return run;
}

function assertNoActiveRun(entityId: string): void {
  const active = activeRuns.get(entityKey(entityId));
  if (active) throw new ActiveRunError(viewRun(active.run, true));
}

function launch(entityId: string, run: ReportBatchRun): void {
  const entry: ActiveRun = { run, cancelled: false, done: Promise.resolve() };
  activeRuns.set(entityKey(entityId), entry);
  entry.done = (async () => {
    const heartbeat = setInterval(() => {
      try { writeRun(run); } catch { /* the next row write retries */ }
    }, HEARTBEAT_MS);
    heartbeat.unref?.();
    try {
      const context = {
        client: createConcurClient(entityId),
        identityCache: new Map<string, Promise<string>>(),
        expenseConcurrency: REPORT_BATCH_EXPENSE_CONCURRENCY,
      };
      const worker = async () => {
        while (!entry.cancelled) {
          const index = run.rows.findIndex((row) => row.status === 'pending');
          if (index < 0) return;
          run.rows[index] = { ...run.rows[index], status: 'running' };
          writeRun(run);
          const { row, result } = await processReport(run.rows[index].reportId, context);
          // The report folder first, then the row: a crash in between leaves
          // the row 'running' (→ pending on resume), never pointing at a
          // missing folder. Re-fetching the ID replaces its earlier export.
          // Receipts are written before writeResult so its stale-file cleanup
          // keeps every file this result references.
          for (const item of result.expenses) {
            if (item.receipt?.state === 'ok') writeReceipt(entityId, result.reportId, item.receipt.data.fileName, item.receipt.data.body);
          }
          writeResult(entityId, result);
          run.rows[index] = row;
          writeRun(run);
        }
      };
      await Promise.all(Array.from({ length: REPORT_BATCH_CONCURRENCY }, worker));
      run.state = entry.cancelled ? 'cancelled' : 'complete';
    } catch (error) {
      // Only local failures (disk, entity configuration) reach here; Concur
      // failures are captured per report. Leave the run resumable.
      run.lastError = error instanceof Error ? error.message : String(error);
      run.rows = run.rows.map((row) => (row.status === 'running' ? { ...row, status: 'pending' } : row));
      run.state = 'cancelled';
    } finally {
      clearInterval(heartbeat);
      if (activeRuns.get(entityKey(entityId)) === entry) activeRuns.delete(entityKey(entityId));
      try { writeRun(run); } catch { /* nothing more to do; the stale heartbeat reads as interrupted */ }
    }
  })();
}

export function startReportBatch(entityId: string, ids: string[]): ReportBatchRunView {
  assertNoActiveRun(entityId);
  const run = createRun(entityId, ids);
  launch(entityId, run);
  return viewRun(run, true);
}

/** Re-process every report that is not complete (pending, running-at-crash, failed, partial). */
export function resumeReportBatch(entityId: string, runId: string): ReportBatchRunView {
  assertNoActiveRun(entityId);
  const run = requireRun(entityId, runId);
  run.rows = run.rows.map((row) => (row.status === 'complete' ? row : { reportId: row.reportId, status: 'pending' }));
  run.state = 'running';
  delete run.lastError;
  writeRun(run);
  launch(entityId, run);
  return viewRun(run, true);
}

export function cancelReportBatch(entityId: string, runId: string): ReportBatchRunView {
  const active = activeRuns.get(entityKey(entityId));
  if (active && active.run.id === runId) {
    active.cancelled = true;
    active.run.state = 'cancelling';
    writeRun(active.run);
    return viewRun(active.run, true);
  }
  const run = requireRun(entityId, runId);
  if (run.state === 'running' || run.state === 'cancelling') {
    // Not active in this process: an interrupted run. Settle it as cancelled.
    run.rows = run.rows.map((row) => (row.status === 'running' ? { ...row, status: 'pending' } : row));
    run.state = 'cancelled';
    writeRun(run);
  }
  return viewRun(run, false);
}

export function deleteReportBatch(entityId: string, runId: string): void {
  if (isActive(entityId, runId)) throw new ActiveRunError(viewRun(activeRuns.get(entityKey(entityId))!.run, true));
  requireRun(entityId, runId);
  deleteRun(entityId, runId);
}

/**
 * Delete every exported report folder for this entity. Refused while a batch
 * is running, since it would rewrite folders as they are removed.
 */
export function deleteAllReportResults(entityId: string): number {
  const active = activeRuns.get(entityKey(entityId));
  if (active) throw new ActiveRunError(viewRun(active.run, true));
  return deleteAllResults(entityId);
}

/**
 * Delete the exported folders for the selected Report IDs. Every batch that
 * holds one of them marks the row as not retrieved, so the table never claims
 * data that is gone; Resume/Retry failed re-fetches it.
 */
export function deleteSelectedReportResults(entityId: string, reportIds: string[]): string[] {
  const active = activeRuns.get(entityKey(entityId));
  if (active) throw new ActiveRunError(viewRun(active.run, true));
  const removed = deleteResults(entityId, reportIds);
  if (removed.length) {
    for (const summary of listRuns(entityId, () => false)) {
      const run = readRun(entityId, summary.id);
      if (run) markResultsMissing(run, removed);
    }
  }
  return removed;
}

/** Test hook: resolves once the entity's active run (if any) has drained. */
export function waitForReportBatchIdle(entityId: string): Promise<void> {
  return activeRuns.get(entityKey(entityId))?.done ?? Promise.resolve();
}

/* ── HTTP ───────────────────────────────────────────────────────────── */

function sendJson(res: ServerResponse, code: number, body: unknown): void {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function sendError(res: ServerResponse, error: unknown): void {
  if (error instanceof ActiveRunError) return sendJson(res, 409, { error: error.message, run: error.run });
  if (error instanceof InvalidRunIdError) return sendJson(res, 400, { error: error.message });
  if (error instanceof RunNotFoundError) return sendJson(res, 404, { error: error.message });
  sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
}

function guardRunId(res: ServerResponse, runId: string): boolean {
  if (isValidRunId(runId)) return true;
  sendJson(res, 400, { error: 'Invalid batch run ID' });
  return false;
}

/** POST /api/local/report-batch/start — body { reportIds: string[] }. */
export function handleStartReportBatch(req: IncomingMessage, res: ServerResponse, entityId: string): void {
  const chunks: Buffer[] = [];
  let size = 0;
  let rejected = false;
  req.on('data', (chunk: Buffer) => {
    if (rejected) return;
    size += chunk.length;
    if (size > REPORT_BATCH_BODY_LIMIT) {
      rejected = true;
      sendJson(res, 413, { error: `Request body exceeds ${REPORT_BATCH_BODY_LIMIT} bytes` });
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });
  req.on('end', () => {
    if (rejected) return;
    let body: unknown;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf-8') || '{}'); } catch {
      return sendJson(res, 400, { error: 'Request body is not valid JSON' });
    }
    const validation = validateReportIds(body);
    if (!validation.ok) return sendJson(res, 400, { error: validation.error });
    try { sendJson(res, 202, { run: startReportBatch(entityId, validation.ids) }); } catch (error) { sendError(res, error); }
  });
}

/** GET /api/local/report-batch/runs */
export function handleListReportBatches(res: ServerResponse, entityId: string): void {
  try { sendJson(res, 200, { runs: listRuns(entityId, (runId) => isActive(entityId, runId)) }); } catch (error) { sendError(res, error); }
}

/** GET /api/local/report-batch/reports — every report across every run. */
export function handleListAllReportRows(res: ServerResponse, entityId: string): void {
  try { sendJson(res, 200, { rows: listAllReportRows(entityId, (runId) => isActive(entityId, runId)) }); } catch (error) { sendError(res, error); }
}

/** GET /api/local/report-batch/runs/{runId} */
export function handleGetReportBatch(res: ServerResponse, entityId: string, runId: string): void {
  if (!guardRunId(res, runId)) return;
  try { sendJson(res, 200, { run: viewRun(requireRun(entityId, runId), isActive(entityId, runId)) }); } catch (error) { sendError(res, error); }
}

/** GET /api/local/report-batch/runs/{runId}/reports/{reportId} */
export function handleGetReportBatchResult(res: ServerResponse, entityId: string, runId: string, reportId: string): void {
  if (!guardRunId(res, runId)) return;
  try {
    requireRun(entityId, runId);
    const result = readResult(entityId, reportId);
    if (!result) return sendJson(res, 404, { error: 'This report has not been retrieved yet' });
    sendJson(res, 200, { result });
  } catch (error) { sendError(res, error); }
}

/**
 * GET /api/local/report-batch/reports/{reportId}/files/{fileName} — serve a
 * saved receipt. `fileName` must be one of the receipts recorded in the
 * report's result, so the route cannot read any other file.
 */
export function handleGetReportBatchFile(res: ServerResponse, entityId: string, reportId: string, fileName: string): void {
  try {
    const result = readResult(entityId, reportId);
    const receipt = result?.expenses
      .flatMap((item) => (item.receipt?.state === 'ok' ? [item.receipt.data] : []))
      .find((item) => item.fileName === fileName);
    if (!receipt) return sendJson(res, 404, { error: 'This receipt was not exported with this report' });
    const file = reportFilePath(entityId, reportId, receipt.fileName);
    if (!existsSync(file)) return sendJson(res, 404, { error: 'The saved receipt file is missing' });
    const bytes = readFileSync(file);
    res.writeHead(200, {
      // The recorded type is what the download reported; when it was missing
      // (`application/octet-stream`), the bytes still say whether this is a PDF,
      // a JPEG photo, or a BMP scan — the preview needs that to render inline.
      'Content-Type': receipt.contentType && receipt.contentType !== 'application/octet-stream'
        ? receipt.contentType
        : RECEIPT_MIME_BY_FORMAT[detectReceiptFormat(bytes)] ?? 'application/octet-stream',
      'Content-Disposition': `inline; filename="${receipt.fileName}"`,
      'Cache-Control': 'no-store',
    });
    res.end(bytes);
  } catch (error) { sendError(res, error); }
}

/** POST /api/local/report-batch/runs/{runId}/cancel */
export function handleCancelReportBatch(res: ServerResponse, entityId: string, runId: string): void {
  if (!guardRunId(res, runId)) return;
  try { sendJson(res, 200, { run: cancelReportBatch(entityId, runId) }); } catch (error) { sendError(res, error); }
}

/** POST /api/local/report-batch/runs/{runId}/resume */
export function handleResumeReportBatch(res: ServerResponse, entityId: string, runId: string): void {
  if (!guardRunId(res, runId)) return;
  try { sendJson(res, 202, { run: resumeReportBatch(entityId, runId) }); } catch (error) { sendError(res, error); }
}

/** POST /api/local/report-batch/runs/{runId}/delete */
export function handleDeleteReportBatch(res: ServerResponse, entityId: string, runId: string): void {
  if (!guardRunId(res, runId)) return;
  try { deleteReportBatch(entityId, runId); sendJson(res, 200, { deleted: runId }); } catch (error) { sendError(res, error); }
}

/** POST /api/local/report-batch/reports/delete-all — remove every exported report folder. */
export function handleDeleteAllReportResults(res: ServerResponse, entityId: string): void {
  try { sendJson(res, 200, { deleted: deleteAllReportResults(entityId) }); } catch (error) { sendError(res, error); }
}

/** POST /api/local/report-batch/reports/delete — body { reportIds: string[] }. */
export function handleDeleteSelectedReportResults(req: IncomingMessage, res: ServerResponse, entityId: string): void {
  const chunks: Buffer[] = [];
  let size = 0;
  let rejected = false;
  req.on('data', (chunk: Buffer) => {
    if (rejected) return;
    size += chunk.length;
    if (size > REPORT_BATCH_BODY_LIMIT) {
      rejected = true;
      sendJson(res, 413, { error: `Request body exceeds ${REPORT_BATCH_BODY_LIMIT} bytes` });
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });
  req.on('end', () => {
    if (rejected) return;
    let body: unknown;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf-8') || '{}'); } catch {
      return sendJson(res, 400, { error: 'Request body is not valid JSON' });
    }
    const list = body && typeof body === 'object' ? (body as { reportIds?: unknown }).reportIds : undefined;
    if (!Array.isArray(list) || list.some((id) => typeof id !== 'string' || !isValidReportId(id.trim()))) {
      return sendJson(res, 400, { error: 'Body must be { "reportIds": string[] } with valid report IDs' });
    }
    const ids = [...new Set(list.map((id) => (id as string).trim()).filter(Boolean))];
    if (ids.length === 0) return sendJson(res, 400, { error: 'At least one report ID is required' });
    try { sendJson(res, 200, { deleted: deleteSelectedReportResults(entityId, ids), requested: ids.length }); } catch (error) { sendError(res, error); }
  });
}
