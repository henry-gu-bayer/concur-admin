import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import type { ConfigExportView, ConfigObject } from '../configurationExportTypes';
import { fieldLabel, formLabel } from './ConfigurationFormFields';
import { ConfigurationFormPage } from './ConfigurationFormPage';
import { ConfigurationExpenseTypes, formTitle, FormStatus } from './ConfigurationExpenseTypes';
import { ResizableDetailLayout } from './ui/Resizable';
import type { ReactNode } from 'react';
import { policyCounts, relationshipsOf, type Assignment } from './configurationRelationshipsModel';
import { Button } from './ui/Button';
import { Input, Select } from './ui/Input';
import { Tabs } from './ui/Tabs';
import { CaretRightIcon } from './ui/icons';

const heading = 'bg-muted/60 text-left text-xs text-muted-foreground [&>th]:px-3 [&>th]:py-2';
const cell = 'px-3 py-2 align-top';
const link = 'text-left font-medium text-action hover:underline focus-visible:ring-2 focus-visible:ring-ring';
const table = 'w-full text-left text-xs';
const rowClass = (active: boolean) => active ? 'bg-primary/10' : 'hover:bg-accent/40';
const rowId = (row: Assignment) => JSON.stringify([row.policy.key, row.expenseType?.key, row.form?.key]);
const sourceId = (item: ConfigObject) => item.sourceIds.v3Code ?? item.sourceIds.v4 ?? item.sourceIds.v3 ?? Object.values(item.sourceIds)[0];

function Name({ item }: { item: ConfigObject }) {
  const id = item.type === 'form' ? undefined : sourceId(item);
  const title = item.type === 'form'
    ? formTitle(item)
    : item.type === 'formField'
      ? fieldLabel(item)
      : item.name.replace(/^Entry form metadata · /, '');
  return <span className="block break-words">
    <span className="block font-medium">{title}</span>
    {id && id !== title && <span className="block break-all font-mono text-[11px] font-normal text-muted-foreground">{id}</span>}
  </span>;
}

function Disclosure({ item, open, toggle }: { item: ConfigObject; open: boolean; toggle: () => void }) {
  return <button type="button" aria-expanded={open} aria-label={item.name} className="flex w-full items-start gap-2 text-left hover:text-action" onClick={toggle}>
    <CaretRightIcon size={15} aria-hidden="true" className={open ? 'mt-0.5 shrink-0 rotate-90' : 'mt-0.5 shrink-0'}/>
    <Name item={item}/>
  </button>;
}

type Model = ReturnType<typeof relationshipsOf>;
function AssignmentTable({ rows, header, selected, select, openForm }: {
  rows: Assignment[]; header: boolean; selected: string;
  select: (key: string, policyKey?: string) => void; openForm: (form: ConfigObject) => void;
}) {
  const label = header ? 'Report Header Forms' : 'Expense Types and Entry Forms';
  return <section className="space-y-2">
    <h4 className="text-xs font-semibold">{label} ({header ? rows.length : new Set(rows.filter(row => !row.expenseType?.definition.isCategory).map(row => row.expenseType?.key)).size})</h4>
    <div className="overflow-x-auto rounded-md border bg-card">
      <table className={table + " min-w-[32rem]"} aria-label={label}>
        <thead><tr className={heading}>
          {!header && <th>Expense Type</th>}<th>{header ? 'Header Form' : 'Entry Form'}</th>
          <th>Form Status</th>
        </tr></thead>
        <tbody className="divide-y">{rows.map(row => {
          const { expenseType, form } = row;
          const category = expenseType?.definition.isCategory === true;
          return <tr key={rowId(row)} className={category ? 'bg-muted/50' : rowClass(selected === form?.key || selected === expenseType?.key)}>
            {expenseType && <td className={cell}><button className={link} aria-label={expenseType.name} onClick={() => select(expenseType.key, row.policy.key)}><Name item={expenseType}/></button></td>}
            {/* The form name opens its layout; fields are no longer expanded inline. */}
            <td className={cell}>{form
              ? <button className={link} onClick={() => openForm(form)} aria-label={`${formLabel(form)} ${formTitle(form)}`}><Name item={form}/></button>
              : <span className="text-muted-foreground">{category ? 'Category' : 'Not retrieved'}</span>}</td>
            <td className={cell + ' text-muted-foreground'}>{!category && <FormStatus row={row}/>}</td>
          </tr>;
        })}</tbody>
      </table>
      {!rows.length && <p className="px-3 py-2 text-xs text-muted-foreground">No records retrieved</p>}
    </div>
  </section>;
}

