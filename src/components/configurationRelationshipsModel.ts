import type { ConfigEdge, ConfigExportView, ConfigObject } from '../configurationExportTypes';

export interface Assignment {
  policy: ConfigObject;
  expenseType?: ConfigObject;
  form?: ConfigObject;
  edge?: ConfigEdge;
}

export function policyCounts(rows: Assignment[]) {
  return {
    expenseTypes: new Set(rows.filter(row => row.expenseType && !row.expenseType.definition.isCategory).map(row => row.expenseType?.key)).size,
    headerForms: rows.filter(row => !row.expenseType).length,
    entryForms: new Set(rows.filter(row => row.expenseType && row.form).map(row => row.form?.key)).size,
  };
}

export function statusFor({ form, edge }: Assignment) {
  if (!form || !Object.keys(form.sourceIds).length) return 'Not retrieved';
  if (edge?.source === 'Entries v3' || edge?.source === 'Reports v4') return 'Used';
  if (edge?.source?.includes('override') || edge?.status === 'partial') return 'Field match only';
  return 'Not retrieved';
}

export function relationshipsOf(run: Pick<ConfigExportView, 'objects' | 'relationships'>) {
  const objects = new Map(run.objects.map(item => [item.key, item]));
  const root = run.objects.find(item => item.type === 'expenseGroup');
  const outgoing = new Map<string, ConfigEdge[]>();
  for (const edge of run.relationships) {
    if (!objects.has(edge.to)) continue;
    const items = outgoing.get(edge.from) ?? [];
    items.push(edge);
    outgoing.set(edge.from, items);
  }
  const edges = (key: string, type: string) => (outgoing.get(key) ?? []).filter(edge => edge.type === type);
  const children = (key: string, type: string) => edges(key, type).map(edge => objects.get(edge.to)!);
  const sorted = (items: ConfigObject[]) => items.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
  const groupItems = (type: string) => sorted(children(root?.key ?? '', type));
  const policies = groupItems('groupPolicy');
  const payments = groupItems('groupPaymentType');
  const attendees = groupItems('groupAttendeeType');
  const fields = (key: string) => children(key, 'formField');
  const lists = (key: string) => [...new Set(children(key, 'fieldList'))];
  const assignments = new Map<string, Assignment[]>();
  const usage = new Map<string, { assignment: Assignment; field: ConfigObject }[]>();
  for (const policy of policies) {
    const rows: Assignment[] = [];
    for (const edge of edges(policy.key, 'policyReportForm')) rows.push({ policy, form: objects.get(edge.to), edge });
    for (const expenseType of sorted(children(policy.key, 'policyExpenseType'))) {
      const entries = edges(expenseType.key, 'expenseTypeEntryForm').filter(edge => !edge.policyKey || edge.policyKey === policy.key);
      if (!entries.length) rows.push({ policy, expenseType });
      for (const edge of entries) rows.push({ policy, expenseType, form: objects.get(edge.to), edge });
    }
    assignments.set(policy.key, rows);
    for (const assignment of rows) {
      if (!assignment.form) continue;
      for (const field of fields(assignment.form.key)) {
        for (const list of lists(field.key)) {
          const references = usage.get(list.key) ?? [];
          references.push({ assignment, field });
          usage.set(list.key, references);
        }
      }
    }
  }
  return { root, objects, policies, payments, attendees, fields, lists, assignments, usage,
    allLists: sorted(run.objects.filter(item => item.type === 'list')) };
}
