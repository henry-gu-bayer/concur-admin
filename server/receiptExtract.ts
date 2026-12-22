/**
 * Receipt extraction: read the stored receipt PDF, pull out its page images,
 * and ask the MGA image model for the fields an expense administrator needs.
 *
 * Why a job and not one request: a single page takes ~50–70 s on the vision
 * model (measured), so extracting a report with 10 receipts is minutes. The job
 * runs in the background and persists each result as it finishes, so the UI can
 * start it, poll, and show partial progress — the same shape as Report Batch.
 *
 * Results are stored in the report folder (`receipt-extractions.json`, page
 * images under `receipt-pages/`) so a re-open in the UI is free and the work is
 * never paid for twice. Page images are kept because the administrator must be
 * able to compare what the model saw with what it reported.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readJsonSnapshot, writeJsonSnapshot } from './snapshotFiles';
import { MgaError, mgaChatJson, type MgaContentPart } from './mgaClient';
import type { MgaConfig } from './mgaConfig';
import { MAX_PAGES } from './receiptPdf';
import { readReceiptDocument } from './receiptImage';
import { readResult, reportFilePath, type ReportBatchResult } from './reportBatchStore';

export const RECEIPT_EXTRACT_FILE = 'receipt-extractions.json';
const RECEIPT_PAGES_DIR = 'receipt-pages';

/* ── Stored shapes (mirrored in src/types.ts) ───────────────────────── */

export type ReceiptItemState = 'pending' | 'running' | 'ok' | 'failed' | 'skipped';

export interface ReceiptLineItem {
  description?: string;
  quantity?: string;
  unitPrice?: string;
  amount?: string;
}

export interface ReceiptFields {
  /** Model's inference: receipt, VAT invoice, hotel folio, e-commerce printout… */
  documentType?: string;
  language?: string;
  supplier?: string;
  supplierTaxId?: string;
  /** Alias of the invoice number; `documentNumber` covers non-invoice documents. */
  invoiceNumber?: string;
  transactionDate?: string;
  transactionAmount?: string;
  currency?: string;
  taxAmount?: string;
  invoiceType?: string;
  lineItems?: ReceiptLineItem[];
  supportingDocumentType?: string;
  supportingDocumentNote?: string;
  matchesExpense?: 'yes' | 'no' | 'unclear';
  issues?: string[];
  rawText?: string;
}

export interface ReceiptExtractionItem {
  expenseId: string;
  state: ReceiptItemState;
  /** 1-based page numbers stored under receipt-pages/ for the UI. */
  pages: number[];
  totalPages?: number;
  source: 'images' | 'text';
  model?: string;
  elapsedMs?: number;
  extractedAt?: string;
  fields?: ReceiptFields;
  error?: string;
}

export interface ReceiptExtractionFile {
  version: 1;
  reportId: string;
  updatedAt: string;
  items: Record<string, ReceiptExtractionItem>;
}

/* ── Storage ────────────────────────────────────────────────────────── */

function extractionPath(entityId: string, reportId: string): string {
  return reportFilePath(entityId, reportId, RECEIPT_EXTRACT_FILE);
}

export function readExtractions(entityId: string, reportId: string): ReceiptExtractionFile | null {
  const file = readJsonSnapshot<ReceiptExtractionFile>(extractionPath(entityId, reportId));
  if (!file || file.version !== 1 || file.reportId !== reportId) return null;
  return file;
}

function writeExtractions(entityId: string, file: ReceiptExtractionFile): void {
  file.updatedAt = new Date().toISOString();
  writeJsonSnapshot(extractionPath(entityId, file.reportId), file, true);
}

/** File extension for a page image's MIME type. */
const PAGE_EXTENSION: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
};

export function receiptPagePath(
  entityId: string,
  reportId: string,
  expenseId: string,
  page: number,
  contentType: string = 'image/jpeg',
): string {
  const extension = PAGE_EXTENSION[contentType] ?? 'jpg';
  return join(reportFilePath(entityId, reportId, ''), RECEIPT_PAGES_DIR, `${safeId(expenseId)}-p${page}.${extension}`);
}

