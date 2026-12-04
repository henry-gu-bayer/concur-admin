/**
 * The per-report retrieval sequence for a Report Batch run.
 *
 * Required steps (a failure marks the report 'failed'):
 *   1 Report v2 owner resolve → 2 Reports v3 header → 3 Identity UUID → 5 Expenses v4
 * Supplemental steps (a failed call marks the report 'partial'; data is kept):
 *   4 Reports v4 header, 4a report exceptions, 4b report comments,
 *   6a/6b/6c per-expense exceptions, comments, attendees
 *
 * Check before calling: a supplemental section is only requested when no
 * indicator says it is empty — the same rules the single-report view uses.
 *   report exceptions  ← v3 header HasException
 *   report comments    ← v3 header LastComment
 *   expense exceptions ← v4 hasExceptions, Entries v3 HasExceptions
 *   expense attendees  ← v4 attendeeCount / hasAttendees, Entries v3 HasAttendees
 *   expense comments   ← v4 hasComments, Entries v3 HasComments
 * Expenses v4 does not return hasComments, so Entries v3 is read once per
 * report purely for its flags. When an indicator is unknown, the call is made.
 *
 * A section is stored as data or as its absence ('none' / 'unavailable'),
 * never as an error payload (see SectionResult).
 *
 * processReport never throws: one bad report must not stop the run.
 */
import { ConcurCallError, parseUserLoginId, reportBatchPaths, toRelativePath, type ConcurClient } from './reportBatchConcur';
import type {
  ReportBatchExpenseResult,
  ReportBatchFailedStep,
  ReportBatchResult,
  ReportBatchRow,
  SectionResult,
} from './reportBatchStore';

export interface PipelineContext {
  client: ConcurClient;
  /**
   * Lowercase login ID → Identity UUID, shared across one run. The promise is
   * cached (not the value) so concurrent reports with the same owner make one
   * Identity call; a rejection is evicted so a later Resume retries it.
   */
  identityCache: Map<string, Promise<string>>;
  expenseConcurrency: number;
}

type Json = Record<string, unknown>;

/** Entries v3 fields for one expense, keyed by the lowercase v3 ExpenseID (= v4 expenseId). */
interface EntryFlags {
  /** Entries v3 `ID` — the ID Image v1 resolves a receipt image by. */
  entryId?: string;
  hasComments?: boolean;
  hasAttendees?: boolean;
  hasExceptions?: boolean;
  hasImage?: boolean;
}

/** Safety valve: never follow more than this many Entries v3 NextPage links. */
const MAX_ENTRY_PAGES = 20;

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const NONE = { state: 'none' } as const;

/** Image v1 entry resource, the same path as `fetchExpenseEntryReceipt` uses. */
const IMAGE_V1_ENTRY_PATH = '/api/image/v1.0/expenseentry';

/** Run one supplemental call. 404 means "nothing there"; any other failure keeps only the status. */
async function section<T>(task: () => Promise<T>): Promise<SectionResult<T>> {
  try {
    return { state: 'ok', data: await task() };
  } catch (error) {
    if (error instanceof ConcurCallError && error.status === 404) return NONE;
    return error instanceof ConcurCallError && error.status !== undefined
      ? { state: 'unavailable', status: error.status }
      : { state: 'unavailable' };
  }
}

