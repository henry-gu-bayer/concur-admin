import { concurFetch, concurGet } from './concurFetch';
import { resolveIdentityUserIdV4 } from './identityApi';
import type {
  AttendeeV4,
  EntriesResponse,
  EntriesResult,
  ExpenseEntry,
  ExpenseAttendeeAssociationsV4,
  ExpenseAttendeeV4,
  ExpenseReport,
  ExpenseReportV4,
  ExpenseV4,
  ReportCommentV4,
  ReportExceptionV4,
  ReportRequestAssociationV4,
  ReportRequestAssociationsV4,
  ReportQuery,
  ReportSearchResult,
  ReportsResponse,
  TravelRequestExpectedExpenseV4,
  TravelRequestV4,
} from '../types';

const REPORTS_PATH = '/api/v3.0/expense/reports';
const ENTRIES_PATH = '/api/v3.0/expense/entries';
const ENTRY_IMAGE_PATH = '/api/image/v1.0/expenseentry';
const REPORT_IMAGE_PATH = '/api/image/v1.0/report';
const REPORT_V2_PATH = '/api/expense/expensereport/v2.0/report';
const REPORTS_V4_PATH = '/expensereports/v4/users';
const REPORTS_V4_SYSTEM_PATH = '/expensereports/v4/reports';
const TRAVEL_REQUESTS_V4_PATH = '/travelrequest/v4/requests';
const ATTENDEES_V4_PATH = '/v4/attendees';
export const PAGE_LIMIT = 100;
const MAX_PAGES = 100; // safety valve: never follow more than 100 NextPage links

const DATE_PARAMS: [keyof ReportQuery, string][] = [
  ['createdAfter', 'createDateAfter'],
  ['createdBefore', 'createDateBefore'],
  ['submittedAfter', 'submitDateAfter'],
  ['submittedBefore', 'submitDateBefore'],
  ['paidAfter', 'paidDateAfter'],
  ['paidBefore', 'paidDateBefore'],
];

export interface ConcurImageFile {
  id: string;
  sourceUrl: string;
  blob: Blob;
  contentType: string;
}

export type ExpenseEntryReceipt = ConcurImageFile;
export type ExpenseReportImage = ConcurImageFile;

interface ImageV1Metadata {
  Id?: string;
  ID?: string;
  id?: string;
  Url?: string;
  URL?: string;
  url?: string;
}

/**
 * Builds the Reports v3 request path with the combinable filters.
 * At least one criterion is required — an unfiltered crawl of all company
 * reports is almost never intended. Without a login ID the search spans
 * all report owners (user=ALL).
 */
export function buildReportsPath(query: ReportQuery): string {
  const params = new URLSearchParams();
  params.set('limit', String(PAGE_LIMIT));
  const loginId = query.loginId?.trim();
  params.set('user', loginId || 'ALL');
  const approval = query.approvalStatusCode?.trim();
  const payment = query.paymentStatusCode?.trim();
  const country = query.countryCode?.trim().toUpperCase();
  const expenseType = query.expenseTypeCode?.trim();
  const attendeeType = query.attendeeTypeCode?.trim();
  const approver = query.approverLoginId?.trim();
  if (approval) params.set('approvalStatusCode', approval);
  if (payment) params.set('paymentStatusCode', payment);
  if (country) params.set('countryCode', country);
  if (expenseType) params.set('expenseTypeCode', expenseType);
  if (attendeeType) params.set('attendeeTypeCode', attendeeType);
  // Concur accepts approverLoginID alongside (or without) the owner `user`.
  if (approver) params.set('approverLoginID', approver);
  // Reports v3 booleans use the JSON-style true/false format.
  if (query.hasImages !== undefined) params.set('hasImages', String(query.hasImages));
  if (query.hasAttendees !== undefined) params.set('hasAttendees', String(query.hasAttendees));
  for (const [key, param] of DATE_PARAMS) {
    const value = (query[key] as string | undefined)?.trim();
    if (value) params.set(param, value);
  }
  const hasDate = DATE_PARAMS.some(([key]) => Boolean((query[key] as string | undefined)?.trim()));
  if (!loginId && !approver && !approval && !payment && !country && !expenseType && !attendeeType
    && query.hasImages === undefined && query.hasAttendees === undefined && !hasDate) {
    throw new Error('At least one search criterion is required');
  }
  return `${REPORTS_PATH}?${params.toString()}`;
}

