import { useEffect, useState } from 'react';
import type { ConfigObject } from '../configurationExportTypes';
import { FormFieldsTable, formLabel, formStatusLabel } from './ConfigurationFormFields';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Modal } from './ui/Modal';

/**
 * One form's field layout, in a dialog, with the list a field binds reachable
 * from the same surface.
 *
 * A form can lay out dozens of fields (37 in the AT Miscellaneous Travel
 * Expense form), so expanding it inside the expense-type table pushed every
 * later row off-screen and left the field columns too narrow to read. A dialog
 * gives the table its full width and keeps the expense-type list scannable.
 *
 * Clicking a list replaces the dialog body instead of stacking a second dialog:
 * a modal must not open another modal. The form stays in the header so Back
 * returns to the layout the user was reading.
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
  useEffect(() => { setShownList(null); }, [form?.key]);

  if (!form) return null;
  const status = formStatusLabel(form);
  return <Modal
    open
    onClose={onClose}
    width="max-w-5xl"
    title={shownList ? `List · ${shownList.name}` : formLabel(form)}
    description={shownList ? `Referenced by ${form.name}.` : form.name}
    footer={<Button variant="outline" onClick={shownList ? () => setShownList(null) : onClose}>{shownList ? 'Back to form' : 'Close'}</Button>}
  >
    {shownList
      ? <ListDefinition list={shownList}/>
      : <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Badge tone={form.status === 'resolved' ? 'success' : 'warning'}>{form.status}</Badge>
          {status && <span>{status}</span>}
          <span className="break-all font-mono">{Object.values(form.sourceIds).join(' · ') || 'No source ID'}</span>
        </div>
        <FormFieldsTable
          fields={fields}
          selectedKey=""
          onSelect={() => undefined}
          lists={lists}
          onSelectList={setShownList}
        />
      </div>}
  </Modal>;
}

/** A list's own definition, shown in place of the form layout. */
function ListDefinition({ list }: { list: ConfigObject }) {
  const entries = Object.entries(list.definition).filter(([, value]) => value !== undefined && value !== null && value !== '');
  return <div className="space-y-3 text-xs">
    <p className="break-all font-mono text-muted-foreground">{Object.values(list.sourceIds).join(' · ') || 'No source ID'}</p>
    {entries.length
      ? <dl className="divide-y rounded-md border">{entries.map(([key, value]) => <div key={key} className="grid grid-cols-[minmax(9rem,32%)_1fr] gap-3 px-3 py-2">
        <dt className="break-all text-muted-foreground">{key}</dt>
        <dd className="min-w-0 break-words font-medium">{typeof value === 'object' ? JSON.stringify(value) : String(value)}</dd>
      </div>)}</dl>
      : <p className="text-muted-foreground">The list was referenced but its definition was not retrieved in this run.</p>}
  </div>;
}