function ListUsage({ list, model, select }: { list: ConfigObject; model: Model; select: (key: string, policyKey?: string) => void }) {
  const rows = model.usage.get(list.key) ?? [];
  return <div className="overflow-x-auto rounded-md border bg-card">
    <table className={table} aria-label="List usage">
      <thead><tr className={heading}><th>Policy</th><th>Expense Type</th><th>Form</th><th>Field</th></tr></thead>
      <tbody className="divide-y">{rows.map(({ assignment, field }) => {
        const { policy, expenseType, form } = assignment;
        return <tr key={JSON.stringify([rowId(assignment), field.key])}>
          <td className={cell}><button className={link} onClick={() => select(policy.key)}>{policy.name}</button></td>
          <td className={cell}>{expenseType ? <button className={link} aria-label={expenseType.name} onClick={() => select(expenseType.key, policy.key)}>{expenseType.name}</button> : 'Report Header'}</td>
          <td className={cell}><button className={link} onClick={() => select(form!.key)}>{formTitle(form!)}</button></td>
          <td className={cell}><button className={link} onClick={() => select(field.key)}>{fieldLabel(field)}</button><div className="font-mono text-muted-foreground">{field.sourceIds.fieldId}</div></td>
        </tr>;
      })}</tbody>
    </table>
    {!rows.length && <p className="p-3 text-xs text-muted-foreground">No references found in this run.</p>}
  </div>;
}