/**
 * Builds the Entries v3 request path for one report. The owner login ID is
 * passed as `user` (requires the Web Services Admin role server-side).
 */
export function buildEntriesPath(reportId: string, loginId?: string): string {
  const id = reportId.trim();
  if (!id) throw new Error('A report ID is required to fetch entries');
  const params = new URLSearchParams();
  params.set('limit', String(PAGE_LIMIT));
  params.set('reportID', id);
  const user = loginId?.trim();
  if (user) params.set('user', user);
  return `${ENTRIES_PATH}?${params.toString()}`;
}

/** NextPage comes back as an absolute URI; keep path + query for the proxy. */
function toRelativePath(uri: string): string {
  const url = new URL(uri);
  return `${url.pathname}${url.search}`;
}

/**
 * Fetches one report by ID via GET /api/v3.0/expense/reports/{id}?user=… —
 * the report owner's login ID is required to identify the report context. A
 * ReportsExceptionStatus comes back as HTTP 200 with an Error payload, so it
 * is mapped to a thrown error here.
 */
export async function fetchReportById(reportId: string, loginId: string): Promise<ExpenseReport> {
  const id = reportId.trim();
  if (!id) throw new Error('A report ID is required');
  const user = loginId.trim();
  if (!user) throw new Error('A login ID is required to look up a report by ID');
  const params = new URLSearchParams({ user });
  const res = await concurGet<ExpenseReport & { Error?: { Message?: string } }>(
    `${REPORTS_PATH}/${encodeURIComponent(id)}?${params.toString()}`,
  );
  if (res.Error) throw new Error(res.Error.Message?.trim() || 'Concur returned an error for this report ID');
  return res;
}

/**
 * Resolves the report owner's login ID via Expense Report v2
 * (GET /api/expense/expensereport/v2.0/report/{id}), which does not require a
 * user context and returns XML including UserLoginID. Use this when the UI
 * only has a report ID, then continue with fetchReportById.
 */
export async function resolveReportOwnerLoginId(reportId: string): Promise<string> {
  const id = reportId.trim();
  if (!id) throw new Error('A report ID is required');
  const res = await concurFetch(`${REPORT_V2_PATH}/${encodeURIComponent(id)}`, {
    headers: { Accept: 'application/xml' },
  });
  const text = await res.text().catch(() => '');
  if (!res.ok) {
    const detail = text.trim().slice(0, 160);
    throw new Error(
      detail
        ? `No report found for this ID: HTTP ${res.status} — ${detail}`
        : `No report found for this ID (HTTP ${res.status})`,
    );
  }
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) {
    throw new Error('Concur Report v2 returned unparseable XML');
  }
  const login =
    doc.getElementsByTagNameNS('*', 'UserLoginID')[0]?.textContent?.trim()
    || doc.getElementsByTagName('UserLoginID')[0]?.textContent?.trim()
    || '';
  if (!login) throw new Error('Report v2 did not return a UserLoginID for this report');
  return login;
}

export { resolveIdentityUserIdV4 };

/** Retrieve a report header through Reports v4 using TRAVELER context. */
export async function fetchReportV4(reportId: string, loginId: string): Promise<{ userId: string; report: ExpenseReportV4 }> {
  const id = reportId.trim();
  if (!id) throw new Error('A report ID is required for Reports v4');
  const userId = await resolveIdentityUserIdV4(loginId);
  const path = `${REPORTS_V4_PATH}/${encodeURIComponent(userId)}/context/TRAVELER/reports/${encodeURIComponent(id)}`;
  const report = await concurGet<ExpenseReportV4>(path);
  return { userId, report };
}

function associationItems(payload: ReportRequestAssociationsV4 | ReportRequestAssociationV4[]): ReportRequestAssociationV4[] {
  if (Array.isArray(payload)) return payload;
  return payload.requests ?? payload.requestAssociations ?? payload.Items ?? [];
}

/** Retrieve the unique Travel Request UUIDs associated with an expense report. */
export async function fetchReportRequestAssociations(reportId: string, userId: string): Promise<string[]> {
  const id = reportId.trim();
  if (!id) throw new Error('A report ID is required for request associations');
  const user = userId.trim();
  if (!user) throw new Error('A user ID is required for request associations');
  const payload = await concurGet<ReportRequestAssociationsV4 | ReportRequestAssociationV4[]>(
    `${REPORTS_V4_PATH}/${encodeURIComponent(user)}/context/TRAVELER/reports/${encodeURIComponent(id)}/requestassociations`,
  );
  return [...new Set(
    associationItems(payload)
      .map((item) => (item.requestUuid ?? item.requestId ?? item.id ?? '').trim())
      .filter(Boolean),
  )];
}

