import { CSSProperties, FormEvent, ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ChatCircleDotsIcon, ImageSquareIcon, ReceiptIcon, UserCircleIcon, UsersIcon, CaretRightIcon, ArrowSquareOutIcon, WarningIcon, WarningCircleIcon } from './ui/icons';
import { fetchAllReports, fetchExpenseAttendeesV4, fetchExpenseCommentsV4, fetchExpenseEntryReceipt, fetchExpenseExceptionsV4, fetchExpenseReportImage, fetchReportById, fetchReportCommentsV4, fetchReportEntries, fetchReportExceptionsV4, fetchReportExpensesV4, fetchReportRequestAssociations, fetchReportV4, fetchTravelRequestCustomFieldDetail, fetchTravelRequestExpectedExpenseV4, fetchTravelRequestV4, resolveIdentityUserIdV4, resolveReportOwnerLoginId, searchReports } from '../api/reportsApi';
import { getUserProfile } from '../api/identityApi';
import { expenseReceiptReferences, fetchSpendDocumentReceipt } from '../api/spendDocumentsApi';
import { getActiveEntityId } from '../entities/entityStore';
import { loadReportsViewSession, saveReportsViewSession } from './reportsSessionCache';
import { openUserProfile, takeReportSearch } from '../state/viewNavigation';
import { WorkspaceVisible } from '../state/workspaceVisibility';
import { EMPTY_REFERENCES, ensureLocationsLoaded, getReportReferences, loadReportReferences } from './reportsReferences';
import type { ReportReferences } from './reportsReferences';
import { entryV3RawFields } from './entryV3Fields';
import { reportV3RemainingFields } from './reportV3Fields';
import { travelRequestAllFields, travelRequestCustomFields, travelRequestExpenseReferences, travelRequestSummary } from './travelRequestFields';
import type { TravelRequestCustomDisplayField } from './travelRequestFields';
import type { EntriesResult, ExpenseAttendeeV4, ExpenseEntry, ExpenseReport, ExpenseReportV4, ExpenseV4, ReportCommentV4, ReportExceptionV4, ReportQuery, ReportSearchResult, TravelRequestExpectedExpenseV4, TravelRequestV4 } from '../types';
import { reportV4OnlySections } from './reportV4Fields';
import { expenseV4OnlySections } from './expenseV4Fields';
import { ReceiptAnalysisPanel } from './ReceiptAnalysisPanel';
import { useResolvedUserReferences } from './UserReferenceDetails';
import countriesData from '../data/countries.json';
import subdivisionsData from '../data/subdivisions.json';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { EmptyPanel } from './ui/AsyncState';
import { Input, Select } from './ui/Input';
import { Modal } from './ui/Modal';
import { ReportFormFieldsModal } from './ReportFormFieldsModal';
import { ReportHeaderFormSection } from './ReportHeaderFormSection';
import { ExpenseEntryFormSection } from './ExpenseEntryFormSection';
import { SpendDocumentReceiptsList } from './SpendDocumentReceipts';
import type { SpendDocumentReceiptResult } from './SpendDocumentReceipts';
import { ColumnResizeHandle, ResizableDetailLayout, useColumnWidths } from './ui/Resizable';

type ReportSortKey = 'name' | 'owner' | 'approval' | 'payment' | 'total' | 'submitted' | 'created';
type SortDirection = 'asc' | 'desc';
const DEFAULT_REPORT_SORT: { key: ReportSortKey; direction: SortDirection } = { key: 'created', direction: 'desc' };

const ENTRY_COLUMNS = ['Date', 'Expense type', 'Amount'] as const;
const ENTRY_COLUMN_WIDTHS = [144, 320, 184] as const;
const ENTRY_COLUMN_MIN_WIDTHS = [128, 240, 160] as const;

/** Uses the full list pane while reserving readable widths for dates and amounts. */
export function fitEntryColumnsToListWidth(listWidth: number): number[] {
  const minTotalWidth = ENTRY_COLUMN_MIN_WIDTHS.reduce((sum, width) => sum + width, 0);
  const availableWidth = Math.max(Math.round(listWidth), minTotalWidth);
  const dateWidth = Math.min(176, Math.max(ENTRY_COLUMN_MIN_WIDTHS[0], Math.round(availableWidth * 0.22)));
  const amountWidth = Math.min(240, Math.max(ENTRY_COLUMN_MIN_WIDTHS[2], Math.round(availableWidth * 0.284)));
  return [dateWidth, Math.max(ENTRY_COLUMN_MIN_WIDTHS[1], availableWidth - dateWidth - amountWidth), amountWidth];
}

interface CountryOption {
  code: string;
  name: string;
}

interface SubdivisionOption {
  code: string;
  name: string;
}

const countries = countriesData as CountryOption[];
// The generated data file is ordered by name; the advanced-search country
// select sorts by the two-letter code so it reads like Concur's own code lists.
const countriesByCode = [...countries].sort((a, b) => a.code.localeCompare(b.code));
const subdivisions = subdivisionsData as Record<string, SubdivisionOption[]>;
const countryNameByCode = new Map(countries.map((c) => [c.code, c.name]));

const CUSTOM_FIELD_TYPE_CODES: Record<string, string> = {
  amount: 'A',
  boolean: 'B',
  connectedlist: 'C',
  date: 'D',
  integer: 'I',
  list: 'L',
  number: 'N',
  text: 'T',
};

/** Compact display code for Concur custom field types. Unknown values remain visible. */
export function customFieldTypeCode(type?: string): string | undefined {
  const value = type?.trim();
  if (!value) return undefined;
  if (value.length === 1) return value.toUpperCase();
  return CUSTOM_FIELD_TYPE_CODES[value.toLowerCase().replace(/[\s_-]/g, '')] ?? value;
}

/** Concur Expense standard approval status codes (Reports v3 docs). */
const APPROVAL_STATUSES: [string, string][] = [
  ['A_NOTF', 'Not submitted'],
  ['A_FILE', 'Submitted'],
  ['A_PEND', 'Pending manager approval'],
  ['A_ACCO', 'Pending reviews'],
  ['A_APPR', 'Approved'],
  ['A_EXTV', 'Pending external validation'],
  ['A_PBDG', 'Pending budget approval'],
  ['A_PECO', 'Pending cost object approval'],
  ['A_PVAL', 'Pending prepayment validation'],
  ['A_RESU', 'Needs resubmission'],
  ['A_RHLD', 'Pending receipt images'],
  ['A_TEXP', 'Expired in approval queue'],
  ['A_AAFH', 'Anomaly and fraud check'],
];

/** Concur Expense standard payment status codes (Reports v3 docs). */
const PAYMENT_STATUSES: [string, string][] = [
  ['P_NOTP', 'Not paid'],
  ['P_PROC', 'Processing payment'],
  ['P_PAID', 'Sent for payment'],
  ['P_PAYC', 'Payment confirmed'],
  ['P_HOLD', 'On hold'],
];

/**
 * Expense Reports view — searches report headers live via Reports v3. The
 * default row takes a login ID and/or a report ID. A report ID with a login ID
 * goes straight to GET /reports/{id}?user=<loginId>. A report ID alone first
 * resolves the owner via Report v2, autofills Login ID, then uses the same
 * Reports v3 path. Approval/payment status, country, and date ranges live in
 * an Advance search dialog. The selected report's header details show in a
 * side panel, and the report's expense entries (Entries v3) open in a dialog
 * where any entry can be expanded to its full field list.
 */
