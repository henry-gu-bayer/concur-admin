import type { ConfigObject } from '../src/configurationExportTypes';
import { fieldColumns } from '../src/shared/fieldLayout';

const hidden = /(?:ids?|keys?|uri|url|href|link|refs?|reference|signature|hash|mapping|token|path|identifiers?)$/i;
const businessProperty = /(?:code|label|spendCategoryName|parentName|fieldName)$/i;
const internal = /^(?:sourceIds|observations|evidence|raw|metadata|identityStatus|error|errors|ExpenseTypes|attendeeTypeAdminForm|source|references|links|fieldSignature)$/i;
const opaque = /[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}|[a-f0-9]{32}|[\w+/=-]+\$[\w+/=$-]+|https?:\/\/|^\/api\/|^(?:expenseGroup|formField|form|policy|expenseType|paymentType|attendeeType|listItem|list):/i;
// Long labels can be a single word. Only treat a long token as an ID when it
// also has the mixed letters and digits of an encoded identifier.
const encodedId = /(?=[a-z0-9_+/=-]{28,})(?=[a-z0-9_+/=-]*\d)[a-z0-9_+/=-]+/i;

// IDs are also used as fallback names. Keep the original objects for navigation
// and only project display values at the point where they enter the DOM.
export class Properties {
  private readonly identifiers = new Set<string>();

  constructor(objects: ConfigObject[]) {
    for (const object of objects) {
      this.identifiers.add(object.key.toLowerCase());
      for (const [key, value] of Object.entries(object.sourceIds ?? {})) {
        if (key !== 'v3Code' && key !== 'code') this.identifiers.add(String(value).toLowerCase());
      }
    }
  }

  text(value: unknown, fallback = '—', knownProperty = false): string {
    if (value == null || typeof value === 'object') return fallback;
    if (typeof value === 'boolean') return value ? 'Yes' : 'No';
    const text = String(value).trim();
    if (!text || text === '<Unnamed>' || opaque.test(text) || encodedId.test(text) ||
        (!knownProperty && this.identifiers.has(text.toLowerCase()))) return fallback;
    return text;
  }

  name(object: ConfigObject): string {
    const data = object.definition;
    if (object.type === 'formField') {
      const { name, label } = fieldColumns(object);
      return this.text(data.fieldName ?? label, this.text(name, 'Unnamed field'), true);
    }
    if (object.type === 'form') {
      return this.text(object.name.replace(/^Entry form metadata · /, 'Field preview · '),
        data.formType === 'reportHeader' ? 'Report Header Form' : 'Expense Entry Form');
    }
    return this.text(object.name, this.text(data.name ?? data.Name ?? data.value, 'Unnamed'), object.type === 'expenseType' || object.type === 'paymentType');
  }

  code(object: ConfigObject): string {
    const data = object.definition;
    const code = data.Code ?? data.code ?? data.shortCode ?? data.expenseTypeCode ?? data.attendeeTypeCode
      ?? object.sourceIds?.v3Code ?? object.sourceIds?.code;
    if (object.type === 'paymentType') {
      return this.text(code ?? data.paymentTypeCode ?? data.paymentTypeId ?? object.sourceIds.v4 ?? object.sourceIds.v3, '—', true);
    }
    return this.text(code, '—', true);
  }

  entries(data: Record<string, unknown>, prefix = ''): [string, string][] {
    const rows = new Map<string, [string, string]>();
    for (const [key, value] of Object.entries(data)) {
      if ((hidden.test(key) && !/^(isValid|valid)$/i.test(key)) || internal.test(key) || opaque.test(key)) continue;
      const label = key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, first => first.toUpperCase());
      const title = prefix + label;
      if (value && typeof value === 'object') {
        const nested = this.entries(value as Record<string, unknown>, title + ' · ');
        for (const row of nested) rows.set(row[0].toLowerCase(), row);
      } else {
        const display = this.text(value, '', businessProperty.test(key));
        if (display) rows.set(title.toLowerCase(), [title, display]);
      }
    }
    return [...rows.values()];
  }
}