/** Expense IDs come from Concur; keep them usable as one path segment. */
function safeId(value: string): string {
  return value.replace(/[^A-Za-z0-9$._-]/g, '_').slice(0, 120) || 'expense';
}

function savePages(
  entityId: string,
  reportId: string,
  expenseId: string,
  pages: Array<{ index: number; contentType: string; bytes: Buffer }>,
): number[] {
  const directory = join(reportFilePath(entityId, reportId, ''), RECEIPT_PAGES_DIR);
  mkdirSync(directory, { recursive: true });
  for (const page of pages) {
    writeFileSync(receiptPagePath(entityId, reportId, expenseId, page.index, page.contentType), page.bytes);
  }
  return pages.map((page) => page.index);
}

/** Drop page images for an expense that is being re-extracted or removed. */
function clearPages(entityId: string, reportId: string, expenseId: string, count = MAX_PAGES): void {
  for (let page = 1; page <= count; page += 1) {
    for (const contentType of Object.keys(PAGE_EXTENSION)) {
      try { rmSync(receiptPagePath(entityId, reportId, expenseId, page, contentType), { force: true }); } catch { /* already gone */ }
    }
  }
}

/* ── Prompt ─────────────────────────────────────────────────────────── */

const RECEIPT_SYSTEM = [
  'You are a receipt analyst for a SAP Concur expense administrator.',
  'Read the attached document image(s) and return JSON only, with this shape:',
  '{',
  '  "documentType": string,        // primary page type, e.g. "VAT invoice", "receipt", "hotel folio", "e-commerce printout", "boarding pass", "credit card slip"',
  '  "language": string,',
  '  "supplier": string,            // seller / merchant name as printed',
  '  "supplierTaxId": string,',
  '  "invoiceNumber": string,',
  '  "transactionDate": "YYYY-MM-DD",',
  '  "transactionAmount": string,   // total actually paid, digits only',
  '  "currency": string,            // ISO code when inferable',
  '  "taxAmount": string,',
  '  "invoiceType": string,         // e.g. "VAT invoice", "e-invoice", "receipt", "credit card slip", "unknown"',
  '  "lineItems": [{"description": string, "quantity": string, "unitPrice": string, "amount": string}],',
  '  "supportingDocumentType": string,  // what this packet is as supporting evidence (may name multiple page types)',
  '  "supportingDocumentNote": string,  // MUST list every attached page, e.g. "Page 1: VAT invoice; Page 2: credit card slip. Acceptable because…"',
  '  "matchesExpense": "yes" | "no" | "unclear",',
  '  "issues": string[],',
  '  "rawText": string              // visible text from every page, line breaks preserved, max 4000 chars',
  '}',
  'Rules: use "" for anything not visible; never invent values.',
  'You MUST account for every attached page image — do not ignore later pages.',
  'Credit card slips, merchant copies, payment stubs, and tips pages are part of the document: name them in supportingDocumentNote and pull any visible merchant/date/amount into the fields or issues.',
  'When pages disagree (e.g. invoice total vs card slip), prefer the invoice for transactionAmount and list the difference in issues.',
  'Compare the document with the expense record given in the user message and explain any mismatch in issues.',
].join('\n');

function expenseContext(result: ReportBatchResult, expenseId: string): string {
  const item = result.expenses.find((entry) => {
    const expense = entry.expense as Record<string, unknown>;
    return String(expense.expenseId ?? expense.id ?? '').trim() === expenseId;
  });
  const expense = (item?.expense ?? {}) as Record<string, unknown>;
  const type = (expense.expenseType as Record<string, unknown> | undefined)?.name ?? expense.expenseTypeName;
  const amount = expense.transactionAmount as { value?: number; currencyCode?: string } | undefined;
  return [
    `Expense type: ${String(type ?? 'unknown')}`,
    `Transaction date: ${String(expense.transactionDate ?? 'unknown')}`,
    `Transaction amount: ${amount?.value ?? 'unknown'} ${amount?.currencyCode ?? ''}`.trim(),
    expense.businessPurpose ? `Business purpose: ${String(expense.businessPurpose).slice(0, 200)}` : '',
  ].filter(Boolean).join('\n');
}

