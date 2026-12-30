import { useEffect, useState } from 'react';
import type { ConfigObject } from '../configurationExportTypes';
import { FormFieldsTable, fieldDefault, formLabel, formStatusLabel } from './ConfigurationFormFields';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Modal } from './ui/Modal';
import { ResizableDetailLayout } from './ui/Resizable';

/**
 * One form's definition, its field layout, and the detail of a selected field.
 *
 * A form can lay out dozens of fields (37 in the AT Miscellaneous Travel
 * Expense form), so expanding it inside the expense-type table pushed every
 * later row off-screen and left the field columns too narrow to read. A dialog
 * gives the table its full width and keeps the expense-type list scannable.
 *
 * Selecting a field shows its detail inside this dialog rather than opening a
 * second one, and clicking a list a field binds swaps the body for the list
 * definition with a way back. A modal must not open another modal.
 */
export function FormFieldsModal({ form, fields, lists, onClose }: {
  form: ConfigObject | null;
  /** The form's field objects, already resolved by the caller. */
  fields: ConfigObject[];
  /** Resolve a field's list bindings by object key. */
  lists: (key: string) => ConfigObject[];
  onClose: () => void;
}) {
  const [shownList, setShownList] = useState<ConfigObject | null>(null);
  const [shownField, setShownField] = useState<ConfigObject | null>(null);
  useEffect(() => { setShownList(null); setShownField(null); }, [form?.key]);

  if (!form) return null;
  const status = formStatusLabel(form);
  const back = () => { if (shownList) setShownList(null); else if (shownField) setShownField(null); };
  const canGoBack = Boolean(shownList);
  const title = shownList ? `List · ${shownList.name}` : formLabel(form);
  const description = shownList ? `Referenced by ${form.name}.` : form.name;

  return <Modal
    open
    onClose={onClose}
    width="w-[92vw] max-w-[1600px]"
    height="h-[88vh]"
    title={title}
    description={description}
    bodyClassName="px-0 py-0"
    footer={<div className="flex w-full items-center justify-end gap-2">
      {canGoBack && <Button variant="ghost" onClick={back}>Back to form</Button>}
      <Button variant="outline" onClick={onClose}>Close</Button>
    </div>}
  >
    {shownList
      ? <div className="h-full overflow-auto px-6 py-5"><ListDefinition list={shownList}/></div>
      : <div className="flex h-full min-h-0 flex-col gap-3 px-6 py-5">
        <FormSummary form={form} status={status}/>
        {/* The layout and the selected field scroll independently, so reading a
            field's detail never moves the row the reader came from. The dialog
            takes most of the viewport because a form can lay out dozens of
            rows and every extra row of height is one more row visible. */}
        <ResizableDetailLayout
          label="Resize the form layout and field detail"
          initialListPercent={62}
          minListPercent={35}
          maxListPercent={80}
          minListWidth={360}
          minDetailWidth={260}
          resizeTitle="Drag to resize the field list and detail panes. Double-click to reset."
          list={<div className="flex min-h-0 min-w-0 flex-col">
            <FormFieldsTable
              fields={fields}
              selectedKey={shownField?.key ?? ''}
              onSelect={(key) => setShownField(fields.find(field => field.key === key) ?? null)}
              lists={lists}
              onSelectList={setShownList}
              fill
            />
          </div>}
          detail={<div className="min-h-0 min-w-0 overflow-auto">
            {shownField
              ? <FieldDetail field={shownField} lists={lists(shownField.key)}/>
              : <p className="rounded-md border border-dashed bg-card p-4 text-xs text-muted-foreground">Select a field to see its detail.</p>}
          </div>}
        />
      </div>}
  </Modal>;
}

/** The form's own identifiers and status, above its layout. */
function FormSummary({ form, status }: { form: ConfigObject; status: string | null }) {
  return <div className="space-y-2 text-xs">
    <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
      <Badge tone={form.status === 'resolved' ? 'success' : 'warning'}>{form.status}</Badge>
      {status && <span>{status}</span>}
      <span className="break-all font-mono">{Object.values(form.sourceIds).join(' · ') || 'No source ID'}</span>
    </div>
    <Metadata definition={form.definition} label="Form metadata"/>
  </div>;
}

/** One field's identifiers, its layout columns, and the raw source record. */
function FieldDetail({ field, lists }: { field: ConfigObject; lists: ConfigObject[] }) {
  const data = field.definition;
  const rows: [string, unknown][] = [
    ['Name', data.fieldName],
    ['Label', data.Label ?? data.label],
    ['Field ID', field.sourceIds.fieldId],
    ['Control type', data.controlType],
    ['Data type', data.dataType],
    ['Default value', fieldDefault(field)],
    ['Max length', data.maximumLength],
    ['Required', data.isRequired],
    ['Sequence', data.fieldSequence ?? data.Sequence],
    ['List level', data.listLevel],
    ['External list', data.isExternalList],
  ];
  return <div className="space-y-2 rounded-md border bg-muted/20 p-3 text-xs" aria-label="Selected field detail">
    <div className="flex flex-wrap items-center gap-2">
      <h4 className="text-xs font-semibold">{field.name}</h4>
      <Badge tone={field.status === 'resolved' ? 'success' : field.status === 'legacy' ? 'muted' : 'warning'}>{field.status}</Badge>
    </div>
    <dl className="grid gap-1 sm:grid-cols-2">
      {rows.filter(([, value]) => value !== undefined && value !== null && value !== '').map(([key, value]) => <div key={key} className="flex gap-2">
        <dt className="w-28 shrink-0 text-muted-foreground">{key}</dt>
        <dd className="min-w-0 break-words font-medium">{typeof value === 'object' ? JSON.stringify(value) : String(value)}</dd>
      </div>)}
    </dl>
    {lists.length > 0 && <p className="text-muted-foreground">Bound to {lists.map(list => list.name).join(', ')}.</p>}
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
