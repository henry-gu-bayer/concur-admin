// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const { handle, handlers } = vi.hoisted(() => {
  const handler = vi.fn();
  const startReceipt = vi.fn();
  return {
    handle: handler,
    handlers: {
      startReceipt,
      getReceipt: vi.fn(),
      cancelReceipt: vi.fn(),
      getPage: vi.fn(),
      status: vi.fn(),
    },
  };
});

vi.mock('./server/concurAi', () => ({
  handleAiStatus: handlers.status,
  handleCheckReceipt: handle,
  handleAnalyzeUploadedReceipt: handle,
  handleStartReceiptExtraction: handlers.startReceipt,
  handleGetReceiptExtraction: handlers.getReceipt,
  handleCancelReceiptExtraction: handlers.cancelReceipt,
  handleGetReceiptPage: handlers.getPage,
}));

import concurBackendPlugin from './vite.config';

/**
 * Routing lives in vite.config.ts and is not otherwise covered by tests, so a
 * handler that is imported but never dispatched (a real defect: the receipt
 * extraction POST 404'd) would only be caught by hand in the browser. This
 * drives the middleware with a request and asserts the expected handler ran.
 */
let dataDirectory = '';

beforeEach(() => {
  dataDirectory = mkdtempSync(join(tmpdir(), 'vite-routes-'));
  process.env.DATA_DIR = dataDirectory;
  process.env.CONCUR_ENTITIES = 'us-uat';
  process.env.CONCUR_US_UAT_BASE_URL = 'https://us-uat.example.test';
  process.env.CONCUR_US_UAT_CLIENT_ID = 'id';
  process.env.CONCUR_US_UAT_CLIENT_SECRET = 'secret';
  process.env.CONCUR_US_UAT_REFRESH_TOKEN = 'refresh';
  for (const fn of Object.values(handlers)) fn.mockReset();
  handle.mockReset();
});

afterEach(() => { rmSync(dataDirectory, { recursive: true, force: true }); });

function dispatch(plugin: ReturnType<typeof concurBackendPlugin>, url: string, method = 'GET') {
  let middleware: ((req: unknown, res: unknown, next: () => void) => void) | null = null;
  plugin.configureServer!({ middlewares: { use: (fn: (req: unknown, res: unknown, next: () => void) => void) => { middleware = fn; } } } as never);
  // A plain object, not an EventEmitter: the policy reads `headers` directly and
  // EventEmitter instances shadow nothing but confuse the fake. POST handlers
  // only subscribe to data/end, which the no-op emitter supports.
  const emitter = new EventEmitter();
  const req = {
    url,
    method,
    headers: { origin: 'http://localhost:5173', host: 'localhost:5173' },
    on: emitter.on.bind(emitter),
    destroy: vi.fn(),
  };
  const res = { writeHead: vi.fn(), end: vi.fn() };
  middleware!(req, res, () => undefined);
  emitter.emit('end');
  return res;
}

/** The default export is a config factory; call it to get the plugin list. */
function plugin() {
  const config = (concurBackendPlugin as unknown as (env: { command: string; mode: string }) => { plugins?: unknown[] })({ command: 'serve', mode: 'development' });
  const found = (config.plugins ?? []).find((entry) => 'configureServer' in (entry as object));
  return found as ReturnType<typeof concurBackendPlugin>;
}

describe('report batch and AI routes are dispatched', () => {

  it('POST /api/local/ai/receipt-extract starts a receipt extraction job', () => {
    dispatch(plugin(), '/api/local/ai/receipt-extract', 'POST');
    expect(handlers.startReceipt).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'us-uat');
  });

  it('GET /api/local/ai/receipt-extract/{reportId} polls the job', () => {
    dispatch(plugin(), '/api/local/ai/receipt-extract/R1');
    expect(handlers.getReceipt).toHaveBeenCalledWith(expect.anything(), 'us-uat', 'R1');
  });

  it('POST /api/local/ai/receipt-extract/{reportId}/cancel cancels the job', () => {
    dispatch(plugin(), '/api/local/ai/receipt-extract/R1/cancel', 'POST');
    expect(handlers.cancelReceipt).toHaveBeenCalledWith(expect.anything(), 'us-uat', 'R1');
  });

  it('GET /api/local/ai/receipt-pages/{reportId}/{expenseId}/{page} serves the page image', () => {
    dispatch(plugin(), '/api/local/ai/receipt-pages/R1/E1/2');
    expect(handlers.getPage).toHaveBeenCalledWith(expect.anything(), 'us-uat', 'R1', 'E1', 2);
  });

  it('dispatches the other AI routes too', () => {
    dispatch(plugin(), '/api/local/ai/status');
    expect(handlers.status).toHaveBeenCalled();
    dispatch(plugin(), '/api/local/ai/receipt-check', 'POST');
    expect(handle).toHaveBeenCalled();
    handle.mockClear();
    dispatch(plugin(), '/api/local/ai/receipt-analyze', 'POST');
    expect(handle).toHaveBeenCalled();
  });
});