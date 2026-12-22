import { useEffect, useState } from 'react';
import { analyzeUploadedReceipt, getAiStatus, type UploadedReceiptAnalysis } from '../api/aiApi';
import type { AiStatus, ExpenseEntry, ExpenseV4 } from '../types';
import { Badge, type BadgeTone } from './ui/Badge';
import { Button } from './ui/Button';
import { Modal } from './ui/Modal';

/**
 * AI receipt analysis for the live Expense Reports view.
 *
 * Expense Reports has no local export: it downloads the receipt through Image v1
 * into a blob (the preview already does this). That same blob is posted to
 * `/api/local/ai/receipt-analyze`, so nothing is written to disk and no Report
 * Batch export is required. The result belongs to this view only.
 */

const MATCH: Record<'yes' | 'no' | 'unclear', { tone: BadgeTone; label: string }> = {
  yes: { tone: 'success', label: 'Matches entry' },
  no: { tone: 'destructive', label: 'Does not match' },
  unclear: { tone: 'warning', label: 'Unclear' },
};

function Row({ label, value }: { label: string; value?: string | null }) {
  if (!value) return null;
  return (
    <div className="flex gap-2">
      <dt className="w-28 shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{value}</dd>
    </div>
  );
}

/** De-identified context: the model needs amounts and dates, not people. */
function entryContext(entry: ExpenseEntry, expenseV4: ExpenseV4 | null): string {
  const amount = expenseV4?.transactionAmount;
  return [
    `Expense type: ${entry.ExpenseTypeName ?? 'unknown'}`,
    `Transaction date: ${entry.TransactionDate ?? 'unknown'}`,
    `Transaction amount: ${amount?.value ?? entry.TransactionAmount ?? 'unknown'} ${amount?.currencyCode ?? entry.TransactionCurrencyCode ?? ''}`.trim(),
    expenseV4?.businessPurpose ? `Business purpose: ${String(expenseV4.businessPurpose).slice(0, 200)}` : '',
  ].filter(Boolean).join('\n');
}

export function ReceiptAnalysisPanel({ entry, expenseV4, receiptBlob }: {
  entry: ExpenseEntry | null;
  expenseV4: ExpenseV4 | null;
  /** The receipt the view already downloaded; `null` while it is unavailable. */
  receiptBlob: Blob | null;
}) {
  const [aiStatus, setAiStatus] = useState<AiStatus | null>(null);
  const [result, setResult] = useState<UploadedReceiptAnalysis | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [rawOpen, setRawOpen] = useState(false);

  const entryId = entry?.ID ?? null;
  useEffect(() => { setResult(null); setError(null); }, [entryId]);
  useEffect(() => {
    let current = true;
    getAiStatus().then((value) => { if (current) setAiStatus(value); }).catch(() => { if (current) setAiStatus({ configured: false }); });
    return () => { current = false; };
  }, []);

  if (!aiStatus) return null;
  if (!aiStatus.configured) return <p className="text-xs text-muted-foreground">AI is not configured; receipt analysis is unavailable.</p>;
  if (!aiStatus.imageModel) return <p className="text-xs text-muted-foreground">No image model is configured (MGA_IMAGE_MODEL).</p>;
  if (!receiptBlob) return <p className="text-xs text-muted-foreground">The receipt is still loading; analysis becomes available once it is downloaded.</p>;

  const run = async () => {
    setLoading(true);
    setError(null);
    try {
      setResult(await analyzeUploadedReceipt(receiptBlob, entryContext(entry!, expenseV4)));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const fields = result?.fields;
  const match = fields?.matchesExpense ? MATCH[fields.matchesExpense] : null;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" loading={loading} onClick={() => void run()}>
          {result ? 'Analyse again' : 'Analyse receipt with AI'}
        </Button>
        {match && <Badge tone={match.tone}>{match.label}</Badge>}
        <span className="text-[11px] text-muted-foreground">
          Sends the downloaded receipt (PDF, JPEG, PNG, GIF, WEBP or BMP) to {aiStatus.imageModel}. About a minute; the result is not stored.
        </span>
      </div>
      {error && <div role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 px-2 py-1.5 text-xs text-destructive">{error}</div>}
      {fields && (
        <div className="space-y-1.5 rounded border bg-muted/20 px-2 py-1.5 text-xs">
          <p className="text-[10px] text-muted-foreground">
            <Badge tone="primary">AI-extracted</Badge>{' '}
            {result?.model}{result?.source === 'images' ? ` · ${result?.pageCount} page(s) of ${result?.totalPages}` : ' · read from document text'}
            {result?.elapsedMs ? ` · ${Math.round(result.elapsedMs / 1000)}s` : ''}
          </p>
          <dl className="grid gap-0.5">
            <Row label="Document" value={fields.documentType} />
            <Row label="Invoice type" value={fields.invoiceType} />
            <Row label="Supplier" value={fields.supplier} />
            <Row label="Supplier tax ID" value={fields.supplierTaxId} />
            <Row label="Invoice number" value={fields.invoiceNumber} />
            <Row label="Date" value={fields.transactionDate} />
            <Row label="Amount" value={fields.transactionAmount ? `${fields.transactionAmount} ${fields.currency ?? ''}`.trim() : undefined} />
            <Row label="Tax" value={fields.taxAmount} />
          </dl>
          {fields.lineItems && fields.lineItems.length > 0 && (
            <table className="w-full text-[11px]">
              <thead><tr className="border-b text-left text-muted-foreground"><th className="py-0.5">Description</th><th className="py-0.5 text-right">Qty</th><th className="py-0.5 text-right">Amount</th></tr></thead>
              <tbody>{fields.lineItems.map((line, index) => (
                <tr key={index} className="border-b"><td className="py-0.5">{line.description ?? '—'}</td><td className="py-0.5 text-right tabular-nums">{line.quantity ?? ''}</td><td className="py-0.5 text-right tabular-nums">{line.amount ?? ''}</td></tr>
              ))}</tbody>
            </table>
          )}
          {fields.supportingDocumentNote && <p className="text-muted-foreground">{fields.supportingDocumentNote}</p>}
          {fields.issues && fields.issues.length > 0 && (
            <ul className="list-disc pl-4 text-warning">{fields.issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul>
          )}
          {fields.rawText && <Button size="sm" variant="ghost" onClick={() => setRawOpen(true)}>View raw text</Button>}
        </div>
      )}
      <Modal open={rawOpen} onClose={() => setRawOpen(false)} title={`Receipt text · ${entry?.ID ?? ''}`} width="max-w-2xl">
        <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap break-words rounded bg-muted/40 p-3 text-[11px]">{fields?.rawText ?? ''}</pre>
      </Modal>
    </div>
  );
}