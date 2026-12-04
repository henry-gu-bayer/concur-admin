import { ReactNode, useEffect, useState } from 'react';
import { getReportBatchResult } from '../api/reportBatchApi';
import type {
  ExpenseAttendeeV4,
  ExpenseReport,
  ExpenseReportV4,
  ReportBatchExpenseResult,
  ReportBatchFailedStep,
  ReportBatchResult,
  ReportBatchRow,
  ReportBatchSection,
  ReportCommentV4,
  ReportExceptionV4,
  ReportV4Money,
} from '../types';
import { expenseV4AllSections } from './expenseV4Fields';
import { reportV3RemainingFields } from './reportV3Fields';
import { reportV4OnlySections } from './reportV4Fields';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { ErrorPanel, LoadingRows } from './ui/AsyncState';
import { Modal } from './ui/Modal';

/** Results are immutable per retrieval, so a small in-memory LRU avoids refetching on re-select. */
const RESULT_CACHE_LIMIT = 20;
const resultCache = new Map<string, ReportBatchResult>();

function cacheKey(runId: string, row: ReportBatchRow): string {
  return `${runId}\u0000${row.reportId}\u0000${row.retrievedAt ?? ''}`;
}

function remember(key: string, result: ReportBatchResult): void {
  resultCache.delete(key);
  resultCache.set(key, result);
  while (resultCache.size > RESULT_CACHE_LIMIT) resultCache.delete(resultCache.keys().next().value as string);
}

/** Test hook. */
export function clearReportBatchResultCache(): void {
  resultCache.clear();
}

export const FAILED_STEP_LABELS: Record<ReportBatchFailedStep, string> = {
  'resolve-owner': 'Owner resolve (Report v2)',
  'header-v3': 'Report header (Reports v3)',
  identity: 'Identity UUID (Identity v4)',
  'expenses-v4': 'Expenses (Expenses v4)',
};

export function fmtAmount(amount?: number | null, currency?: string | null): string | undefined {
  if (amount === undefined || amount === null) return undefined;
  const value = amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return currency ? `${value} ${currency}` : value;
}

function fmtMoney(money?: ReportV4Money | null): string | undefined {
  return money ? fmtAmount(money.value, money.currencyCode) : undefined;
}

export function fmtDate(value?: string | null): string | undefined {
  return value ? value.slice(0, 10) : undefined;
}

function Field({ label, value, mono = false }: { label: string; value?: string | number | null; mono?: boolean }) {
  if (value === undefined || value === null || value === '') return null;
  return (
    <div className="grid items-baseline gap-x-3 gap-y-1" style={{ gridTemplateColumns: 'minmax(0, min(168px, 40%)) minmax(0, 1fr)' }}>
      <dt className="text-[11px] font-medium text-muted-foreground">{label}</dt>
      <dd className={`min-w-0 break-words text-xs text-foreground ${mono ? 'font-mono' : ''}`}>{value}</dd>
    </div>
  );
}

