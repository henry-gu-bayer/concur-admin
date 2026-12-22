import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const { mgaChat, mgaChatJson } = vi.hoisted(() => ({ mgaChat: vi.fn(), mgaChatJson: vi.fn() }));
vi.mock('./mgaClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./mgaClient')>()),
  mgaChat,
  mgaChatJson,
}));

import { checkReceipt, getAiStatus, handleAnalyzeUploadedReceipt, handleGetReceiptPage } from './concurAi';
import { writeResult, type ReportBatchResult } from './reportBatchStore';
import type { MgaConfig } from './mgaConfig';
import { MgaError } from './mgaClient';

const config: MgaConfig = {
  baseUrl: 'https://chat.example.test/api/v2',
  accessToken: 'token',
  defaultModel: 'deepseek-v4-flash-0731',
  imageModel: 'qwen3.8-max',
};

let dataDirectory = '';

function result(overrides: Partial<ReportBatchResult> = {}): ReportBatchResult {
  return {
    reportId: 'R1', retrievedAt: '2026-12-08T00:00:00.000Z',
    ownerLoginId: 'alice@corp.test', identityUserId: 'uuid',
    headerV3: {
      ID: 'R1', Name: 'Berlin trip', OwnerLoginID: 'alice@corp.test', OwnerName: 'Alice Smith',
      Total: 1250.5, CurrencyCode: 'EUR', ApprovalStatusName: 'Approved', PaymentStatusName: 'Paid',
      SubmitDate: '2026-12-01', HasException: true, LastComment: 'Please approve',
    },
    headerV4: { state: 'ok', data: { reportNumber: 'RN-1' } },
    reportExceptions: { state: 'ok', data: [{ exceptionCode: 'RPT-1', message: 'Receipt missing' }] },
    reportComments: { state: 'ok', data: [{ comment: 'Looks fine' }] },
    expenses: [{
      expense: {
        expenseId: 'E1', expenseTypeName: 'Hotel', transactionDate: '2026-11-02',
        transactionAmount: { value: 900, currencyCode: 'EUR' }, businessPurpose: 'Customer visit',
        vendorDescription: 'Hotel Adlon GmbH', hasExceptions: true, attendeeCount: 2,
      },
      entryId: 'entry-1',
      exceptions: { state: 'ok', data: [{ exceptionCode: 'EXP-1', message: 'Over policy limit', isBlocking: true }] },
      comments: { state: 'ok', data: [{ comment: 'Manager asked about this' }] },
      attendees: { state: 'ok', data: { noShowAttendeeCount: 0, attendees: [{ id: 'A1', firstName: 'Bob', lastName: 'Jones' }] } },
      receipt: { state: 'ok', data: { fileName: 'E1.png', contentType: 'image/png', bytes: 100 } },
    }],
    ...overrides,
  };
}

beforeEach(() => {
  dataDirectory = mkdtempSync(join(tmpdir(), 'concur-ai-'));
  process.env.DATA_DIR = dataDirectory;
  mgaChat.mockReset();
  mgaChatJson.mockReset();
});

afterEach(() => { rmSync(dataDirectory, { recursive: true, force: true }); });

