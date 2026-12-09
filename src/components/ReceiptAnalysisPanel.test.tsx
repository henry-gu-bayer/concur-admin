import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExpenseEntry } from '../types';

const api = vi.hoisted(() => ({
  getAiStatus: vi.fn(),
  analyzeUploadedReceipt: vi.fn(),
}));
vi.mock('../api/aiApi', () => api);

import { ReceiptAnalysisPanel } from './ReceiptAnalysisPanel';

const ENTRY: ExpenseEntry = {
  ID: 'ENTRY-1',
  ExpenseID: 'EXP-1',
  ExpenseTypeName: 'Hotel',
  TransactionDate: '2026-11-02',
  TransactionAmount: 900,
  TransactionCurrencyCode: 'CNY',
} as ExpenseEntry;

const blob = new Blob(['%PDF-1.4'], { type: 'application/pdf' });

function renderPanel(overrides: Partial<React.ComponentProps<typeof ReceiptAnalysisPanel>> = {}) {
  return render(<ReceiptAnalysisPanel entry={ENTRY} expenseV4={null} receiptBlob={blob} {...overrides} />);
}

const analysis = {
  fields: {
    documentType: 'VAT invoice', invoiceType: 'e-invoice', supplier: 'Shop', supplierTaxId: 'T1', invoiceNumber: 'INV-9',
    transactionDate: '2026-11-02', transactionAmount: '900.00', currency: 'CNY',
    lineItems: [{ description: 'Room', quantity: '1', amount: '900' }],
    supportingDocumentNote: 'Consistent with the entry.', matchesExpense: 'yes' as const, issues: ['No stamp'], rawText: 'INVOICE',
  },
  model: 'qwen3.8-max', source: 'images' as const, totalPages: 2, pageCount: 1, elapsedMs: 51_000,
};

beforeEach(() => {
  api.getAiStatus.mockReset();
  api.analyzeUploadedReceipt.mockReset();
  api.getAiStatus.mockResolvedValue({ configured: true, defaultModel: 'text', imageModel: 'qwen3.8-max' });
});

afterEach(cleanup);

describe('ReceiptAnalysisPanel', () => {
  it('analyses the downloaded receipt and shows the extracted fields', async () => {
    api.analyzeUploadedReceipt.mockResolvedValue(analysis);
    const user = userEvent.setup();
    renderPanel();

    await user.click(await screen.findByRole('button', { name: 'Analyse receipt with AI' }));
    expect(api.analyzeUploadedReceipt).toHaveBeenCalledWith(blob, expect.stringContaining('Transaction amount: 900 CNY'));
    expect(await screen.findByText('Matches entry')).toBeInTheDocument();
    expect(screen.getByText('Shop')).toBeInTheDocument();
    expect(screen.getByText('INV-9')).toBeInTheDocument();
    expect(screen.getByText('Room')).toBeInTheDocument();
    expect(screen.getByText('No stamp')).toBeInTheDocument();
    expect(screen.getByText(/qwen3\.8-max · 1 page\(s\) of 2/)).toBeInTheDocument();
    // The result is not persisted anywhere: the panel owns it for this view only.
    expect(screen.getByRole('button', { name: 'Analyse again' })).toBeInTheDocument();
  });

  it('keeps the entry context free of personal data', async () => {
    api.analyzeUploadedReceipt.mockResolvedValue(analysis);
    const user = userEvent.setup();
    renderPanel({
      entry: { ...ENTRY, OwnerLoginID: 'alice@corp.test', OwnerName: 'Alice Smith' } as ExpenseEntry,
      expenseV4: { businessPurpose: 'Customer visit' } as never,
    });
    await user.click(await screen.findByRole('button', { name: 'Analyse receipt with AI' }));
    const context = api.analyzeUploadedReceipt.mock.calls[0][1] as string;
    expect(context).toContain('Customer visit');
    expect(context).not.toContain('alice@corp.test');
    expect(context).not.toContain('Alice Smith');
  });

  it('waits for the receipt to finish downloading', async () => {
    renderPanel({ receiptBlob: null });
    expect(await screen.findByText(/receipt is still loading/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Analyse receipt with AI' })).not.toBeInTheDocument();
  });

  it('explains configuration gaps', async () => {
    api.getAiStatus.mockResolvedValue({ configured: true, defaultModel: 'text' });
    renderPanel();
    expect(await screen.findByText(/No image model is configured/)).toBeInTheDocument();
    cleanup();

    api.getAiStatus.mockResolvedValue({ configured: false });
    renderPanel();
    expect(await screen.findByText(/AI is not configured/)).toBeInTheDocument();
  });

  it('reports an analysis failure and allows a retry', async () => {
    api.analyzeUploadedReceipt.mockRejectedValueOnce(new Error('MGA 429: busy')).mockResolvedValueOnce(analysis);
    const user = userEvent.setup();
    renderPanel();
    await user.click(await screen.findByRole('button', { name: 'Analyse receipt with AI' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('MGA 429: busy');
    await user.click(screen.getByRole('button', { name: 'Analyse receipt with AI' }));
    expect(await screen.findByText('Shop')).toBeInTheDocument();
  });

  it('opens the raw OCR text', async () => {
    api.analyzeUploadedReceipt.mockResolvedValue(analysis);
    const user = userEvent.setup();
    renderPanel();
    await user.click(await screen.findByRole('button', { name: 'Analyse receipt with AI' }));
    await user.click(await screen.findByRole('button', { name: 'View raw text' }));
    expect(within(screen.getByRole('dialog', { name: 'Receipt text · ENTRY-1' })).getByText('INVOICE')).toBeInTheDocument();
  });
});