function DetailSection({ title, badge, defaultOpen = false, children }: { title: string; badge?: string; defaultOpen?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="overflow-hidden rounded-md border bg-card">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-label={`${open ? 'Collapse' : 'Expand'} ${title}`}
        className="flex w-full items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none"
      >
        <svg className={`h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <path d="m6 9 6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span className="flex-1 text-[11px] font-semibold text-muted-foreground">{title}</span>
        {badge && <span className="rounded-full border border-border bg-muted px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">{badge}</span>}
      </button>
      {open && <div className="border-t border-border/80 px-3 py-2.5">{children}</div>}
    </section>
  );
}

type LegacySection = { state: 'skipped' } | { state: 'error'; error?: string };

/**
 * Results written before sections were stored as data-or-absence used
 * 'skipped' / 'error' (with the raw error text) and a nullable headerV4 plus
 * headerV4Error. Read them as 'none' / 'unavailable' and drop the error text;
 * "Retry failed" rewrites those reports in the current shape.
 */
function normalizeSection<T>(section: ReportBatchSection<T> | LegacySection | undefined): ReportBatchSection<T> {
  if (!section || section.state === 'skipped') return { state: 'none' };
  if (section.state === 'error') return { state: 'unavailable' };
  return section;
}

export function normalizeReportBatchResult(raw: ReportBatchResult): ReportBatchResult {
  const legacy = raw as unknown as { headerV4?: unknown; headerV4Error?: string };
  const headerV4 = legacy.headerV4 && typeof legacy.headerV4 === 'object' && 'state' in (legacy.headerV4 as object)
    ? normalizeSection(raw.headerV4)
    : legacy.headerV4Error ? { state: 'unavailable' as const }
      : legacy.headerV4 ? { state: 'ok' as const, data: legacy.headerV4 as ExpenseReportV4 } : { state: 'none' as const };
  return {
    ...raw,
    headerV4,
    reportExceptions: normalizeSection(raw.reportExceptions),
    reportComments: normalizeSection(raw.reportComments),
    expenses: raw.expenses.map((item) => ({
      ...item,
      exceptions: normalizeSection(item.exceptions),
      comments: normalizeSection(item.comments),
      attendees: normalizeSection(item.attendees),
    })),
  };
}

function unavailableText(section: { status?: number }): string {
  return `Not available${section.status ? ` (HTTP ${section.status})` : ''} — see API Logs for the Concur response.`;
}

function sectionBadge<T>(section: ReportBatchSection<T[]>): string {
  if (section.state === 'ok') return String(section.data.length);
  return section.state === 'none' ? 'None' : 'N/A';
}

/** ok → list (or "None" when empty), none → "None", unavailable → status only, never an error payload. */
function SectionBody<T>({ section, empty, children }: {
  section: ReportBatchSection<T>;
  empty: boolean;
  children: (data: T) => ReactNode;
}) {
  if (section.state === 'unavailable') return <p className="text-xs text-warning">{unavailableText(section)}</p>;
  if (section.state === 'none' || empty) return <p className="text-xs text-muted-foreground">None</p>;
  return <>{children(section.data)}</>;
}

function ExceptionsList({ items }: { items: ReportExceptionV4[] }) {
  return (
    <ul className="space-y-1.5">
      {items.map((item, index) => (
        <li key={index} className="rounded border bg-muted/30 px-2 py-1.5 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            {item.exceptionCode && <span className="font-mono text-[11px]">{item.exceptionCode}</span>}
            {item.isBlocking && <Badge tone="destructive">Blocking</Badge>}
            {item.exceptionVisibility && <Badge tone="muted">{item.exceptionVisibility}</Badge>}
          </div>
          {item.message && <p className="mt-0.5">{item.message}</p>}
        </li>
      ))}
    </ul>
  );
}

function CommentsList({ items }: { items: ReportCommentV4[] }) {
  return (
    <ul className="space-y-1.5">
      {items.map((item, index) => (
        <li key={index} className="rounded border bg-muted/30 px-2 py-1.5 text-xs">
          <p className="whitespace-pre-wrap">{item.comment || '—'}</p>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            {[fmtDate(item.creationDate), item.isAuditorComment ? 'Auditor comment' : null, item.isLatest ? 'Latest' : null].filter(Boolean).join(' · ')}
          </p>
        </li>
      ))}
    </ul>
  );
}

function attendeeName(attendee: ExpenseAttendeeV4): string {
  return [attendee.firstName, attendee.lastName].filter(Boolean).join(' ') || attendee.preferredName || attendee.company || attendee.id || 'Attendee';
}

function AttendeesList({ attendees, noShow }: { attendees: ExpenseAttendeeV4[]; noShow: number }) {
  return (
    <>
      <ul className="space-y-1.5">
        {attendees.map((attendee, index) => (
          <li key={`${attendee.id ?? index}`} className="rounded border bg-muted/30 px-2 py-1.5 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium">{attendeeName(attendee)}</span>
              {attendee.attendeeTypeCode && <Badge tone="muted">{attendee.attendeeTypeCode}</Badge>}
            </div>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              {[attendee.title, attendee.company, fmtMoney(attendee.association?.transactionAmount)].filter(Boolean).join(' · ')}
            </p>
          </li>
        ))}
      </ul>
      {noShow > 0 && <p className="mt-1.5 text-[11px] text-muted-foreground">No-show attendees: {noShow}</p>}
    </>
  );
}

function ExpenseCard({ item, index }: { item: ReportBatchExpenseResult; index: number }) {
  const expense = item.expense;
  const [open, setOpen] = useState(false);
  const type = expense.expenseType?.name ?? expense.expenseTypeName ?? 'Expense';
  const vendor = expense.vendor?.name ?? expense.vendor?.description ?? expense.vendorDescription ?? undefined;
  const payment = expense.paymentType?.name ?? expense.paymentTypeName ?? undefined;
  const sections = open ? expenseV4AllSections(expense) : [];
  const attendeeCount = item.attendees.state === 'ok' ? item.attendees.data.attendees.length : null;
  return (
    <li className="rounded-md border bg-card">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-label={`${open ? 'Collapse' : 'Expand'} expense ${index + 1}: ${type}`}
        className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-left text-xs hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="font-medium">{type}</span>
        <span className="text-muted-foreground">{fmtDate(expense.transactionDate)}</span>
        <span className="tabular-nums">{fmtMoney(expense.transactionAmount)}</span>
        {vendor && <span className="text-muted-foreground">{vendor}</span>}
        {payment && <span className="text-muted-foreground">{payment}</span>}
        <span className="ml-auto flex gap-1">
          {expense.hasBlockingExceptions && <Badge tone="destructive">Blocking</Badge>}
          {expense.hasExceptions && !expense.hasBlockingExceptions && <Badge tone="warning">Exceptions</Badge>}
          {expense.isPersonal && <Badge tone="muted">Personal</Badge>}
        </span>
      </button>
      {open && (
        <div className="space-y-2 border-t px-3 py-2.5">
          {sections.map((section, sectionIndex) => (
            <DetailSection key={section.title} title={section.title} badge={String(section.fields.length)} defaultOpen={sectionIndex === 0}>
              <dl className="grid gap-1.5">{section.fields.map((field) => <Field key={field.label} {...field} />)}</dl>
            </DetailSection>
          ))}
          <DetailSection title="Attendees" badge={attendeeCount === null ? (item.attendees.state === 'none' ? 'None' : 'N/A') : String(attendeeCount)} defaultOpen>
            <SectionBody section={item.attendees} empty={attendeeCount === 0}>
              {(data) => <AttendeesList attendees={data.attendees} noShow={data.noShowAttendeeCount} />}
            </SectionBody>
          </DetailSection>
          <DetailSection title="Exceptions" badge={sectionBadge(item.exceptions)} defaultOpen>
            <SectionBody section={item.exceptions} empty={item.exceptions.state === 'ok' && item.exceptions.data.length === 0}>
              {(data) => <ExceptionsList items={data} />}
            </SectionBody>
          </DetailSection>
          <DetailSection title="Comments" badge={sectionBadge(item.comments)} defaultOpen>
            <SectionBody section={item.comments} empty={item.comments.state === 'ok' && item.comments.data.length === 0}>
              {(data) => <CommentsList items={data} />}
            </SectionBody>
          </DetailSection>
          {item.receipt && (
            <DetailSection title="Receipt" badge={item.receipt.state === 'ok' ? item.receipt.data.fileName : item.receipt.state === 'none' ? 'None' : 'N/A'} defaultOpen>
              <SectionBody section={item.receipt} empty={false}>
                {(data) => (
                  <a
                    className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                    href={`/api/local/report-batch/reports/${encodeURIComponent(item.expense.expenseId ?? '')}/files/${encodeURIComponent(data.fileName)}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {data.fileName}
                    <span className="text-muted-foreground">· {Math.max(1, Math.round(data.bytes / 1024))} KB</span>
                  </a>
                )}
              </SectionBody>
            </DetailSection>
          )}
        </div>
      )}
    </li>
  );
}

