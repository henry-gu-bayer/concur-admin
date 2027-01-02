import { useEffect, useRef, useState } from 'react';
import type { ConfigObject } from '../configurationExportTypes';
import { statusFor, type Assignment, type relationshipsOf } from './configurationRelationshipsModel';
import { ConfigurationQuickView, QuickViewCard, useQuickViewRow } from './ConfigurationQuickView';
import { formLabel } from './ConfigurationFormFields';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Input, Select } from './ui/Input';
import { ColumnResizeHandle, useKeyedColumnWidths } from './ui/Resizable';
import { MagnifyingGlassIcon } from './ui/icons';

type Model = ReturnType<typeof relationshipsOf>;
const code = (type: ConfigObject) => type.sourceIds.v3Code ?? String(type.definition.Code ?? type.definition.ExpenseCode ?? type.sourceIds.v4 ?? '');
const value = (item: ConfigObject, key: string) => String(item.definition[key] ?? '');
const category = (item: ConfigObject) => value(item, 'spendCategoryName');
const parent = (item: ConfigObject) => value(item, 'parentName');

export function formTitle(form: ConfigObject) {
  if (Object.values(form.sourceIds).includes(form.name)) return formLabel(form);
  return form.name.startsWith('Entry form metadata · ') ? 'Field preview' : form.name;
}

export function FormStatus({ row }: { row: Assignment }) {
  const status = statusFor(row);
  return <Badge tone={status === 'Used' ? 'success' : status === 'Field match only' ? 'warning' : 'muted'}>{status}</Badge>;
}

function FormLink({ row, openForm }: { row: Assignment; openForm: (form: ConfigObject) => void }) {
  if (!row.form) return <span className="text-muted-foreground">—</span>;
  const form = row.form;
  return <button type="button" className="text-left font-medium text-action hover:underline [overflow-wrap:anywhere]"
    aria-label={formLabel(form) + ' ' + formTitle(form)} onClick={() => openForm(form)}>{formTitle(form)}</button>;
}

const columns = ['Name', 'Code', 'Entry Form', 'Form Status'];

