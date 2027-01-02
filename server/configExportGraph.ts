import type { ConfigAssignment, ConfigEdge, ConfigGap, ConfigObject, ConfigObjectType, ConfigRecord, ConfigStatus } from '../src/configurationExportTypes';
import { canonicalUuid, identity, record, records, same, sameId, sanitized, str } from './configExportSources';

export interface ConfigGraph { objects: Record<string, ConfigObject>; edges: Record<string, ConfigEdge>; assignments: Record<string, ConfigAssignment>; gaps: Record<string, ConfigGap> }
export const objectKey = (type: ConfigObjectType, ...ids: string[]): string => `${type}:${ids.map(encodeURIComponent).join(':')}`;
export const rootKey = (groupId: string): string => objectKey('expenseGroup', groupId);

/**
 * Placeholder shown when an object has no human-readable name.
 *
 * A form field that is defined but not enabled on the form comes back with a
 * null `fieldName` and a null `fieldSequence` — it has no label because it has
 * no place on the form. Falling back to the object key there leaked an internal
 * identifier into the UI (`formField:form%3AexpenseEntry%3A…`), so an unnamed
 * form field carries this marker instead and the UI shows the readable field ID.
 */
export const UNNAMED_OBJECT = '<Unnamed>';

/** Objects whose name is a label the user reads; their fallback must not be the key. */
const NAMED_BY_LABEL: ReadonlySet<ConfigObjectType> = new Set<ConfigObjectType>(['formField']);

function initialName(type: ConfigObjectType, key: string, name: string): string {
  if (name) return name;
  return NAMED_BY_LABEL.has(type) ? UNNAMED_OBJECT : key;
}

