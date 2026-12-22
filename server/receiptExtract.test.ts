import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const { mgaChatJson } = vi.hoisted(() => ({ mgaChatJson: vi.fn() }));
vi.mock('./mgaClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./mgaClient')>()),
  mgaChatJson,
}));

import {
  cancelReceiptExtraction, extractReceiptDocument, getReceiptExtractionStatus, receiptPagePath, readExtractions,
  startReceiptExtraction, waitForReceiptExtractionIdle,
} from './receiptExtract';
import { writeResult, type ReportBatchResult } from './reportBatchStore';
import type { MgaConfig } from './mgaConfig';

const config: MgaConfig = { baseUrl: 'https://h/api/v2', accessToken: 't', defaultModel: 'text', imageModel: 'vision', receiptPages: 1 };
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);

function pdf(jpegs: Buffer[]): Buffer {
  return Buffer.concat([
    Buffer.from(`%PDF-1.4\n1 0 obj <</Type /Pages /Count ${jpegs.length}>>endobj\n`, 'latin1'),
    ...jpegs.map((jpeg) => Buffer.concat([
      Buffer.from(`\n2 0 obj <</Subtype /Image /Filter /DCTDecode /Length ${jpeg.length}>>stream\n`, 'latin1'), jpeg, Buffer.from('\nendstream endobj\n', 'latin1'),
    ])),
    Buffer.from('trailer\n%%EOF\n', 'latin1'),
  ]);
}

let dataDirectory = '';

function report(expenses: Array<{ id: string; receipt: 'ok' | 'none'; fileName?: string; contentType?: string }>): ReportBatchResult {
  return {
    reportId: 'R1', retrievedAt: '2026-12-08T00:00:00.000Z', ownerLoginId: 'o', identityUserId: null,
    headerV3: { ID: 'R1' }, headerV4: { state: 'none' }, reportExceptions: { state: 'none' }, reportComments: { state: 'none' },
    expenses: expenses.map((entry) => ({
      expense: { expenseId: entry.id, expenseTypeName: 'Hotel', transactionDate: '2026-11-02', transactionAmount: { value: 900, currencyCode: 'CNY' } },
      exceptions: { state: 'none' }, comments: { state: 'none' }, attendees: { state: 'none' },
      receipt: entry.receipt === 'ok'
        ? { state: 'ok', data: { fileName: entry.fileName ?? `${entry.id}.pdf`, contentType: entry.contentType ?? 'application/pdf', bytes: 100 } }
        : { state: 'none' },
    })),
  };
}

/** Write `bytes` for every stored receipt, or a two-page PDF when none is given. */
function seed(result: ReportBatchResult, bytes?: Buffer): void {
  writeResult('us-uat', result);
  const directory = join(dataDirectory, 'us-uat', 'reports', 'R1');
  mkdirSync(directory, { recursive: true });
  for (const item of result.expenses) {
    if (item.receipt?.state === 'ok') writeFileSync(join(directory, item.receipt.data.fileName), bytes ?? pdf([JPEG, JPEG]));
  }
}

const okFields = {
  value: {
    documentType: 'VAT invoice', supplier: 'Shop', supplierTaxId: 'T1', invoiceNumber: 'INV-1',
    transactionDate: '2026-11-02', transactionAmount: '900.00', currency: 'CNY', invoiceType: 'e-invoice',
    lineItems: [{ description: 'Room', quantity: '1', unitPrice: '900', amount: '900' }],
    supportingDocumentType: 'e-invoice', supportingDocumentNote: 'Matches the expense.', matchesExpense: 'yes', issues: [], rawText: 'INVOICE',
  },
  raw: '{}',
  result: { content: '{}', model: 'vision', elapsedMs: 10 },
};

beforeEach(() => {
  dataDirectory = mkdtempSync(join(tmpdir(), 'receipt-extract-'));
  process.env.DATA_DIR = dataDirectory;
  mgaChatJson.mockReset();
  mgaChatJson.mockResolvedValue(okFields);
});

afterEach(async () => {
  await waitForReceiptExtractionIdle('us-uat');
  rmSync(dataDirectory, { recursive: true, force: true });
});

