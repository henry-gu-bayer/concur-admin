import type { ConfigObject } from '../configurationExportTypes';

/**
 * Field layout rules shared by the in-app workspace and the standalone viewer.
 *
 * Both read the same exported package, so the rules for which fields appear and
 * how they are ordered have to be one implementation: a viewer that showed a
 * different layout than the app would quietly disagree with the thing it is
 * meant to explain. This module is dependency-free on purpose — the viewer is
 * bundled into a single HTML file and cannot import the React tree.
 */

export interface FieldLike {
  name: string;
  definition: Record<string, unknown>;
  /** The APIs a field's definition came from; `v4` marks the richer source. */
  observations: Array<{ source: string }>;
}

/** The sequence a field is laid out at, from either source version. */
export function fieldSequence(field: FieldLike): number | null {
  const value = field.definition.fieldSequence ?? field.definition.Sequence ?? field.definition.sequence;
  if (value == null || value === '') return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

/**
 * The value a field defaults to, as a person reads it.
 *
 * v4 returns `defaultValue` as an object — `{ code, value, listItemId, isValid }`
 * — not a scalar. `isValid: false` means the stored default cannot be applied,
 * so there is no default to show. All 58 such fields in the US production
 * snapshot are `isValid: true`, but the flag is the contract, not the shape.
 */
export function fieldDefault(field: FieldLike): string | null {
  const raw = field.definition.defaultValue;
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) return String(raw);
  const entry = raw as Record<string, unknown>;
  if (entry.isValid === false) return null;
  const value = entry.value ?? entry.code;
  return value === undefined || value === null || value === '' ? null : String(value);
}

function requiredLabel(value: unknown) {
  if (value === true || value === 'Y' || value === 'true') return 'Yes';
  if (value === false || value === 'N' || value === 'false') return 'No';
  return '—';
}

export function fieldColumns(field: ConfigObject) {
  const data = field.definition;
  const label = data.Label ?? data.label;
  return {
    name: data.fieldName ?? label ?? field.name,
    label,
    fieldId: field.sourceIds.fieldId ?? data.fieldId ?? data.Id ?? data.id,
    control: data.controlType ?? data.ControlType,
    type: data.dataType ?? data.DataType,
    defaultValue: fieldDefault(field),
    maximumLength: data.maximumLength,
    required: requiredLabel(data.isRequired ?? data.required ?? data.Required),
  };
}

/**
 * Fields that appear on the form, ordered as the form lays them out.
 *
 * A field without a sequence is not placed on the form: Concur's tax-reclaim
 * fields (`taxRateTypeName1`, `taxCode1`, …) carry no sequence because the form
 * never renders them. They stay in the export so nothing is lost, but listing
 * them among the visible fields would misrepresent the form's layout.
 *
 * Two fields can share a sequence, and one row per position is what the form
 * shows:
 *
 * - A built-in field reached through both APIs. v1.1 and v4 name the same field
 *   differently (`Description` vs `BusinessPurpose`, `PatKey` vs `PaymentType`),
 *   so the pair is one field, not two. The v4 row wins because it carries the
 *   control type, data type and list binding; the v1.1 label is merged in.
 * - Two genuinely different v4 fields at one position (`VatTaxTotal` and
 *   `taxTransactionAmount1` both sit at 17 in the AT forms). That is a defect in
 *   the source data; the first by name is kept so the row count matches the
 *   form.
 */
export function laidOutFields<T extends FieldLike>(fields: T[]): T[] {
  const placed = fields
    .map(field => ({ field, sequence: fieldSequence(field) }))
    .filter((entry): entry is { field: T; sequence: number } => entry.sequence !== null);

  const hasV4 = (field: T) => field.observations.some(item => item.source.includes('v4'));
  const bySequence = new Map<number, T[]>();
  for (const { field, sequence } of placed) {
    const bucket = bySequence.get(sequence) ?? [];
    bucket.push(field);
    bySequence.set(sequence, bucket);
  }

  return [...bySequence.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, bucket]) => {
      if (bucket.length === 1) return bucket[0];
      // Prefer the v4 row; fall back to the first by name for v4/v4 collisions.
      const chosen = bucket.find(hasV4) ?? [...bucket].sort((a, b) => a.name.localeCompare(b.name))[0];
      // Carry the v1.1 label onto the surviving row when it has none of its own,
      // so the merged field keeps the name the older API knew it by.
      const legacyLabel = bucket
        .filter(field => field !== chosen && !hasV4(field))
        .map(field => field.definition.Label ?? field.definition.label)
        .find(Boolean);
      if (!legacyLabel || chosen.definition.Label) return chosen;
      return { ...chosen, definition: { ...chosen.definition, Label: legacyLabel } };
    });
}