export function addObject(graph: ConfigGraph, type: ConfigObjectType, key: string, name: string, sourceIds: Record<string, string>, definition: ConfigRecord, source: string, status: ConfigStatus = 'resolved', evidence?: { reportId?: string; expenseId?: string }): ConfigObject {
  const data = record(sanitized(definition));
  const previous = graph.objects[key];
  const next: ConfigObject = previous ?? { key, type, name: initialName(type, key, name), sourceIds: {}, definition: {}, observations: [], status };
  // A later observation may supply the name this object was missing. The key and
  // the unnamed marker both mean "no real name yet"; an id already recorded as
  // the name (legacy objects) is replaced the same way.
  const placeholder = previous?.name === previous?.key || previous?.name === Object.values(previous?.sourceIds ?? {})[0];
  if (name && (!previous || previous.name === UNNAMED_OBJECT || placeholder)) next.name = name;
  Object.assign(next.sourceIds, sourceIds);
  const seen = next.observations.some(item => item.source === source && JSON.stringify(item.data) === JSON.stringify(data));
  if (!seen && previous && type === 'formField' && source.includes('v4') && previous.observations.some(item => item.source === source)) next.status = 'conflict';
  if (!seen) next.observations.push({ source, retrievedAt: new Date().toISOString(), data, ...evidence });
  // Retain source variants; the normalized definition exposes the latest returned properties.
  Object.assign(next.definition, data);
  if (status === 'conflict' || next.status === 'conflict') next.status = 'conflict';
  else if (status === 'resolved') next.status = 'resolved';
  else if (!previous || previous.status === 'unresolved') next.status = status;
  graph.objects[key] = next;
  return next;
}
export function addEdge(graph: ConfigGraph, from: string, to: string, type: string, source: string, status: ConfigStatus = 'resolved', policyKey?: string, level?: number) {
  const key = JSON.stringify([from, to, type, policyKey, level]);
  const existing = graph.edges[key];
  if (!existing || existing.status !== 'resolved') graph.edges[key] = { from, to, type, source, status, policyKey, level };
}
export function addGap(graph: ConfigGraph, key: string, stage: string, reason: string, retryable = false, objectKey?: string) {
  graph.gaps[key] = { key, stage, reason, retryable, objectKey };
}
export function assignment(graph: ConfigGraph, policyKey: string, expenseTypeKey?: string): ConfigAssignment {
  const key = JSON.stringify([policyKey, expenseTypeKey ?? 'reportHeader']);
  return graph.assignments[key] ??= { key, policyKey, expenseTypeKey, formKeys: [], observedFormKeys: [], status: 'unresolved', reason: 'No form assignment evidence yet' };
}
function bySource(graph: ConfigGraph, type: ConfigObjectType, id: string): ConfigObject | undefined {
  return Object.values(graph.objects).find(obj => obj.type === type && Object.values(obj.sourceIds).some(value => sameId(value, id)));
}
function uniqueName(graph: ConfigGraph, type: ConfigObjectType, name: string): ConfigObject | undefined {
  const found = Object.values(graph.objects).filter(obj => obj.type === type && same(obj.name, name));
  return found.length === 1 ? found[0] : undefined;
}
/** A matched v3/v4 report provides stronger policy identity evidence than a label. */
export function reconcileReportPolicy(graph: ConfigGraph, v3Id: string, v4Id: string): ConfigObject | undefined {
  const v3 = Object.values(graph.objects).find(obj => obj.type === 'policy' && same(obj.sourceIds.v3, v3Id));
  const v4 = Object.values(graph.objects).find(obj => obj.type === 'policy' && same(obj.sourceIds.v4, v4Id));
  if (!v3 || !v4) return v4 ?? v3;
  if (v3.key === v4.key) {
    if (v3.definition.versionMapping === 'candidate') {
      v3.definition.versionMapping = 'verified by matching Reports v3/v4 policy IDs';
      v3.status = 'resolved';
      delete graph.gaps[`mapping:${v3.key}`];
      v3.observations.push({ source: 'Matched Reports v3/v4 policy IDs', retrievedAt: new Date().toISOString(), data: { v3Id, v4Id } });
    }
    return v3;
  }
  if (v3.sourceIds.v4 && !same(v3.sourceIds.v4, v4Id) || v4.sourceIds.v3 && !same(v4.sourceIds.v3, v3Id)) {
    addGap(graph, `policy-conflict:${v3.key}`, 'Group configuration', 'Conflicting policy ID mapping observed', false, v3.key); return undefined;
  }
  Object.assign(v3.sourceIds, v4.sourceIds); Object.assign(v3.definition, v4.definition);
  v3.observations.push(...v4.observations, { source: 'Matched Reports v3/v4 policy IDs', retrievedAt: new Date().toISOString(), data: { v3Id, v4Id } });
  for (const [key, edge] of Object.entries(graph.edges)) {
    if (![edge.from, edge.to, edge.policyKey].includes(v4.key)) continue;
    delete graph.edges[key];
    addEdge(graph, edge.from === v4.key ? v3.key : edge.from, edge.to === v4.key ? v3.key : edge.to, edge.type, edge.source, edge.status, edge.policyKey === v4.key ? v3.key : edge.policyKey, edge.level);
  }
  for (const [key, row] of Object.entries(graph.assignments)) {
    if (row.policyKey !== v4.key) continue;
    const target = assignment(graph, v3.key, row.expenseTypeKey);
    target.formKeys = [...new Set([...target.formKeys, ...row.formKeys])];
    target.observedFormKeys = [...new Set([...(target.observedFormKeys ?? []), ...(row.observedFormKeys ?? [])])];
    target.metadataOnly = !target.observedFormKeys.length && Boolean(target.formKeys.length);
    if (target.formKeys.length) { target.status = target.formKeys.length > 1 ? 'conflict' : 'partial'; target.reason = 'Retrieved from report. Check the current assignment manually in Concur.'; }
    delete graph.assignments[key];
  }
  delete graph.gaps[`mapping:${v4.key}`];
  for (const gap of Object.values(graph.gaps)) if (gap.objectKey === v4.key) gap.objectKey = v3.key;
  delete graph.objects[v4.key];
  return v3;
}
export function policyForReport(graph: ConfigGraph, id: string): ConfigObject | undefined { return bySource(graph, 'policy', id); }
export function expenseTypeForPolicy(graph: ConfigGraph, policyKey: string, code: string): ConfigObject | undefined {
  const found = Object.values(graph.edges).filter(edge => edge.from === policyKey && edge.type === 'policyExpenseType').map(edge => graph.objects[edge.to]);
  return found.find(obj => Object.values(obj.sourceIds).some(value => same(value, code)));
}
export function addGroupCatalogue(graph: ConfigGraph, groupId: string, name: string, group: ConfigRecord, version: 'v3' | 'v4') {
  const groupKey = rootKey(groupId);
  const v3 = version === 'v3';
  const gid = identity(group, v3 ? ['ID'] : ['hierarchyNodeId']);
  const source = `Expense Configuration ${version}`;
  const { Policies, PaymentTypes, AttendeeTypes, policies, paymentTypes, attendeeTypes, ...settings } = group;
  addObject(graph, 'expenseGroup', groupKey, name, gid ? { [version]: gid } : {}, settings, source);
  for (const [type, collection, link, idKeys, nameKeys] of [
    ['paymentType', v3 ? PaymentTypes : paymentTypes, 'groupPaymentType', v3 ? ['ID'] : ['paymentTypeId'], v3 ? ['Name'] : ['paymentTypeName']],
    ['attendeeType', v3 ? AttendeeTypes : attendeeTypes, 'groupAttendeeType', v3 ? ['Code'] : ['attendeeTypeCode'], v3 ? ['Name'] : ['attendeeTypeName']],
    ['policy', v3 ? Policies : policies, 'groupPolicy', v3 ? ['ID'] : ['policyId'], v3 ? ['Name'] : ['policyName']],
  ] as [ConfigObjectType, unknown, string, string[], string[]][]) {
    if (!Array.isArray(collection)) { addGap(graph, `${version}:${link}`, 'Group configuration', `${version} did not return ${type} associations`, false, groupKey); continue; }
    for (const item of records(collection)) {
      const id = identity(item, idKeys); const label = identity(item, nameKeys);
      if (!id) { addGap(graph, `${version}:${link}:missing-id:${label}`, 'Group configuration', `Missing source ID for ${label || type}`, false, groupKey); continue; }
      // Cross-version mapping requires an equal ID/code. A matching label alone is a candidate.
      const existing = bySource(graph, type, id);
      const sameName = !v3 && !existing ? uniqueName(graph, type, label) : undefined;
      // A unique same-name counterpart within the verified group is a visible
      // candidate mapping. Keep source IDs separate, and count the candidate once.
      const candidate = sameName && sameName.sourceIds.v3 && !sameName.sourceIds.v4
        && records(collection).filter(row => same(identity(row, nameKeys), label)).length === 1 ? sameName : undefined;
      const key = existing?.key ?? candidate?.key ?? objectKey(type, version, id);
      const obj = addObject(graph, type, key, label, { [version]: id }, item, source);
      // v4 is the authority for a group-level object: it is the newer API, its
      // definition is what a recreated configuration would use, and the v3 ID is
      // only a cross-reference for someone working in the older API. A name-based
      // v3↔v4 mapping is therefore a note on a complete object, not a defect in
      // it — only a v3-only object stays partial, because nothing newer exists.
      if (candidate || obj.definition.versionMapping === 'candidate') {
        obj.definition.versionMapping = 'candidate';
        // v3 arrives first, so a candidate stays partial until v4 confirms it.
        // When the v4 catalogue lands on the same key the object is complete: the
        // mapping is still only a name match, but the definition no longer rests
        // on it, so it is a cross-reference rather than a defect.
        if (obj.sourceIds.v4) {
          obj.status = 'resolved';
          delete graph.gaps[`mapping:${key}`];
        } else {
          obj.status = 'partial';
          addGap(graph, `mapping:${key}`, 'Group configuration', `Cross-version ID mapping for ${label} is a unique name match in the verified group; confirmation is pending`, false, key);
        }
      } else if (sameName) addGap(graph, `mapping:${key}`, 'Group configuration', `Ambiguous cross-version ID mapping for ${label}`, false, key);
      addEdge(graph, groupKey, key, link, source);
      if (type !== 'policy') continue;
      assignment(graph, key);
      if (v3) {
        if (!Array.isArray(item.ExpenseTypes)) addGap(graph, `types:${key}`, 'Group configuration', `Expense types missing for ${label}`, true, key);
        for (const expense of records(item.ExpenseTypes)) addExpenseType(graph, obj, expense, 'v3');
      }
    }
  }
}
export function addExpenseType(graph: ConfigGraph, policy: ConfigObject, item: ConfigRecord, version: 'v3' | 'v4') {
  const v3 = version === 'v3';
  const code = identity(item, v3 ? ['Code', 'ExpenseCode'] : ['expenseTypeId']);
  const name = identity(item, v3 ? ['Name'] : ['expenseTypeName']);
  if (!code) { addGap(graph, `expense-type:${policy.key}:${name}`, 'Group configuration', 'Expense type has no source code', false, policy.key); return; }
  const existing = bySource(graph, 'expenseType', code);
  const key = existing?.key ?? objectKey('expenseType', code);
  addObject(graph, 'expenseType', key, name, { [v3 ? 'v3Code' : 'v4']: code }, item, `Expense Configuration ${version}`);
  addEdge(graph, policy.key, key, 'policyExpenseType', `Expense Configuration ${version}`);
  if (item.isCategory !== true) assignment(graph, policy.key, key);
  else delete graph.assignments[JSON.stringify([policy.key, key])];
}

