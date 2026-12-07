/**
 * Persisted Report Batch data. Two separate trees:
 *
 *   data/<entityId>/reports/batches/<runId>/run.json   batch progress and rows
 *   data/<entityId>/reports/<reportFolder>/result.json one folder per report
 *
 * A report is exported once, not once per batch: retrieving the same Report ID
 * again overwrites its folder, so the exported set stays one folder per report
 * however many batches touched it. The run only records where each report
 * stands; the report folder holds the data.
 *
 * The folder is the Report ID itself when it is safe as a Windows name;
 * otherwise it is `<safe prefix>~<sha256 prefix>`. The ID is always stored in
 * result.json, which is what reads are keyed on.
 *
 * Run IDs arrive in request paths, so every function that takes one validates
 * it before touching the disk.
 *
 * The shapes below are mirrored field-for-field in src/types.ts (server/ and
 * src/ never import each other). Keep both sides identical.
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { entityDataDirectory } from './entityDataDirectory';
import { readJsonSnapshot, writeBinarySnapshot, writeJsonSnapshot } from './snapshotFiles';

/** A running run whose heartbeat is older than this, and is not active in this process, was interrupted. */
export const REPORT_BATCH_STALL_MS = 180_000;

/**
 * Batch files are read by people (opened in an editor, diffed, shared), not
 * only by this app, so they are written indented. A report result is small
 * and run.json is at most 500 rows, so the extra whitespace is negligible.
 */
const PRETTY = true;

export type ReportBatchRowStatus = 'pending' | 'running' | 'complete' | 'partial' | 'failed';
export type ReportBatchFailedStep = 'resolve-owner' | 'header-v3' | 'identity' | 'expenses-v4';
export type ReportBatchRunState = 'running' | 'cancelling' | 'cancelled' | 'complete' | 'interrupted';

export interface ReportBatchRow {
  reportId: string;
  status: ReportBatchRowStatus;
  ownerLoginId?: string;
  // Denormalized from the v3 header so the table never opens every result file.
  reportName?: string;
  approvalStatus?: string;
  paymentStatus?: string;
  total?: number;
  currencyCode?: string;
  submitDate?: string;
  expenseCount?: number;
  failedStep?: ReportBatchFailedStep;
  error?: string;
  /** Supplemental sections whose call failed ('unavailable'); 'none' is not a failure. */
  sectionErrors?: number;
  retrievedAt?: string;
}

export interface ReportBatchRun {
  version: 1;
  id: string;
  entityId: string;
  createdAt: string;
  updatedAt: string;
  /** 'interrupted' is derived from the heartbeat and never stored. */
  state: Exclude<ReportBatchRunState, 'interrupted'>;
  lastHeartbeatAt: string;
  /** A local failure (disk, entity configuration) that stopped the run; Concur errors live on rows. */
  lastError?: string;
  rows: ReportBatchRow[];
}

export type ReportBatchCounts = Record<ReportBatchRowStatus, number> & { total: number };

export interface ReportBatchRunView extends Omit<ReportBatchRun, 'state'> {
  state: ReportBatchRunState;
  counts: ReportBatchCounts;
}

export type ReportBatchRunSummary = Omit<ReportBatchRunView, 'rows'>;

/**
 * A supplemental section is stored as data or as its absence — never as an
 * error payload:
 *   ok          — retrieved; `data` is what Concur returned
 *   none        — nothing to retrieve: an indicator (flag/count) ruled it out,
 *                 so it was not called, or Concur answered 404
 *   unavailable — the call failed; only the HTTP status is kept (the response
 *                 itself is in the masked API log)
 */
export type SectionResult<T> = { state: 'ok'; data: T } | { state: 'none' } | { state: 'unavailable'; status?: number };

/**
 * A downloaded receipt. `fileName` is `<expenseId><extension>` (the v4
 * expense ID), stored next to result.json in the report's folder.
 */
export interface ReportBatchReceipt {
  fileName: string;
  contentType: string;
  bytes: number;
  /** Download body; the runner writes it to `fileName` and it is never serialized. */
  body?: Buffer;
}