function HeaderV3({ report }: { report: ExpenseReport }) {
  const other = reportV3RemainingFields(report);
  return (
    <dl className="grid gap-1.5">
      <Field label="Report name" value={report.Name} />
      <Field label="Owner" value={report.OwnerName} />
      <Field label="Owner login ID" value={report.OwnerLoginID} mono />
      <Field label="Approver" value={report.ApproverName} />
      <Field label="Approver login" value={report.ApproverLoginID} mono />
      <Field label="Approval status" value={report.ApprovalStatusName} />
      <Field label="Payment status" value={report.PaymentStatusName} />
      <Field label="Total" value={fmtAmount(report.Total, report.CurrencyCode)} />
      <Field label="Claimed" value={fmtAmount(report.TotalClaimedAmount, report.CurrencyCode)} />
      <Field label="Approved amount" value={fmtAmount(report.TotalApprovedAmount, report.CurrencyCode)} />
      <Field label="Due employee" value={fmtAmount(report.AmountDueEmployee, report.CurrencyCode)} />
      <Field label="Due company card" value={fmtAmount(report.AmountDueCompanyCard, report.CurrencyCode)} />
      <Field label="Personal amount" value={fmtAmount(report.PersonalAmount, report.CurrencyCode)} />
      <Field label="Country" value={report.Country} />
      <Field label="Created" value={fmtDate(report.CreateDate)} />
      <Field label="Submitted" value={fmtDate(report.SubmitDate)} />
      <Field label="Paid" value={fmtDate(report.PaidDate)} />
      <Field label="Last modified" value={fmtDate(report.LastModifiedDate)} />
      <Field label="Ledger" value={report.LedgerName} />
      <Field label="Policy ID" value={report.PolicyID} mono />
      <Field label="Last comment" value={report.LastComment} />
      {other.map((field) => <Field key={field.key} label={field.label} value={field.value} />)}
    </dl>
  );
}

