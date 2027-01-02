import { configurationFileName } from '../src/shared/configurationFileName';
import { randomUUID, createHash } from 'node:crypto';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ConfigExportOptions, ConfigExportSummary, ConfigExportView, ConfigJobState, ConfigObject, ConfigRecord, ItemDownloadMode } from '../src/configurationExportTypes';
import { entityDataDirectory } from './entityDataDirectory';
import { readJsonSnapshot, writeJsonSnapshot } from './snapshotFiles';
import { readExpenseGroupsFile, fetchAllExpenseGroups } from './concurExpenseGroups';
import { readListsV3File } from './concurListsV3';
import { readIndex, readListItems } from './concurListItems';
import { readFormsSnapshot } from './concurForms';
import { readListsFile } from './concurLists';
import { ConcurCallError, parseUserLoginId, reportBatchPaths } from './reportBatchConcur';
import { addEdge, addExpenseType, addGap, addGroupCatalogue, addObject, assignment, attachFields, expenseTypeForPolicy, objectKey, observeForm, policyForReport, reconcileReportPolicy, rootKey, type ConfigGraph } from './configExportGraph';
import { allowedFormTypes, canonicalUuid, createExportSource, enc, expenseBase, formsBase, groupBase, identity, listRecords, nextPage, record, records, same, sameId, sanitized, str, xmlCollection, type ExportSource } from './configExportSources';

type TaskKind = 'report-search' | 'report-page' | 'group-refresh' | 'attendee-types' | 'catalogue' | 'user-types' | 'known-report' | 'inspect' | 'entries' | 'fields' | 'legacy-fields' | 'override-fields' | 'list' | 'list-items';
interface Task { key: string; kind: TaskKind; path?: string; userId?: string; loginId?: string; reportId?: string; expenseId?: string; formKey?: string; listId?: string; parentId?: string; level?: number; policyKey?: string; policyV3?: string; expenseTypeKey?: string; assignmentKey?: string; formType?: 'reportHeader' | 'expenseEntry'; approval?: 'approved' | 'any'; windowDays?: number; probe?: boolean }
interface ReportCandidate {
  reportId: string; userId: string; loginId: string; date: string; policyV3?: string;
  targets?: string[];
  /** How the report was found; an unapproved sample yields lower-confidence forms. */
  approval?: 'approved' | 'any';
}
interface ConfigRun extends ConfigGraph {
  version: 1; id: string; entityId: string; groupId: string; groupName: string; state: ConfigJobState; startedAt: string; updatedAt: string;
  options: ConfigExportOptions; revision: number; stage: string; requests: number;
  reportsInspected: number; reportsAccepted: number;
  groupV4Id?: string;
  anchors?: Record<string, { reportId: string; expenseId: string }>;
  catalogue: Record<string, { id: string; name: string; kind: 'reportHeader' | 'expenseEntry' }>;
  reports: Record<string, ReportCandidate>; matchedUsers?: Record<string, string>; scheduled: Record<string, true>; pending: Task[]; failed: Task[];
  events: ConfigExportView['events'];
  itemPages?: string[]; itemCount?: number;
  skippedItems?: Task[];
  freshItems?: string[];
  fieldResponses?: Record<string, ConfigRecord[]>;
}
const ROOT = '/api/local/configuration-exports';
const active = new Map<string, ConfigRun>();
const idPattern = /^[a-f0-9-]{36}$/;
const dir = (entity: string) => join(entityDataDirectory(entity), 'configuration-exports');
const runPath = (entity: string, id: string) => join(dir(entity), id, 'run.json');
const itemPagePath = (run: ConfigRun, page: string) => join(dir(run.entityId), run.id, 'item-pages', `${page}.json`);
type ItemPage = Pick<ConfigGraph, 'objects' | 'edges'>;
const activeKey = (entity: string, id: string) => `${entity}:${id}`;
const isRunning = (state: ConfigJobState) => ['running', 'pausing', 'cancelling'].includes(state);
function loadRun(entity: string, id: string, hydrateItems = false): ConfigRun | null {
  if (!idPattern.test(id)) return null;
  const run = active.get(activeKey(entity, id)) ?? readJsonSnapshot<ConfigRun>(runPath(entity, id));
  if (!run || run.entityId !== entity || run.id !== id || run.version !== 1) return null;
  if (!active.has(activeKey(entity, id))) {
    if (isRunning(run.state)) run.state = 'interrupted';
    if (hydrateItems && run.itemPages) {
      for (const page of run.itemPages) {
        if (!/^[a-f0-9]{64}$/.test(page)) throw new Error('Invalid saved list item page');
        const saved = readJsonSnapshot<ItemPage>(itemPagePath(run, page));
        if (!saved) throw new Error('A committed list-item checkpoint is missing');
        Object.assign(run.objects, saved.objects); Object.assign(run.edges, saved.edges);
      }
    }
  }
  return run;
}
function save(run: ConfigRun) {
  run.updatedAt = new Date().toISOString();
  run.revision += 1;
  if (run.itemPages) {
    const items = Object.values(run.objects).filter(obj => obj.type === 'listItem');
    if (items.length || !run.itemPages.length) run.itemCount = items.length;
    // Pages are committed before their references. The run checkpoint stays
    // small even when many thousands of list items have been retrieved.
    const objects = Object.fromEntries(Object.entries(run.objects).filter(([, obj]) => obj.type !== 'listItem'));
    const edges = Object.fromEntries(Object.entries(run.edges).filter(([, edge]) => !edge.type.startsWith('listItem')));
    writeJsonSnapshot(runPath(run.entityId, run.id), { ...run, objects, edges });
  } else writeJsonSnapshot(runPath(run.entityId, run.id), run);
}
function event(run: ConfigRun, stage: string, message: string) {
  run.stage = stage;
  run.events.push({ time: new Date().toISOString(), stage, message });
  if (run.events.length > 250) run.events.shift();
}
const stages: Record<TaskKind, string> = { 'report-search': 'Find approved reports', 'report-page': 'Find approved reports', 'group-refresh': 'Group configuration', 'attendee-types': 'Attendee types', catalogue: 'Form catalogue', 'user-types': 'Group configuration', 'known-report': 'Find reports', inspect: 'Inspect reports', entries: 'Inspect entries', fields: 'Form fields', 'legacy-fields': 'Form fields', 'override-fields': 'Form fields by expense type', list: 'Lists', 'list-items': 'List items' };
const taskOrder: TaskKind[] = ['group-refresh', 'catalogue', 'user-types', 'attendee-types', 'known-report', 'entries', 'legacy-fields', 'fields', 'inspect', 'report-search', 'report-page', 'override-fields', 'list', 'list-items'];
function queue(run: ConfigRun, task: Task) {
  if (run.scheduled[task.key]) return;
  run.scheduled[task.key] = true;
  run.pending.push(task);
}
function queuePage(run: ConfigRun, task: Task, path: string | null) { if (path) queue(run, { ...task, path, key: `${task.kind}:${task.userId ?? ''}:${task.reportId ?? ''}:${task.listId ?? ''}:${path}` }); }
function groupMatch(run: ConfigRun, group: ConfigRecord): boolean {
  const id = str(group.hierarchyNodeId);
  return sameId(id, run.groupV4Id ?? run.groupId);
}
function configureV4Group(run: ConfigRun, group: ConfigRecord) {
  const id = str(group.hierarchyNodeId);
  if (!id) return;
  if (run.groupV4Id && !sameId(run.groupV4Id, id)) return;
  run.groupV4Id = id;
  addGroupCatalogue(run, run.groupId, run.groupName, group, 'v4');
}
function addReport(run: ConfigRun, reportId: string, userId: string, loginId: string, date = '', policyV3?: string) {
  if (reportId && userId && loginId) run.reports[reportId] ??= { reportId, userId, loginId, date, policyV3 };
}
function searchTargets(run: ConfigRun, expenseTypeKey?: string) {
  return Object.values(run.assignments).filter(row => row.expenseTypeKey === expenseTypeKey && !observed(row));
}

/**
 * Windows tried in order for one expense type, narrowest first.
 *
 * `expenseTypeCode` matches a report that contains at least one entry of that
 * type (Concur Reports v3), so a report is the only route to an entry form and
 * its fields. A recent report is the better evidence of the current
 * configuration, so each window is tried before widening to the next.
 */
function searchWindows(days: number) {
  return [7, 30, 90, 365].filter(window => window < days).concat(days);
}

/**
 * Approval status to request. Approved reports are preferred because they were
 * reviewed and their forms are the ones actually in use; when no approved
 * report exists for a type the search is repeated without the filter, and the
 * resulting form is marked as coming from an unapproved sample.
 */
type SearchApproval = 'approved' | 'any';

