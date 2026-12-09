import { useState } from 'react';
import { startReceiptExtraction } from '../api/aiApi';
import type { AiStatus, ReceiptExtractionItem } from '../types';
import { ReceiptPageImage } from './ReceiptPreview';
import { Badge, type BadgeTone } from './ui/Badge';
import { Button } from './ui/Button';
import { Modal } from './ui/Modal';

/**
 * Receipt + AI result for ONE expense, rendered inside that entry's section so
 * the document, the fields the model read, and the entry's own data sit
 * together.
 *
 * The receipt PDF is embedded (see ReceiptPdfPreview) rather than opened as a
 * link: a bare `application/pdf` link can download instead of display, and an
 * inline reader makes "what the model saw" comparable with the entry.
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

export function ReceiptAiSection({
  reportId,
  expenseId,
  receiptFileName,
  item,
  aiStatus,
  running,
  onStarted,
}: {
  reportId: string;
  expenseId: string;
  receiptFileName: string;
  item: ReceiptExtractionItem | undefined;
  aiStatus: AiStatus | null;
  /** True when any extraction job is running for this report. */
  running: boolean;
  /** Called with the fresh status after a single-entry extraction starts. */
  onStarted: (status: Awaited<ReturnType<typeof startReceiptExtraction>>) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rawOpen, setRawOpen] = useState(false);

  const extractThis = async () => {
    setBusy(true);
    setError(null);
    try {
      onStarted(await startReceiptExtraction(reportId, [expenseId]));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const fields = item?.fields;
  const canExtract = Boolean(aiStatus?.configured && aiStatus.imageModel);
  const match = fields?.matchesExpense ? MATCH[fields.matchesExpense] : null;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <a className="text-xs font-medium text-primary hover:underline" href={`/api/local/report-batch/reports/${encodeURIComponent(reportId)}/files/${encodeURIComponent(receiptFileName)}`} target="_blank" rel="noreferrer">
          Receipt PDF
        </a>
        {item?.state === 'ok' && match && <Badge tone={match.tone}>{match.label}</Badge>}
        {item?.state === 'failed' && <Badge tone="destructive">Extraction failed</Badge>}
        {item?.state === 'skipped' && <Badge tone="warning">Not extractable</Badge>}
        {canExtract && (
          <Button size="sm" variant="outline" className="ml-auto" loading={busy} disabled={running} onClick={() => void extractThis()}>
            {item?.state === 'ok' ? 'Extract again' : 'Extract with AI'}
          </Button>
        )}
      </div>
      {!canExtract && aiStatus && (
        <p className="text-[11px] text-muted-foreground">
          {aiStatus.configured ? 'No image model is configured (MGA_IMAGE_MODEL).' : 'AI is not configured.'}
        </p>
      )}
      {error && <div role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 px-2 py-1.5 text-xs text-destructive">{error}</div>}

      {/* The receipt itself is shown as soon as the entry is opened. The
          server decodes the page image on demand, so it does not depend on AI
          extraction — which takes ~30–75 s per page and may never be run. */}
      <div className="grid gap-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-1">
          <ReceiptPageImage reportId={reportId} expenseId={expenseId} page={1} />
          <p className="text-[11px] text-muted-foreground">
            First page of the receipt PDF.{' '}
            <a
              className="text-primary hover:underline"
              href={`/api/local/report-batch/reports/${encodeURIComponent(reportId)}/files/${encodeURIComponent(receiptFileName)}`}
              target="_blank"
              rel="noreferrer"
            >
              Open the full PDF
            </a>
          </p>
        </div>
        <div className="min-w-0 space-y-1.5">
          {item?.state === 'ok' && fields ? (
            <div className="space-y-1.5 rounded border bg-muted/20 px-2 py-1.5 text-xs">
              <p className="text-[10px] text-muted-foreground">
                <Badge tone="primary">AI-extracted</Badge>{' '}
                {item.model}{item.pages.length > 0 ? ` · page ${item.pages[0]}${item.totalPages && item.totalPages > 1 ? ` / ${item.totalPages}` : ''}` : ''}
                {item.elapsedMs ? ` · ${Math.round(item.elapsedMs / 1000)}s` : ''}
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
                <details className="pt-1">
                  <summary className="cursor-pointer text-[11px] font-semibold">Line items ({fields.lineItems.length})</summary>
                  <table className="mt-1 w-full text-[11px]">
                    <thead><tr className="border-b text-left text-muted-foreground"><th className="py-0.5">Description</th><th className="py-0.5 text-right">Qty</th><th className="py-0.5 text-right">Amount</th></tr></thead>
                    <tbody>{fields.lineItems.map((line, index) => (
                      <tr key={index} className="border-b"><td className="py-0.5">{line.description ?? '—'}</td><td className="py-0.5 text-right tabular-nums">{line.quantity ?? ''}</td><td className="py-0.5 text-right tabular-nums">{line.amount ?? ''}</td></tr>
                    ))}</tbody>
                  </table>
                </details>
              )}
              {fields.supportingDocumentNote && <p className="text-muted-foreground">{fields.supportingDocumentNote}</p>}
              {fields.issues && fields.issues.length > 0 && (
                <ul className="list-disc pl-4 text-warning">{fields.issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul>
              )}
              {fields.rawText && <Button size="sm" variant="ghost" onClick={() => setRawOpen(true)}>View raw text</Button>}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              {item?.state === 'failed'
                ? `Extraction failed: ${item.error ?? 'unknown error'}`
                : item?.state === 'running' || item?.state === 'pending'
                  ? 'Extracting this receipt…'
                  : 'No AI extraction yet. Extract to read the supplier, date, amount, invoice number, and line items.'}
            </p>
          )}
        </div>
      </div>

      <Modal open={rawOpen} onClose={() => setRawOpen(false)} title={`Receipt text · ${expenseId}`} width="max-w-2xl">
        <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap break-words rounded bg-muted/40 p-3 text-[11px]">{fields?.rawText ?? ''}</pre>
      </Modal>
    </div>
  );
}

