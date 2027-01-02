import { useRef } from 'react';
import { useQuickViewRow } from './ConfigurationQuickView';
import type { ConfigEdge, ConfigObject } from '../configurationExportTypes';
// The layout rules live in a shared, dependency-free module so the standalone
// viewer applies exactly the same ones.
import { fieldColumns, fieldDefault, fieldSequence, laidOutFields } from '../shared/fieldLayout';

export { fieldDefault, fieldSequence, laidOutFields };

/** Mirror of the server's placeholder for an object without a readable name. */
const UNNAMED_OBJECT = '<Unnamed>';

const pretty = (value: unknown) => value == null ? '—' : String(value);

export function formLabel(object: ConfigObject) {
  return object.definition.formType === 'reportHeader' ? 'Report Header Form' : 'Expense Entry Form';
}

export function formStatusLabel(object: ConfigObject, relationship?: ConfigEdge) {
  if (!Object.keys(object.sourceIds).length) return 'Not retrieved';
  if (object.status === 'unresolved' || object.status === 'partial') return 'Field data incomplete';
  if (relationship?.source === 'Entries v3' || relationship?.source === 'Reports v4') return 'Retrieved from report';
  if (relationship?.status === 'partial') return 'Field match only';
  return null;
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

export function FormFieldsTable({ fields, selectedKey, onSelect, lists, onSelectList, fill = false, compact = false, matches }: {
  compact?: boolean; matches?: (field: ConfigObject) => boolean;
  fields: ConfigObject[]; selectedKey: string; onSelect: (key: string) => void;
  lists: (key: string) => ConfigObject[];
  /** When set, a list name opens the list instead of selecting its object. */
  onSelectList?: (list: ConfigObject) => void;
  /**
   * Fill the parent instead of capping at 24rem. A dialog that gives the table
   * most of the viewport should let it use that height; the fixed cap exists for
   * the inline placements, where the table sits inside a scrolling page.
   */
  fill?: boolean;
}) {
  const layout = laidOutFields(fields);
  const rows = matches ? layout.filter(matches) : layout;
  const scroller = useRef<HTMLDivElement>(null);
  useQuickViewRow(scroller, selectedKey, 'tr:has([aria-pressed="true"])');
  const extra = compact ? 'hidden' : '';
  const unplaced = fields.filter(field => fieldSequence(field) === null).length;
  // Every field not shown is accounted for, whether it had no sequence or shared
  // one with another field.
  const merged = fields.length - layout.length - unplaced;
  if (!fields.length) return <p className="py-2 text-xs text-muted-foreground">No form fields retrieved</p>;
  return <div ref={scroller} className={(fill ? 'flex min-h-0 flex-1 flex-col ' : 'max-h-96 ') + 'overflow-auto rounded-md border bg-card'} tabIndex={0} aria-label="Form fields table scroll area">
    <table className={'w-full text-left text-xs ' + (compact ? 'min-w-[34rem]' : 'min-w-[52rem]')} aria-label="Form fields">
      <thead className="sticky top-0 z-10 bg-muted text-muted-foreground">
        <tr className="[&>th]:px-2 [&>th]:py-2">
          <th scope="col" className={extra + " text-right"}>Seq</th>
          <th scope="col">Name</th>
          <th scope="col" className={extra}>Label</th>
          <th scope="col">ID</th>
          <th scope="col">Control</th>
          <th scope="col">Type</th>
          <th scope="col" className={extra}>Default</th>
          <th scope="col" className={extra + " text-right"}>Max</th>
          <th scope="col" className="text-center">Required</th>
          <th scope="col">List Name</th>
        </tr>
      </thead>
      <tbody className="divide-y">{rows.map(field => {
        const { name, label, fieldId, control, type, defaultValue, maximumLength, required } = fieldColumns(field);
        const bindings = lists(field.key);
        return <tr key={field.key} className={selectedKey === field.key ? 'bg-primary/10 shadow-[inset_3px_0_0_hsl(var(--primary))]' : 'hover:bg-muted/30'}>
          <td className={extra + " px-2 py-2 text-right tabular-nums"}>{pretty(fieldSequence(field))}</td>
          <td className="px-2 py-2"><button type="button" aria-pressed={selectedKey === field.key} className="text-left font-medium text-action hover:underline" onClick={() => onSelect(field.key)}>{pretty(name && name !== UNNAMED_OBJECT ? name : fieldLabel(field))}</button></td>
          <td className={extra + " break-words px-2 py-2 text-muted-foreground"}>{pretty(label)}</td>
          <td className="break-all px-2 py-2 font-mono">{pretty(fieldId)}</td>
          <td className="break-words px-2 py-2 text-muted-foreground">{pretty(control)}</td>
          <td className="break-words px-2 py-2 text-muted-foreground">{pretty(type)}</td>
          <td className={extra + " break-all px-2 py-2 text-muted-foreground"}>{pretty(defaultValue)}</td>
          <td className={extra + " px-2 py-2 text-right tabular-nums text-muted-foreground"}>{pretty(maximumLength)}</td>
          <td className={'px-2 py-2 text-center ' + (required === 'Yes' ? 'font-medium' : 'text-muted-foreground')}>{required}</td>
          <td className="px-2 py-2">
            {bindings.length ? bindings.map(list => (
              <button key={list.key} type="button" className="block break-words text-left text-action hover:underline"
                title={list.sourceIds.v4} onClick={() => onSelectList ? onSelectList(list) : onSelect(list.key)}>
                {Object.values(list.sourceIds).includes(list.name) ? 'Name unavailable' : list.name}
              </button>
            )) : <span className="text-muted-foreground">{field.definition.isExternalList === true ? 'External list' : '—'}</span>}
          </td>
        </tr>;
      })}</tbody>
    </table>
    {!rows.length && <p className="p-4 text-sm text-muted-foreground">No matching fields</p>}
    {unplaced > 0 && <p className="border-t px-2 py-1.5 text-[11px] text-muted-foreground">
      {unplaced} field{unplaced === 1 ? '' : 's'} without a sequence {unplaced === 1 ? 'is' : 'are'} not shown here; {unplaced === 1 ? 'it is' : 'they are'} kept in the export.
    </p>}
    {merged > 0 && <p className="border-t px-2 py-1.5 text-[11px] text-muted-foreground">
      {merged === 1
        ? '1 field shares a sequence with another field and is shown on that row.'
        : `${merged} fields share a sequence with another field and are shown on that row.`}
    </p>}
  </div>;
}