function reportSearchPath(run: ConfigRun, options: {
  days: number; approval: SearchApproval; expenseTypeKey?: string; limit?: number; probe?: boolean;
}): string {
  const date = (days: number) => new Date(Date.parse(run.startedAt) - days * 86_400_000).toISOString().slice(0, 23);
  const params = new URLSearchParams({
    user: 'ALL', limit: String(options.limit ?? 100), expenseGroupConfigID: run.groupId,
    // A probe asks only whether any report exists; one record answers that.
    modifiedDateAfter: date(options.days), modifiedDateBefore: date(0),
  });
  if (options.approval === 'approved') params.set('approvalStatusCode', 'A_APPR');
  if (run.options.candidateCountry) params.set('countryCode', run.options.candidateCountry);
  if (options.expenseTypeKey) params.set('expenseTypeCode', run.objects[options.expenseTypeKey].sourceIds.v3Code);
  return '/api/v3.0/expense/reports?' + params;
}

function queueSearch(run: ConfigRun, task: { expenseTypeKey?: string; days: number; approval: SearchApproval; probe: boolean; limit: number }) {
  const key = ['search', task.approval, task.days, task.expenseTypeKey ?? 'headers', task.probe ? 'probe' : 'page'].join(':');
  queue(run, {
    kind: task.probe ? 'report-search' : 'report-page', key,
    expenseTypeKey: task.expenseTypeKey, approval: task.approval, windowDays: task.days, probe: task.probe,
    path: reportSearchPath(run, { days: task.days, approval: task.approval, expenseTypeKey: task.expenseTypeKey, limit: task.limit }),
  });
}

function queueReportSearches(run: ConfigRun, previousDays = 0) {
  const { lookbackDays } = run.options;
  const types = new Set<string>();
  for (const row of Object.values(run.assignments)) {
    if (observed(row) || !row.expenseTypeKey) continue;
    const type = run.objects[row.expenseTypeKey];
    if (!type) continue;
    if (type.sourceIds.v3Code) { types.add(row.expenseTypeKey); continue; }
    // A type that exists only in v4 (FXINC, OVRNT, …) is absent from the v3
    // group catalogue, and Reports v3 matches on the v3 code. Passing the v4 id
    // returns HTTP 200 with no records — verified against the US production
    // tenant — so searching is pointless. Record why instead of skipping
    // silently, or the assignment looks like an unexplained partial.
    addGap(run, `v4-only:${row.expenseTypeKey}`, 'Find approved reports',
      `${type.name} exists only in v4 (${type.sourceIds.v4 ?? 'unknown id'}); the v3 report search cannot filter on it, so its entry form cannot be discovered from a sample`,
      false, row.expenseTypeKey);
  }
  // A policy without searchable types still needs a header sample.
  if (searchTargets(run).length) {
    queueSearch(run, { days: Math.max(lookbackDays, previousDays), approval: 'approved', probe: false, limit: 100 });
  }
  for (const expenseTypeKey of types) {
    // Probe the narrowest window first: one record is enough to prove the type
    // has a sample, and only then is the full page worth fetching.
    if (previousDays) {
      delete run.gaps['no-sample:' + expenseTypeKey];
      queueSearch(run, { expenseTypeKey, days: lookbackDays, approval: 'approved', probe: true, limit: 1 });
      continue;
    }
    queueSearch(run, { expenseTypeKey, days: Math.min(lookbackDays, 7), approval: 'approved', probe: true, limit: 1 });
  }
}

/**
 * Move one step along the search ladder after a window returned nothing.
 *
 * Order: widen the window while staying on approved reports, then start over at
 * the narrowest window without the approval filter, and only then give up. The
 * terminal state is a gap rather than silence, so an expense type with no
 * sample anywhere stays visible in the coverage report.
 */
/**
 * Record that a form was discovered from a report that is not approved. The
 * object keeps its data; the marker lets the export distinguish "the form in
 * use" from "the form on a draft report".
 */
function markUnapprovedSample(run: ConfigRun, form: ConfigObject, reportId: string) {
  form.definition.sampleApproval = 'not approved';
  form.definition.sampleReportId = reportId;
  if (form.status === 'resolved') form.status = 'partial';
  addGap(run, `unapproved:${form.key}`, 'Inspect reports', 'Form discovered from a report that is not approved; verify against the current configuration', false, form.key);
}

function queueNextSearchWindow(run: ConfigRun, task: Task) {
  const windows = searchWindows(run.options.lookbackDays);
  const next = windows.find(days => days > task.windowDays!);
  if (next !== undefined) {
    queueSearch(run, { expenseTypeKey: task.expenseTypeKey, days: next, approval: task.approval!, probe: true, limit: 1 });
    return;
  }
  if (task.approval === 'approved') {
    event(run, stages['report-search'], 'No approved report found; searching any status');
    queueSearch(run, { expenseTypeKey: task.expenseTypeKey, days: windows[0], approval: 'any', probe: true, limit: 1 });
    return;
  }
  if (!task.expenseTypeKey) return;
  const row = Object.values(run.assignments).find(entry => entry.expenseTypeKey === task.expenseTypeKey && !observed(entry));
  const name = run.objects[task.expenseTypeKey]?.name ?? task.expenseTypeKey;
  addGap(run, `no-sample:${task.expenseTypeKey}`, 'Find approved reports', `No report contains an entry of expense type ${name} in the last ${run.options.lookbackDays} days, at any approval status; its entry form cannot be discovered from a sample`, false, task.expenseTypeKey);
  event(run, stages['report-search'], `${name}: no sample report found in any window`);
  if (row) { row.reason = 'No sample report contains this expense type'; }
}

function needsInspection(run: ConfigRun, report: ReportCandidate) {
  return !run.scheduled['inspect:' + report.reportId]
    && (!report.targets || report.targets.some(key => run.assignments[key] && !observed(run.assignments[key])));
}

function scheduleReports(run: ConfigRun) {
  // Searches that are still running can add candidates, so inspecting now would
  // race them. A report that is already known, though, must not wait for other
  // expense types to finish searching — the ladder can leave searches queued
  // for a long time while a usable sample sits unexamined.
  if (run.reportsInspected >= run.options.maxReports) return;
  const searching = run.pending.some(task => ['report-search', 'known-report', 'inspect', 'entries', 'fields', 'legacy-fields'].includes(task.kind));
  const ready = Object.values(run.reports).filter(report => needsInspection(run, report));
  if (!ready.length) return;
  if (searching && !ready.some(report => report.targets?.length)) return;
  ready.sort((a, b) => b.date.localeCompare(a.date) || a.reportId.localeCompare(b.reportId));
  const report = ready[0];
  if (report) queue(run, { kind: 'inspect', key: 'inspect:' + report.reportId, ...report });
}
function queueForm(run: ConfigRun, form: ConfigObject, reportId: string, expenseId?: string, policyKey?: string) {
  // Collect separate v4 observations by assignment context; repeated samples in the same
  // context retry only after a failure or an explicit new run.
  const context = `${form.key}:${policyKey ?? ''}`;
  queue(run, { kind: 'fields', key: `fields:${context}`, formKey: form.key, reportId, expenseId });
  const id = Object.values(form.sourceIds)[0];
  const kind = form.definition.formType as Task['formType'];
  const catalogue = Object.values(run.catalogue).find(entry => entry.kind === kind && same(entry.id, id));
  if (catalogue) {
    form.name = catalogue.name || form.name;
    form.sourceIds['v1.1'] = catalogue.id;
    queue(run, { kind: 'legacy-fields', key: `legacy:${form.key}`, formKey: form.key, path: `${formsBase}/Form/${enc(catalogue.id)}/Fields` });
  } else addGap(run, `legacy-map:${form.key}`, 'Form catalogue', 'No verified v1.1 form ID mapping', false, form.key);
}
function observed(row: ConfigRun['assignments'][string]): boolean { return Boolean(row.observedFormKeys?.length ?? (!row.metadataOnly && row.formKeys.length)); }
function fieldSignature(fields: ConfigRecord[]): string {
  const ids = fields.map(field => str(field.formFieldId).toLowerCase()).filter(Boolean).sort();
  return ids.length === fields.length && ids.length ? createHash('sha256').update(ids.join('|')).digest('hex').slice(0, 24) : '';
}
function queueOverrides(run: ConfigRun) {
  for (const row of Object.values(run.assignments)) {
    if (observed(row) || row.metadataOnly || !row.expenseTypeKey) continue;
    const anchor = run.anchors?.[row.policyKey];
    const type = run.objects[row.expenseTypeKey];
    if (!anchor || !type?.sourceIds.v4) continue;
    queue(run, { kind: 'override-fields', key: `override:${row.key}`, assignmentKey: row.key, expenseTypeKey: type.key, policyKey: row.policyKey, ...anchor });
  }
}
function queueLists(run: ConfigRun, ids: string[]) { for (const id of ids) queue(run, { kind: 'list', key: `list:${id}`, listId: id }); }

/**
 * Build a list's item tree from the local `data/list-items/<listId>.json`
 * snapshot when it is complete, instead of walking `/children` again.
 *
 * The Lists workspace already stores every item of a list it has opened, so a
 * re-retrieval of the same group would otherwise re-fetch hundreds of pages it
 * already has. A partial snapshot is not used: its gaps are indistinguishable
 * from an empty branch, so the API walk still owns that case.
 *
 * Returns true when the whole tree was ingested and no fetch is needed.
 */