export function observeForm(graph: ConfigGraph, entry: ConfigAssignment, formId: string, kind: 'reportHeader' | 'expenseEntry', source: string, evidence: { reportId: string; expenseId?: string }): ConfigObject {
  const key = objectKey('form', kind, formId);
  const form = addObject(graph, 'form', key, formId, { [kind === 'reportHeader' ? 'v4' : 'v3']: formId }, { formType: kind }, source, 'partial', evidence);
  if (!entry.formKeys.includes(key)) entry.formKeys.push(key);
  entry.observedFormKeys ??= entry.metadataOnly ? [] : [...entry.formKeys];
  if (!entry.observedFormKeys.includes(key)) entry.observedFormKeys.push(key);
  entry.metadataOnly = false;
  entry.status = entry.observedFormKeys.length > 1 ? 'conflict' : 'partial';
  entry.reason = entry.observedFormKeys.length > 1 ? 'Multiple forms observed for this assignment' : 'Retrieved from report. Check the current assignment manually in Concur.';
  addEdge(graph, entry.expenseTypeKey ?? entry.policyKey, key, entry.expenseTypeKey ? 'expenseTypeEntryForm' : 'policyReportForm', source, 'partial', entry.policyKey);
  return form;
}
export function attachFields(graph: ConfigGraph, form: ConfigObject, fields: ConfigRecord[], source: string, evidence?: { reportId: string; expenseId?: string }): string[] {
  const listIds = new Set<string>();
  const v4 = source.includes('v4');
  const fieldKeys = new Map<string, string>();
  for (const field of fields) {
    const fieldId = identity(field, v4 ? ['fieldId', 'formFieldId'] : ['Id', 'id']);
    if (!fieldId) { addGap(graph, `field-id:${form.key}`, 'Form fields', 'Field definition has no identifier', false, form.key); continue; }
    const key = objectKey('formField', form.key, fieldId);
    const name = identity(field, v4 ? ['fieldName'] : ['Label', 'label']);
    const obj = addObject(graph, 'formField', key, name, { fieldId, ...(v4 && str(field.formFieldId) ? { v4FormFieldId: str(field.formFieldId) } : {}) }, field, source, v4 ? 'resolved' : 'legacy', evidence);
    if (obj.status === 'conflict') addGap(graph, `field-conflict:${key}`, 'Form fields', 'Different v4 field definitions were returned for this form field', false, key);
    fieldKeys.set(fieldId, key);
    if (str(field.formFieldId)) fieldKeys.set(str(field.formFieldId), key);
    addEdge(graph, form.key, key, 'formField', source);
    const rawListId = str(field.listId);
    const listId = canonicalUuid(rawListId);
    if (listId) {
      const listKey = objectKey('list', listId);
      if (!graph.objects[listKey]) addObject(graph, 'list', listKey, listId, { v4: listId, v4FieldReference: rawListId }, {}, 'Field list reference', 'unresolved');
      const level = typeof field.listLevel === 'number' ? field.listLevel : undefined;
      addEdge(graph, key, listKey, 'fieldList', source, 'resolved', undefined, level);
      listIds.add(listId);
      if (field.isExternalList === true) addGap(graph, `external:${listKey}`, 'Lists', 'External list may require a separate data source', false, listKey);
    } else if (field.isExternalList === true || (/list|picklist/i.test(str(field.controlType ?? field.ControlType)) && (!v4 || !('listId' in field)))) {
      addGap(graph, `binding:${key}`, 'Form fields', 'List binding is unavailable in the retrieved metadata', false, key);
      obj.status = 'partial';
    }
    if (v4 && ('listId' in field) && !field.isExternalList) delete graph.gaps[`binding:${key}`];
  }
  for (const field of fields) {
    const parent = str(field.parentFieldId); const child = fieldKeys.get(identity(field, ['fieldId', 'formFieldId']));
    if (parent && child) {
      const parentKey = fieldKeys.get(parent);
      if (parentKey) addEdge(graph, parentKey, child, 'connectedFieldParent', source);
      else addGap(graph, `parent:${child}`, 'Form fields', 'Connected-list parent field is not in the response', false, child);
    }
  }
  if (v4 && fields.length) form.status = 'resolved';
  else if (!fields.length) addGap(graph, `empty-fields:${form.key}:${source}`, 'Form fields', 'No field definitions returned', false, form.key);
  else {
    // v1.1 returns Concur's built-in fields only, and v4 never returns them, so
    // their missing control type / list binding is terminal rather than a gap to
    // retry. One aggregated note per form keeps the coverage list readable;
    // the individual fields carry `legacy` instead of a status per gap.
    addGap(graph, `legacy-fields:${form.key}`, 'Form fields',
      `${fields.length} built-in field${fields.length === 1 ? '' : 's'} come from the v1.1 form definition; v4 does not expose control type, required flag or list binding for them, so this is their final state`,
      false, form.key);
  }
  return [...listIds];
}