/** Retrieve one associated Travel Request by UUID. */
export async function fetchTravelRequestV4(requestId: string): Promise<TravelRequestV4> {
  const id = requestId.trim();
  if (!id) throw new Error('A request ID is required for Travel Request v4');
  return concurGet<TravelRequestV4>(`${TRAVEL_REQUESTS_V4_PATH}/${encodeURIComponent(id)}`);
}

function normalizeTravelRequestHref(href: string, resourceLabel: string): string {
  const value = href.trim();
  if (!value) throw new Error(`A ${resourceLabel} href is required`);
  if (value.startsWith('//')) throw new Error(`${resourceLabel} href must use HTTP or HTTPS`);
  if (value.startsWith('/')) return value;
  const url = new URL(value);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`${resourceLabel} href must use HTTP or HTTPS`);
  }
  return `${url.pathname}${url.search}`;
}

/** Retrieve one Travel Request expected expense from its API-provided href. */
export async function fetchTravelRequestExpectedExpenseV4(
  href: string,
): Promise<TravelRequestExpectedExpenseV4> {
  return concurGet<TravelRequestExpectedExpenseV4>(normalizeTravelRequestHref(href, 'Expected expense'));
}

/** Retrieve an API-provided Travel Request custom-field detail resource. */
export async function fetchTravelRequestCustomFieldDetail(href: string): Promise<Record<string, unknown>> {
  return concurGet<Record<string, unknown>>(normalizeTravelRequestHref(href, 'Custom field'));
}

/** Retrieve report-header exceptions only, reusing the Identity v4 user UUID. */
export async function fetchReportExceptionsV4(reportId: string, userId: string): Promise<ReportExceptionV4[]> {
  const id = reportId.trim();
  if (!id) throw new Error('A report ID is required for Exceptions v4');
  const user = userId.trim();
  if (!user) throw new Error('A user ID is required for Exceptions v4');
  const params = new URLSearchParams({ excludeExpenses: 'true' });
  return concurGet<ReportExceptionV4[]>(
    `${REPORTS_V4_PATH}/${encodeURIComponent(user)}/context/TRAVELER/reports/${encodeURIComponent(id)}/exceptions?${params.toString()}`,
  );
}

/** Retrieve only report-header comments through the Comments v4 system-user endpoint. */
export async function fetchReportCommentsV4(reportId: string): Promise<ReportCommentV4[]> {
  const id = reportId.trim();
  if (!id) throw new Error('A report ID is required for Comments v4');
  const params = new URLSearchParams({ includeAllComments: 'false' });
  return concurGet<ReportCommentV4[]>(
    `${REPORTS_V4_SYSTEM_PATH}/${encodeURIComponent(id)}/comments?${params.toString()}`,
  );
}

/**
 * Retrieve every expense on one report through Expenses v4 using TRAVELER
 * context. The userID is the owner's Identity v4 UUID — the same one resolved
 * for the Reports v4 header call.
 */
export async function fetchReportExpensesV4(reportId: string, userId: string): Promise<ExpenseV4[]> {
  const id = reportId.trim();
  if (!id) throw new Error('A report ID is required for Expenses v4');
  const user = userId.trim();
  if (!user) throw new Error('A user ID is required for Expenses v4');
  const result = await concurGet<ExpenseV4[] | { expenses?: ExpenseV4[]; Items?: ExpenseV4[] }>(
    `${REPORTS_V4_PATH}/${encodeURIComponent(user)}/context/TRAVELER/reports/${encodeURIComponent(id)}/expenses`,
  );
  if (Array.isArray(result)) return result;
  return result.expenses ?? result.Items ?? [];
}

/** Retrieve exceptions for one expense through the Exceptions v4 system-user endpoint. */
export async function fetchExpenseExceptionsV4(reportId: string, expenseId: string): Promise<ReportExceptionV4[]> {
  const report = reportId.trim();
  if (!report) throw new Error('A report ID is required for Exceptions v4');
  const expense = expenseId.trim();
  if (!expense) throw new Error('An expense ID is required for Exceptions v4');
  const params = new URLSearchParams({ expenseId: expense });
  return concurGet<ReportExceptionV4[]>(
    `${REPORTS_V4_SYSTEM_PATH}/${encodeURIComponent(report)}/exceptions?${params.toString()}`,
  );
}