// Let the browser size the table from its contents until the first manual resize.
// Capture the other columns at that point so dragging one edge leaves its neighbors in place.
function useExpenseColumns() {
  const table = useRef<HTMLTableElement>(null);
  const [natural, setNatural] = useState<number[]>([]);
  const { widths, setWidth, resetWidth } = useKeyedColumnWidths();
  const fixed = Object.keys(widths).length > 0;
  const sizes = columns.map((name, index) => widths[name] ?? natural[index] ?? 72);
  useEffect(() => {
    if (fixed || !table.current) return;
    const headers = Array.from(table.current.querySelectorAll('th'));
    const measure = () => {
      const next = headers.map(cell => Math.max(72, cell.offsetWidth));
      setNatural(previous => previous.every((width, i) => width === next[i]) && previous.length === next.length ? previous : next);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    headers.forEach(cell => observer.observe(cell));
    return () => observer.disconnect();
  }, [fixed]);
  return { table, fixed, sizes, setWidth, resetWidth };
}

export function ConfigurationExpenseTypes({ model, openForm, onCoverage, selection }: {
  selection?: { key: string; policyKey?: string };
  model: Model;
  openForm: (form: ConfigObject) => void;
  onCoverage: (key: string) => void;
}) {
  const [policyKey, setPolicy] = useState('');
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [sort, setSort] = useState<'name' | 'code'>('name');
  const [descending, setDescending] = useState(false);
  const [selected, select] = useState('');
  const scroll = useRef<HTMLDivElement>(null);
  const layout = useExpenseColumns();
  useEffect(() => {
    if (!selection) return;
    const match = model.policies.find(item => item.key === selection.policyKey)
      ?? model.policies.find(item => model.assignments.get(item.key)?.some(row => row.expenseType?.key === selection.key));
    if (!match) return;
    setPolicy(match.key);
    setQuery('');
    setStatus('');
    select(selection.key);
  }, [selection]);
  const policy = model.policies.find(item => item.key === policyKey) ?? model.policies[0];
  const term = query.trim().toLowerCase();
  const rows = (model.assignments.get(policy?.key) ?? []).filter(row => {
    const type = row.expenseType;
    if (!type || type.definition.isCategory === true || (status && statusFor(row) !== status)) return false;
    return [type.name, code(type), category(type), parent(type), row.form ? formTitle(row.form) : '']
      .some(text => text.toLowerCase().includes(term));
  }).sort((a, b) => {
    const first = sort === 'name' ? a.expenseType!.name : code(a.expenseType!);
    const second = sort === 'name' ? b.expenseType!.name : code(b.expenseType!);
    return first.localeCompare(second, 'en', { numeric: true }) * (descending ? -1 : 1);
  });
  const types = [...new Map(rows.map(row => [row.expenseType!.key, row.expenseType!])).values()];
  const index = types.findIndex(type => type.key === selected);
  const current = types[index];
  const assignments = current ? [...model.assignments.values()].flat().filter(row => row.expenseType?.key === current.key) : [];
  useQuickViewRow(scroll, current?.key ?? '', '[aria-current="true"]');
  const sortBy = (key: 'name' | 'code') => {
    setDescending(key === sort && !descending);
    setSort(key);
  };
  const selectedRows = current ? rows.filter(row => row.expenseType?.key === current.key) : [];
  const statuses = [...new Set(selectedRows.map(statusFor))];
  const selectPolicy = (key: string) => {
    setPolicy(key);
    setStatus('');
    setQuery('');
  };
  return <ConfigurationQuickView label="Expense type" index={index} count={types.length}
    resizeLabel="Resize expense types and quick view" onMove={next => select(types[next].key)} onClose={() => select('')}
    title={current && <div className="flex flex-wrap items-center gap-3">
      <div className="min-w-0 flex-1">
        <p className="text-xs text-muted-foreground">Expense type</p>
        <h2 className="mt-1 break-words text-lg font-semibold">{current.name}</h2>
        {statuses.length === 1 && <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <FormStatus row={selectedRows[0]}/>
          {statuses[0] === 'Used' && 'Retrieved from report'}
        </div>}
      </div>
      <Button variant="outline" size="sm" onClick={() => onCoverage(current.key)}>Coverage</Button>
    </div>}
    list={<section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border bg-card">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-4 py-3">
        <h2 className="mr-auto text-base font-semibold">Expense Types</h2>
        {model.policies.length > 1 ? <Select aria-label="Policy" className="h-9 !w-auto max-w-48" value={policy?.key}
          onChange={event => { setPolicy(event.target.value); select(''); }}>
          {model.policies.map(item => <option key={item.key} value={item.key}>{item.name}</option>)}
        </Select> : <span className="text-sm text-muted-foreground">{policy?.name}</span>}
        <div className="relative min-w-40 flex-1 sm:max-w-56">
          <Input className="h-9 pr-8" type="search" aria-label="Search expense types" placeholder="Search name, code or form"
            value={query} onChange={event => { setQuery(event.target.value); select(''); }}/>
          <MagnifyingGlassIcon size={16} aria-hidden="true" className="pointer-events-none absolute right-3 top-2.5 text-muted-foreground"/>
        </div>
        <Select className="h-9 !w-auto max-w-full" aria-label="Filter by form status" value={status} onChange={event => { setStatus(event.target.value); select(''); }}>
          <option value="">All form statuses</option>
          {['Used', 'Not retrieved', 'Field match only'].map(value => <option key={value}>{value}</option>)}
        </Select>
      </div>
      <div ref={scroll} tabIndex={0} aria-label="Expense type results" className="min-h-0 flex-1 overflow-auto">
        <table ref={layout.table} aria-label="Expense Types and Entry Forms"
          className={'w-full text-left text-sm [overflow-wrap:anywhere] [&_td]:px-3 [&_td]:py-3 ' + (layout.fixed ? '' : 'min-w-[30rem]')}
          style={layout.fixed ? { tableLayout: 'fixed', width: layout.sizes.reduce((a, b) => a + b, 0) } : undefined}>
          {layout.fixed && <colgroup>{columns.map((name, index) => <col key={name} style={{ width: layout.sizes[index] }}/>)}</colgroup>}
          <thead className="sticky top-0 z-10 bg-muted/60 text-[13px] text-muted-foreground">
            <tr>{columns.map((name, index) => {
              const key = index === 0 ? 'name' : index === 1 ? 'code' : undefined;
              return <th key={name} scope="col" aria-label={name} className="relative min-w-[72px] px-3 py-2.5"
                aria-sort={key ? (sort === key ? descending ? 'descending' : 'ascending' : 'none') : undefined}>
                {key ? <button className="text-left hover:text-action" onClick={() => sortBy(key)}>{name}{sort === key ? descending ? ' ↓' : ' ↑' : ''}</button> : name}
                <ColumnResizeHandle label={name} width={layout.sizes[index]} maxWidth={Math.max(640, scroll.current?.clientWidth ?? 0)}
                  onChange={width => layout.setWidth(name, width)} onReset={() => layout.resetWidth(name)}/>
              </th>;
            })}</tr>
          </thead>
          <tbody className="divide-y">{rows.map(row => {
            const type = row.expenseType!;
            const active = type.key === selected;
            const context = [category(type), parent(type)].map(value => value.trim()).filter(Boolean).join(' · ');
            return <tr key={JSON.stringify([type.key, row.form?.key])} aria-current={active}
              className={active ? 'bg-primary/10 shadow-[inset_3px_0_0_hsl(var(--primary))]' : 'hover:bg-muted/50'}>
              <td>
                <button aria-label={type.name} aria-expanded={active} className="block text-left font-semibold text-action hover:underline"
                  onClick={() => select(active ? '' : type.key)}>{type.name}</button>
                {context && <div className="mt-0.5 text-xs leading-5 text-muted-foreground">{context}</div>}
              </td>
              <td className="font-mono text-xs tabular-nums">{code(type) || '—'}</td>
              <td><FormLink row={row} openForm={openForm}/></td>
              <td><FormStatus row={row}/></td>
            </tr>;
          })}</tbody>
        </table>
        {!rows.length && <p className="p-4 text-sm text-muted-foreground">No matching expense types</p>}
      </div>
    </section>}
    detail={current && <div className="space-y-4 p-4 [overflow-wrap:anywhere]">
      <QuickViewCard title="Details">
        <dl className="grid grid-cols-[minmax(6rem,36%)_1fr] gap-3 px-4 py-4 text-sm [&_dt]:font-semibold">
          <dt>Code</dt><dd>{code(current) || '—'}</dd>
          <dt>Category</dt><dd>{category(current) || '—'}</dd>
          <dt>Parent</dt><dd>{parent(current) || '—'}</dd>
        </dl>
      </QuickViewCard>
      <QuickViewCard title="Policy configuration">
        <div className="overflow-x-auto px-4 py-3">
          <table aria-label="Policy configuration" className="w-full min-w-[19rem] text-left text-[13px] [&_td]:px-2 [&_td]:py-2.5 [&_th]:px-2 [&_th]:py-2">
            <thead className="bg-muted/60 text-muted-foreground"><tr><th>Policy</th><th>Entry Form</th><th>Form Status</th></tr></thead>
            <tbody className="divide-y">{assignments.map(row => <tr key={JSON.stringify([row.policy.key, row.form?.key])}>
              <td><button className="text-left font-medium text-action hover:underline" onClick={() => selectPolicy(row.policy.key)}>{row.policy.name}</button></td>
              <td><FormLink row={row} openForm={openForm}/></td>
              <td><FormStatus row={row}/></td>
            </tr>)}</tbody>
          </table>
        </div>
      </QuickViewCard>
    </div>}
  />;
}