/* ── Job ────────────────────────────────────────────────────────────── */

interface ActiveJob {
  reportId: string;
  cancelled: boolean;
  done: Promise<void>;
}

const activeJobs = new Map<string, ActiveJob>();

function entityKey(entityId: string): string {
  return entityId.trim().toLowerCase();
}

export function isReceiptExtractionRunning(entityId: string, reportId?: string): boolean {
  const job = activeJobs.get(entityKey(entityId));
  return Boolean(job && (!reportId || job.reportId === reportId));
}

export class ReceiptExtractionError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'ReceiptExtractionError';
  }
}

export interface ReceiptExtractionStatus {
  reportId: string;
  running: boolean;
  /** Expense IDs in the most recent or current run. */
  expenseIds: string[];
  items: Record<string, ReceiptExtractionItem>;
  updatedAt: string | null;
}

export function getReceiptExtractionStatus(entityId: string, reportId: string): ReceiptExtractionStatus {
  const file = readExtractions(entityId, reportId);
  const job = activeJobs.get(entityKey(entityId));
  const running = Boolean(job && job.reportId === reportId);
  const items = file?.items ?? {};
  return {
    reportId,
    running,
    expenseIds: Object.keys(items),
    items,
    updatedAt: file?.updatedAt ?? null,
  };
}

/**
 * Start extracting every receipt in one report, or just `expenseIds`.
 * Only receipts already stored by Report Batch are processed; the rest are
 * skipped with a reason so the UI can explain why.
 */
export function startReceiptExtraction(
  entityId: string,
  config: MgaConfig,
  reportId: string,
  expenseIds?: string[],
): ReceiptExtractionStatus {
  if (!config.imageModel) throw new ReceiptExtractionError(503, 'No MGA image model is configured (MGA_IMAGE_MODEL).');
  const existing = activeJobs.get(entityKey(entityId));
  if (existing) throw new ReceiptExtractionError(409, `A receipt extraction is already running for this entity (report ${existing.reportId}).`);

  const result = readResult(entityId, reportId);
  if (!result) throw new ReceiptExtractionError(404, 'This report has not been exported yet. Retrieve it in Report Batch first.');

  const withReceipts = result.expenses.filter((item) => item.receipt?.state === 'ok');
  const targets = (expenseIds?.length ? withReceipts.filter((item) => {
    const expense = item.expense as Record<string, unknown>;
    const id = String(expense.expenseId ?? expense.id ?? '').trim();
    return expenseIds.includes(id);
  }) : withReceipts).map((item) => {
    const expense = item.expense as Record<string, unknown>;
    return String(expense.expenseId ?? expense.id ?? '').trim();
  }).filter(Boolean);

  if (targets.length === 0) {
    throw new ReceiptExtractionError(400, expenseIds?.length
      ? 'None of the selected expenses has a stored receipt.'
      : 'This report has no stored receipts to extract.');
  }

  const file: ReceiptExtractionFile = readExtractions(entityId, reportId) ?? { version: 1, reportId, updatedAt: new Date().toISOString(), items: {} };
  for (const expenseId of targets) {
    file.items[expenseId] = { expenseId, state: 'pending', pages: [], source: 'images' };
  }
  writeExtractions(entityId, file);

  const job: ActiveJob = { reportId, cancelled: false, done: Promise.resolve() };
  activeJobs.set(entityKey(entityId), job);
  job.done = (async () => {
    try {
      for (const expenseId of targets) {
        if (job.cancelled) break;
        const outcome = await extractOne(entityId, config, reportId, expenseId, result);
        file.items[expenseId] = outcome;
        writeExtractions(entityId, file);
      }
    } finally {
      if (activeJobs.get(entityKey(entityId)) === job) activeJobs.delete(entityKey(entityId));
      // Settle anything still marked running (cancel or crash inside extractOne).
      for (const item of Object.values(file.items)) {
        if (item.state === 'running') item.state = 'pending';
      }
      try { writeExtractions(entityId, file); } catch { /* the next run rewrites it */ }
    }
  })();

  return getReceiptExtractionStatus(entityId, reportId);
}