/** Retrieve comments for one expense through the Comments v4 system-user endpoint. */
export async function fetchExpenseCommentsV4(reportId: string, expenseId: string): Promise<ReportCommentV4[]> {
  const report = reportId.trim();
  if (!report) throw new Error('A report ID is required for Comments v4');
  const expense = expenseId.trim();
  if (!expense) throw new Error('An expense ID is required for Comments v4');
  const params = new URLSearchParams({ expenseId: expense, includeAllComments: 'true' });
  return concurGet<ReportCommentV4[]>(
    `${REPORTS_V4_SYSTEM_PATH}/${encodeURIComponent(report)}/comments?${params.toString()}`,
  );
}

/** Retrieve attendee associations for one expense through the system-user endpoint. */
export async function fetchExpenseAttendeeAssociationsV4(
  reportId: string,
  expenseId: string,
): Promise<ExpenseAttendeeAssociationsV4> {
  const report = reportId.trim();
  if (!report) throw new Error('A report ID is required for Attendee Associations v4');
  const expense = expenseId.trim();
  if (!expense) throw new Error('An expense ID is required for Attendee Associations v4');
  return concurGet<ExpenseAttendeeAssociationsV4>(
    `${REPORTS_V4_SYSTEM_PATH}/${encodeURIComponent(report)}/expenses/${encodeURIComponent(expense)}/attendees`,
  );
}

/** Retrieve attendee records in batches of at most 10 IDs, as required by Attendees v4. */
export async function fetchAttendeesV4ByIds(attendeeIds: string[]): Promise<AttendeeV4[]> {
  const ids = [...new Set(attendeeIds.map((id) => id.trim()).filter(Boolean))];
  if (ids.length === 0) return [];
  const batches: string[][] = [];
  for (let index = 0; index < ids.length; index += 10) batches.push(ids.slice(index, index + 10));
  const responses = await Promise.all(batches.map(async (batch) => {
    const params = new URLSearchParams({ id: batch.join(',') });
    const response = await concurGet<{ items?: AttendeeV4[]; Items?: AttendeeV4[] }>(
      `${ATTENDEES_V4_PATH}?${params.toString()}`,
    );
    return response.items ?? response.Items ?? [];
  }));
  return responses.flat();
}

/** Resolve an expense's attendee associations into complete Attendees v4 records. */
export async function fetchExpenseAttendeesV4(reportId: string, expenseId: string): Promise<{
  attendees: ExpenseAttendeeV4[];
  noShowAttendeeCount: number;
}> {
  const associations = await fetchExpenseAttendeeAssociationsV4(reportId, expenseId);
  const associationItems = associations.expenseAttendeeList ?? [];
  const attendeeRecords = await fetchAttendeesV4ByIds(
    associationItems.flatMap((association) => association.attendeeId?.trim() ? [association.attendeeId.trim()] : []),
  );
  const attendeeById = new Map(attendeeRecords.flatMap((attendee) => attendee.id?.trim()
    ? [[attendee.id.trim().toLowerCase(), attendee] as const]
    : []));
  const attendees = associationItems.flatMap((association) => {
    const id = association.attendeeId?.trim();
    if (!id) return [];
    return [{ ...(attendeeById.get(id.toLowerCase()) ?? { id }), association }];
  });
  return { attendees, noShowAttendeeCount: associations.noShowAttendeeCount ?? 0 };
}

async function fetchReportsPage(path: string): Promise<{ items: ExpenseReport[]; nextPath: string | null }> {
  const res = await concurGet<ReportsResponse>(path);
  const next = res.NextPage?.trim();
  return { items: res.Items ?? [], nextPath: next ? toRelativePath(next) : null };
}

/** Fetches the first page only; `hasMore` signals that the server holds further pages. */
export async function searchReports(query: ReportQuery): Promise<ReportSearchResult> {
  const page = await fetchReportsPage(buildReportsPath(query));
  return { reports: page.items, hasMore: page.nextPath !== null };
}

/** Fetches every page, following NextPage links (capped by MAX_PAGES). */
export async function fetchAllReports(query: ReportQuery): Promise<ReportSearchResult> {
  let path: string | null = buildReportsPath(query);
  const reports: ExpenseReport[] = [];
  let pages = 0;
  while (path && pages < MAX_PAGES) {
    const page = await fetchReportsPage(path);
    reports.push(...page.items);
    path = page.nextPath;
    pages += 1;
  }
  return { reports, hasMore: path !== null };
}

