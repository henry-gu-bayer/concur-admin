/**
 * Concur call layer for the Report Batch retrieval.
 *
 * The batch runs server-side, so it cannot reuse the browser clients in
 * `src/api/reportsApi.ts` / `src/api/identityApi.ts` (server/ never imports
 * src/). The path builders below are deliberate copies of those browser
 * functions — they are the source of truth for every path and query string:
 * resolveReportOwnerLoginId, fetchReportById, resolveIdentityUserIdV4,
 * fetchReportV4, fetchReportExceptionsV4, fetchReportCommentsV4,
 * fetchReportExpensesV4, fetchExpenseExceptionsV4, fetchExpenseCommentsV4,
 * fetchExpenseAttendeeAssociationsV4 and fetchAttendeesV4ByIds. Keep both
 * sides identical when either changes.
 *
 * Every call goes through `upstreamFetch` (so the direct/proxy network mode
 * applies) and is logged through the shared logger (so token masking applies).
 */
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { getServerAccessToken, refreshServerAccessToken } from './concurAuth';
import { createEntityRegistry } from './entities';
import { logApiCall, logApiCallFailure } from './logger';
import { retryAfterMilliseconds } from './retrievalJobs';
import { upstreamFetch } from './upstreamFetch';

const REPORTS_V3_PATH = '/api/v3.0/expense/reports';
const ENTRIES_V3_PATH = '/api/v3.0/expense/entries';
const REPORT_V2_PATH = '/api/expense/expensereport/v2.0/report';
const REPORTS_V4_PATH = '/expensereports/v4/users';
const REPORTS_V4_SYSTEM_PATH = '/expensereports/v4/reports';
const ATTENDEES_V4_PATH = '/v4/attendees';
const IDENTITY_V4_USERS_PATH = '/profile/identity/v4/Users';

/** Extra attempts for a transient failure (408/429/502/503/504 or transport error). */
const MAX_RETRIES = 4;
const REQUEST_TIMEOUT_MS = 60_000;
const RETRYABLE_STATUSES = new Set([408, 429, 502, 503, 504]);
/**
 * The Expense v4 comments and attendees endpoints reject a missing or
 * wildcard Accept-Language with HTTP 400 "Accept-Language provided is
 * invalid". undici sends `*` by default, so every call sets the same explicit
 * language the browser proxy (`handleApiRequest` in concurAuth.ts) uses.
 */
const ACCEPT_LANGUAGE = 'en-US';

export class ConcurCallError extends Error {
  constructor(message: string, readonly status?: number, readonly retryAfterMs?: number) {
    super(message);
    this.name = 'ConcurCallError';
  }
}

function segment(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`A ${label} is required`);
  return encodeURIComponent(trimmed);
}