function ResultContent({ result }: { result: ReportBatchResult }) {
  const [rawOpen, setRawOpen] = useState(false);
  const headerV4 = result.headerV4.state === 'ok' ? result.headerV4.data : null;
  const v4Sections = result.headerV3 && headerV4 ? reportV4OnlySections(result.headerV3, headerV4) : [];
  const failedSections = [
    result.headerV4.state === 'unavailable' ? 'Reports v4 header' : null,
    result.reportExceptions.state === 'unavailable' && !result.failedStep ? 'Report exceptions' : null,
    result.reportComments.state === 'unavailable' ? 'Report comments' : null,
    ...result.expenses.flatMap((item, index) => [
      item.exceptions.state === 'unavailable' ? `Expense ${index + 1} exceptions` : null,
      item.comments.state === 'unavailable' ? `Expense ${index + 1} comments` : null,
      item.attendees.state === 'unavailable' ? `Expense ${index + 1} attendees` : null,
      item.receipt?.state === 'unavailable' ? `Expense ${index + 1} receipt` : null,
    ]),
  ].filter((value): value is string => Boolean(value));

  return (
    <div className="space-y-3">
      {result.failedStep ? (
        <div role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs">
          <p className="font-semibold text-destructive">Failed at {FAILED_STEP_LABELS[result.failedStep]}</p>
          {result.error && <p className="mt-0.5 break-words">{result.error}</p>}
        </div>
      ) : failedSections.length > 0 ? (
        <div role="status" className="rounded-md border border-warning/30 bg-warning/5 px-3 py-2 text-xs">
          <p className="font-semibold">Partially retrieved — these sections are not available:</p>
          <p className="mt-0.5">{failedSections.join(', ')}</p>
          <p className="mt-0.5 text-muted-foreground">No data is stored for them; use Retry failed, or see API Logs for the Concur response.</p>
        </div>
      ) : null}

      {result.headerV3 && (
        <DetailSection title="Report header (Reports v3)" defaultOpen>
          <HeaderV3 report={result.headerV3} />
        </DetailSection>
      )}
      {result.headerV4.state !== 'none' && (
        <DetailSection title="Reports v4 supplement" badge={result.headerV4.state === 'unavailable' ? 'N/A' : String(v4Sections.reduce((sum, section) => sum + section.fields.length, 0))}>
          {result.headerV4.state === 'unavailable' ? <p className="text-xs text-warning">{unavailableText(result.headerV4)}</p> : v4Sections.length === 0 ? (
            <p className="text-xs text-muted-foreground">Reports v4 adds no fields beyond the v3 header.</p>
          ) : (
            <div className="space-y-2">
              {v4Sections.map((section) => (
                <div key={section.title}>
                  <h4 className="mb-1 text-[11px] font-semibold">{section.title}</h4>
                  <dl className="grid gap-1.5">{section.fields.map((field) => <Field key={field.label} {...field} />)}</dl>
                </div>
              ))}
            </div>
          )}
        </DetailSection>
      )}
      {result.headerV3 && (
        <>
          <DetailSection title="Report exceptions (v4)" badge={sectionBadge(result.reportExceptions)}>
            <SectionBody section={result.reportExceptions} empty={result.reportExceptions.state === 'ok' && result.reportExceptions.data.length === 0}>
              {(data) => <ExceptionsList items={data} />}
            </SectionBody>
          </DetailSection>
          <DetailSection title="Report comments (v4)" badge={sectionBadge(result.reportComments)}>
            <SectionBody section={result.reportComments} empty={result.reportComments.state === 'ok' && result.reportComments.data.length === 0}>
              {(data) => <CommentsList items={data} />}
            </SectionBody>
          </DetailSection>
        </>
      )}
      {!result.failedStep && (
        <section aria-label="Expenses">
          <h3 className="mb-1.5 text-[11px] font-semibold text-muted-foreground">Expenses (v4) · {result.expenses.length}</h3>
          {result.expenses.length === 0 ? <p className="text-xs text-muted-foreground">This report has no expenses.</p> : (
            <ul className="space-y-1.5">
              {result.expenses.map((item, index) => <ExpenseCard key={item.expense.expenseId ?? index} item={item} index={index} />)}
            </ul>
          )}
        </section>
      )}

      <div className="flex justify-end">
        <Button variant="outline" size="sm" onClick={() => setRawOpen(true)}>View raw JSON</Button>
      </div>
      <Modal open={rawOpen} onClose={() => setRawOpen(false)} title={`Raw result · ${result.reportId}`} width="max-w-3xl">
        <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap break-all rounded bg-muted/40 p-3 font-mono text-[11px]">{JSON.stringify(result, null, 2)}</pre>
      </Modal>
    </div>
  );
}