export interface ReportBatchExpenseResult {
  expense: Record<string, unknown>;
  /** Entries v3 entry ID (its `ID`), the ID Image v1 resolves receipts by. */
  entryId?: string;
  exceptions: SectionResult<unknown[]>;
  comments: SectionResult<unknown[]>;
  attendees: SectionResult<{ attendees: unknown[]; noShowAttendeeCount: number }>;
  /** Present only when an indicator said the expense has an image. */
  receipt?: SectionResult<ReportBatchReceipt>;
}

export interface ReportBatchResult {
  reportId: string;
  retrievedAt: string;
  ownerLoginId: string | null;
  identityUserId: string | null;
  headerV3: Record<string, unknown> | null;
  headerV4: SectionResult<Record<string, unknown>>;
  reportExceptions: SectionResult<unknown[]>;
  reportComments: SectionResult<unknown[]>;
  expenses: ReportBatchExpenseResult[];
  failedStep?: ReportBatchFailedStep;
  error?: string;
}

const RUN_ID_PATTERN = /^\d{8}T\d{6}Z-[a-z0-9]{6}$/;

/**
 * Compact UTC timestamp + random suffix, e.g. 20261203T140501Z-k3f9a2.
 * No ':' (illegal in Windows directory names); sorts chronologically.
 */
export function newRunId(now = new Date()): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const suffix = randomBytes(6).toString('base64').replace(/[^a-z0-9]/gi, '').toLowerCase().padEnd(6, '0').slice(0, 6);
  return `${stamp}-${suffix}`;
}

export function isValidRunId(value: string): boolean {
  return RUN_ID_PATTERN.test(value);
}

function assertRunId(runId: string): void {
  if (!isValidRunId(runId)) throw new InvalidRunIdError(runId);
}

export class InvalidRunIdError extends Error {
  constructor(runId: string) {
    super(`Invalid batch run ID: ${runId.slice(0, 40)}`);
    this.name = 'InvalidRunIdError';
  }
}

/** `data/<entityId>/reports` — the exported reports (one folder each) live here. */
export function reportsDirectory(entityId: string): string {
  return join(entityDataDirectory(entityId), 'reports');
}

function batchesDirectory(entityId: string): string {
  return join(reportsDirectory(entityId), 'batches');
}

function runDirectory(entityId: string, runId: string): string {
  assertRunId(runId);
  return join(batchesDirectory(entityId), runId);
}

function runPath(entityId: string, runId: string): string {
  return join(runDirectory(entityId, runId), 'run.json');
}

const RESERVED_WINDOWS_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * The folder name for one report inside `reports/`. A Report ID that is a safe
 * file name (no reserved characters, not a Windows device name, not the
 * `batches` folder) is used as is, so the export is browsable by ID. Anything
 * else falls back to a readable prefix plus a hash, and still opens by ID.
 */
export function reportFolderName(reportId: string): string {
  const safe = /^[A-Za-z0-9$._-]{1,100}$/.test(reportId)
    && !RESERVED_WINDOWS_NAMES.test(reportId)
    && !/^[._]|\.$/.test(reportId)
    && reportId.toLowerCase() !== 'batches';
  if (safe) return reportId;
  const prefix = reportId.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^[._]+/, '').slice(0, 48) || 'report';
  return `${prefix}~${createHash('sha256').update(reportId).digest('hex').slice(0, 16)}`;
}

function reportDirectory(entityId: string, reportId: string): string {
  return join(reportsDirectory(entityId), reportFolderName(reportId));
}

function resultPath(entityId: string, reportId: string): string {
  return join(reportDirectory(entityId, reportId), 'result.json');
}

export function createRun(entityId: string, reportIds: string[], now = new Date()): ReportBatchRun {
  const timestamp = now.toISOString();
  const run: ReportBatchRun = {
    version: 1,
    id: newRunId(now),
    entityId,
    createdAt: timestamp,
    updatedAt: timestamp,
    state: 'running',
    lastHeartbeatAt: timestamp,
    rows: reportIds.map((reportId) => ({ reportId, status: 'pending' })),
  };
  writeJsonSnapshot(runPath(entityId, run.id), run, PRETTY);
  return run;
}

export function readRun(entityId: string, runId: string): ReportBatchRun | null {
  const run = readJsonSnapshot<ReportBatchRun>(runPath(entityId, runId));
  if (!run || run.version !== 1 || run.id !== runId || run.entityId.toLowerCase() !== entityId.toLowerCase()) return null;
  return run;
}