function ingestCachedListItems(run: ConfigRun, listId: string): boolean {
  if (run.freshItems?.includes(listId)) return false;
  const snapshot = readListItems(run.entityId, listId);
  if (!snapshot?.complete || !snapshot.items.length || !sameId(snapshot.listId, listId)) return false;
  // A snapshot can be complete for the levels it covered while still being
  // truncated by the API's own cap; treat that as unusable for an export.
  if (snapshot.truncated) return false;
  const key = objectKey('list', listId);
  const previousKeys = new Set(Object.keys(run.objects));
  const previousEdges = new Set(Object.keys(run.edges));
  for (const item of snapshot.items) {
    const itemId = str(item.id);
    if (!itemId) continue;
    const itemKey = objectKey('listItem', listId, canonicalUuid(itemId));
    const parentId = item.parentId ?? null;
    const parentKey = parentId ? objectKey('listItem', listId, canonicalUuid(parentId)) : null;
    addObject(run, 'listItem', itemKey, identity(item, ['value', 'name', 'code', 'shortCode']), { v4: itemId }, { ...item, parentId, level: item.level ?? 1, listId }, 'List Items v4 (local snapshot)');
    addEdge(run, key, itemKey, 'listItemMembership', 'List Items v4 (local snapshot)');
    if (parentKey) addEdge(run, parentKey, itemKey, 'listItemParent', 'List Items v4 (local snapshot)');
  }
  const page = pageHash('list-items:' + listId + ':root');
  const objects = Object.fromEntries(Object.entries(run.objects).filter(([key]) => !previousKeys.has(key)));
  const edges = Object.fromEntries(Object.entries(run.edges).filter(([key]) => !previousEdges.has(key)));
  writeJsonSnapshot(itemPagePath(run, page), { objects, edges });
  if (!run.itemPages?.includes(page)) run.itemPages?.push(page);
  listComplete(run, listId);
  event(run, 'List items', `${run.objects[key]?.name ?? listId}: ${snapshot.items.length} items from the local snapshot`);
  return true;
}

// A field's access can vary per report. Reuse only an exact endpoint and assignment context.
const fieldHistory = new WeakMap<ConfigRun, ConfigRun[]>();
async function reportFields(run: ConfigRun, task: Task, path: string, source: ExportSource) {
  const key = pageHash(JSON.stringify([run.entityId, run.groupId, task.kind, task.key, path]));
  run.fieldResponses ??= {};
  if (!run.options.refresh) {
    let previous = fieldHistory.get(run);
    if (!previous) {
      previous = listRuns(run.entityId).filter(item => item.id !== run.id && item.groupId === run.groupId && !isRunning(item.state));
      fieldHistory.set(run, previous);
    }
    const cached = run.fieldResponses[key] ?? previous.find(item => item.fieldResponses?.[key])?.fieldResponses?.[key];
    if (cached?.length) {
      run.fieldResponses[key] = cached;
      event(run, 'Form fields', 'Reused fields for the same report and assignment');
      return cached;
    }
  }
  const fields = listRecords(await source.json(path), 'formFields');
  if (fields.length) run.fieldResponses[key] = fields.map(field => record(sanitized(field)));
  return fields;
}

function pageHash(key: string) {
  return createHash('sha256').update(key).digest('hex');
}

function hasDefinition(list: ConfigObject) {
  return !!list.sourceIds.v4 && (list.status === 'resolved' || sameId(str(list.definition.id), list.sourceIds.v4));
}

function displayObject(run: ConfigRun, obj: ConfigObject): ConfigObject {
  if (obj.type !== 'list' || !hasDefinition(obj)) return obj;
  const id = obj.sourceIds.v4;
  const active = run.pending.some(task => task.kind === 'list-items' && task.listId === id);
  const partial = active || run.failed.some(task => task.kind === 'list-items' && task.listId === id)
    || run.skippedItems?.some(task => task.listId === id);
  const itemStatus = obj.definition.itemsComplete ? 'complete' : partial ? 'partial' : 'notRequested';
  return { ...obj, status: 'resolved', definition: { ...obj.definition, itemStatus } };
}

function skipItems(run: ConfigRun) {
  const skipped = [...run.pending, ...run.failed].filter(task => task.kind === 'list-items');
  if (!skipped.length) throw new Error('No remaining item downloads.');
  run.skippedItems = [...(run.skippedItems ?? []), ...skipped];
  run.pending = run.pending.filter(task => task.kind !== 'list-items');
  run.failed = run.failed.filter(task => task.kind !== 'list-items');
  for (const task of skipped) delete run.gaps['task:' + task.key];
  for (const list of Object.values(run.objects)) {
    if (list.type === 'list') run.objects[list.key] = displayObject(run, list);
  }
  if (!run.pending.length && !run.failed.length) run.state = 'finished';
  event(run, 'Validation', skipped.length + ' list item tasks skipped. Saved pages retained.');
}

function listComplete(run: ConfigRun, listId: string) {
  const key = objectKey('list', listId); const list = run.objects[key];
  if (!list || !run.options.listItems) return;
  const pending = run.pending.some(task => task.kind === 'list-items' && task.listId === listId);
  const failed = run.failed.some(task => task.kind === 'list-items' && task.listId === listId);
  list.definition.itemsComplete = !pending && !failed && !run.skippedItems?.some(task => task.listId === listId);
  list.definition.itemStatus = list.definition.itemsComplete ? 'complete' : 'partial';
}
async function loadOwnerGroup(run: ConfigRun, userId: string, loginId: string, source: ExportSource) {
  const payload = await source.json(`${groupBase}/users/${enc(userId)}/groupconfigs`);
  const groups = Array.isArray(payload) ? records(payload) : [record(payload)];
  let group = groups.find(candidate => groupMatch(run, candidate));
  if (!group && !run.groupV4Id) {
    // Resolve non-identical v3/v4 IDs via the same user and the exact selected v3 group.
    const named = groups.filter(candidate => same(str(candidate.groupName), run.groupName));
    if (named.length === 1) {
      let path: string | null = `/api/v3.0/expense/expensegroupconfigurations?user=${enc(loginId)}&limit=10`;
      const seen = new Set<string>();
      while (path && !seen.has(path)) {
        seen.add(path);
        const legacy = await source.json(path);
        if (listRecords(legacy, 'Items').some(candidate => same(str(candidate.ID), run.groupId))) { group = named[0]; break; }
        path = nextPage(legacy, path);
      }
    }
  }
  if (!group || !str(group.hierarchyNodeId)) return false;
  configureV4Group(run, group);
  for (const policy of records(group.policies)) {
    const id = str(policy.policyId); const node = policyForReport(run, id);
    if (node) queue(run, { kind: 'user-types', key: `user-types:${node.key}`, userId, policyKey: node.key, path: `${groupBase}/users/${enc(userId)}/policies/${enc(id)}/expensetypes` });
  }
  return true;
}

