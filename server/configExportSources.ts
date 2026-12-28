import { XMLParser } from 'fast-xml-parser';
import type { ConfigRecord } from '../src/configurationExportTypes';
import { createConcurClient } from './reportBatchConcur';

export const record = (value: unknown): ConfigRecord => value && typeof value === 'object' && !Array.isArray(value) ? value as ConfigRecord : {};
export const str = (value: unknown): string => typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
export function records(value: unknown): ConfigRecord[] {
  return Array.isArray(value) ? value.filter(item => item && typeof item === 'object' && !Array.isArray(item)) : [];
}
export function listRecords(value: unknown, ...keys: string[]): ConfigRecord[] {
  if (Array.isArray(value)) return records(value);
  const data = record(value);
  for (const key of keys) if (Array.isArray(data[key])) return records(data[key]);
  throw new Error('Unexpected API collection shape');
}
export const enc = encodeURIComponent;
export const identity = (value: ConfigRecord, keys: string[]): string => keys.map(key => str(value[key])).find(Boolean) ?? '';
export const same = (a: string, b: string): boolean => !!a && !!b && a.toLowerCase() === b.toLowerCase();
/** Form-fields returns some v4 UUIDs as 32 hex digits; Lists returns hyphenated UUIDs.
 * Treat these two observed spellings of a UUID as the same identity only. */
export function canonicalUuid(value: string): string {
  if (!/^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(value)) return value;
  const hex = value.replace(/-/g, '').toLowerCase();
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
export const sameId = (a: string, b: string) => same(canonicalUuid(a), canonicalUuid(b));
export const groupBase = '/expenseconfig/v4';
export const formsBase = '/api/expense/expensereport/v1.1/report';
export const expenseBase = '/expensereports/v4/reports';
export const allowedFormTypes = { reportHeader: 'RPTINFO', expenseEntry: 'ENTRYINFO' } as const;

const xml = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true, parseTagValue: false, isArray: name => ['FormType', 'FormData', 'FormField'].includes(name) });
export function xmlCollection(body: string, root: string, child: string): ConfigRecord[] {
  const parsed = record(xml.parse(body));
  if (!(root in parsed)) throw new Error(`Unexpected XML catalogue: ${root}`);
  return records(record(parsed[root])[child]);
}

/** Use the existing logged, authenticated server transport; never forward a supplied URL. */
export function createExportSource(entityId: string, beforeRequest: () => void) {
  const client = createConcurClient(entityId);
  return {
    async json(path: string): Promise<unknown> { beforeRequest(); return client.getJson(path); },
    async xml(path: string): Promise<string> { beforeRequest(); return client.getText(path, 'application/xml'); },
  };
}
export type ExportSource = ReturnType<typeof createExportSource>;

export function nextPage(value: unknown, current: string, listApi = false): string | null {
  const data = record(value);
  const currentUrl = new URL(current, 'https://local.invalid');
  if (listApi) {
    // In UAT the first-level API returns a next link using /items instead of
    // /children. Use its page metadata to stay on the requested list-scoped
    // operation, particularly for a shared item's child traversal.
    const page = record(data.page);
    const number = Number(page.number ?? page.pageNumber ?? 0);
    const total = Number(page.totalPages ?? 0);
    if (number > 0 && Number.isInteger(number) && Number.isInteger(total) && total >= number) {
      if (number !== Number(currentUrl.searchParams.get('page') ?? 1)) throw new Error('List item response page does not match requested page');
      if (number === total) return null;
      currentUrl.searchParams.set('page', String(number + 1));
      return `${currentUrl.pathname}${currentUrl.search}`;
    }
  }
  const nextLink = records(data.links).find(link => link.rel === 'next');
  const next = str(data.NextPage) || str(nextLink?.href);
  if (!next) return null;
  const uri = new URL(next, currentUrl);
  const normalizedPath = (path: string) => path.replace(/\/$/, '');
  if (normalizedPath(uri.pathname) !== normalizedPath(currentUrl.pathname)) throw new Error('Unexpected pagination path');
  const path = `${uri.pathname}${uri.search}`;
  if (path === current) throw new Error('Repeated pagination link');
  return path;
}

/** Preserve configuration properties but remove credentials and signed URL parameters. */
export function sanitized(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitized);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([key]) => !/authorization|password|secret|access.?token|refresh.?token|client.?id|set-cookie/i.test(key)).map(([key, item]) => [key, sanitized(item)]));
  if (typeof value === 'string' && /^https?:\/\//i.test(value)) {
    try { const url = new URL(value); url.search = ''; url.hash = ''; return url.toString(); } catch { return value; }
  }
  return value;
}