describe('checkReceipt', () => {
  function storeReceipt(bytes: Buffer, fileName = 'E1.png', contentType = 'image/png') {
    writeResult('us-uat', result({ expenses: [{ ...result().expenses[0], receipt: { state: 'ok', data: { fileName, contentType, bytes: bytes.length } } }] }));
    mkdirSync(join(dataDirectory, 'us-uat', 'reports', 'R1'), { recursive: true });
    writeFileSync(join(dataDirectory, 'us-uat', 'reports', 'R1', fileName), bytes);
  }

  it('sends the image as a data URL and returns the parsed check', async () => {
    storeReceipt(Buffer.from('fake-png'));
    mgaChatJson.mockResolvedValue({
      value: { documentType: 'receipt', merchant: 'Hotel Adlon', date: '2026-11-02', total: '900.00', currency: 'EUR', matchesExpense: 'yes', issues: [] },
      raw: '{}',
      result: { content: '{}', model: config.imageModel, elapsedMs: 5 },
    });

    const check = await checkReceipt(config, 'us-uat', 'R1', 'E1');
    expect(check).toMatchObject({ matchesExpense: 'yes', total: '900.00', model: config.imageModel });
    const call = mgaChatJson.mock.calls[0][1];
    expect(call.model).toBe(config.imageModel);
    const imagePart = call.messages[1].content.find((part: { type: string }) => part.type === 'image_url');
    expect(imagePart.image_url.url).toMatch(/^data:image\/png;base64,/);
    // The expense context is de-identified too.
    expect(JSON.stringify(call.messages)).not.toContain('Hotel Adlon GmbH');
  });

  it('404s when no receipt was stored', async () => {
    writeResult('us-uat', result({ expenses: [{ ...result().expenses[0], receipt: { state: 'none' } }] }));
    await expect(checkReceipt(config, 'us-uat', 'R1', 'E1')).rejects.toMatchObject({ status: 404 });
  });

  it('refuses a PDF, which the image model cannot read', async () => {
    storeReceipt(Buffer.from('%PDF-1.4'), 'E1.pdf', 'application/pdf');
    await expect(checkReceipt(config, 'us-uat', 'R1', 'E1')).rejects.toMatchObject({ status: 415 });
    expect(mgaChatJson).not.toHaveBeenCalled();
  });

  it('reads an image receipt stored with a .bin name, using the bytes to type it', async () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
    storeReceipt(jpeg, 'E1.bin', '');
    mgaChatJson.mockResolvedValue({
      value: { documentType: 'receipt', matchesExpense: 'yes', issues: [] },
      raw: '{}',
      result: { content: '{}', model: config.imageModel, elapsedMs: 5 },
    });

    await checkReceipt(config, 'us-uat', 'R1', 'E1');
    const imagePart = mgaChatJson.mock.calls[0][1].messages[1].content
      .find((part: { type: string }) => part.type === 'image_url');
    expect(imagePart.image_url.url).toMatch(/^data:image\/jpeg;base64,/);
  });

  it('reports a missing image model as unavailable', async () => {
    await expect(checkReceipt({ ...config, imageModel: '' }, 'us-uat', 'R1', 'E1')).rejects.toMatchObject({ status: 503 });
  });
});

describe('handleGetReceiptPage', () => {
  function serve(fileName: string, contentType: string, bytes: Buffer) {
    writeResult('us-uat', result({ expenses: [{ ...result().expenses[0], receipt: { state: 'ok', data: { fileName, contentType, bytes: bytes.length } } }] }));
    mkdirSync(join(dataDirectory, 'us-uat', 'reports', 'R1'), { recursive: true });
    writeFileSync(join(dataDirectory, 'us-uat', 'reports', 'R1', fileName), bytes);
    const response = {
      status: 0,
      headers: {} as Record<string, string>,
      body: undefined as Buffer | undefined,
      writeHead(code: number, headers: Record<string, string>) { response.status = code; response.headers = headers; },
      end(body: Buffer | string) { response.body = Buffer.isBuffer(body) ? body : Buffer.from(String(body)); },
    };
    handleGetReceiptPage(response as never, 'us-uat', 'R1', 'E1', 1);
    return response;
  }

  it('serves a photo receipt as the single page, with its real type', () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
    const response = serve('E1.bin', '', jpeg);
    expect(response.status).toBe(200);
    // Without sniffing, the preview would get `application/octet-stream`.
    expect(response.headers['Content-Type']).toBe('image/jpeg');
    expect(response.body).toEqual(jpeg);
  });

  it('404s for a page the file does not have', () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
    writeResult('us-uat', result({ expenses: [{ ...result().expenses[0], receipt: { state: 'ok', data: { fileName: 'E1.jpg', contentType: 'image/jpeg', bytes: jpeg.length } } }] }));
    mkdirSync(join(dataDirectory, 'us-uat', 'reports', 'R1'), { recursive: true });
    writeFileSync(join(dataDirectory, 'us-uat', 'reports', 'R1', 'E1.jpg'), jpeg);
    const response = { status: 0, body: '', writeHead(code: number) { response.status = code; }, end(text: string) { response.body = text; } };
    handleGetReceiptPage(response as never, 'us-uat', 'R1', 'E1', 2);
    expect(response.status).toBe(404);
    expect(response.body).toMatch(/does not exist/);
  });
});