async function processTask(run: ConfigRun, task: Task, source: ExportSource): Promise<void> {
  switch (task.kind) {
    case 'group-refresh': {
      const snapshot = await fetchAllExpenseGroups(run.entityId);
      const selected = snapshot.groups.find(group => group.ID === run.groupId);
      if (!selected) throw new Error('Selected group was not in the refreshed catalogue');
      if (Object.values(run.objects).some(obj => obj.type === 'form' || obj.sourceIds.v4)) throw new Error('Start a fresh run to replace the catalogue after discovery has begun');
      run.objects = {}; run.edges = {}; run.assignments = {};
      for (const [key, gap] of Object.entries(run.gaps)) if (gap.stage === 'Group configuration') delete run.gaps[key];
      addGroupCatalogue(run, run.groupId, run.groupName, record(selected), 'v3');
      if (run.options.scanReports) queueReportSearches(run);
      event(run, 'Group configuration', 'Group catalogue retrieved again');
      break;
    }
    case 'attendee-types': {
      const types = listRecords(await source.json('/v4/attendeetypes'), 'attendeeTypes', 'content');
      for (const object of Object.values(run.objects).filter(obj => obj.type === 'attendeeType')) {
        const code = str(object.definition.Code ?? object.definition.attendeeTypeCode ?? object.sourceIds.v3 ?? object.sourceIds.v4);
        const matched = types.filter(type => same(str(type.code), code));
        if (matched.length !== 1) { addGap(run, `attendee-detail:${object.key}`, 'Attendee types', 'Attendee type definition unavailable or ambiguous', false, object.key); continue; }
        const details = matched[0];
        addObject(run, 'attendeeType', object.key, str(details.name), { v4ResourceId: str(details.id), code }, details, 'Attendee Types v4');
      }
      break;
    }
    case 'catalogue': {
      const kind = task.formType!;
      const snapshot = !run.options.refresh ? readFormsSnapshot(run.entityId) : null;
      const cached = snapshot?.formTypes.find(type => type.formCode === allowedFormTypes[kind] && !type.error);
      const forms = cached ? cached.forms.map(form => ({ FormId: form.formId, Name: form.name })) : xmlCollection(await source.xml(`${formsBase}/Forms/${allowedFormTypes[kind]}`), 'FormDataList', 'FormData');
      for (const form of forms) {
        const id = str(form.FormId); if (!id) continue;
        run.catalogue[`${kind}:${id}`] = { id, name: str(form.Name), kind };
      }
      event(run, stages[task.kind], `${kind === 'reportHeader' ? 'Report Header' : 'Expense Entry'} catalogue: ${forms.length} forms`);
      break;
    }
    case 'user-types': {
      const data = await source.json(task.path!);
      const policy = run.objects[task.policyKey!] ?? policyForReport(run, decodeURIComponent(task.path!.split('/').slice(-2)[0]));
      if (!policy) throw new Error('Policy mapping is no longer available');
      for (const type of listRecords(data, 'expenseTypes', 'content')) addExpenseType(run, policy, type, 'v4');
      break;
    }
    case 'report-search':
    case 'report-page': {
      const targets = searchTargets(run, task.expenseTypeKey);
      if (!targets.length) break;
      const data = await source.json(task.path!);
      const items = listRecords(data, 'Items');
      let matched = 0;
      for (const item of items) {
        const reportId = str(item.ID);
        const loginId = str(item.OwnerLoginID).trim();
        const policyV3 = str(item.PolicyID);
        const matches = targets.filter(row => same(run.objects[row.policyKey].sourceIds.v3, policyV3));
        // Approval was requested in the query for the approved pass; a report
        // returned by the unfiltered pass is kept as a lower-confidence sample.
        if (!matches.length || !reportId || !loginId) continue;
        if (task.approval === 'approved' && str(item.ApprovalStatusCode) !== 'A_APPR') continue;
        if (run.options.candidateCountry && !same(str(item.Country), run.options.candidateCountry)) continue;
        const report = run.reports[reportId] ??= { reportId, loginId, policyV3, date: str(item.LastModifiedDate), userId: '', targets: [], approval: task.approval === 'approved' ? 'approved' : 'any' };
        if (report.targets) report.targets = [...new Set([...report.targets, ...matches.map(row => row.key)])];
        matched += 1;
      }
      if (task.probe) {
        // A probe only asked whether a sample exists. Advance the ladder when it
        // does not, so a type with no report is not silently left unsampled.
        if (matched > 0) queueSearch(run, { expenseTypeKey: task.expenseTypeKey, days: task.windowDays!, approval: task.approval!, probe: false, limit: 100 });
        else queueNextSearchWindow(run, task);
        break;
      }
      const next = nextPage(data, task.path!);
      if (next) {
        // Concur may omit filters from NextPage. Keep the original scope and advance only the cursor.
        const params = new URL(task.path!, 'https://local.invalid').searchParams;
        const cursor = new URL(next, 'https://local.invalid').searchParams;
        for (const key of ['offset', 'page']) {
          if (cursor.has(key)) params.set(key, cursor.get(key)!);
        }
        if (params.toString() === task.path!.split('?')[1]) throw new Error('Report pagination did not advance');
        queuePage(run, { ...task, kind: 'report-page' }, '/api/v3.0/expense/reports?' + params);
      } else if (matched === 0 && task.expenseTypeKey) {
        // The probe found a sample but the full page had none in scope (a
        // country or policy mismatch); continue the ladder rather than stop.
        queueNextSearchWindow(run, task);
      }
      event(run, stages[task.kind], (task.expenseTypeKey ? run.objects[task.expenseTypeKey].name : 'Report headers') + ': ' + items.length + ' ' + (task.approval === 'approved' ? 'approved ' : '') + 'reports returned');
      break;
    }
    case 'known-report': {
      const loginId = parseUserLoginId(await source.xml(`/api/expense/expensereport/v2.0/report/${enc(task.reportId!)}`));
      const data = await source.json(reportBatchPaths.identityByLogin(loginId));
      const user = listRecords(data, 'Resources').find(candidate => same(str(candidate.userName), loginId));
      if (!user || !str(user.id)) throw new Error('Could not resolve report owner');
      const legacy = record(await source.json(reportBatchPaths.reportV3(task.reportId!, loginId)));
      addReport(run, task.reportId!, str(user.id), loginId, '9999', str(legacy.PolicyID));
      break;
    }
    case 'inspect': {
      if (!task.userId) {
        const candidate = run.reports[task.reportId!];
        const cached = Object.entries(run.matchedUsers ?? {}).find(([, login]) => same(login, candidate.loginId));
        if (cached) candidate.userId = cached[0];
        else {
          const data = await source.json(reportBatchPaths.identityByLogin(candidate.loginId));
          const owners = listRecords(data, 'Resources').filter(user => same(str(user.userName), candidate.loginId));
          if (owners.length !== 1 || !str(owners[0].id)) throw new Error('Could not uniquely resolve report owner');
          candidate.userId = str(owners[0].id);
          run.matchedUsers ??= {};
          run.matchedUsers[candidate.userId] = candidate.loginId;
        }
        task.userId = candidate.userId;
      }
      if (!run.groupV4Id) {
        await loadOwnerGroup(run, task.userId!, task.loginId!, source);
      }
      const report = record(await source.json(reportBatchPaths.reportV4(task.userId!, task.reportId!)));
      run.reportsInspected++;
      if (!groupMatch(run, report)) { event(run, 'Inspect reports', 'Excluded report with a different or unknown hierarchy node'); break; }
      if (!policyForReport(run, str(report.policyId))) {
        addGap(run, 'report-policy:' + task.reportId, 'Inspect reports', 'Report policy is outside the verified group catalogue');
        break;
      }
      const policy = reconcileReportPolicy(run, task.policyV3 ?? '', str(report.policyId)) ?? policyForReport(run, str(report.policyId));
      if (!policy) { addGap(run, `report-policy:${task.reportId}`, 'Inspect reports', 'Report policy is outside or unmapped in the selected group catalogue'); break; }
      run.reportsAccepted++;
      // A form discovered from a report that is not approved is kept, but the
      // fact that its source was unapproved travels with the object so a
      // reviewer can weigh the evidence.
      const unapproved = run.reports[task.reportId!]?.approval === 'any';
      const formId = str(report.reportFormId);
      if (formId) {
        const form = observeForm(run, assignment(run, policy.key), formId, 'reportHeader', 'Reports v4', { reportId: task.reportId! });
        if (unapproved) markUnapprovedSample(run, form, task.reportId!);
        queueForm(run, form, task.reportId!, undefined, policy.key);
      }
      else addGap(run, `header:${task.reportId}`, 'Inspect reports', 'Report header form ID is unavailable', false, policy.key);
      queue(run, { kind: 'entries', key: `entries:${task.reportId}`, reportId: task.reportId, policyKey: policy.key, path: `/api/v3.0/expense/entries?${new URLSearchParams({ reportID: task.reportId!, user: task.loginId!, limit: '100' })}` });
      break;
    }
    case 'entries': {
      const data = await source.json(task.path!);
      const unapproved = run.reports[task.reportId!]?.approval === 'any';
      for (const entry of listRecords(data, 'Items')) {
        const code = str(entry.ExpenseTypeCode); const expenseType = expenseTypeForPolicy(run, task.policyKey!, code);
        const formId = str(entry.FormID); const expenseId = str(entry.ExpenseID);
        if (!expenseType || !formId || !expenseId) { addGap(run, `entry:${task.reportId}:${str(entry.ID) || code}`, 'Inspect entries', 'Entry has an unmapped expense type or missing form/expense ID', false, task.policyKey); continue; }
        run.anchors ??= {};
        run.anchors[task.policyKey!] ??= { reportId: task.reportId!, expenseId };
        const form = observeForm(run, assignment(run, task.policyKey!, expenseType.key), formId, 'expenseEntry', 'Entries v3', { reportId: task.reportId!, expenseId });
        if (unapproved) markUnapprovedSample(run, form, task.reportId!);
        queueForm(run, form, task.reportId!, expenseId, `${task.policyKey}:${expenseType.key}`);
      }
      queuePage(run, task, nextPage(data, task.path!));
      break;
    }
    case 'legacy-fields': {
      const form = run.objects[task.formKey!];
      const cached = !run.options.refresh ? readFormsSnapshot(run.entityId)?.formTypes.flatMap(type => type.forms).find(item => item.formId === form.sourceIds['v1.1'] && !item.error) : null;
      const fields = cached ? cached.fields.map(field => ({ ...field })) : xmlCollection(await source.xml(task.path!), 'FormFieldsList', 'FormField');
      queueLists(run, attachFields(run, form, fields, 'Expense Form Fields v1.1'));
      break;
    }
    case 'fields': {
      const path = `${expenseBase}/${enc(task.reportId!)}${task.expenseId ? `/expenses/${enc(task.expenseId)}` : ''}/formFields`;
      const fields = await reportFields(run, task, path, source);
      const form = run.objects[task.formKey!];
      queueLists(run, attachFields(run, form, fields, 'Form Fields v4', { reportId: task.reportId!, expenseId: task.expenseId }));
      const signature = fieldSignature(fields);
      if (signature) form.definition.fieldSignature = signature;
      if (!form.sourceIds['v1.1']) {
        const ids = fields.map(field => str(field.fieldId).toLowerCase()).filter(Boolean).sort().join('|');
        const type = allowedFormTypes[form.definition.formType as keyof typeof allowedFormTypes];
        const candidates = readFormsSnapshot(run.entityId)?.formTypes.find(entry => entry.formCode === type)?.forms.filter(candidate => !candidate.error && ids && candidate.fields.map(field => str(field.id).toLowerCase()).filter(Boolean).sort().join('|') === ids) ?? [];
        if (candidates.length) form.definition.catalogueCandidates = candidates.map(candidate => ({ formId: candidate.formId, name: candidate.name }));
      }
      break;
    }
    case 'override-fields': {
      const row = run.assignments[task.assignmentKey!];
      if (!row || observed(row)) break;
      const type = run.objects[task.expenseTypeKey!];
      const id = type?.sourceIds.v4;
      if (!id) throw new Error('Missing validated v4 expense-type ID');
      const path = `${expenseBase}/${enc(task.reportId!)}/expenses/${enc(task.expenseId!)}/formFields?${new URLSearchParams({ expenseTypeId: id })}`;
      const fields = await reportFields(run, task, path, source);
      if (!fields.length) throw new Error('Expense-type override returned no form fields');
      const signature = fieldSignature(fields);
      const matchingForms = signature ? Object.values(run.objects).filter(obj => obj.type === 'form' && obj.definition.formType === 'expenseEntry' && obj.definition.fieldSignature === signature) : [];
      const matching = matchingForms.length === 1 ? matchingForms[0] : undefined;
      const key = matching?.key ?? objectKey('form', 'expenseEntry', 'metadata', signature || row.key);
      const form = matching ?? addObject(run, 'form', key, `Entry form metadata · ${type.name}`, {}, { formType: 'expenseEntry', identityStatus: 'Form ID unavailable', ...(signature ? { fieldSignature: signature } : {}) }, 'Expense Form Fields v4 expense-type override', 'partial');
      queueLists(run, attachFields(run, form, fields, 'Expense Form Fields v4 expense-type override', { reportId: task.reportId!, expenseId: task.expenseId }));
      if (!matching || !Object.keys(form.sourceIds).length) form.status = 'partial';
      if (!row.formKeys.includes(key)) row.formKeys.push(key);
      row.metadataOnly = true; row.status = 'partial';
      row.reason = matching && Object.keys(matching.sourceIds).length ? 'Field IDs match an observed form; assignment from expense-type override requires confirmation' : 'Field definitions retrieved for expense type; the API did not return a form ID';
      // The form's fields are real, but its identity is not: name the limitation
      // so the assignment is visible in coverage instead of a silent partial.
      addGap(run, `override:${row.key}`, 'Form fields',
        matching && Object.keys(matching.sourceIds).length
          ? `${type.name}: field definitions come from the expense-type override; confirm they belong to the observed form`
          : `${type.name}: field definitions come from the expense-type override and no form ID was returned, so the form this assignment uses cannot be named`,
        false, key);
      addEdge(run, type.key, key, 'expenseTypeEntryForm', 'Expense Form Fields v4 expense-type override', 'partial', row.policyKey);
      break;
    }
    case 'list': {
      const id = task.listId!; const key = objectKey('list', id);
      const cached = !run.options.refresh ? readListsFile(run.entityId)?.lists.find(list => sameId(list.id, id)) : undefined;
      const list = cached ? { ...cached } : record(await source.json(`/list/v4/lists/${enc(id)}`));
      if (!sameId(str(list.id), id)) throw new Error('List response ID does not match field reference');
      const label = identity(list, ['value', 'name', 'displayName']);
      const obj = addObject(run, 'list', key, label, { v4: str(list.id), v4FieldReference: run.objects[key]?.sourceIds.v4FieldReference ?? id },
        { ...list, itemsComplete: false }, cached ? 'Lists v4 (local snapshot)' : 'Lists v4', 'resolved');
      const legacy = readListsV3File(run.entityId)?.lists.filter(candidate => same(candidate.Name ?? '', label)) ?? [];
      if (legacy.length === 1) addObject(run, 'list', key, label, { v3: legacy[0].ID }, { legacyDefinition: legacy[0], legacyMapping: 'Matching catalogue name' }, 'Lists v3 (name match)', obj.status);
      else if (legacy.length > 1) addGap(run, `list-v3:${key}`, 'Lists', 'More than one v3 list has the same name', false, key);

      break;
    }
    case 'list-items': {
      const id = task.listId!; const key = objectKey('list', id);
      // A complete local snapshot already holds every item of this list, so
      // re-walking it over the API costs hundreds of requests for data the
      // machine already has. Only a root task consults the snapshot: child
      // tasks are queued by a walk that already decided to fetch.
      if (task.key === 'list-items:' + id + ':root' && ingestCachedListItems(run, id)) break;
      const data = await source.json(task.path!);
      const forthcomingPage = nextPage(data, task.path!, true);
      const pageObjects: ConfigGraph['objects'] = {};
      const pageEdges: ConfigGraph['edges'] = {};
      const items = listRecords(data, 'content', 'items');
      for (const item of items) {
        const itemId = str(item.id);
        if (!itemId || sameId(itemId, task.parentId ?? '')) throw new Error('Missing ID or cycle in list item hierarchy');
        const previousParent = run.objects[objectKey('listItem', id, canonicalUuid(itemId))]?.definition.parentId;
        if (previousParent !== undefined && previousParent !== (task.parentId ?? null)) throw new Error('Conflicting parent for list item');
      }
      for (const item of items) {
        const itemId = str(item.id); if (!itemId) throw new Error('List item is missing its source ID');
        const itemKey = objectKey('listItem', id, canonicalUuid(itemId));
        const parentKey = task.parentId ? objectKey('listItem', id, canonicalUuid(task.parentId)) : null;
        if (parentKey === itemKey) throw new Error('Cycle in list item hierarchy');
        const previousParent = run.objects[itemKey]?.definition.parentId;
        if (previousParent !== undefined && previousParent !== (task.parentId ?? null)) throw new Error('Conflicting parent for list item');
        const members = records(item.lists);
        const member = members.find(m => sameId(str(m.id), id));
        const hasChildren = member?.hasChildren ?? item.hasChildren;
        addObject(run, 'listItem', itemKey, identity(item, ['value', 'name', 'code', 'shortCode']), { v4: itemId }, { ...item, parentId: task.parentId ?? null, level: task.level ?? 1, listId: id }, 'List Items v4');
        addEdge(run, key, itemKey, 'listItemMembership', 'List Items v4');
        if (parentKey) addEdge(run, parentKey, itemKey, 'listItemParent', 'List Items v4');
        pageObjects[itemKey] = run.objects[itemKey];
        for (const edgeKey of [JSON.stringify([key, itemKey, 'listItemMembership', null, null]), ...(parentKey ? [JSON.stringify([parentKey, itemKey, 'listItemParent', null, null])] : [])]) if (run.edges[edgeKey]) pageEdges[edgeKey] = run.edges[edgeKey];
        if (hasChildren === true) queue(run, { kind: 'list-items', key: `list-items:${id}:${itemId}`, listId: id, parentId: itemId, level: (task.level ?? 1) + 1, path: `/list/v4/lists/${enc(id)}/items/${enc(itemId)}/children?page=1&limit=100` });
      }
      if (run.itemPages) {
        const page = pageHash(task.key);
        writeJsonSnapshot(itemPagePath(run, page), { objects: pageObjects, edges: pageEdges });
        if (!run.itemPages.includes(page)) run.itemPages.push(page);
      }
      queuePage(run, task, forthcomingPage);
      break;
    }
  }
}

