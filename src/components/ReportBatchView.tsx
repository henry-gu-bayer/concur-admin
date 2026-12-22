import { ChangeEvent, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  cancelReportBatch,
  deleteAllReportResults,
  deleteSelectedReportResults,
  getReportBatch,
  listAllReportRows,
  listReportBatches,
  ReportBatchActiveError,
  resumeReportBatch,
  startReportBatch,
} from '../api/reportBatchApi';
import { getActiveEntityId } from '../entities/entityStore';
import { WorkspaceVisible } from '../state/workspaceVisibility';
import type { ReportBatchAllRow, ReportBatchRow, ReportBatchRowStatus, ReportBatchRunState, ReportBatchRunSummary, ReportBatchRunView } from '../types';
import { fmtAmount, fmtDate, FAILED_STEP_LABELS, ReportBatchDetail } from './ReportBatchDetail';
import { parseReportIdFile, parseReportIdText, REPORT_BATCH_MAX_FILE_BYTES, REPORT_BATCH_MAX_IDS, type ParsedReportIds } from './reportBatchInput';
import { reportBatchViewSessions, type ReportBatchStatusFilter } from './reportBatchSessionCache';
import { Badge, type BadgeTone } from './ui/Badge';
import { Button } from './ui/Button';
import { EmptyPanel, ErrorPanel, RetrievalProgress } from './ui/AsyncState';
import { Input } from './ui/Input';
import { Modal } from './ui/Modal';
import { ResizableDetailLayout } from './ui/Resizable';
import { useVirtualTableRows, VIRTUAL_TABLE_ROW_HEIGHT } from './useVirtualTableRows';

/** Poll while a run is active; the server persists every report as it finishes. */
export const REPORT_BATCH_POLL_MS = 2_000;

/** Run-selector value for the all-reports view; run IDs never contain a slash. */
const ALL_REPORTS = '__all__';

const ROW_STATUS: Record<ReportBatchRowStatus, { label: string; tone: BadgeTone }> = {
  complete: { label: 'Complete', tone: 'success' },
  partial: { label: 'Partial', tone: 'warning' },
  failed: { label: 'Failed', tone: 'destructive' },
  pending: { label: 'Pending', tone: 'muted' },
  running: { label: 'Running', tone: 'primary' },
};

const RUN_STATE: Record<ReportBatchRunState, { label: string; tone: BadgeTone }> = {
  running: { label: 'Running', tone: 'primary' },
  cancelling: { label: 'Cancelling', tone: 'warning' },
  cancelled: { label: 'Cancelled', tone: 'muted' },
  complete: { label: 'Complete', tone: 'success' },
  interrupted: { label: 'Interrupted', tone: 'warning' },
};

const STATUS_FILTERS: { id: ReportBatchStatusFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'complete', label: 'Complete' },
  { id: 'partial', label: 'Partial' },
  { id: 'failed', label: 'Failed' },
  { id: 'pending', label: 'Pending' },
];

const COLUMNS: { key: string; label: string; width: number }[] = [
  { key: 'check', label: '', width: 36 },
  { key: 'reportId', label: 'Report ID', width: 190 },
  { key: 'owner', label: 'Owner login', width: 190 },
  { key: 'name', label: 'Report name', width: 200 },
  { key: 'approval', label: 'Approval', width: 120 },
  { key: 'payment', label: 'Payment', width: 120 },
  { key: 'total', label: 'Total', width: 120 },
  { key: 'submitted', label: 'Submitted', width: 100 },
  { key: 'expenses', label: 'Expenses', width: 80 },
  { key: 'status', label: 'Status', width: 110 },
];
const TABLE_WIDTH = COLUMNS.reduce((sum, column) => sum + column.width, 0);

/** Same shape as the retrieval bar's own clock: `45s`, `12m 05s`, `2h 03m`. */
export function formatElapsed(elapsedMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours) return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  return minutes ? `${minutes}m ${String(seconds).padStart(2, '0')}s` : `${seconds}s`;
}

