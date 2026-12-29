import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeJsonSnapshot } from './snapshotFiles';
import { configurationExportTest as runner } from './concurConfigurationExport';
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

describe('configuration export discovery', () => {
  it('uses approved group reports by type, inspects the newest shared report once and skips covered pages', async () => {
    const run = runner.createRun('us-uat', { ...options, candidateCountry: 'AT' });
    const searches = run.pending.filter(task => task.kind === 'report-search');
    expect(run.pending.some(task => task.kind === 'report-search')).toBe(true);
    // The per-user discovery path is gone: nothing queues a user scan.
    expect(run.pending.some(task => task.kind === ('membership' as string) || task.kind === ('reports' as string))).toBe(false);
    expect(searches.map(task => new URLSearchParams(task.path!.split('?')[1]).get('expenseTypeCode'))).toEqual(['HOTEL', 'MEALS']);
    const params = new URLSearchParams(searches[0].path!.split('?')[1]);
    expect(Object.fromEntries(params)).toMatchObject({
      user: 'ALL', approvalStatusCode: 'A_APPR', expenseGroupConfigID: g.ID, countryCode: 'AT',
      modifiedDateBefore: run.startedAt.slice(0, 23),
      modifiedDateAfter: new Date(Date.parse(run.startedAt) - 90 * 86400000).toISOString().slice(0, 23),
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
    expect(Object.keys(run.reports)).toEqual(['earlier', 'shared']);
    expect(json).toHaveBeenCalledTimes(2);
    runner.scheduleReports(run);
    const inspect = run.pending.find(task => task.kind === 'inspect')!;
    expect(inspect.reportId).toBe('shared');
    await process(inspect);
    await process(run.pending.find(task => task.kind === 'entries')!);
    for (const task of run.pending.filter(task => task.kind === 'fields' || task.kind === 'report-page')) await process(task);
    runner.scheduleReports(run);
    expect(run.pending.some(task => task.kind === 'inspect')).toBe(false);
    expect(json.mock.calls.filter(([path]) => path.includes('/expense/reports?'))).toHaveLength(2);
    expect(json.mock.calls.filter(([path]) => path.includes('identity/v4/Users?'))).toHaveLength(1);
    expect(runner.summary(run)).toMatchObject({ reportsInspected: 1, reportsAccepted: 1, assignmentsObserved: 3, listsKnown: 1 });
    expect(runner.exportPackage(run, false, false).collection.scope).toMatchObject({ approvalStatusCode: 'A_APPR', countryCode: 'AT' });
  });

  it('preserves filters across pages and only searches uncovered types in the extended window', async () => {
    const run = runner.createRun('us-uat', options);
    const task = run.pending.find(item => item.kind === 'report-search')!;
    const source = { json: vi.fn(async () => ({ Items: [], NextPage: '/api/v3.0/expense/reports?offset=100' })), xml: vi.fn() };
    await runner.processTask(run, task, source);
    const page = run.pending.find(item => item.kind === 'report-page' && item.expenseTypeKey)!;
    const params = new URLSearchParams(page.path!.split('?')[1]);
    expect(Object.fromEntries(params)).toMatchObject({ expenseTypeCode: 'HOTEL', approvalStatusCode: 'A_APPR', expenseGroupConfigID: g.ID, offset: '100' });
    expect(params.has('countryCode')).toBe(false);
    const row = Object.values(run.assignments).find(a => a.expenseTypeKey === task.expenseTypeKey)!;
    row.observedFormKeys = ['observed'];
    await runner.processTask(run, page, source);
    expect(source.json).toHaveBeenCalledTimes(1);
    run.options.lookbackDays = 120;
    runner.queueReportSearches(run, 90);
    const next = run.pending.filter(item => item.kind === 'report-search' && item.key.includes(':120:'));
    expect(next).toHaveLength(1);
    expect(next[0].path).toContain('expenseTypeCode=MEALS');
    expect(new URLSearchParams(next[0].path!.split('?')[1]).get('modifiedDateBefore')).toBe(params.get('modifiedDateAfter'));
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
    run.companyQueried = true;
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
  });
});