class BudgetReached extends Error {}
async function execute(run: ConfigRun) {
  const key = activeKey(run.entityId, run.id);
  try {
    const source = createExportSource(run.entityId, () => {
      if (run.requests >= run.options.maxRequests) throw new BudgetReached('API request budget reached');
      run.requests++;
    });
    while (run.state === 'running') {
      scheduleReports(run);
      const atLimit = run.reportsInspected >= run.options.maxReports;
      // Keep unvisited pages in the checkpoint so increasing the report limit can resume them.
      const deferred = (task: Task) => atLimit && (task.kind === 'report-page' || task.kind === 'report-search');
      if (atLimit) {
        run.pending = run.pending.filter(task => !deferred(task) || searchTargets(run, task.expenseTypeKey).length > 0);
      }
      const findingReports = run.pending.some(task => !deferred(task) &&
        ['inspect', 'entries', 'known-report', 'report-search', 'report-page'].includes(task.kind));
      if (!findingReports) queueOverrides(run);
      const ready = atLimit ? run.pending.filter(task => !deferred(task)) : run.pending;
      if (!ready.length) {
        if (atLimit && (run.pending.length || Object.values(run.reports).some(report => needsInspection(run, report)))) {
          addGap(run, 'report-limit', 'Inspect reports', 'The report scan limit was reached; additional candidates remain.');
        } else delete run.gaps['report-limit'];
        run.state = 'finished'; event(run, 'Validation', 'Collection finished within selected scope'); break;
      }
      // Process a verified report and its fields before opening more reports.
      const priority = (task: Task) => taskOrder.indexOf(task.kind) * 1000 + (task.kind === 'list-items' ? Math.min(999, task.level ?? 1) : 0);
      const task = ready.reduce((first, next) => priority(next) < priority(first) ? next : first);
      run.stage = stages[task.kind];
      save(run);
      try {
        await processTask(run, task, source);
        delete run.gaps[`task:${task.key}`];
      } catch (error) {
        if (error instanceof BudgetReached) { run.state = 'paused'; event(run, run.stage, 'Request budget reached. Increase the budget to resume.'); break; }
        const message = error instanceof ConcurCallError && error.status ? `HTTP ${error.status}` : error instanceof Error ? error.message.slice(0, 180) : 'Request failed';
        run.failed.push(task);
        addGap(run, `task:${task.key}`, run.stage, message, true, task.formKey ?? (task.listId ? objectKey('list', task.listId) : task.policyKey));
        event(run, run.stage, `Request failed: ${message}`);
      }
      run.pending = run.pending.filter(item => item.key !== task.key);
      if (task.kind === 'list-items') listComplete(run, task.listId!);
      if (!['catalogue', 'inspect', 'report-search', 'report-page'].includes(task.kind)) event(run, stages[task.kind], `${stages[task.kind]} step processed`);
      save(run);
    }
    if (run.state === 'pausing') run.state = 'paused';
    if (run.state === 'cancelling') run.state = 'cancelled';
    save(run);
  } catch (error) {
    run.state = 'failed'; event(run, run.stage, error instanceof Error ? error.message.slice(0, 160) : 'Local collection failure');
    try { save(run); } catch { /* Keep the last durable checkpoint. */ }
  } finally { active.delete(key); }
}
function launch(run: ConfigRun) {
  const key = activeKey(run.entityId, run.id);
  active.set(key, run); run.state = 'running';
  try { save(run); } catch (error) { active.delete(key); throw error; }
  void execute(run);
}
function summary(run: ConfigRun): ConfigExportSummary {
  const objects = Object.values(run.objects).filter(obj => obj.type !== 'listItem'); const assignments = Object.values(run.assignments);
  const itemCount = run.itemPages ? run.itemCount ?? 0 : Object.values(run.objects).filter(obj => obj.type === 'listItem').length;
  const enrichedForms = new Set(Object.values(run.edges).filter(edge => edge.type === 'formField' && run.objects[edge.to]?.observations.some(o => o.source.includes('v4'))).map(edge => edge.from));
  const lists = objects.filter(item => item.type === 'list');
  const itemTasks = run.pending.filter(task => task.kind === 'list-items').length;
  return { id: run.id, entityId: run.entityId, groupName: run.groupName, groupId: run.groupId, state: run.state, startedAt: run.startedAt, updatedAt: run.updatedAt, revision: run.revision, stage: run.stage, options: run.options, requests: run.requests, reportsListed: Object.keys(run.reports).length, reportsInspected: run.reportsInspected, reportsAccepted: run.reportsAccepted, pending: run.pending.length, assignmentsExpected: assignments.length, assignmentsObserved: assignments.filter(observed).length, assignmentsEnriched: assignments.filter(a => a.formKeys.some(key => enrichedForms.has(key))).length, listsKnown: lists.length, listsResolved: lists.filter(list => hasDefinition(list)).length, itemTasks, itemCount, gapCount: Object.keys(run.gaps).length + assignments.filter(a => !a.formKeys.length).length, objectCount: objects.length + itemCount };
}
function view(run: ConfigRun): ConfigExportView {
  const objects = Object.values(run.objects).filter(obj => obj.type !== 'listItem').map(obj => displayObject(run, obj));
  // A paused run can contain list references before the list task has run.
  // Use local names for display only, keeping the checkpoint and export intact.
  const unnamed = objects.filter(obj => obj.type === 'list' && obj.status === 'unresolved' && obj.sourceIds.v4 && sameId(obj.name, obj.sourceIds.v4));
  if (unnamed.length) {
    const names = new Map((readListsFile(run.entityId)?.lists ?? []).map(list =>
      [canonicalUuid(list.id), (list.value ?? list.displayName ?? list.name)?.trim()]));
    for (const list of unnamed) {
      const name = names.get(canonicalUuid(list.sourceIds.v4));
      if (name) objects[objects.indexOf(list)] = { ...list, name };
    }
  }
  return { ...summary(run), objects, itemSources: itemSources(run), relationships: Object.values(run.edges).filter(edge => !edge.type.startsWith('listItem')), assignments: Object.values(run.assignments), gaps: Object.values(run.gaps), events: run.events };
}
function listRuns(entity: string): ConfigRun[] {
  if (!existsSync(dir(entity))) return [];
  return readdirSync(dir(entity)).filter(id => idPattern.test(id)).flatMap(id => { const run = loadRun(entity, id); return run ? [run] : []; }).sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.updatedAt.localeCompare(a.updatedAt));
}
function savedTasks(run: ConfigRun, id: string) {
  return [...run.pending, ...run.failed, ...(run.skippedItems ?? [])].filter(task => task.kind === 'list-items' && task.listId === id);
}