function isActive(state?: ReportBatchRunState): boolean {
  return state === 'running' || state === 'cancelling';
}

function runLabel(run: ReportBatchRunSummary): string {
  const created = new Date(run.createdAt);
  const stamp = Number.isNaN(created.getTime()) ? run.createdAt : `${created.toLocaleDateString()} ${created.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  return `${stamp} · ${run.counts.total} reports · ${RUN_STATE[run.state].label}`;
}

function toSummary(run: ReportBatchRunView): ReportBatchRunSummary {
  const { rows: _rows, ...summary } = run;
  return summary;
}

function parseSummary(parsed: ParsedReportIds): string {
  const parts = [`${parsed.ids.length} report ${parsed.ids.length === 1 ? 'ID' : 'IDs'}`];
  if (parsed.duplicates) parts.push(`${parsed.duplicates} ${parsed.duplicates === 1 ? 'duplicate' : 'duplicates'} removed`);
  if (parsed.invalid.length) parts.push(`${parsed.invalid.length} invalid`);
  return parts.join(' · ');
}

function rowMatches(row: ReportBatchRow, status: ReportBatchStatusFilter, text: string): boolean {
  if (status !== 'all' && row.status !== status && !(status === 'pending' && row.status === 'running')) return false;
  if (!text) return true;
  return [row.reportId, row.ownerLoginId, row.reportName].some((value) => value?.toLowerCase().includes(text));
}

export function ReportBatchView() {
  const visible = useContext(WorkspaceVisible);
  const [entityId] = useState(() => getActiveEntityId());
  const [session] = useState(() => reportBatchViewSessions.get(entityId));

  const [runs, setRuns] = useState<ReportBatchRunSummary[] | null>(null);
  const [runsError, setRunsError] = useState<string | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(session?.selectedRunId ?? null);
  const [run, setRun] = useState<ReportBatchRunView | null>(null);
  const runRef = useRef<ReportBatchRunView | null>(null);
  runRef.current = run;
  const [runError, setRunError] = useState<string | null>(null);
  // Reports are exported once each, so the table defaults to every report ever
  // retrieved, not just the reports of the newest batch. A single batch can
  // still be selected from the run list to see its own progress.
  const [showAllReports, setShowAllReports] = useState(session?.showAllReports ?? true);
  const [allRows, setAllRows] = useState<ReportBatchAllRow[] | null>(null);
  const [allRowsError, setAllRowsError] = useState<string | null>(null);

  const [inputOpen, setInputOpen] = useState(false);
  const [inputText, setInputText] = useState('');
  const [fileNote, setFileNote] = useState<string | null>(null);
  const [inputError, setInputError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<'start' | 'cancel' | 'resume' | 'delete-all' | 'delete-selected' | null>(null);
  // Live clock for an active run's elapsed time; setInterval starts ticking in the progress bar.
  const [runClock, setRunClock] = useState(() => Date.now());
  const [confirmDeleteAll, setConfirmDeleteAll] = useState(false);
  const [confirmDeleteSelected, setConfirmDeleteSelected] = useState(false);
  // Reports checked for deletion, independent of the detail selection.
  const [checked, setChecked] = useState<Set<string>>(() => new Set());
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [statusFilter, setStatusFilter] = useState<ReportBatchStatusFilter>(session?.statusFilter ?? 'all');
  const [textFilter, setTextFilter] = useState(session?.textFilter ?? '');
  const [selectedReportId, setSelectedReportId] = useState<string | null>(session?.selectedReportId ?? null);
  // Same journey as Expense Reports: View entries replaces the batch list with a
  // full entries workspace; Back to report restores the header detail pane.
  const [entriesOpen, setEntriesOpen] = useState(false);

  const parsed = useMemo(() => parseReportIdText(inputText), [inputText]);
  const activeRows = useMemo(
    () => (showAllReports ? allRows ?? [] : run?.rows ?? []),
    [showAllReports, allRows, run],
  );
  const filteredRows = useMemo(() => {
    const text = textFilter.trim().toLowerCase();
    return activeRows.filter((row) => rowMatches(row, statusFilter, text));
  }, [activeRows, statusFilter, textFilter]);
  const virtualRows = useVirtualTableRows({ rowCount: filteredRows.length, headerHeight: 36, initialScrollTop: session?.scrollTop ?? 0 });
  const visibleRows = filteredRows.slice(virtualRows.range.start, virtualRows.range.end);
  const selectedRow = activeRows.find((row) => row.reportId === selectedReportId) ?? null;
  // A report in the all-reports table opens through the batch that produced it.
  const selectedRunForDetail = showAllReports ? (selectedRow as ReportBatchAllRow | null)?.runId ?? null : selectedRunId;

  // Only checked IDs still present in this run count, so a re-selected run
  // never carries a stale check into a delete.
  const checkedRows = useMemo(() => {
    const present = new Set(activeRows.map((row) => row.reportId));
    return [...checked].filter((id) => present.has(id));
  }, [checked, activeRows]);
  const toggleChecked = (reportId: string) => setChecked((current) => {
    const next = new Set(current);
    if (next.has(reportId)) next.delete(reportId); else next.add(reportId);
    return next;
  });
  const allFilteredChecked = filteredRows.length > 0 && filteredRows.every((row) => checked.has(row.reportId));
  const toggleAllFiltered = () => setChecked((current) => {
    const next = new Set(current);
    if (allFilteredChecked) filteredRows.forEach((row) => next.delete(row.reportId));
    else filteredRows.forEach((row) => next.add(row.reportId));
    return next;
  });

  useEffect(() => {
    reportBatchViewSessions.set(entityId, { selectedRunId, showAllReports, statusFilter, textFilter, selectedReportId, scrollTop: virtualRows.scrollTop });
  }, [entityId, selectedRunId, showAllReports, statusFilter, textFilter, selectedReportId, virtualRows.scrollTop]);

  useEffect(() => {
    setEntriesOpen(false);
  }, [selectedReportId, selectedRunForDetail]);

  const refreshRuns = useCallback(async (preferRunId?: string | null) => {
    try {
      const list = await listReportBatches();
      setRuns(list);
      setRunsError(null);
      setSelectedRunId((current) => {
        const wanted = preferRunId === undefined ? current : preferRunId;
        if (wanted && list.some((item) => item.id === wanted)) return wanted;
        // A run started moments ago may not be in the list yet; keep it as the
        // selected run rather than silently dropping to the newest listed one.
        if (wanted && runRef.current?.id === wanted) return wanted;
        return list[0]?.id ?? null;
      });
      if (list.length === 0) setInputOpen(true);
    } catch (error) {
      setRunsError(error instanceof Error ? error.message : String(error));
    }
  }, []);

  useEffect(() => { void refreshRuns(); }, [refreshRuns]);

  const refreshAllRows = useCallback(async () => {
    try {
      setAllRows(await listAllReportRows());
      setAllRowsError(null);
    } catch (error) {
      setAllRowsError(error instanceof Error ? error.message : String(error));
    }
  }, []);

  useEffect(() => { void refreshAllRows(); }, [refreshAllRows]);

  // Load the selected run.
  useEffect(() => {
    if (!selectedRunId) { setRun(null); return; }
    let current = true;
    setRunError(null);
    getReportBatch(selectedRunId)
      .then((loaded) => { if (current) setRun(loaded); })
      .catch((error: unknown) => { if (current) setRunError(error instanceof Error ? error.message : String(error)); });
    return () => { current = false; };
  }, [selectedRunId]);

  // Poll an active run while this workspace is visible.
  const activeRunId = run && isActive(run.state) ? run.id : null;
  useEffect(() => {
    if (!activeRunId || !visible) return;
    const timer = setInterval(() => {
      getReportBatch(activeRunId)
        .then((loaded) => {
          setRun((current) => (current?.id === loaded.id ? loaded : current));
          setRuns((current) => current?.map((item) => (item.id === loaded.id ? toSummary(loaded) : item)) ?? current);
          // Newly retrieved reports must appear in the all-reports table.
          if (showAllReports) void refreshAllRows();
        })
        .catch(() => { /* transient; the next tick retries */ });
    }, REPORT_BATCH_POLL_MS);
    return () => clearInterval(timer);
  }, [activeRunId, visible, showAllReports, refreshAllRows]);

  /** `null` selects the all-reports view. */
  const selectRun = (runId: string | null) => {
    setShowAllReports(runId === null);
    setSelectedRunId(runId);
    setSelectedReportId(null);
    setNotice(null);
    virtualRows.resetScroll();
    if (runId === null) void refreshAllRows();
  };

  const applyRun = (next: ReportBatchRunView) => {
    setRun(next);
    setSelectedRunId(next.id);
    setRuns((current) => {
      const list = current ?? [];
      return list.some((item) => item.id === next.id)
        ? list.map((item) => (item.id === next.id ? toSummary(next) : item))
        : [toSummary(next), ...list];
    });
  };

  const onFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > REPORT_BATCH_MAX_FILE_BYTES) {
      setInputError(`${file.name} is larger than 2 MB.`);
      return;
    }
    const fileParsed = parseReportIdFile(file.name, await file.text());
    setInputError(null);
    setInputText(fileParsed.ids.join('\n'));
    setFileNote(`${file.name}: ${parseSummary(fileParsed)}${fileParsed.invalid.length ? ` (${fileParsed.invalid.slice(0, 5).join(', ')}${fileParsed.invalid.length > 5 ? ', …' : ''})` : ''}`);
  };

  const start = async () => {
    setBusy('start');
    setInputError(null);
    setNotice(null);
    try {
      const started = await startReportBatch(parsed.ids);
      applyRun(started);
      // Stay on (or return to) the all-reports table: the new batch's rows join
      // it as the poll picks them up. Its own progress is in the run bar.
      setShowAllReports(true);
      setSelectedReportId(null);
      setInputText('');
      setFileNote(null);
      setInputOpen(false);
      void refreshAllRows();
      virtualRows.resetScroll();
    } catch (error) {
      if (error instanceof ReportBatchActiveError) {
        applyRun(error.run);
        setNotice('A batch is already running for this entity.');
      } else {
        setInputError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      setBusy(null);
    }
  };

  const act = async (kind: 'cancel' | 'resume') => {
    if (!run) return;
    setBusy(kind);
    setNotice(null);
    try {
      applyRun(kind === 'cancel' ? await cancelReportBatch(run.id) : await resumeReportBatch(run.id));
    } catch (error) {
      if (error instanceof ReportBatchActiveError) {
        applyRun(error.run);
        setNotice('A batch is already running for this entity.');
      } else {
        setNotice(error instanceof Error ? error.message : String(error));
      }
    } finally {
      setBusy(null);
    }
  };

  /**
   * Delete the exported folders of the checked reports. Rows that lost their
   * folder become "not retrieved" server-side; refresh the run so the table
   * says so immediately.
   */
  const removeSelected = async () => {
    const ids = checkedRows;
    if (ids.length === 0) return;
    setBusy('delete-selected');
    try {
      const deleted = await deleteSelectedReportResults(ids);
      const missing = ids.length - deleted.length;
      setConfirmDeleteSelected(false);
      setChecked(new Set());
      setSelectedReportId((current) => (current && deleted.includes(current) ? null : current));
      setNotice([
        `${deleted.length} exported ${deleted.length === 1 ? 'report' : 'reports'} deleted.`,
        missing ? `${missing} had no exported data.` : '',
        'Resume a batch to retrieve them again.',
      ].filter(Boolean).join(' '));
      if (selectedRunId) {
        try { setRun(await getReportBatch(selectedRunId)); } catch { /* the next poll or reload refreshes it */ }
      }
      await refreshAllRows();
    } catch (error) {
      setConfirmDeleteSelected(false);
      setNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  /**
   * Remove every exported report folder for this entity. The run records stay,
   * so reports in the table read as not retrieved and Resume re-fetches them.
   */
  const removeAll = async () => {
    setBusy('delete-all');
    try {
      const deleted = await deleteAllReportResults();
      setConfirmDeleteAll(false);
      setSelectedReportId(null);
      setNotice(`${deleted} exported ${deleted === 1 ? 'report' : 'reports'} deleted. Resume a batch to retrieve them again.`);
      if (selectedRunId) {
        try { setRun(await getReportBatch(selectedRunId)); } catch { /* the next poll or reload refreshes it */ }
      }
      await refreshAllRows();
    } catch (error) {
      setConfirmDeleteAll(false);
      setNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  // Refresh the run list once a polled run settles, so its label updates.
  const previousState = useRef<ReportBatchRunState | undefined>(undefined);
  useEffect(() => {
    if (isActive(previousState.current) && run && !isActive(run.state)) void refreshRuns();
    previousState.current = run?.state;
  }, [run, refreshRuns]);

  // Measured from the run's own start time, so the figure is right when a run is
  // reopened mid-flight (or after a reload) instead of counting from mount.
  useEffect(() => {
    if (!run || !isActive(run.state) || !visible) return;
    setRunClock(Date.now());
    const timer = setInterval(() => setRunClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [run?.id, run?.state, visible]);
  // Re-anchor on every run payload (poll, re-select, action response) so the
  // figure never lags behind the server's state.
  useEffect(() => setRunClock(Date.now()), [run?.id, run?.updatedAt]);

  const counts = run?.counts;
  const startedAt = run ? Date.parse(run.createdAt) : Number.NaN;
  const elapsedMs = run && Number.isFinite(startedAt) ? Math.max(0, runClock - startedAt) : undefined;
  const processed = counts ? counts.complete + counts.partial + counts.failed : 0;
  const retryable = counts ? counts.failed + counts.partial + counts.pending + counts.running : 0;
  const canStart = parsed.ids.length > 0 && !parsed.overCap && busy === null;

  const inputPanel = (
    <section aria-label="New report batch" className="mb-3 rounded-lg border bg-card p-3">
      <label htmlFor="report-batch-ids" className="text-xs font-semibold">Report IDs</label>
      <textarea
        id="report-batch-ids"
        value={inputText}
        onChange={(event) => { setInputText(event.target.value); setFileNote(null); }}
        rows={5}
        placeholder="Paste Report IDs — one per line, or separated by commas, semicolons, tabs, or spaces"
        className="mt-1 block w-full resize-y rounded-md border bg-background px-3 py-2 font-mono text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
        <input ref={fileInputRef} type="file" accept=".csv,.txt,text/csv,text/plain" className="hidden" aria-label="Report ID file" onChange={(event) => void onFile(event)} />
        <Button type="button" variant="outline" size="sm" onClick={() => fileInputRef.current?.click()}>Upload CSV/TXT</Button>
        <span aria-live="polite" className={parsed.overCap ? 'text-destructive' : 'text-muted-foreground'}>
          {parseSummary(parsed)}{parsed.overCap ? ` — at most ${REPORT_BATCH_MAX_IDS} per batch` : ''}
        </span>
        <Button type="button" size="sm" className="ml-auto" disabled={!canStart} loading={busy === 'start'} onClick={() => void start()}>Start retrieval</Button>
      </div>
      {fileNote && <p className="mt-1.5 text-[11px] text-muted-foreground">{fileNote}</p>}
      {parsed.invalid.length > 0 && (
        <details className="mt-1.5 text-[11px]">
          <summary className="cursor-pointer text-warning">Invalid tokens are excluded ({parsed.invalid.length})</summary>
          <p className="mt-1 break-all font-mono text-muted-foreground">{parsed.invalid.slice(0, 50).join(' ')}</p>
        </details>
      )}
      {inputError && <p role="alert" className="mt-1.5 text-xs text-destructive">{inputError}</p>}
    </section>
  );

  const list = (
    <section aria-label="Report batch results" className="flex min-h-[420px] min-w-0 flex-col overflow-hidden rounded-lg border bg-card xl:min-h-0">
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2.5">
        <div className="inline-flex rounded-md border bg-background p-0.5 text-[11px]" role="group" aria-label="Filter by status">
          {STATUS_FILTERS.map((option) => {
            const count = option.id === 'all' ? counts?.total : option.id === 'pending' ? (counts ? counts.pending + counts.running : undefined) : counts?.[option.id];
            return (
              <button key={option.id} type="button" aria-pressed={statusFilter === option.id} className={`rounded px-2 py-1 ${statusFilter === option.id ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'}`} onClick={() => { setStatusFilter(option.id); virtualRows.resetScroll(); }}>
                {option.label}{count !== undefined ? ` ${count}` : ''}
              </button>
            );
          })}
        </div>
        <Input value={textFilter} onChange={(event) => { setTextFilter(event.target.value); virtualRows.resetScroll(); }} aria-label="Filter reports" placeholder="Filter by report ID, owner, or name" className="!h-8 min-w-48 flex-1 text-xs" />
      </div>
      {filteredRows.length === 0 ? (
        <EmptyPanel
          className="m-3"
          title="No reports match"
          message="No report in this batch matches the status and text filters."
          action={<Button variant="outline" size="sm" onClick={() => { setStatusFilter('all'); setTextFilter(''); }}>Clear filters</Button>}
        />
      ) : (
        <div ref={virtualRows.scrollRef} aria-label="Report batch result list" className="min-h-0 flex-1 overflow-auto" onScroll={virtualRows.onScroll}>
          <table className="table-fixed text-[11px]" style={{ width: TABLE_WIDTH }} aria-label="Batch reports">
            <colgroup>{COLUMNS.map((column) => <col key={column.key} style={{ width: column.width }} />)}</colgroup>
            <thead className="sticky top-0 z-20 bg-muted/95 backdrop-blur">
              <tr className="h-9 border-b text-left text-muted-foreground">
                {COLUMNS.map((column) => column.key === 'check' ? (
                  <th key={column.key} scope="col" className="border-r px-2">
                    <input
                      type="checkbox"
                      aria-label="Select all reports in view"
                      checked={allFilteredChecked}
                      onChange={toggleAllFiltered}
                    />
                  </th>
                ) : <th key={column.key} scope="col" className="border-r px-2 font-medium">{column.label}</th>)}
              </tr>
            </thead>
            <tbody>
              {virtualRows.range.topSpacerHeight ? <tr aria-hidden="true" style={{ height: virtualRows.range.topSpacerHeight }}><td colSpan={COLUMNS.length} /></tr> : null}
              {visibleRows.map((row) => {
                const selected = row.reportId === selectedReportId;
                const status = ROW_STATUS[row.status];
                const tooltip = row.status === 'failed'
                  ? `${row.failedStep ? FAILED_STEP_LABELS[row.failedStep] : 'Failed'}: ${row.error ?? ''}`
                  : row.status === 'partial' ? `${row.sectionErrors ?? 0} section(s) failed` : undefined;
                return (
                  <tr key={row.reportId} aria-selected={selected} style={{ height: VIRTUAL_TABLE_ROW_HEIGHT }} className={`cursor-pointer border-b ${selected ? 'bg-primary/10' : 'hover:bg-accent/50'}`} onClick={() => setSelectedReportId(row.reportId)}>
                    <td className="border-r px-2 py-1.5 text-center" onClick={(event) => event.stopPropagation()}>
                      <input
                        type="checkbox"
                        aria-label={`Select ${row.reportId} for deletion`}
                        checked={checked.has(row.reportId)}
                        onChange={() => toggleChecked(row.reportId)}
                      />
                    </td>
                    <td className="truncate border-r px-2 py-2 font-mono text-[10px]">{row.reportId}</td>
                    <td className="truncate border-r px-2 py-2 font-mono text-[10px] text-muted-foreground">{row.ownerLoginId ?? '—'}</td>
                    <td className="truncate border-r px-2 py-2">{row.reportName ?? '—'}</td>
                    <td className="truncate border-r px-2 py-2 text-muted-foreground">{row.approvalStatus ?? '—'}</td>
                    <td className="truncate border-r px-2 py-2 text-muted-foreground">{row.paymentStatus ?? '—'}</td>
                    <td className="truncate border-r px-2 py-2 text-right tabular-nums">{fmtAmount(row.total, row.currencyCode) ?? '—'}</td>
                    <td className="truncate border-r px-2 py-2 text-muted-foreground">{fmtDate(row.submitDate) ?? '—'}</td>
                    <td className="truncate border-r px-2 py-2 text-right tabular-nums">{row.expenseCount ?? '—'}</td>
                    <td className="truncate border-r px-2 py-1.5" title={tooltip}><Badge tone={status.tone} dot>{status.label}</Badge></td>
                  </tr>
                );
              })}
              {virtualRows.range.bottomSpacerHeight ? <tr aria-hidden="true" style={{ height: virtualRows.range.bottomSpacerHeight }}><td colSpan={COLUMNS.length} /></tr> : null}
            </tbody>
          </table>
        </div>
      )}
      <div className="border-t px-3 py-2 text-[11px] text-muted-foreground">Showing {filteredRows.length.toLocaleString()} of {(counts?.total ?? 0).toLocaleString()} reports</div>
    </section>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      {runsError && <ErrorPanel title="Could not read report batches" message={runsError} onRetry={() => void refreshRuns()} />}

      {!runsError && runs && entriesOpen && selectedRow && selectedRunForDetail && (
        <div className="min-h-0 flex-1">
          <ReportBatchDetail
            runId={selectedRunForDetail}
            row={selectedRow}
            entriesOpen
            onBackFromEntries={() => setEntriesOpen(false)}
          />
        </div>
      )}

      {!runsError && runs && !entriesOpen && (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            {runs.length > 0 && (
              <select
                aria-label="Batch run"
                value={showAllReports ? ALL_REPORTS : selectedRunId ?? ''}
                onChange={(event) => selectRun(event.target.value === ALL_REPORTS ? null : event.target.value)}
                className="h-8 min-w-0 max-w-full rounded-md border bg-background px-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <option value={ALL_REPORTS}>All reports · {allRows === null ? '…' : allRows.length}</option>
                {runs.map((item) => <option key={item.id} value={item.id}>{runLabel(item)}</option>)}
              </select>
            )}
            {run && <Badge tone={RUN_STATE[run.state].tone} dot>{RUN_STATE[run.state].label}</Badge>}
            <div className="ml-auto flex flex-wrap gap-2">
              {run && isActive(run.state) && (
                <Button variant="outline" size="sm" disabled={run.state === 'cancelling'} loading={busy === 'cancel'} onClick={() => void act('cancel')}>Cancel</Button>
              )}
              {run && !isActive(run.state) && retryable > 0 && (
                <Button variant="outline" size="sm" loading={busy === 'resume'} onClick={() => void act('resume')}>
                  {run.state === 'complete' ? 'Retry failed' : 'Resume'}
                </Button>
              )}
              {run && checkedRows.length > 0 && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={isActive(run.state) || busy !== null}
                  onClick={() => setConfirmDeleteSelected(true)}
                >
                  Delete selected ({checkedRows.length})
                </Button>
              )}
              <Button
                variant="outline"
                size="sm"
                disabled={Boolean(run && isActive(run.state)) || busy !== null}
                title={run && isActive(run.state) ? 'Wait for the running batch to finish, or cancel it first.' : undefined}
                onClick={() => setConfirmDeleteAll(true)}
              >
                Delete all reports
              </Button>
              {runs.length > 0 && (
                <Button variant={inputOpen ? 'outline' : 'primary'} size="sm" aria-expanded={inputOpen} onClick={() => setInputOpen((value) => !value)}>
                  {inputOpen ? 'Hide new batch' : 'New batch'}
                </Button>
              )}
            </div>
          </div>

          {inputOpen && inputPanel}
          {notice && <div role="status" className="mb-3 rounded-md border border-warning/30 bg-warning/5 px-3 py-2 text-xs">{notice}</div>}
          {run?.lastError && <div role="alert" className="mb-3 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">The run stopped: {run.lastError}</div>}

          {run && isActive(run.state) && (
            <RetrievalProgress
              label="Retrieving reports"
              detail={`${processed} of ${run.counts.total} reports · ${run.counts.failed} failed · ${run.counts.partial} partial`}
              percent={run.counts.total ? Math.round((processed / run.counts.total) * 100) : 0}
              elapsedMs={elapsedMs}
            />
          )}
          {run && !isActive(run.state) && (
            <p className="mb-2 text-xs text-muted-foreground" aria-live="polite">
              {processed} of {run.counts.total} reports retrieved · {run.counts.complete} complete · {run.counts.partial} partial · {run.counts.failed} failed
              {run.counts.pending + run.counts.running > 0 ? ` · ${run.counts.pending + run.counts.running} not retrieved` : ''}
              {elapsedMs === undefined ? '' : ` · ${formatElapsed(elapsedMs)} elapsed`}
            </p>
          )}

          {runs.length === 0 && !inputOpen && (
            <EmptyPanel title="No batches yet" message="Paste or upload Report IDs to start a batch." />
          )}
          {runError && <ErrorPanel title="Could not read this batch" message={runError} onRetry={() => selectedRunId && selectRun(selectedRunId)} />}
          {showAllReports && allRowsError && <ErrorPanel title="Could not read the exported reports" message={allRowsError} onRetry={() => void refreshAllRows()} />}
          {runs.length === 0 && !inputOpen && (allRows?.length ?? 0) > 0 && (
            <EmptyPanel title="No batches yet" message="These reports were exported by earlier runs. Paste or upload Report IDs to retrieve more." />
          )}
          {!runError && !(showAllReports && allRowsError) && (showAllReports ? allRows !== null : run !== null) && (
            <div className="min-h-0 flex-1">
              <ResizableDetailLayout
                list={list}
                detail={(
                  <ReportBatchDetail
                    runId={selectedRunForDetail}
                    row={selectedRow}
                    onViewEntries={() => setEntriesOpen(true)}
                  />
                )}
                label="Resize batch results and report detail"
                initialListPercent={60}
              />
            </div>
          )}
        </>
      )}

      <Modal
        open={confirmDeleteSelected}
        onClose={() => setConfirmDeleteSelected(false)}
        title="Delete the selected reports?"
        description="The exported data and receipts for the checked reports are removed from this computer. Their rows in every batch become not retrieved; Resume re-fetches them. Concur is not changed."
        footer={(
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setConfirmDeleteSelected(false)}>Keep reports</Button>
            <Button variant="destructive" size="sm" loading={busy === 'delete-selected'} onClick={() => void removeSelected()}>
              Delete {checkedRows.length} {checkedRows.length === 1 ? 'report' : 'reports'}
            </Button>
          </div>
        )}
      >
        <p className="break-all font-mono text-xs text-muted-foreground">{checkedRows.slice(0, 12).join(', ')}{checkedRows.length > 12 ? `, … (+${checkedRows.length - 12})` : ''}</p>
      </Modal>

      <Modal
        open={confirmDeleteAll}
        onClose={() => setConfirmDeleteAll(false)}
        title="Delete all exported reports?"
        description="Every exported report folder for this entity is removed from this computer. Batches stay listed; their reports read as not retrieved, and Resume retrieves them again. Concur is not changed."
        footer={(
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setConfirmDeleteAll(false)}>Keep reports</Button>
            <Button variant="destructive" size="sm" loading={busy === 'delete-all'} onClick={() => void removeAll()}>Delete all reports</Button>
          </div>
        )}
      >
        <p className="text-xs text-muted-foreground">This cannot be undone. Re-retrieving uses Concur API calls.</p>
      </Modal>
    </div>
  );
}
