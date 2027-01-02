import { entityRequestHeaders } from '../entities/entityStore';

/** Retrieval parameters saved on the server, shared by every feature that runs one. */
export interface RetrievalSettings {
  lookbackDays: number;
  maxReports: number;
  maxRequests: number;
  candidateCountry: string;
  scanReports: boolean;
  listItems: boolean;
}

export const DEFAULT_RETRIEVAL_SETTINGS: RetrievalSettings = {
  lookbackDays: 500,
  maxReports: 100,
  maxRequests: 10_000,
  candidateCountry: '',
  scanReports: true,
  listItems: false,
};

const BASE = '/api/local/settings';

async function request<T>(method: 'GET' | 'POST', body?: unknown): Promise<T> {
  const response = await fetch(BASE, {
    method,
    headers: body === undefined
      ? entityRequestHeaders()
      : { ...entityRequestHeaders(), 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    cache: 'no-store',
  });
  const payload = await response.json().catch(() => null) as ({ error?: string } & T) | null;
  if (!response.ok) throw new Error(payload?.error ?? `Settings request failed: HTTP ${response.status}`);
  return payload as T;
}

export async function getRetrievalSettings(): Promise<RetrievalSettings> {
  return (await request<{ retrieval: RetrievalSettings }>('GET')).retrieval;
}

export async function saveRetrievalSettings(settings: RetrievalSettings): Promise<RetrievalSettings> {
  return (await request<{ retrieval: RetrievalSettings }>('POST', { retrieval: settings })).retrieval;
}