function compatibleList(current: ConfigObject, previous: ConfigObject) {
  if (!hasDefinition(previous) || !sameId(previous.sourceIds.v4, current.sourceIds.v4)) return false;
  return ['levelCount', 'category', 'managedBy', 'isDeleted', 'version', 'lastModifiedDate'].every(key =>
    JSON.stringify(current.definition[key]) === JSON.stringify(previous.definition[key]));
}

function itemHistory(run: ConfigRun, list: ConfigObject, history: ConfigRun[]) {
  const id = list.sourceIds.v4;
  if (savedTasks(run, id).length || list.definition.itemsComplete) return run;
  return history.find(previous => {
    const old = previous.objects[list.key];
    return previous.id !== run.id && !isRunning(previous.state) && old && compatibleList(list, old)
      && (old.definition.itemsComplete || savedTasks(previous, id).length) && previous.itemPages?.length;
  });
}

function itemSources(run: ConfigRun): ConfigExportView['itemSources'] {
  if (isRunning(run.state)) return {};
  const history = listRuns(run.entityId);
  const local = readIndex(run.entityId).lists;
  const result: NonNullable<ConfigExportView['itemSources']> = {};
  for (const list of Object.values(run.objects)) {
    if (list.type !== 'list' || !hasDefinition(list)) continue;
    const source = itemHistory(run, list, history);
    const snapshot = local[list.sourceIds.v4];
    if (!source && snapshot?.complete && !snapshot.truncated) {
      result[list.sourceIds.v4] = { updatedAt: snapshot.retrievedAt, complete: true, current: false };
    }
    if (source) result[list.sourceIds.v4] = {
      updatedAt: source.updatedAt, complete: !!source.objects[list.key].definition.itemsComplete, current: source.id === run.id,
    };
  }
  return result;
}

function restorePages(run: ConfigRun, previous: ConfigRun, id: string) {
  const tasks = savedTasks(previous, id);
  const outstanding = new Set(tasks.map(task => task.key));
  const pages = new Set(previous.itemPages);
  const keys = Object.keys(previous.scheduled).filter(key => key.startsWith('list-items:' + id + ':') || key.startsWith('list-items:::' + id + ':'));
  if (!keys.length || tasks.some(task => !keys.includes(task.key))) throw new Error('Saved item queue is incomplete.');
  const restored = new Set<string>();
  const parents = new Set<string>();
  for (const key of keys) {
    const hash = pageHash(key);
    if (outstanding.has(key)) {
      if (pages.has(hash)) throw new Error('A saved page is also pending.');
      continue;
    }
    if (!pages.has(hash)) throw new Error('Missing page in the saved item tree.');
    const page = readJsonSnapshot<ItemPage>(itemPagePath(previous, hash));
    if (!page) throw new Error('Saved item page is missing.');
    for (const item of Object.values(page.objects)) {
      const itemId = canonicalUuid(item.sourceIds.v4);
      if (item.type !== 'listItem' || !itemId || !sameId(str(item.definition.listId), id)
          || item.key !== objectKey('listItem', id, itemId) || restored.has(itemId)) throw new Error('Invalid or duplicate saved item.');
      restored.add(itemId);
      if (item.definition.parentId) parents.add(canonicalUuid(str(item.definition.parentId)));
    }
    for (const edge of Object.values(page.edges)) {
      if (!edge.type.startsWith('listItem') || !page.objects[edge.to]) throw new Error('Invalid saved item relationship.');
    }
    writeJsonSnapshot(itemPagePath(run, hash), page);
    run.itemPages!.push(hash);
    Object.assign(run.objects, page.objects);
    Object.assign(run.edges, page.edges);
  }
  for (const task of tasks) {
    if (task.parentId) parents.add(canonicalUuid(task.parentId));
    const path = '/list/v4/lists/' + enc(id) + (task.parentId ? '/items/' + enc(task.parentId) : '') + '/children';
    const url = new URL(task.path!, 'https://local.invalid');
    if (url.pathname !== path || url.searchParams.get('limit') !== '100' || !/^[1-9]\d*$/.test(url.searchParams.get('page') ?? '')) {
      throw new Error('Invalid saved page cursor.');
    }
  }
  if ([...parents].some(parent => !restored.has(parent))) throw new Error('Saved item tree has a missing parent.');
  for (const key of keys) run.scheduled[key] = true;
  run.pending.push(...tasks);
  event(run, 'List items', restored.size + ' saved items restored from ' + previous.updatedAt);
}