/** Persist the run; every write doubles as a heartbeat. */
export function writeRun(run: ReportBatchRun): void {
  const now = new Date().toISOString();
  run.updatedAt = now;
  run.lastHeartbeatAt = now;
  writeJsonSnapshot(runPath(run.entityId, run.id), run, PRETTY);
}

function countRows(rows: ReportBatchRow[]): ReportBatchCounts {
  const counts: ReportBatchCounts = { total: rows.length, pending: 0, running: 0, complete: 0, partial: 0, failed: 0 };
  for (const row of rows) counts[row.status] += 1;
  return counts;
}

/**
 * The client-facing view of a run. A stored running/cancelling run that is not
 * active in this process and has a stale heartbeat was cut off by a server
 * restart: it reads as 'interrupted', and its in-flight rows as 'pending'.
 */
export function viewRun(run: ReportBatchRun, activeInProcess: boolean, now = Date.now()): ReportBatchRunView {
  const stored = run.state === 'running' || run.state === 'cancelling';
  const heartbeat = Date.parse(run.lastHeartbeatAt);
  const stale = !Number.isFinite(heartbeat) || now - heartbeat >= REPORT_BATCH_STALL_MS;
  if (stored && !activeInProcess && stale) {
    const rows = run.rows.map((row) => (row.status === 'running' ? { ...row, status: 'pending' as const } : row));
    return { ...run, state: 'interrupted', rows, counts: countRows(rows) };
  }
  return { ...run, counts: countRows(run.rows) };
}

/** Newest first. Rows are omitted; unreadable run directories are skipped. */
export function listRuns(entityId: string, isActive: (runId: string) => boolean): ReportBatchRunSummary[] {
  const root = batchesDirectory(entityId);
  if (!existsSync(root)) return [];
  const summaries: ReportBatchRunSummary[] = [];
  for (const name of readdirSync(root).filter(isValidRunId).sort().reverse()) {
    let run: ReportBatchRun | null = null;
    try { run = readRun(entityId, name); } catch { run = null; }
    if (!run) continue;
    const { rows: _rows, ...summary } = viewRun(run, isActive(name));
    summaries.push(summary);
  }
  return summaries;
}

/**
 * Write this report's folder, replacing an earlier export of the same ID.
 * Receipts that the new result did not produce are dropped from the folder so
 * a re-fetch never leaves a stale file next to a report that no longer has it.
 */
export function writeResult(entityId: string, result: ReportBatchResult): void {
  const directory = reportDirectory(entityId, result.reportId);
  // The receipt body is a binary file in this folder, never JSON.
  const stored: ReportBatchResult = {
    ...result,
    expenses: result.expenses.map((item) => (item.receipt ? {
      ...item,
      receipt: item.receipt.state === 'ok' ? { state: 'ok', data: { ...item.receipt.data, body: undefined } } : item.receipt,
    } : item)),
  };
  writeJsonSnapshot(join(directory, 'result.json'), stored, PRETTY);
  const keep = new Set(result.expenses.flatMap((item) => (item.receipt?.state === 'ok' ? [item.receipt.data.fileName] : [])));
  if (!existsSync(directory)) return;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isFile() && /\.(pdf|jpg|tif|bin|png|gif|bmp|webp)$/i.test(entry.name) && !keep.has(entry.name)) {
      rmSync(join(directory, entry.name), { force: true });
    }
  }
}

/** Save one downloaded receipt beside its report's result.json. */
export function writeReceipt(entityId: string, reportId: string, fileName: string, body: Buffer): void {
  writeBinarySnapshot(join(reportDirectory(entityId, reportId), fileName), body);
}

/** Test/use helper: absolute path of a file in one report's folder. */
export function reportFilePath(entityId: string, reportId: string, fileName: string): string {
  return join(reportDirectory(entityId, reportId), fileName);
}

export function readResult(entityId: string, reportId: string): ReportBatchResult | null {
  const result = readJsonSnapshot<ReportBatchResult>(resultPath(entityId, reportId));
  return result && result.reportId === reportId ? result : null;
}

/** Removing a report removes its whole folder. */
export function deleteResult(entityId: string, reportId: string): void {
  rmSync(reportDirectory(entityId, reportId), { recursive: true, force: true });
}