export function ReportBatchDetail({ runId, row }: { runId: string | null; row: ReportBatchRow | null }) {
  const [state, setState] = useState<{ key: string; result?: ReportBatchResult; error?: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const ready = Boolean(runId && row && row.status !== 'pending' && row.status !== 'running');
  const key = runId && row ? cacheKey(runId, row) : '';

  useEffect(() => {
    if (!ready || !runId || !row) return;
    const cached = resultCache.get(key);
    if (cached) {
      remember(key, cached);
      setState({ key, result: cached });
      return;
    }
    let current = true;
    setState({ key });
    getReportBatchResult(runId, row.reportId)
      .then((stored) => {
        const result = normalizeReportBatchResult(stored);
        remember(key, result);
        if (current) setState({ key, result });
      })
      .catch((error: unknown) => {
        if (current) setState({ key, error: error instanceof Error ? error.message : String(error) });
      });
    return () => { current = false; };
    // `key` encodes runId, reportId, and retrievedAt; attempt re-runs a failed load.
  }, [key, ready, attempt]);

  let body: ReactNode;
  if (!row || !runId) {
    body = <p className="text-xs text-muted-foreground">Select a report to inspect its header, expenses, attendees, exceptions, and comments.</p>;
  } else if (!ready) {
    body = <p className="text-xs text-muted-foreground">{row.status === 'running' ? 'Retrieving this report…' : 'This report has not been retrieved yet.'}</p>;
  } else if (state?.key === key && state.error) {
    body = <ErrorPanel title="Could not read the stored result" message={state.error} onRetry={() => setAttempt((value) => value + 1)} />;
  } else if (state?.key === key && state.result) {
    body = <ResultContent key={key} result={state.result} />;
  } else {
    body = <LoadingRows label="Loading report result" rows={4} />;
  }

  return (
    <section aria-label="Report batch detail" className="flex h-full min-h-0 flex-col overflow-hidden rounded-lg border bg-card">
      <div className="border-b px-3 py-2.5">
        <h2 className="text-sm font-semibold">{row ? row.reportName || 'Report' : 'No report selected'}</h2>
        {row && <p className="font-mono text-[11px] text-muted-foreground">{row.reportId}{row.ownerLoginId ? ` · ${row.ownerLoginId}` : ''}</p>}
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-3">{body}</div>
    </section>
  );
}