export function ReportsView() {
  const visible = useContext(WorkspaceVisible);
  // Search parameters and fetched results are cached per entity in
  // sessionStorage so switching pages does not lose them.
  const [entityId] = useState(() => getActiveEntityId());
  const [cached] = useState(() => loadReportsViewSession(entityId));

  const [loginId, setLoginId] = useState(cached?.loginId ?? '');
  const [reportId, setReportId] = useState(cached?.reportId ?? '');
  const [reportIdError, setReportIdError] = useState<string | null>(null);
  const [approvalStatus, setApprovalStatus] = useState(cached?.advanced.approvalStatusCode ?? '');
  const [approverLoginId, setApproverLoginId] = useState(cached?.advanced.approverLoginId ?? '');
  const [paymentStatus, setPaymentStatus] = useState(cached?.advanced.paymentStatusCode ?? '');
  const [country, setCountry] = useState(cached?.advanced.countryCode ?? '');
  const [createdFrom, setCreatedFrom] = useState(cached?.advanced.createdAfter ?? '');
  const [createdTo, setCreatedTo] = useState(cached?.advanced.createdBefore ?? '');
  const [submittedFrom, setSubmittedFrom] = useState(cached?.advanced.submittedAfter ?? '');
  const [submittedTo, setSubmittedTo] = useState(cached?.advanced.submittedBefore ?? '');
  const [paidFrom, setPaidFrom] = useState(cached?.advanced.paidAfter ?? '');
  const [paidTo, setPaidTo] = useState(cached?.advanced.paidBefore ?? '');
  const [expenseTypeCode, setExpenseTypeCode] = useState(cached?.advanced.expenseTypeCode ?? '');
  const [attendeeTypeCode, setAttendeeTypeCode] = useState(cached?.advanced.attendeeTypeCode ?? '');
  const [hasImages, setHasImages] = useState<boolean | undefined>(cached?.advanced.hasImages);
  const [hasAttendees, setHasAttendees] = useState<boolean | undefined>(cached?.advanced.hasAttendees);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const [searching, setSearching] = useState(false);
  const [loadingAll, setLoadingAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ReportSearchResult | null>(cached?.result ?? null);
  const [lastQuery, setLastQuery] = useState<ReportQuery | null>(cached?.lastQuery ?? null);
  const [selectedId, setSelectedId] = useState<string | null>(cached?.selectedId ?? null);
  const [reportSort, setReportSort] = useState(DEFAULT_REPORT_SORT);

  const [entries, setEntries] = useState<{ reportId: string; result: EntriesResult } | null>(cached?.entries ?? null);
  const [entriesLoading, setEntriesLoading] = useState(false);
  const [entriesError, setEntriesError] = useState<string | null>(null);
  const [entriesOpen, setEntriesOpen] = useState(cached?.entriesOpen ?? false);
  const [reportV4, setReportV4] = useState<{ reportId: string; userId: string; report: ExpenseReportV4 } | null>(null);
  const [reportV4Loading, setReportV4Loading] = useState(false);
  const [reportV4Error, setReportV4Error] = useState<string | null>(null);
  const [reportExceptions, setReportExceptions] = useState<{ reportId: string; items: ReportExceptionV4[] } | null>(null);
  const [reportExceptionsLoading, setReportExceptionsLoading] = useState(false);
  const [reportExceptionsError, setReportExceptionsError] = useState<string | null>(null);
  const [reportExceptionsOpen, setReportExceptionsOpen] = useState(false);
  const [reportHeaderOpen, setReportHeaderOpen] = useState(false);
  const [apiDetailsOpen, setApiDetailsOpen] = useState(false);
  const [apiDetailsReturnToHeader, setApiDetailsReturnToHeader] = useState(false);
  const [reportImageTarget, setReportImageTarget] = useState<ExpenseReport | null>(null);
  const [reportImageUrl, setReportImageUrl] = useState<string | null>(null);
  const [reportImageContentType, setReportImageContentType] = useState('application/pdf');
  const [reportImageLoading, setReportImageLoading] = useState(false);
  const [reportImageError, setReportImageError] = useState<string | null>(null);
  const [reportComments, setReportComments] = useState<{
    reportId: string;
    items: ReportCommentV4[];
    loginByUserId: Record<string, string>;
  } | null>(null);
  const [reportCommentsLoading, setReportCommentsLoading] = useState(false);
  const [reportCommentsError, setReportCommentsError] = useState<string | null>(null);
  const [reportCommentsOpen, setReportCommentsOpen] = useState(false);
  const [formFieldsReport, setFormFieldsReport] = useState<ExpenseReport | null>(null);
  const [travelRequests, setTravelRequests] = useState<{
    reportId: string;
    requestIds: string[];
    items: Array<{
      requestId: string;
      request: TravelRequestV4;
      expectedExpensesLoading: boolean;
      expectedExpenses: Array<{ id: string; ordinal: number; expense: TravelRequestExpectedExpenseV4 }>;
      expenseFailures: Array<{ id: string; error: string }>;
    }>;
    failures: Array<{ requestId: string; error: string }>;
  } | null>(null);
  const [travelRequestsLoading, setTravelRequestsLoading] = useState(false);
  const [travelRequestsError, setTravelRequestsError] = useState<string | null>(null);
  const [travelRequestsOpen, setTravelRequestsOpen] = useState(false);

  const [references, setReferences] = useState<ReportReferences>(EMPTY_REFERENCES);
  const [referencesLoaded, setReferencesLoaded] = useState(false);
  /** Expense type codes from the Expense Group Configurations v3 snapshot. */
  const expenseTypeOptions = [...references.expenseTypeNameByCode].sort(([a], [b]) => a.localeCompare(b));
  /** Attendee type codes from the Expense Group Configurations v3 snapshot. */
  const attendeeTypeOptions = [...references.attendeeTypeNameByCode].sort(([a], [b]) => a.localeCompare(b));
  // A code restored from the session (or typed before this change) may no
  // longer exist in the snapshot; keep it as an option so its filter chip and
  // the active search stay intact.
  const expenseTypeMissing = referencesLoaded
    && expenseTypeCode.trim() !== ''
    && !references.expenseTypeNameByCode.has(expenseTypeCode.trim());
  const attendeeTypeMissing = referencesLoaded
    && attendeeTypeCode.trim() !== ''
    && !references.attendeeTypeNameByCode.has(attendeeTypeCode.trim());

  const searchSeq = useRef(0);
  const entriesSeq = useRef(0);
  const reportV4Seq = useRef(0);
  const reportExceptionsSeq = useRef(0);
  const reportCommentsSeq = useRef(0);
  const travelRequestsSeq = useRef(0);
  const reportImageSeq = useRef(0);
  const reportImageAbort = useRef<AbortController | null>(null);
  const reportImageObjectUrl = useRef<string | null>(null);

  // Policy / payment type / expense type / form names come from already-fetched
  // snapshots; location names from a one-time Locations crawl. Missing data is
  // ignored, and a persisted expense type code that is missing from the
  // snapshot stays selectable so the filter is never silently dropped.
  useEffect(() => {
    let cancelled = false;
    void loadReportReferences().then((refs) => {
      if (cancelled) return;
      setReferences({ ...refs });
      setReferencesLoaded(true);
    });
    void ensureLocationsLoaded().then(() => {
      if (!cancelled) setReferences({ ...getReportReferences() });
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => () => {
    reportImageAbort.current?.abort();
    if (reportImageObjectUrl.current && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(reportImageObjectUrl.current);
    }
  }, []);

  useEffect(() => {
    saveReportsViewSession(entityId, {
      loginId,
      reportId,
      advanced: {
        approvalStatusCode: approvalStatus || undefined,
        approverLoginId: approverLoginId.trim() || undefined,
        paymentStatusCode: paymentStatus || undefined,
        countryCode: country || undefined,
        createdAfter: createdFrom || undefined,
        createdBefore: createdTo || undefined,
        submittedAfter: submittedFrom || undefined,
        submittedBefore: submittedTo || undefined,
        paidAfter: paidFrom || undefined,
        paidBefore: paidTo || undefined,
        expenseTypeCode: expenseTypeCode.trim() || undefined,
        attendeeTypeCode: attendeeTypeCode.trim() || undefined,
        hasImages,
        hasAttendees,
      },
      result,
      lastQuery,
      selectedId,
      entries,
      entriesOpen,
    });
  }, [attendeeTypeCode, approvalStatus, approverLoginId, country, createdFrom, createdTo, entityId, entries, entriesOpen, expenseTypeCode,
    hasAttendees, hasImages, lastQuery, loginId,
    paidFrom, paidTo, paymentStatus, reportId, result, selectedId, submittedFrom, submittedTo]);

  const query: ReportQuery = {
    loginId: loginId.trim() || undefined,
    approverLoginId: approverLoginId.trim() || undefined,
    approvalStatusCode: approvalStatus || undefined,
    paymentStatusCode: paymentStatus || undefined,
    countryCode: country || undefined,
    createdAfter: createdFrom || undefined,
    createdBefore: createdTo || undefined,
    submittedAfter: submittedFrom || undefined,
    submittedBefore: submittedTo || undefined,
    paidAfter: paidFrom || undefined,
    paidBefore: paidTo || undefined,
    expenseTypeCode: expenseTypeCode.trim() || undefined,
    attendeeTypeCode: attendeeTypeCode.trim() || undefined,
    hasImages,
    hasAttendees,
  };
  const trimmedReportId = reportId.trim();
  const byReportId = trimmedReportId !== '';
  const hasAdvanced = approvalStatus !== '' || approverLoginId.trim() !== '' || paymentStatus !== '' || country !== ''
    || createdFrom !== '' || createdTo !== '' || submittedFrom !== '' || submittedTo !== ''
    || paidFrom !== '' || paidTo !== ''
    || expenseTypeCode.trim() !== '' || attendeeTypeCode.trim() !== ''
    || hasImages !== undefined || hasAttendees !== undefined;
  const advancedFilters = [
    approverLoginId.trim() ? {
      key: 'approver',
      label: 'Approver',
      value: approverLoginId.trim(),
      remove: () => setApproverLoginId(''),
    } : null,
    approvalStatus ? {
      key: 'approval-status',
      label: 'Approval',
      value: APPROVAL_STATUSES.find(([code]) => code === approvalStatus)?.[1] ?? approvalStatus,
      remove: () => setApprovalStatus(''),
    } : null,
    paymentStatus ? {
      key: 'payment-status',
      label: 'Payment',
      value: PAYMENT_STATUSES.find(([code]) => code === paymentStatus)?.[1] ?? paymentStatus,
      remove: () => setPaymentStatus(''),
    } : null,
    country ? {
      key: 'country',
      label: 'Country',
      value: countryLabel(country) ?? country,
      remove: () => setCountry(''),
    } : null,
    createdFrom ? { key: 'created-from', label: 'Created from', value: createdFrom, remove: () => setCreatedFrom('') } : null,
    createdTo ? { key: 'created-to', label: 'Created to', value: createdTo, remove: () => setCreatedTo('') } : null,
    submittedFrom ? { key: 'submitted-from', label: 'Submitted from', value: submittedFrom, remove: () => setSubmittedFrom('') } : null,
    submittedTo ? { key: 'submitted-to', label: 'Submitted to', value: submittedTo, remove: () => setSubmittedTo('') } : null,
    paidFrom ? { key: 'paid-from', label: 'Paid from', value: paidFrom, remove: () => setPaidFrom('') } : null,
    paidTo ? { key: 'paid-to', label: 'Paid to', value: paidTo, remove: () => setPaidTo('') } : null,
    expenseTypeCode.trim() ? {
      key: 'expense-type',
      label: 'Expense type',
      value: references.expenseTypeNameByCode.get(expenseTypeCode.trim())
        ? `${expenseTypeCode.trim()} — ${references.expenseTypeNameByCode.get(expenseTypeCode.trim())}`
        : expenseTypeCode.trim(),
      remove: () => setExpenseTypeCode(''),
    } : null,
    attendeeTypeCode.trim() ? {
      key: 'attendee-type',
      label: 'Attendee type',
      value: references.attendeeTypeNameByCode.get(attendeeTypeCode.trim())
        ? `${attendeeTypeCode.trim()} — ${references.attendeeTypeNameByCode.get(attendeeTypeCode.trim())}`
        : attendeeTypeCode.trim(),
      remove: () => setAttendeeTypeCode(''),
    } : null,
    hasImages !== undefined ? {
      key: 'has-images',
      label: 'Has images',
      value: hasImages ? 'Yes' : 'No',
      remove: () => setHasImages(undefined),
    } : null,
    hasAttendees !== undefined ? {
      key: 'has-attendees',
      label: 'Has attendees',
      value: hasAttendees ? 'Yes' : 'No',
      remove: () => setHasAttendees(undefined),
    } : null,
  ].filter((filter): filter is { key: string; label: string; value: string; remove: () => void } => filter !== null);
  // Report ID alone is enough — owner login is resolved via Report v2 when omitted.
  const canSearch = Object.values(query).some((v) => v !== undefined) || byReportId;
  const hasSearchState = Boolean(
    loginId || reportId || hasAdvanced || result !== null || error || reportIdError
    || selectedId || entries || entriesError,
  );

  const reports = result?.reports ?? [];
  const sortedReports = useMemo(() => {
    // Parse dates once per report so time zone offsets do not affect chronological order.
    const sortable = (result?.reports ?? []).map((report) => ({ report, value: reportSortValue(report, reportSort.key) }));
    return sortable.sort(({ value: left }, { value: right }) => {
      if (left === null && right === null) return 0;
      if (left === null) return 1;
      if (right === null) return -1;
      const comparison = typeof left === 'number' && typeof right === 'number'
        ? left - right
        : String(left).localeCompare(String(right), undefined, { sensitivity: 'base', numeric: true });
      return reportSort.direction === 'asc' ? comparison : -comparison;
    }).map(({ report }) => report);
  }, [result, reportSort]);
  const selected = reports.find((r) => r.ID === selectedId) ?? null;
  const selectedEntries = entries && entries.reportId === selected?.ID ? entries.result : null;
  const showingEntries = Boolean(entriesOpen && selected && selectedEntries);

  useEffect(() => {
    const seq = ++reportV4Seq.current;
    setReportV4(null);
    setReportV4Error(null);
    if (!selected) {
      setReportV4Loading(false);
      return;
    }
    const loginId = selected.OwnerLoginID?.trim();
    if (!loginId) {
      setReportV4Loading(false);
      setReportV4Error('Reports v4 requires the report owner login ID, but Reports v3 did not return one.');
      return;
    }
    setReportV4Loading(true);
    void fetchReportV4(selected.ID, loginId)
      .then(({ userId, report }) => {
        if (seq !== reportV4Seq.current) return;
        setReportV4({ reportId: selected.ID, userId, report });
      })
      .catch((err) => {
        if (seq !== reportV4Seq.current) return;
        setReportV4Error(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (seq === reportV4Seq.current) setReportV4Loading(false);
      });
  }, [selected?.ID, selected?.OwnerLoginID]);

  useEffect(() => {
    const seq = ++travelRequestsSeq.current;
    const invalidate = () => {
      if (travelRequestsSeq.current === seq) travelRequestsSeq.current += 1;
    };
    setTravelRequests(null);
    setTravelRequestsError(null);
    setTravelRequestsOpen(false);
    if (!selected) {
      setTravelRequestsLoading(false);
      return invalidate;
    }
    const userId = reportV4?.reportId === selected.ID ? reportV4.userId : null;
    if (!userId) {
      setTravelRequestsLoading(!reportV4Error);
      if (reportV4Error) {
        setTravelRequestsError('Unable to resolve the report owner for request associations.');
      }
      return invalidate;
    }
    setTravelRequestsLoading(true);
    void fetchReportRequestAssociations(selected.ID, userId)
      .then(async (requestIds) => {
        const settled = await Promise.allSettled(requestIds.map((requestId) => fetchTravelRequestV4(requestId)));
        if (seq !== travelRequestsSeq.current) return;
        const items: Array<{
          requestId: string;
          request: TravelRequestV4;
          expectedExpensesLoading: boolean;
          expectedExpenses: Array<{ id: string; ordinal: number; expense: TravelRequestExpectedExpenseV4 }>;
          expenseFailures: Array<{ id: string; error: string }>;
        }> = [];
        const failures: Array<{ requestId: string; error: string }> = [];
        settled.forEach((result, index) => {
          const requestId = requestIds[index];
          if (result.status === 'fulfilled') {
            items.push({
              requestId,
              request: result.value,
              expectedExpensesLoading: travelRequestExpenseReferences(result.value).length > 0,
              expectedExpenses: [],
              expenseFailures: [],
            });
          } else {
            failures.push({
              requestId,
              error: result.reason instanceof Error ? result.reason.message : String(result.reason),
            });
          }
        });
        setTravelRequests({ reportId: selected.ID, requestIds, items, failures });
        items.forEach((item) => {
          const expenseReferences = travelRequestExpenseReferences(item.request);
          if (expenseReferences.length === 0) return;
          void Promise.allSettled(
            expenseReferences.map((reference) => fetchTravelRequestExpectedExpenseV4(reference.href)),
          ).then((expenseResults) => {
            if (seq !== travelRequestsSeq.current) return;
            const expectedExpenses: Array<{
              id: string;
              ordinal: number;
              expense: TravelRequestExpectedExpenseV4;
            }> = [];
            const expenseFailures: Array<{ id: string; error: string }> = [];
            expenseResults.forEach((result, index) => {
              const id = expenseReferences[index].id;
              if (result.status === 'fulfilled') {
                expectedExpenses.push({ id, ordinal: index + 1, expense: result.value });
              } else {
                expenseFailures.push({
                  id,
                  error: result.reason instanceof Error ? result.reason.message : String(result.reason),
                });
              }
            });
            setTravelRequests((current) => {
              if (current?.reportId !== selected.ID || seq !== travelRequestsSeq.current) return current;
              return {
                ...current,
                items: current.items.map((currentItem) => currentItem.requestId === item.requestId
                  ? { ...currentItem, expectedExpensesLoading: false, expectedExpenses, expenseFailures }
                  : currentItem),
              };
            });
          });
        });
      })
      .catch((err) => {
        if (seq !== travelRequestsSeq.current) return;
        setTravelRequestsError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (seq === travelRequestsSeq.current) setTravelRequestsLoading(false);
      });
    return invalidate;
  }, [selected?.ID, reportV4?.reportId, reportV4?.userId, reportV4Error]);

  useEffect(() => {
    const seq = ++reportExceptionsSeq.current;
    setReportExceptions(null);
    setReportExceptionsError(null);
    setReportExceptionsOpen(false);
    if (!selected?.HasException) {
      setReportExceptionsLoading(false);
      return;
    }
    const userId = reportV4?.reportId === selected.ID ? reportV4.userId : null;
    if (!userId) {
      setReportExceptionsLoading(!reportV4Error);
      if (reportV4Error) setReportExceptionsError('Unable to resolve the report owner for Exceptions v4.');
      return;
    }
    setReportExceptionsLoading(true);
    void fetchReportExceptionsV4(selected.ID, userId)
      .then((items) => {
        if (seq !== reportExceptionsSeq.current) return;
        setReportExceptions({ reportId: selected.ID, items });
      })
      .catch((err) => {
        if (seq !== reportExceptionsSeq.current) return;
        setReportExceptionsError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (seq === reportExceptionsSeq.current) setReportExceptionsLoading(false);
      });
  }, [selected?.ID, selected?.HasException, reportV4?.reportId, reportV4?.userId, reportV4Error]);

  useEffect(() => {
    const seq = ++reportCommentsSeq.current;
    setReportComments(null);
    setReportCommentsError(null);
    setReportCommentsOpen(false);
    if (!selected) {
      setReportCommentsLoading(false);
      return;
    }
    setReportCommentsLoading(true);
    void fetchReportCommentsV4(selected.ID)
      .then(async (items) => {
        const userIds = [...new Set(items.flatMap((comment) => [
          comment.author?.employeeUuid?.trim(),
          comment.createdForEmployee?.employeeUuid?.trim(),
        ]).filter((id): id is string => Boolean(id)))];
        const profiles = await Promise.allSettled(userIds.map((id) => getUserProfile(id)));
        if (seq !== reportCommentsSeq.current) return;
        const loginByUserId: Record<string, string> = {};
        profiles.forEach((profile, index) => {
          if (profile.status === 'fulfilled' && profile.value.userName) {
            loginByUserId[userIds[index]] = profile.value.userName;
          }
        });
        setReportComments({ reportId: selected.ID, items, loginByUserId });
      })
      .catch((err) => {
        if (seq !== reportCommentsSeq.current) return;
        setReportCommentsError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (seq === reportCommentsSeq.current) setReportCommentsLoading(false);
      });
  }, [selected?.ID]);

  const closeReportImage = () => {
    reportImageSeq.current += 1;
    reportImageAbort.current?.abort();
    reportImageAbort.current = null;
    if (reportImageObjectUrl.current && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(reportImageObjectUrl.current);
    }
    reportImageObjectUrl.current = null;
    setReportImageTarget(null);
    setReportImageUrl(null);
    setReportImageLoading(false);
    setReportImageError(null);
  };

  const openReportImage = (report: ExpenseReport) => {
    const seq = ++reportImageSeq.current;
    reportImageAbort.current?.abort();
    if (reportImageObjectUrl.current && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(reportImageObjectUrl.current);
    }
    reportImageObjectUrl.current = null;
    const controller = new AbortController();
    reportImageAbort.current = controller;
    setReportImageTarget(report);
    setReportImageUrl(null);
    setReportImageError(null);
    setReportImageLoading(true);
    void fetchExpenseReportImage(report.ID, controller.signal)
      .then((image) => {
        if (seq !== reportImageSeq.current || controller.signal.aborted) return;
        if (typeof URL.createObjectURL !== 'function') {
          throw new Error('Report image preview is unavailable in this browser');
        }
        const objectUrl = URL.createObjectURL(image.blob);
        if (seq !== reportImageSeq.current || controller.signal.aborted) {
          if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(objectUrl);
          return;
        }
        reportImageObjectUrl.current = objectUrl;
        setReportImageContentType(image.contentType);
        setReportImageUrl(objectUrl);
      })
      .catch((err) => {
        if (seq === reportImageSeq.current && !controller.signal.aborted) {
          setReportImageError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (seq === reportImageSeq.current) {
          reportImageAbort.current = null;
          setReportImageLoading(false);
        }
      });
  };

  // Split from the form handler so a search can also be started with an
  // explicit query — the prefill from another view must run before React has
  // re-rendered the state derived `query` above.
  const runSearch = async (searchQuery: ReportQuery, searchReportId: string) => {
    const seq = ++searchSeq.current;
    setSearching(true);
    setError(null);
    setReportIdError(null);
    setSelectedId(null);
    setEntries(null);
    setEntriesError(null);
    setEntriesOpen(false);
    reportCommentsSeq.current += 1;
    setReportComments(null);
    setReportCommentsLoading(false);
    setReportCommentsError(null);
    setReportCommentsOpen(false);
    try {
      if (searchReportId !== '') {
        let ownerLogin = searchQuery.loginId;
        if (!ownerLogin) {
          // Report ID only: resolve owner via Report v2, then reuse the v3 path.
          try {
            ownerLogin = await resolveReportOwnerLoginId(searchReportId);
          } catch (err) {
            if (seq !== searchSeq.current) return;
            setReportIdError(err instanceof Error ? err.message : String(err));
            return;
          }
          if (seq !== searchSeq.current) return;
          setLoginId(ownerLogin);
        }
        const report = await fetchReportById(searchReportId, ownerLogin);
        if (seq !== searchSeq.current) return;
        setResult({ reports: [report], hasMore: false });
        setLastQuery(null);
        setSelectedId(report.ID);
      } else {
        const firstPage = await searchReports(searchQuery);
        if (seq !== searchSeq.current) return;
        setResult(firstPage);
        setLastQuery(searchQuery);
      }
    } catch (err) {
      if (seq !== searchSeq.current) return;
      setResult(null);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === searchSeq.current) setSearching(false);
    }
  };

  const search = async (event: FormEvent) => {
    event.preventDefault();
    if (!canSearch || searching) return;
    await runSearch(query, byReportId ? trimmedReportId : '');
  };

  // Arriving from a user profile: apply that user's login ID and immediately
  // search their reports. The one-shot slot is read here rather than in a
  // state initializer so StrictMode's double render cannot consume it twice.
  useEffect(() => {
    if (!visible) return;
    const request = takeReportSearch();
    if (!request) return;
    setLoginId(request.loginId);
    setReportId('');
    setReportIdError(null);
    setApprovalStatus('');
    setPaymentStatus('');
    setCountry('');
    setCreatedFrom('');
    setCreatedTo('');
    setSubmittedFrom('');
    setSubmittedTo('');
    setPaidFrom('');
    setPaidTo('');
    setExpenseTypeCode('');
    setAttendeeTypeCode('');
    setHasImages(undefined);
    setHasAttendees(undefined);
    setAdvancedOpen(false);
    void runSearch({ loginId: request.loginId }, '');
  }, [visible]);

  const loadAll = async () => {
    if (!lastQuery || loadingAll) return;
    const seq = searchSeq.current;
    setLoadingAll(true);
    setError(null);
    try {
      const all = await fetchAllReports(lastQuery);
      if (seq !== searchSeq.current) return;
      setResult(all);
    } catch (err) {
      if (seq !== searchSeq.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === searchSeq.current) setLoadingAll(false);
    }
  };

  const selectReport = (report: ExpenseReport) => {
    closeReportImage();
    setSelectedId(report.ID);
    setEntriesError(null);
    setEntriesOpen(false);
    setReportHeaderOpen(false);
    setApiDetailsOpen(false);
    setApiDetailsReturnToHeader(false);
    setReportExceptionsOpen(false);
    reportCommentsSeq.current += 1;
    setReportComments(null);
    setReportCommentsLoading(false);
    setReportCommentsError(null);
    setReportCommentsOpen(false);
    if (entries && entries.reportId !== report.ID) setEntries(null);
  };

  const openApiDetails = () => {
    setApiDetailsReturnToHeader(reportHeaderOpen);
    setReportHeaderOpen(false);
    setApiDetailsOpen(true);
  };

  const closeApiDetails = () => {
    setApiDetailsOpen(false);
    if (apiDetailsReturnToHeader) setReportHeaderOpen(true);
    setApiDetailsReturnToHeader(false);
  };

  const retrieveEntries = async (report: ExpenseReport) => {
    if (entriesLoading) return;
    const seq = ++entriesSeq.current;
    setEntriesLoading(true);
    setEntriesError(null);
    try {
      const res = await fetchReportEntries(report.ID, report.OwnerLoginID);
      if (seq !== entriesSeq.current) return;
      setEntries({ reportId: report.ID, result: res });
      setEntriesOpen(true);
    } catch (err) {
      if (seq !== entriesSeq.current) return;
      setEntries(null);
      setEntriesError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === entriesSeq.current) setEntriesLoading(false);
    }
  };

  const openReport = (report: ExpenseReport) => {
    selectReport(report);
    if (entries?.reportId === report.ID) {
      setEntriesOpen(true);
      return;
    }
    void retrieveEntries(report);
  };

  const dateRange = (
    label: string,
    from: string,
    to: string,
    setFrom: (v: string) => void,
    setTo: (v: string) => void,
  ) => (
    <div className="grid grid-cols-[88px_minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2">
      <span className="text-xs text-muted-foreground">{label}</span>
      <Input type="date" aria-label={`${label} from`} value={from} onChange={(e) => setFrom(e.target.value)} className="h-9 w-full px-2 text-xs" />
      <span className="text-xs text-muted-foreground">–</span>
      <Input type="date" aria-label={`${label} to`} value={to} onChange={(e) => setTo(e.target.value)} className="h-9 w-full px-2 text-xs" />
    </div>
  );

  // Tri-state select: '' (Any) maps to undefined so the filter is not sent.
  const triState = (
    label: string,
    value: boolean | undefined,
    setValue: (v: boolean | undefined) => void,
  ) => (
    <label className="grid gap-1">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      <Select
        aria-label={label}
        value={value === undefined ? '' : String(value)}
        onChange={(e) => setValue(e.target.value === '' ? undefined : e.target.value === 'true')}
        className="h-9"
      >
        <option value="">Any</option>
        <option value="true">Yes</option>
        <option value="false">No</option>
      </Select>
    </label>
  );

  const clearAdvanced = () => {
    setApproverLoginId('');
    setApprovalStatus('');
    setPaymentStatus('');
    setCountry('');
    setCreatedFrom('');
    setCreatedTo('');
    setSubmittedFrom('');
    setSubmittedTo('');
    setPaidFrom('');
    setPaidTo('');
    setExpenseTypeCode('');
    setAttendeeTypeCode('');
    setHasImages(undefined);
    setHasAttendees(undefined);
  };

  const clearSearch = () => {
    // Invalidate requests that may still resolve after the UI has been reset.
    searchSeq.current += 1;
    entriesSeq.current += 1;
    reportV4Seq.current += 1;
    reportExceptionsSeq.current += 1;
    reportCommentsSeq.current += 1;
    setSearching(false);
    setLoadingAll(false);
    setEntriesLoading(false);
    setLoginId('');
    setReportId('');
    clearAdvanced();
    setAdvancedOpen(false);
    setReportIdError(null);
    setError(null);
    setResult(null);
    setLastQuery(null);
    setSelectedId(null);
    setReportSort(DEFAULT_REPORT_SORT);
    setEntries(null);
    setEntriesError(null);
    setEntriesOpen(false);
    setReportV4(null);
    setReportV4Loading(false);
    setReportV4Error(null);
    setReportExceptions(null);
    setReportExceptionsLoading(false);
    setReportExceptionsError(null);
    setReportExceptionsOpen(false);
    setReportHeaderOpen(false);
    setApiDetailsOpen(false);
    setApiDetailsReturnToHeader(false);
    closeReportImage();
    setReportComments(null);
    setReportCommentsLoading(false);
    setReportCommentsError(null);
    setReportCommentsOpen(false);
  };

  return (
    <div>
      {!showingEntries && <form onSubmit={search} className="mb-3">
        <div data-testid="report-filter-row" className="flex min-w-0 flex-nowrap items-center gap-2">
          <label className="sr-only" htmlFor="report-login-id">Login ID</label>
          <div className="min-w-0 flex-1 basis-0">
            <Input
              id="report-login-id"
              aria-label="Login ID"
              value={loginId}
              onChange={(e) => { setLoginId(e.target.value); setReportIdError(null); }}
              placeholder={byReportId ? 'Login ID (optional — resolved from report)' : 'Login ID (any owner)'}
              className="h-9"
            />
          </div>

          <label className="sr-only" htmlFor="report-id">Report ID</label>
          <div className="min-w-0 flex-1 basis-0">
            <Input
              id="report-id"
              aria-label="Report ID"
              value={reportId}
              onChange={(e) => { setReportId(e.target.value); setReportIdError(null); }}
              placeholder="Report ID (exact match)"
              className="h-9"
            />
          </div>

          <Button type="submit" size="sm" loading={searching} disabled={!canSearch} className="h-9 shrink-0">
            {searching ? 'Searching…' : 'Search'}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={clearSearch}
            disabled={!hasSearchState}
            className="h-9 shrink-0"
          >
            Clear
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setAdvancedOpen(true)}
            aria-haspopup="dialog"
            className="h-9 shrink-0"
          >
            Advance search{advancedFilters.length > 0 ? ` (${advancedFilters.length})` : ''}
          </Button>
        </div>
        {advancedFilters.length > 0 && (
          <div
            aria-label="Active advance search filters"
            className="mt-2 flex min-w-0 items-center gap-2 overflow-x-auto pb-1"
          >
            <span className="shrink-0 text-[11px] font-semibold text-muted-foreground">Filters</span>
            {advancedFilters.map((filter) => (
              <span
                key={filter.key}
                className="inline-flex h-7 shrink-0 items-center overflow-hidden rounded-full border border-primary/20 bg-primary/5 text-xs text-foreground"
              >
                <span className="border-r border-primary/15 px-2.5">
                  <span className="font-medium text-muted-foreground">{filter.label}:</span> {filter.value}
                </span>
                <button
                  type="button"
                  onClick={filter.remove}
                  aria-label={`Remove ${filter.label} filter`}
                  title={`Remove ${filter.label} filter`}
                  className="flex h-full w-7 items-center justify-center text-sm text-muted-foreground transition-colors hover:bg-primary/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  ×
                </button>
              </span>
            ))}
            {advancedFilters.length > 1 && (
              <button
                type="button"
                onClick={clearAdvanced}
                className="shrink-0 rounded-sm px-1 text-xs font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                Clear all
              </button>
            )}
          </div>
        )}
        {reportIdError && (
          <p className="mt-1.5 text-xs text-destructive" role="alert">{reportIdError}</p>
        )}
      </form>}

      {error && (
        <div className="mb-3 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive" role="alert">
          {error}
        </div>
      )}

      {!showingEntries && (
        <div className={`flex min-h-[520px] flex-col ${hasAdvanced ? 'h-[calc(100vh-16rem)]' : 'h-[calc(100vh-13.5rem)]'}`}>
          <ResizableDetailLayout
            label="Resize report results and details"
            initialListPercent={52}
            list={(
              <section aria-label="Report search results" className="flex min-h-[360px] min-w-0 flex-col overflow-hidden rounded-lg border bg-card xl:min-h-0">
                {result === null ? (
                  <EmptyPanel
                    title="Search expense reports"
                    message="Enter a login ID, an exact report ID (owner login is resolved automatically when omitted), or both. Approver login ID, approval/payment status, country, date ranges, images/attendees, and expense type are under Advance search."
                  />
                ) : reports.length === 0 ? (
                  <EmptyPanel title="No reports found" message="Try different filters or broaden the query." />
                ) : (
                  <>
                    <div className="flex min-h-12 flex-wrap items-center gap-3 border-b bg-muted/30 px-4 py-2.5">
                      <div className="min-w-0 flex-1">
                        <h2 className="text-sm font-semibold text-foreground">Expense reports</h2>
                        <p className="mt-0.5 text-[11px] text-muted-foreground">
                          {reports.length} result{reports.length === 1 ? '' : 's'}{result.hasMore ? ' · first page' : ''}
                        </p>
                      </div>
                      <label className="flex items-center gap-2 text-[11px] font-medium text-muted-foreground">
                        Sort
                        <Select
                          aria-label="Sort reports by"
                          value={reportSort.key}
                          onChange={(event) => {
                            const key = event.target.value as ReportSortKey;
                            setReportSort(key === 'created' ? DEFAULT_REPORT_SORT : { key, direction: 'asc' });
                          }}
                          className="h-8 w-32 bg-background text-xs"
                        >
                          <option value="name">Name</option>
                          <option value="owner">Owner</option>
                          <option value="approval">Approval</option>
                          <option value="payment">Payment</option>
                          <option value="total">Total</option>
                          <option value="submitted">Submitted</option>
                          <option value="created">Created</option>
                        </Select>
                      </label>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        aria-label="Toggle report sort direction"
                        onClick={() => setReportSort((current) => ({ ...current, direction: current.direction === 'asc' ? 'desc' : 'asc' }))}
                        className="h-8 px-2.5 text-xs"
                      >
                        {reportSort.direction === 'desc' ? 'Descending' : 'Ascending'}
                      </Button>
                    </div>
                    {result.hasMore && (
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-amber-50 px-4 py-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                        <span>More reports match the current filters. Refine the filters or load all records.</span>
                        <Button type="button" size="sm" variant="outline" onClick={() => void loadAll()} loading={loadingAll}>
                          {loadingAll ? 'Loading all…' : 'Load all'}
                        </Button>
                      </div>
                    )}
                    <div aria-label="Scrollable report list" className="min-h-0 flex-1 overflow-auto bg-muted/10 p-3">
                      <div role="list" aria-label="Report search results" className="grid grid-cols-1 gap-3 xl:grid-cols-2 2xl:grid-cols-3">
                        {sortedReports.map((report) => (
                          <ReportCard
                            key={report.ID}
                            report={report}
                            selected={report.ID === selectedId}
                            loading={entriesLoading && report.ID === selectedId}
                            onSelect={() => selectReport(report)}
                            onOpen={() => openReport(report)}
                          />
                        ))}
                      </div>
                    </div>
                  </>
                )}
              </section>
            )}
            detail={(
              <ReportDetailsPanel
                entityId={entityId}
                report={selected}
                entriesResult={selectedEntries}
                entriesLoading={entriesLoading}
                entriesError={entriesError}
                reportV4={reportV4 && reportV4.reportId === selected?.ID ? reportV4.report : null}
                ownerUserId={reportV4 && reportV4.reportId === selected?.ID ? reportV4.userId : null}
                reportV4Loading={reportV4Loading}
                reportV4Error={reportV4Error}
                reportExceptions={reportExceptions && reportExceptions.reportId === selected?.ID ? reportExceptions.items : null}
                reportExceptionsLoading={reportExceptionsLoading}
                reportExceptionsError={reportExceptionsError}
                reportComments={reportComments && reportComments.reportId === selected?.ID ? reportComments.items : null}
                reportCommentsLoading={reportCommentsLoading}
                reportCommentsError={reportCommentsError}
                travelRequestCount={travelRequests && travelRequests.reportId === selected?.ID ? travelRequests.requestIds.length : 0}
                travelRequestsLoading={travelRequestsLoading}
                travelRequestsError={travelRequestsError}
                references={references}
                onRetrieveEntries={retrieveEntries}
                onViewEntries={() => setEntriesOpen(true)}
                onViewExceptions={() => setReportExceptionsOpen(true)}
                onViewComments={() => setReportCommentsOpen(true)}
                onViewTravelRequests={() => setTravelRequestsOpen(true)}
                onViewImage={openReportImage}
                onViewFormFields={() => setFormFieldsReport(selected)}
                onViewApiDetails={openApiDetails}
              />
            )}
          />
        </div>
      )}

      {showingEntries && selected && selectedEntries && (
        <EntriesWorkspace
          entityId={entityId}
          report={selected}
          result={selectedEntries}
          references={references}
          reportExceptions={reportExceptions && reportExceptions.reportId === selected.ID ? reportExceptions.items : null}
          reportExceptionsLoading={reportExceptionsLoading}
          reportExceptionsError={reportExceptionsError}
          reportComments={reportComments && reportComments.reportId === selected.ID ? reportComments.items : null}
          reportCommentsLoading={reportCommentsLoading}
          reportCommentsError={reportCommentsError}
          travelRequestCount={travelRequests && travelRequests.reportId === selected.ID ? travelRequests.requestIds.length : 0}
          travelRequestsLoading={travelRequestsLoading}
          travelRequestsError={travelRequestsError}
          refreshing={entriesLoading}
          onBack={() => setEntriesOpen(false)}
          onViewHeader={() => setReportHeaderOpen(true)}
          onViewComments={() => setReportCommentsOpen(true)}
          onViewExceptions={() => setReportExceptionsOpen(true)}
          onViewTravelRequests={() => setTravelRequestsOpen(true)}
          onRefreshEntries={() => void retrieveEntries(selected)}
        />
      )}

      <Modal
        open={reportHeaderOpen && !formFieldsReport && Boolean(selected)}
        onClose={() => setReportHeaderOpen(false)}
        title="Report header"
        description={selected ? `${selected.Name ?? 'Unnamed report'} · ${selected.ID}` : undefined}
        width="max-w-6xl"
        className="flex max-h-[calc(100vh-2rem)] flex-col"
        bodyClassName="min-h-0 flex-1 overflow-hidden"
        footer={<Button type="button" size="sm" onClick={() => setReportHeaderOpen(false)}>Close</Button>}
      >
        <div className="h-full min-h-0">
          <ReportDetailsPanel
            entityId={entityId}
            report={selected}
            fillHeight
            entriesResult={selectedEntries}
            entriesLoading={entriesLoading}
            entriesError={entriesError}
            reportV4={reportV4 && reportV4.reportId === selected?.ID ? reportV4.report : null}
            ownerUserId={reportV4 && reportV4.reportId === selected?.ID ? reportV4.userId : null}
            reportV4Loading={reportV4Loading}
            reportV4Error={reportV4Error}
            reportExceptions={reportExceptions && reportExceptions.reportId === selected?.ID ? reportExceptions.items : null}
            reportExceptionsLoading={reportExceptionsLoading}
            reportExceptionsError={reportExceptionsError}
            reportComments={reportComments && reportComments.reportId === selected?.ID ? reportComments.items : null}
            reportCommentsLoading={reportCommentsLoading}
            reportCommentsError={reportCommentsError}
            travelRequestCount={travelRequests && travelRequests.reportId === selected?.ID ? travelRequests.requestIds.length : 0}
            travelRequestsLoading={travelRequestsLoading}
            travelRequestsError={travelRequestsError}
            references={references}
            onRetrieveEntries={retrieveEntries}
            onViewEntries={() => setReportHeaderOpen(false)}
            onViewExceptions={() => setReportExceptionsOpen(true)}
            onViewComments={() => setReportCommentsOpen(true)}
            onViewTravelRequests={() => setTravelRequestsOpen(true)}
            onViewImage={openReportImage}
            onViewFormFields={() => setFormFieldsReport(selected)}
            onViewApiDetails={openApiDetails}
          />
        </div>
      </Modal>

      <Modal
        open={apiDetailsOpen && Boolean(selected)}
        onClose={closeApiDetails}
        title="Report API details"
        description={selected ? `${selected.Name ?? 'Unnamed report'} · ${selected.ID}` : undefined}
        width="max-w-4xl"
        className="flex max-h-[calc(100vh-2rem)] flex-col"
        bodyClassName="min-h-0 flex-1 overflow-auto"
        footer={<Button type="button" size="sm" onClick={closeApiDetails}>Close</Button>}
      >
        {selected && <ReportApiDetails report={selected} reportV4={reportV4?.reportId === selected.ID ? reportV4.report : null} references={references} />}
      </Modal>

      {formFieldsReport && <ReportFormFieldsModal key={`${entityId}-${formFieldsReport.ID}`} report={formFieldsReport} entityId={entityId} onClose={() => setFormFieldsReport(null)} />}

      <ReportImageViewer
        report={reportImageTarget}
        imageUrl={reportImageUrl}
        contentType={reportImageContentType}
        loading={reportImageLoading}
        error={reportImageError}
        onClose={closeReportImage}
      />

      <Modal
        open={travelRequestsOpen && Boolean(selected)}
        onClose={() => setTravelRequestsOpen(false)}
        title="Associated travel requests"
        description={selected ? `${selected.Name ?? 'Unnamed report'} · ${selected.ID}` : undefined}
        width="max-w-5xl"
        footer={<Button type="button" size="sm" onClick={() => setTravelRequestsOpen(false)}>Close</Button>}
      >
        <TravelRequestsList
          items={travelRequests && travelRequests.reportId === selected?.ID ? travelRequests.items : []}
          failures={travelRequests && travelRequests.reportId === selected?.ID ? travelRequests.failures : []}
          loading={travelRequestsLoading}
          error={travelRequestsError}
        />
      </Modal>

      <Modal
        open={reportCommentsOpen && Boolean(selected)}
        onClose={() => setReportCommentsOpen(false)}
        title="Report header comments"
        description={selected ? `${selected.Name ?? 'Unnamed report'} · ${selected.ID}` : undefined}
        width="max-w-3xl"
        footer={<Button type="button" size="sm" onClick={() => setReportCommentsOpen(false)}>Close</Button>}
      >
        <ReportCommentsList
          items={reportComments && reportComments.reportId === selected?.ID ? reportComments.items : null}
          loading={reportCommentsLoading}
          error={reportCommentsError}
          loginByUserId={reportComments?.loginByUserId ?? {}}
        />
      </Modal>

      <Modal
        open={reportExceptionsOpen && Boolean(selected?.HasException)}
        onClose={() => setReportExceptionsOpen(false)}
        title="Report exceptions"
        description={selected ? `${selected.Name ?? 'Unnamed report'} · ${selected.ID}` : undefined}
        width="max-w-3xl"
        footer={<Button type="button" size="sm" onClick={() => setReportExceptionsOpen(false)}>Close</Button>}
      >
        <ReportExceptionsList
          items={reportExceptions && reportExceptions.reportId === selected?.ID ? reportExceptions.items : null}
          loading={reportExceptionsLoading}
          error={reportExceptionsError}
        />
      </Modal>

      <Modal
        open={advancedOpen}
        onClose={() => setAdvancedOpen(false)}
        title="Advance search"
        description="Combine these filters with the login ID on the main form, or use any one of them on its own."
        width="max-w-2xl"
        footer={(
          <>
            <Button type="button" variant="ghost" size="sm" onClick={clearAdvanced} disabled={!hasAdvanced}>
              Clear all
            </Button>
            <Button type="button" size="sm" onClick={() => setAdvancedOpen(false)}>
              Done
            </Button>
          </>
        )}
      >
        <div className="grid gap-4">
          <label className="grid gap-1">
            <span className="text-xs font-medium text-muted-foreground">Approver Login ID</span>
            <Input
              aria-label="Approver Login ID"
              value={approverLoginId}
              onChange={(e) => setApproverLoginId(e.target.value)}
              placeholder="approver@example.com"
              className="h-9"
            />
            {/* Reports v3 accepts approverLoginID on its own, so this filter
                works without an owner login on the main form. */}
            <span className="text-[11px] text-muted-foreground">Matches reports whose current approver is this login ID.</span>
          </label>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="grid gap-1">
              <span className="text-xs font-medium text-muted-foreground">Approval status</span>
              <Select aria-label="Approval status" value={approvalStatus} onChange={(e) => setApprovalStatus(e.target.value)} className="h-9">
                <option value="">Any</option>
                {APPROVAL_STATUSES.map(([code, label]) => (
                  <option key={code} value={code}>{label} ({code})</option>
                ))}
              </Select>
            </label>
            <label className="grid gap-1">
              <span className="text-xs font-medium text-muted-foreground">Payment status</span>
              <Select aria-label="Payment status" value={paymentStatus} onChange={(e) => setPaymentStatus(e.target.value)} className="h-9">
                <option value="">Any</option>
                {PAYMENT_STATUSES.map(([code, label]) => (
                  <option key={code} value={code}>{label} ({code})</option>
                ))}
              </Select>
            </label>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="grid gap-1">
              <span className="text-xs font-medium text-muted-foreground">Country/Region</span>
              <Select aria-label="Country/Region" value={country} onChange={(e) => setCountry(e.target.value)} className="h-9">
                <option value="">Any</option>
                {countriesByCode.map((c) => (
                  <option key={c.code} value={c.code}>{c.name} ({c.code})</option>
                ))}
              </Select>
            </label>
            <label className="grid gap-1">
              <span className="text-xs font-medium text-muted-foreground">Expense type</span>
              <Select
                aria-label="Expense type code"
                value={expenseTypeCode}
                onChange={(e) => setExpenseTypeCode(e.target.value)}
                className="h-9"
              >
                <option value="">Any</option>
                {/* Codes come from the Expense Group Configurations v3
                    snapshot; the option value stays the raw code because that
                    is what the Reports v3 filter matches on. */}
                {expenseTypeOptions.map(([code, name]) => (
                  <option key={code} value={code}>{code} — {name}</option>
                ))}
                {/* A code restored from the session may no longer exist in the
                    snapshot; keeping it as an option leaves the active filter
                    (and the current search) untouched. */}
                {expenseTypeMissing ? (
                  <option value={expenseTypeCode}>{expenseTypeCode} — not in the current snapshot</option>
                ) : null}
              </Select>
              {!referencesLoaded
                ? <span role="status" className="text-[11px] text-muted-foreground">Loading expense types…</span>
                : expenseTypeOptions.length === 0
                  ? <span className="text-[11px] text-muted-foreground">No expense types found in the local Expense Groups snapshot.</span>
                  : <span className="text-[11px] text-muted-foreground">Matches reports with at least one entry of this type.</span>}
            </label>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="grid gap-1">
              <span className="text-xs font-medium text-muted-foreground">Attendee type</span>
              <Select
                aria-label="Attendee type code"
                value={attendeeTypeCode}
                onChange={(e) => setAttendeeTypeCode(e.target.value)}
                className="h-9"
              >
                <option value="">Any</option>
                {/* Attendee type codes come from the same Expense Group
                    Configurations v3 snapshot as the expense type codes, and
                    the Reports v3 filter matches on the raw code. */}
                {attendeeTypeOptions.map(([code, name]) => (
                  <option key={code} value={code}>{code} — {name}</option>
                ))}
                {attendeeTypeMissing ? (
                  <option value={attendeeTypeCode}>{attendeeTypeCode} — not in the current snapshot</option>
                ) : null}
              </Select>
              {!referencesLoaded
                ? <span role="status" className="text-[11px] text-muted-foreground">Loading attendee types…</span>
                : attendeeTypeOptions.length === 0
                  ? <span className="text-[11px] text-muted-foreground">No attendee types found in the local Expense Groups snapshot.</span>
                  : <span className="text-[11px] text-muted-foreground">Matches reports whose entries have attendees of this type.</span>}
            </label>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {triState('Has images', hasImages, setHasImages)}
            {triState('Has attendees', hasAttendees, setHasAttendees)}
          </div>
          <fieldset className="grid gap-2.5">
            <legend className="sr-only">Date ranges</legend>
            {dateRange('Created', createdFrom, createdTo, setCreatedFrom, setCreatedTo)}
            {dateRange('Submitted', submittedFrom, submittedTo, setSubmittedFrom, setSubmittedTo)}
            {dateRange('Paid', paidFrom, paidTo, setPaidFrom, setPaidTo)}
          </fieldset>
        </div>
      </Modal>
    </div>
  );
}

function reportSortValue(report: ExpenseReport, key: ReportSortKey): string | number | null {
  switch (key) {
    case 'name': return report.Name ?? null;
    case 'owner': return report.OwnerName ?? report.OwnerLoginID ?? null;
    case 'approval': return report.ApprovalStatusName ?? report.ApprovalStatusCode ?? null;
    case 'payment': return report.PaymentStatusName ?? report.PaymentStatusCode ?? null;
    case 'total': return report.Total ?? null;
    case 'submitted':
    case 'created': {
      const date = key === 'created' ? report.CreateDate : report.SubmitDate;
      const timestamp = date ? Date.parse(date) : NaN;
      return Number.isFinite(timestamp) ? timestamp : null;
    }
  }
}

function ReportCard({
  report,
  selected,
  loading,
  onSelect,
  onOpen,
}: {
  report: ExpenseReport;
  selected: boolean;
  loading: boolean;
  onSelect: () => void;
  onOpen: () => void;
}) {
  const reportName = report.Name ?? 'Unnamed report';
  return (
    <article
      role="listitem"
      aria-current={selected ? 'true' : undefined}
      className={`group flex min-w-0 flex-col overflow-hidden rounded-lg border bg-card transition-colors ${selected ? 'border-primary/50 bg-primary/5' : 'hover:border-foreground/20 hover:bg-muted/10'}`}
    >
      <div className="flex min-w-0 items-start gap-2 px-3 py-3">
        <button
          type="button"
          onClick={onSelect}
          aria-label={`Show details for report ${reportName}`}
          className="min-w-0 flex-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <div className="flex min-w-0 items-center gap-2">
            {report.HasException && <WarningIcon weight="fill" role="img" aria-label="Exception" className="h-4 w-4 shrink-0 text-warning" />}
            <h3 className="truncate text-sm font-semibold text-foreground">{reportName}</h3>
          </div>
          <p className="mt-1 break-all font-mono text-[11px] leading-4 text-muted-foreground">{report.ID}</p>
        </button>
        <Button type="button" size="icon" variant="ghost" onClick={onOpen} loading={loading} aria-label="Open report" title="Open report" className="h-8 w-8 shrink-0 rounded-md border border-transparent text-muted-foreground hover:border-input hover:bg-primary/5 hover:text-primary">
          <ArrowSquareOutIcon className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>
      <button
        type="button"
        onClick={onSelect}
        aria-label={`Show details for report ${reportName}`}
        className="min-w-0 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <dl className="grid grid-cols-2 border-y bg-muted/10 px-3 py-2">
          <div className="min-w-0 border-r pr-3">
            <dt className="text-[10px] font-medium text-muted-foreground">Created</dt>
            <dd className="mt-0.5 truncate text-xs font-medium text-foreground">{fmtDate(report.CreateDate) ?? '—'}</dd>
          </div>
          <div className="min-w-0 pl-3">
            <dt className="text-[10px] font-medium text-muted-foreground">Submitted</dt>
            <dd className="mt-0.5 truncate text-xs font-medium text-foreground">{fmtDate(report.SubmitDate) ?? '—'}</dd>
          </div>
        </dl>
        <div className="px-3 py-2.5">
          <p className="text-xl font-semibold leading-tight tabular-nums text-foreground">
            {fmtAmount(report.Total, report.CurrencyCode)}
          </p>
          <p className="mt-1.5 truncate text-xs text-foreground">
            <span className="mr-1.5 text-muted-foreground">Owner</span>
            {report.OwnerName ?? report.OwnerLoginID ?? 'Unknown owner'}
          </p>
        </div>
      </button>
      <div className="flex min-h-9 items-center border-t bg-muted/10 px-3 py-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {report.ApprovalStatusName && <Badge tone={report.ApprovalStatusCode === 'A_APPR' ? 'success' : 'primary'} dot>{report.ApprovalStatusName}</Badge>}
          {report.PaymentStatusName && <Badge tone={report.PaymentStatusCode === 'P_PAID' ? 'success' : 'muted'} dot>{report.PaymentStatusName}</Badge>}
        </div>
      </div>
    </article>
  );
}

/* ── Formatting helpers ─────────────────────────────────────────────── */

function fmtAmount(amount?: number | null, currency?: string): string {
  if (amount === undefined || amount === null) return '—';
  const n = amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return currency ? `${n} ${currency}` : n;
}

function fmtDate(value?: string | null): string | undefined {
  if (!value) return undefined;
  return value.slice(0, 10);
}

function fmtDateTime(value?: string | null): string | undefined {
  if (!value) return undefined;
  return value.replace('T', ' ').slice(0, 16);
}

function countryLabel(code?: string): string | undefined {
  if (!code) return undefined;
  const name = countryNameByCode.get(code);
  return name ? `${name} (${code})` : code;
}

function subdivisionLabel(code?: string | null): string | undefined {
  if (!code) return undefined;
  const countryCode = code.split('-')[0];
  const entry = subdivisions[countryCode]?.find((s) => s.code === code);
  return entry ? `${entry.name} (${code})` : code;
}

function booleanLabel(value: boolean | undefined): string | undefined {
  if (value === undefined) return undefined;
  return value ? 'Yes' : 'No';
}

/* ── Panels ─────────────────────────────────────────────────────────── */

function Field({
  label,
  value,
  mono = false,
  type,
  source,
}: {
  label: string;
  value?: string | number | null;
  mono?: boolean;
  type?: string;
  source?: 'v3' | 'v4';
}) {
  if (value === undefined || value === null || value === '') return null;
  const fromV4 = source === 'v4';
  const fromV3 = source === 'v3';
  return (
    <div className="grid items-baseline gap-x-3 gap-y-1" style={{ gridTemplateColumns: 'minmax(0, min(var(--detail-label-width, 168px), 40%)) minmax(0, 1fr)' }}>
      <dt aria-label={source ? `${label} source ${source}` : undefined} className={`flex flex-wrap items-center gap-1 text-[11px] font-medium ${fromV4 ? 'text-blue-700 dark:text-blue-300' : fromV3 ? 'text-orange-700 dark:text-orange-300' : 'text-muted-foreground'}`}>
        {label}
        {type && <Badge tone="muted">{type}</Badge>}
        {fromV4 && <span className="rounded border border-blue-200 bg-blue-50 px-1 py-0.5 text-[9px] font-bold leading-none text-blue-700 dark:border-blue-800 dark:bg-blue-950 dark:text-blue-300">v4</span>}
        {fromV3 && <span className="rounded border border-orange-200 bg-orange-50 px-1 py-0.5 text-[9px] font-bold leading-none text-orange-700 dark:border-orange-800 dark:bg-orange-950 dark:text-orange-300">v3</span>}
      </dt>
      <dd className={`min-w-0 break-words text-xs ${fromV4 ? 'text-blue-950 dark:text-blue-100' : fromV3 ? 'text-orange-950 dark:text-orange-100' : 'text-foreground'} ${mono ? 'font-mono' : ''}`}>{value}</dd>
    </div>
  );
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

function detailWidthStyle(width: number): CSSProperties {
  return { '--detail-label-width': `${width}px` } as CSSProperties;
}

function SummaryMetric({ label, value }: { label: string; value?: string | number | null }) {
  if (value === undefined || value === null || value === '') return null;
  return (
    <div className="min-w-0">
      <dt className="text-[10px] font-semibold text-muted-foreground">{label}</dt>
      <dd className="mt-1 truncate text-sm font-semibold tabular-nums text-foreground">{value}</dd>
    </div>
  );
}

function CollapsibleDetailSection({
  title,
  children,
  defaultOpen = false,
  tone = 'neutral',
  badge,
  open: openProp,
  onToggle,
}: {
  title: string;
  children: ReactNode;
  defaultOpen?: boolean;
  tone?: 'neutral' | 'blue';
  badge?: string;
  open?: boolean;
  onToggle?: () => void;
}) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const sectionRef = useRef<HTMLElement>(null);
  const controlled = openProp !== undefined;
  const open = controlled ? openProp : internalOpen;
  const blue = tone === 'blue';
  const toggle = () => {
    if (onToggle) onToggle();
    if (!controlled) setInternalOpen((value) => !value);
    if (!open) queueMicrotask(() => sectionRef.current?.scrollIntoView?.({ block: 'start' }));
  };
  return (
    <section ref={sectionRef} className={`scroll-mt-4 overflow-hidden rounded-md border ${blue ? 'border-primary/20 bg-card' : 'bg-card'}`}>
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-label={`${open ? 'Collapse' : 'Expand'} ${title}`}
        className={`flex w-full items-center gap-2 px-3 py-2 text-left transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${blue ? 'hover:bg-primary/5' : 'hover:bg-accent/50'}`}
      >
        <svg className={`h-3.5 w-3.5 shrink-0 transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''} ${blue ? 'text-blue-700 dark:text-blue-300' : 'text-muted-foreground'}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <path d="m6 9 6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span className={`flex-1 text-[11px] font-semibold ${blue ? 'text-blue-700 dark:text-blue-300' : 'text-muted-foreground'}`}>{title}</span>
        {badge && (
          <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${blue ? 'border-blue-200 bg-white/70 text-blue-700 dark:border-blue-800 dark:bg-blue-950 dark:text-blue-300' : 'border-border bg-muted text-muted-foreground'}`}>
            {badge}
          </span>
        )}
      </button>
      {open && (
        <div className={`border-t border-border/80 px-3 py-2.5`}>
          {children}
        </div>
      )}
    </section>
  );
}

function ReportCommentsList({
  items,
  loading,
  error,
  loginByUserId,
}: {
  items: ReportCommentV4[] | null;
  loading: boolean;
  error: string | null;
  loginByUserId: Record<string, string>;
}) {
  if (loading) {
    return <p className="py-8 text-center text-sm text-muted-foreground" role="status">Loading report header comments…</p>;
  }
  if (error) {
    return (
      <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200" role="alert">
        Comments v4 is unavailable: {error}
      </p>
    );
  }
  if (!items?.length) {
    return <p className="py-8 text-center text-sm text-muted-foreground">No report-header comments were returned.</p>;
  }
  return (
    <ol className="max-h-[60vh] space-y-3 overflow-auto pr-1" aria-label="Report header comment list">
      {items.map((comment, index) => {
        const authorUuid = comment.author?.employeeUuid?.trim();
        const createdForUuid = comment.createdForEmployee?.employeeUuid?.trim();
        const details = [
          ['Author login ID', authorUuid ? loginByUserId[authorUuid] : undefined],
          ['Author employee ID', comment.author?.employeeId],
          ['Author UUID', authorUuid],
          ['Created for login ID', createdForUuid ? loginByUserId[createdForUuid] : undefined],
          ['Created for employee ID', comment.createdForEmployee?.employeeId ?? comment.createdForEmployeeId],
          ['Created for employee UUID', createdForUuid],
          ['Expense ID', comment.expenseId],
          ['Workflow step ID', comment.stepInstanceId],
        ].filter((detail): detail is [string, string] => typeof detail[1] === 'string' && detail[1].trim() !== '');
        return (
          <li key={`${comment.stepInstanceId ?? comment.creationDate ?? 'comment'}-${index}`} className="rounded-lg border bg-muted/20 p-4">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <span className="text-xs font-semibold text-muted-foreground">Comment {index + 1}</span>
              {fmtDateTime(comment.creationDate) && (
                <time className="text-xs text-muted-foreground" dateTime={comment.creationDate ?? undefined}>
                  {fmtDateTime(comment.creationDate)}
                </time>
              )}
              {comment.isAuditorComment && <Badge tone="primary">Auditor</Badge>}
              {comment.isLatest && <Badge tone="success">Latest</Badge>}
            </div>
            <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-foreground">
              {comment.comment?.trim() || 'Empty comment'}
            </p>
            {details.length > 0 && <CommentMetadata commentNumber={index + 1} details={details} />}
          </li>
        );
      })}
    </ol>
  );
}

function CommentMetadata({ commentNumber, details }: { commentNumber: number; details: [string, string][] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-3 border-t pt-2">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-label={`${open ? 'Collapse' : 'Expand'} metadata for comment ${commentNumber}`}
        className="flex items-center gap-1.5 rounded-sm text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <svg className={`h-3 w-3 transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <path d="m6 9 6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        Details
      </button>
      {open && (
        <dl className="mt-3 grid gap-x-5 gap-y-2 text-xs sm:grid-cols-2">
          {details.map(([label, value]) => (
            <div key={label} className="min-w-0">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="mt-0.5 break-all text-foreground">{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

function ReportExceptionsList({
  items,
  loading,
  error,
}: {
  items: ReportExceptionV4[] | null;
  loading: boolean;
  error: string | null;
}) {
  if (loading) {
    return <p className="py-8 text-center text-sm text-muted-foreground" role="status">Loading report exceptions…</p>;
  }
  if (error) {
    return (
      <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200" role="alert">
        Exceptions v4 is unavailable: {error}
      </p>
    );
  }
  if (!items?.length) {
    return <p className="py-8 text-center text-sm text-muted-foreground">No report-header exceptions were returned.</p>;
  }
  return (
    <ul className="max-h-[60vh] space-y-3 overflow-auto pr-1" aria-label="Report exception list">
      {items.map((exception, index) => {
        const details = [
          ['Visibility', exception.exceptionVisibility],
          ['Expense ID', exception.expenseId],
          ['Parent expense ID', exception.parentExpenseId],
          ['Allocation ID', exception.allocationId],
        ].filter((detail): detail is [string, string] => typeof detail[1] === 'string' && detail[1].trim() !== '');
        return (
          <li key={`${exception.exceptionCode ?? 'exception'}-${index}`} className="rounded-lg border bg-muted/20 p-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs font-semibold text-foreground">{exception.exceptionCode?.trim() || 'Unknown code'}</span>
              <Badge tone={exception.isBlocking ? 'destructive' : 'warning'}>
                {exception.isBlocking ? 'Blocking' : 'Warning'}
              </Badge>
            </div>
            {exception.message?.trim() && <p className="mt-2 text-sm leading-6 text-foreground">{exception.message}</p>}
            {details.length > 0 && <ExceptionMetadata exceptionNumber={index + 1} details={details} />}
          </li>
        );
      })}
    </ul>
  );
}

function ExceptionMetadata({ exceptionNumber, details }: { exceptionNumber: number; details: [string, string][] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-3 border-t pt-2">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-label={`${open ? 'Collapse' : 'Expand'} details for exception ${exceptionNumber}`}
        className="flex items-center gap-1.5 rounded-sm text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <svg className={`h-3 w-3 transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <path d="m6 9 6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        Details
      </button>
      {open && (
        <dl className="mt-3 grid gap-x-5 gap-y-2 text-xs sm:grid-cols-2">
          {details.map(([label, value]) => (
            <div key={label} className="min-w-0">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="mt-0.5 break-all font-mono text-foreground">{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

function attendeeName(attendee: ExpenseAttendeeV4): string {
  return [attendee.firstName, attendee.middleInitial, attendee.lastName, attendee.suffix]
    .flatMap((part) => part?.trim() ? [part.trim()] : [])
    .join(' ') || attendee.preferredName?.trim() || attendee.id?.trim() || 'Unknown attendee';
}

/** `BUSGUEST` → `Business guest (BUSGUEST)`; falls back to the raw code. */
function attendeeTypeLabel(attendee: ExpenseAttendeeV4, attendeeTypeNameByCode: ReadonlyMap<string, string>): string {
  const code = attendee.attendeeTypeCode?.trim();
  if (!code) return 'Unknown type';
  const name = attendeeTypeNameByCode.get(code);
  return name ? `${name} (${code})` : code;
}

interface AttendeeDetailGroup {
  title: string;
  rows: [string, string][];
}

/**
 * The attendee record plus its per-expense association, grouped so the expanded
 * row reads in layers: who the attendee is, how they relate to this expense,
 * what the money adds up to, and then the free-form custom fields.
 */
function attendeeDetailGroups(attendee: ExpenseAttendeeV4): AttendeeDetailGroup[] {
  const association = attendee.association;
  const currency = attendee.currencyCode ?? undefined;
  const money = (amount: { value?: number | null; currencyCode?: string | null } | null | undefined) =>
    amount?.value === null || amount?.value === undefined
      ? undefined
      : fmtAmount(amount.value, amount.currencyCode ?? currency);
  const groups: { title: string; rows: [string, string | number | boolean | null | undefined][] }[] = [
    {
      title: 'Identity',
      rows: [
        ['Title', attendee.title],
        ['Preferred name', attendee.preferredName],
        ['External ID', attendee.externalId],
        ['Attendee ID', attendee.id],
        ['Owner', attendee.ownerName],
        ['Owner user ID', attendee.ownerUserId],
        ['Version', attendee.versionNumber],
      ],
    },
    {
      title: 'Association',
      rows: [
        ['Traveling', association.isTraveling],
        ['Amount manually edited', association.isAmountUserEdited],
        ['Associated attendee count', association.associatedAttendeeCount],
      ],
    },
    {
      title: 'Amounts & history',
      rows: [
        ['Transaction amount', money(association.transactionAmount)],
        ['Approved amount', money(association.approvedAmount)],
        ['Previous-year total', attendee.totalAmountPrevYear === null || attendee.totalAmountPrevYear === undefined
          ? undefined
          : fmtAmount(attendee.totalAmountPrevYear, currency)],
        ['Year-to-date total', attendee.totalAmountYtd === null || attendee.totalAmountYtd === undefined
          ? undefined
          : fmtAmount(attendee.totalAmountYtd, currency)],
        ['Previous-year exceptions', attendee.hasExceptionsPrevYear],
        ['Year-to-date exceptions', attendee.hasExceptionsYtd],
      ],
    },
  ];
  const customRows: [string, string][] = [];
  for (let index = 1; index <= 25; index += 1) {
    const custom = attendee[`custom${index}`];
    if (custom?.value?.trim()) customRows.push([
      `Custom ${index}${custom.type ? ` (${customFieldTypeCode(custom.type)})` : ''}`,
      custom.code ? `${custom.value} (${custom.code})` : custom.value,
    ]);
  }
  for (const custom of association.customData ?? []) {
    if (custom.id?.trim() && custom.value !== null && custom.value !== undefined && String(custom.value).trim()) {
      customRows.push([`Association ${custom.id}`, String(custom.value)]);
    }
  }
  // Drop empty rows first, then drop groups that ended up with nothing to say.
  const visible = groups.map(({ title, rows }) => ({
    title,
    rows: rows.flatMap(([label, value]): [string, string][] => {
      if (value === null || value === undefined || value === '') return [];
      return [[label, typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value)]];
    }),
  })).filter((group) => group.rows.length > 0);
  if (customRows.length) visible.push({ title: 'Custom fields', rows: customRows });
  return visible;
}

/** One sentence of orientation before the per-person table. */
function AttendeeSummary({ attendees, noShowAttendeeCount, attendeeTypeNameByCode }: {
  attendees: ExpenseAttendeeV4[];
  noShowAttendeeCount: number;
  attendeeTypeNameByCode: ReadonlyMap<string, string>;
}) {
  const typeCounts = new Map<string, number>();
  for (const attendee of attendees) {
    const label = attendeeTypeLabel(attendee, attendeeTypeNameByCode);
    typeCounts.set(label, (typeCounts.get(label) ?? 0) + 1);
  }
  const traveling = attendees.filter((attendee) => attendee.association?.isTraveling).length;
  const parts = [`${attendees.length} ${attendees.length === 1 ? 'attendee' : 'attendees'}`];
  for (const [label, count] of typeCounts) parts.push(`${count} ${label}`);
  if (traveling) parts.push(`${traveling} traveling`);
  if (noShowAttendeeCount) parts.push(`${noShowAttendeeCount} no-show`);
  return <p aria-label="Attendee summary" className="rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">{parts.join(' · ')}</p>;
}

function AttendeesList({
  attendees,
  noShowAttendeeCount,
  attendeeTypeNameByCode,
  loading,
  error,
}: {
  attendees: ExpenseAttendeeV4[] | null;
  noShowAttendeeCount: number;
  attendeeTypeNameByCode: ReadonlyMap<string, string>;
  loading: boolean;
  error: string | null;
}) {
  if (loading) return <p className="py-8 text-center text-sm text-muted-foreground" role="status">Loading attendee details…</p>;
  if (error) {
    return <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200" role="alert">Attendees v4 is unavailable: {error}</p>;
  }
  if (!attendees?.length) return <p className="py-8 text-center text-sm text-muted-foreground">No associated attendees were returned.</p>;
  return (
    <div className="space-y-3">
      <AttendeeSummary attendees={attendees} noShowAttendeeCount={noShowAttendeeCount} attendeeTypeNameByCode={attendeeTypeNameByCode} />
      <div className="max-h-[60vh] overflow-auto rounded-md border">
        <table className="w-full text-sm" aria-label="Expense attendee list">
          <thead className="sticky top-0 z-10">
            <tr className="border-b bg-muted text-left text-[11px] font-medium text-muted-foreground">
              <th scope="col" className="px-3 py-2">Name</th>
              <th scope="col" className="px-3 py-2">Type</th>
              <th scope="col" className="hidden px-3 py-2 sm:table-cell">Company</th>
              <th scope="col" className="px-3 py-2">Traveling</th>
              <th scope="col" className="px-3 py-2 text-right">Amount</th>
            </tr>
          </thead>
          <tbody>
            {attendees.map((attendee, index) => (
              <AttendeeRow
                key={`${attendee.id ?? 'attendee'}-${index}`}
                attendee={attendee}
                attendeeNumber={index + 1}
                attendeeTypeNameByCode={attendeeTypeNameByCode}
              />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function AttendeeRow({ attendee, attendeeNumber, attendeeTypeNameByCode }: {
  attendee: ExpenseAttendeeV4;
  attendeeNumber: number;
  attendeeTypeNameByCode: ReadonlyMap<string, string>;
}) {
  const [open, setOpen] = useState(false);
  const groups = attendeeDetailGroups(attendee);
  const association = attendee.association;
  const amount = association.transactionAmount?.value === null || association.transactionAmount?.value === undefined
    ? undefined
    : fmtAmount(association.transactionAmount.value, association.transactionAmount.currencyCode ?? attendee.currencyCode ?? undefined);
  return (
    <>
      <tr className="border-b last:border-0 hover:bg-accent/40">
        <th scope="row" className="px-3 py-2 text-left align-middle font-normal">
          <button
            type="button"
            onClick={() => setOpen((value) => !value)}
            aria-expanded={open}
            aria-label={`${open ? 'Collapse' : 'Expand'} details for attendee ${attendeeNumber}`}
            className="flex min-w-0 items-center gap-1.5 rounded-sm text-left text-xs font-semibold text-foreground transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <CaretRightIcon aria-hidden="true" size={12} className={`shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} />
            <span className="truncate">{attendeeName(attendee)}</span>
          </button>
        </th>
        <td className="px-3 py-2 text-xs"><Badge tone="primary">{attendeeTypeLabel(attendee, attendeeTypeNameByCode)}</Badge></td>
        <td className="hidden max-w-[12rem] truncate px-3 py-2 text-xs text-muted-foreground sm:table-cell">{attendee.company?.trim() || '—'}</td>
        <td className="px-3 py-2 text-xs text-muted-foreground">{association.isTraveling ? 'Yes' : 'No'}</td>
        <td className="px-3 py-2 text-right text-xs tabular-nums text-foreground">{amount ?? '—'}</td>
      </tr>
      {open && (
        <tr className="border-b bg-muted/20 last:border-0">
          <td colSpan={5} className="px-3 py-3">
            <div className="grid gap-3 sm:grid-cols-2">
              {groups.map((group) => (
                <section key={group.title} aria-label={`${group.title} for attendee ${attendeeNumber}`} className="min-w-0">
                  <h4 className="mb-1 text-[11px] font-semibold text-muted-foreground">{group.title}</h4>
                  <dl className="grid gap-x-4 gap-y-1 text-xs">
                    {group.rows.map(([label, value]) => (
                      <div key={label} className="flex min-w-0 gap-2">
                        <dt className="shrink-0 text-muted-foreground">{label}</dt>
                        <dd className="min-w-0 break-all text-foreground">{value}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
              ))}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

function TravelRequestFieldList({
  fields,
  label,
}: {
  fields: Array<{ label: string; value: string }>;
  label: string;
}) {
  return (
    <dl className="mt-3 divide-y rounded-md border" aria-label={label}>
      {fields.map((field, fieldIndex) => (
        <div key={`${label}:${fieldIndex}:${field.label}`} className="grid gap-1 px-3 py-2 text-xs sm:grid-cols-[minmax(140px,0.8fr)_minmax(0,1.2fr)] sm:gap-4">
          <dt className="break-words text-muted-foreground">{field.label}</dt>
          <dd className="break-words text-foreground">{field.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function TravelRequestSection({
  title,
  count,
  requestNumber,
  children,
}: {
  title: string;
  count: number;
  requestNumber: number;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="border-t pt-3">
      <button
        type="button"
        aria-expanded={open}
        aria-label={`${open ? 'Collapse' : 'Expand'} ${title} (${count}) for travel request ${requestNumber}`}
        onClick={() => setOpen((value) => !value)}
        className="flex items-center gap-1.5 rounded-sm text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <svg className={`h-3 w-3 transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <path d="m6 9 6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        {title} ({count})
      </button>
      {open && children}
    </div>
  );
}

const TRAVEL_DETAIL_LINK_KEYS = new Set(['href', 'url', 'uri', 'link', 'links', 'template', 'operations']);

function isTravelDetailRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isTravelDetailIdKey(key: string): boolean {
  return key === 'id' || /(?:Id|UUID|Identifier)$/i.test(key);
}

function travelDetailLabel(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/^./, (character) => character.toUpperCase());
}

function travelDetailScalar(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null;
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return null;
}

function travelDetailMoney(value: unknown): string | null {
  if (!isTravelDetailRecord(value) || typeof value.value !== 'number') return null;
  const currency = typeof value.currency === 'string'
    ? value.currency.trim()
    : typeof value.currencyCode === 'string'
      ? value.currencyCode.trim()
      : '';
  const amount = value.value.toLocaleString(undefined, { maximumFractionDigits: 2 });
  return [currency, amount].filter(Boolean).join(' ') || null;
}

function travelDetailFields(record: Record<string, unknown>, omittedKeys: readonly string[] = []): Array<{ label: string; value: string }> {
  const omitted = new Set(omittedKeys.map((key) => key.toLowerCase()));
  return Object.entries(record).flatMap(([key, value]) => {
    if (omitted.has(key.toLowerCase()) || TRAVEL_DETAIL_LINK_KEYS.has(key.toLowerCase()) || isTravelDetailIdKey(key)) return [];
    const money = travelDetailMoney(value);
    if (money) return [{ label: travelDetailLabel(key), value: money }];
    const scalar = travelDetailScalar(value);
    return scalar ? [{ label: travelDetailLabel(key), value: scalar }] : [];
  });
}

function TravelRequestCustomFieldCard({ field, index, requestNumber }: {
  field: TravelRequestCustomDisplayField;
  index: number;
  requestNumber: number;
}) {
  const [detail, setDetail] = useState<Record<string, unknown> | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);

  useEffect(() => {
    if (!field.href) return undefined;
    let cancelled = false;
    setDetail(null);
    setError(null);
    setDetailsOpen(false);
    setLoading(true);
    void fetchTravelRequestCustomFieldDetail(field.href)
      .then((result) => {
        if (!cancelled) setDetail(result);
      })
      .catch((reason) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [field.href]);

  const detailFields = detail ? travelDetailFields(detail) : [];
  const customFieldTitle = `Custom ${index + 1}`;
  return (
    <section aria-label={customFieldTitle} className="rounded-md border bg-muted/20 p-3">
      <h5 className="text-xs font-semibold text-foreground">{customFieldTitle}</h5>
      <TravelRequestFieldList
        fields={[{ label: 'Code', value: field.code ?? '—' }]}
        label={`Custom field ${index + 1} for travel request ${requestNumber}`}
      />
      {loading && <p className="mt-3 text-xs text-muted-foreground" role="status">Loading custom field details…</p>}
      {error && <p className="mt-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200" role="alert">Custom field detail is unavailable: {error}</p>}
      {detail && detailFields.length > 0 && (
        <div className="mt-3">
          <button
            type="button"
            aria-expanded={detailsOpen}
            aria-label={`${detailsOpen ? 'Collapse' : 'Expand'} details for ${customFieldTitle}`}
            onClick={() => setDetailsOpen((open) => !open)}
            className="flex items-center gap-1.5 rounded-sm text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <svg className={`h-3 w-3 transition-transform ${detailsOpen ? 'rotate-180' : ''}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="m6 9 6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            Details
          </button>
          {detailsOpen && <TravelRequestFieldList fields={detailFields} label={`Details for ${customFieldTitle}`} />}
        </div>
      )}
      {detail && detailFields.length === 0 && <p className="mt-3 text-xs text-muted-foreground">No displayable custom field details were returned.</p>}
    </section>
  );
}

function TravelRequestCustomFields({ fields, requestNumber }: { fields: TravelRequestCustomDisplayField[]; requestNumber: number }) {
  return (
    <div className="mt-3 space-y-3">
      {fields.map((field, index) => <TravelRequestCustomFieldCard key={`${field.label}:${index}`} field={field} index={index} requestNumber={requestNumber} />)}
    </div>
  );
}

function travelDetailName(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null;
  if (!isTravelDetailRecord(value)) return null;
  return [value.name, value.description, value.code]
    .map(travelDetailScalar)
    .find((item): item is string => Boolean(item)) ?? null;
}

function travelLocationValue(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null;
  if (!isTravelDetailRecord(value)) return null;
  const values = [value.name, value.city, value.airportCode, value.countryCode]
    .map(travelDetailScalar)
    .filter((item): item is string => Boolean(item));
  return [...new Set(values)].join(' · ') || null;
}

function TripEndpointCard({ title, location, date }: { title: string; location: string | null; date: string | null }) {
  if (!location && !date) return null;
  return (
    <div className="rounded-md border bg-muted/20 px-3 py-2">
      <p className="text-[10px] font-semibold text-muted-foreground">{title}</p>
      <p className="mt-1 text-xs font-medium text-foreground">{location ?? 'Location not provided'}</p>
      {date && <p className="mt-0.5 text-xs text-muted-foreground">{date}</p>}
    </div>
  );
}

function TripLegCard({ leg, number, label }: { leg: Record<string, unknown>; number: number; label: string }) {
  const startLocation = travelLocationValue(leg.startLocation ?? leg.start ?? leg.departureLocation);
  const endLocation = travelLocationValue(leg.endLocation ?? leg.end ?? leg.arrivalLocation);
  const startDate = travelDetailScalar(leg.startDate ?? leg.departureDate ?? leg.departureTime);
  const endDate = travelDetailScalar(leg.endDate ?? leg.arrivalDate ?? leg.arrivalTime);
  const fields = travelDetailFields(leg, [
    'startLocation', 'start', 'departureLocation', 'endLocation', 'end', 'arrivalLocation',
    'startDate', 'departureDate', 'departureTime', 'endDate', 'arrivalDate', 'arrivalTime',
  ]);
  return (
    <section aria-label={`${label} leg ${number}`} className="rounded-md border bg-card p-3">
      <h6 className="text-xs font-semibold text-foreground">Leg {number}</h6>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        <TripEndpointCard title="Start" location={startLocation} date={startDate} />
        <TripEndpointCard title="End" location={endLocation} date={endDate} />
      </div>
      {fields.length > 0 && <TravelRequestFieldList fields={fields} label={`Leg ${number} fields`} />}
    </section>
  );
}

function TripDataSections({ data, label }: { data: unknown; label: string }) {
  if (!isTravelDetailRecord(data)) return null;
  const rawSegments = data.segments ?? data.segment;
  const segments = Array.isArray(rawSegments)
    ? rawSegments.filter(isTravelDetailRecord)
    : isTravelDetailRecord(rawSegments)
      ? [rawSegments]
      : rawSegments === undefined || rawSegments === null || rawSegments === ''
        ? []
        : [{ segment: rawSegments }];
  const tripFields = travelDetailFields(data, ['segments', 'segment', 'legs']);
  return (
    <div className="mt-3 space-y-3">
      {tripFields.length > 0 && <TravelRequestFieldList fields={tripFields} label={`${label} fields`} />}
      {segments.map((segment, segmentIndex) => {
        const legs = Array.isArray(segment.legs) ? segment.legs.filter(isTravelDetailRecord) : [];
        const segmentFields = travelDetailFields(segment, ['legs']);
        return (
          <section key={`${label}:segment:${segmentIndex}`} aria-label={`${label} segment ${segmentIndex + 1}`} className="rounded-md border bg-muted/20 p-3">
            <h5 className="text-xs font-semibold text-foreground">Segment {segmentIndex + 1}</h5>
            {segmentFields.length > 0 && <TravelRequestFieldList fields={segmentFields} label={`Trip segment ${segmentIndex + 1} fields`} />}
            {legs.length > 0 && <div className="mt-3 space-y-3">{legs.map((leg, legIndex) => <TripLegCard key={`${label}:segment:${segmentIndex}:leg:${legIndex}`} leg={leg} number={legIndex + 1} label={`${label} segment ${segmentIndex + 1}`} />)}</div>}
          </section>
        );
      })}
    </div>
  );
}

function ExpectedExpenseCard({ expense, ordinal, requestId }: { expense: TravelRequestExpectedExpenseV4; ordinal: number; requestId: string }) {
  const record = expense as Record<string, unknown>;
  const summary = [
    { label: 'Expense type', value: travelDetailName(record.expenseType) },
    { label: 'Vendor', value: travelDetailName(record.vendor) },
    { label: 'Transaction date', value: travelDetailScalar(record.transactionDate) },
    { label: 'Amount', value: travelDetailMoney(record.transactionAmount ?? record.amount ?? record.expectedAmount) },
    { label: 'Approved amount', value: travelDetailMoney(record.approvedAmount) },
    { label: 'Posted amount', value: travelDetailMoney(record.postedAmount) },
  ].flatMap(({ label, value }) => value ? [{ label, value }] : []);
  const allocations = Array.isArray(record.allocations) ? record.allocations.filter(isTravelDetailRecord) : [];
  const tripData = record.tripData;
  return (
    <div className="rounded-md border p-3">
      <h4 className="text-xs font-medium text-foreground">Expected expense {ordinal}</h4>
      {summary.length > 0 && <TravelRequestFieldList fields={summary} label={`Expected expense ${ordinal} fields`} />}
      {allocations.map((allocation, allocationIndex) => {
        const fields = travelDetailFields(allocation);
        return fields.length > 0 ? (
          <section key={`${requestId}:expense:${ordinal}:allocation:${allocationIndex}`} aria-label={`Expected expense ${ordinal} allocation ${allocationIndex + 1}`} className="mt-3 rounded-md border bg-muted/20 p-3">
            <h5 className="text-xs font-semibold text-foreground">Allocation {allocationIndex + 1}</h5>
            <TravelRequestFieldList fields={fields} label={`Expected expense ${ordinal} allocation ${allocationIndex + 1} fields`} />
          </section>
        ) : null;
      })}
      <TripDataSections data={tripData} label={`Expected expense ${ordinal} trip data`} />
    </div>
  );
}

function TravelRequestCard({
  requestId,
  request,
  expectedExpensesLoading,
  expectedExpenses,
  expenseFailures,
  index,
}: {
  requestId: string;
  request: TravelRequestV4;
  expectedExpensesLoading: boolean;
  expectedExpenses: Array<{ id: string; ordinal: number; expense: TravelRequestExpectedExpenseV4 }>;
  expenseFailures: Array<{ id: string; error: string }>;
  index: number;
}) {
  const summary = travelRequestSummary(request);
  const allFields = travelRequestAllFields(request);
  const customFields = travelRequestCustomFields(request);
  const expenseCount = travelRequestExpenseReferences(request).length;
  const tripData = request.tripData ?? request.itinerary;
  const tripSegmentCount = isTravelDetailRecord(tripData) && Array.isArray(tripData.segments)
    ? tripData.segments.length
    : 1;
  return (
    <li className="rounded-lg border bg-card p-4 shadow-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold text-foreground">{request.name?.trim() || `Travel request ${index + 1}`}</h3>
      </div>
      <dl className="mt-3 grid gap-x-6 gap-y-3 sm:grid-cols-2">
        {summary.map((field) => (
          <div key={field.label} className="min-w-0">
            <dt className="text-xs text-muted-foreground">{field.label}</dt>
            <dd className="mt-0.5 break-words text-sm text-foreground">{field.value}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-4 space-y-3">
        {allFields.length > 0 && (
          <TravelRequestSection title="All fields" count={allFields.length} requestNumber={index + 1}>
            <TravelRequestFieldList fields={allFields} label={`All fields for travel request ${index + 1}`} />
          </TravelRequestSection>
        )}
        {customFields.length > 0 && (
          <TravelRequestSection title="Custom fields" count={customFields.length} requestNumber={index + 1}>
            <TravelRequestCustomFields fields={customFields} requestNumber={index + 1} />
          </TravelRequestSection>
        )}
        {isTravelDetailRecord(tripData) && (
          <TravelRequestSection title="Trip data" count={tripSegmentCount} requestNumber={index + 1}>
            <TripDataSections data={tripData} label={`Travel request ${index + 1} trip data`} />
          </TravelRequestSection>
        )}
        {(expectedExpensesLoading || expectedExpenses.length > 0 || expenseFailures.length > 0) && (
          <TravelRequestSection title="Expected expenses" count={expenseCount} requestNumber={index + 1}>
            <div className="mt-3 space-y-3">
              {expectedExpensesLoading && (
                <p className="text-xs text-muted-foreground" role="status">Loading expected expenses…</p>
              )}
              {expectedExpenses.map(({ id, ordinal, expense }) => (
                <ExpectedExpenseCard key={`${requestId}:expense:${ordinal}:${id}`} expense={expense} ordinal={ordinal} requestId={requestId} />
              ))}
              {expenseFailures.map((failure, failureIndex) => (
                <p key={`${requestId}:failure:${failureIndex}:${failure.id}`} className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200" role="alert">
                  <span className="font-mono">{failure.id}</span>: {failure.error}
                </p>
              ))}
            </div>
          </TravelRequestSection>
        )}
      </div>
    </li>
  );
}

function TravelRequestsList({
  items,
  failures,
  loading,
  error,
}: {
  items: Array<{
    requestId: string;
    request: TravelRequestV4;
    expectedExpensesLoading: boolean;
    expectedExpenses: Array<{ id: string; ordinal: number; expense: TravelRequestExpectedExpenseV4 }>;
    expenseFailures: Array<{ id: string; error: string }>;
  }>;
  failures: Array<{ requestId: string; error: string }>;
  loading: boolean;
  error: string | null;
}) {
  if (loading) return <p className="py-8 text-center text-sm text-muted-foreground" role="status">Loading associated travel requests…</p>;
  if (error) {
    return <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200" role="alert">Travel Request associations are unavailable: {error}</p>;
  }
  return (
    <ol className="max-h-[68vh] space-y-3 overflow-auto pr-1" aria-label="Associated travel request list">
      {items.map((item, index) => (
        <TravelRequestCard key={item.requestId} {...item} index={index} />
      ))}
      {failures.map((failure) => (
        <li key={failure.requestId} className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200" role="alert">
          <span className="font-mono">{failure.requestId}</span>: {failure.error}
        </li>
      ))}
    </ol>
  );
}

function ReportDetailsPanel({
  onViewFormFields,
  onViewApiDetails,
  entityId,
  report,
  fillHeight = false,
  entriesResult,
  entriesLoading,
  entriesError,
  reportV4,
  ownerUserId,
  reportV4Loading,
  reportV4Error,
  reportExceptions,
  reportExceptionsLoading,
  reportExceptionsError,
  reportComments,
  reportCommentsLoading,
  reportCommentsError,
  travelRequestCount,
  travelRequestsLoading,
  travelRequestsError,
  references,
  onRetrieveEntries,
  onViewEntries,
  onViewExceptions,
  onViewComments,
  onViewTravelRequests,
  onViewImage,
}: {
  entityId: string;
  report: ExpenseReport | null;
  fillHeight?: boolean;
  entriesResult: EntriesResult | null;
  entriesLoading: boolean;
  entriesError: string | null;
  reportV4: ExpenseReportV4 | null;
  ownerUserId: string | null;
  reportV4Loading: boolean;
  reportV4Error: string | null;
  reportExceptions: ReportExceptionV4[] | null;
  reportExceptionsLoading: boolean;
  reportExceptionsError: string | null;
  reportComments: ReportCommentV4[] | null;
  reportCommentsLoading: boolean;
  reportCommentsError: string | null;
  travelRequestCount: number;
  travelRequestsLoading: boolean;
  travelRequestsError: string | null;
  references: ReportReferences;
  onRetrieveEntries: (report: ExpenseReport) => void;
  onViewEntries: () => void;
  onViewExceptions: () => void;
  onViewComments: () => void;
  onViewTravelRequests: () => void;
  onViewImage: (report: ExpenseReport) => void;
  onViewFormFields: () => void;
  onViewApiDetails: () => void;
}) {
  const [labelWidth, setLabelWidth] = useState(180);
  const policyName = report?.PolicyID ? references.policyNameById.get(report.PolicyID) : undefined;
  const ownerId = ownerUserId?.trim();
  const ownerLoginId = report?.OwnerLoginID?.trim();
  const ownerName = report?.OwnerName?.trim();
  return (
    <aside aria-label="Report details" className={`flex min-w-0 flex-col overflow-hidden rounded-lg border bg-card ${fillHeight ? 'h-full min-h-0' : 'min-h-[360px] xl:min-h-0'}`}>
      {!report ? (
        <div className="flex min-h-56 flex-1 flex-col items-center justify-center p-6 text-center">
          <h2 className="text-base font-semibold">No report selected</h2>
          <p className="mt-1 max-w-sm text-sm text-muted-foreground">
            Choose a report from the search results to inspect its header details.
          </p>
        </div>
      ) : (
        <>
          <header className="min-w-0 shrink-0 border-b bg-card">
            <div className="min-w-0 space-y-1 px-4 py-3">
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <h2 className="text-sm font-semibold leading-5 text-foreground [overflow-wrap:anywhere]">{report.Name ?? 'Unnamed report'}</h2>
                <p className="break-all font-mono text-[10px] text-muted-foreground">{report.ID}</p>
              </div>
              <p aria-label="Report owner" className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-[11px] text-muted-foreground">
                {ownerName && (ownerId || ownerLoginId) ? (
                  <button
                    type="button"
                    aria-label={`View profile for ${ownerName}`}
                    className="rounded-sm text-left font-medium text-primary underline decoration-primary/40 underline-offset-2 [overflow-wrap:anywhere] hover:text-primary/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                    onClick={() => openUserProfile({ entityId, userId: ownerId, loginId: ownerLoginId, displayName: ownerName })}
                  >
                    {ownerName}
                  </button>
                ) : <span className="text-foreground [overflow-wrap:anywhere]">{ownerName || 'Unknown owner'}</span>}
                <span aria-hidden="true">·</span>
                <span className="break-all font-mono text-foreground">{report.OwnerLoginID || 'Login ID unavailable'}</span>
                <span aria-hidden="true">·</span>
                {/* The owner UUID comes from the Identity v4 lookup that Reports v4 enrichment already performs. */}
                <span className="break-all font-mono text-foreground">
                  {ownerUserId ?? (reportV4Loading ? 'Resolving UUID…' : 'UUID unavailable')}
                </span>
              </p>
            </div>
            <div role="group" aria-label="Report actions" className="flex min-w-0 flex-wrap items-center gap-2 border-t px-4 py-3 [&>button]:max-w-full [&>button]:shrink-0">
              <Button type="button" size="sm" variant="outline" onClick={onViewFormFields}>Header form fields</Button>
              <Button type="button" size="sm" variant="outline" onClick={onViewApiDetails}>API details</Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onViewImage(report)}
              >
                View image
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={onViewTravelRequests}
                disabled={travelRequestsLoading || (!travelRequestCount && !travelRequestsError)}
                title={travelRequestsError ?? undefined}
              >
                {travelRequestsLoading ? 'Travel requests…' : `Travel requests${travelRequestCount ? ` (${travelRequestCount})` : ''}`}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={onViewExceptions}
                disabled={reportExceptionsLoading || !reportExceptions?.length}
                title={reportExceptionsError ?? undefined}
              >
                {reportExceptionsLoading ? 'Exceptions…' : `Exceptions${reportExceptions?.length ? ` (${reportExceptions.length})` : ''}`}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={onViewComments}
                disabled={reportCommentsLoading || !reportComments?.length}
                title={reportCommentsError ?? undefined}
              >
                {reportCommentsLoading ? 'Comments…' : `Comments${reportComments?.length ? ` (${reportComments.length})` : ''}`}
              </Button>
              {entriesResult ? (
                <Button
                  type="button"
                  size="sm"
                  onClick={onViewEntries}
                  className="bg-blue-600 text-white shadow-sm hover:bg-blue-700 active:bg-blue-800"
                >
                  View entries ({entriesResult.entries.length})
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => onRetrieveEntries(report)}
                  loading={entriesLoading}
                  className="bg-blue-600 text-white shadow-sm hover:bg-blue-700 active:bg-blue-800"
                >
                  {entriesLoading ? 'Loading…' : 'Retrieve entries'}
                </Button>
              )}
              {entriesResult && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => onRetrieveEntries(report)}
                  loading={entriesLoading}
                  aria-label="Refresh entries"
                  title="Refresh entries"
                >
                  {!entriesLoading && 'Refresh'}
                </Button>
              )}
            </div>
          </header>
          <div aria-label="Scrollable report details" className="min-h-0 flex-1 space-y-4 overflow-auto p-4" style={detailWidthStyle(labelWidth)}>
            <div role="group" aria-label="Report status and field controls" className="flex min-w-0 flex-wrap items-center justify-between gap-3">
              <div role="group" aria-label="Report statuses" className="flex min-w-0 flex-wrap items-center gap-1.5 [overflow-wrap:anywhere]">
                {report.ApprovalStatusName && <Badge tone={report.ApprovalStatusCode === 'A_APPR' ? 'success' : 'primary'}>{report.ApprovalStatusName}</Badge>}
                {report.PaymentStatusName && <Badge tone={report.PaymentStatusCode === 'P_PAID' ? 'success' : 'muted'}>{report.PaymentStatusName}</Badge>}
                {report.EverSentBack && <Badge tone="warning">Sent back</Badge>}
              </div>
              <div className="ml-auto shrink-0">
                <FieldWidthControl value={labelWidth} onChange={setLabelWidth} />
              </div>
            </div>
            {reportV4Loading && (
              <p className="rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-700 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-200" role="status">
                Loading additional fields from Reports v4…
              </p>
            )}
            {reportV4Error && (
              <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200" role="status">
                Reports v4 enrichment unavailable: {reportV4Error}
              </p>
            )}
            {entriesError && (
              <p className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive" role="alert">
                {entriesError}
              </p>
            )}
            <ReportHeaderFormSection key={`${report.ID}-form`} report={report} reportV4={reportV4} entityId={entityId} policyName={policyName} />
          </div>
        </>
      )}
    </aside>
  );
}

function ReportApiDetails({ report, reportV4, references }: { report: ExpenseReport; reportV4: ExpenseReportV4 | null; references: ReportReferences }) {
  const submitterId = reportV4?.submitterId?.trim() || undefined;
  const submitterReferences = useResolvedUserReferences([submitterId]);
  const submitterResolution = submitterId ? submitterReferences.get(submitterId) : undefined;
  const submitterLogin = submitterId
    ? submitterResolution?.profile?.userName
      ?? (submitterResolution ? 'Login ID unavailable' : 'Resolving login ID…')
    : undefined;
  const policyName = report.PolicyID ? references.policyNameById.get(report.PolicyID) : undefined;
  const v4Sections = reportV4 ? reportV4OnlySections(report, reportV4) : [];
  const v4FieldsFor = (title: string) => (v4Sections.find((section) => section.title === title)?.fields ?? [])
    .filter((field) => !(title === 'Policy & workflow' && field.label === 'Policy name' && policyName));
  const v3OtherFields = reportV3RemainingFields(report);
  const v4OtherFields = v4FieldsFor('Other fields');
  const reportV4CustomIds = new Set((reportV4?.customData ?? []).flatMap((field) => field.id ? [field.id.toLowerCase()] : []));
  return (
    <div className="space-y-4" style={detailWidthStyle(180)}>
      <dl className="grid grid-cols-2 gap-3 rounded-md bg-muted/35 p-3 sm:grid-cols-4">
        <SummaryMetric label="Total" value={fmtAmount(report.Total, report.CurrencyCode)} />
        <SummaryMetric label="Claimed" value={fmtAmount(report.TotalClaimedAmount, report.CurrencyCode)} />
        <SummaryMetric label="Owner" value={report.OwnerName ?? report.OwnerLoginID} />
        <SummaryMetric label="Submitted" value={fmtDate(report.SubmitDate)} />
      </dl>

      <CollapsibleDetailSection key={`${report.ID}-people`} title="People & scope" defaultOpen>
        <dl className="grid gap-1.5">
          <Field label="Owner" value={report.OwnerName} source="v3" />
          <Field label="Owner login ID" value={report.OwnerLoginID} mono source="v3" />
          <Field label="Approver" value={report.ApproverName} source="v3" />
          <Field label="Approver login" value={report.ApproverLoginID} mono source="v3" />
          <Field label="Submitter login ID" value={submitterLogin} mono source="v4" />
          <Field label="Country" value={countryLabel(report.Country)} />
          <Field label="Subdivision" value={subdivisionLabel(report.CountrySubdivision)} />
          {v4FieldsFor('People & scope').map((field) => <Field key={`v4-${field.label}`} {...field} source="v4" />)}
        </dl>
      </CollapsibleDetailSection>
      <CollapsibleDetailSection key={`${report.ID}-amounts`} title="Amounts">
        <dl className="grid gap-1.5">
          <Field label="Total" value={fmtAmount(report.Total, report.CurrencyCode)} />
          <Field label="Claimed" value={fmtAmount(report.TotalClaimedAmount, report.CurrencyCode)} />
          <Field label="Approved amount" value={fmtAmount(report.TotalApprovedAmount, report.CurrencyCode)} />
          <Field label="Due employee" value={fmtAmount(report.AmountDueEmployee, report.CurrencyCode)} />
          <Field label="Due company card" value={fmtAmount(report.AmountDueCompanyCard, report.CurrencyCode)} />
          <Field label="Personal amount" value={fmtAmount(report.PersonalAmount, report.CurrencyCode)} />
          {v4FieldsFor('Amounts').map((field) => <Field key={`v4-${field.label}`} {...field} source="v4" />)}
        </dl>
      </CollapsibleDetailSection>
      <CollapsibleDetailSection key={`${report.ID}-policy`} title="Policy & workflow">
        <dl className="grid gap-1.5">
          <Field label="Ledger" value={report.LedgerName} />
          <Field label="Policy ID" value={report.PolicyID} mono />
          {policyName && <Field label="Policy name" value={policyName} />}
          <Field label="Receipts received" value={booleanLabel(report.ReceiptsReceived)} />
          <Field label="Last comment" value={report.LastComment} source="v3" />
          {v4FieldsFor('Policy & workflow').map((field) => <Field key={`v4-${field.label}`} {...field} source="v4" />)}
        </dl>
      </CollapsibleDetailSection>
      <CollapsibleDetailSection key={`${report.ID}-dates`} title="Dates">
        <dl className="grid gap-1.5">
          <Field label="Created" value={fmtDateTime(report.CreateDate)} />
          <Field label="Submitted" value={fmtDateTime(report.SubmitDate)} />
          <Field label="Processing payment" value={fmtDateTime(report.ProcessingPaymentDate)} source="v3" />
          <Field label="Paid date" value={fmtDateTime(report.PaidDate)} source="v3" />
          <Field label="Last modified" value={fmtDateTime(report.LastModifiedDate)} source="v3" />
          <Field label="User-defined date" value={fmtDate(report.UserDefinedDate)} />
          {v4FieldsFor('Dates').map((field) => <Field key={`v4-${field.label}`} {...field} source="v4" />)}
        </dl>
      </CollapsibleDetailSection>
      {(customFields(report).length > 0 || v4FieldsFor('Custom fields').length > 0) && <CollapsibleDetailSection key={`${report.ID}-custom`} title="Custom fields">
        <dl className="grid gap-1.5">
          {customFields(report).map((field) => {
            const customId = field.label.replace(/\s+/g, '').toLowerCase();
            return <Field key={field.label} {...field} source={reportV4 && !reportV4CustomIds.has(customId) ? 'v3' : undefined} />;
          })}
          {v4FieldsFor('Custom fields').map((field) => <Field key={`v4-${field.label}`} {...field} source="v4" />)}
        </dl>
      </CollapsibleDetailSection>}
          {(v3OtherFields.length > 0 || v4OtherFields.length > 0) && <CollapsibleDetailSection key={`${report.ID}-other`} title="Other fields">
            <dl className="grid gap-1.5" aria-label="Report other fields">
              {v3OtherFields.map((field) => <Field key={`v3-${field.key}`} label={field.label} value={field.value} source="v3" />)}
              {v4OtherFields.map((field) => <Field key={`v4-${field.label}`} {...field} source="v4" />)}
            </dl>
          </CollapsibleDetailSection>}
    </div>
  );
}

function ReportImageViewer({
  report,
  imageUrl,
  contentType,
  loading,
  error,
  onClose,
}: {
  report: ExpenseReport | null;
  imageUrl: string | null;
  contentType: string;
  loading: boolean;
  error: string | null;
  onClose: () => void;
}) {
  const reportName = report?.Name ?? 'Unnamed report';
  return (
    <Modal
      open={Boolean(report)}
      onClose={onClose}
      title="Report image"
      description={report ? `${reportName} · ${report.ID}` : undefined}
      width="max-w-6xl"
      footer={<Button type="button" size="sm" onClick={onClose} aria-label="Close report image viewer">Close</Button>}
    >
      <div className="flex h-[72vh] min-h-[420px] items-center justify-center overflow-hidden rounded-lg border bg-muted/20">
        {loading ? (
          <div className="max-w-sm px-6 text-center" role="status">
            <svg className="mx-auto h-7 w-7 animate-spin text-primary" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
              <path className="opacity-90" fill="currentColor" d="M4 12a8 8 0 0 1 8-8v3a5 5 0 0 0-5 5H4z" />
            </svg>
            <p className="mt-3 text-sm font-medium text-foreground">Loading report image…</p>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">
              Downloading the file from Concur Image v1. Large report files may take a little longer.
            </p>
          </div>
        ) : error ? (
          <div className="max-w-lg rounded-md border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive" role="alert">
            Report image unavailable: {error}
          </div>
        ) : imageUrl && contentType.startsWith('image/') ? (
          <img src={imageUrl} alt={`Report image for ${reportName}`} className="h-full w-full object-contain" />
        ) : imageUrl ? (
          <object
            data={imageUrl}
            type={contentType || 'application/pdf'}
            aria-label={`Report image for ${reportName}`}
            className="h-full w-full bg-background"
          >
            <p className="p-6 text-center text-sm text-muted-foreground">
              This browser cannot display the report image file.{' '}
              <a href={imageUrl} target="_blank" rel="noreferrer" className="font-medium text-primary underline-offset-4 hover:underline">
                Open report image
              </a>
            </p>
          </object>
        ) : null}
      </div>
    </Modal>
  );
}

/** Non-empty OrgUnit1-6 / Custom1-40 fields, in stable order, with the field type when set. */
function customFields(record: ExpenseReport | ExpenseEntry): { label: string; value: string; type?: string }[] {
  const out: { label: string; value: string; type?: string }[] = [];
  for (let i = 1; i <= 6; i += 1) {
    const f = record[`OrgUnit${i}`];
    if (f?.Value) out.push({ label: `Org unit ${i}`, value: f.Code ? `${f.Value} (${f.Code})` : f.Value, type: customFieldTypeCode(f.Type) });
  }
  for (let i = 1; i <= 40; i += 1) {
    const f = record[`Custom${i}`];
    if (f?.Value) out.push({ label: `Custom ${i}`, value: f.Code ? `${f.Value} (${f.Code})` : f.Value, type: customFieldTypeCode(f.Type) });
  }
  return out;
}

/* ── Entries focused workspace ─────────────────────────────────────── */

function expenseLookupKey(id: string | null | undefined): string | undefined {
  return id?.trim().toLowerCase() || undefined;
}

function EntrySignal({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center text-foreground/70"
    >
      {children}
    </span>
  );
}

function EntriesWorkspace({
  entityId,
  report,
  result,
  references,
  reportExceptions,
  reportExceptionsLoading,
  reportExceptionsError,
  reportComments,
  reportCommentsLoading,
  reportCommentsError,
  travelRequestCount,
  travelRequestsLoading,
  travelRequestsError,
  refreshing,
  onBack,
  onViewHeader,
  onViewComments,
  onViewExceptions,
  onViewTravelRequests,
  onRefreshEntries,
}: {
  entityId: string;
  report: ExpenseReport;
  result: EntriesResult;
  references: ReportReferences;
  reportExceptions: ReportExceptionV4[] | null;
  reportExceptionsLoading: boolean;
  reportExceptionsError: string | null;
  reportComments: ReportCommentV4[] | null;
  reportCommentsLoading: boolean;
  reportCommentsError: string | null;
  travelRequestCount: number;
  travelRequestsLoading: boolean;
  travelRequestsError: string | null;
  refreshing: boolean;
  onBack: () => void;
  onViewHeader: () => void;
  onViewComments: () => void;
  onViewExceptions: () => void;
  onViewTravelRequests: () => void;
  onRefreshEntries: () => void;
}) {
  const [selectedEntryId, setSelectedEntryId] = useState<string | null>(() => result.entries[0]?.ID ?? null);
  const entryColumns = useColumnWidths(ENTRY_COLUMN_WIDTHS);
  const entryListScrollRef = useRef<HTMLDivElement>(null);
  const [entryListScroll, setEntryListScroll] = useState({ offset: 0, max: 0 });
  const reportName = report.Name ?? 'report';
  const entries = result.entries;
  const selected = entries.find((e) => e.ID === selectedEntryId) ?? null;

  // Expenses v4: all expenses for this report, indexed by v4 expenseId for lookup.
  const [expensesById, setExpensesById] = useState<Record<string, ExpenseV4>>({});
  const [expensesLoading, setExpensesLoading] = useState(false);
  const [expensesError, setExpensesError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setExpensesById({});
    setExpensesError(null);
    const loginId = report.OwnerLoginID?.trim();
    if (!loginId) {
      setExpensesLoading(false);
      setExpensesError('Expenses v4 requires the report owner login ID.');
      return;
    }
    setExpensesLoading(true);
    void resolveIdentityUserIdV4(loginId)
      .then((userId) => fetchReportExpensesV4(report.ID, userId))
      .then((expenses) => {
        if (cancelled) return;
        const index: Record<string, ExpenseV4> = {};
        for (const expense of expenses) {
          const id = expenseLookupKey(expense.expenseId);
          if (id) index[id] = expense;
        }
        setExpensesById(index);
      })
      .catch((err) => {
        if (!cancelled) setExpensesError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setExpensesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [report.ID, report.OwnerLoginID]);

  const selectedExpenseKey = expenseLookupKey(selected?.ExpenseID);
  const selectedExpense = selectedExpenseKey ? expensesById[selectedExpenseKey] : undefined;
  const updateEntryListScroll = useCallback(() => {
    const element = entryListScrollRef.current;
    if (!element) return;
    const max = Math.max(0, element.scrollWidth - element.clientWidth);
    const offset = Math.min(element.scrollLeft, max);
    setEntryListScroll((current) => current.offset === offset && current.max === max ? current : { offset, max });
  }, []);

  const syncEntryListLayout = useCallback(() => {
    const element = entryListScrollRef.current;
    if (!element) return;
    if (element.clientWidth > 0) {
      entryColumns.setWidths(fitEntryColumnsToListWidth(element.clientWidth));
    }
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
  }, [entries.length, syncEntryListLayout, updateEntryListScroll]);

  useEffect(() => {
    updateEntryListScroll();
  }, [entryColumns.totalWidth, updateEntryListScroll]);

  return (
    <section aria-label={`Expense entries for ${reportName}`} className="space-y-3">
      <div className="overflow-hidden rounded-lg border bg-card">
        <div className="flex flex-wrap items-center gap-3 px-4 py-3">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={onBack}
            className="shrink-0"
          >
            Back to reports
          </Button>
          <div className="min-w-0 flex-1 border-l pl-3">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h2 className="truncate text-base font-semibold text-foreground">{reportName}</h2>
              <span className="font-mono text-[10px] text-muted-foreground">{report.ID}</span>
              {report.ApprovalStatusName && <Badge tone={report.ApprovalStatusCode === 'A_APPR' ? 'success' : 'primary'}>{report.ApprovalStatusName}</Badge>}
              {report.PaymentStatusName && <Badge tone={report.PaymentStatusCode === 'P_PAID' ? 'success' : 'muted'}>{report.PaymentStatusName}</Badge>}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {report.OwnerName ?? report.OwnerLoginID ?? 'Unknown owner'} · {entries.length} {entries.length === 1 ? 'entry' : 'entries'}
            </p>
          </div>
          <p className="shrink-0 text-xl font-semibold tabular-nums text-foreground">{fmtAmount(report.Total, report.CurrencyCode)}</p>
        </div>
        <nav aria-label="Report actions" className="flex flex-wrap items-center gap-1.5 border-t bg-muted/20 px-4 py-2">
          <Button type="button" size="sm" variant="ghost" onClick={onViewHeader} className="h-7 px-2.5 text-[11px]">
            Report header
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={onViewComments}
            disabled={reportCommentsLoading || (!reportComments?.length && !reportCommentsError)}
            title={reportCommentsError ?? undefined}
            className="h-7 px-2.5 text-[11px]"
          >
            {reportCommentsLoading ? 'Comments…' : `Comments${reportComments?.length ? ` (${reportComments.length})` : ''}`}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={onViewExceptions}
            disabled={reportExceptionsLoading || (!reportExceptions?.length && !reportExceptionsError)}
            title={reportExceptionsError ?? undefined}
            className="h-7 px-2.5 text-[11px]"
          >
            {reportExceptionsLoading ? 'Exceptions…' : `Exceptions${reportExceptions?.length ? ` (${reportExceptions.length})` : ''}`}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={onViewTravelRequests}
            disabled={travelRequestsLoading || (!travelRequestCount && !travelRequestsError)}
            title={travelRequestsError ?? undefined}
            className="h-7 px-2.5 text-[11px]"
          >
            {travelRequestsLoading ? 'Associated requests…' : `Associated requests${travelRequestCount ? ` (${travelRequestCount})` : ''}`}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={onRefreshEntries}
            loading={refreshing}
            className="ml-auto h-7 px-2.5 text-[11px]"
          >
            {refreshing ? 'Refreshing…' : 'Refresh entries'}
          </Button>
        </nav>
        {(reportCommentsError || reportExceptionsError || travelRequestsError) && (
          <p className="border-t bg-amber-50 px-4 py-2 text-[11px] text-amber-800 dark:bg-amber-950/40 dark:text-amber-200" role="status">
            Some report-level information is unavailable. Hover its action for details.
          </p>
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
            <span className="text-xs text-muted-foreground">{entries.length}{result.hasMore ? '+' : ''}</span>
          </header>
          {entries.length === 0 ? (
            <p className="flex flex-1 items-center justify-center px-4 py-8 text-center text-sm text-muted-foreground">
              No entries recorded for this report.
            </p>
          ) : (
            <>
            <div ref={entryListScrollRef} aria-label="Scrollable entry list" className="entry-list-scroll min-h-0 flex-1 overflow-x-scroll overflow-y-auto">
              <table
                className="table-fixed text-sm"
                aria-label={`Entries for ${reportName}`}
                style={{ width: entryColumns.totalWidth, minWidth: '100%' }}
              >
                <colgroup>
                  {entryColumns.widths.map((width, index) => <col key={ENTRY_COLUMNS[index]} style={{ width }} />)}
                </colgroup>
                <thead className="sticky top-0 z-10">
                  <tr className="border-b bg-muted text-left text-[11px] font-medium text-muted-foreground">
                    {ENTRY_COLUMNS.map((label, index) => (
                      <th
                        key={label}
                        scope="col"
                        className={`relative px-3 py-2 ${label === 'Amount' ? 'text-right' : ''}`}
                      >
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
                  {entries.map((entry) => {
                    const isSelected = entry.ID === selectedEntryId;
                    const typeLabel = entry.ExpenseTypeName ?? entry.ExpenseTypeCode ?? entry.ID;
                    const selectEntry = () => setSelectedEntryId(entry.ID);
                    // Attendee counts come with the report-wide Expenses v4
                    // load, so v3's HasAttendees keeps the marker visible while
                    // that request is still in flight.
                    const entryExpense = expensesById[expenseLookupKey(entry.ExpenseID) ?? ''];
                    const attendeeCount = entryExpense?.attendeeCount ?? 0;
                    const hasAttendees = attendeeCount > 0 || Boolean(entry.HasAttendees) || Boolean(entryExpense?.hasAttendees);
                    const hasSignals = entry.IsPersonal || entry.HasExceptions || entry.HasComments || entry.HasImage || hasAttendees;
                    return (
                      <tr
                        key={entry.ID}
                        aria-selected={isSelected}
                        className={`border-b last:border-0 hover:bg-accent/40 ${isSelected ? 'bg-blue-50/80 dark:bg-blue-950/35' : ''}`}
                      >
                        <td className={`border-l-2 px-3 py-2.5 text-xs tabular-nums text-muted-foreground ${isSelected ? 'border-l-primary' : 'border-l-transparent'}`}>
                          <div className="flex min-w-0 flex-col items-start gap-1">
                            <button
                              type="button"
                              aria-label={`View entry ${typeLabel} details from date`}
                              onClick={selectEntry}
                              className="shrink-0 whitespace-nowrap rounded-sm text-left transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                              {fmtDate(entry.TransactionDate) ?? '—'}
                            </button>
                            {hasSignals && (
                              <span className="flex shrink-0 flex-nowrap items-center gap-0.5">
                                {entry.IsPersonal && (
                                  <EntrySignal label="Personal">
                                    <UserCircleIcon aria-hidden="true" size={14} weight="fill" />
                                  </EntrySignal>
                                )}
                                {entry.HasExceptions && (
                                  <EntrySignal label="Exception">
                                    <WarningCircleIcon aria-hidden="true" size={14} weight="fill" />
                                  </EntrySignal>
                                )}
                                {entry.HasComments && (
                                  <EntrySignal label="Comments">
                                    <ChatCircleDotsIcon aria-hidden="true" size={14} weight="fill" />
                                  </EntrySignal>
                                )}
                                {entry.HasImage && (
                                  <EntrySignal label="Receipt image">
                                    <ImageSquareIcon aria-hidden="true" size={14} weight="fill" />
                                  </EntrySignal>
                                )}
                                {hasAttendees && (
                                  // Worded apart from the details header's
                                  // "Attendees (n)" button so the two never
                                  // read as the same control.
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
                            <button
                              type="button"
                              aria-label={`View entry ${typeLabel} details from type`}
                              onClick={selectEntry}
                              className="max-w-full truncate rounded-sm text-left font-medium text-foreground transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                              {typeLabel}
                            </button>
                            <button
                              type="button"
                              aria-label={`View entry ${typeLabel} details from vendor`}
                              onClick={selectEntry}
                              className="max-w-full truncate rounded-sm text-left text-muted-foreground transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                              {entry.VendorDescription ?? entry.VendorListItemName ?? '—'}
                            </button>
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-xs font-medium text-foreground">
                          <div className="flex min-w-0 flex-col items-end gap-0.5">
                            <button
                              type="button"
                              aria-label={`View entry ${typeLabel} details from amount`}
                              onClick={selectEntry}
                              className="max-w-full truncate rounded-sm text-right transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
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
          {result.hasMore && (
            <p className="border-t border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
              The report has more entries than could be fetched — showing the first {entries.length} records.
            </p>
          )}
        </section>
          )}
          detail={(
            <EntryDetails
              entityId={entityId}
              entry={selected}
              references={references}
              reportId={report.ID}
              expenseV4={selectedExpense ?? null}
              expenseV4Loading={expensesLoading}
              expenseV4Error={expensesError}
            />
          )}
        />
      </div>
    </section>
  );
}

function EntryDetails({
  entityId,
  entry,
  references,
  reportId,
  expenseV4,
  expenseV4Loading,
  expenseV4Error,
}: {
  entityId: string;
  entry: ExpenseEntry | null;
  references: ReportReferences;
  reportId: string;
  expenseV4: ExpenseV4 | null;
  expenseV4Loading: boolean;
  expenseV4Error: string | null;
}) {
  const [entryExceptions, setEntryExceptions] = useState<ReportExceptionV4[] | null>(null);
  const [entryExceptionsLoading, setEntryExceptionsLoading] = useState(false);
  const [entryExceptionsError, setEntryExceptionsError] = useState<string | null>(null);
  const [entryExceptionsOpen, setEntryExceptionsOpen] = useState(false);

  const [entryComments, setEntryComments] = useState<ReportCommentV4[] | null>(null);
  const [entryCommentsLoading, setEntryCommentsLoading] = useState(false);
  const [entryCommentsError, setEntryCommentsError] = useState<string | null>(null);
  const [entryCommentsOpen, setEntryCommentsOpen] = useState(false);
  const [apiDetailsOpen, setApiDetailsOpen] = useState(false);
  const [entryCommentLogins, setEntryCommentLogins] = useState<Record<string, string>>({});
  const [labelWidth, setLabelWidth] = useState(144);
  const [apiLabelWidth, setApiLabelWidth] = useState(180);
  const [receiptUrl, setReceiptUrl] = useState<string | null>(null);
  // The downloaded receipt itself, reused for AI analysis so the file is fetched once.
  const [receiptBlob, setReceiptBlob] = useState<Blob | null>(null);
  const [receiptContentType, setReceiptContentType] = useState('application/pdf');
  const [receiptLoading, setReceiptLoading] = useState(false);
  const [receiptError, setReceiptError] = useState<string | null>(null);

  const [entryAttendees, setEntryAttendees] = useState<ExpenseAttendeeV4[] | null>(null);
  const [entryAttendeesLoading, setEntryAttendeesLoading] = useState(false);
  const [entryAttendeesError, setEntryAttendeesError] = useState<string | null>(null);
  const [entryAttendeesOpen, setEntryAttendeesOpen] = useState(false);
  const [noShowAttendeeCount, setNoShowAttendeeCount] = useState(0);
  const attendeeRequestRef = useRef(0);

  const [spendReceipts, setSpendReceipts] = useState<SpendDocumentReceiptResult[] | null>(null);
  const [spendReceiptsLoading, setSpendReceiptsLoading] = useState(false);
  const [spendReceiptsOpen, setSpendReceiptsOpen] = useState(false);
  const spendReceiptsRequestRef = useRef(0);

  const entryId = entry?.ID;
  const expenseUuid = entry?.ExpenseID;
  const hasExceptions = Boolean(entry?.HasExceptions);
  const hasComments = Boolean(entry?.HasComments);
  const attendeeCount = expenseV4?.attendeeCount ?? 0;
  const hasReceipt = Boolean(entry?.HasImage || expenseV4?.receiptImageId || expenseV4?.ereceiptImageId);
  const receiptReferences = expenseReceiptReferences(expenseV4);
  const fetchableReceiptReferences = receiptReferences.filter((reference) => reference.id?.trim());

  useEffect(() => {
    setApiDetailsOpen(false);
  }, [entryId]);

  useEffect(() => {
    spendReceiptsRequestRef.current += 1;
    setSpendReceipts(null);
    setSpendReceiptsLoading(false);
    setSpendReceiptsOpen(false);
  }, [entryId]);

  // Spend Documents v4 is only called when the user opens the receipts view.
  // The image-ID lookup needs the company UUID, so only receipt IDs are used.
  const openSpendReceipts = () => {
    setSpendReceiptsOpen(true);
    if (spendReceipts || spendReceiptsLoading || fetchableReceiptReferences.length === 0) return;
    setSpendReceiptsLoading(true);
    const requestId = ++spendReceiptsRequestRef.current;
    void Promise.allSettled(fetchableReceiptReferences.map((reference) => fetchSpendDocumentReceipt(reference.id ?? '')))
      .then((outcomes) => {
        if (spendReceiptsRequestRef.current !== requestId) return;
        setSpendReceipts(outcomes.map((outcome, index) => ({
          reference: fetchableReceiptReferences[index],
          receipt: outcome.status === 'fulfilled' ? outcome.value : null,
          error: outcome.status === 'rejected'
            ? (outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason))
            : null,
        })));
      })
      .finally(() => {
        if (spendReceiptsRequestRef.current === requestId) setSpendReceiptsLoading(false);
      });
  };

  useEffect(() => {
    attendeeRequestRef.current += 1;
    setEntryAttendees(null);
    setEntryAttendeesError(null);
    setEntryAttendeesLoading(false);
    setEntryAttendeesOpen(false);
    setNoShowAttendeeCount(0);
  }, [entryId]);

  const openAttendees = () => {
    setEntryAttendeesOpen(true);
    if (entryAttendees || entryAttendeesLoading || !reportId || !expenseUuid || attendeeCount <= 0) return;
    setEntryAttendeesLoading(true);
    setEntryAttendeesError(null);
    const requestId = ++attendeeRequestRef.current;
    void fetchExpenseAttendeesV4(reportId, expenseUuid)
      .then((result) => {
        if (attendeeRequestRef.current !== requestId) return;
        setEntryAttendees(result.attendees);
        setNoShowAttendeeCount(result.noShowAttendeeCount);
      })
      .catch((err) => {
        if (attendeeRequestRef.current === requestId) setEntryAttendeesError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (attendeeRequestRef.current === requestId) setEntryAttendeesLoading(false);
      });
  };

  // Load expense-level exceptions only when the v3 entry flags exceptions.
  useEffect(() => {
    let cancelled = false;
    setEntryExceptions(null);
    setEntryExceptionsError(null);
    setEntryExceptionsOpen(false);
    if (!hasExceptions || !reportId || !expenseUuid) {
      setEntryExceptionsLoading(false);
      return;
    }
    setEntryExceptionsLoading(true);
    void fetchExpenseExceptionsV4(reportId, expenseUuid)
      .then((items) => {
        if (!cancelled) setEntryExceptions(items);
      })
      .catch((err) => {
        if (!cancelled) setEntryExceptionsError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setEntryExceptionsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [hasExceptions, reportId, expenseUuid]);

  // Load expense-level comments only when the v3 entry flags comments.
  useEffect(() => {
    let cancelled = false;
    setEntryComments(null);
    setEntryCommentsError(null);
    setEntryCommentsOpen(false);
    setEntryCommentLogins({});
    if (!hasComments || !reportId || !expenseUuid) {
      setEntryCommentsLoading(false);
      return;
    }
    setEntryCommentsLoading(true);
    void fetchExpenseCommentsV4(reportId, expenseUuid)
      .then(async (items) => {
        const userIds = [...new Set(items.flatMap((comment) => [
          comment.author?.employeeUuid?.trim(),
          comment.createdForEmployee?.employeeUuid?.trim(),
        ]).filter((id): id is string => Boolean(id)))];
        const profiles = await Promise.allSettled(userIds.map((id) => getUserProfile(id)));
        if (cancelled) return;
        const loginByUserId: Record<string, string> = {};
        profiles.forEach((profile, index) => {
          if (profile.status === 'fulfilled' && profile.value.userName) {
            loginByUserId[userIds[index]] = profile.value.userName;
          }
        });
        setEntryCommentLogins(loginByUserId);
        setEntryComments(items);
      })
      .catch((err) => {
        if (!cancelled) setEntryCommentsError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setEntryCommentsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [hasComments, reportId, expenseUuid]);

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;
    setReceiptUrl(null);
    setReceiptBlob(null);
    setReceiptError(null);
    if (!entryId || !hasReceipt) {
      setReceiptLoading(false);
      return undefined;
    }
    setReceiptLoading(true);
    void fetchExpenseEntryReceipt(entryId)
      .then((receipt) => {
        if (cancelled) return;
        if (typeof URL.createObjectURL !== 'function') {
          throw new Error('Receipt preview is unavailable in this browser');
        }
        objectUrl = URL.createObjectURL(receipt.blob);
        setReceiptContentType(receipt.contentType);
        setReceiptUrl(objectUrl);
        setReceiptBlob(receipt.blob);
      })
      .catch((err) => {
        if (!cancelled) setReceiptError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setReceiptLoading(false);
      });
    return () => {
      cancelled = true;
      if (objectUrl && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(objectUrl);
    };
  }, [entryId, hasReceipt]);

  if (!entry) {
    return (
      <div role="group" aria-label="Entry details" className="flex min-h-0 items-center justify-center rounded-lg border border-dashed bg-card px-4 py-8 text-center shadow-sm">
        <p className="max-w-xs text-sm text-muted-foreground">Select an entry to see all of its populated fields.</p>
      </div>
    );
  }

  const paymentTypeName = entry.PaymentTypeID ? references.paymentTypeNameById.get(entry.PaymentTypeID) : undefined;
  const locationName = entry.LocationID ? references.locationNameById.get(entry.LocationID) : undefined;
  const formName = entry.FormID ? references.formNameById.get(entry.FormID) : undefined;
  const fields = entryDetailFields(entry);
  const referenceFields: DetailField[] = [
    ...(paymentTypeName ? [{ label: 'Payment type name', value: paymentTypeName, apiKey: 'PaymentTypeName' }] : []),
    ...(locationName ? [{ label: 'Location name', value: locationName, apiKey: 'LocationName' }] : []),
    ...(formName ? [{ label: 'Form name', value: formName, apiKey: 'FormName' }] : []),
  ];
  const v3Sections = entryFieldSections([...fields, ...referenceFields]);
  const v4Sections = expenseV4 ? expenseV4OnlySections(entry, expenseV4) : [];
  const sectionOrder = ['Transaction', 'Amounts', 'Vendor & payment', 'Accounting & controls', 'Custom fields', 'Other fields'];
  const sections = sectionOrder.flatMap((title) => {
    const v3Fields = (v3Sections.find((section) => section.title === title)?.fields ?? [])
      .filter((field) => field.apiKey !== 'ID')
      .map((field) => ({ ...field, source: entryV3FieldSource(field, expenseV4) }));
    const v4Fields: DetailField[] = (v4Sections.find((section) => section.title === title)?.fields ?? [])
      .map((field) => ({ ...field, source: 'v4' as const }));
    const sectionFields = [...v3Fields, ...v4Fields];
    return sectionFields.length > 0 ? [{ title, fields: sectionFields }] : [];
  });
  const allV3Fields = entryV3RawFields(entry);
  return (
    <div role="group" aria-label="Entry details" className="flex min-h-[360px] min-w-0 flex-col overflow-hidden rounded-lg border bg-card xl:min-h-0">
      <header className="border-b bg-card px-4 py-3">
        <div className="flex min-w-0 items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[10px] font-semibold text-muted-foreground">Entry detail</p>
            <h3 className="mt-1 truncate text-sm font-semibold text-foreground">
              {entry.ExpenseTypeName ?? entry.ExpenseTypeCode ?? 'Expense entry'}
            </h3>
            {(entry.VendorDescription || entry.VendorListItemName) && (
              <p className="mt-0.5 truncate text-xs text-muted-foreground">{entry.VendorDescription || entry.VendorListItemName}</p>
            )}
          </div>
          <div className="text-right">
            <p className="text-base font-semibold tabular-nums text-foreground">{fmtAmount(entry.TransactionAmount, entry.TransactionCurrencyCode)}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">{fmtDate(entry.TransactionDate) ?? 'No date'}</p>
          </div>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-1">
          {entry.IsPersonal && (
            <Badge tone="warning">
              <UserCircleIcon aria-hidden="true" size={14} weight="fill" />
              Personal
            </Badge>
          )}
          {entry.HasImage && (
            <Badge tone="muted">
              <ImageSquareIcon aria-hidden="true" size={14} weight="fill" />
              Image
            </Badge>
          )}
          {entry.HasExceptions && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setEntryExceptionsOpen(true)}
              disabled={entryExceptionsLoading || !entryExceptions?.length}
              title={entryExceptionsError ?? undefined}
              className="h-6 gap-1 px-2 text-[11px]"
            >
              <WarningCircleIcon aria-hidden="true" size={14} weight="fill" />
              {entryExceptionsLoading ? 'Exceptions…' : `Exceptions${entryExceptions?.length ? ` (${entryExceptions.length})` : ''}`}
            </Button>
          )}
          {entry.HasComments && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setEntryCommentsOpen(true)}
              disabled={entryCommentsLoading || !entryComments?.length}
              title={entryCommentsError ?? undefined}
              className="h-6 gap-1 px-2 text-[11px]"
            >
              <ChatCircleDotsIcon aria-hidden="true" size={14} weight="fill" />
              {entryCommentsLoading ? 'Comments…' : `Comments${entryComments?.length ? ` (${entryComments.length})` : ''}`}
            </Button>
          )}
          {attendeeCount > 0 && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={openAttendees}
              className="h-6 px-2 text-[11px]"
            >
              Attendees ({attendeeCount})
            </Button>
          )}
          {receiptReferences.length > 0 && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={openSpendReceipts}
              className="h-6 gap-1 px-2 text-[11px]"
            >
              <ReceiptIcon aria-hidden="true" size={14} weight="fill" />
              Spend documents ({receiptReferences.length})
            </Button>
          )}
          <Button type="button" size="sm" variant="outline" onClick={() => setApiDetailsOpen(true)} className="h-6 px-2 text-[11px]">API details</Button>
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
          <ExpenseEntryFormSection key={`${reportId}-${expenseUuid ?? entryId}-${entityId}`} reportId={reportId} entry={entry} expense={expenseV4} entityId={entityId} />
          {hasReceipt && (
            <section aria-label="AI receipt analysis" className="rounded-md border bg-card px-3 py-2.5">
              <h3 className="mb-1.5 text-[11px] font-semibold text-muted-foreground">AI receipt analysis</h3>
              <ReceiptAnalysisPanel entry={entry} expenseV4={expenseV4} receiptBlob={receiptBlob} />
            </section>
          )}
          </div>
        )}
        detail={(
          <ReceiptPreview
            entry={entry}
            expense={expenseV4}
            loading={receiptLoading || expenseV4Loading}
            receiptUrl={receiptUrl}
            receiptContentType={receiptContentType}
            error={receiptError}
          />
        )}
      />

      <Modal
        open={apiDetailsOpen}
        onClose={() => setApiDetailsOpen(false)}
        title="Entry API details"
        description={entry.ExpenseTypeName ?? entry.ExpenseTypeCode ?? 'Expense entry'}
        width="max-w-4xl"
        className="flex max-h-[calc(100vh-2rem)] flex-col"
        bodyClassName="min-h-0 overflow-auto"
        footer={<Button type="button" size="sm" onClick={() => setApiDetailsOpen(false)}>Close</Button>}
      >
        <div className="space-y-4" style={detailWidthStyle(apiLabelWidth)}>
          <div className="flex justify-end">
            <FieldWidthControl value={apiLabelWidth} onChange={setApiLabelWidth} />
          </div>
          <dl className="grid gap-1.5">
            <Field label="Entry ID" value={entry.ID} mono source="v3" />
          </dl>
          {expenseV4Loading && <p className="rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-700 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-200" role="status">Loading additional fields from Expenses v4…</p>}
          {expenseV4Error && <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200" role="status">Expenses v4 enrichment unavailable: {expenseV4Error}</p>}
          {sections.map(({ title, fields: sectionFields }, index) => (
            <CollapsibleDetailSection key={`${entryId}-${title}`} title={title} defaultOpen={index === 0}>
              <dl className="grid gap-1.5" aria-label={`${title} entry fields`}>
                {sectionFields.map((field) => <Field key={`${field.source ?? 'v3'}-${field.label}`} {...field} />)}
              </dl>
            </CollapsibleDetailSection>
          ))}
          <CollapsibleDetailSection key={`${entryId}-all-v3-fields`} title="All Entries v3 fields">
            <dl className="grid gap-1.5" aria-label="All Entries v3 fields">
              {allV3Fields.map((field) => <Field key={field.key} label={field.key} value={field.value} source="v3" />)}
            </dl>
          </CollapsibleDetailSection>
        </div>
      </Modal>

      <Modal
        open={entryExceptionsOpen}
        onClose={() => setEntryExceptionsOpen(false)}
        title="Expense exceptions"
        description={`${entry.ExpenseTypeName ?? entry.ExpenseTypeCode ?? 'Expense entry'} · ${entry.ID}`}
        width="max-w-3xl"
        footer={<Button type="button" size="sm" onClick={() => setEntryExceptionsOpen(false)}>Close</Button>}
      >
        <ReportExceptionsList items={entryExceptions} loading={entryExceptionsLoading} error={entryExceptionsError} />
      </Modal>

      <Modal
        open={entryCommentsOpen}
        onClose={() => setEntryCommentsOpen(false)}
        title="Expense comments"
        description={`${entry.ExpenseTypeName ?? entry.ExpenseTypeCode ?? 'Expense entry'} · ${entry.ID}`}
        width="max-w-3xl"
        footer={<Button type="button" size="sm" onClick={() => setEntryCommentsOpen(false)}>Close</Button>}
      >
        <ReportCommentsList items={entryComments} loading={entryCommentsLoading} error={entryCommentsError} loginByUserId={entryCommentLogins} />
      </Modal>

      <Modal
        open={entryAttendeesOpen}
        onClose={() => setEntryAttendeesOpen(false)}
        title="Expense attendees"
        description={`${entry.ExpenseTypeName ?? entry.ExpenseTypeCode ?? 'Expense entry'} · ${entry.ID}`}
        width="max-w-4xl"
        footer={<Button type="button" size="sm" onClick={() => setEntryAttendeesOpen(false)}>Close</Button>}
      >
        <AttendeesList
          attendees={entryAttendees}
          noShowAttendeeCount={noShowAttendeeCount}
          attendeeTypeNameByCode={references.attendeeTypeNameByCode}
          loading={entryAttendeesLoading}
          error={entryAttendeesError}
        />
      </Modal>

      <Modal
        open={spendReceiptsOpen}
        onClose={() => setSpendReceiptsOpen(false)}
        title="Spend document receipts"
        description={`${entry.ExpenseTypeName ?? entry.ExpenseTypeCode ?? 'Expense entry'} · ${entry.ID}`}
        width="max-w-4xl"
        className="flex max-h-[calc(100vh-2rem)] flex-col"
        bodyClassName="min-h-0 overflow-auto"
        footer={<Button type="button" size="sm" onClick={() => setSpendReceiptsOpen(false)}>Close</Button>}
      >
        <SpendDocumentReceiptsList
          results={spendReceipts}
          loading={spendReceiptsLoading}
          skippedCount={receiptReferences.length - fetchableReceiptReferences.length}
        />
      </Modal>
    </div>
  );
}

/**
 * Ask the browser's PDF viewer to fit each page to the pane width, so the
 * receipt is legible without the reader changing zoom. The fragment is a PDF
 * open parameter; it is ignored for non-PDF payloads and works on blob URLs
 * because fragments never form part of the fetched resource.
 */
export function fitToWidthUrl(url: string, contentType: string): string {
  if (contentType.startsWith('image/')) return url;
  return `${url.split('#')[0]}#zoom=page-width&view=FitH`;
}

function ReceiptPreview({
  entry,
  expense,
  loading,
  receiptUrl,
  receiptContentType,
  error,
}: {
  entry: ExpenseEntry;
  expense: ExpenseV4 | null;
  loading: boolean;
  receiptUrl: string | null;
  receiptContentType: string;
  error: string | null;
}) {
  const receiptImageId = expense?.receiptImageId?.trim();
  const ereceiptImageId = expense?.ereceiptImageId?.trim();
  const hasReceipt = Boolean(entry.HasImage || receiptImageId || ereceiptImageId);
  const isImage = receiptContentType.startsWith('image/');
  const viewerUrl = receiptUrl ? fitToWidthUrl(receiptUrl, receiptContentType) : null;
  const openReceiptViewer = () => {
    if (!viewerUrl) return;
    const viewer = window.open(
      viewerUrl,
      'concur-receipt-viewer',
      'popup=yes,width=1180,height=860,resizable=yes,scrollbars=yes',
    );
    if (viewer) viewer.opener = null;
  };
  return (
    <aside aria-label="Receipt preview" className="min-h-[280px] min-w-0 overflow-auto border-t bg-muted/20 p-4 xl:border-t-0">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-[10px] font-semibold text-muted-foreground">Attachment</p>
          <h3 className="mt-0.5 text-sm font-semibold text-foreground">Receipt</h3>
        </div>
        <div className="flex items-center gap-2">
          {hasReceipt && <Badge tone="success">Available</Badge>}
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={openReceiptViewer}
            disabled={!receiptUrl}
            className="h-7 gap-1 px-2.5 text-[11px]"
          >
            <ImageSquareIcon aria-hidden="true" size={14} weight="fill" />
            Pop out
          </Button>
        </div>
      </div>
      {receiptUrl && viewerUrl ? (
        <div className="mt-3 overflow-hidden rounded-lg border bg-card">
          {isImage ? (
            // A plain image has no zoom state of its own; letting it run at the
            // pane's full width is already the fit-to-width behaviour.
            <img
              src={receiptUrl}
              alt={`Receipt for ${entry.ExpenseTypeName ?? entry.ExpenseTypeCode ?? entry.ID}`}
              className="block h-auto w-full bg-background"
            />
          ) : (
            <object
              data={viewerUrl}
              type={receiptContentType || 'application/pdf'}
              aria-label={`Receipt PDF for ${entry.ExpenseTypeName ?? entry.ExpenseTypeCode ?? entry.ID}`}
              className="aspect-[3/4] min-h-[420px] w-full bg-background"
            >
              <p className="p-4 text-sm text-muted-foreground">
                This browser cannot display the receipt PDF.{' '}
                <a href={receiptUrl} target="_blank" rel="noreferrer" className="font-medium text-primary underline-offset-4 hover:underline">
                  Open receipt
                </a>
              </p>
            </object>
          )}
        </div>
      ) : (
        <div className="mt-3 flex aspect-[3/4] min-h-[250px] items-center justify-center rounded-lg border border-dashed bg-card p-6 text-center">
          <div className="max-w-[220px]">
            <p className="text-sm font-medium text-foreground">
              {loading ? 'Loading receipt…' : error ? 'Receipt unavailable' : 'No receipt image'}
            </p>
            <p className="mt-1.5 text-xs leading-5 text-muted-foreground">
              {loading
                ? 'Retrieving the receipt PDF from Concur Image v1.'
                : error || 'No receipt image was returned for this expense entry.'}
            </p>
          </div>
        </div>
      )}
      <dl className="mt-3 grid gap-2 text-xs">
        {receiptImageId && <ReceiptMetadata label="Receipt image ID" value={receiptImageId} />}
        {ereceiptImageId && <ReceiptMetadata label="E-receipt image ID" value={ereceiptImageId} />}
        {expense?.imageCertificationStatus && <ReceiptMetadata label="Certification" value={expense.imageCertificationStatus} />}
      </dl>
    </aside>
  );
}

function ReceiptMetadata({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border bg-card px-3 py-2">
      <dt className="text-[10px] text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 break-all font-mono text-[11px] text-foreground">{value}</dd>
    </div>
  );
}

/* ── Entry field flattening ─────────────────────────────────────────── */

interface DetailField {
  label: string;
  value: string;
  mono?: boolean;
  source?: 'v3' | 'v4';
  apiKey?: string;
  /** Custom/OrgUnit field type, rendered as a badge next to the label. */
  type?: string;
}

const ENTRY_V4_SHARED_KEYS = new Set([
  'ExpenseID', 'ExpenseTypeCode', 'ExpenseTypeName', 'SpendCategoryCode', 'TransactionDate',
  'TransactionAmount', 'PostedAmount', 'ApprovedAmount', 'ExchangeRate', 'VendorDescription',
  'VendorListItemID', 'VendorListItemName', 'LocationID', 'LocationName', 'LocationCountry',
  'LocationSubdivision', 'PaymentTypeID', 'PaymentTypeName', 'IsPersonal', 'HasExceptions',
  'IsImageRequired', 'ReceiptImageID', 'ElectronicReceiptID',
]);

function entryV3FieldSource(field: DetailField, expenseV4: ExpenseV4 | null): 'v3' | undefined {
  if (field.type) {
    if (!expenseV4) return undefined;
    const id = field.label.replace(/\s+/g, '').toLowerCase();
    const existsInV4 = (expenseV4.customData ?? []).some((custom) => custom.id?.toLowerCase() === id);
    return existsInV4 ? undefined : 'v3';
  }
  return field.apiKey && ENTRY_V4_SHARED_KEYS.has(field.apiKey) ? undefined : 'v3';
}

function entryFieldSections(fields: DetailField[]): { title: string; fields: DetailField[] }[] {
  const buckets = {
    Transaction: [] as DetailField[],
    Amounts: [] as DetailField[],
    'Vendor & payment': [] as DetailField[],
    'Accounting & controls': [] as DetailField[],
    'Custom fields': [] as DetailField[],
  };

  for (const field of fields) {
    if (field.type) buckets['Custom fields'].push(field);
    else if (/vendor|payment|receipt|image/i.test(field.label)) buckets['Vendor & payment'].push(field);
    else if (/amount|exchange rate/i.test(field.label)) buckets.Amounts.push(field);
    else if (/expense type|spend category|transaction|location/i.test(field.label)) buckets.Transaction.push(field);
    else buckets['Accounting & controls'].push(field);
  }

  return Object.entries(buckets)
    .filter(([, sectionFields]) => sectionFields.length > 0)
    .map(([title, sectionFields]) => ({ title, fields: sectionFields }));
}

/** Friendly labels for keys whose humanized form would read poorly. */
const ENTRY_LABELS: Record<string, string> = {
  ID: 'Entry ID',
  ExpenseID: 'Expense UUID',
  ReportID: 'Report ID',
  ReportOwnerID: 'Report owner',
  FormID: 'Form ID',
  LocationID: 'Location ID',
  LocationName: 'Location',
  LocationCountry: 'Location country',
  LocationSubdivision: 'Location subdivision',
  SpendCategoryName: 'Spend category',
  SpendCategoryCode: 'Spend category code',
  PaymentTypeName: 'Payment type',
  PaymentTypeID: 'Payment type ID',
  TransactionAmount: 'Transaction amount',
  TransactionCurrencyCode: 'Transaction currency',
  VendorDescription: 'Vendor',
  HasVAT: 'Has VAT',
  IsBillable: 'Billable',
  IsPersonal: 'Personal',
  TripID: 'Trip ID',
  ElectronicReceiptID: 'eReceipt ID',
  EmployeeBankAccountID: 'Employee bank account',
  CompanyCardTransactionID: 'Company card transaction',
};

/** Keys rendered in monospace (IDs, codes, URIs). */
const MONO_KEYS = /(^ID$|ID$|Code$|URI$|Guid$)/;

/** Keys formatted as amounts with two decimals. */
const AMOUNT_KEYS = new Set([
  'TransactionAmount',
  'PostedAmount',
  'ApprovedAmount',
  'ExchangeRate',
]);

const DATE_ONLY_KEYS = new Set(['TransactionDate']);

/** Custom/OrgUnit fields are appended at the end via customFields(); URIs/links are noise. */
const SKIP_KEYS = /^(Custom|OrgUnit)\d+$/;
const SKIP_EXACT_KEYS = new Set(['URI', 'Links', 'links']);

function humanizeKey(key: string): string {
  const spaced = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/\b(Is|Has)\s/, (m) => m)
    .trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1).toLowerCase().replace(/\b(id|uri|vat)\b/g, (m) => m.toUpperCase());
}

function labelFor(key: string): string {
  return ENTRY_LABELS[key] ?? humanizeKey(key);
}

/**
 * Flattens an entry into label/value pairs, dropping anything without a
 * value (null, undefined, empty string, or an empty custom field) so the
 * detail view only shows data the entry actually carries. URIs and links are
 * omitted — they add noise without helping identify the entry.
 */
export function entryDetailFields(entry: ExpenseEntry): DetailField[] {
  const out: DetailField[] = [];
  for (const [key, raw] of Object.entries(entry)) {
    if (SKIP_KEYS.test(key) || SKIP_EXACT_KEYS.has(key)) continue;
    if (raw === null || raw === undefined || raw === '') continue;

    if (typeof raw === 'object') {
      // Nested objects (e.g. Journey) are flattened one level deep.
      for (const [nestedKey, nestedRaw] of Object.entries(raw as Record<string, unknown>)) {
        if (nestedRaw === null || nestedRaw === undefined || nestedRaw === '') continue;
        out.push({
          label: `${labelFor(key)} · ${labelFor(nestedKey)}`,
          value: formatScalar(nestedKey, nestedRaw, entry),
          mono: MONO_KEYS.test(nestedKey),
          apiKey: key,
        });
      }
      continue;
    }

    out.push({ label: labelFor(key), value: formatScalar(key, raw, entry), mono: MONO_KEYS.test(key), apiKey: key });
  }

  for (const { label, value, type } of customFields(entry)) out.push({ label, value, type });
  return out;
}

function formatScalar(key: string, value: unknown, entry: ExpenseEntry): string {
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') {
    if (key === 'ExchangeRate') return String(value);
    if (AMOUNT_KEYS.has(key)) {
      const currency = key === 'TransactionAmount' ? entry.TransactionCurrencyCode : undefined;
      return fmtAmount(value, currency);
    }
    return String(value);
  }
  const text = String(value);
  if (DATE_ONLY_KEYS.has(key)) return fmtDate(text) ?? text;
  if (/^\d{4}-\d{2}-\d{2}T/.test(text)) return fmtDateTime(text) ?? text;
  return text;
}
