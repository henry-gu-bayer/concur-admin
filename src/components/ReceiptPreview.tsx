import { useEffect, useState } from 'react';
import { receiptPageUrl } from '../api/aiApi';
import { Button } from './ui/Button';

/**
 * A stored receipt PDF, shown in place.
 *
 * Opening a `application/pdf` link in a new tab lets the browser decide what to
 * do with it (some configurations download instead of displaying, and a popup
 * blocker can swallow the tab). Rendering into an `<embed>` here — the same
 * approach the Expense Reports view uses with a blob URL — always shows the
 * document in the panel, with the raw link kept only as an escape hatch.
 */
export function ReceiptPdfPreview({ reportId, expenseId, fileName, height = 'max-h-96' }: {
  reportId: string;
  expenseId: string;
  fileName: string;
  height?: string;
}) {
  const [loaded, setLoaded] = useState(false);
  const url = `${receiptFileBase(reportId)}/${encodeURIComponent(fileName)}`;

  useEffect(() => { setLoaded(false); }, [url]);

  return (
    <div className="space-y-1">
      <div className={`relative w-full overflow-hidden rounded border bg-white ${height}`} style={{ minHeight: '18rem' }} aria-busy={!loaded}>
        {!loaded && <p className="absolute inset-0 flex items-center justify-center text-xs text-muted-foreground">Loading receipt…</p>}
        <object
          data={url}
          type="application/pdf"
          aria-label={`Receipt for expense ${expenseId}`}
          onLoad={() => setLoaded(true)}
          className="h-full w-full"
        >
          <p className="p-4 text-xs text-muted-foreground">
            This browser cannot display the PDF inline.{' '}
            <a className="text-action hover:underline" href={url} target="_blank" rel="noreferrer">Open the receipt</a>
          </p>
        </object>
      </div>
      <div className="flex items-center justify-between text-[11px] text-muted-foreground">
        <span className="truncate font-mono">{fileName}</span>
        <a className="shrink-0 text-action hover:underline" href={url} target="_blank" rel="noreferrer">Open in new tab</a>
      </div>
    </div>
  );
}

/** URL of an exported receipt file (same route the batch list used). */
export function receiptFileUrl(reportId: string, fileName: string): string {
  return `${receiptFileBase(reportId)}/${encodeURIComponent(fileName)}`;
}

function receiptFileBase(reportId: string): string {
  return `/api/local/report-batch/reports/${encodeURIComponent(reportId)}/files`;
}

/** One page of a stored receipt, rendered as the model sees it. */
export function ReceiptPageImage({ reportId, expenseId, page }: { reportId: string; expenseId: string; page: number }) {
  const [failed, setFailed] = useState(false);
  return failed ? (
    <p className="text-xs text-muted-foreground">Page image unavailable.</p>
  ) : (
    <img
      className="max-h-96 w-auto rounded border bg-white object-contain"
      src={receiptPageUrl(reportId, expenseId, page)}
      alt={`Receipt page ${page} for expense ${expenseId}`}
      onError={() => setFailed(true)}
    />
  );
}

/** Small inline action used by entry sections. */
export function AiActionButton({ label, running, onClick }: { label: string; running: boolean; onClick: () => void }) {
  return <Button size="sm" variant="outline" loading={running} onClick={onClick}>{label}</Button>;
}