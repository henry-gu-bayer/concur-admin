import { useState } from 'react';
import type { ConfigObject } from '../configurationExportTypes';
import { FormFieldsTable, fieldDefault, fieldLabel, formLabel, formStatusLabel, laidOutFields } from './ConfigurationFormFields';
import { ConfigurationQuickView } from './ConfigurationQuickView';
import { formTitle } from './ConfigurationExpenseTypes';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Input } from './ui/Input';

export function ConfigurationFormPage({ form, fields, lists, onBack, onCoverage, backLabel }: {
  form: ConfigObject;
  fields: ConfigObject[];
  lists: (key: string) => ConfigObject[];
  onBack: () => void;
  onCoverage: (key: string) => void;
  backLabel: string;
}) {
  const [selected, setSelected] = useState('');
  const [shownList, setShownList] = useState<ConfigObject | null>(null);
  const [query, setQuery] = useState('');
  const term = query.trim().toLowerCase();
  const matches = (field: ConfigObject) => [fieldLabel(field), field.sourceIds.fieldId ?? '', ...lists(field.key).map(list => list.name)]
    .some(value => value.toLowerCase().includes(term));
  const rows = laidOutFields(fields).filter(matches);
  const index = rows.findIndex(field => field.key === selected);
  const field = rows[index];

  return <section className="flex min-h-0 flex-1 flex-col gap-3" aria-label={formLabel(form) + ' details'}>
    <div className="flex shrink-0 flex-wrap items-center gap-2">
      <Button variant="ghost" size="sm" onClick={onBack}>{backLabel}</Button>
      <h2 className="min-w-0 flex-1 break-words text-base font-semibold max-sm:order-last max-sm:basis-full">{formTitle(form)}</h2>
      <Button variant="outline" size="sm" onClick={() => onCoverage(form.key)}>Coverage</Button>
    </div>
    {shownList && <section className="min-h-0 flex-1 overflow-auto rounded-xl border bg-card p-5" aria-label={'List · ' + shownList.name}>
      <Button variant="ghost" size="sm" onClick={() => setShownList(null)}>Back to form</Button>
      <h2 className="mb-3 text-lg font-semibold">{shownList.name}</h2>
      <ListDefinition list={shownList}/>
    </section>}
    <div className={shownList ? 'hidden' : 'flex min-h-0 flex-1 flex-col'}>
      <ConfigurationQuickView label="Field" index={index} count={rows.length} onMove={next => setSelected(rows[next].key)}
        onClose={() => setSelected('')} resizeLabel="Resize the form layout and field detail"
        list={<div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden rounded-xl border bg-card p-4">
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
            {formTitle(form) !== formLabel(form) && <span className="text-sm font-semibold">{formLabel(form)}</span>}
            <Input type="search" aria-label="Search fields" placeholder="Search fields" className="h-9 max-w-64" value={query}
              onChange={event => { setQuery(event.target.value); setSelected(''); }}/>
          </div>
          <FormSummary form={form} status={formStatusLabel(form)}/>
          <FormFieldsTable fields={fields} selectedKey={selected} onSelect={setSelected} lists={lists}
            onSelectList={setShownList} fill compact={!!field} matches={matches}/>
        </div>}
        detail={field && <FieldDetail field={field} lists={lists(field.key)} openList={setShownList}/>}
      />
    </div>
  </section>;
}

function FormSummary({ form, status }: { form: ConfigObject; status: string | null }) {
  return <div className="space-y-2 text-xs">
    <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
      {status && <span>{status}</span>}
      <span className="break-all font-mono">{Object.entries(form.sourceIds).map(([version, id]) => version + ' ID ' + id).join(' · ') || 'No source ID'}</span>
    </div>
    <Metadata definition={form.definition} label="Form metadata"/>
  </div>;
}

/** One field's identifiers, its layout columns, and the raw source record. */
function FieldDetail({ field, lists, openList }: { field: ConfigObject; lists: ConfigObject[]; openList: (list: ConfigObject) => void }) {
  const data = field.definition;
  const rows: [string, unknown][] = [
    ['Name', data.fieldName],
    ['Label', data.Label ?? data.label],
    ['Field ID', field.sourceIds.fieldId],
    ['Control type', data.controlType ?? data.ControlType],
    ['Data type', data.dataType ?? data.DataType],
    ['Default value', fieldDefault(field)],
    ['Max length', data.maximumLength],
    ['Required', data.isRequired ?? data.required],
    ['Sequence', data.fieldSequence ?? data.Sequence ?? data.sequence],
    ['List level', data.listLevel],
    ['External list', data.isExternalList],
  ];
  return <div className="space-y-4 p-5 text-sm" aria-label="Selected field detail">
    <div className="flex flex-wrap items-center gap-2">
      <h4 className="text-lg font-semibold">{fieldLabel(field)}</h4>
      <Badge tone={field.status === 'resolved' ? 'success' : field.status === 'legacy' ? 'muted' : 'warning'}>{field.status}</Badge>
    </div>
    <dl className="space-y-3 rounded-lg border p-4 text-sm">
      {rows.filter(([, value]) => value !== undefined && value !== null && value !== '').map(([key, value]) => <div key={key} className="flex gap-2">
        <dt className="w-1/3 shrink-0 text-muted-foreground">{key}</dt>
        <dd className="min-w-0 break-words font-medium">{typeof value === 'object' ? JSON.stringify(value) : String(value)}</dd>
      </div>)}
    </dl>
    {lists.length > 0 && <section className="rounded-lg border p-4">
      <h3 className="mb-2 font-semibold">List binding</h3>
      {lists.map(list => <button className="block text-left font-medium text-action hover:underline" key={list.key} onClick={() => openList(list)}>{list.name}</button>)}
    </section>}
    <Metadata definition={data} label="Field metadata"/>
  </div>;
}

/** A list's own definition, shown in place of the form layout. */
function ListDefinition({ list }: { list: ConfigObject }) {
  return <div className="space-y-3 text-xs">
    <p className="break-all font-mono text-muted-foreground">{Object.values(list.sourceIds).join(' · ') || 'No source ID'}</p>
    <Metadata definition={list.definition} label="List metadata"/>
  </div>;
}

/** Collapsible raw record, so a reader can check the source without leaving. */
function Metadata({ definition, label }: { definition: Record<string, unknown>; label: string }) {
  const entries = Object.entries(definition).filter(([, value]) => value !== undefined && value !== null && value !== '');
  if (!entries.length) return <p className="text-muted-foreground">{label}: nothing recorded for this object.</p>;
  return <details className="rounded border bg-card">
    <summary className="cursor-pointer px-2 py-1.5 text-[11px] font-medium text-muted-foreground">{label} ({entries.length})</summary>
    <dl className="divide-y border-t">{entries.map(([key, value]) => <div key={key} className="grid grid-cols-[minmax(9rem,30%)_1fr] gap-3 px-2 py-1">
      <dt className="break-all text-muted-foreground">{key}</dt>
      <dd className="min-w-0 break-words font-mono text-[11px]">{typeof value === 'object' ? JSON.stringify(value) : String(value)}</dd>
    </div>)}</dl>
  </details>;
}