/** Bounded-concurrency map that preserves input order. */
async function mapPool<T, R>(items: T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await task(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

function asArray<T>(payload: unknown, ...keys: string[]): T[] {
  if (Array.isArray(payload)) return payload as T[];
  if (payload && typeof payload === 'object') {
    for (const key of keys) {
      const value = (payload as Json)[key];
      if (Array.isArray(value)) return value as T[];
    }
  }
  return [];
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function bool(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

/** A section is ruled out only when a known indicator says there is nothing. */
function ruledOut(...indicators: Array<boolean | undefined>): boolean {
  return indicators.some((indicator) => indicator === false);
}

async function resolveIdentity(context: PipelineContext, loginId: string): Promise<string> {
  const key = loginId.trim().toLowerCase();
  let pending = context.identityCache.get(key);
  if (!pending) {
    pending = (async () => {
      // Same rule as resolveIdentityUserIdV4: exactly one exact userName match.
      const response = await context.client.getJson<{ Resources?: Array<{ id?: string; userName?: string }> }>(
        reportBatchPaths.identityByLogin(loginId),
      );
      const exact = (response.Resources ?? []).filter((user) => user.userName?.toLowerCase() === key);
      const userId = exact.length === 1 ? exact[0].id?.trim() : undefined;
      if (!userId) throw new Error(`Identity v4 did not return a user ID for ${loginId}`);
      return userId;
    })();
    context.identityCache.set(key, pending);
    pending.catch(() => {
      if (context.identityCache.get(key) === pending) context.identityCache.delete(key);
    });
  }
  return pending;
}

/**
 * Entries v3 flags per expense. Any failure returns null (indicators unknown),
 * so the per-expense calls fall back to being made — never to being dropped.
 */
async function fetchEntryFlags(client: ConcurClient, reportId: string, loginId: string): Promise<Map<string, EntryFlags> | null> {
  try {
    const flags = new Map<string, EntryFlags>();
    let path: string | null = reportBatchPaths.entriesV3(reportId, loginId);
    for (let page = 0; path && page < MAX_ENTRY_PAGES; page += 1) {
      const response: { Items?: Json[]; NextPage?: string | null } = await client.getJson(path);
      for (const entry of response.Items ?? []) {
        const key = str(entry.ExpenseID)?.toLowerCase();
        if (!key) continue;
        flags.set(key, {
          entryId: str(entry.ID),
          hasComments: bool(entry.HasComments),
          hasAttendees: bool(entry.HasAttendees),
          hasExceptions: bool(entry.HasExceptions),
          hasImage: bool(entry.HasImage),
        });
      }
      const next = str(response.NextPage);
      path = next ? toRelativePath(next) : null;
    }
    return flags;
  } catch {
    return null;
  }
}

/** Associations → Attendees v4 records (≤10 IDs per call), merged like fetchExpenseAttendeesV4. */
async function fetchAttendees(client: ConcurClient, reportId: string, expenseId: string) {
  const associations = await client.getJson<{ expenseAttendeeList?: Json[] | null; noShowAttendeeCount?: number | null }>(
    reportBatchPaths.expenseAttendeesV4(reportId, expenseId),
  );
  const list = associations.expenseAttendeeList ?? [];
  const ids = [...new Set(list.map((item) => str(item.attendeeId)).filter((id): id is string => Boolean(id)))];
  const batches: string[][] = [];
  for (let index = 0; index < ids.length; index += 10) batches.push(ids.slice(index, index + 10));
  const records = (await Promise.all(batches.map(async (batch) => asArray<Json>(
    await client.getJson<unknown>(reportBatchPaths.attendeesV4(batch)), 'items', 'Items',
  )))).flat();
  const byId = new Map(records.flatMap((record) => {
    const id = str(record.id);
    return id ? [[id.toLowerCase(), record] as const] : [];
  }));
  const attendees = list.flatMap((association) => {
    const id = str(association.attendeeId);
    if (!id) return [];
    return [{ ...(byId.get(id.toLowerCase()) ?? { id }), association }];
  });
  return { attendees, noShowAttendeeCount: associations.noShowAttendeeCount ?? 0 };
}

/**
 * Image v1 metadata → signed URL → download, the same two-step the
 * single-report view uses (fetchImageV1File in src/api/reportsApi.ts).
 * A 404 means there is no image for this entry.
 */
async function fetchReceipt(client: ConcurClient, entryId: string) {
  const metadata = await client.getJson<{ Url?: string; URL?: string; url?: string }>(
    `${IMAGE_V1_ENTRY_PATH}/${encodeURIComponent(entryId)}`,
  );
  const sourceUrl = str(metadata.Url) ?? str(metadata.URL) ?? str(metadata.url);
  if (!sourceUrl) throw new ConcurCallError('Image v1 did not return a receipt URL for this entry');
  return client.getFile(sourceUrl);
}

async function processExpense(
  client: ConcurClient,
  reportId: string,
  expense: Json,
  entryFlags: Map<string, EntryFlags> | null,
): Promise<ReportBatchExpenseResult> {
  const expenseId = str(expense.expenseId) ?? str(expense.id);
  if (!expenseId) return { expense, exceptions: { state: 'unavailable' }, comments: { state: 'unavailable' }, attendees: { state: 'unavailable' } };
  const v3 = entryFlags?.get(expenseId.toLowerCase());
  const attendeeCount = typeof expense.attendeeCount === 'number' ? expense.attendeeCount : undefined;
  // Receipts are the file part of the result: the pipeline downloads them and
  // the runner writes them beside result.json, so the data travels out of the
  // per-expense map and the file name is derived from the v4 expense ID.
  const receipt = entryFlags !== null && v3?.hasImage === false
    ? NONE
    : v3?.entryId
      ? await section(async () => {
        const file = await fetchReceipt(client, v3.entryId!);
        return { body: file.body, fileName: `${expenseId}${file.extension}`, contentType: file.contentType, bytes: file.body.length };
      })
      : { state: 'unavailable' as const };

  const [exceptions, comments, attendees] = await Promise.all([
    ruledOut(bool(expense.hasExceptions), v3?.hasExceptions) ? NONE : section(async () => asArray<unknown>(
      await client.getJson<unknown>(reportBatchPaths.expenseExceptionsV4(reportId, expenseId)))),
    ruledOut(bool(expense.hasComments), v3?.hasComments) ? NONE : section(async () => asArray<unknown>(
      await client.getJson<unknown>(reportBatchPaths.expenseCommentsV4(reportId, expenseId)))),
    ruledOut(attendeeCount === undefined ? undefined : attendeeCount > 0, bool(expense.hasAttendees), v3?.hasAttendees)
      ? NONE
      : section(() => fetchAttendees(client, reportId, expenseId)),
  ]);
  return { expense, ...(v3?.entryId ? { entryId: v3.entryId } : {}), exceptions, comments, attendees, receipt };
}

export async function processReport(reportId: string, context: PipelineContext): Promise<{ row: ReportBatchRow; result: ReportBatchResult }> {
  const { client } = context;
  const retrievedAt = new Date().toISOString();
  const result: ReportBatchResult = {
    reportId, retrievedAt, ownerLoginId: null, identityUserId: null, headerV3: null, headerV4: NONE,
    reportExceptions: NONE, reportComments: NONE, expenses: [],
  };
  const fail = (step: ReportBatchFailedStep, error: unknown) => {
    result.failedStep = step;
    result.error = message(error);
  };

  let step: ReportBatchFailedStep = 'resolve-owner';
  try {
    // 1 — owner login ID from Report v2 (needs no user context).
    let loginId: string;
    try {
      loginId = parseUserLoginId(await client.getText(reportBatchPaths.reportV2(reportId), 'application/xml'));
    } catch (error) {
      const detail = error instanceof ConcurCallError ? `No report found for this ID (${error.message})` : message(error);
      fail('resolve-owner', detail);
      return finish(result);
    }
    result.ownerLoginId = loginId;

    // 2 — Reports v3 header. Concur reports some errors as HTTP 200 + Error payload.
    step = 'header-v3';
    const headerV3 = await client.getJson<Json & { Error?: { Message?: string } }>(reportBatchPaths.reportV3(reportId, loginId));
    if (headerV3.Error) throw new Error(headerV3.Error.Message?.trim() || 'Concur returned an error for this report ID');
    result.headerV3 = headerV3;

    // 4b — report comments need no UUID; LastComment is the v3 indicator.
    const commentsTask = str(headerV3.LastComment) === undefined && 'LastComment' in headerV3
      ? Promise.resolve(NONE)
      : section(async () => asArray<unknown>(await client.getJson<unknown>(reportBatchPaths.reportCommentsV4(reportId))));
    // Entries v3 flags gate the per-expense calls (6a–6c); fetched alongside the identity lookup.
    const entryFlagsTask = fetchEntryFlags(client, reportId, loginId);

    // 3 — Identity UUID.
    step = 'identity';
    let userId: string | null = null;
    let identityError: unknown = null;
    try {
      userId = await resolveIdentity(context, loginId);
      result.identityUserId = userId;
    } catch (error) {
      identityError = error;
    }
    if (!userId) {
      result.reportComments = await commentsTask;
      // Exceptions v4 needs the UUID: unknown, not empty — unless v3 already rules them out.
      if (headerV3.HasException !== false) result.reportExceptions = { state: 'unavailable' };
      await entryFlagsTask;
      fail('identity', identityError);
      return finish(result);
    }

    // 4, 4a — v4 header supplement and report-level exceptions, in parallel with 4b.
    const [headerV4, reportExceptions, reportComments] = await Promise.all([
      section(() => client.getJson<Json>(reportBatchPaths.reportV4(userId, reportId))),
      headerV3.HasException === false
        ? Promise.resolve(NONE)
        : section(async () => asArray<unknown>(await client.getJson<unknown>(reportBatchPaths.reportExceptionsV4(userId, reportId)))),
      commentsTask,
    ]);
    // A v4 header 404 is still a failure: the report exists (v3 returned it).
    result.headerV4 = headerV4.state === 'none' ? { state: 'unavailable', status: 404 } : headerV4;
    result.reportExceptions = reportExceptions;
    result.reportComments = reportComments;

    // 5 — Expenses v4.
    step = 'expenses-v4';
    const expenses = asArray<Json>(await client.getJson<unknown>(reportBatchPaths.expensesV4(userId, reportId)), 'expenses', 'Items');

    // 6 — per-expense exceptions, comments, attendees, gated by their indicators.
    const entryFlags = await entryFlagsTask;
    result.expenses = await mapPool(expenses, context.expenseConcurrency, (expense) => processExpense(client, reportId, expense, entryFlags));
  } catch (error) {
    fail(step, error);
  }
  return finish(result);
}

function unavailableSections(result: ReportBatchResult): number {
  const sections: Array<SectionResult<unknown>> = [result.headerV4, result.reportExceptions, result.reportComments];
  for (const expense of result.expenses) {
    sections.push(expense.exceptions, expense.comments, expense.attendees);
    if (expense.receipt) sections.push(expense.receipt);
  }
  return sections.filter((section) => section.state === 'unavailable').length;
}

function finish(result: ReportBatchResult): { row: ReportBatchRow; result: ReportBatchResult } {
  const header = result.headerV3 ?? {};
  const row: ReportBatchRow = {
    reportId: result.reportId,
    status: 'complete',
    retrievedAt: result.retrievedAt,
    ...(result.ownerLoginId ? { ownerLoginId: result.ownerLoginId } : {}),
    ...(str(header.Name) ? { reportName: str(header.Name) } : {}),
    ...(str(header.ApprovalStatusName) ? { approvalStatus: str(header.ApprovalStatusName) } : {}),
    ...(str(header.PaymentStatusName) ? { paymentStatus: str(header.PaymentStatusName) } : {}),
    ...(typeof header.Total === 'number' ? { total: header.Total } : {}),
    ...(str(header.CurrencyCode) ? { currencyCode: str(header.CurrencyCode) } : {}),
    ...(str(header.SubmitDate) ? { submitDate: str(header.SubmitDate) } : {}),
  };
  if (result.failedStep) {
    row.status = 'failed';
    row.failedStep = result.failedStep;
    row.error = result.error;
    return { row, result };
  }
  row.expenseCount = result.expenses.length;
  const unavailable = unavailableSections(result);
  if (unavailable > 0) {
    row.status = 'partial';
    row.sectionErrors = unavailable;
  }
  return { row, result };
}