export function ConfigurationRelationships({ run, selectedKey, onSelect, inspector, onCoverage }: {
  run: ConfigExportView;
  selectedKey: string;
  onSelect: (key: string) => void;
  inspector: ReactNode;
  onCoverage: (key: string) => void;
}) {
  const model = useMemo(() => relationshipsOf(run), [run]);
  const [tab, setTab] = useState(model.policies.some(policy => model.assignments.get(policy.key)?.some(row => row.expenseType)) ? 'expense' : 'policies');
  const [open, setOpen] = useState(() => new Set(model.policies.length === 1 ? [model.policies[0].key] : []));
  const [query, setQuery] = useState('');
  const [formKey, setFormKey] = useState('');
  const [selection, setSelection] = useState<{key: string; policyKey?: string}>();
  const [origin, setOrigin] = useState('expense');
  const [formKind, setFormKind] = useState('expenseEntry');
  const [formSearch, setFormSearch] = useState('');
  const openForm = model.objects.get(formKey);
  const forms = run.objects.filter(obj => obj.type === 'form' && (obj.definition.formType ?? 'expenseEntry') === formKind)
    .filter(form => form.name.toLowerCase().includes(formSearch.trim().toLowerCase()))
    .sort((a, b) => formTitle(a).localeCompare(formTitle(b)));
  const showForm = (form: ConfigObject) => {
    if (tab !== 'forms') setOrigin(tab);
    setFormKey(form.key);
    setTab('forms');
  };
  const scroll = useRef<HTMLDivElement>(null);
  const selected = model.objects.get(selectedKey);
  const groups = [
    { id: 'policies', label: 'Policies', items: model.policies },
    { id: 'payment', label: 'Payment Types', items: model.payments },
    { id: 'attendee', label: 'Attendee Types', items: model.attendees },
    { id: 'lists', label: 'Lists', items: model.allLists },
  ];
  const expenseCount = policyCounts([...model.assignments.values()].flat()).expenseTypes;
  const formCount = run.objects.filter(item => item.type === 'form').length;
  const tabs = [
    { id: 'policies', label: `Policies (${model.policies.length})` },
    { id: 'expense', label: `Expense Types (${expenseCount})` },
    { id: 'forms', label: `Forms & Fields (${formCount})` },
    ...groups.slice(1).map(group => ({ id: group.id, label: `${group.label} (${group.items.length})` })),
  ];
  const items = groups.find(group => group.id === tab)?.items ?? [];
  const term = query.trim().toLowerCase();
  const matches = term ? run.objects.filter(item => [item.name, ...Object.values(item.sourceIds)].some(value => value.toLowerCase().includes(term))).slice(0, 30) : [];

  // A selection from search or the inspector opens its containing rows.
  useEffect(() => {
    if (!selected || selected.type === 'expenseGroup') return;
    if (selected.type === 'form') { showForm(selected); return; }
    const category = groups.find(group => group.items.some(item => item.key === selectedKey))?.id;
    setTab(category ?? 'policies');
    setOpen(previous => {
      const next = new Set(previous);
      if (selected.type === 'policy' || selected.type === 'list') next.add(selected.key);
      for (const rows of model.assignments.values()) {
        for (const row of rows) {
          if (row.expenseType?.key === selected.key) next.add(row.policy.key);
          if (row.form && (row.form.key === selected.key || model.fields(row.form.key).some(field => field.key === selected.key))) {
            next.add(row.policy.key);
            next.add(rowId(row));
          }
        }
      }
      return next;
    });
  }, [selectedKey, run.id]);

  useEffect(() => {
    const el = scroll.current;
    const active = el?.querySelector<HTMLElement>('[aria-current="true"], [aria-pressed="true"]');
    if (!active || !el) return;
    const bounds = el.getBoundingClientRect();
    const row = active.getBoundingClientRect();
    if (row.top < bounds.top + 36 || row.bottom > bounds.bottom) el.scrollTop += row.top - bounds.top - 40;
  }, [selectedKey, tab, open]);

  const select = (key: string, policyKey?: string) => {
    setQuery('');
    const item = model.objects.get(key);
    if (item?.type === 'form') showForm(item);
    else if (item?.type === 'expenseType' && !item.definition.isCategory) {
      setSelection({ key, policyKey });
      setTab('expense');
    } else onSelect(key);
  };
  const toggle = (key: string, objectKey: string) => {
    const next = new Set(open);
    if (next.has(key)) next.delete(key);
    else {
      next.add(key);
      // Selecting here is what feeds the detail pane. The effect below reacts to
      // a selection made *outside* this view (search, the inspector) and opens
      // the containing rows; it is not needed for a click that already knows
      // which row it is opening, so no suppression flag is set — doing that also
      // skipped the tab switch and left the detail pane on the previous object.
      select(objectKey);
    }
    setOpen(next);
  };
  if (!model.root) return <p>No group loaded.</p>;
  const expandable = tab === 'policies' || tab === 'lists';
  const categoryList = <section className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border bg-card">
    <div className="shrink-0 px-3 pt-3">
      <div className="flex flex-wrap items-center gap-2 pb-2">
        <button className="text-left text-sm font-semibold hover:underline" onClick={() => select(model.root!.key)}>{model.root.name}</button>
        <div className="relative min-w-[12rem] flex-1" onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) setQuery('');
        }}>
          <Input type="search" className="h-8 text-xs" placeholder="Find name, code or ID" aria-label="Find configuration object" value={query}
            onChange={event => setQuery(event.target.value)} onKeyDown={event => {
              if (event.key === 'Escape') setQuery('');
              if (event.key === 'Enter' && matches[0]) select(matches[0].key);
            }}/>
          {term && <div className="absolute inset-x-0 top-full z-20 max-h-60 overflow-auto rounded-md border bg-card shadow-lg">
            {matches.map(item => <button type="button" key={item.key} className="block w-full break-words px-3 py-2 text-left text-xs hover:bg-accent" onMouseDown={event => event.preventDefault()} onClick={() => select(item.key)}>
              {item.name} <span className="text-muted-foreground">· {item.type} · {sourceId(item)}</span>
            </button>)}
            {!matches.length && <p className="p-3 text-xs text-muted-foreground">No matching objects</p>}
          </div>}
        </div>
        {expandable && <Button variant="ghost" size="sm" onClick={() => setOpen(new Set())}>Collapse all</Button>}
      </div>
    </div>
    <div ref={scroll} tabIndex={0} aria-label="Relationship results" className="min-h-0 flex-1 overflow-auto">
      <table className={table + (tab === "policies" ? " min-w-[36rem]" : "")} aria-label={groups.find(group => group.id === tab)?.label}>
        <thead className="sticky top-0 z-10 bg-card"><tr className={heading}>
          <th>{groups.find(group => group.id === tab)?.label}</th>
          {tab === 'policies' && <><th>Expense Types</th><th>Header Forms</th><th>Entry Forms</th></>}
          {tab === 'lists' && <th>References</th>}
          {tab === 'payment' && <th>Default</th>}
          <th>Status</th>
        </tr></thead>
        <tbody className="divide-y">{items.map(item => {
          const rows = model.assignments.get(item.key) ?? [];
          const counts = policyCounts(rows);
          const expanded = open.has(item.key);
          return <Fragment key={item.key}>
            <tr className={rowClass(item.key === selectedKey)} aria-current={item.key === selectedKey}>
              <td className={cell}>{expandable ? <Disclosure item={item} open={expanded} toggle={() => toggle(item.key, item.key)}/> :
                <button className={link} aria-label={item.name} onClick={() => select(item.key)}><Name item={item}/></button>}</td>
              {tab === 'policies' && <>
                <td className={cell}>{counts.expenseTypes}</td>
                <td className={cell}>{counts.headerForms}</td>
                <td className={cell}>{counts.entryForms}</td>
              </>}
              {tab === 'lists' && <td className={cell}>{model.usage.get(item.key)?.length ?? 0}</td>}
              {tab === 'payment' && <td className={cell}>{(item.definition.isDefault ?? item.definition.IsDefault) ? 'Yes' : '—'}</td>}
              <td className={cell + ' text-muted-foreground'}>{item.status}</td>
            </tr>
            {expandable && expanded && <tr><td colSpan={tab === 'policies' ? 5 : 3} className="border-l-2 border-primary/40 bg-muted/25 p-3">
              {tab === 'lists' ? <ListUsage list={item} model={model} select={select}/> :
                <div className="space-y-4">{[true, false].map(header => <AssignmentTable key={String(header)} header={header}
                  rows={rows.filter(row => header === !row.expenseType)} selected={selectedKey}
                  select={select} openForm={showForm}/>)}</div>}
            </td></tr>}
          </Fragment>;
        })}</tbody>
      </table>
      {!items.length && <p className="p-4 text-sm text-muted-foreground">No records retrieved</p>}
    </div>
  </section>;
  return <section aria-label="Configuration relationships" className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
    <div className="shrink-0 overflow-x-auto whitespace-nowrap rounded-xl border bg-card px-2 [&_[role=tablist]]:border-0 [&_[role=tab]]:py-3 [&_[role=tab]]:font-semibold">
      <Tabs active={tab} tabs={tabs.map(item => ({ ...item, activeClass: 'text-primary font-semibold' }))}
        onChange={id => {
          setTab(id);
          setQuery('');
          if (id === 'forms') { setOrigin('forms'); setFormKey(''); }
          if (scroll.current) scroll.current.scrollTop = 0;
        }}/>
    </div>
    <div className={tab === 'expense' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
      <ConfigurationExpenseTypes model={model} openForm={showForm} onCoverage={onCoverage} selection={selection}/>
    </div>
    {tab === 'forms' && (openForm ? <ConfigurationFormPage key={openForm.key} form={openForm}
      fields={model.fields(openForm.key)} lists={model.lists} onCoverage={onCoverage}
      backLabel={origin === 'expense' ? 'Back to expense types' : origin === 'forms' ? 'Back to forms' : 'Back to ' + tabs.find(item => item.id === origin)?.label}
      onBack={() => { setFormKey(''); setTab(origin); }}/>
      : <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b p-4">
          <h2 className="text-base font-semibold">Forms & Fields</h2>
          <Input type="search" className="h-9 max-w-60" aria-label="Search forms" placeholder="Search forms" value={formSearch} onChange={event => setFormSearch(event.target.value)}/>
          <Select aria-label="Form type" value={formKind} className="h-9 !w-auto max-w-full" onChange={event => setFormKind(event.target.value)}>
            <option value="expenseEntry">Expense Entry Forms</option>
            <option value="reportHeader">Report Header Forms</option>
          </Select>
        </div>
        <div className="min-h-0 flex-1 divide-y overflow-auto">
          {forms.map(form => <button key={form.key} className="block w-full px-4 py-3 text-left text-sm font-medium text-action hover:bg-muted" onClick={() => showForm(form)}>{form.name.startsWith('Entry form metadata · ') ? form.name.replace('Entry form metadata · ', 'Field preview · ') : formTitle(form)}</button>)}
          {!forms.length && <p className="p-4 text-sm text-muted-foreground">No forms retrieved</p>}
        </div>
      </section>)}
    {tab !== 'expense' && tab !== 'forms' && <ResizableDetailLayout label="Resize configuration details" initialListPercent={66} maxListPercent={78}
      minListWidth={460} minDetailWidth={240} list={categoryList} detail={inspector}/>}
  </section>;
}