export function cancelReceiptExtraction(entityId: string): boolean {
  const job = activeJobs.get(entityKey(entityId));
  if (!job) return false;
  job.cancelled = true;
  return true;
}

/** Test hook: resolves when the entity's extraction job has drained. */
export function waitForReceiptExtractionIdle(entityId: string): Promise<void> {
  return activeJobs.get(entityKey(entityId))?.done ?? Promise.resolve();
}

const IMAGE_TIMEOUT_MS = 240_000;

/**
 * Read one receipt document (raw bytes) and return the extracted fields.
 * Shared by the Report Batch job and the live Expense Reports path, so both
 * produce identical results from the same prompt.
 *
 * Returns the page images that were sent, so a caller that has somewhere to
 * store them (Batch) can save them; `feature` labels the API log entry.
 */
export async function extractReceiptDocument(
  config: MgaConfig,
  buffer: Buffer,
  context: string,
  feature = 'receipt-extract',
  declaredContentType?: string,
): Promise<{
  fields: ReceiptFields;
  model: string;
  source: 'images' | 'text';
  pages: Array<{ index: number; contentType: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp'; bytes: Buffer }>;
  totalPages: number;
}> {
  // A receipt is either a PDF (possibly several pages) or a single image the
  // employee attached — a phone photo, a screenshot, or a scan. Both are read
  // here so the live Expense Reports path and the Report Batch job behave the
  // same way for every format Concur can return.
  const parsed = readReceiptDocument(buffer, declaredContentType);
  if (parsed.kind === 'unsupported') throw new ReceiptExtractionError(415, parsed.reason);

  if (parsed.kind === 'images') {
    const chosen = parsed.pages.slice(0, config.receiptPages);
    const multiPageHint = chosen.length > 1
      ? `\n\n${chosen.length} page images are attached (${parsed.totalPages} page object(s) in the PDF). `
        + 'Read every page. In supportingDocumentNote, name each page in order '
        + '(e.g. "Page 1: VAT invoice; Page 2: credit card slip"). '
        + 'Do not drop credit card slips or other supporting pages when combining into one JSON result.'
      : '';
    const { value, result: chat } = await mgaChatJson<ReceiptFields>(config, {
      feature,
      model: config.imageModel,
      temperature: 0,
      timeoutMs: IMAGE_TIMEOUT_MS,
      messages: [
        { role: 'system', content: RECEIPT_SYSTEM },
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: `Expense record for comparison:\n${context}${multiPageHint}`,
            },
            ...chosen.map((page): MgaContentPart => ({
              type: 'image_url',
              image_url: { url: `data:${page.contentType};base64,${page.bytes.toString('base64')}`, detail: 'high' },
            })),
          ],
        },
      ],
    });
    const fields = normaliseFields(value);
    if (parsed.totalPages > chosen.length) {
      const gap = `Only ${chosen.length} of ${parsed.totalPages} pages could be read as images for the model; the remaining pages use a format that could not be decoded.`;
      fields.issues = [...(fields.issues ?? []).filter((issue) => issue !== gap), gap];
    }
    return { fields, model: chat.model, source: 'images', pages: chosen, totalPages: parsed.totalPages };
  }

  const { value, result: chat } = await mgaChatJson<ReceiptFields>(config, {
    feature: `${feature}-text`,
    temperature: 0,
    timeoutMs: IMAGE_TIMEOUT_MS,
    messages: [
      { role: 'system', content: RECEIPT_SYSTEM.replace('Read the attached document image', 'Read the document text') },
      { role: 'user', content: `Expense record for comparison:\n${context}\n\nDocument text:\n${parsed.text.slice(0, 12_000)}` },
    ],
  });
  return { fields: normaliseFields(value), model: chat.model, source: 'text', pages: [], totalPages: parsed.totalPages };
}

