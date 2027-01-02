/**
 * Render the viewer against a stored run, without a browser.
 *
 * The viewer is plain DOM, so jsdom can drive it: this catches the failures that
 * matter (a shape change breaking the parse, a table that throws) without
 * hand-checking a 3 MB file.
 */
import { describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, within } from '@testing-library/dom';
import { mount } from '../viewer/viewer';

const RUNS = 'data/us-production/configuration-exports';

/** The export package for a stored run, shaped the way the route returns it. */
function exportPackageFor(runId: string): string | null {
  const dir = join(RUNS, runId);
  if (!existsSync(dir)) return null;
  const run = JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8'));
  // The route builds the package from the run; the fields the viewer reads are
  // all present on the run itself, so this mirrors the mapping closely enough
  // to exercise the viewer.
  return JSON.stringify({
    schemaVersion: '1.0.0',
    source: { entityId: run.entityId, groupKey: run.groupId, language: 'en-US' },
    collection: { runId: run.id, revision: run.revision, retrievedAt: run.updatedAt, scope: run.options },
    objects: Object.values(run.objects),
    relationships: Object.values(run.edges).map((edge: Record<string, unknown>) => ({ ...edge, evidenceRefs: [] })),
    evidence: [],
    coverage: {
      status: Object.keys(run.gaps ?? {}).length ? 'partial' : 'retrievedWithinScope',
      expectedAssignments: Object.keys(run.assignments ?? {}).length,
      observedAssignments: 0, metadataOnlyAssignments: 0, assignmentsWithV4Metadata: 0,
      confirmedCurrentAssignments: 0, listsKnown: 0, requiresAdminReview: true,
      assignments: Object.values(run.assignments ?? {}),
    },
    gaps: Object.values(run.gaps ?? {}).map((gap: Record<string, unknown>) => ({ ...gap, key: String(gap.key) })),
  });
}

const firstRun = existsSync(RUNS) ? readdirSync(RUNS).find(name => existsSync(join(RUNS, name, 'run.json'))) : undefined;

