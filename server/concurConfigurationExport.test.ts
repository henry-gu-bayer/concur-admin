import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeJsonSnapshot } from './snapshotFiles';
import { addExpenseType, addObject, attachFields, assignment } from './configExportGraph';
import { configurationExportTest as runner, handleConfigurationExport } from './concurConfigurationExport';
import * as sources from './configExportSources';
import { localRoutePolicy } from './httpSafety';
import type { ConfigExportOptions } from '../src/configurationExportTypes';

let directory: string;
const options: ConfigExportOptions = { groupId: 'legacy-group', lookbackDays: 90, maxReports: 10, maxRequests: 100, candidateCountry: '', scanReports: true, listItems: true, refresh: false, reportIds: [] };
const g = { ID: 'legacy-group', Name: 'Bayer Austria', AttendeeListFormID: 'excluded-attendee-form', Policies: [{ ID: 'legacy-policy', Name: 'Travel', ExpenseTypes: [{ Code: 'HOTEL', Name: 'Hotel' }, { Code: 'MEALS', Name: 'Meals' }] }], PaymentTypes: [{ ID: 'CASH', Name: 'Cash', IsDefault: true }], AttendeeTypes: [{ Code: 'GUEST', Name: 'Guest' }] };
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'configuration-export-'));
  vi.stubEnv('DATA_DIR', directory);
  writeJsonSnapshot(join(directory, 'us-uat', 'expense-groups.json'), { retrievedAt: '2026-12-24T00:00:00Z', groups: [g] });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(directory, { recursive: true, force: true }); });

/**
 * Drives the real handler so a delete is exercised end to end: the route match,
 * the running guard, the folder removal and the response body. A unit test on a
 * helper would miss the route regex, which is where a typo breaks the feature.
 */
async function route(path: string, body = '{}') {
  // `body()` reads the request with `for await`, so the fake needs an async
  // iterator rather than emitted events.
  const req = { method: 'POST', url: `/api/local/configuration-exports${path}`, headers: {}, destroy: vi.fn(), async *[Symbol.asyncIterator]() { yield Buffer.from(body); } };
  const res = { status: 0, body: undefined as unknown, writeHead: vi.fn((code: number) => { res.status = code; }), end: vi.fn((text: string) => { res.body = JSON.parse(text); }) };
  await handleConfigurationExport(req as unknown as IncomingMessage, res as unknown as ServerResponse, 'us-uat');
  return res;
}

/** Start a run the way the UI does, so it is active and persisted like a real one. */
async function startRun(): Promise<{ id: string; folder: string }> {
  const res = await route('/runs', JSON.stringify({ groupId: options.groupId, scanReports: false, listItems: false }));
  const id = (res.body as { id?: string }).id;
  if (!id) throw new Error(`The run was not created: ${JSON.stringify(res.body)}`);
  return { id, folder: join(directory, 'us-uat', 'configuration-exports', id) };
}

