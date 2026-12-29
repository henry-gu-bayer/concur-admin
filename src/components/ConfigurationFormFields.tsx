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

/** The sequence a field is laid out at, from either source version. */
export function fieldSequence(field: ConfigObject): number | null {
  const value = field.definition.fieldSequence ?? field.definition.Sequence ?? field.definition.sequence;
  if (value == null || value === '') return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

/**
 * Fields that appear on the form, ordered as the form lays them out.
 *
 * A field without a sequence is not placed on the form: Concur's tax-reclaim
 * fields (`taxRateTypeName1`, `taxCode1`, …) carry no sequence because the form
 * never renders them. They stay in the export so nothing is lost, but listing
 * them among the visible fields would misrepresent the form's layout.
 */
export function laidOutFields(fields: ConfigObject[]): ConfigObject[] {
  return fields
    .filter(field => fieldSequence(field) !== null)
    .sort((a, b) => (fieldSequence(a)! - fieldSequence(b)!) || a.name.localeCompare(b.name));
}

/** A value that only the v4 definition provides; v1.1 has no equivalent. */
const v4Only = (field: ConfigObject, key: string) => field.definition[key];

export function FormFieldsTable({ fields, selectedKey, onSelect, lists, onSelectList }: {
  fields: ConfigObject[]; selectedKey: string; onSelect: (key: string) => void;
  lists: (key: string) => ConfigObject[];
  /** When set, a list name opens the list instead of selecting its object. */
  onSelectList?: (list: ConfigObject) => void;
}) {
  const rows = laidOutFields(fields);
  const hidden = fields.length - rows.length;
  if (!fields.length) return <p className="py-2 text-xs text-muted-foreground">No form fields retrieved</p>;
  return <div className="max-h-96 overflow-auto rounded-md border bg-card" tabIndex={0} aria-label="Form fields table scroll area">
    <table className="w-full min-w-[52rem] text-left text-xs" aria-label="Form fields">
      <thead className="sticky top-0 z-10 bg-muted text-muted-foreground">
        <tr className="[&>th]:px-2 [&>th]:py-2">
          <th scope="col" className="text-right">Seq</th>
          <th scope="col">Name</th>
          <th scope="col">Label</th>
          <th scope="col">ID</th>
          <th scope="col">Control</th>
          <th scope="col">Type</th>
          <th scope="col">Default</th>
          <th scope="col" className="text-right">Max</th>
          <th scope="col" className="text-center">Required</th>
          <th scope="col">List Name</th>
        </tr>
      </thead>
      <tbody className="divide-y">{rows.map(field => {
        const data = field.definition;
        const fieldId = field.sourceIds.fieldId ?? data.fieldId ?? data.Id ?? data.id;
        // Name is the v4 display name; Label is the v1.1 field label. A field
        // that only v1.1 knows has no v4 name, so its label stands in — that is
        // the only readable name it has.
        const name = v4Only(field, 'fieldName') ?? data.Label ?? data.label;
        const label = data.Label ?? data.label;
        const required = requiredLabel(v4Only(field, 'isRequired'));
        const bindings = lists(field.key);
        return <tr key={field.key} className={selectedKey === field.key ? 'bg-primary/10' : 'hover:bg-muted/30'}>
          <td className="px-2 py-2 text-right tabular-nums">{pretty(fieldSequence(field))}</td>
          <td className="px-2 py-2"><button type="button" aria-pressed={selectedKey === field.key} className="text-left font-medium text-action hover:underline" onClick={() => onSelect(field.key)}>{pretty(name)}</button></td>
          <td className="break-words px-2 py-2 text-muted-foreground">{pretty(label)}</td>
          <td className="break-all px-2 py-2 font-mono">{pretty(fieldId)}</td>
          <td className="break-words px-2 py-2 text-muted-foreground">{pretty(v4Only(field, 'controlType'))}</td>
          <td className="break-words px-2 py-2 text-muted-foreground">{pretty(v4Only(field, 'dataType'))}</td>
          <td className="break-all px-2 py-2 text-muted-foreground">{pretty(v4Only(field, 'defaultValue'))}</td>
          <td className="px-2 py-2 text-right tabular-nums text-muted-foreground">{pretty(v4Only(field, 'maximumLength'))}</td>
          <td className={'px-2 py-2 text-center ' + (required === 'Yes' ? 'font-medium' : 'text-muted-foreground')}>{required}</td>
          <td className="px-2 py-2">
            {bindings.length ? bindings.map(list => (
              <button key={list.key} type="button" className="block break-words text-left text-action hover:underline"
                title={list.sourceIds.v4} onClick={() => onSelectList ? onSelectList(list) : onSelect(list.key)}>
                {Object.values(list.sourceIds).includes(list.name) ? 'Name unavailable' : list.name}
              </button>
            )) : <span className="text-muted-foreground">{data.isExternalList === true ? 'External list' : '—'}</span>}
          </td>
        </tr>;
      })}</tbody>
    </table>
    {hidden > 0 && <p className="border-t px-2 py-1.5 text-[11px] text-muted-foreground">
      {hidden} field{hidden === 1 ? '' : 's'} without a sequence {hidden === 1 ? 'is' : 'are'} not shown here; {hidden === 1 ? 'it is' : 'they are'} kept in the export.
    </p>}
  </div>;
}
