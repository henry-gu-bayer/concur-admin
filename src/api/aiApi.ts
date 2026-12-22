/**
 * Local AI routes backed by myGenAssist. The browser never sees the MGA token:
 * the server builds the prompt from the exported report and calls MGA.
 */
import { entityRequestHeaders } from '../entities/entityStore';
import type { AiReceiptCheck, AiStatus, ReceiptExtractionStatus, ReceiptFields } from '../types';

const BASE = '/api/local/ai';

/**
 * While a receipt-extraction job runs, each receipt takes ~30–75 s on the vision
 * model, so polling every 3 s keeps the list responsive without adding load.
 */
export const RECEIPT_EXTRACT_POLL_MS = 3_000;

async function request<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${BASE}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? entityRequestHeaders() : { ...entityRequestHeaders(), 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    cache: 'no-store',
  });
  const payload = await response.json().catch(() => null) as ({ error?: string } & T) | null;
  if (!response.ok) throw new Error(payload?.error ?? `AI request failed: HTTP ${response.status}`);
  return payload as T;
}

export async function getAiStatus(): Promise<AiStatus> {
  return request<AiStatus>('/status');
}

export async function checkReceipt(reportId: string, expenseId: string): Promise<AiReceiptCheck> {
  return (await request<{ check: AiReceiptCheck }>('/receipt-check', { reportId, expenseId })).check;
}
export async function startReceiptExtraction(reportId: string, expenseIds?: string[]): Promise<ReceiptExtractionStatus> {
  return (await request<{ status: ReceiptExtractionStatus }>('/receipt-extract', { reportId, ...(expenseIds?.length ? { expenseIds } : {}) })).status;
}

export async function getReceiptExtraction(reportId: string): Promise<ReceiptExtractionStatus> {
  return (await request<{ status: ReceiptExtractionStatus }>(`/receipt-extract/${encodeURIComponent(reportId)}`)).status;
}

export async function cancelReceiptExtraction(reportId: string): Promise<ReceiptExtractionStatus> {
  return (await request<{ status: ReceiptExtractionStatus }>(`/receipt-extract/${encodeURIComponent(reportId)}/cancel`, {})).status;
}

/** URL of the page image the model read; served from the report folder. */
export function receiptPageUrl(reportId: string, expenseId: string, page: number): string {
  return `${BASE}/receipt-pages/${encodeURIComponent(reportId)}/${encodeURIComponent(expenseId)}/${page}`;
}

/** Result of analysing a receipt the browser already downloaded (live report). */
export interface UploadedReceiptAnalysis {
  fields: ReceiptFields;
  model: string;
  source: 'images' | 'text';
  totalPages: number;
  pageCount: number;
  elapsedMs: number;
}

/**
 * Analyse a receipt blob already held by the browser. Used by Expense Reports,
 * which downloads the receipt through Image v1 and has no local export.
 */
export async function analyzeUploadedReceipt(blob: Blob, context: string): Promise<UploadedReceiptAnalysis> {
  const dataUrl = await blobToDataUrl(blob);
  return (await request<{ analysis: UploadedReceiptAnalysis }>('/receipt-analyze', { receiptBase64: dataUrl, context })).analysis;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read the receipt file'));
    reader.readAsDataURL(blob);
  });
}