describe('configuration export discovery', () => {
  it('names the download for the group, environment and run date', async () => {
    const run = runner.createRun('us-uat', options);
    run.state = 'paused';
    run.startedAt = '2026-12-24T08:00:00Z';
    writeJsonSnapshot(join(directory, 'us-uat', 'configuration-exports', run.id, 'run.json'), run);
    const req = { method: 'GET', url: `/api/local/configuration-exports/runs/${run.id}/export?revision=${run.revision}&listItems=definitions` };
    const res = { writeHead: vi.fn(), end: vi.fn() };
    await handleConfigurationExport(req as IncomingMessage, res as unknown as ServerResponse, 'us-uat');
    expect(res.writeHead).toHaveBeenCalledWith(200, expect.objectContaining({
      'Content-Disposition': 'attachment; filename="bayer-austria-us-uat-2026-12-24.json"',
    }));
    expect(JSON.parse(res.end.mock.calls[0][0]).source.entityId).toBe('us-uat');
  });

  it('uses approved group reports by type, inspects the newest shared report once and skips covered pages', async () => {
    const run = runner.createRun('us-uat', { ...options, candidateCountry: 'AT' });
    const searches = run.pending.filter(task => task.kind === 'report-search');
    expect(run.pending.some(task => task.kind === 'report-search')).toBe(true);
    // The per-user discovery path is gone: nothing queues a user scan.
    expect(run.pending.some(task => task.kind === ('membership' as string) || task.kind === ('reports' as string))).toBe(false);
    expect(searches.map(task => new URLSearchParams(task.path!.split('?')[1]).get('expenseTypeCode'))).toEqual(['HOTEL', 'MEALS']);
    // Each type starts with a one-record probe of the narrowest window.
    expect(searches.every(task => task.probe && task.windowDays === 7 && new URLSearchParams(task.path!.split('?')[1]).get('limit') === '1')).toBe(true);
    const params = new URLSearchParams(searches[0].path!.split('?')[1]);
    expect(Object.fromEntries(params)).toMatchObject({
      user: 'ALL', approvalStatusCode: 'A_APPR', expenseGroupConfigID: g.ID, countryCode: 'AT', limit: '1',
      modifiedDateBefore: run.startedAt.slice(0, 23),
      modifiedDateAfter: new Date(Date.parse(run.startedAt) - 7 * 86400000).toISOString().slice(0, 23),
    });
    const sample = { ID: 'shared', OwnerLoginID: 'test@example.test', PolicyID: 'legacy-policy', ApprovalStatusCode: 'A_APPR', Country: 'AT', LastModifiedDate: run.startedAt };
    const json = vi.fn(async (path: string): Promise<unknown> => {
      if (path.includes('/expense/reports?')) return {
        Items: [{ ...sample, ID: 'earlier', LastModifiedDate: params.get('modifiedDateAfter') }, sample,
          { ...sample, ID: 'pending', ApprovalStatusCode: 'A_PEND' }, { ...sample, ID: 'foreign', Country: 'DE' }],
        NextPage: 'https://example.test/api/v3.0/expense/reports?offset=100',
      };
      if (path.includes('identity/v4/Users?')) return { Resources: [{ id: 'owner', userName: sample.OwnerLoginID }] };
      if (path.includes('/groupconfigs')) return { hierarchyNodeId: g.ID, policies: [{ policyId: 'legacy-policy', policyName: 'Travel' }] };
      if (path.endsWith('/reports/shared')) return { hierarchyNodeId: g.ID, policyId: 'legacy-policy', reportFormId: 'header' };
      if (path.includes('/expense/entries?')) return { Items: ['HOTEL', 'MEALS'].map(code => ({ ExpenseTypeCode: code, ExpenseID: code, FormID: 'entry' })) };
      if (path.endsWith('/formFields')) return [{ fieldId: 'Custom11', listId: 'cost-centers' }];
      throw new Error(path);
    });
    const source = { json, xml: vi.fn() };
    const process = async (task: typeof run.pending[number]) => {
      await runner.processTask(run, task, source);
      run.pending = run.pending.filter(item => item !== task);
    };
    for (const search of searches) await process(search);
    // Each probe returned records, so it queued the full page for the same window.
    const pages = run.pending.filter(task => task.kind === 'report-page' && task.expenseTypeKey);
    expect(pages.map(task => task.windowDays)).toEqual([7, 7]);
    for (const page of pages) await process(page);
    expect(Object.keys(run.reports)).toEqual(['earlier', 'shared']);
    expect(json).toHaveBeenCalledTimes(4);
    runner.scheduleReports(run);
    const inspect = run.pending.find(task => task.kind === 'inspect')!;
    expect(inspect.reportId).toBe('shared');
    await process(inspect);
    await process(run.pending.find(task => task.kind === 'entries')!);
    for (const task of run.pending.filter(task => task.kind === 'fields' || task.kind === 'report-page')) await process(task);
    runner.scheduleReports(run);
    expect(run.pending.some(task => task.kind === 'inspect')).toBe(false);
    expect(json.mock.calls.filter(([path]) => path.includes('/expense/reports?'))).toHaveLength(4);
    expect(json.mock.calls.filter(([path]) => path.includes('identity/v4/Users?'))).toHaveLength(1);
    expect(runner.summary(run)).toMatchObject({ reportsInspected: 1, reportsAccepted: 1, assignmentsObserved: 3, listsKnown: 1 });
    expect(runner.exportPackage(run, false, false).collection.scope).toMatchObject({ approvalStatusCode: 'A_APPR', countryCode: 'AT' });
  });

  it('advances the search window when a probe finds nothing, and stops once a type is covered', async () => {
    const run = runner.createRun('us-uat', options);
    const probe = run.pending.find(item => item.kind === 'report-search' && item.expenseTypeKey && item.windowDays === 7)!;
    const typeKey = probe.expenseTypeKey!;
    const empty = { json: vi.fn(async () => ({ Items: [] })), xml: vi.fn() };
    await runner.processTask(run, probe, empty);
    // No sample in 7 days: widen to 30 rather than stopping or fetching a page.
    const wider = run.pending.find(item => item.kind === 'report-search' && item.expenseTypeKey === typeKey && item.key !== probe.key)!;
    expect(wider.windowDays).toBe(30);
    expect(wider.probe).toBe(true);
    expect(new URLSearchParams(wider.path!.split('?')[1]).get('approvalStatusCode')).toBe('A_APPR');

    // A probe that does find a record asks for the full page of the same window.
    const hit = { json: vi.fn(async () => ({ Items: [{ ID: 'r1', OwnerLoginID: 'x@example.test', PolicyID: 'legacy-policy', ApprovalStatusCode: 'A_APPR' }] })), xml: vi.fn() };
    await runner.processTask(run, wider, hit);
    const page = run.pending.find(item => item.kind === 'report-page' && item.expenseTypeKey === typeKey)!;
    expect(page.windowDays).toBe(30);
    expect(page.probe).toBe(false);
    expect(new URLSearchParams(page.path!.split('?')[1]).get('limit')).toBe('100');

    // Once a type is covered, an extended lookback only queues searches for the
    // types that still have no evidence. MEALS is still uncovered, but its
    // narrowest probe is already queued, so nothing new is added for it; what
    // matters is that HOTEL (now covered) is never re-queued.
    const row = Object.values(run.assignments).find(a => a.expenseTypeKey === typeKey)!;
    row.observedFormKeys = ['observed'];
    const before = run.pending.length;
    run.options.lookbackDays = 120;
    runner.queueReportSearches(run, 90);
    const added = run.pending.slice(before);
    expect(added.every(item => !String(item.expenseTypeKey ?? '').includes('HOTEL'))).toBe(true);
    expect(run.pending.some(item => String(item.path ?? '').includes('expenseTypeCode=MEALS'))).toBe(true);
  });

  it('walks approved windows, then retries without the approval filter, then records a gap', async () => {
    const run = runner.createRun('us-uat', options);
    const empty = { json: vi.fn(async () => ({ Items: [] })), xml: vi.fn() };
    const typeKey = run.pending.find(item => item.kind === 'report-search' && item.expenseTypeKey)!.expenseTypeKey!;
    const windows: Array<{ days: number; approval: string }> = [];
    for (let step = 0; step < 20; step += 1) {
      const probe = run.pending.find(item => item.kind === 'report-search' && item.expenseTypeKey === typeKey);
      if (!probe) break;
      windows.push({ days: probe.windowDays!, approval: probe.approval! });
      await runner.processTask(run, probe, empty);
      run.pending = run.pending.filter(item => item !== probe);
    }
    // Approved windows widen first, then the same ladder runs unfiltered.
    expect(windows.map(w => `${w.approval}:${w.days}`)).toEqual([
      'approved:7', 'approved:30', 'approved:90',
      'any:7', 'any:30', 'any:90',
    ]);
    // Giving up is recorded, not silent.
    const gap = Object.values(run.gaps).find(item => item.key === `no-sample:${typeKey}`)!;
    expect(gap).toMatchObject({ retryable: false });
    expect(gap.reason).toMatch(/no report contains an entry of expense type/i);
  });

  it('keeps a form found on an unapproved report but marks it for review', async () => {
    const run = runner.createRun('us-uat', { ...options, candidateCountry: 'AT' });
    const probe = run.pending.find(item => item.kind === 'report-search' && item.expenseTypeKey && item.windowDays === 7)!;
    const typeKey = probe.expenseTypeKey!;
    const draft = { ID: 'draft', OwnerLoginID: 'x@example.test', PolicyID: 'legacy-policy', ApprovalStatusCode: 'A_PEND', Country: 'AT', LastModifiedDate: run.startedAt };
    const source = {
      json: vi.fn(async (path: string): Promise<unknown> => {
        if (path.includes('/expense/reports?')) {
          // The approved pass returns nothing; the unfiltered pass returns a draft.
          return { Items: path.includes('approvalStatusCode=A_APPR') ? [] : [draft] };
        }
        if (path.includes('identity/v4/Users?')) return { Resources: [{ id: 'owner', userName: 'x@example.test' }] };
        if (path.includes('/groupconfigs')) return { hierarchyNodeId: g.ID, policies: [{ policyId: 'legacy-policy', policyName: 'Travel' }] };
        if (path.endsWith('/reports/draft')) return { hierarchyNodeId: g.ID, policyId: 'legacy-policy', reportFormId: 'header' };
        if (path.includes('/expense/entries?')) return { Items: [{ ExpenseTypeCode: 'HOTEL', ExpenseID: 'e1', FormID: 'entry' }] };
        if (path.endsWith('/formFields')) return [{ fieldId: 'Custom11' }];
        throw new Error(path);
      }),
      xml: vi.fn(),
    };
    // Walk the approved ladder to exhaustion; it finds nothing.
    for (let step = 0; step < 3; step += 1) {
      const next = run.pending.find(item => item.kind === 'report-search' && item.expenseTypeKey === typeKey && item.approval === 'approved')!;
      await runner.processTask(run, next, source);
      run.pending = run.pending.filter(item => item !== next);
    }
    // Only then does the unfiltered ladder start, again at the narrowest window.
    const anyProbe = run.pending.find(item => item.kind === 'report-search' && item.expenseTypeKey === typeKey && item.approval === 'any')!;
    expect(anyProbe).toBeDefined();
    expect(anyProbe.windowDays).toBe(7);
    await runner.processTask(run, anyProbe, source);
    const page = run.pending.find(item => item.kind === 'report-page' && item.expenseTypeKey === typeKey && item.approval === 'any')!;
    await runner.processTask(run, page, source);
    expect(run.reports.draft.approval).toBe('any');
    runner.scheduleReports(run);
    const inspect = run.pending.find(item => item.kind === 'inspect');
    expect(inspect).toBeDefined();
    await runner.processTask(run, inspect!, source);
    const form = Object.values(run.objects).find(obj => obj.type === 'form' && obj.sourceIds.v4 === 'header')!;
    expect(form.definition.sampleApproval).toBe('not approved');
    expect(form.status).toBe('partial');
    expect(Object.values(run.gaps).some(gap => gap.key === `unapproved:${form.key}`)).toBe(true);
  });

  it('resumes a filtered page after the report limit and rejects a report from another group', async () => {
    const run = runner.createRun('us-uat', { ...options, maxReports: 1, listItems: false });
    const sample = { OwnerLoginID: 'test@example.test', PolicyID: 'legacy-policy', ApprovalStatusCode: 'A_APPR' };
    const json = vi.fn(async (path: string): Promise<unknown> => {
      if (path.includes('/expense/reports?')) {
        if (path.includes('offset=100')) return { Items: [{ ...sample, ID: 'second' }] };
        if (path.includes('expenseTypeCode=HOTEL')) return { Items: [{ ...sample, ID: 'first' }], NextPage: '/api/v3.0/expense/reports?offset=100' };
        return { Items: [] };
      }
      if (path.includes('identity/v4/Users?')) return { Resources: [{ id: 'owner', userName: sample.OwnerLoginID }] };
      if (path.includes('/groupconfigs')) return { hierarchyNodeId: g.ID, policies: [{ policyId: 'legacy-policy', policyName: 'Travel' }] };
      if (path.includes('/expensetypes')) return [];
      if (path.endsWith('/reports/first')) return { hierarchyNodeId: 'different', policyId: 'legacy-policy' };
      if (path.endsWith('/reports/second')) return { hierarchyNodeId: g.ID, policyId: 'legacy-policy', reportFormId: 'header' };
      if (path.includes('/expense/entries?')) return { Items: [{ ExpenseTypeCode: 'HOTEL', ExpenseID: 'expense', FormID: 'entry' }] };
      if (path.endsWith('/formFields')) return [{ fieldId: 'Custom11', listId: 'cost-centers' }];
      if (path.endsWith('/cost-centers')) return { id: 'cost-centers', value: 'Cost Centers' };
      throw new Error(path);
    });
    vi.spyOn(sources, 'createExportSource').mockReturnValue({ json, xml: vi.fn() });
    run.pending = run.pending.filter(task => task.kind === 'report-search' || task.kind === 'report-page');
    await runner.execute(run);
    expect(run.state).toBe('finished');
    expect(run.reportsAccepted).toBe(0);
    expect(run.gaps['report-limit']).toBeDefined();
    expect(json.mock.calls.some(([path]) => path.includes('offset=100'))).toBe(false);
    run.options.maxReports = 2;
    run.state = 'running';
    await runner.execute(run);
    expect(run.gaps['report-limit']).toBeUndefined();
    expect(run.failed).toHaveLength(0);
    expect(runner.summary(run)).toMatchObject({ reportsInspected: 2, reportsAccepted: 1, assignmentsObserved: 2, listsResolved: 1 });
    expect(json.mock.calls.filter(([path]) => path.includes('identity/v4/Users?'))).toHaveLength(1);
    expect(json.mock.calls.filter(([path]) => path.includes('/expense/entries?'))).toHaveLength(1);
  });

  it('keeps known report IDs available without starting a report search', () => {
    const run = runner.createRun('us-uat', { ...options, scanReports: false, reportIds: ['sample'] });
    expect(run.pending.filter(task => task.kind.includes('report'))).toMatchObject([{ kind: 'known-report', reportId: 'sample' }]);
  });

  it('shows a cached list name for an unresolved reference without changing the export', () => {
    const run = runner.createRun('us-uat', options);
    const id = 'aabbccdd-1122-3344-5566-77889900aabb';
    run.objects.list = { key: 'list', type: 'list', name: id, sourceIds: { v4: id }, definition: {}, observations: [], status: 'unresolved' };
    writeJsonSnapshot(join(directory, 'us-uat', 'lists.json'), { lists: [{ id: id.replaceAll('-', '').toUpperCase(), value: 'Cost Centers' }] });
    expect(runner.view(run).objects.find(item => item.key === 'list')).toMatchObject({ name: 'Cost Centers', status: 'unresolved' });
    expect(run.objects.list.name).toBe(id);
  });
  it('discovers only in-scope forms and reconciles policy IDs through a matching report', async () => {
    const run = runner.createRun('us-uat', options);
    const json = vi.fn(async (path: string): Promise<unknown> => {
      if (path.includes('/groupconfigs')) return { hierarchyNodeId: 'v4-group', groupName: 'Bayer Austria', policies: [{ policyId: 'v4-policy', policyName: 'Travel' }], paymentTypes: [{ paymentTypeId: 'CASH', paymentTypeName: 'Cash' }], attendeeTypes: [{ attendeeTypeCode: 'GUEST', attendeeTypeName: 'Guest' }] };
      if (path.includes('expensegroupconfigurations')) return { Items: [g] };
      if (path.includes('/context/TRAVELER/reports/old')) return { hierarchyNodeId: 'other-group', policyId: 'v4-policy', reportFormId: 'wrong-header' };
      if (path.includes('/context/TRAVELER/reports/sample')) return { hierarchyNodeId: 'v4-group', policyId: 'v4-policy', reportFormId: 'header', allocationFormId: 'excluded-allocation' };
      if (path.includes('/expense/entries')) return { Items: [{ ID: 'entry-v3', ExpenseID: 'expense-v4', ExpenseTypeCode: 'HOTEL', FormID: 'entry-form' }, { ID: 'second-v3', ExpenseID: 'second-v4', ExpenseTypeCode: 'MEALS', FormID: 'entry-form' }] };
      if (path.endsWith('/formFields')) return [{ formFieldId: 'field-v4', fieldId: 'custom01', fieldName: 'Cost Center', controlType: 'List', listId: 'list-1', listLevel: 1 }];
      if (path.endsWith('/list-1')) return { id: 'list-1', value: 'Cost Centers', levelCount: 2, displayFormat: '(CODE) TEXT' };
      if (path.includes('/list-1/children')) return { content: [{ id: 'shared', value: 'Austria', code: 'AT', lists: [{ id: 'list-1', hasChildren: true }] }] };
      if (path.includes('/list-1/items/shared/children')) return { content: [{ id: 'finance', value: 'Finance', code: '1000', hasChildren: false }] };
      throw new Error(`Unexpected request: ${path}`);
    });
    const xml = vi.fn(async (path: string): Promise<string> => path.includes('/Forms/RPTINFO') ? '<FormDataList><FormData><Name>AT Header</Name><FormId>header</FormId></FormData></FormDataList>' : '<FormDataList><FormData><Name>AT Entry</Name><FormId>entry-form</FormId></FormData></FormDataList>');
    const source = { json, xml };
    for (const task of run.pending.filter(task => task.kind === 'catalogue')) await runner.processTask(run, task, source);
    expect(xml.mock.calls.map(call => call[0])).toEqual(expect.arrayContaining([expect.stringContaining('RPTINFO'), expect.stringContaining('ENTRYINFO')]));
    // The inspect task now establishes the v4 group mapping itself, since the
    // user-discovery path that used to do it is gone.
    await runner.processTask(run, { key: 'old', kind: 'inspect', userId: 'user-1', loginId: 'test@example.test', reportId: 'old', policyV3: 'legacy-policy' }, source);
    expect(run.groupV4Id).toBe('v4-group');
    expect(run.reportsAccepted).toBe(0);    await runner.processTask(run, { key: 'sample', kind: 'inspect', userId: 'user-1', loginId: 'test@example.test', reportId: 'sample', policyV3: 'legacy-policy' }, source);
    expect(run.reportsAccepted).toBe(1);
    const entries = run.pending.find(task => task.kind === 'entries')!;
    await runner.processTask(run, entries, source);
    const forms = Object.values(run.objects).filter(item => item.type === 'form');
    expect(forms.map(form => form.name).sort()).toEqual(['AT Entry', 'AT Header']);
    expect(Object.values(run.objects).filter(item => item.type === 'policy')).toHaveLength(1);
    expect(Object.values(run.assignments)).toHaveLength(3);
    expect(Object.values(run.assignments).filter(row => row.formKeys.length)).toHaveLength(3);
    for (const task of run.pending.filter(task => task.kind === 'fields')) await runner.processTask(run, task, source);
    expect(Object.values(run.objects).filter(item => item.type === 'list')).toHaveLength(1);
    await runner.processTask(run, run.pending.find(task => task.kind === 'list')!, source);
    expect(run.pending.some(task => task.kind === 'list-items')).toBe(false);
    runner.downloadItems(run, 'list-1', 'fresh');
    await runner.processTask(run, run.pending.find(task => task.kind === 'list-items')!, source);
    await runner.processTask(run, run.pending.find(task => task.kind === 'list-items' && task.parentId === 'shared')!, source);
    expect(json.mock.calls.some(([path]) => path.includes('/list-1/items/shared/children'))).toBe(true);
    const pkg = runner.exportPackage(run, true, false);
    expect(pkg.evidence.length).toBeGreaterThan(0);
    expect(pkg.relationships.every(edge => edge.evidenceRefs.every(ref => pkg.evidence.some(item => item.key === ref)))).toBe(true);
    expect(pkg.objects.filter(item => item.type === 'listItem')).toHaveLength(2);
    expect(pkg.objects.filter(item => item.type === 'form')).toHaveLength(2);
    expect(pkg.objects.some(item => Object.values(item.sourceIds).includes('excluded-attendee-form'))).toBe(false);
    expect(pkg.objects.some(item => Object.values(item.sourceIds).includes('excluded-allocation'))).toBe(false);
    expect(JSON.stringify(pkg)).not.toContain('test@example.test');
    expect(JSON.stringify(pkg)).not.toContain('expense-v4');
    const keys = new Set(pkg.objects.map(item => item.key));
    expect(pkg.relationships.every(edge => keys.has(edge.from) && keys.has(edge.to))).toBe(true);
    expect(runner.exportPackage(run, false, false).objects.every(item => item.type !== 'listItem')).toBe(true);
  });
  it('retains a field metadata conflict rather than silently collapsing source variants', async () => {
    const run = runner.createRun('us-uat', options);
    const { addObject, attachFields } = await import('./configExportGraph');
    const form = addObject(run, 'form', 'form:one', 'Form', { v4: 'one' }, { formType: 'expenseEntry' }, 'Report', 'partial');
    attachFields(run, form, [{ fieldId: 'custom01', listId: 'list1', controlType: 'List' }], 'Form Fields v4');
    attachFields(run, form, [{ fieldId: 'custom01', listId: 'list2', controlType: 'List' }], 'Form Fields v4');
    const field = Object.values(run.objects).find(obj => obj.type === 'formField')!;
    expect(field.status).toBe('conflict');
    expect(field.observations).toHaveLength(2);
    expect(Object.values(run.edges).filter(edge => edge.type === 'fieldList')).toHaveLength(2);
  });
  it('builds a list item tree from the local snapshot instead of re-walking the API', async () => {
    // The Lists workspace stores every item of a list it has opened. Re-fetching
    // the same tree for an export costs hundreds of /children pages for data the
    // machine already holds.
    const run = runner.createRun('us-uat', options);
    const listId = 'aabbccdd-1122-3344-5566-77889900aabb';
    const { itemsFilePath } = await import('./concurListItems');
    writeJsonSnapshot(itemsFilePath('us-uat', listId), {
      listId, retrievedAt: '2026-12-01T00:00:00.000Z', count: 2, truncated: false, maxLevel: 2, complete: true,
      items: [
        { id: 'item-root', value: 'Austria', code: 'AT', parentId: null, level: 1, hasChildren: true },
        { id: 'item-child', value: 'Finance', code: '1000', parentId: 'item-root', level: 2, hasChildren: false },
      ],
    });
    const source = { json: vi.fn(async () => { throw new Error('the API must not be called'); }), xml: vi.fn() };
    await runner.processTask(run, { kind: 'list-items', key: 'list-items:' + listId + ':root', listId, level: 1, path: '/list/v4/lists/x/children' } as never, source as never);

    expect(source.json).not.toHaveBeenCalled();
    const items = Object.values(run.objects).filter(obj => obj.type === 'listItem');
    expect(items).toHaveLength(2);
    const child = items.find(item => item.sourceIds.v4 === 'item-child')!;
    expect(child.definition.parentId).toBe('item-root');
    expect(child.definition.level).toBe(2);
    // The parent link is recorded, so the tree renders correctly in the UI.
    expect(Object.values(run.edges).some(edge => edge.type === 'listItemParent')).toBe(true);
    // No child task was queued, because nothing is left to fetch.
    expect(run.pending.some(task => task.kind === 'list-items' && task.parentId)).toBe(false);
  });

  it('falls back to the API when the local snapshot is incomplete', async () => {
    const run = runner.createRun('us-uat', options);
    const listId = 'bbccddee-2233-4455-6677-8899aabbccdd';
    const { itemsFilePath } = await import('./concurListItems');
    writeJsonSnapshot(itemsFilePath('us-uat', listId), {
      listId, retrievedAt: '2026-12-01T00:00:00.000Z', count: 1, truncated: false, maxLevel: 1, complete: false,
      items: [{ id: 'item-partial', value: 'Partial', parentId: null, level: 1 }],
    });
    const source = { json: vi.fn(async () => ({ content: [{ id: 'item-live', value: 'Live', parentId: null, level: 1 }] })), xml: vi.fn() };
    await runner.processTask(run, { kind: 'list-items', key: 'list-items:' + listId + ':root', listId, level: 1, path: '/list/v4/lists/x/children' } as never, source as never);

    expect(source.json).toHaveBeenCalledTimes(1);
    expect(Object.values(run.objects).some(obj => obj.type === 'listItem' && obj.sourceIds.v4 === 'item-live')).toBe(true);
  });

  it.each([5, 500])('bounds report probes to the configured %i days', async days => {
    const run = runner.createRun('us-uat', { ...options, lookbackDays: days });
    const source = { json: vi.fn(async () => ({ Items: [] })), xml: vi.fn() };
    const type = run.pending.find(task => task.kind === 'report-search')!.expenseTypeKey;
    const windows = [];
    for (let count = 0; count < 12; count++) {
      const task = run.pending.find(item => item.kind === 'report-search' && item.expenseTypeKey === type);
      if (!task) break;
      windows.push(task.windowDays);
      run.pending = run.pending.filter(item => item !== task);
      await runner.processTask(run, task, source);
    }
    expect(windows).toEqual(days === 5 ? [5, 5] : [7, 30, 90, 365, 500, 7, 30, 90, 365, 500]);
    expect(runner.optionsFrom({}).lookbackDays).toBe(500);
  });

  it('skips paused item tasks without losing pages and reuses the saved cursor only for the selected list', async () => {
    const run = runner.createRun('us-uat', options);
    run.pending = [];
    const id = 'list-1';
    const list = addObject(run, 'list', 'list:' + id, 'Cost centers', { v4: id }, { id, levelCount: 2 }, 'Lists v4');
    const other = addObject(run, 'list', 'list:other', 'Other', { v4: 'other' }, { id: 'other' }, 'Lists v4');
    runner.downloadItems(run, id, 'fresh');
    const root = run.pending.shift()!;
    await runner.processTask(run, root, { json: vi.fn(async () => ({ content: [{ id: 'root-item', hasChildren: true }] })), xml: vi.fn() });
    run.state = 'paused';
    run.itemCount = 1;
    const folder = join(directory, 'us-uat', 'configuration-exports', run.id);
    const checkpoint = join(folder, 'run.json');
    writeJsonSnapshot(checkpoint, { ...run, objects: { [list.key]: list, [other.key]: other }, edges: {} });
    expect(runner.exportPackage(run, false, false).gaps.some(gap => gap.stage === 'Collection')).toBe(false);
    const result = await route('/runs/' + run.id + '/skip-items');
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ state: 'finished', pending: 0, itemCount: 1, listsResolved: 2 });
    const saved = JSON.parse(readFileSync(checkpoint, 'utf8'));
    expect(saved.itemPages).toEqual(run.itemPages);
    expect(saved.skippedItems).toHaveLength(1);
    expect(saved.objects[list.key].definition.itemStatus).toBe('partial');
    const restarted = runner.freshItemRun(saved, id);
    runner.downloadItems(restarted, id, 'fresh');
    expect(restarted.id).not.toBe(saved.id);
    expect(restarted.pending).toMatchObject([{ listId: id, level: 1 }]);
    expect(restarted.itemPages).toHaveLength(0);
    expect(saved.itemPages).toHaveLength(1);
    const next = runner.createRun('us-uat', options);
    next.pending = [];
    next.objects[list.key] = list;
    next.objects[other.key] = other;
    runner.downloadItems(next, id, 'saved');
    expect(next.pending).toMatchObject([{ listId: id, parentId: 'root-item' }]);
    expect(next.itemPages).toEqual(run.itemPages);
    expect(next.objects['listItem:list-1:root-item']).toBeDefined();
    expect(next.objects[other.key].definition.itemsComplete).toBeUndefined();
    const fresh = runner.createRun('us-uat', options);
    fresh.pending = [];
    fresh.objects[list.key] = { ...list, definition: { id, levelCount: 2 } };
    runner.downloadItems(fresh, id, 'fresh');
    expect(fresh.pending).toMatchObject([{ listId: id, level: 1 }]);
    expect(fresh.itemPages).toHaveLength(0);
  });

  it('only reuses v4 field responses for an identical report, expense and assignment', async () => {
    const run = runner.createRun('us-uat', options);
    const form = addObject(run, 'form', 'form:entry', 'Entry', { v3: 'entry' }, { formType: 'expenseEntry' }, 'Entries v3');
    const source = { json: vi.fn(async () => [{ fieldId: 'Custom11', listId: 'cost-centers' }]), xml: vi.fn() };
    const task = { kind: 'fields' as const, key: 'fields:hotel', formKey: form.key, reportId: 'r1', expenseId: 'e1' };
    await runner.processTask(run, task, source);
    await runner.processTask(run, task, source);
    expect(source.json).toHaveBeenCalledTimes(1);
    await runner.processTask(run, { ...task, expenseId: 'e2' }, source);
    await runner.processTask(run, { ...task, reportId: 'r2' }, source);
    await runner.processTask(run, { ...task, key: 'fields:meals' }, source);
    run.options.refresh = true;
    await runner.processTask(run, task, source);
    expect(source.json).toHaveBeenCalledTimes(5);
  });

  it('defaults to definitions only, so a run does not walk list items', () => {
    // A legacy bulk preference must not trigger an item walk.
    expect(runner.optionsFrom({ groupId: 'legacy-group' }).listItems).toBe(false);
    expect(runner.optionsFrom({ groupId: 'legacy-group', listItems: true }).listItems).toBe(false);
  });
  it('defaults the API request budget high enough for the search ladder', () => {
    // The ladder probes up to eight windows per uncovered expense type before
    // falling back, so a low default would pause most runs part-way through.
    const parsed = runner.optionsFrom({ groupId: 'legacy-group' });
    expect(parsed.maxRequests).toBe(10_000);
    // An explicit value still wins. A value outside the range falls back to the
    // default rather than being clamped, which is the existing bounded() rule.
    expect(runner.optionsFrom({ groupId: 'legacy-group', maxRequests: 42 }).maxRequests).toBe(42);
    expect(runner.optionsFrom({ groupId: 'legacy-group', maxRequests: 5_000_000 }).maxRequests).toBe(10_000);
  });
  it('marks a defined but unnamed form field instead of exposing its internal key', async () => {
    // An enabled field has a fieldName; a field that is defined but not enabled
    // on the form returns null for both fieldName and fieldSequence. Falling back
    // to the object key leaked `formField:form%3A…` into the UI.
    const run = runner.createRun('us-uat', options);
    const { UNNAMED_OBJECT, addObject, attachFields } = await import('./configExportGraph');
    const form = addObject(run, 'form', 'form:expenseEntry:abc', 'Entry form', { v4: 'abc' }, { formType: 'expenseEntry' }, 'Report', 'partial');
    attachFields(run, form, [
      { fieldId: 'taxAuthorityId1', formFieldId: 'ff-1', fieldName: null, fieldSequence: null, controlType: 'Picklist' },
      { fieldId: 'custom01', formFieldId: 'ff-2', fieldName: 'Cost Center', fieldSequence: 3, controlType: 'List' },
    ], 'Form Fields v4');
    const fields = Object.values(run.objects).filter(obj => obj.type === 'formField');
    const unnamed = fields.find(field => field.sourceIds.fieldId === 'taxAuthorityId1')!;
    expect(unnamed.name).toBe(UNNAMED_OBJECT);
    expect(unnamed.name).not.toContain('formField:');
    // The readable field ID stays available for the UI to show.
    expect(unnamed.sourceIds.fieldId).toBe('taxAuthorityId1');
    // A named sibling is unaffected.
    expect(fields.find(field => field.sourceIds.fieldId === 'custom01')!.name).toBe('Cost Center');
  });
  it('replaces the unnamed marker once a later observation supplies a name', async () => {
    const run = runner.createRun('us-uat', options);
    const { UNNAMED_OBJECT, addObject, attachFields } = await import('./configExportGraph');
    const form = addObject(run, 'form', 'form:expenseEntry:def', 'Entry form', { v4: 'def' }, { formType: 'expenseEntry' }, 'Report', 'partial');
    attachFields(run, form, [{ fieldId: 'taxAuthorityId1', formFieldId: 'ff-9', fieldName: null }], 'Form Fields v4');
    const field = Object.values(run.objects).find(obj => obj.type === 'formField')!;
    expect(field.name).toBe(UNNAMED_OBJECT);
    attachFields(run, form, [{ fieldId: 'taxAuthorityId1', formFieldId: 'ff-9', fieldName: 'Tax Authority' }], 'Form Fields v4');
    expect(field.name).toBe('Tax Authority');
  });
  it('records why a v4-only expense type cannot be searched instead of skipping it silently', () => {
    // FXINC and friends are absent from the v3 group catalogue, and Reports v3
    // filters on the v3 code. Probing the US production tenant returned HTTP 200
    // with no records, so searching them is pointless — but the assignment must
    // still explain itself.
    const run = runner.createRun('us-uat', options);
    const policy = Object.values(run.objects).find(obj => obj.type === 'policy')!;
    addExpenseType(run, policy, { expenseTypeId: 'FXINC', expenseTypeName: 'Daily Allowance (Incidentals)' }, 'v4');
    const typeKey = Object.values(run.objects).find(obj => obj.type === 'expenseType' && obj.sourceIds.v4 === 'FXINC')!.key;
    run.pending = [];
    runner.queueReportSearches(run);

    // No probe is queued, because the v3 search cannot express this type.
    expect(run.pending.some(task => task.expenseTypeKey === typeKey)).toBe(false);
    const gap = Object.values(run.gaps).find(item => item.key === `v4-only:${typeKey}`)!;
    expect(gap).toMatchObject({ retryable: false, stage: 'Find approved reports' });
    expect(gap.reason).toMatch(/exists only in v4 \(FXINC\)/);
    expect(gap.reason).toMatch(/cannot be discovered from a sample/);
  });

  it('marks a v1.1 form field legacy and explains it once per form', () => {
    // v1.1 returns Concur's built-in fields; v4 never returns them, so the
    // missing metadata is final rather than a gap worth retrying.
    const run = runner.createRun('us-uat', options);
    const form = addObject(run, 'form', 'form:legacy', 'Entry form', { v3: 'legacy' }, { formType: 'expenseEntry' }, 'Report', 'partial');
    attachFields(run, form, [
      { Id: 'Description', Label: 'BusinessPurpose' },
      { Id: 'PatKey', Label: 'PaymentType' },
    ], 'Expense Form Fields v1.1');

    const fields = Object.values(run.objects).filter(obj => obj.type === 'formField');
    expect(fields).toHaveLength(2);
    expect(fields.every(field => field.status === 'legacy')).toBe(true);
    // One aggregated note, not one per field.
    const notes = Object.values(run.gaps).filter(gap => gap.key === `legacy-fields:${form.key}`);
    expect(notes).toHaveLength(1);
    expect(notes[0].reason).toMatch(/2 built-in fields/);
    expect(notes[0].retryable).toBe(false);
  });

  it('records a gap when a form is only known from the expense-type override', async () => {
    const run = runner.createRun('us-uat', options);
    const type = Object.values(run.objects).find(obj => obj.type === 'expenseType' && obj.sourceIds.v3Code)!;
    type.sourceIds.v4 = 'v4-type';
    const row = assignment(run, Object.values(run.objects).find(obj => obj.type === 'policy')!.key, type.key);
    const source = { json: vi.fn(async () => [{ fieldId: 'custom09', fieldName: 'Something' }]), xml: vi.fn() };
    await runner.processTask(run, {
      kind: 'override-fields', key: 'override', assignmentKey: row.key,
      expenseTypeKey: type.key, policyKey: row.policyKey, reportId: 'r1', expenseId: 'e1',
    } as never, source as never);

    const gap = Object.values(run.gaps).find(item => item.key === `override:${row.key}`)!;
    expect(gap).toMatchObject({ retryable: false, stage: 'Form fields' });
    expect(gap.reason).toMatch(/no form ID was returned/i);
  });

  it('treats v4 as authoritative for a group object, with the v3 id as a cross-reference', async () => {
    // v3 and v4 identify a payment type differently (`gWj…` vs `1032`), so the
    // pairing is a name match. That is a cross-reference on a complete object,
    // not a defect: v4 is the newer API and its definition is what a recreated
    // configuration would use. The real run does v3 first, then v4.
    const { addGroupCatalogue } = await import('./configExportGraph');
    const run = runner.createRun('us-uat', options);
    addGroupCatalogue(run, run.groupId, run.groupName, {
      ID: run.groupId,
      PaymentTypes: [{ ID: 'gWjlegacyIbcp', Name: 'IBCP' }],
    }, 'v3');
    const payment = Object.values(run.objects).find(obj => obj.type === 'paymentType' && obj.name === 'IBCP')!;
    expect(payment.status).toBe('resolved');

    addGroupCatalogue(run, run.groupId, run.groupName, {
      hierarchyNodeId: run.groupId,
      paymentTypes: [{ paymentTypeId: '1032', paymentTypeName: 'IBCP' }],
    }, 'v4');
    // Both ids are kept, and the v4 arrival does not demote the object.
    expect(payment.sourceIds).toMatchObject({ v3: 'gWjlegacyIbcp', v4: '1032' });
    expect(payment.status).toBe('resolved');
    expect(payment.definition.versionMapping).toBe('candidate');
    // The mapping is a cross-reference, so it is not a coverage gap.
    expect(Object.values(run.gaps).some(gap => gap.key === `mapping:${payment.key}`)).toBe(false);
  });

  it('marks a v3-only object partial, because the v3/v4 pairing is unconfirmed', async () => {
    // v4 arrives and only a name links it to the v3 object; nothing newer
    // confirms the v3 definition, so the pairing stays pending.
    const { addGroupCatalogue } = await import('./configExportGraph');
    const run = runner.createRun('us-uat', options);
    addGroupCatalogue(run, run.groupId, run.groupName, {
      ID: run.groupId,
      PaymentTypes: [{ ID: 'gWjlegacyCheque', Name: 'Cheque' }],
    }, 'v3');
    const cheque = Object.values(run.objects).find(obj => obj.type === 'paymentType' && obj.name === 'Cheque')!;
    expect(cheque.status).toBe('resolved');

    // A v4 catalogue that lists the same name, which is what makes the pairing
    // a candidate rather than an exact id match.
    addGroupCatalogue(run, run.groupId, run.groupName, {
      hierarchyNodeId: run.groupId,
      paymentTypes: [{ paymentTypeId: 'CHEQUE', paymentTypeName: 'Cheque' }],
    }, 'v4');
    expect(cheque.sourceIds).toMatchObject({ v3: 'gWjlegacyCheque', v4: 'CHEQUE' });
    expect(cheque.status).toBe('resolved');
  });

  it('normalizes only compact and hyphenated UUID spellings for list binding identity', async () => {
    const { canonicalUuid, sameId } = await import('./configExportSources');
    expect(canonicalUuid('AABBCCDD11223344556677889900AABB')).toBe('aabbccdd-1122-3344-5566-77889900aabb');
    expect(sameId('AABBCCDD11223344556677889900AABB', 'aabbccdd-1122-3344-5566-77889900aabb')).toBe(true);
    expect(sameId('legacy$abc', 'legacyabc')).toBe(false);
  });
  it('keeps list pagination on the original scoped children endpoint', async () => {
    const { nextPage } = await import('./configExportSources');
    const path = '/list/v4/lists/list-1/children?page=1&limit=100';
    expect(nextPage({ page: { number: 1, totalPages: 2 }, links: [{ rel: 'next', href: '/list/v4/lists/list-1/items?page=2' }] }, path, true)).toBe('/list/v4/lists/list-1/children?page=2&limit=100');
  });
  it('retrieves form definitions with an expense-type override without inventing a form ID', async () => {
    const run = runner.createRun('us-uat', options);
    const type = Object.values(run.objects).find(obj => obj.type === 'expenseType')!;
    type.sourceIds.v4 = 'HOTEL';
    const row = Object.values(run.assignments).find(assignment => assignment.expenseTypeKey === type.key)!;
    const json = vi.fn(async () => [{ fieldId: 'custom02', fieldName: 'Project', formFieldId: 'unique-field', listId: 'list-x' }]);
    await runner.processTask(run, { kind: 'override-fields', key: 'override', assignmentKey: row.key, expenseTypeKey: type.key, policyKey: row.policyKey, reportId: 'sample', expenseId: 'existing-expense' }, { json, xml: vi.fn() });
    expect(json).toHaveBeenCalledWith(expect.stringContaining('expenseTypeId=HOTEL'));
    expect(row.metadataOnly).toBe(true);
    expect(row.status).toBe('partial');
    expect(run.objects[row.formKeys[0]].sourceIds).toEqual({});
    expect(runner.summary(run).assignmentsObserved).toBe(0);
    expect(runner.summary(run).assignmentsEnriched).toBe(1);
    expect(run.pending.some(task => task.kind === 'list' && task.listId === 'list-x')).toBe(true);
  });
  it('requires POST and same-origin protection for run mutations, while export is GET', () => {
    expect(localRoutePolicy('/api/local/configuration-exports/runs/x/pause')).toEqual({ methods: ['POST'], sameOrigin: true });
    expect(localRoutePolicy('/api/local/configuration-exports/runs/x/export?revision=1')).toEqual({ methods: ['GET'] });
    // Delete is a mutation too: without this it would be accepted as a plain GET
    // and a cross-site link could wipe a run.
    expect(localRoutePolicy('/api/local/configuration-exports/runs/x/delete')).toEqual({ methods: ['POST'], sameOrigin: true });
  });

  it('deletes a saved run and everything it persisted, then reports it as missing', async () => {
    const { id, folder } = await startRun();
    expect(existsSync(folder)).toBe(true);
    // A finished run is what the operator deletes in practice; an in-flight one
    // would recreate the folder it is checkpointing into.
    const saved = JSON.parse(readFileSync(join(folder, 'run.json'), 'utf8'));
    writeJsonSnapshot(join(folder, 'run.json'), { ...saved, state: 'finished' });
    const res = await route(`/runs/${id}/delete`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ deleted: id });
    expect(existsSync(folder)).toBe(false);
    // The id no longer resolves, so the UI cannot keep polling a deleted run.
    expect((await route(`/runs/${id}`)).status).toBe(404);
  });

  it('refuses to delete a run that is still writing, so the worker cannot recreate it', async () => {
    // A source that never settles keeps the run in `running` without any timer,
    // which is exactly the window where deleting would race the checkpoint.
    vi.spyOn(sources, 'createExportSource').mockReturnValue({ json: () => new Promise<never>(() => {}), xml: vi.fn() });
    const { id, folder } = await startRun();
    const res = await route(`/runs/${id}/delete`);
    expect(res.status).toBe(409);
    expect((res.body as { error: string }).error).toMatch(/Cancel the run/);
    expect(existsSync(folder)).toBe(true);
  });
});
