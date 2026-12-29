import type { ConfigObject, ConfigStatus } from '../configurationExportTypes';

/** Mirror of the server's placeholder for an object without a readable name. */
const UNNAMED_OBJECT = '<Unnamed>';

const pretty = (value: unknown) => value == null ? '—' : String(value);

export function formLabel(object: ConfigObject) {
  return object.definition.formType === 'reportHeader' ? 'Report Header Form' : 'Expense Entry Form';
}

export function formStatusLabel(object: ConfigObject, relationshipStatus?: ConfigStatus) {
  if (!Object.keys(object.sourceIds).length) return 'Form ID unverified';
  if (object.status === 'unresolved' || object.status === 'partial') return 'Field data incomplete';
  if (relationshipStatus === 'partial') return 'Assignment unverified';
  return null;
}

function requiredLabel(value: unknown) {
  if (value === true || value === 'Y' || value === 'true') return 'Yes';
  if (value === false || value === 'N' || value === 'false') return 'No';
  return '—';
}

/**
 * Label for one form field. A field that is defined but not enabled on the form
 * has no `fieldName` and no `fieldSequence`; the server marks it `<Unnamed>`
 * rather than its internal key, so show the readable field ID instead of that
 * marker. The ID column already lists it, but a row needs a name to be scannable.
 */
export function fieldLabel(field: ConfigObject) {
  const name = field.definition.fieldName ?? field.definition.label ?? field.definition.Label ?? field.name;
  if (name && name !== UNNAMED_OBJECT) return String(name);
  const id = field.sourceIds.fieldId ?? field.definition.fieldId ?? field.definition.Id ?? field.definition.id;
  return id ? `${id} (not enabled)` : 'Unnamed field';
}

export function FormFieldsTable({ fields, selectedKey, onSelect, lists }: {
  fields: ConfigObject[]; selectedKey: string; onSelect: (key: string) => void;
  lists: (key: string) => ConfigObject[];
}) {
  const sequence = (field: ConfigObject) => field.definition.fieldSequence ?? field.definition.Sequence ?? field.definition.sequence;
  const order = (field: ConfigObject) => {
    const value = sequence(field);
    return value == null || value === '' || !Number.isFinite(Number(value)) ? Infinity : Number(value);
  };
  if (!fields.length) return <p className="py-2 text-xs text-muted-foreground">No form fields retrieved</p>;
  return <div className="max-h-96 overflow-auto rounded-md border bg-card" tabIndex={0} aria-label="Form fields table scroll area">
    <table className="w-full min-w-[36rem] text-left text-xs" aria-label="Form fields">
      <thead className="sticky top-0 z-10 bg-muted text-muted-foreground">
        <tr className="[&>th]:px-2 [&>th]:py-2">
          <th scope="col" className="text-right">Seq</th>
          <th scope="col">Name / Label</th>
          <th scope="col">ID</th>
          <th scope="col">Control</th>
          <th scope="col">Type</th>
          <th scope="col" className="text-center">Required</th>
          <th scope="col">List Name</th>
        </tr>
      </thead>
      <tbody className="divide-y">{[...fields].sort((a, b) => (order(a) - order(b)) || a.name.localeCompare(b.name)).map(field => {
        const data = field.definition;
        const fieldName = field.sourceIds.fieldId ?? data.fieldId ?? data.Id ?? data.id;
        const dataType = data.dataType ?? data.DataType;
        const control = data.controlType ?? data.ControlType;
        const required = requiredLabel(data.isRequired ?? data.required ?? data.Required);
        const bindings = lists(field.key);
        return <tr key={field.key} className={selectedKey === field.key ? 'bg-primary/10' : 'hover:bg-muted/30'}>
          <td className="px-2 py-2 text-right tabular-nums">{pretty(sequence(field))}</td>
          <td className="px-2 py-2"><button type="button" aria-pressed={selectedKey === field.key} className="text-left font-medium text-action hover:underline" onClick={() => onSelect(field.key)}>{fieldLabel(field)}</button></td>
          <td className="break-all px-2 py-2 font-mono">{pretty(fieldName)}</td>
          <td className="break-words px-2 py-2 text-muted-foreground">{pretty(control)}</td>
          <td className="break-words px-2 py-2 text-muted-foreground">{pretty(dataType)}</td>
          <td className={'px-2 py-2 text-center ' + (required === 'Yes' ? 'font-medium' : 'text-muted-foreground')}>{required}</td>
          <td className="px-2 py-2">
            {bindings.length ? bindings.map(list => (
              <button key={list.key} type="button" className="block break-words text-left text-action hover:underline"
                title={list.sourceIds.v4} onClick={() => onSelect(list.key)}>
                {Object.values(list.sourceIds).includes(list.name) ? 'Name unavailable' : list.name}
              </button>
            )) : <span className="text-muted-foreground">{data.isExternalList === true ? 'External list' : '—'}</span>}
          </td>
        </tr>;
      })}</tbody>
    </table>
  </div>;
}