/** SCIM string literal escaping — same as `escapeScimValue` in src/api/identityApi.ts. */
function escapeScimValue(value: string): string {
  return value.trim().replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export const reportBatchPaths = {
  reportV2: (reportId: string) => `${REPORT_V2_PATH}/${segment(reportId, 'report ID')}`,
  reportV3: (reportId: string, loginId: string) =>
    `${REPORTS_V3_PATH}/${segment(reportId, 'report ID')}?${new URLSearchParams({ user: loginId.trim() }).toString()}`,
  identityByLogin: (loginId: string) => {
    if (!loginId.trim()) throw new Error('A login ID is required');
    const params = new URLSearchParams({
      filter: `userName eq "${escapeScimValue(loginId)}"`,
      attributes: 'id,userName',
      count: '2',
    });
    return `${IDENTITY_V4_USERS_PATH}?${params.toString()}`;
  },
  /** Same as buildEntriesPath in src/api/reportsApi.ts. */
  entriesV3: (reportId: string, loginId: string) => {
    const params = new URLSearchParams({ limit: '100', reportID: reportId.trim() });
    if (!reportId.trim()) throw new Error('A report ID is required');
    if (loginId.trim()) params.set('user', loginId.trim());
    return `${ENTRIES_V3_PATH}?${params.toString()}`;
  },
  reportV4: (userId: string, reportId: string) =>
    `${REPORTS_V4_PATH}/${segment(userId, 'user ID')}/context/TRAVELER/reports/${segment(reportId, 'report ID')}`,
  reportExceptionsV4: (userId: string, reportId: string) =>
    `${reportBatchPaths.reportV4(userId, reportId)}/exceptions?${new URLSearchParams({ excludeExpenses: 'true' }).toString()}`,
  reportCommentsV4: (reportId: string) =>
    `${REPORTS_V4_SYSTEM_PATH}/${segment(reportId, 'report ID')}/comments?${new URLSearchParams({ includeAllComments: 'false' }).toString()}`,
  expensesV4: (userId: string, reportId: string) => `${reportBatchPaths.reportV4(userId, reportId)}/expenses`,
  expenseExceptionsV4: (reportId: string, expenseId: string) =>
    `${REPORTS_V4_SYSTEM_PATH}/${segment(reportId, 'report ID')}/exceptions?${new URLSearchParams({ expenseId: expenseId.trim() }).toString()}`,
  expenseCommentsV4: (reportId: string, expenseId: string) =>
    `${REPORTS_V4_SYSTEM_PATH}/${segment(reportId, 'report ID')}/comments?${new URLSearchParams({ expenseId: expenseId.trim(), includeAllComments: 'true' }).toString()}`,
  expenseAttendeesV4: (reportId: string, expenseId: string) =>
    `${REPORTS_V4_SYSTEM_PATH}/${segment(reportId, 'report ID')}/expenses/${segment(expenseId, 'expense ID')}/attendees`,
  attendeesV4: (ids: string[]) => {
    if (ids.length === 0 || ids.length > 10) throw new Error('Attendees v4 accepts 1 to 10 IDs per request');
    return `${ATTENDEES_V4_PATH}?${new URLSearchParams({ id: ids.join(',') }).toString()}`;
  },
};

const xmlParser = new XMLParser({ removeNSPrefix: true, ignoreAttributes: true, parseTagValue: false });

function findKey(node: unknown, key: string): unknown {
  if (!node || typeof node !== 'object') return undefined;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findKey(item, key);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  const record = node as Record<string, unknown>;
  if (key in record) return record[key];
  for (const value of Object.values(record)) {
    const found = findKey(value, key);
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * Read UserLoginID from a Report v2 XML body. The root element name and the
 * namespace vary by Concur release, so the first UserLoginID anywhere wins.
 */
export function parseUserLoginId(xml: string): string {
  if (!xml.trim() || XMLValidator.validate(xml) !== true) {
    throw new Error('Concur Report v2 returned unparseable XML');
  }
  const value = findKey(xmlParser.parse(xml), 'UserLoginID');
  const login = typeof value === 'string' ? value.trim() : '';
  if (!login) throw new Error('Report v2 did not return a UserLoginID for this report');
  return login;
}

/**
 * A short, human-readable failure: the HTTP status plus Concur's own message
 * when the body carries one. The raw body is never echoed into stored
 * results — it is already in the masked API log.
 */
export function concurErrorMessage(status: number, body: string): string {
  let detail = '';
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    const candidate = [parsed.errorMessage, parsed.message, parsed.Message, parsed.error_description, parsed.error]
      .find((value) => typeof value === 'string' && value.trim());
    detail = typeof candidate === 'string' ? candidate.trim() : '';
  } catch {
    const message = /<Message>([^<]+)<\/Message>/i.exec(body)?.[1]?.trim();
    detail = message ?? '';
  }
  return detail ? `HTTP ${status} — ${detail.slice(0, 160)}` : `HTTP ${status}`;
}

/** NextPage comes back as an absolute URI; keep path + query for the same base URL. */
export function toRelativePath(uri: string): string {
  const url = new URL(uri);
  return `${url.pathname}${url.search}`;
}

/**
 * Receipt images are stored with an extension taken from the response type,
 * because the file name is `<expenseId><extension>` and the format is not
 * always the PDF the browser preview assumes.
 */
export function fileExtension(contentType: string, url: string): string {
  const type = contentType.split(';')[0].trim().toLowerCase();
  const known: Record<string, string> = {
    'application/pdf': '.pdf',
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/tiff': '.tif',
    'image/gif': '.gif',
    'image/bmp': '.bmp',
    'image/webp': '.webp',
  };
  if (known[type]) return known[type];
  const fromUrl = /\.([a-z0-9]{2,5})(?:\?|#|$)/i.exec(url)?.[1];
  return fromUrl ? `.${fromUrl.toLowerCase()}` : '.bin';
}

/** An imaging URL is accepted only for the selected entity's hosts (see concurAuth.ts). */
function receiptHostAllowed(url: URL, baseUrl: string): boolean {
  const apiHost = new URL(baseUrl).hostname.toLowerCase();
  const host = url.hostname.toLowerCase();
  return url.protocol === 'https:' && (host === apiHost || host === `www-${apiHost}`) && url.pathname.startsWith('/imaging/web/file/');
}

function headerMap(headers: { forEach: (cb: (v: string, k: string) => void) => void }): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((v, k) => {
    out[k.toLowerCase()] = v;
  });
  return out;
}

export interface ConcurClient {
  getJson<T>(path: string): Promise<T>;
  getText(path: string, accept: string): Promise<string>;
  /**
   * Download a signed Concur file (a receipt image). The target is the exact
   * absolute URL Image v1 returned, so — unlike API paths — it is validated
   * against the selected entity first (same rule as `resolveReceiptFileUrl` in
   * concurAuth.ts) and sent without the Bearer token: it is a pre-signed link.
   */
  getFile(url: string): Promise<{ body: Buffer; contentType: string; extension: string }>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryable(error: unknown): boolean {
  if (!(error instanceof ConcurCallError)) return true; // transport failure
  return error.status !== undefined && RETRYABLE_STATUSES.has(error.status);
}

export function createConcurClient(
  entityId: string,
  options: { sleep?: (ms: number) => Promise<void> } = {},
): ConcurClient {
  const sleep = options.sleep ?? defaultSleep;
  const baseUrl = createEntityRegistry().require(entityId).baseUrl;

  /** One HTTP exchange, logged. Throws ConcurCallError for non-OK statuses. */
  async function once(path: string, accept: string, token: string): Promise<string> {
    const url = `${baseUrl}${path}`;
    // Accept-Encoding is intentionally not set: undici negotiates and decodes it.
    const requestHeaders = { Authorization: `Bearer ${token}`, Accept: accept, 'Accept-Language': ACCEPT_LANGUAGE };
    const startedAt = Date.now();
    let response: Awaited<ReturnType<typeof upstreamFetch>>;
    try {
      response = await upstreamFetch(url, { method: 'GET', headers: requestHeaders, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (error) {
      logApiCallFailure(entityId, {
        method: 'GET', url, requestHeaders, requestBody: '',
        error: error instanceof Error ? error.message : String(error), responseTimeMs: Date.now() - startedAt,
      });
      throw error;
    }
    const text = await response.text();
    const headers = headerMap(response.headers);
    logApiCall(entityId, {
      method: 'GET', url, requestHeaders, requestBody: '',
      response: { status: response.status, headers, body: text }, responseTimeMs: Date.now() - startedAt,
    });
    if (!response.ok) {
      throw new ConcurCallError(
        concurErrorMessage(response.status, text),
        response.status,
        retryAfterMilliseconds(headers['retry-after']),
      );
    }
    return text;
  }

  /** A 401 refreshes the server token once; the refreshed call is not retried for 401 again. */
  async function authorized(path: string, accept: string): Promise<string> {
    const token = await getServerAccessToken(entityId);
    try {
      return await once(path, accept, token);
    } catch (error) {
      if (!(error instanceof ConcurCallError) || error.status !== 401) throw error;
      return once(path, accept, await refreshServerAccessToken(entityId));
    }
  }

  async function withRetry(path: string, accept: string): Promise<string> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await authorized(path, accept);
      } catch (error) {
        if (attempt >= MAX_RETRIES || !retryable(error)) throw error;
        const retryAfter = error instanceof ConcurCallError ? error.retryAfterMs : undefined;
        const backoff = Math.min(30_000, 1_000 * 2 ** attempt) + Math.floor(Math.random() * 250);
        await sleep(retryAfter ?? backoff);
      }
    }
  }

  /**
   * One signed-file download, logged without the signature. Transport retries
   * and a token refresh apply exactly as for API calls.
   */
  async function fileOnce(url: string): Promise<{ body: Buffer; contentType: string; extension: string }> {
    let target: URL;
    try { target = new URL(url); } catch { throw new ConcurCallError('Receipt image URL is not absolute'); }
    if (!receiptHostAllowed(target, baseUrl)) {
      throw new ConcurCallError('Receipt image URL is outside the selected Concur entity');
    }
    const loggedUrl = `${target.origin}/imaging/web/file/***`;
    const requestHeaders = { Accept: 'application/pdf,application/octet-stream;q=0.9,*/*;q=0.8' };
    const startedAt = Date.now();
    let response: Awaited<ReturnType<typeof upstreamFetch>>;
    try {
      response = await upstreamFetch(target.toString(), { method: 'GET', headers: requestHeaders, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (error) {
      logApiCallFailure(entityId, {
        method: 'GET', url: loggedUrl, requestHeaders, requestBody: '',
        error: error instanceof Error ? error.message : String(error), responseTimeMs: Date.now() - startedAt,
      });
      throw error;
    }
    const body = Buffer.from(await response.arrayBuffer());
    const contentType = response.headers.get('content-type') ?? '';
    const headers = headerMap(response.headers);
    logApiCall(entityId, {
      method: 'GET', url: loggedUrl, requestHeaders, requestBody: '',
      // Binary receipt data is never written to the log; only its type and size.
      response: { status: response.status, headers, body: `[binary ${contentType || 'unknown'} ${body.length} bytes]` },
      responseTimeMs: Date.now() - startedAt,
    });
    if (!response.ok) throw new ConcurCallError(`Receipt image download failed: HTTP ${response.status}`, response.status);
    return { body, contentType, extension: fileExtension(contentType, target.toString()) };
  }

  return {
    async getFile(url: string) {
      for (let attempt = 0; ; attempt += 1) {
        try {
          return await fileOnce(url);
        } catch (error) {
          if (attempt >= MAX_RETRIES || !retryable(error)) throw error;
          const retryAfter = error instanceof ConcurCallError ? error.retryAfterMs : undefined;
          await sleep(retryAfter ?? Math.min(30_000, 1_000 * 2 ** attempt) + Math.floor(Math.random() * 250));
        }
      }
    },
    async getJson<T>(path: string): Promise<T> {
      const text = await withRetry(path, 'application/json');
      try {
        return JSON.parse(text) as T;
      } catch {
        throw new ConcurCallError('Concur returned a response that is not valid JSON');
      }
    },
    getText: (path, accept) => withRetry(path, accept),
  };
}