describe('export viewer', () => {
  it('shows a file picker before anything is loaded', () => {
    const root = document.createElement('div');
    mount(root);
    expect(root.textContent).toContain('Configuration export viewer');
    expect(root.querySelector('input[type=file]')).not.toBeNull();
  });

  it.skipIf(!firstRun)('renders a stored package end to end', async () => {
    const text = exportPackageFor(firstRun!)!;
    const root = document.createElement('div');
    document.body.append(root);
    mount(root);

    const input = root.querySelector<HTMLInputElement>('input[type=file]')!;
    const file = new File([text], 'package.json', { type: 'application/json' });
    Object.defineProperty(input, 'files', { value: [file] });
    input.dispatchEvent(new Event('change'));

    // The header, the policy table and the tabs all come from the parsed file.
    await vi.waitFor(() => expect(root.textContent).toContain('Bayer Austria'), { timeout: 15_000 });
    expect(root.textContent).toContain('Expense Types');
    expect(root.textContent).toContain('Coverage');

    // Switching to the tree renders the group.
    root.querySelector('summary')?.click();
    const treeTab = [...root.querySelectorAll('button')].find(button => button.textContent === 'Tree');
    treeTab?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await vi.waitFor(() => expect(root.querySelector('[role=tree]')).not.toBeNull());
  });

  it('shows business properties and follows form links without exposing internal identifiers', async () => {
    const opaque = 'gWiYvUTf1DXLn48hFHUg35e33AlzH$si0Ykg';
    const uuid = '2c2bd3ef-3694-48ac-8279-e9c26c373292';
    const objects = [
      { key: 'group', type: 'expenseGroup', name: 'Austria' },
      { key: 'policy', type: 'policy', name: 'Travel', status: 'partial', definition: { status: 'pending', isDefault: true } },
      { key: 'attendeeType:guest', type: 'attendeeType', name: 'Guest', status: 'resolved', definition: { code: 'GUEST', Status: 'pending' } },
      { key: 'expenseType:hotel', type: 'expenseType', name: 'Hotel', sourceIds: { v4: '01355' },
        definition: { Code: '01355', spendCategoryName: 'Other' } },
      { key: 'expenseType:tax', type: 'expenseType', name: 'Tax', sourceIds: { v4: 'OTHER' } },
      { key: 'card', type: 'paymentType', name: 'Company Card', definition: { paymentTypeId: '1042' } },
      { key: 'header', type: 'form', name: 'Travel header', definition: { formType: 'reportHeader' } },
      { key: 'form', type: 'form', name: opaque, sourceIds: { v3: opaque }, definition: { formType: 'expenseEntry' } },
      { key: 'field', type: 'formField', name: 'Cost centre', sourceIds: { fieldId: 'custom11' }, definition: {
        Label: 'custom11', label: 'Old label', maximumLength: 64,
        fieldSequence: 1, fieldName: 'Cost centre', controlType: 'List', isRequired: true,
        listId: uuid, defaultValue: { value: 'Vienna', listItemId: opaque },
        targetFieldSettings: { parentId: 'private-key', label: 'Office', message: 'Reference ' + uuid },
      } },
      { key: 'list', type: 'list', name: 'Offices', definition: { levelCount: 2 } },
      { key: 'item', type: 'listItem', name: 'Vienna office', definition: { code: 'AT' } },
    ].map(item => ({ definition: {}, sourceIds: {}, observations: [], ...item }));
    const relationships = [
      ['group', 'policy', 'groupPolicy'], ['policy', 'expenseType:hotel', 'policyExpenseType'],
      ['group', 'card', 'groupPaymentType'], ['policy', 'header', 'policyReportForm'],
      ['group', 'attendeeType:guest', 'groupAttendeeType'], ['list', 'item', 'listItemMembership'],
      ['policy', 'expenseType:tax', 'policyExpenseType'], ['expenseType:hotel', 'form', 'expenseTypeEntryForm'],
      ['form', 'field', 'formField'], ['field', 'list', 'fieldList'],
    ].map(([from, to, type]) => ({ from, to, type, source: 'Entries v3' }));
    const root = document.body.appendChild(document.createElement('div'));
    mount(root);
    const ui = within(root);
    const file = new File([JSON.stringify({ objects, relationships, source: { entityId: 'eu-production' },
      coverage: {}, gaps: [{ stage: 'Forms', reason: opaque, objectKey: 'form' }] })], opaque + '.json');
    fireEvent.change(root.querySelector('input')!, { target: { files: [file] } });
    await ui.findByText('eu-prod');
    const click = (name: string) => {
      fireEvent.click(ui.getByRole('button', { name }));
      for (const id of [opaque, uuid, 'private-key']) expect(root.textContent).not.toContain(id);
    };
    expect(ui.getByText('01355')).toBeVisible();
    expect(ui.getByText('Other')).toBeVisible();
    expect(ui.getByRole('row', { name: /Hotel.*Used/ })).toBeVisible();
    click('Hotel');
    const quick = within(ui.getByRole('complementary'));
    const details = quick.getByText('Details');
    expect(quick.getByText('Relationships')).toBeVisible();
    expect(quick.getByText('01355')).toBeVisible();
    fireEvent.click(details);
    expect(quick.getByText('01355')).not.toBeVisible();
    expect(quick.getByText('Relationships')).toBeVisible();
    for (const name of ['Expand', 'Close']) {
      const action = quick.getByRole('button', { name });
      expect(action).toHaveAttribute('title', name);
      expect(action.textContent).toBe('');
      expect(action.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    }
    click('Expand');
    expect(quick.getByRole('button', { name: 'Restore' })).toHaveAttribute('title', 'Restore');
    expect(quick.getByText('01355')).not.toBeVisible();
    click('Restore');
    fireEvent.click(details);
    expect(quick.getByText('01355')).toBeVisible();
    click('Next');
    expect(ui.getByRole('complementary')).toHaveTextContent('Tax');
    click('Previous');
    click('Close');
    fireEvent.input(ui.getByRole('searchbox'), { target: { value: '01355' } });
    click('Expense Entry Form');
    expect(ui.getByRole('row', { name: /Cost centre custom11 custom11 List .*Vienna 64 Yes Offices/ })).toBeVisible();
    click('Cost centre');
    expect(ui.getByRole('complementary')).toHaveTextContent('Vienna');
    expect(ui.getByRole('complementary')).toHaveTextContent('Office');
    click('Close');
    click('Offices');
    fireEvent.click(ui.getByText('List items (1)'));
    expect(await ui.findByRole('button', { name: 'Vienna office' })).toBeVisible();
    click('Back');
    click('Back');
    expect(ui.getByRole('searchbox')).toHaveValue('01355');
    const tabs = within(ui.getByRole('navigation')).getAllByRole('button', { name: /\(\d+\)$/ });
    expect(tabs.map(tab => tab.textContent)).toEqual([
      'Policies (1)', 'Expense Types (2)', 'Forms & Fields (2)', 'Payment Types (1)', 'Attendee Types (1)', 'Lists (1)',
    ]);
    click('Policies (1)');
    expect(ui.getAllByRole('columnheader').map(header => header.textContent)).toEqual(['Name', 'Expense Types', 'Header Forms', 'Entry Forms']);
    expect(ui.getByRole('row', { name: /Travel 2 1 1/ })).toBeVisible();
    click('Travel');
    expect(ui.getByRole('complementary')).not.toHaveTextContent(/Status|pending|partial/);
    click('Attendee Types (1)');
    expect(ui.getAllByRole('columnheader').map(header => header.textContent)).toEqual(['Name', 'Code']);
    click('Guest');
    expect(ui.getByRole('complementary')).not.toHaveTextContent(/Status|pending|resolved/);
    click('Payment Types (1)');
    expect(ui.getByRole('row', { name: /Company Card 1042/ })).toBeVisible();
    expect(ui.getAllByRole('columnheader').map(header => header.textContent)).toEqual(['Name', 'Code']);
    const codeHandle = () => ui.getByRole('separator', { name: 'Resize Code column' });
    const initialWidth = codeHandle().getAttribute('aria-valuenow');
    fireEvent.keyDown(codeHandle(), { key: 'Home' });
    fireEvent.keyDown(codeHandle(), { key: 'ArrowRight' });
    expect(codeHandle()).toHaveAttribute('aria-valuenow', '88');
    click('Code');
    expect(codeHandle()).toHaveAttribute('aria-valuenow', '88');
    click('Lists (1)');
    expect(ui.getByRole('row', { name: /Offices 2 1/ })).toBeVisible();
    expect(ui.getAllByRole('columnheader').map(header => header.textContent)).toEqual(['Name', 'Levels', 'References']);
    expect(ui.getAllByRole('separator')).toHaveLength(3);
    click('Payment Types (1)');
    expect(codeHandle()).toHaveAttribute('aria-valuenow', '88');
    fireEvent.doubleClick(codeHandle());
    expect(codeHandle()).toHaveAttribute('aria-valuenow', initialWidth);
    click('Forms & Fields (2)');
    const filter = ui.getByRole('combobox', { name: 'Form type' });
    fireEvent.change(filter, { target: { value: 'Report Header Forms' } });
    expect(ui.getByRole('button', { name: 'Travel header' })).toBeVisible();
    expect(ui.queryByRole('button', { name: 'Expense Entry Form' })).toBeNull();
    fireEvent.change(filter, { target: { value: 'Expense Entry Forms' } });
    expect(ui.queryByRole('button', { name: 'Travel header' })).toBeNull();
    click('Expense Entry Form');
    click('Back');
    expect(ui.getByRole('combobox', { name: 'Form type' })).toHaveValue('Expense Entry Forms');
    fireEvent.click(ui.getByText('Run details'));
    click('Coverage');
  });

  it('explains a file that is not a package', async () => {
    const root = document.createElement('div');
    root.id = 'viewer';
    document.body.append(root);
    mount(root);
    const input = root.querySelector<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(input, 'files', { value: [new File(['{"hello":1}'], 'x.json', { type: 'application/json' })] });
    input.dispatchEvent(new Event('change'));
    // The read and parse are asynchronous, so the banner appears a tick later.
    await vi.waitFor(() => {
      const alert = document.querySelector('[role=alert]');
      expect(alert?.textContent ?? '').toMatch(/not a configuration export/i);
    });
  });
});