async function extractOne(
  entityId: string,
  config: MgaConfig,
  reportId: string,
  expenseId: string,
  result: ReportBatchResult,
): Promise<ReceiptExtractionItem> {
  const startedAt = Date.now();
  const base: ReceiptExtractionItem = { expenseId, state: 'running', pages: [], source: 'images' };

  const item = result.expenses.find((entry) => {
    const expense = entry.expense as Record<string, unknown>;
    return String(expense.expenseId ?? expense.id ?? '').trim() === expenseId;
  });
  const fileName = item?.receipt?.state === 'ok' ? item.receipt.data.fileName : undefined;
  if (!fileName) return { ...base, state: 'skipped', error: 'No stored receipt for this expense.' };

  const path = reportFilePath(entityId, reportId, fileName);
  if (!existsSync(path)) return { ...base, state: 'skipped', error: 'The stored receipt file is missing.' };

  try {
    const extracted = await extractReceiptDocument(
      config,
      readFileSync(path),
      expenseContext(result, expenseId),
      'receipt-extract',
      item?.receipt?.state === 'ok' ? item.receipt.data.contentType : undefined,
    );
    const pages = extracted.source === 'images'
      ? (() => { clearPages(entityId, reportId, expenseId); return savePages(entityId, reportId, expenseId, extracted.pages); })()
      : [];
    return {
      ...base,
      state: 'ok',
      pages,
      totalPages: extracted.totalPages,
      source: extracted.source,
      model: extracted.model,
      elapsedMs: Date.now() - startedAt,
      extractedAt: new Date().toISOString(),
      fields: extracted.fields,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const status = error instanceof ReceiptExtractionError ? error.status : undefined;
    return { ...base, state: status === 415 ? 'skipped' : 'failed', elapsedMs: Date.now() - startedAt, error: message };
  }
}

/** Keep only the known keys and the expected types; the model output is untrusted. */
function normaliseFields(value: unknown): ReceiptFields {
  const raw = (value ?? {}) as Record<string, unknown>;
  const text = (key: string) => (typeof raw[key] === 'string' && (raw[key] as string).trim() ? (raw[key] as string).trim() : undefined);
  const matches = raw.matchesExpense === 'yes' || raw.matchesExpense === 'no' ? raw.matchesExpense : 'unclear';
  const lineItems = Array.isArray(raw.lineItems) ? (raw.lineItems as unknown[]).flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const item = entry as Record<string, unknown>;
    const itemText = (key: string) => (typeof item[key] === 'string' ? (item[key] as string) : undefined);
    const description = itemText('description');
    if (!description && !itemText('amount')) return [];
    return [{ description, quantity: itemText('quantity'), unitPrice: itemText('unitPrice'), amount: itemText('amount') }];
  }).slice(0, 40) : [];
  return {
    documentType: text('documentType'),
    language: text('language'),
    supplier: text('supplier'),
    supplierTaxId: text('supplierTaxId'),
    invoiceNumber: text('invoiceNumber'),
    transactionDate: text('transactionDate'),
    transactionAmount: text('transactionAmount'),
    currency: text('currency'),
    taxAmount: text('taxAmount'),
    invoiceType: text('invoiceType'),
    lineItems,
    supportingDocumentType: text('supportingDocumentType'),
    supportingDocumentNote: text('supportingDocumentNote'),
    matchesExpense: matches,
    issues: Array.isArray(raw.issues) ? raw.issues.filter((issue): issue is string => typeof issue === 'string').slice(0, 20) : [],
    rawText: text('rawText')?.slice(0, 4000),
  };
}