/** Fetches every entry of a report, following NextPage links (capped by MAX_PAGES). */
export async function fetchReportEntries(reportId: string, loginId?: string): Promise<EntriesResult> {
  let path: string | null = buildEntriesPath(reportId, loginId);
  const entries: ExpenseEntry[] = [];
  let pages = 0;
  while (path && pages < MAX_PAGES) {
    const res: EntriesResponse = await concurGet<EntriesResponse>(path);
    entries.push(...(res.Items ?? []));
    const next: string | undefined = res.NextPage?.trim();
    path = next ? toRelativePath(next) : null;
    pages += 1;
  }
  return { entries, hasMore: path !== null };
}

/**
 * Resolve an Expense resource through Image v1, then download the returned
 * file through the same-origin backend. The server validates the signed
 * Concur imaging URL so the browser never needs cross-origin image access.
 */
async function fetchImageV1File(
  path: string,
  resourceId: string,
  resourceLabel: 'entry' | 'report',
  signal?: AbortSignal,
): Promise<ConcurImageFile> {
  const id = resourceId.trim();
  if (!id) throw new Error(`A ${resourceLabel} ID is required to fetch an image`);
  const metadataPath = `${path}/${encodeURIComponent(id)}`;
  const metadata = signal
    ? await concurGet<ImageV1Metadata>(metadataPath, { signal })
    : await concurGet<ImageV1Metadata>(metadataPath);
  const sourceUrl = (metadata.Url ?? metadata.URL ?? metadata.url)?.trim();
  if (!sourceUrl) {
    throw new Error(resourceLabel === 'entry'
      ? 'Image v1 did not return a receipt URL for this entry'
      : 'Image v1 did not return an image URL for this report');
  }
  const response = await concurFetch(`/_receipt-file?url=${encodeURIComponent(sourceUrl)}`, {
    // Concur returns the stored file as-is: a receipt is a PDF, but an entry
    // that carried a phone photo comes back as JPEG/PNG. Accept both so the
    // proxy does not have to renegotiate.
    headers: { Accept: 'application/pdf,image/*,application/octet-stream;q=0.9,*/*;q=0.8' },
    signal,
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`${resourceLabel === 'entry' ? 'Receipt' : 'Report'} image download failed: HTTP ${response.status}${detail ? ` — ${detail.slice(0, 160)}` : ''}`);
  }
  const blob = await response.blob();
  const declared = response.headers.get('content-type') || blob.type;
  return {
    id: (metadata.Id ?? metadata.ID ?? metadata.id)?.trim() || id,
    sourceUrl,
    blob,
    contentType: await resolveReceiptContentType(blob, declared),
  };
}

/** Magic-byte check shared by the receipt type sniffer. */
function startsWithBytes(bytes: Uint8Array, expected: number[], offset = 0): boolean {
  if (bytes.length < offset + expected.length) return false;
  return expected.every((value, index) => bytes[offset + index] === value);
}

/**
 * Identify a receipt by its magic bytes. Image v1 sometimes reports
 * `application/octet-stream` (or nothing at all) for a stored photo, and the
 * preview would then hand a JPEG to the PDF reader. The bytes are authoritative;
 * the declared type is kept only when they are unrecognisable.
 */
async function resolveReceiptContentType(blob: Blob, declared: string | null): Promise<string> {
  const header = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  if (startsWithBytes(header, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf';
  if (startsWithBytes(header, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWithBytes(header, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWithBytes(header, [0x47, 0x49, 0x46, 0x38])) return 'image/gif';
  if (startsWithBytes(header, [0x52, 0x49, 0x46, 0x46]) && startsWithBytes(header, [0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp';
  if (startsWithBytes(header, [0x42, 0x4d])) return 'image/bmp';
  const clean = declared?.split(';')[0].trim().toLowerCase();
  return clean && clean !== 'application/octet-stream' ? clean : 'application/pdf';
}

export async function fetchExpenseEntryReceipt(entryId: string, signal?: AbortSignal): Promise<ExpenseEntryReceipt> {
  return fetchImageV1File(ENTRY_IMAGE_PATH, entryId, 'entry', signal);
}

/** Resolve a Reports v3 ID through Image v1 and download its combined report image file. */
export async function fetchExpenseReportImage(reportId: string, signal?: AbortSignal): Promise<ExpenseReportImage> {
  return fetchImageV1File(REPORT_IMAGE_PATH, reportId, 'report', signal);
}