// A new walk must not overwrite a committed page with the same cursor. Keep
// the existing checkpoint and carry forward the other lists without rescanning.
function freshItemRun(previous: ConfigRun, id: string): ConfigRun {
  const now = new Date().toISOString();
  const run: ConfigRun = {
    ...previous, id: randomUUID(), updatedAt: now, revision: 0,
    requests: 0, itemCount: 0, itemPages: [], pending: [], skippedItems: [], freshItems: [],
    scheduled: Object.fromEntries(Object.entries(previous.scheduled).filter(([key]) => !key.startsWith('list-items:'))),
    objects: Object.fromEntries(Object.entries(previous.objects).filter(([, obj]) => obj.type !== 'listItem')),
    edges: Object.fromEntries(Object.entries(previous.edges).filter(([, edge]) => !edge.type.startsWith('listItem'))),
    events: [], failed: previous.failed.filter(task => task.kind !== 'list-items'),
  };
  for (const task of previous.failed) if (task.kind === 'list-items') delete run.gaps['task:' + task.key];
  for (const list of Object.values(run.objects)) {
    if (list.type !== 'list') continue;
    const listId = list.sourceIds.v4;
    if (listId === id) {
      list.definition.itemsComplete = false;
      list.definition.itemStatus = 'notRequested';
    } else if (list.definition.itemsComplete || savedTasks(previous, listId).length) {
      restorePages(run, previous, listId);
      run.skippedItems!.push(...run.pending);
      run.pending = [];
    }
  }
  event(run, 'List items', 'Reused configuration from ' + previous.updatedAt);
  return run;
}

function downloadItems(run: ConfigRun, rawId: string, mode: ItemDownloadMode) {
  const id = canonicalUuid(rawId);
  const list = run.objects[objectKey('list', id)];
  if (!list || !hasDefinition(list)) throw new Error('Select a resolved list from this run.');
  const source = mode === 'saved' ? itemHistory(run, list, listRuns(run.entityId)) : undefined;
  const previous = savedTasks(run, id);
  if (mode === 'fresh' && (previous.length || list.definition.itemsComplete)) {
    throw new Error('A fresh download requires a new checkpoint.');
  }
  run.options.listItems = true;
  run.skippedItems = run.skippedItems?.filter(task => task.listId !== id);
  run.failed = run.failed.filter(task => task.kind !== 'list-items' || task.listId !== id);
  for (const task of previous) delete run.gaps['task:' + task.key];
  if (source === run) {
    run.pending.push(...previous);
  } else if (source) {
    restorePages(run, source, id);
  } else {
    if (mode === 'fresh') run.freshItems = [...(run.freshItems ?? []), id];
    queue(run, { kind: 'list-items', key: 'list-items:' + id + ':root', listId: id, level: 1, path: '/list/v4/lists/' + enc(id) + '/children?page=1&limit=100' });
  }
  listComplete(run, id);
  if (!run.pending.length) run.state = 'finished';
}