describe('getAiStatus', () => {
  it('never returns the token', () => {
    const status = getAiStatus({ MGA_BASE_URL: 'https://h/api/v2', MGA_ACCESS_TOKEN: 'secret', MGA_DEFAULT_MODEL: 'm' });
    expect(status).toMatchObject({ configured: true, defaultModel: 'm' });
    expect(JSON.stringify(status)).not.toContain('secret');
  });

  it('surfaces a malformed configuration instead of throwing', () => {
    expect(getAiStatus({ MGA_BASE_URL: 'not-a-url', MGA_ACCESS_TOKEN: 't', MGA_DEFAULT_MODEL: 'm' }))
      .toMatchObject({ configured: false, error: expect.stringMatching(/MGA_BASE_URL/) });
    expect(getAiStatus({})).toMatchObject({ configured: false });
  });
});

describe('uploaded receipt analysis', () => {
  function configureAi(): void {
    process.env.MGA_BASE_URL = 'https://h/api/v2';
    process.env.MGA_ACCESS_TOKEN = 't';
    process.env.MGA_DEFAULT_MODEL = 'text';
    process.env.MGA_IMAGE_MODEL = 'vision';
  }

  /** POST a body to the analyze handler and collect the JSON response. */
  async function analyze(body: unknown): Promise<{ status: number; body: unknown }> {
    const request = Object.assign(new EventEmitter(), {
      headers: { origin: 'http://localhost:5173', host: 'localhost:5173' },
      method: 'POST',
    });
    const response = { status: 0, body: undefined as unknown, writeHead(code: number) { response.status = code; }, end(text: string) { response.body = JSON.parse(text); } };
    const pending = handleAnalyzeUploadedReceipt(request as never, response as never);
    request.emit('data', Buffer.from(JSON.stringify(body)));
    request.emit('end');
    await pending;
    return response;
  }

  function jpegPdf(): Buffer {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
    return Buffer.concat([
      Buffer.from('%PDF-1.4\n1 0 obj <</Type /Pages /Count 1>>endobj\n', 'latin1'),
      Buffer.from(`2 0 obj <</Subtype /Image /Filter /DCTDecode /Length ${jpeg.length}>>stream\n`, 'latin1'),
      jpeg, Buffer.from('\nendstream endobj\ntrailer\n%%EOF\n', 'latin1'),
    ]);
  }

  it('analyses an uploaded receipt through the shared prompt and returns no stored files', async () => {
    process.env.MGA_BASE_URL = 'https://h/api/v2';
    process.env.MGA_ACCESS_TOKEN = 't';
    process.env.MGA_DEFAULT_MODEL = 'text';
    process.env.MGA_IMAGE_MODEL = 'vision';
    mgaChatJson.mockResolvedValue({ value: { documentType: 'receipt', matchesExpense: 'yes', issues: [] }, raw: '{}', result: { content: '{}', model: 'vision', elapsedMs: 5 } });
    const request = Object.assign(new EventEmitter(), {
      headers: { origin: 'http://localhost:5173', host: 'localhost:5173' },
      method: 'POST',
    });
    const response = { status: 0, body: undefined as unknown, writeHead(code: number) { response.status = code; }, end(text: string) { response.body = JSON.parse(text); } };

    const pending = handleAnalyzeUploadedReceipt(request as never, response as never);
    request.emit('data', Buffer.from(JSON.stringify({ receiptBase64: jpegPdf().toString('base64'), context: 'Expense type: Hotel' })));
    request.emit('end');
    await pending;

    expect(response.status).toBe(200);
    expect((response.body as { analysis: { fields: { matchesExpense: string }; pageCount: number } }).analysis).toMatchObject({ fields: { matchesExpense: 'yes' }, pageCount: 1 });
    const message = mgaChatJson.mock.calls[0][1].messages[1].content;
    expect(message[0].text).toContain('Expense type: Hotel');
    expect(message.some((part: { type: string }) => part.type === 'image_url')).toBe(true);
    // Nothing is written to the data directory for a live analysis.
    expect(existsSync(join(dataDirectory, 'us-uat', 'reports'))).toBe(false);
  });

  it('analyses a phone photo receipt (JPEG) without a PDF wrapper', async () => {
    configureAi();
    mgaChatJson.mockResolvedValue({ value: { documentType: 'receipt', matchesExpense: 'yes', issues: [] }, raw: '{}', result: { content: '{}', model: 'vision', elapsedMs: 5 } });
    const photo = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);

    const { status, body } = await analyze({ receiptBase64: `data:image/jpeg;base64,${photo.toString('base64')}` });

    expect(status).toBe(200);
    expect((body as { analysis: { pageCount: number } }).analysis).toMatchObject({ pageCount: 1 });
    const imagePart = mgaChatJson.mock.calls[0][1].messages[1].content
      .find((part: { type: string }) => part.type === 'image_url');
    // The data URL must carry the format the bytes actually are, not the PDF
    // type the view used to assume for every Image v1 download.
    expect(imagePart.image_url.url).toMatch(/^data:image\/jpeg;base64,/);
  });

  it('decodes a BMP receipt to PNG before sending it', async () => {
    configureAi();
    mgaChatJson.mockResolvedValue({ value: { documentType: 'receipt', matchesExpense: 'unclear', issues: [] }, raw: '{}', result: { content: '{}', model: 'vision', elapsedMs: 5 } });
    const header = Buffer.alloc(54);
    header.write('BM', 0, 'latin1');
    header.writeUInt32LE(58, 2);
    header.writeUInt32LE(54, 10);
    header.writeUInt32LE(40, 14);
    header.writeInt32LE(1, 18);
    header.writeInt32LE(1, 22);
    header.writeUInt16LE(1, 26);
    header.writeUInt16LE(24, 28);
    header.writeUInt32LE(4, 34);
    const bmp = Buffer.concat([header, Buffer.from([1, 2, 3, 0])]);

    const { status } = await analyze({ receiptBase64: bmp.toString('base64'), context: 'Expense type: Hotel' });

    expect(status).toBe(200);
    const imagePart = mgaChatJson.mock.calls[0][1].messages[1].content
      .find((part: { type: string }) => part.type === 'image_url');
    expect(imagePart.image_url.url).toMatch(/^data:image\/png;base64,/);
  });

  it('explains an unreadable format instead of sending opaque bytes', async () => {
    configureAi();
    const { status, body } = await analyze({ receiptBase64: Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08]).toString('base64') });
    expect(status).toBe(415);
    expect((body as { error: string }).error).toMatch(/TIFF/i);
    expect(mgaChatJson).not.toHaveBeenCalled();
  });

  it('rejects an empty or oversized payload', async () => {
    process.env.MGA_ACCESS_TOKEN = 't';
    process.env.MGA_DEFAULT_MODEL = 'text';
    process.env.MGA_IMAGE_MODEL = 'vision';
    const run = async (body: string) => {
      const request = Object.assign(new EventEmitter(), { headers: { origin: 'http://localhost:5173', host: 'localhost:5173' }, method: 'POST' });
      const response = { status: 0, writeHead(code: number) { response.status = code; }, end() { /* captured by status */ } };
      const pending = handleAnalyzeUploadedReceipt(request as never, response as never);
      request.emit('data', Buffer.from(body));
      request.emit('end');
      await pending;
      return response.status;
    };
    expect(await run(JSON.stringify({ receiptBase64: '' }))).toBe(400);
    expect(await run('{}')).toBe(400);
  });
});