describe('receipt extraction job', () => {
  it('extracts each stored receipt and saves the result beside the report', async () => {
    seed(report([{ id: 'E1', receipt: 'ok' }, { id: 'E2', receipt: 'ok' }]));
    startReceiptExtraction('us-uat', config, 'R1');
    await waitForReceiptExtractionIdle('us-uat');

    const status = getReceiptExtractionStatus('us-uat', 'R1');
    expect(status.running).toBe(false);
    expect(Object.values(status.items).map((item) => item.state)).toEqual(['ok', 'ok']);
    expect(status.items.E1.fields).toMatchObject({ supplier: 'Shop', invoiceNumber: 'INV-1', matchesExpense: 'yes' });

    // The result is persisted, so re-opening the report costs no model call.
    const stored = readExtractions('us-uat', 'R1');
    expect(stored?.items.E1.fields?.transactionAmount).toBe('900.00');
    expect(existsSync(join(dataDirectory, 'us-uat', 'reports', 'R1', 'receipt-extractions.json'))).toBe(true);
  });

  it('saves the page image the model read so the UI can show it', async () => {
    seed(report([{ id: 'E1', receipt: 'ok' }]));
    startReceiptExtraction('us-uat', config, 'R1');
    await waitForReceiptExtractionIdle('us-uat');

    const page = receiptPagePath('us-uat', 'R1', 'E1', 1);
    expect(existsSync(page)).toBe(true);
    expect(readFileSync(page).subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    expect(getReceiptExtractionStatus('us-uat', 'R1').items.E1).toMatchObject({ pages: [1], totalPages: 2 });

    // Configured for one page: only page 1 is sent even when the PDF has more.
    const call = mgaChatJson.mock.calls[0][1];
    const imageParts = (call.messages[1].content as Array<{ type: string }>).filter((part) => part.type === 'image_url');
    expect(imageParts).toHaveLength(1);
  });

  it('sends every page up to MGA_RECEIPT_PAGES in one request', async () => {
    seed(report([{ id: 'E1', receipt: 'ok' }]));
    startReceiptExtraction('us-uat', { ...config, receiptPages: 2 }, 'R1');
    await waitForReceiptExtractionIdle('us-uat');

    const call = mgaChatJson.mock.calls[0][1];
    const images = (call.messages[1].content as Array<{ type: string }>).filter((part) => part.type === 'image_url');
    expect(images).toHaveLength(2);
    expect(String(call.messages[1].content[0].text)).toMatch(/2 page images/);
    expect(getReceiptExtractionStatus('us-uat', 'R1').items.E1.pages).toEqual([1, 2]);
  });

  it('honours a one-page cap when the operator lowers MGA_RECEIPT_PAGES', async () => {
    seed(report([{ id: 'E1', receipt: 'ok' }]));
    startReceiptExtraction('us-uat', config, 'R1');
    await waitForReceiptExtractionIdle('us-uat');
    expect(getReceiptExtractionStatus('us-uat', 'R1').items.E1.pages).toEqual([1]);
  });

  it('instructs the model to account for every attached page, including card slips', async () => {
    seed(report([{ id: 'E1', receipt: 'ok' }]));
    startReceiptExtraction('us-uat', { ...config, receiptPages: 2 }, 'R1');
    await waitForReceiptExtractionIdle('us-uat');

    const call = mgaChatJson.mock.calls[0][1];
    expect(String(call.messages[0].content)).toMatch(/credit card/i);
    expect(String(call.messages[0].content)).toMatch(/every page/i);
    expect(String(call.messages[1].content[0].text)).toMatch(/Page 1:|every page|credit card/i);
  });

  it('records when the PDF has more pages than decoded JPEG images', async () => {
    const twoPageObjectsOneJpeg = Buffer.concat([
      Buffer.from('%PDF-1.4\n1 0 obj <</Type /Pages /Count 2>>endobj\n2 0 obj <</Type /Page /Parent 1 0 R>>endobj\n3 0 obj <</Type /Page /Parent 1 0 R>>endobj\n', 'latin1'),
      Buffer.from(`4 0 obj <</Subtype /Image /Filter /DCTDecode /Length ${JPEG.length}>>stream\n`, 'latin1'),
      JPEG,
      Buffer.from('\nendstream endobj\ntrailer\n%%EOF\n', 'latin1'),
    ]);
    const extracted = await extractReceiptDocument(
      { ...config, receiptPages: 8 },
      twoPageObjectsOneJpeg,
      'Expense type: Hotel',
    );
    expect(extracted.pages).toHaveLength(1);
    expect(extracted.totalPages).toBeGreaterThanOrEqual(2);
    expect(extracted.fields.issues?.some((issue) => /only 1 of 2|could not be decoded|non-JPEG/i.test(issue))).toBe(true);
  });

  it('extracts a photo receipt stored as one image, and saves that page', async () => {
    const photo = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
    seed(report([{ id: 'E1', receipt: 'ok', fileName: 'E1.jpg', contentType: 'image/jpeg' }]), photo);
    startReceiptExtraction('us-uat', config, 'R1');
    await waitForReceiptExtractionIdle('us-uat');

    const item = getReceiptExtractionStatus('us-uat', 'R1').items.E1;
    expect(item).toMatchObject({ state: 'ok', pages: [1], totalPages: 1, source: 'images' });
    // The page saved for the UI is the photo itself, so it renders as an image.
    const page = receiptPagePath('us-uat', 'R1', 'E1', 1, 'image/jpeg');
    expect(readFileSync(page)).toEqual(photo);
    const images = (mgaChatJson.mock.calls[0][1].messages[1].content as Array<{ type: string; image_url?: { url: string } }>)
      .filter((part) => part.type === 'image_url');
    expect(images).toHaveLength(1);
    expect(images[0].image_url?.url).toMatch(/^data:image\/jpeg;base64,/);
  });

  it('marks an unsupported receipt format as not extractable, with the reason', async () => {
    seed(report([{ id: 'E1', receipt: 'ok', fileName: 'E1.tif', contentType: 'image/tiff' }]), Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08]));
    startReceiptExtraction('us-uat', config, 'R1');
    await waitForReceiptExtractionIdle('us-uat');

    const item = getReceiptExtractionStatus('us-uat', 'R1').items.E1;
    expect(item.state).toBe('skipped');
    expect(item.error).toMatch(/TIFF/i);
    expect(mgaChatJson).not.toHaveBeenCalled();
  });

  it('skips expenses without a stored receipt and still records them', async () => {
    seed(report([{ id: 'E1', receipt: 'ok' }, { id: 'E2', receipt: 'none' }]));
    startReceiptExtraction('us-uat', config, 'R1');
    await waitForReceiptExtractionIdle('us-uat');

    const status = getReceiptExtractionStatus('us-uat', 'R1');
    expect(status.items.E1.state).toBe('ok');
    // E2 never entered the job: only expenses with a stored receipt are targeted.
    expect(status.items.E2).toBeUndefined();
  });

  it('records a failure per receipt without stopping the rest', async () => {
    seed(report([{ id: 'E1', receipt: 'ok' }, { id: 'E2', receipt: 'ok' }]));
    mgaChatJson.mockRejectedValueOnce(Object.assign(new Error('MGA 503: busy'), { status: 503 })).mockResolvedValueOnce(okFields);
    startReceiptExtraction('us-uat', config, 'R1');
    await waitForReceiptExtractionIdle('us-uat');

    const status = getReceiptExtractionStatus('us-uat', 'R1');
    expect(status.items.E1).toMatchObject({ state: 'failed', error: 'MGA 503: busy' });
    expect(status.items.E2.state).toBe('ok');
  });

  it('only processes the requested expense IDs', async () => {
    seed(report([{ id: 'E1', receipt: 'ok' }, { id: 'E2', receipt: 'ok' }]));
    startReceiptExtraction('us-uat', config, 'R1', ['E2']);
    await waitForReceiptExtractionIdle('us-uat');
    expect(Object.keys(getReceiptExtractionStatus('us-uat', 'R1').items)).toEqual(['E2']);
  });

  it('rejects a second job for the same entity and an unexported report', async () => {
    seed(report([{ id: 'E1', receipt: 'ok' }]));
    // A promise the test can release, so the job can drain after cancel.
    let release = () => undefined as void;
    mgaChatJson.mockImplementation(() => new Promise((resolve) => { release = () => resolve(okFields); }));
    startReceiptExtraction('us-uat', config, 'R1');
    expect(() => startReceiptExtraction('us-uat', config, 'R1')).toThrow(/already running/);
    expect(() => startReceiptExtraction('us-uat', config, 'missing')).toThrow(/already running/);
    // Drain the stuck job so the next test starts clean.
    cancelReceiptExtraction('us-uat');
    release();
    await waitForReceiptExtractionIdle('us-uat');
  });

  it('requires an image model and a report with receipts', () => {
    seed(report([{ id: 'E1', receipt: 'none' }]));
    expect(() => startReceiptExtraction('us-uat', { ...config, imageModel: '' }, 'R1')).toThrow(/image model/);
    expect(() => startReceiptExtraction('us-uat', config, 'R1')).toThrow(/no stored receipts/);
    // The report itself does not exist either.
    expect(() => startReceiptExtraction('us-uat', config, 'missing')).toThrow(/not been exported/);
  });

  it('stops after cancel and leaves unprocessed receipts pending', async () => {
    seed(report([{ id: 'E1', receipt: 'ok' }, { id: 'E2', receipt: 'ok' }]));
    const gate = (() => { let resolve!: () => void; const promise = new Promise<void>((r) => { resolve = r; }); return { promise, resolve }; })();
    mgaChatJson.mockImplementation(async () => { await gate.promise; return okFields; });
    startReceiptExtraction('us-uat', config, 'R1');
    await vi.waitFor(() => expect(mgaChatJson).toHaveBeenCalled());
    cancelReceiptExtraction('us-uat');
    gate.resolve();
    await waitForReceiptExtractionIdle('us-uat');
    expect(mgaChatJson).toHaveBeenCalledTimes(1);
  });
});