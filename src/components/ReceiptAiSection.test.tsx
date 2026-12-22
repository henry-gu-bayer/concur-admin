import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReceiptExtractionItem } from '../types';

const api = vi.hoisted(() => ({
  startReceiptExtraction: vi.fn(),
  receiptPageUrl: (reportId: string, expenseId: string, page: number) => `/api/local/ai/receipt-pages/${reportId}/${expenseId}/${page}`,
}));
vi.mock('../api/aiApi', () => api);

import { ReceiptAiSection } from './ReceiptAiSection';

const AI = { configured: true, defaultModel: 'text', imageModel: 'qwen3.8-max' };

function extracted(overrides: Partial<ReceiptExtractionItem> = {}): ReceiptExtractionItem {
  return {
    expenseId: 'E1', state: 'ok', pages: [1], totalPages: 3, source: 'images', model: 'qwen3.8-max', elapsedMs: 51_000,
    fields: {
      documentType: 'VAT invoice', invoiceType: 'e-invoice', supplier: 'Shop', supplierTaxId: 'T1', invoiceNumber: 'INV-1',
      transactionDate: '2026-11-02', transactionAmount: '900.00', currency: 'CNY',
      lineItems: [{ description: 'Room', quantity: '1', amount: '900' }],
      supportingDocumentNote: 'Consistent with the entry.', matchesExpense: 'yes', issues: ['Minor: no stamp'], rawText: 'INVOICE TEXT',
    },
    ...overrides,
  };
}

function renderSection(props: Partial<React.ComponentProps<typeof ReceiptAiSection>> = {}) {
  return render(
    <ReceiptAiSection
      reportId="R1"
      expenseId="E1"
      receiptFileName="E1.pdf"
      item={undefined}
      aiStatus={AI}
      running={false}
      onStarted={vi.fn()}
      {...props}
    />,
  );
}

beforeEach(() => { api.startReceiptExtraction.mockReset(); });
afterEach(cleanup);

describe('ReceiptAiSection', () => {
  it('links to the receipt by report ID and extracts just this entry', async () => {
    const onStarted = vi.fn();
    api.startReceiptExtraction.mockResolvedValue({ reportId: 'R1', running: true, expenseIds: ['E1'], items: {}, updatedAt: null });
    const user = userEvent.setup();
    renderSection({ onStarted });

    // The link must use the report ID, not the expense ID (that was the 404).
    expect(screen.getByRole('link', { name: 'Receipt file' })).toHaveAttribute('href', '/api/local/report-batch/reports/R1/files/E1.pdf');
    await user.click(screen.getByRole('button', { name: 'Extract with AI' }));
    expect(api.startReceiptExtraction).toHaveBeenCalledWith('R1', ['E1']);
    expect(onStarted).toHaveBeenCalledWith(expect.objectContaining({ running: true }));
  });

  it('shows the extracted fields, the match verdict, and the page image inline', () => {
    renderSection({ item: extracted() });
    expect(screen.getByText('Matches entry')).toBeInTheDocument();
    expect(screen.getByText('Shop')).toBeInTheDocument();
    expect(screen.getByText('T1')).toBeInTheDocument();
    expect(screen.getByText('INV-1')).toBeInTheDocument();
    expect(screen.getByText('900.00 CNY')).toBeInTheDocument();
    expect(screen.getByText('Room')).toBeInTheDocument();
    expect(screen.getByText('Minor: no stamp')).toBeInTheDocument();
    expect(screen.getByText(/qwen3\.8-max · 1 page of 3/)).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Receipt page 1 for expense E1' })).toHaveAttribute('src', '/api/local/ai/receipt-pages/R1/E1/1');
  });

  it('shows every page the model was sent after a multi-page extraction', () => {
    renderSection({ item: extracted({ pages: [1, 2], totalPages: 2 }) });
    expect(screen.getByText(/qwen3\.8-max · 2 pages of 2/)).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Receipt page 1 for expense E1' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Receipt page 2 for expense E1' })).toBeInTheDocument();
    expect(screen.getByText(/Pages 1, 2 sent to the model/)).toBeInTheDocument();
  });

  it('opens the raw OCR text', async () => {
    const user = userEvent.setup();
    renderSection({ item: extracted() });
    await user.click(screen.getByRole('button', { name: 'View raw text' }));
    expect(within(screen.getByRole('dialog', { name: 'Receipt text · E1' })).getByText('INVOICE TEXT')).toBeInTheDocument();
  });

  it('shows the receipt page image before any AI extraction', () => {
    renderSection();
    // The page image is read from the stored receipt, so it does not wait for
    // the (slow) AI extraction.
    expect(screen.getByRole('img', { name: 'Receipt page 1 for expense E1' }))
      .toHaveAttribute('src', '/api/local/ai/receipt-pages/R1/E1/1');
    expect(screen.getByRole('link', { name: 'Open the receipt file' }))
      .toHaveAttribute('href', '/api/local/report-batch/reports/R1/files/E1.pdf');
    expect(screen.getByText(/No AI extraction yet/)).toBeInTheDocument();
  });

  it('hides extraction when no image model is configured', () => {
    renderSection({ aiStatus: { configured: true, defaultModel: 'text' } });
    expect(screen.getByText(/No image model is configured/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Extract with AI' })).not.toBeInTheDocument();
  });

  it('surfaces a start failure and a failed extraction', async () => {
    api.startReceiptExtraction.mockRejectedValue(new Error('MGA 429: busy'));
    const user = userEvent.setup();
    const { unmount } = renderSection();
    await user.click(screen.getByRole('button', { name: 'Extract with AI' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('MGA 429: busy');
    unmount();

    renderSection({ item: { expenseId: 'E1', state: 'failed', pages: [], source: 'images', error: 'MGA 503: busy' } });
    expect(screen.getByText('Extraction failed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Extract with AI' })).toBeInTheDocument();
  });
});