function bounded(value: unknown, fallback: number, min: number, max: number): number { const n = Number(value); return Number.isInteger(n) && n >= min && n <= max ? n : fallback; }
function optionsFrom(body: ConfigRecord): ConfigExportOptions {
  return { groupId: str(body.groupId), lookbackDays: bounded(body.lookbackDays, 500, 1, 3650), maxReports: bounded(body.maxReports, 100, 1, 5000), maxRequests: bounded(body.maxRequests, 10000, 1, 1000000), candidateCountry: str(body.countryCode ?? body.candidateCountry).trim().toUpperCase().slice(0, 2), scanReports: body.scanReports !== false, listItems: false, refresh: body.refresh === true, reportIds: Array.isArray(body.reportIds) ? [...new Set(body.reportIds.map(str).map(id => id.trim()).filter(Boolean))].slice(0, 500) : [] };
}
function createRun(entity: string, options: ConfigExportOptions): ConfigRun {
  const snapshot = readExpenseGroupsFile(entity); const selected = snapshot?.groups.find(group => group.ID === options.groupId);
  if (!selected) throw new Error('Select a group from the retrieved group catalogue');
  const now = new Date().toISOString();
  const run: ConfigRun = { version: 1, id: randomUUID(), entityId: entity, groupId: options.groupId, groupName: selected.Name ?? options.groupId, state: 'running', startedAt: now, updatedAt: now, revision: 0, options: { ...options, listItems: false }, stage: 'Group configuration', requests: 0, reportsInspected: 0, reportsAccepted: 0, objects: {}, edges: {}, assignments: {}, gaps: {}, catalogue: {}, anchors: {}, reports: {}, matchedUsers: {}, scheduled: {}, pending: [], failed: [], events: [], itemPages: [], itemCount: 0 };
  addGroupCatalogue(run, options.groupId, run.groupName, record(selected), 'v3');
  event(run, 'Group configuration', `Group catalogue loaded (retrieved ${snapshot?.retrievedAt ?? 'unknown'})`);
  if (options.refresh) queue(run, { kind: 'group-refresh', key: 'group-refresh' });
  queue(run, { kind: 'attendee-types', key: 'attendee-types' });
  for (const kind of ['reportHeader', 'expenseEntry'] as const) queue(run, { kind: 'catalogue', key: `catalogue:${kind}`, formType: kind });
  if (options.scanReports && !options.refresh) queueReportSearches(run);
  for (const reportId of options.reportIds) queue(run, { kind: 'known-report', key: `known:${reportId}`, reportId });
  return run;
}
function exportPackage(run: ConfigRun, includeItems: boolean, includeEvidence: boolean) {
  const selected = Object.values(run.objects).filter(item => includeItems || item.type !== 'listItem').map(obj => displayObject(run, obj)).sort((a, b) => a.key.localeCompare(b.key));
  const keys = new Set(selected.map(item => item.key));
  const edges = Object.values(run.edges).filter(edge => includeItems || !edge.type.startsWith('listItem'));
  const assignments = Object.values(run.assignments).sort((a, b) => a.key.localeCompare(b.key));
  const gaps = [
    ...Object.values(run.gaps).filter(gap => includeItems || gap.stage !== 'List items'),
    ...assignments.filter(a => a.status !== 'resolved').map(a => ({ key: a.key, stage: 'Assignment coverage', reason: a.reason, objectKey: a.expenseTypeKey ?? a.policyKey, retryable: false })),
    ...edges.filter(edge => !keys.has(edge.from) || !keys.has(edge.to)).map(edge => ({ key: `edge:${edge.from}:${edge.to}`, stage: 'Validation', reason: 'A relationship target is missing from the package', retryable: false })),
  ];
  const pending = run.pending.filter(task => includeItems || task.kind !== 'list-items');
  if (pending.length) gaps.push({ key: 'pending', stage: 'Collection', reason: `${pending.length} tasks were pending at export`, retryable: true });
  if (includeItems) {
    for (const list of selected.filter(obj => obj.type === 'list' && !obj.definition.itemsComplete)) {
      gaps.push({ key: 'items:' + list.key, stage: 'List items', reason: list.name + ': items incomplete', objectKey: list.key, retryable: false });
    }
  }
  const evidence = new Map<string, { key: string; api: string; retrievedAt: string; reportId?: string; expenseId?: string }>();
  const evidenceForObject = new Map<string, Map<string, string[]>>();
  const objects = selected.map(obj => {
    const observations = obj.observations.map(({ reportId, expenseId, ...observation }) => {
      const origin = { api: observation.source, retrievedAt: observation.retrievedAt, ...(includeEvidence ? { reportId, expenseId } : {}) };
      const evidenceRef = createHash('sha256').update(JSON.stringify(origin)).digest('hex').slice(0, 24);
      evidence.set(evidenceRef, { key: evidenceRef, ...origin });
      const sources = evidenceForObject.get(obj.key) ?? new Map<string, string[]>();
      sources.set(observation.source, [...(sources.get(observation.source) ?? []), evidenceRef]);
      evidenceForObject.set(obj.key, sources);
      return { ...observation, evidenceRef };
    });
    if (obj.type !== 'list' || includeItems) return { ...obj, observations };
    const definition = { ...obj.definition, itemsComplete: false, itemStatus: 'excluded' };
    return { ...obj, definition, observations };
  });
  const relationships = edges.filter(edge => keys.has(edge.from) && keys.has(edge.to)).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))).map(edge => ({
    ...edge, evidenceRefs: [...new Set([...(evidenceForObject.get(edge.from)?.get(edge.source) ?? []), ...(evidenceForObject.get(edge.to)?.get(edge.source) ?? [])])],
  }));
  const stats = summary(run);
  return {
    schemaVersion: '1.0.0',
    source: { entityId: run.entityId, groupKey: rootKey(run.groupId), language: 'en-US' },
    collection: { runId: run.id, revision: run.revision, retrievedAt: run.updatedAt, scope: {
      formTypes: ['reportHeader', 'expenseEntry'], excludedFormTypes: ['allocation', 'attendee', 'other'],
      lookbackDays: run.options.lookbackDays, maxReports: run.options.maxReports,
      approvalStatusCode: 'A_APPR', countryCode: run.options.candidateCountry,
      modifiedDateAfter: new Date(Date.parse(run.startedAt) - run.options.lookbackDays * 86_400_000).toISOString().slice(0, 23), modifiedDateBefore: run.startedAt.slice(0, 23),
      listItems: includeItems ? 'all' : 'definitions',
    } },
    objects, relationships, evidence: [...evidence.values()].sort((a, b) => a.key.localeCompare(b.key)),
    coverage: { status: gaps.length ? 'partial' : 'retrievedWithinScope', expectedAssignments: assignments.length,
      observedAssignments: assignments.filter(observed).length, metadataOnlyAssignments: assignments.filter(a => a.metadataOnly).length,
      assignmentsWithV4Metadata: stats.assignmentsEnriched, confirmedCurrentAssignments: assignments.filter(a => a.status === 'resolved').length,
      assignments, requiresAdminReview: true, listsKnown: stats.listsKnown, ...(includeItems ? { listTreesResolved: selected.filter(obj => obj.type === 'list' && obj.definition.itemsComplete).length } : {}),
    },
    gaps: gaps.map(gap => ({ ...gap, key: createHash('sha256').update(gap.key).digest('hex').slice(0, 20) })).sort((a, b) => a.key.localeCompare(b.key)),
  };
}
async function body(req: IncomingMessage): Promise<ConfigRecord> { let text = ''; for await (const chunk of req) { text += String(chunk); if (text.length > 100_000) throw new Error('Request too large'); } return record(text ? JSON.parse(text) : {}); }
function send(res: ServerResponse, code: number, data: unknown) { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); }
export async function handleConfigurationExport(req: IncomingMessage, res: ServerResponse, entity: string): Promise<void> {
  try {
    const url = new URL(req.url ?? '', 'http://local'); const path = url.pathname.slice(ROOT.length);
    if (path === '/groups' || path === '/groups/refresh') {
      const result = path.endsWith('/refresh') ? await fetchAllExpenseGroups(entity) : readExpenseGroupsFile(entity);
      return send(res, 200, { groups: (result?.groups ?? []).filter(g => g.ID).map(g => ({ id: g.ID, name: g.Name ?? g.ID })), retrievedAt: result?.retrievedAt });
    }
    if (path === '/runs' && req.method === 'GET') return send(res, 200, { runs: listRuns(entity).map(summary) });
    if (path === '/runs' && req.method === 'POST') {
      const options = optionsFrom(await body(req));
      const running = listRuns(entity).find(run => run.groupId === options.groupId && isRunning(run.state));
      if (running) return send(res, 200, view(running));
      const run = createRun(entity, options); launch(run); return send(res, 201, view(run));
    }
    const match = path.match(/^\/runs\/([a-f0-9-]+)(?:\/(pause|cancel|resume|retry|export|items|delete|skip-items|retrieve-items))?$/);
    if (!match) return send(res, 404, { error: 'Configuration export route not found' });
    const action = match[2];
    const hydrate = action === 'items' || action === 'resume' || action === 'retry' || action === 'retrieve-items' ||
      (action === 'export' && url.searchParams.get('listItems') !== 'definitions');
    let run = loadRun(entity, match[1], hydrate); if (!run) return send(res, 404, { error: 'Configuration export run not found' });
    if (!action) return send(res, 200, view(run));
    if (action === 'delete') {
      // Delete removes the run and everything it persisted. It refuses only while
      // the run is still writing, because the worker would recreate the folder it
      // is checkpointing into; cancel first, then delete.
      if (isRunning(run.state)) return send(res, 409, { error: 'Cancel the run before deleting it.' });
      const directory = join(dir(entity), run.id);
      // Drop the in-memory copy first so a stale view cannot resurrect it.
      active.delete(activeKey(entity, run.id));
      try {
        rmSync(directory, { recursive: true, force: true });
      } catch (error) {
        return send(res, 500, { error: `Could not delete the run folder: ${error instanceof Error ? error.message : String(error)}` });
      }
      return send(res, 200, { deleted: run.id });
    }
    if (action === 'items') {
      const listId = url.searchParams.get('listId') ?? ''; const offset = bounded(url.searchParams.get('offset'), 0, 0, 10000000);
      const items = Object.values(run.objects).filter(obj => obj.type === 'listItem' && sameId(str(obj.definition.listId), listId)).sort((a, b) => Number(a.definition.level) - Number(b.definition.level) || a.name.localeCompare(b.name));
      return send(res, 200, { items: items.slice(offset, offset + 100), total: items.length });
    }
    if (action === 'export') {
      if (isRunning(run.state)) return send(res, 409, { error: 'Pause the run or wait for completion to export a stable revision.' });
      if (Number(url.searchParams.get('revision')) !== run.revision) return send(res, 409, { error: 'The run has changed. Review the latest revision before exporting.' });
      const pkg = exportPackage(run, url.searchParams.get('listItems') !== 'definitions', url.searchParams.get('sourceReferences') === 'true');
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="${configurationFileName(run.groupName, run.startedAt, run.entityId)}"` }); res.end(JSON.stringify(pkg, null, 2)); return;
    }
    if (action === 'pause' || action === 'cancel') {
      if (isRunning(run.state)) { run.state = action === 'pause' ? 'pausing' : 'cancelling'; save(run); }
      else if (action === 'cancel' && run.state !== 'finished') { run.state = 'cancelled'; save(run); }
      return send(res, 200, view(run));
    }
    if (isRunning(run.state)) return send(res, 409, { error: 'Run is already active' });
    if ([...active.values()].some(other => other.entityId === entity && other.groupId === run.groupId && other.id !== run.id)) return send(res, 409, { error: 'Another run is active for this group' });
    const updates = await body(req);
    if ((action === 'skip-items' || action === 'retrieve-items') && updates.revision !== undefined && updates.revision !== run.revision) {
      return send(res, 409, { error: 'Run revision changed.' });
    }
    if (action === 'skip-items') {
      if (run.state !== 'paused' && run.state !== 'interrupted') return send(res, 409, { error: 'Pause the run first.' });
      skipItems(run);
      save(run);
      return send(res, 200, view(run));
    }
    if (action === 'retrieve-items') {
      if (updates.mode !== 'saved' && updates.mode !== 'fresh') throw new Error('Choose saved items or a fresh download.');
      if (run.pending.length) return send(res, 409, { error: 'Finish the pending tasks or skip remaining items first.' });
      run.options.maxRequests = Math.max(run.options.maxRequests, bounded(updates.maxRequests, run.options.maxRequests, 1, 1000000));
      const id = canonicalUuid(str(updates.listId));
      if (updates.mode === 'fresh' && (savedTasks(run, id).length || run.objects[objectKey('list', id)]?.definition.itemsComplete)) {
        run = freshItemRun(run, id);
      }
      downloadItems(run, id, updates.mode);
      if (!run.pending.length) {
        save(run);
        return send(res, 200, view(run));
      }
      launch(run);
      return send(res, 200, view(run));
    }
    run.options.maxRequests = Math.max(run.options.maxRequests, bounded(updates.maxRequests, run.options.maxRequests, 1, 1000000));
    run.options.maxReports = Math.max(run.options.maxReports, bounded(updates.maxReports, run.options.maxReports, 1, 5000));
    const previousLookback = run.options.lookbackDays;
    run.options.lookbackDays = Math.max(previousLookback, bounded(updates.lookbackDays, previousLookback, 1, 3650));
    if (run.options.scanReports && run.options.lookbackDays > previousLookback) {
      queueReportSearches(run, previousLookback);
    }
    if (action === 'retry') { run.pending.push(...run.failed); run.failed = []; }
    scheduleReports(run);
    launch(run); return send(res, 200, view(run));
  } catch (error) { send(res, 400, { error: error instanceof Error ? error.message : 'Configuration export request failed' }); }
}

export const configurationExportTest = { freshItemRun, downloadItems, skipItems, createRun, summary, view, exportPackage, processTask, scheduleReports, queueReportSearches, execute, optionsFrom };
