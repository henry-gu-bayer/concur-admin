/**
 * Local AI endpoints backed by myGenAssist (MGA).
 *
 * Everything here is server-side: the browser sends a Concur entity + report ID,
 * and this module builds a **minimised** prompt from the data already exported
 * by Report Batch. The MGA access token never reaches the browser.
 *
 * Data minimisation: login IDs, attendee names, and vendor names are replaced
 * with stable placeholders (`owner`, `attendee-1`, `vendor`) before the prompt
 * is built, because they are not needed to explain a report or check a receipt,
 * and prompts do not leave the company network. Amounts, dates, statuses, and
 * exception messages are kept.
 */
import { existsSync, readFileSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { MgaError, mgaChatJson, type MgaContentPart } from './mgaClient';
import { describeMgaConfig, readMgaConfig, type MgaConfig } from './mgaConfig';
import { readResult, reportFilePath } from './reportBatchStore';
import {
  cancelReceiptExtraction, extractReceiptDocument, getReceiptExtractionStatus, ReceiptExtractionError,
  startReceiptExtraction,
} from './receiptExtract';
import { detectReceiptFormat, readReceiptDocument, RECEIPT_MIME_BY_FORMAT, toReceiptPage } from './receiptImage';

/** Images larger than this are rejected: base64 inflates by ~4/3. */
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

export interface AiStatus {
  configured: boolean;
  baseUrl?: string;
  defaultModel?: string;
  imageModel?: string;
  error?: string;
}

export function getAiStatus(env: Record<string, string | undefined> = process.env): AiStatus {
  try {
    return { ...describeMgaConfig(readMgaConfig(env)) };
  } catch (error) {
    // A malformed MGA_* value is a configuration error, not an outage: report
    // it so the UI can say exactly what is wrong.
    return { configured: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/* ── Shared helpers ─────────────────────────────────────────────────── */

type Json = Record<string, unknown>;

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function money(value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const amount = (value as Json).value;
  const currency = (value as Json).currencyCode;
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return undefined;
  return `${amount}${typeof currency === 'string' && currency ? ` ${currency}` : ''}`;
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/* ── Receipt check ──────────────────────────────────────────────────── */

export interface ReceiptCheck {
  documentType: string;
  merchant?: string;
  date?: string;
  total?: string;
  currency?: string;
  matchesExpense: 'yes' | 'no' | 'unclear';
  issues: string[];
  notes?: string;
}

const RECEIPT_SYSTEM = [
  'You check a receipt image against one expense record from a SAP Concur report.',
  'Return JSON only:',
  '{"documentType": string, "merchant": string, "date": "YYYY-MM-DD", "total": string, "currency": string,"matchesExpense": "yes"|"no"|"unclear", "issues": string[], "notes": string}',
  'Compare date and total with the expense. List concrete discrepancies in issues.',
  'If the image is unreadable or is not a receipt, say so in notes and use matchesExpense "unclear".',
].join('\n');

/** Locate the stored receipt for one expense. */
export function findReceiptFile(entityId: string, reportId: string, expenseId: string): {
  fileName: string; contentType: string; bytes: Buffer;
} | { state: 'none' } {
  const result = readResult(entityId, reportId);
  const item = result?.expenses.find((entry) => {
    const expense = entry.expense as Json;
    return str(expense.expenseId) === expenseId || str(expense.id) === expenseId;
  });
  const receipt = item?.receipt;
  if (!receipt || receipt.state !== 'ok') return { state: 'none' };
  const path = reportFilePath(entityId, reportId, receipt.data.fileName);
  if (!existsSync(path)) return { state: 'none' };
  const bytes = readFileSync(path);
  // Prefer the format the bytes actually are: a `.bin` fallback (no type in the
  // Image v1 response) would otherwise look like an unknown format to callers.
  const contentType = receipt.data.contentType || RECEIPT_MIME_BY_FORMAT[detectReceiptFormat(bytes)] || 'application/octet-stream';
  return { fileName: receipt.data.fileName, contentType, bytes };
}

export async function checkReceipt(config: MgaConfig, entityId: string, reportId: string, expenseId: string): Promise<ReceiptCheck & { model: string }> {
  if (!config.imageModel) throw new AiError(503, 'No MGA image model is configured (MGA_IMAGE_MODEL).');
  const result = readResult(entityId, reportId);
  if (!result) throw new AiError(404, 'This report has not been exported yet.');
  const item = result.expenses.find((entry) => {
    const expense = entry.expense as Json;
    return str(expense.expenseId) === expenseId || str(expense.id) === expenseId;
  });
  if (!item) throw new AiError(404, 'This expense is not in the exported report.');

  const file = findReceiptFile(entityId, reportId, expenseId);
  if ('state' in file) throw new AiError(404, 'No receipt image was stored for this expense.');
  if (file.bytes.length > MAX_IMAGE_BYTES) throw new AiError(413, `The receipt file is too large for AI analysis (${file.bytes.length} bytes).`);
  // Identify the format from the bytes: the stored file name is
  // `<expenseId><extension>` and falls back to `.bin` when Image v1 returned no
  // content type, so the extension alone would reject a readable receipt.
  const page = toReceiptPage(file.bytes, file.contentType);
  if (page.kind === 'unsupported') throw new AiError(415, page.reason);

  const expense = item.expense as Json;
  const context = [
    `Expense type: ${str(expense.expenseTypeName) ?? str((expense.expenseType as Json)?.name) ?? 'unknown'}`,
    `Transaction date: ${str(expense.transactionDate) ?? 'unknown'}`,
    `Transaction amount: ${money(expense.transactionAmount) ?? 'unknown'}`,
    str(expense.businessPurpose) ? `Business purpose: ${truncate(str(expense.businessPurpose)!, 200)}` : '',
    str(expense.vendorDescription) ? 'Vendor: redacted' : '',
  ].filter(Boolean).join('\n');

  const dataUrl = `data:${page.contentType};base64,${page.bytes.toString('base64')}`;
  const content: MgaContentPart[] = [
    { type: 'text', text: `Expense record:\n${context}\n\nCheck the attached receipt against this record.` },
    { type: 'image_url', image_url: { url: dataUrl, detail: 'high' } },
  ];
  const { value, result: chat } = await mgaChatJson<ReceiptCheck>(config, {
    feature: 'receipt-check',
    model: config.imageModel,
    messages: [
      { role: 'system', content: RECEIPT_SYSTEM },
      { role: 'user', content },
    ],
    temperature: 0,
  });
  const matches = value.matchesExpense === 'yes' || value.matchesExpense === 'no' ? value.matchesExpense : 'unclear';
  return {
    documentType: typeof value.documentType === 'string' ? value.documentType : 'unknown',
    merchant: str(value.merchant),
    date: str(value.date),
    total: str(value.total),
    currency: str(value.currency),
    matchesExpense: matches,
    issues: Array.isArray(value.issues) ? value.issues.map(String) : [],
    notes: str(value.notes),
    model: chat.model,
  };
}

/* ── HTTP ───────────────────────────────────────────────────────────── */

export class AiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'AiError';
  }
}

function sendJson(res: ServerResponse, code: number, body: unknown): void {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function sendError(res: ServerResponse, error: unknown): void {
  if (error instanceof AiError) return sendJson(res, error.status, { error: error.message });
  if (error instanceof ReceiptExtractionError) return sendJson(res, error.status, { error: error.message });
  if (error instanceof MgaError) {
    // 429/503 mean "try later"; other MGA statuses are configuration/model issues.
    return sendJson(res, error.status === 429 ? 429 : error.status === 503 ? 503 : 502, { error: error.message });
  }
  sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
}

function requireConfig(): MgaConfig {
  let config: MgaConfig | null;
  try {
    config = readMgaConfig();
  } catch (error) {
    throw new AiError(503, error instanceof Error ? error.message : String(error));
  }
  if (!config) throw new AiError(503, 'AI is not configured: set MGA_BASE_URL and MGA_ACCESS_TOKEN in .env.');
  return config;
}

/** GET /api/local/ai/status */
export function handleAiStatus(res: ServerResponse): void {
  sendJson(res, 200, getAiStatus());
}

function readBody(req: import('node:http').IncomingMessage, limit: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new AiError(413, `Request body exceeds ${limit} bytes`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf-8') || '{}'));
      } catch {
        reject(new AiError(400, 'Request body is not valid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function requiredString(body: unknown, key: string): string {
  const value = body && typeof body === 'object' ? (body as Json)[key] : undefined;
  if (typeof value !== 'string' || !value.trim()) throw new AiError(400, `"${key}" is required`);
  return value.trim();
}

/**
 * POST /api/local/ai/receipt-analyze — body { receiptBase64, contentType?, context? }
 *
 * Analyses a receipt the browser already holds (the Expense Reports view
 * downloads it through Image v1), so live reports need no local export. The
 * payload is a data URL or bare base64, at most MAX_ANALYZE_BYTES decoded.
 * Nothing is stored: the result belongs to the view that asked for it.
 */
export async function handleAnalyzeUploadedReceipt(req: import('node:http').IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const config = requireConfig();
    if (!config.imageModel) throw new AiError(503, 'No MGA image model is configured (MGA_IMAGE_MODEL).');
    const body = await readBody(req, MAX_ANALYZE_BODY_BYTES) as Json;
    const raw = requiredString(body, 'receiptBase64');
    const dataUrl = /^data:([^;,]*)/i.exec(raw);
    const base64 = raw.startsWith('data:') ? raw.slice(raw.indexOf(',') + 1) : raw;
    const buffer = Buffer.from(base64, 'base64');
    if (buffer.length === 0) throw new AiError(400, 'The receipt payload is empty');
    if (buffer.length > MAX_ANALYZE_BYTES) throw new AiError(413, `The receipt is too large (${buffer.length} bytes)`);
    if (buffer.length === 1 && buffer[0] === 0) throw new AiError(400, 'The receipt payload is not valid base64');
    const context = typeof body.context === 'string' ? body.context.slice(0, 2000) : 'No expense record was provided.';
    const started = Date.now();
    // The browser reports the blob's type in the data URL; it is only a hint,
    // because a phone photo downloaded through Image v1 may arrive untyped.
    const extracted = await extractReceiptDocument(config, buffer, context, 'receipt-analyze', dataUrl?.[1]);
    sendJson(res, 200, {
      analysis: {
        fields: extracted.fields,
        model: extracted.model,
        source: extracted.source,
        totalPages: extracted.totalPages,
        pageCount: extracted.pages.length,
        elapsedMs: Date.now() - started,
      },
    });
  } catch (error) {
    sendError(res, error);
  }
}

const MAX_ANALYZE_BYTES = 12 * 1024 * 1024;
/** Base64 inflates by 4/3, plus JSON overhead. */
const MAX_ANALYZE_BODY_BYTES = 20 * 1024 * 1024;

/** POST /api/local/ai/receipt-check — body { reportId, expenseId } */
export async function handleCheckReceipt(req: import('node:http').IncomingMessage, res: ServerResponse, entityId: string): Promise<void> {
  try {
    const config = requireConfig();
    const body = await readBody(req, 8 * 1024);
    sendJson(res, 200, { check: await checkReceipt(config, entityId, requiredString(body, 'reportId'), requiredString(body, 'expenseId')) });
  } catch (error) {
    sendError(res, error);
  }
}
/* ── Receipt extraction job (Report Batch) ───────────────────────────── */

/**
 * POST /api/local/ai/receipt-extract — body { reportId, expenseIds? }
 * Starts a background extraction job and returns its initial status.
 */
export async function handleStartReceiptExtraction(req: import('node:http').IncomingMessage, res: ServerResponse, entityId: string): Promise<void> {
  try {
    const config = requireConfig();
    const body = await readBody(req, 8 * 1024);
    const reportId = requiredString(body, 'reportId');
    const rawIds = (body as Json).expenseIds;
    const expenseIds = Array.isArray(rawIds)
      ? rawIds.filter((id): id is string => typeof id === 'string' && id.trim() !== '').map((id) => id.trim())
      : undefined;
    sendJson(res, 202, { status: startReceiptExtraction(entityId, config, reportId, expenseIds) });
  } catch (error) {
    sendError(res, error);
  }
}

/**
 * GET /api/local/ai/receipt-extract/{reportId} — current job status and stored
 * results. Polled by the UI while the job runs.
 */
export function handleGetReceiptExtraction(res: ServerResponse, entityId: string, reportId: string): void {
  try {
    sendJson(res, 200, { status: getReceiptExtractionStatus(entityId, reportId) });
  } catch (error) {
    sendError(res, error);
  }
}

/** POST /api/local/ai/receipt-extract/{reportId}/cancel */
export function handleCancelReceiptExtraction(res: ServerResponse, entityId: string, reportId: string): void {
  try {
    sendJson(res, 200, { cancelled: cancelReceiptExtraction(entityId), status: getReceiptExtractionStatus(entityId, reportId) });
  } catch (error) {
    sendError(res, error);
  }
}

/**
 * GET /api/local/ai/receipt-pages/{reportId}/{expenseId}/{page} — one page image
 * of a stored receipt, read on demand.
 *
 * Decoding here rather than only serving saved extraction pages means the UI can
 * show what the model would read before (or without) running an extraction.
 * Only a receipt that Report Batch actually stored is reachable.
 */
export function handleGetReceiptPage(res: ServerResponse, entityId: string, reportId: string, expenseId: string, page: number): void {
  try {
    const file = findReceiptFile(entityId, reportId, expenseId);
    if ('state' in file) return sendJson(res, 404, { error: 'No receipt is stored for this expense' });
    const parsed = readReceiptDocument(file.bytes);
    if (parsed.kind === 'unsupported') return sendJson(res, 415, { error: parsed.reason });
    if (parsed.kind !== 'images') return sendJson(res, 415, { error: 'This receipt has no page image' });
    const requested = parsed.pages.find((entry) => entry.index === page);
    if (!requested) return sendJson(res, 404, { error: `Page ${page} does not exist (the file has ${parsed.pages.length} image pages)` });
    res.writeHead(200, { 'Content-Type': requested.contentType, 'Cache-Control': 'no-store' });
    res.end(requested.bytes);
  } catch (error) {
    sendError(res, error);
  }
}
