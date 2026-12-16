import { entityRequestHeaders } from '../entities/entityStore';

export type ApiLogSource = 'concur' | 'ai';

export interface ApiLogFile {
  name: string;
  size: number;
  modifiedAt: string;
}

export interface ApiLogEntry {
  level?: 'info' | 'warn' | 'error';
  requestDateTime?: string;
  method?: string;
  url?: string;
  responseStatus?: number;
  responseTimeMs?: number;
  correlationId?: string | null;
  requestParams?: unknown;
  responseBody?: unknown;
  /** Decoded JWT header + claims, present only on token-exchange entries. */
  tokenClaims?: Record<string, { header: unknown; payload: unknown }>;
}

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { headers: entityRequestHeaders(), cache: 'no-store' });
  if (!response.ok) throw new Error(`Unable to load API logs: HTTP ${response.status}`);
  return response.json() as Promise<T>;
}

function withSource(path: string, source: ApiLogSource): string {
  return source === 'ai' ? `${path}${path.includes('?') ? '&' : '?'}source=ai` : path;
}

export async function getLogFiles(source: ApiLogSource = 'concur'): Promise<ApiLogFile[]> {
  return (await getJson<{ files: ApiLogFile[] }>(withSource('/api/local/api-logs', source))).files;
}

export async function getLogEntries(name: string, source: ApiLogSource = 'concur'): Promise<ApiLogEntry[]> {
  return (await getJson<{ entries: ApiLogEntry[] }>(withSource(`/api/local/api-logs/${encodeURIComponent(name)}`, source))).entries;
}
