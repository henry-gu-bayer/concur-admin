import type { ReportBatchExpenseResult } from '../types';
import { fmtDate } from './ReportBatchDetail';
import { Badge } from './ui/Badge';

/**
 * The expense list, laid out like the Expense Reports entry list: one compact
 * row per expense that selects it for the detail pane on the right, instead of
 * expanding a large card inside the list. Scanning a many-entry report is the
 * common task, so the list stays dense and the detail gets the room.
 */

function fmtMoney(money?: { value?: number | null; currencyCode?: string | null } | null): string {
  if (!money || money.value === undefined || money.value === null) return '—';
  return `${money.value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${money.currencyCode ? ` ${money.currencyCode}` : ''}`;
}

export function ExpenseRow({ item, index, receiptExtracted, selected, onSelect }: {
  item: ReportBatchExpenseResult;
  index: number;
  /** Whether AI extraction has produced a result for this expense. */
  receiptExtracted: boolean;
  selected: boolean;
  onSelect: () => void;
}) {
  const expense = item.expense;
  const type = expense.expenseType?.name ?? expense.expenseTypeName ?? 'Expense';
  const vendor = expense.vendor?.name ?? expense.vendor?.description ?? expense.vendorDescription ?? undefined;
  const hasReceipt = item.receipt?.state === 'ok';
  return (
    <tr
      onClick={onSelect}
      aria-selected={selected}
      tabIndex={0}
      onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onSelect(); } }}
      className={`cursor-pointer border-b align-top focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${selected ? 'bg-primary/10' : 'hover:bg-accent/50'}`}
    >
      <td className="px-2 py-2 tabular-nums text-muted-foreground">{index + 1}</td>
      <td className="px-2 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-medium">{type}</span>
          {expense.hasBlockingExceptions && <Badge tone="destructive">Blocking</Badge>}
          {expense.hasExceptions && !expense.hasBlockingExceptions && <Badge tone="warning">Exception</Badge>}
          {expense.isPersonal && <Badge tone="muted">Personal</Badge>}
        </div>
        {vendor && <p className="truncate text-[11px] text-muted-foreground">{vendor}</p>}
      </td>
      <td className="px-2 py-2 text-muted-foreground">{fmtDate(expense.transactionDate) ?? '—'}</td>
      <td className="px-2 py-2 text-right tabular-nums">{fmtMoney(expense.transactionAmount)}</td>
      <td className="px-2 py-2 text-muted-foreground">{expense.paymentType?.name ?? expense.paymentTypeName ?? '—'}</td>
      <td className="px-2 py-2 text-center">
        {hasReceipt
          ? <Badge tone={receiptExtracted ? 'success' : 'muted'}>{receiptExtracted ? 'AI' : 'PDF'}</Badge>
          : <span className="text-muted-foreground">—</span>}
      </td>
    </tr>
  );
}

export const EXPENSE_COLUMNS: { key: string; label: string; width: number; align?: 'right' | 'center' }[] = [
  { key: 'index', label: '#', width: 40 },
  { key: 'type', label: 'Expense type', width: 240 },
  { key: 'date', label: 'Date', width: 100 },
  { key: 'amount', label: 'Amount', width: 120, align: 'right' },
  { key: 'payment', label: 'Payment type', width: 120 },
  { key: 'receipt', label: 'Receipt', width: 70, align: 'center' },
];