/**
 * Every exported report for this entity, read from the report folders. The
 * folder name is not the ID for unsafe IDs, so result.json is the authority.
 * Used for reports exported before the batch that produced them was removed
 * from the run list, and for confirming what is on disk.
 */
function scanExportedReportIds(entityId: string): string[] {
  const root = reportsDirectory(entityId);
  if (!existsSync(root)) return [];
  const ids: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'batches') continue;
    try {
      const result = readJsonSnapshot<ReportBatchResult>(join(root, entry.name, 'result.json'));
      if (result?.reportId) ids.push(result.reportId);
    } catch { /* a corrupt folder is skipped, not fatal for the whole list */ }
  }
  return ids;
}

/** One row of the "all reports" view, with the batch it came from. */
export interface ReportBatchAllRow extends ReportBatchRow {
  /** `null` for a report exported by a run that is no longer listed. */
  runId: string | null;
  runCreatedAt: string | null;
}

/**
 * Every report across every run, one row per Report ID (the newest run wins,
 * since that run's retrieval is what the folder holds), plus exported folders
 * that no current run mentions. Newest retrieval first.
 */
export function listAllReportRows(entityId: string, isActive: (runId: string) => boolean): ReportBatchAllRow[] {
  const rows = new Map<string, ReportBatchAllRow>();
  // listRuns is newest first; the first run to mention an ID is the newest.
  for (const summary of listRuns(entityId, isActive)) {
    const run = readRun(entityId, summary.id);
    if (!run) continue;
    for (const row of run.rows) {
      if (rows.has(row.reportId)) continue;
      rows.set(row.reportId, { ...row, runId: run.id, runCreatedAt: run.createdAt });
    }
  }
  for (const reportId of scanExportedReportIds(entityId)) {
    if (rows.has(reportId)) continue;
    rows.set(reportId, { reportId, status: 'complete', runId: null, runCreatedAt: null });
  }
  return [...rows.values()].sort((left, right) => (right.retrievedAt ?? '').localeCompare(left.retrievedAt ?? '') || left.reportId.localeCompare(right.reportId));
}

/**
 * Remove the exported folders for the given Report IDs and return the ones
 * actually removed. The folder name is unknown for unsafe IDs, so each folder's
 * result.json is the authority on which ID it holds.
 */
export function deleteResults(entityId: string, reportIds: string[]): string[] {
  const root = reportsDirectory(entityId);
  if (!existsSync(root)) return [];
  const wanted = new Map<string, boolean>(reportIds.map((id) => [id, false]));
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'batches') continue;
    const result = readJsonSnapshot<ReportBatchResult>(join(root, entry.name, 'result.json'));
    const id = result?.reportId;
    if (!id || !wanted.has(id) || wanted.get(id)) continue;
    rmSync(join(root, entry.name), { recursive: true, force: true });
    wanted.set(id, true);
  }
  return [...wanted].filter(([, removed]) => removed).map(([id]) => id);
}

export function deleteRun(entityId: string, runId: string): void {
  rmSync(runDirectory(entityId, runId), { recursive: true, force: true });
}

/** Mark rows whose report folder was just removed as not retrieved. Returns whether anything changed. */
export function markResultsMissing(run: ReportBatchRun, reportIds: string[]): boolean {
  const removed = new Set(reportIds);
  let changed = false;
  run.rows = run.rows.map((row) => {
    if (!removed.has(row.reportId) || (row.status !== 'complete' && row.status !== 'partial' && row.status !== 'failed')) return row;
    changed = true;
    return { reportId: row.reportId, status: 'pending' };
  });
  if (changed) writeRun(run);
  return changed;
}

/**
 * Delete every exported report for this entity. Batch runs stay, so each
 * batch's table keeps its rows; a report whose folder is gone reads as not
 * retrieved and can be re-fetched with Resume/Retry failed. Returns the
 * number of report folders removed.
 */
export function deleteAllResults(entityId: string): number {
  const root = reportsDirectory(entityId);
  if (!existsSync(root)) return 0;
  let removed = 0;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'batches') continue;
    rmSync(join(root, entry.name), { recursive: true, force: true });
    removed += 1;
  }
  return removed;
}
