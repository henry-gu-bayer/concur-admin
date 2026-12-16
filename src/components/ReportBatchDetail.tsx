import { CSSProperties, ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { fetchReportBatchReceiptFile, getReportBatchResult } from '../api/reportBatchApi';
import { getActiveEntityId } from '../entities/entityStore';
import type {
  AiStatus,
  ExpenseAttendeeV4,
  ExpenseEntry,
  ExpenseReport,
  ExpenseReportV4,
  ExpenseV4,
  ReportBatchExpenseResult,
  ReportBatchFailedStep,
  ReportBatchResult,
  ReportBatchRow,
  ReportBatchSection,
  ReceiptExtractionItem,
  ReceiptExtractionStatus,
  ReportCommentV4,
  ReportExceptionV4,
  ReportV4Money,
} from '../types';
import { expenseV4AllSections } from './expenseV4Fields';
import { ExpenseEntryFormSection } from './ExpenseEntryFormSection';
import { reportV3RemainingFields } from './reportV3Fields';
import { ReportHeaderFormSection } from './ReportHeaderFormSection';
import { reportV4OnlySections } from './reportV4Fields';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { ErrorPanel, LoadingRows } from './ui/AsyncState';
import { Modal } from './ui/Modal';
import { ReceiptAiSection } from './ReceiptAiSection';
import { ChatCircleDotsIcon, ImageSquareIcon, UserCircleIcon, UsersIcon, WarningCircleIcon } from './ui/icons';
import { ColumnResizeHandle, ResizableDetailLayout, useColumnWidths } from './ui/Resizable';
import { getAiStatus, getReceiptExtraction, RECEIPT_EXTRACT_POLL_MS, startReceiptExtraction } from '../api/aiApi';

const ENTRY_COLUMNS = ['Date', 'Expense type', 'Amount'] as const;
const ENTRY_COLUMN_WIDTHS = [144, 320, 184] as const;
const ENTRY_COLUMN_MIN_WIDTHS = [128, 240, 160] as const;

/** Same sizing rule as Expense Reports — keep the list readable as the pane resizes. */
function fitEntryColumnsToListWidth(listWidth: number): number[] {
  const minTotalWidth = ENTRY_COLUMN_MIN_WIDTHS.reduce((sum, width) => sum + width, 0);
  const availableWidth = Math.max(Math.round(listWidth), minTotalWidth);
  const dateWidth = Math.min(176, Math.max(ENTRY_COLUMN_MIN_WIDTHS[0], Math.round(availableWidth * 0.22)));
  const amountWidth = Math.min(240, Math.max(ENTRY_COLUMN_MIN_WIDTHS[2], Math.round(availableWidth * 0.284)));
  return [dateWidth, Math.max(ENTRY_COLUMN_MIN_WIDTHS[1], availableWidth - dateWidth - amountWidth), amountWidth];
}

function fitToWidthUrl(url: string, contentType: string): string {
  if (contentType.startsWith('image/')) return url;
  return `${url.split('#')[0]}#zoom=page-width&view=FitH`;
}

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

/**
 * Batch stores Expenses v4 plus an optional Entries v3 ID. The form section
 * prefers v4 values, so a stub entry with ExpenseID is enough to load the
 * configured layout — we do not invent a full Entries v3 payload.
 */
export function expenseEntryStub(item: ReportBatchExpenseResult): ExpenseEntry {
  const expense = item.expense;
  const attendees = item.attendees.state === 'ok' ? item.attendees.data.attendees.length : 0;
  const comments = item.comments.state === 'ok' ? item.comments.data.length : 0;
  const exceptions = item.exceptions.state === 'ok' ? item.exceptions.data.length : 0;
  return {
    ID: item.entryId?.trim() || '',
    ExpenseID: expense.expenseId?.trim() || '',
    ExpenseTypeName: expense.expenseType?.name ?? expense.expenseTypeName ?? undefined,
    ExpenseTypeCode: expense.expenseType?.id ?? expense.expenseTypeCode ?? undefined,
    TransactionDate: expense.transactionDate ?? undefined,
    TransactionAmount: expense.transactionAmount?.value ?? undefined,
    TransactionCurrencyCode: expense.transactionAmount?.currencyCode ?? undefined,
    VendorDescription: expense.vendor?.name ?? expense.vendor?.description ?? expense.vendorDescription ?? null,
    PaymentTypeName: expense.paymentType?.name ?? expense.paymentTypeName ?? undefined,
    LocationName: expense.location?.name ?? expense.locationName ?? undefined,
    IsPersonal: expense.isPersonal ?? undefined,
    HasExceptions: Boolean(expense.hasExceptions || exceptions > 0),
    HasImage: item.receipt?.state === 'ok',
    HasComments: Boolean(expense.hasComments || comments > 0),
    HasAttendees: Boolean((expense.attendeeCount ?? 0) > 0 || attendees > 0),
  };
}

function ReportHeaderApiDetails({
  report,
  headerV4,
  headerV4Section,
}: {
  report: ExpenseReport;
  headerV4: ExpenseReportV4 | null;
  headerV4Section: ReportBatchResult['headerV4'];
}) {
  const v4Sections = headerV4 ? reportV4OnlySections(report, headerV4) : [];
  return (
    <div className="space-y-3">
      <HeaderV3 report={report} />
      <div className="space-y-2 border-t pt-2">
        <h4 className="text-[11px] font-semibold text-muted-foreground">Reports v4 additions</h4>
        {headerV4Section.state === 'unavailable' ? <p className="text-xs text-warning">{unavailableText(headerV4Section)}</p>
          : headerV4Section.state === 'none' ? <p className="text-xs text-muted-foreground">Reports v4 returned no header.</p>
          : v4Sections.length === 0 ? <p className="text-xs text-muted-foreground">Reports v4 adds no fields beyond the v3 header.</p>
          : (
            <div className="space-y-2">
              {v4Sections.map((section) => (
                <div key={section.title}>
                  <h5 className="mb-1 text-[11px] font-semibold">{section.title}</h5>
                  <dl className="grid gap-1.5">{section.fields.map((field) => <Field key={field.label} {...field} />)}</dl>
                </div>
              ))}
            </div>
          )}
      </div>
    </div>
  );
}

function selectedItemExpenseId(item: ReportBatchExpenseResult): string | undefined {
  const id = item.expense.expenseId;
  return typeof id === 'string' && id.trim() ? id : undefined;
}

function EntrySignal({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span title={label} aria-label={label} className="inline-flex text-muted-foreground">
      {children}
    </span>
  );
}

function detailWidthStyle(width: number): CSSProperties {
  return { '--detail-label-width': `${width}px` } as CSSProperties;
}

function FieldWidthControl({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  return (
    <label className="flex items-center justify-end gap-2 text-[10px] font-medium text-muted-foreground">
      Field width
      <input
        type="range"
        min="144"
        max="260"
        step="4"
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        onInput={(event) => onChange(Number(event.currentTarget.value))}
        aria-label="Field label width"
        className="h-1.5 w-28 cursor-ew-resize accent-blue-600"
      />
      <span className="w-9 text-right font-mono normal-case tabular-nums">{value}px</span>
    </label>
  );
}

/**
 * Stored-file receipt pane — same chrome as Expense Reports' live Image v1
 * preview. The file is fetched with the entity header and shown via a blob URL
 * because `<object>` / `<img>` cannot send `X-Concur-Entity`.
 */
function BatchReceiptPreview({
  entry,
  expense,
  reportId,
  receiptFileName,
  receiptContentType,
  receiptState,
}: {
  entry: ExpenseEntry;
  expense: ExpenseV4;
  reportId: string;
  receiptFileName: string | null;
  receiptContentType: string;
  receiptState: 'ok' | 'none' | 'unavailable' | undefined;
}) {
  const [receiptUrl, setReceiptUrl] = useState<string | null>(null);
  const [loadedType, setLoadedType] = useState(receiptContentType);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;
    setReceiptUrl(null);
    setError(null);
    setLoadedType(receiptContentType);
    if (receiptState !== 'ok' || !receiptFileName) {
      setLoading(false);
      return undefined;
    }
    setLoading(true);
    void fetchReportBatchReceiptFile(reportId, receiptFileName)
      .then((receipt) => {
        if (cancelled) return;
        if (typeof URL.createObjectURL !== 'function') {
          throw new Error('Receipt preview is unavailable in this browser');
        }
        objectUrl = URL.createObjectURL(receipt.blob);
        setLoadedType(receipt.contentType || receiptContentType || 'application/pdf');
        setReceiptUrl(objectUrl);
      })
      .catch((reason) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      if (objectUrl && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(objectUrl);
    };
  }, [reportId, receiptFileName, receiptContentType, receiptState]);

  const hasReceipt = receiptState === 'ok' && Boolean(receiptFileName);
  const isImage = loadedType.startsWith('image/');
  const viewerUrl = receiptUrl ? fitToWidthUrl(receiptUrl, loadedType) : null;
  const openReceiptViewer = () => {
    if (!viewerUrl) return;
    const viewer = window.open(viewerUrl, 'concur-receipt-viewer', 'popup=yes,width=1180,height=860,resizable=yes,scrollbars=yes');
    if (viewer) viewer.opener = null;
  };
  const emptyTitle = loading
    ? 'Loading receipt…'
    : error
      ? 'Receipt unavailable'
      : receiptState === 'unavailable'
        ? 'The receipt could not be retrieved.'
        : receiptState === 'none'
          ? 'No receipt image was stored for this expense entry.'
          : 'No receipt image';
  const emptyDetail = loading
    ? 'Retrieving the stored receipt from the report export.'
    : error
      ?? (receiptState === 'unavailable'
        ? 'See API Logs for the Concur response from Image v1.'
        : 'Receipts are stored with the report when Report Batch retrieves them.');

  return (
    <aside aria-label="Receipt preview" className="min-h-[280px] min-w-0 overflow-auto border-t bg-muted/20 p-4 xl:border-t-0">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-[10px] font-semibold text-muted-foreground">Attachment</p>
          <h3 className="mt-0.5 text-sm font-semibold text-foreground">Receipt</h3>
        </div>
        <div className="flex items-center gap-2">
          {hasReceipt && !error && <Badge tone="success">Available</Badge>}
          <Button type="button" size="sm" variant="outline" onClick={openReceiptViewer} disabled={!receiptUrl} className="h-7 gap-1 px-2.5 text-[11px]">
            <ImageSquareIcon aria-hidden="true" size={14} weight="fill" />
            Pop out
          </Button>
        </div>
      </div>
      {receiptUrl && viewerUrl ? (
        <div className="mt-3 overflow-hidden rounded-lg border bg-card">
          {isImage ? (
            <img src={receiptUrl} alt={`Receipt for ${entry.ExpenseTypeName ?? entry.ExpenseTypeCode ?? entry.ExpenseID ?? 'expense'}`} className="block h-auto w-full bg-background" />
          ) : (
            <object
              data={viewerUrl}
              type={loadedType || 'application/pdf'}
              aria-label={`Receipt PDF for ${entry.ExpenseTypeName ?? entry.ExpenseTypeCode ?? entry.ExpenseID ?? 'expense'}`}
              className="aspect-[3/4] min-h-[420px] w-full bg-background"
            >
              <p className="p-4 text-sm text-muted-foreground">
                This browser cannot display the receipt PDF.{' '}
                <a href={receiptUrl} target="_blank" rel="noreferrer" className="font-medium text-action underline-offset-4 hover:underline">Open receipt</a>
              </p>
            </object>
          )}
        </div>
      ) : (
        <div className="mt-3 flex aspect-[3/4] min-h-[250px] items-center justify-center rounded-lg border border-dashed bg-card p-6 text-center">
          <div className="max-w-[220px]">
            <p className="text-sm font-medium text-foreground">{emptyTitle}</p>
            <p className="mt-1.5 text-xs leading-5 text-muted-foreground">{emptyDetail}</p>
          </div>
        </div>
      )}
      <dl className="mt-3 grid gap-2 text-xs">
        {expense.receiptImageId?.trim() && (
          <div className="rounded-md border bg-card px-3 py-2">
            <dt className="text-[10px] text-muted-foreground">Receipt image ID</dt>
            <dd className="mt-0.5 break-all font-mono text-[11px] text-foreground">{expense.receiptImageId}</dd>
          </div>
        )}
        {expense.ereceiptImageId?.trim() && (
          <div className="rounded-md border bg-card px-3 py-2">
            <dt className="text-[10px] text-muted-foreground">E-receipt image ID</dt>
            <dd className="mt-0.5 break-all font-mono text-[11px] text-foreground">{expense.ereceiptImageId}</dd>
          </div>
        )}
        {expense.imageCertificationStatus && (
          <div className="rounded-md border bg-card px-3 py-2">
            <dt className="text-[10px] text-muted-foreground">Certification</dt>
            <dd className="mt-0.5 break-all font-mono text-[11px] text-foreground">{expense.imageCertificationStatus}</dd>
          </div>
        )}
      </dl>
    </aside>
  );
}

function EntryDetails({
  item,
  reportId,
  entityId,
  extraction,
  aiStatus,
  extracting,
  onStarted,
}: {
  item: ReportBatchExpenseResult;
  reportId: string;
  entityId: string;
  extraction: ReceiptExtractionItem | undefined;
  aiStatus: AiStatus | null;
  extracting: boolean;
  onStarted: (status: ReceiptExtractionStatus) => void;
}) {
  const [apiDetailsOpen, setApiDetailsOpen] = useState(false);
  const [attendeesOpen, setAttendeesOpen] = useState(false);
  const [exceptionsOpen, setExceptionsOpen] = useState(false);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [labelWidth, setLabelWidth] = useState(144);
  const expense = item.expense;
  const entry = expenseEntryStub(item);
  const type = expense.expenseType?.name ?? expense.expenseTypeName ?? 'Expense';
  const vendor = expense.vendor?.name ?? expense.vendor?.description ?? expense.vendorDescription ?? undefined;
  const sections = expenseV4AllSections(expense);
  const attendeeCount = item.attendees.state === 'ok' ? item.attendees.data.attendees.length : 0;
  const exceptionCount = item.exceptions.state === 'ok' ? item.exceptions.data.length : 0;
  const commentCount = item.comments.state === 'ok' ? item.comments.data.length : 0;
  const receipt = item.receipt?.state === 'ok' ? item.receipt.data : null;
  const hasReceipt = Boolean(receipt);
  const expenseId = selectedItemExpenseId(item);

  return (
    <div role="group" aria-label="Entry details" className="flex min-h-[360px] min-w-0 flex-col overflow-hidden rounded-lg border bg-card xl:min-h-0">
      <header className="border-b bg-card px-4 py-3">
        <div className="flex min-w-0 items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[10px] font-semibold text-muted-foreground">Entry detail</p>
            <h3 className="mt-1 truncate text-sm font-semibold text-foreground">{type}</h3>
            {vendor && <p className="mt-0.5 truncate text-xs text-muted-foreground">{vendor}</p>}
          </div>
          <div className="text-right">
            <p className="text-base font-semibold tabular-nums text-foreground">{fmtMoney(expense.transactionAmount) ?? '—'}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">{fmtDate(expense.transactionDate) ?? 'No date'}</p>
          </div>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-1">
          {entry.IsPersonal && (
            <Badge tone="warning">
              <UserCircleIcon aria-hidden="true" size={14} weight="fill" />
              Personal
            </Badge>
          )}
          {hasReceipt && (
            <Badge tone="muted">
              <ImageSquareIcon aria-hidden="true" size={14} weight="fill" />
              Image
            </Badge>
          )}
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-6 px-2 text-[11px]"
            onClick={() => setExceptionsOpen(true)}
            disabled={item.exceptions.state !== 'ok' || exceptionCount === 0}
            title={item.exceptions.state === 'unavailable' ? unavailableText(item.exceptions) : undefined}
          >
            <WarningCircleIcon aria-hidden="true" size={14} weight="fill" />
            {item.exceptions.state === 'unavailable' ? 'Exceptions N/A' : `Exceptions${exceptionCount ? ` (${exceptionCount})` : ''}`}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-6 gap-1 px-2 text-[11px]"
            onClick={() => setCommentsOpen(true)}
            disabled={item.comments.state !== 'ok' || commentCount === 0}
            title={item.comments.state === 'unavailable' ? unavailableText(item.comments) : undefined}
          >
            <ChatCircleDotsIcon aria-hidden="true" size={14} weight="fill" />
            {item.comments.state === 'unavailable' ? 'Comments N/A' : `Comments${commentCount ? ` (${commentCount})` : ''}`}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-6 px-2 text-[11px]"
            onClick={() => setAttendeesOpen(true)}
            disabled={item.attendees.state !== 'ok' || attendeeCount === 0}
            title={item.attendees.state === 'unavailable' ? unavailableText(item.attendees) : undefined}
          >
            {item.attendees.state === 'unavailable' ? 'Attendees N/A' : `Attendees${attendeeCount ? ` (${attendeeCount})` : ''}`}
          </Button>
          <Button type="button" size="sm" variant="outline" className="h-6 px-2 text-[11px]" onClick={() => setApiDetailsOpen(true)}>
            API details
          </Button>
        </div>
      </header>

      <ResizableDetailLayout
        label="Resize receipt preview"
        initialListPercent={64}
        minListPercent={44}
        maxListPercent={78}
        minListWidth={260}
        minDetailWidth={220}
        resizeTitle="Drag to resize the entry fields and receipt preview. Double-click to reset."
        list={(
          <div aria-label="Scrollable entry details" className="space-y-4 p-4 xl:min-h-0 xl:overflow-auto" style={detailWidthStyle(labelWidth)}>
            <FieldWidthControl value={labelWidth} onChange={setLabelWidth} />
            <ExpenseEntryFormSection
              key={`${reportId}-${entry.ExpenseID || expenseId}-${entityId}`}
              reportId={reportId}
              entry={entry}
              expense={expense}
              entityId={entityId}
            />
            {receipt && expenseId && (
              <section aria-label="AI receipt analysis" className="rounded-md border bg-card px-3 py-2.5">
                <h3 className="mb-1.5 text-[11px] font-semibold text-muted-foreground">AI receipt analysis</h3>
                <ReceiptAiSection
                  reportId={reportId}
                  expenseId={expenseId}
                  receiptFileName={receipt.fileName}
                  item={extraction}
                  aiStatus={aiStatus}
                  running={extracting}
                  onStarted={onStarted}
                  showDocument={false}
                />
              </section>
            )}
          </div>
        )}
        detail={(
          <BatchReceiptPreview
            entry={entry}
            expense={expense}
            reportId={reportId}
            receiptFileName={receipt?.fileName ?? null}
            receiptContentType={receipt?.contentType || 'application/pdf'}
            receiptState={item.receipt?.state}
          />
        )}
      />

      <Modal
        open={apiDetailsOpen}
        onClose={() => setApiDetailsOpen(false)}
        title="Entry API details"
        description={type}
        width="max-w-4xl"
        className="flex max-h-[calc(100vh-2rem)] flex-col"
        bodyClassName="min-h-0 overflow-auto"
        footer={<Button type="button" size="sm" onClick={() => setApiDetailsOpen(false)}>Close</Button>}
      >
        <div className="space-y-3">
          {sections.length === 0 ? (
            <p className="text-sm text-muted-foreground">No Expenses v4 fields were returned for this entry.</p>
          ) : sections.map((section, sectionIndex) => (
            <DetailSection key={section.title} title={section.title} badge={String(section.fields.length)} defaultOpen={sectionIndex === 0}>
              <dl className="grid gap-1.5">{section.fields.map((field) => <Field key={field.label} {...field} />)}</dl>
            </DetailSection>
          ))}
        </div>
      </Modal>

      <Modal
        open={attendeesOpen}
        onClose={() => setAttendeesOpen(false)}
        title="Expense attendees"
        description={`${type}${expenseId ? ` · ${expenseId}` : ''}`}
        width="max-w-3xl"
        footer={<Button type="button" size="sm" onClick={() => setAttendeesOpen(false)}>Close</Button>}
      >
        <SectionBody section={item.attendees} empty={attendeeCount === 0}>
          {(data) => <AttendeesList attendees={data.attendees} noShow={data.noShowAttendeeCount} />}
        </SectionBody>
      </Modal>

      <Modal
        open={exceptionsOpen}
        onClose={() => setExceptionsOpen(false)}
        title="Expense exceptions"
        description={`${type}${expenseId ? ` · ${expenseId}` : ''}`}
        width="max-w-3xl"
        footer={<Button type="button" size="sm" onClick={() => setExceptionsOpen(false)}>Close</Button>}
      >
        <SectionBody section={item.exceptions} empty={exceptionCount === 0}>
          {(data) => <ExceptionsList items={data} />}
        </SectionBody>
      </Modal>

      <Modal
        open={commentsOpen}
        onClose={() => setCommentsOpen(false)}
        title="Expense comments"
        description={`${type}${expenseId ? ` · ${expenseId}` : ''}`}
        width="max-w-3xl"
        footer={<Button type="button" size="sm" onClick={() => setCommentsOpen(false)}>Close</Button>}
      >
        <SectionBody section={item.comments} empty={commentCount === 0}>
          {(data) => <CommentsList items={data} />}
        </SectionBody>
      </Modal>
    </div>
  );
}

/**
 * Same journey as Expense Reports' entries workspace: a report chrome, then a
 * Date / Expense type / Amount list beside the selected entry's form and receipt.
 */
function EntriesWorkspace({
  result,
  entityId,
  extraction,
  aiStatus,
  extracting,
  jobRunning,
  extractError,
  onExtractAll,
  onStarted,
  onBack,
  onViewComments,
  onViewExceptions,
}: {
  result: ReportBatchResult;
  entityId: string;
  extraction: ReceiptExtractionStatus | null;
  aiStatus: AiStatus | null;
  extracting: boolean;
  jobRunning: boolean;
  extractError: string | null;
  onExtractAll: () => void;
  onStarted: (status: ReceiptExtractionStatus) => void;
  onBack: () => void;
  onViewComments: () => void;
  onViewExceptions: () => void;
}) {
  const rows = result.expenses;
  const report = result.headerV3;
  const reportName = report?.Name ?? result.reportId;
  const [selectedId, setSelectedId] = useState<string | null>(() => (rows[0] ? selectedItemExpenseId(rows[0]) ?? null : null));
  const entryColumns = useColumnWidths(ENTRY_COLUMN_WIDTHS);
  const entryListScrollRef = useRef<HTMLDivElement>(null);
  const [entryListScroll, setEntryListScroll] = useState({ offset: 0, max: 0 });
  const selected = rows.find((item) => selectedItemExpenseId(item) === selectedId) ?? null;
  const reportExceptionCount = result.reportExceptions.state === 'ok' ? result.reportExceptions.data.length : 0;
  const reportCommentCount = result.reportComments.state === 'ok' ? result.reportComments.data.length : 0;
  const processed = extraction
    ? Object.values(extraction.items).filter((row) => row.state === 'ok' || row.state === 'failed' || row.state === 'skipped').length
    : 0;

  const updateEntryListScroll = useCallback(() => {
    const element = entryListScrollRef.current;
    if (!element) return;
    const max = Math.max(0, element.scrollWidth - element.clientWidth);
    const offset = Math.min(element.scrollLeft, max);
    setEntryListScroll((current) => (current.offset === offset && current.max === max ? current : { offset, max }));
  }, []);

  const syncEntryListLayout = useCallback(() => {
    const element = entryListScrollRef.current;
    if (!element) return;
    if (element.clientWidth > 0) entryColumns.setWidths(fitEntryColumnsToListWidth(element.clientWidth));
    updateEntryListScroll();
  }, [entryColumns.setWidths, updateEntryListScroll]);

  useEffect(() => {
    const element = entryListScrollRef.current;
    if (!element) return;
    syncEntryListLayout();
    element.addEventListener('scroll', updateEntryListScroll, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(syncEntryListLayout);
    observer?.observe(element);
    window.addEventListener('resize', syncEntryListLayout);
    return () => {
      element.removeEventListener('scroll', updateEntryListScroll);
      observer?.disconnect();
      window.removeEventListener('resize', syncEntryListLayout);
    };
  }, [rows.length, syncEntryListLayout, updateEntryListScroll]);

  useEffect(() => {
    updateEntryListScroll();
  }, [entryColumns.totalWidth, updateEntryListScroll]);

  return (
    <section aria-label={`Expense entries for ${reportName}`} className="space-y-3">
      <div className="overflow-hidden rounded-lg border bg-card">
        <div className="flex flex-wrap items-center gap-3 px-4 py-3">
          <Button type="button" size="sm" variant="outline" onClick={onBack} className="shrink-0">
            Back to report
          </Button>
          <div className="min-w-0 flex-1 border-l pl-3">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h2 className="truncate text-base font-semibold text-foreground">{reportName}</h2>
              <span className="font-mono text-[10px] text-muted-foreground">{result.reportId}</span>
              {report?.ApprovalStatusName && <Badge tone={report.ApprovalStatusCode === 'A_APPR' ? 'success' : 'primary'}>{report.ApprovalStatusName}</Badge>}
              {report?.PaymentStatusName && <Badge tone={report.PaymentStatusCode === 'P_PAID' ? 'success' : 'muted'}>{report.PaymentStatusName}</Badge>}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {report?.OwnerName ?? result.ownerLoginId ?? 'Unknown owner'} · {rows.length} {rows.length === 1 ? 'entry' : 'entries'}
            </p>
          </div>
          <p className="shrink-0 text-xl font-semibold tabular-nums text-foreground">{fmtAmount(report?.Total, report?.CurrencyCode) ?? '—'}</p>
        </div>
        <nav aria-label="Report actions" className="flex flex-wrap items-center gap-1.5 border-t bg-muted/20 px-4 py-2">
          <Button type="button" size="sm" variant="ghost" onClick={onBack} className="h-7 px-2.5 text-[11px]">Report header</Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={onViewComments}
            disabled={result.reportComments.state !== 'ok' || reportCommentCount === 0}
            title={result.reportComments.state === 'unavailable' ? unavailableText(result.reportComments) : undefined}
            className="h-7 px-2.5 text-[11px]"
          >
            {result.reportComments.state === 'unavailable' ? 'Comments N/A' : `Comments${reportCommentCount ? ` (${reportCommentCount})` : ''}`}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={onViewExceptions}
            disabled={result.reportExceptions.state !== 'ok' || reportExceptionCount === 0}
            title={result.reportExceptions.state === 'unavailable' ? unavailableText(result.reportExceptions) : undefined}
            className="h-7 px-2.5 text-[11px]"
          >
            {result.reportExceptions.state === 'unavailable' ? 'Exceptions N/A' : `Exceptions${reportExceptionCount ? ` (${reportExceptionCount})` : ''}`}
          </Button>
          {aiStatus?.configured && aiStatus.imageModel && rows.some((item) => item.receipt?.state === 'ok') && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="ml-auto h-7 px-2.5 text-[11px]"
              loading={extracting}
              disabled={jobRunning}
              onClick={onExtractAll}
            >
              Extract all receipts with AI
            </Button>
          )}
          {jobRunning && extraction && (
            <span className="text-[11px] text-muted-foreground" role="status">{processed} of {extraction.expenseIds.length} processed…</span>
          )}
        </nav>
        {extractError && (
          <p className="border-t border-destructive/30 bg-destructive/5 px-4 py-2 text-[11px] text-destructive" role="alert">{extractError}</p>
        )}
      </div>

      <div className="flex min-h-[360px] flex-col xl:h-[calc(100vh-20rem)]">
        <ResizableDetailLayout
          label="Resize entry list and details"
          initialListPercent={36}
          list={(
            <section aria-label="Entry list" className="flex min-h-[360px] min-w-0 flex-col overflow-hidden rounded-lg border bg-card xl:min-h-0">
              <header className="flex min-h-11 items-center justify-between border-b bg-muted/40 px-4 py-2">
                <h2 className="text-sm font-semibold text-foreground">Entries</h2>
                <span className="text-xs text-muted-foreground">{rows.length}</span>
              </header>
              {rows.length === 0 ? (
                <p className="flex flex-1 items-center justify-center px-4 py-8 text-center text-sm text-muted-foreground">No entries recorded for this report.</p>
              ) : (
                <>
                  <div ref={entryListScrollRef} aria-label="Scrollable entry list" className="entry-list-scroll min-h-0 flex-1 overflow-x-scroll overflow-y-auto">
                    <table className="table-fixed text-sm" aria-label={`Entries for ${reportName}`} style={{ width: entryColumns.totalWidth, minWidth: '100%' }}>
                      <colgroup>
                        {entryColumns.widths.map((width, index) => <col key={ENTRY_COLUMNS[index]} style={{ width }} />)}
                      </colgroup>
                      <thead className="sticky top-0 z-10">
                        <tr className="border-b bg-muted text-left text-[11px] font-medium text-muted-foreground">
                          {ENTRY_COLUMNS.map((label, index) => (
                            <th key={label} scope="col" className={`relative px-3 py-2 ${label === 'Amount' ? 'text-right' : ''}`}>
                              {label}
                              <ColumnResizeHandle
                                label={label}
                                width={entryColumns.widths[index]}
                                minWidth={96}
                                onChange={(width) => entryColumns.setWidth(index, width)}
                                onReset={() => entryColumns.resetWidth(index)}
                              />
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((item) => {
                          const id = selectedItemExpenseId(item) ?? '';
                          const entry = expenseEntryStub(item);
                          const isSelected = id === selectedId;
                          const typeLabel = entry.ExpenseTypeName ?? entry.ExpenseTypeCode ?? (id || 'Expense');
                          const selectEntry = () => setSelectedId(id);
                          const attendeeCount = item.attendees.state === 'ok' ? item.attendees.data.attendees.length : (item.expense.attendeeCount ?? 0);
                          const hasAttendees = attendeeCount > 0 || Boolean(entry.HasAttendees);
                          const hasSignals = entry.IsPersonal || entry.HasExceptions || entry.HasComments || entry.HasImage || hasAttendees;
                          return (
                            <tr
                              key={id || typeLabel}
                              aria-selected={isSelected}
                              className={`border-b last:border-0 hover:bg-accent/40 ${isSelected ? 'bg-blue-50/80 dark:bg-blue-950/35' : ''}`}
                            >
                              <td className={`border-l-2 px-3 py-2.5 text-xs tabular-nums text-muted-foreground ${isSelected ? 'border-l-primary' : 'border-l-transparent'}`}>
                                <div className="flex min-w-0 flex-col items-start gap-1">
                                  <button type="button" aria-label={`View entry ${typeLabel} details from date`} onClick={selectEntry} className="shrink-0 whitespace-nowrap rounded-sm text-left transition-colors hover:text-action focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                                    {fmtDate(entry.TransactionDate) ?? '—'}
                                  </button>
                                  {hasSignals && (
                                    <span className="flex shrink-0 flex-nowrap items-center gap-0.5">
                                      {entry.IsPersonal && <EntrySignal label="Personal"><UserCircleIcon aria-hidden="true" size={14} weight="fill" /></EntrySignal>}
                                      {entry.HasExceptions && <EntrySignal label="Exception"><WarningCircleIcon aria-hidden="true" size={14} weight="fill" /></EntrySignal>}
                                      {entry.HasComments && <EntrySignal label="Comments"><ChatCircleDotsIcon aria-hidden="true" size={14} weight="fill" /></EntrySignal>}
                                      {entry.HasImage && <EntrySignal label="Receipt image"><ImageSquareIcon aria-hidden="true" size={14} weight="fill" /></EntrySignal>}
                                      {hasAttendees && (
                                        <EntrySignal label={attendeeCount === 1 ? '1 attendee' : attendeeCount > 1 ? `${attendeeCount} attendees` : 'Attendees'}>
                                          <UsersIcon aria-hidden="true" size={14} weight="fill" />
                                        </EntrySignal>
                                      )}
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="px-3 py-2.5 text-xs">
                                <div className="flex min-w-0 flex-col items-start gap-0.5">
                                  <button type="button" aria-label={`View entry ${typeLabel} details from type`} onClick={selectEntry} className="max-w-full truncate rounded-sm text-left font-medium text-foreground transition-colors hover:text-action focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                                    {typeLabel}
                                  </button>
                                  <button type="button" aria-label={`View entry ${typeLabel} details from vendor`} onClick={selectEntry} className="max-w-full truncate rounded-sm text-left text-muted-foreground transition-colors hover:text-action focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                                    {entry.VendorDescription ?? entry.VendorListItemName ?? '—'}
                                  </button>
                                </div>
                              </td>
                              <td className="px-3 py-2.5 text-right text-xs font-medium tabular-nums text-foreground">
                                <div className="flex min-w-0 flex-col items-end gap-0.5">
                                  <button type="button" aria-label={`View entry ${typeLabel} details from amount`} onClick={selectEntry} className="max-w-full truncate rounded-sm text-right transition-colors hover:text-action focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                                    {fmtAmount(entry.TransactionAmount, entry.TransactionCurrencyCode)}
                                  </button>
                                  <span className="max-w-full truncate text-muted-foreground">{entry.PaymentTypeName ?? '—'}</span>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  {entryListScroll.max > 0 && (
                    <div className="flex h-8 shrink-0 items-center border-t bg-muted/20 px-3">
                      <input
                        type="range"
                        min={0}
                        max={entryListScroll.max}
                        value={entryListScroll.offset}
                        onChange={(event) => {
                          const offset = Number(event.currentTarget.value);
                          if (entryListScrollRef.current) entryListScrollRef.current.scrollLeft = offset;
                          setEntryListScroll((current) => ({ ...current, offset }));
                        }}
                        aria-label="Scroll entry columns horizontally"
                        className="h-1.5 w-full cursor-ew-resize accent-primary"
                      />
                    </div>
                  )}
                </>
              )}
            </section>
          )}
          detail={selected ? (
            <EntryDetails
              item={selected}
              reportId={result.reportId}
              entityId={entityId}
              extraction={selectedItemExpenseId(selected) ? extraction?.items[selectedItemExpenseId(selected)!] : undefined}
              aiStatus={aiStatus}
              extracting={jobRunning}
              onStarted={onStarted}
            />
          ) : (
            <div role="group" aria-label="Entry details" className="flex min-h-0 items-center justify-center rounded-lg border border-dashed bg-card px-4 py-8 text-center shadow-sm">
              <p className="max-w-xs text-sm text-muted-foreground">Select an entry to see all of its populated fields.</p>
            </div>
          )}
        />
      </div>
    </section>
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

function ResultContent({
  result,
  entriesOpen,
  onViewEntries,
  onBackFromEntries,
}: {
  result: ReportBatchResult;
  entriesOpen: boolean;
  onViewEntries: () => void;
  onBackFromEntries: () => void;
}) {
  const entityId = getActiveEntityId();
  const [rawOpen, setRawOpen] = useState(false);
  const [apiDetailsOpen, setApiDetailsOpen] = useState(false);
  const [exceptionsOpen, setExceptionsOpen] = useState(false);
  const [commentsOpen, setCommentsOpen] = useState(false);
  // One extraction job per report; its progress is shared by every entry row and
  // by the "Extract all" action in the entries workspace header.
  const [extraction, setExtraction] = useState<ReceiptExtractionStatus | null>(null);
  const [aiStatus, setAiStatus] = useState<AiStatus | null>(null);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [extracting, setExtracting] = useState(false);

  useEffect(() => {
    let current = true;
    getAiStatus().then((value) => { if (current) setAiStatus(value); }).catch(() => { if (current) setAiStatus({ configured: false }); });
    getReceiptExtraction(result.reportId).then((value) => { if (current) setExtraction(value); }).catch(() => { /* nothing stored yet */ });
    return () => { current = false; };
  }, [result.reportId]);

  // Poll while the job runs so each entry fills in as its receipt is read.
  const jobRunning = extraction?.running ?? false;
  useEffect(() => {
    if (!jobRunning) return;
    const timer = setInterval(() => {
      getReceiptExtraction(result.reportId).then(setExtraction).catch(() => { /* the next tick retries */ });
    }, RECEIPT_EXTRACT_POLL_MS);
    return () => clearInterval(timer);
  }, [jobRunning, result.reportId]);

  const extractAll = async () => {
    setExtracting(true);
    setExtractError(null);
    try {
      setExtraction(await startReceiptExtraction(result.reportId));
    } catch (err) {
      setExtractError(err instanceof Error ? err.message : String(err));
    } finally {
      setExtracting(false);
    }
  };
  const headerV4 = result.headerV4.state === 'ok' ? result.headerV4.data : null;
  const reportExceptionCount = result.reportExceptions.state === 'ok' ? result.reportExceptions.data.length : 0;
  const reportCommentCount = result.reportComments.state === 'ok' ? result.reportComments.data.length : 0;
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

  if (entriesOpen) {
    return (
      <div className="space-y-3">
        <EntriesWorkspace
          result={result}
          entityId={entityId}
          extraction={extraction}
          aiStatus={aiStatus}
          extracting={extracting}
          jobRunning={jobRunning}
          extractError={extractError}
          onExtractAll={() => void extractAll()}
          onStarted={setExtraction}
          onBack={onBackFromEntries}
          onViewComments={() => setCommentsOpen(true)}
          onViewExceptions={() => setExceptionsOpen(true)}
        />
        <Modal
          open={exceptionsOpen}
          onClose={() => setExceptionsOpen(false)}
          title="Report exceptions"
          description={result.headerV3?.Name ?? result.reportId}
          width="max-w-3xl"
          footer={<Button type="button" size="sm" onClick={() => setExceptionsOpen(false)}>Close</Button>}
        >
          <SectionBody section={result.reportExceptions} empty={reportExceptionCount === 0}>
            {(data) => <ExceptionsList items={data} />}
          </SectionBody>
        </Modal>
        <Modal
          open={commentsOpen}
          onClose={() => setCommentsOpen(false)}
          title="Report comments"
          description={result.headerV3?.Name ?? result.reportId}
          width="max-w-3xl"
          footer={<Button type="button" size="sm" onClick={() => setCommentsOpen(false)}>Close</Button>}
        >
          <SectionBody section={result.reportComments} empty={reportCommentCount === 0}>
            {(data) => <CommentsList items={data} />}
          </SectionBody>
        </Modal>
      </div>
    );
  }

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
        <div className="space-y-3">
          {/* Same primary surface as Expense Reports: configured form first,
              raw v3/v4 grids and related lists behind action buttons. */}
          <div role="group" aria-label="Report actions" className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" variant="outline" onClick={() => setApiDetailsOpen(true)}>API details</Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setExceptionsOpen(true)}
              disabled={result.reportExceptions.state !== 'ok' || reportExceptionCount === 0}
              title={result.reportExceptions.state === 'unavailable' ? unavailableText(result.reportExceptions) : undefined}
            >
              {result.reportExceptions.state === 'unavailable'
                ? 'Exceptions N/A'
                : `Exceptions${reportExceptionCount ? ` (${reportExceptionCount})` : ''}`}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setCommentsOpen(true)}
              disabled={result.reportComments.state !== 'ok' || reportCommentCount === 0}
              title={result.reportComments.state === 'unavailable' ? unavailableText(result.reportComments) : undefined}
            >
              {result.reportComments.state === 'unavailable'
                ? 'Comments N/A'
                : `Comments${reportCommentCount ? ` (${reportCommentCount})` : ''}`}
            </Button>
            <Button type="button" size="sm" onClick={onViewEntries}>
              View entries ({result.expenses.length})
            </Button>
          </div>
          {result.headerV4.state === 'unavailable' && (
            <p className="rounded-md border border-warning/30 bg-warning/5 px-3 py-2 text-xs text-warning" role="status">
              Reports v4 enrichment unavailable. The form still shows Reports v3 values; open API details for the raw fields.
            </p>
          )}
          <ReportHeaderFormSection
            key={`${result.headerV3.ID}-form`}
            report={result.headerV3}
            reportV4={headerV4}
            entityId={entityId}
          />
          <Modal
            open={apiDetailsOpen}
            onClose={() => setApiDetailsOpen(false)}
            title="Report API details"
            description={result.headerV3.Name ?? result.reportId}
            width="max-w-4xl"
            className="flex max-h-[calc(100vh-2rem)] flex-col"
            bodyClassName="min-h-0 overflow-auto"
            footer={<Button type="button" size="sm" onClick={() => setApiDetailsOpen(false)}>Close</Button>}
          >
            <ReportHeaderApiDetails report={result.headerV3} headerV4={headerV4} headerV4Section={result.headerV4} />
          </Modal>
          <Modal
            open={exceptionsOpen}
            onClose={() => setExceptionsOpen(false)}
            title="Report exceptions"
            description={result.headerV3.Name ?? result.reportId}
            width="max-w-3xl"
            footer={<Button type="button" size="sm" onClick={() => setExceptionsOpen(false)}>Close</Button>}
          >
            <SectionBody section={result.reportExceptions} empty={reportExceptionCount === 0}>
              {(data) => <ExceptionsList items={data} />}
            </SectionBody>
          </Modal>
          <Modal
            open={commentsOpen}
            onClose={() => setCommentsOpen(false)}
            title="Report comments"
            description={result.headerV3.Name ?? result.reportId}
            width="max-w-3xl"
            footer={<Button type="button" size="sm" onClick={() => setCommentsOpen(false)}>Close</Button>}
          >
            <SectionBody section={result.reportComments} empty={reportCommentCount === 0}>
              {(data) => <CommentsList items={data} />}
            </SectionBody>
          </Modal>
        </div>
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

export function ReportBatchDetail({
  runId,
  row,
  entriesOpen = false,
  onViewEntries,
  onBackFromEntries,
}: {
  runId: string | null;
  row: ReportBatchRow | null;
  /** When true, render the full entries workspace (parent hides the batch list). */
  entriesOpen?: boolean;
  onViewEntries?: () => void;
  onBackFromEntries?: () => void;
}) {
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
    body = (
      <ResultContent
        key={key}
        result={state.result}
        entriesOpen={entriesOpen}
        onViewEntries={() => onViewEntries?.()}
        onBackFromEntries={() => onBackFromEntries?.()}
      />
    );
  } else {
    body = <LoadingRows label="Loading report result" rows={4} />;
  }

  // Full-screen entries replace the batch list+detail split; skip the compact
  // report header band because EntriesWorkspace already carries that chrome.
  if (entriesOpen) {
    return (
      <section aria-label="Report batch detail" className="flex h-full min-h-0 flex-col">
        <div className="min-h-0 flex-1 overflow-auto">{body}</div>
      </section>
    );
  }

  return (
    <section aria-label="Report batch detail" className="flex h-full min-h-0 flex-col overflow-hidden rounded-lg border bg-card">
      {/* Same header shape as the Expense Reports result detail: name and ID,
          then the amount with its statuses, so the two views read alike. */}
      <header className="shrink-0 border-b px-3 py-2.5">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <h2 className="min-w-0 text-sm font-semibold [overflow-wrap:anywhere]">{row ? row.reportName || 'Unnamed report' : 'No report selected'}</h2>
          {row && <p className="break-all font-mono text-[10px] text-muted-foreground">{row.reportId}</p>}
        </div>
        {row && (
          <div className="mt-1 flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
            {row.total !== undefined && (
              <span className="text-lg font-semibold leading-tight tabular-nums">{fmtAmount(row.total, row.currencyCode) ?? '—'}</span>
            )}
            {row.ownerLoginId && <span className="break-all font-mono text-[11px] text-muted-foreground">{row.ownerLoginId}</span>}
            <span className="ml-auto flex flex-wrap gap-1.5">
              {row.approvalStatus && <Badge tone="primary" dot>{row.approvalStatus}</Badge>}
              {row.paymentStatus && <Badge tone={/paid/i.test(row.paymentStatus) ? 'success' : 'muted'} dot>{row.paymentStatus}</Badge>}
              {row.submitDate && <span className="text-[11px] text-muted-foreground">Submitted {fmtDate(row.submitDate)}</span>}
            </span>
          </div>
        )}
      </header>
      <div className="min-h-0 flex-1 overflow-auto p-3">{body}</div>
    </section>
  );
}
