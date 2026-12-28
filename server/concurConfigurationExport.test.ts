import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeJsonSnapshot } from './snapshotFiles';
import { configurationExportTest as runner } from './concurConfigurationExport';
import { localRoutePolicy } from './httpSafety';
import type { ConfigExportOptions } from '../src/configurationExportTypes';

let directory: string;
const options: ConfigExportOptions = { groupId: 'legacy-group', lookbackDays: 90, maxUsers: 10, maxReports: 10, maxRequests: 100, includeInactive: false, candidateCountry: '', candidateCompanyCode: '', scanReports: true, listItems: true, refresh: false, reportIds: [] };
const g = { ID: 'legacy-group', Name: 'Bayer Austria', AttendeeListFormID: 'excluded-attendee-form', Policies: [{ ID: 'legacy-policy', Name: 'Travel', ExpenseTypes: [{ Code: 'HOTEL', Name: 'Hotel' }, { Code: 'MEALS', Name: 'Meals' }] }], PaymentTypes: [{ ID: 'CASH', Name: 'Cash', IsDefault: true }], AttendeeTypes: [{ Code: 'GUEST', Name: 'Guest' }] };
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'configuration-export-'));
  vi.stubEnv('DATA_DIR', directory);
  writeJsonSnapshot(join(directory, 'us-uat', 'expense-groups.json'), { retrievedAt: '2026-12-24T00:00:00Z', groups: [g] });
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(directory, { recursive: true, force: true }); });

describe('configuration export discovery', () => {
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
    await runner.processTask(run, { key: 'member', kind: 'membership', userId: 'user-1', loginId: 'test@example.test' }, source);
    expect(run.groupV4Id).toBe('v4-group');
    await runner.processTask(run, { key: 'old', kind: 'inspect', userId: 'user-1', loginId: 'test@example.test', reportId: 'old', policyV3: 'legacy-policy' }, source);
    expect(run.reportsAccepted).toBe(0);
    await runner.processTask(run, { key: 'sample', kind: 'inspect', userId: 'user-1', loginId: 'test@example.test', reportId: 'sample', policyV3: 'legacy-policy' }, source);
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
