import { cleanup, render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { relationshipsOf } from './configurationRelationshipsModel';
import { ConfigurationExportView, configurationFileName } from './ConfigurationExportView';
import type { ConfigExportView, ConfigObject, ConfigObjectType } from '../configurationExportTypes';

const { getExportGroups, getExportRuns, getExportRun, downloadConfiguration, getRetrievalSettings } = vi.hoisted(() => ({ getExportGroups: vi.fn(), getExportRuns: vi.fn(), getExportRun: vi.fn(), downloadConfiguration: vi.fn(), getRetrievalSettings: vi.fn() }));
vi.mock('../api/configurationExportApi', () => ({ getExportGroups, getExportRuns, getExportRun, downloadConfiguration, changeExportRun: vi.fn(), startExportRun: vi.fn(), getExportListItems: vi.fn(async () => ({ items: [], total: 0 })) }));
// The retrieval scope lives on the Settings page now; the export reads it as a default.
vi.mock('../api/settingsApi', () => ({ getRetrievalSettings, saveRetrievalSettings: vi.fn() }));
const object = (key: string, type: ConfigObjectType, name: string): ConfigObject => ({ key, type, name, sourceIds: { v4: key }, definition: {}, observations: [], status: 'resolved' });
const run: ConfigExportView = {
  id: 'run', entityId: 'us-uat', groupId: 'g', groupName: 'Bayer Austria', state: 'finished', startedAt: '2026-12-24T00:00:00Z', updatedAt: '2026-12-24T00:01:00Z', revision: 3,
  options: { groupId: 'g', lookbackDays: 90, maxReports: 100, maxRequests: 10000, candidateCountry: 'AT', scanReports: true, listItems: true, refresh: false, reportIds: [] },
  stage: 'Validation', requests: 8, reportsListed: 1, reportsInspected: 1, reportsAccepted: 1, pending: 0,
  assignmentsExpected: 2, assignmentsObserved: 1, assignmentsEnriched: 2, listsKnown: 1, listsResolved: 1, itemCount: 0, gapCount: 1, objectCount: 5,
  objects: [object('group', 'expenseGroup', 'Bayer Austria'), object('policy', 'policy', 'Austria Policy'), object('form', 'form', 'Entry Form'), { ...object('field', 'formField', 'Cost Center'), definition: { fieldSequence: 1, fieldName: 'Cost Center' } }, object('list', 'list', 'Cost Centers')],
  relationships: [{ from: 'group', to: 'policy', type: 'groupPolicy', source: 'v3', status: 'resolved' }, { from: 'policy', to: 'form', type: 'policyReportForm', source: 'v4', status: 'partial' }, { from: 'form', to: 'field', type: 'formField', source: 'v4', status: 'resolved' }, { from: 'field', to: 'list', type: 'fieldList', source: 'v4', status: 'resolved' }],
  assignments: [{ key: 'assignment', policyKey: 'policy', formKeys: ['form'], status: 'partial', reason: 'Form ID requires verification', metadataOnly: true }],
  gaps: [{ key: 'missing', objectKey: 'form', stage: 'Form fields', reason: 'Form name unverified', retryable: false }], events: [{ time: '2026-12-24T00:01:00Z', stage: 'Validation', message: 'Collection finished' }],
};
beforeEach(() => {
  getExportGroups.mockResolvedValue({ groups: [{ id: 'g', name: 'Bayer Austria' }] });
  getExportRuns.mockResolvedValue({ runs: [run] });
  getExportRun.mockResolvedValue(run);
  downloadConfiguration.mockResolvedValue(new Blob(['{}'], { type: 'application/json' }));
  getRetrievalSettings.mockResolvedValue({ lookbackDays: 90, maxReports: 100, maxRequests: 10_000, candidateCountry: 'AT', scanReports: true, listItems: false });
  // jsdom implements neither method; the download path needs both to run.
  if (typeof URL.createObjectURL !== 'function') {
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: () => 'blob:mock-configuration' });
  }
  if (typeof URL.revokeObjectURL !== 'function') {
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: () => undefined });
  }
});
afterEach(cleanup);
describe('configurationFileName', () => {
  it('slugs the group name and appends the start date', () => {
    expect(configurationFileName('Bayer Austria', '2026-12-24T00:00:00Z')).toBe('bayer-austria-2026-12-24.json');
  });

  it('keeps a name a filesystem can store', () => {
    // The catalogue really contains these; a name with a rejected character
    // makes the browser drop the download without telling the operator.
    expect(configurationFileName('*Global', '2026-12-30T00:00:00Z')).toBe('global-2026-12-30.json');
    expect(configurationFileName('\t Bayer Pharma Chemicals', '2026-12-30T00:00:00Z')).toBe('bayer-pharma-chemicals-2026-12-30.json');
    expect(configurationFileName('A/B: C?', '2026-12-30T00:00:00Z')).toBe('a-b-c-2026-12-30.json');
  });

  it('collapses punctuation runs instead of leaving doubled dashes', () => {
    expect(configurationFileName('Bayer  -  Austria', '2026-12-30T00:00:00Z')).toBe('bayer-austria-2026-12-30.json');
    expect(configurationFileName('Bayer Austria. ', '2026-12-30T00:00:00Z')).toBe('bayer-austria-2026-12-30.json');
  });

  it('falls back to a usable name when nothing alphanumeric remains', () => {
    expect(configurationFileName('   ', '2026-12-30T00:00:00Z')).toBe('configuration-2026-12-30.json');
    expect(configurationFileName('***', '2026-12-30T00:00:00Z')).toBe('configuration-2026-12-30.json');
  });
});
describe('Configuration Export workspace', () => {
  it('states the scope a run would use, reading it from the saved settings', async () => {
    // The controls live on the Settings page and the scope moved into the
    // collapsed toolbar's tooltip, so it costs no text row.
    getExportRuns.mockResolvedValue({ runs: [] });
    getRetrievalSettings.mockResolvedValue({ lookbackDays: 30, maxReports: 50, maxRequests: 2_000, candidateCountry: 'DE', scanReports: true, listItems: true });
    render(<ConfigurationExportView entityId="us-uat" />);
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Expense group' }), 'g');
    const scope = await screen.findByTitle(/Approved reports · DE · modified within 30 days/);
    expect(scope).toHaveAttribute('title', expect.stringContaining('up to 50 reports and 2,000 requests'));
    expect(scope).toHaveAttribute('title', expect.stringContaining('including list items'));
    // The old inline disclosure is gone.
    expect(screen.queryByText('Retrieval options')).not.toBeInTheDocument();
  });
  it('sorts groups and shows live name and ID matches without changing the selected group until chosen', async () => {
    const user = userEvent.setup();
    getExportGroups.mockResolvedValue({ groups: [{ id: 'z', name: 'Zurich' }, { id: 'g', name: 'Bayer Austria' }, { id: 'a-42', name: 'Amsterdam' }] });
    render(<ConfigurationExportView entityId="us-uat" />);
    await screen.findByRole('option', { name: 'Zurich' });
    const select = screen.getByRole('combobox', { name: 'Expense group' });
    expect(within(select).getAllByRole('option').slice(1).map(option => option.textContent)).toEqual(['Amsterdam', 'Bayer Austria', 'Zurich']);
    const search = screen.getByRole('searchbox', { name: 'Find expense group' });
    await user.type(search, 'austria');
    await user.click(screen.getByRole('button', { name: /Bayer Austria/ }));
    // Choosing a group collapses the picker, so the select is replaced by the
    // one-line summary; reopening it keeps the choice.
    await user.click(screen.getByRole('button', { name: 'Change expense group' }));
    const reopened = screen.getByRole('combobox', { name: 'Expense group' });
    expect(reopened).toHaveValue('g');
    const searchAgain = screen.getByRole('searchbox', { name: 'Find expense group' });
    await user.type(searchAgain, 'missing');
    expect(screen.getByText('No matching expense groups')).toBeVisible();
    expect(reopened).toHaveValue('g');
    await user.clear(searchAgain);
    await user.type(searchAgain, 'A-42{Enter}');
    // Picking a different group collapses the picker again; reopening shows it.
    await user.click(await screen.findByRole('button', { name: 'Change expense group' }));
    expect(screen.getByRole('combobox', { name: 'Expense group' })).toHaveValue('a-42');
    expect(screen.getByRole('searchbox', { name: 'Find expense group' })).toHaveValue('');
  });
  it('groups object types and connects the selected expense type to its own entry form', async () => {
    const user = userEvent.setup();
    getExportRun.mockResolvedValue({ ...run,
      objects: [...run.objects, object('cash', 'paymentType', 'Cash'), object('guest', 'attendeeType', 'Business Guest'), object('hotel', 'expenseType', 'Hotel'), object('mileage', 'expenseType', 'Mileage'), object('hotel-form', 'form', 'Hotel Entry'), object('mileage-form', 'form', 'Mileage Entry')],
      relationships: [...run.relationships,
        { from: 'group', to: 'cash', type: 'groupPaymentType', status: 'resolved' },
        { from: 'group', to: 'guest', type: 'groupAttendeeType', status: 'resolved' },
        { from: 'policy', to: 'hotel', type: 'policyExpenseType', status: 'resolved' },
        { from: 'policy', to: 'mileage', type: 'policyExpenseType', status: 'resolved' },
        { from: 'hotel', to: 'hotel-form', type: 'expenseTypeEntryForm', policyKey: 'policy', status: 'partial' },
        { from: 'mileage', to: 'mileage-form', type: 'expenseTypeEntryForm', policyKey: 'policy', status: 'resolved' },
      ],
    });
    render(<ConfigurationExportView entityId="us-uat" />);
    await screen.findByRole('option', { name: 'Bayer Austria' });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Expense group' }), 'g');
    const graph = within(await screen.findByLabelText('Configuration relationships'));
    await user.click(graph.getByRole('tab', { name: /Payment Types/ }));
    expect(graph.getByRole('button', { name: /Cash/ })).toBeVisible();
    await user.click(graph.getByRole('tab', { name: /Attendee Types/ }));
    expect(graph.getByRole('button', { name: /Business Guest/ })).toBeVisible();
    await user.click(graph.getByRole('tab', { name: /Policies/ }));
    const entries = within(graph.getByRole('table', { name: 'Expense Types and Entry Forms' }));
    const hotel = within(entries.getByRole('row', { name: /Hotel Entry/ }));
    expect(hotel.getByRole('button', { name: 'Hotel' })).toBeVisible();
    // Clicking the form name opens its field layout in a dialog; the table row
    // itself no longer expands.
    await user.click(hotel.getByRole('button', { name: /Hotel Entry/ }));
    const dialog = screen.getByRole('dialog', { name: /Expense Entry Form/ });
    expect(within(dialog).getByText('Hotel Entry')).toBeVisible();
    // The dialog has two close affordances (the header X and the footer button);
    // the footer one is the labelled action.
    await user.click(within(dialog).getAllByRole('button', { name: 'Close' }).pop()!);
    expect(screen.queryByRole('dialog', { name: /Expense Entry Form/ })).not.toBeInTheDocument();
    await user.click(graph.getByRole('tab', { name: /Lists/ }));
    await user.click(graph.getByRole('button', { name: /Cost Centers/ }));
    expect(graph.getByRole('table', { name: 'List usage' })).toHaveTextContent('Cost Center');
  });
  it('shows one row per sequence, merging the v1.1 twin into the v4 field', async () => {
    // v1.1 and v4 name the same built-in field differently: Description /
    // BusinessPurpose, PatKey / PaymentType. They share a sequence, and the form
    // draws one row there, so the v4 row absorbs the v1.1 label.
    const user = userEvent.setup();
    getExportRun.mockResolvedValue({ ...run,
      objects: [...run.objects, object('hotel', 'expenseType', 'Hotel'),
        { ...object('entry', 'form', 'Hotel Entry'), definition: { formType: 'expenseEntry' } },
        { ...object('v4-bp', 'formField', 'Business Purpose'), sourceIds: { fieldId: 'BusinessPurpose' },
          definition: { fieldSequence: 3, fieldName: 'Business Purpose', controlType: 'Edit' },
          observations: [{ source: 'Form Fields v4', retrievedAt: '2026-12-29T00:00:00Z', data: {} }] },
        { ...object('v11-bp', 'formField', 'BusinessPurpose'), sourceIds: { fieldId: 'Description' },
          definition: { Sequence: '3', Label: 'BusinessPurpose' },
          observations: [{ source: 'Expense Form Fields v1.1', retrievedAt: '2026-12-29T00:00:00Z', data: {} }],
          status: 'legacy' }],
      relationships: [...run.relationships,
        { from: 'policy', to: 'hotel', type: 'policyExpenseType', source: 'v3', status: 'resolved' },
        { from: 'hotel', to: 'entry', type: 'expenseTypeEntryForm', policyKey: 'policy', source: 'v3', status: 'resolved' },
        { from: 'entry', to: 'v4-bp', type: 'formField', source: 'v4', status: 'resolved' },
        { from: 'entry', to: 'v11-bp', type: 'formField', source: 'v1.1', status: 'resolved' }],
    });
    render(<ConfigurationExportView entityId="us-uat" />);
    await screen.findByRole('option', { name: 'Bayer Austria' });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Expense group' }), 'g');
    const graph = within(await screen.findByLabelText('Configuration relationships'));
    await user.click(graph.getByRole('button', { name: /Hotel Entry/ }));
    const dialog = screen.getByRole('dialog', { name: /Expense Entry Form/ });
    const fields = within(within(dialog).getByRole('table', { name: 'Form fields' }));

    // One row at sequence 3, carrying the v4 name and the v1.1 label.
    const rows = fields.getAllByRole('row').slice(1);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent('Business Purpose');
    expect(rows[0]).toHaveTextContent('BusinessPurpose');
    expect(within(dialog).getByText(/1 field shares a sequence with another field/)).toBeVisible();
  });

  it('shows the selected field detail in a resizable pane beside the layout', async () => {
    const user = userEvent.setup();
    getExportRun.mockResolvedValue({ ...run,
      objects: [...run.objects, object('hotel', 'expenseType', 'Hotel'),
        { ...object('entry', 'form', 'Hotel Entry'), definition: { formType: 'expenseEntry' } },
        { ...object('amount', 'formField', 'Amount'), definition: { fieldSequence: 2, fieldName: 'Amount', controlType: 'Edit', dataType: 'Decimal', maximumLength: 15, isRequired: true } }],
      relationships: [...run.relationships,
        { from: 'policy', to: 'hotel', type: 'policyExpenseType', source: 'v3', status: 'resolved' },
        { from: 'hotel', to: 'entry', type: 'expenseTypeEntryForm', policyKey: 'policy', source: 'v3', status: 'resolved' },
        { from: 'entry', to: 'amount', type: 'formField', source: 'v4', status: 'resolved' }],
    });
    render(<ConfigurationExportView entityId="us-uat" />);
    await screen.findByRole('option', { name: 'Bayer Austria' });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Expense group' }), 'g');
    const graph = within(await screen.findByLabelText('Configuration relationships'));
    await user.click(graph.getByRole('button', { name: /Hotel Entry/ }));
    const dialog = screen.getByRole('dialog', { name: /Expense Entry Form/ });

    // Before a selection the detail pane says what to do.
    expect(within(dialog).getByText('Select a field to see its detail.')).toBeVisible();
    // The layout and the detail are separated by a keyboard-operable splitter,
    // so neither pane's scrolling moves the other.
    expect(within(dialog).getByRole('separator', { name: 'Resize the form layout and field detail' })).toBeVisible();
    expect(within(dialog).getByRole('table', { name: 'Form fields' })).toBeVisible();

    await user.click(within(dialog).getByRole('button', { name: 'Amount' }));
    const detail = within(dialog).getByLabelText('Selected field detail');
    expect(detail).toHaveTextContent('Decimal');
    expect(detail).toHaveTextContent('15');
    // The layout stays put beside it.
    expect(within(dialog).getByRole('table', { name: 'Form fields' })).toBeVisible();
  });

  it('reads a default value out of its wrapper object', async () => {
    const user = userEvent.setup();
    getExportRun.mockResolvedValue({ ...run,
      objects: [...run.objects, object('hotel', 'expenseType', 'Hotel'),
        { ...object('entry', 'form', 'Hotel Entry'), definition: { formType: 'expenseEntry' } },
        { ...object('personal', 'formField', 'Personal Expense'),
          definition: { fieldSequence: 1, fieldName: 'Personal Expense', defaultValue: { code: null, value: 'false', listItemId: null, isValid: true } } },
        { ...object('rejected', 'formField', 'Rejected'),
          definition: { fieldSequence: 2, fieldName: 'Rejected', defaultValue: { code: null, value: 'stale', isValid: false } } }],
      relationships: [...run.relationships,
        { from: 'policy', to: 'hotel', type: 'policyExpenseType', source: 'v3', status: 'resolved' },
        { from: 'hotel', to: 'entry', type: 'expenseTypeEntryForm', policyKey: 'policy', source: 'v3', status: 'resolved' },
        { from: 'entry', to: 'personal', type: 'formField', source: 'v4', status: 'resolved' },
        { from: 'entry', to: 'rejected', type: 'formField', source: 'v4', status: 'resolved' }],
    });
    render(<ConfigurationExportView entityId="us-uat" />);
    await screen.findByRole('option', { name: 'Bayer Austria' });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Expense group' }), 'g');
    const graph = within(await screen.findByLabelText('Configuration relationships'));
    await user.click(graph.getByRole('button', { name: /Hotel Entry/ }));
    const dialog = screen.getByRole('dialog', { name: /Expense Entry Form/ });
    const fields = within(within(dialog).getByRole('table', { name: 'Form fields' }));

    // The column shows the wrapped value, not the JSON object.
    expect(fields.getByRole('row', { name: /Personal Expense/ })).toHaveTextContent('false');
    expect(fields.getByRole('row', { name: /Personal Expense/ })).not.toHaveTextContent('isValid');
    // isValid:false means the default cannot be applied, so nothing is claimed.
    expect(fields.getByRole('row', { name: /Rejected/ })).not.toHaveTextContent('stale');
  });

  it('orders the form layout by sequence in the dialog and leaves out fields that have none', async () => {
    const user = userEvent.setup();
    getExportRun.mockResolvedValue({ ...run,
      objects: [...run.objects, object('hotel', 'expenseType', 'Hotel'),
        { ...object('entry', 'form', 'Hotel Entry'), definition: { formType: 'expenseEntry' } },
        { ...object('amount', 'formField', 'Amount'), definition: { fieldSequence: 2, isRequired: false, dataType: 'Decimal', controlType: 'Edit', fieldName: 'Amount' } },
        { ...object('date', 'formField', 'Date'), definition: { Sequence: '1', Required: 'Y', Label: 'TransactionDate' } },
        // A tax-reclaim field: no sequence, so it is not part of the layout.
        { ...object('tax', 'formField', 'Tax Rate'), definition: { fieldName: 'Tax Rate', controlType: 'Edit' } }],
      relationships: [...run.relationships,
        { from: 'policy', to: 'hotel', type: 'policyExpenseType', source: 'v3', status: 'resolved' },
        { from: 'hotel', to: 'entry', type: 'expenseTypeEntryForm', policyKey: 'policy', source: 'v3', status: 'resolved' },
        { from: 'entry', to: 'amount', type: 'formField', source: 'v4', status: 'resolved' },
        { from: 'entry', to: 'date', type: 'formField', source: 'v1.1', status: 'resolved' },
        { from: 'entry', to: 'tax', type: 'formField', source: 'v4', status: 'resolved' }],
    });
    render(<ConfigurationExportView entityId="us-uat" />);
    await screen.findByRole('option', { name: 'Bayer Austria' });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Expense group' }), 'g');
    const graph = within(await screen.findByLabelText('Configuration relationships'));
    await user.click(graph.getByRole('button', { name: /Hotel Entry/ }));
    const dialog = screen.getByRole('dialog', { name: /Expense Entry Form/ });
    const fields = within(within(dialog).getByRole('table', { name: 'Form fields' }));

    // Date has only a v1.1 sequence and Amount only a v4 one; they interleave.
    const names = fields.getAllByRole('row').slice(1).map(row => within(row).getAllByRole('cell')[1].textContent);
    expect(names).toEqual(['TransactionDate', 'Amount']);
    // The v4 columns come from the v4 definition only.
    expect(fields.getByRole('row', { name: /Amount/ })).toHaveTextContent('Edit');
    expect(fields.getByRole('row', { name: /Amount/ })).toHaveTextContent('Decimal');
    // A field with no sequence is absent from the layout but accounted for.
    expect(fields.queryByRole('row', { name: /Tax Rate/ })).not.toBeInTheDocument();
    expect(within(dialog).getByText(/1 field without a sequence is not shown here/)).toBeVisible();
  });
  it('hides a defined but unplaced field from the layout while keeping it out of the way', async () => {
    // taxAuthorityId1 comes back with no fieldName and no fieldSequence: it is
    // defined but not placed on the form. It stays in the export, so the layout
    // omits it and says how many were left out.
    const user = userEvent.setup();
    getExportRun.mockResolvedValue({ ...run,
      objects: [...run.objects, object('hotel', 'expenseType', 'Hotel'),
        { ...object('entry', 'form', 'Hotel Entry'), definition: { formType: 'expenseEntry' } },
        { ...object('name', 'formField', 'Expense Type'), definition: { fieldSequence: 1, fieldName: 'Expense Type', Label: 'ExpenseType' } },
        { key: 'formField:form%3AexpenseEntry%3Aabc:taxAuthorityId1', type: 'formField', name: '<Unnamed>',
          sourceIds: { fieldId: 'taxAuthorityId1' }, definition: { controlType: 'Picklist' }, observations: [], status: 'resolved' }],
      relationships: [...run.relationships,
        { from: 'policy', to: 'hotel', type: 'policyExpenseType', source: 'v3', status: 'resolved' },
        { from: 'hotel', to: 'entry', type: 'expenseTypeEntryForm', policyKey: 'policy', source: 'v3', status: 'resolved' },
        { from: 'entry', to: 'name', type: 'formField', source: 'v4', status: 'resolved' },
        { from: 'entry', to: 'formField:form%3AexpenseEntry%3Aabc:taxAuthorityId1', type: 'formField', source: 'v4', status: 'resolved' }],
    });
    render(<ConfigurationExportView entityId="us-uat" />);
    await screen.findByRole('option', { name: 'Bayer Austria' });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Expense group' }), 'g');
    const graph = within(await screen.findByLabelText('Configuration relationships'));
    await user.click(graph.getByRole('button', { name: /Hotel Entry/ }));
    const dialog = screen.getByRole('dialog', { name: /Expense Entry Form/ });
    const fields = within(within(dialog).getByRole('table', { name: 'Form fields' }));

    expect(fields.queryByRole('row', { name: /taxAuthorityId1/ })).not.toBeInTheDocument();
    // Neither the marker nor the encoded internal key reaches the UI.
    expect(fields.queryByText('<Unnamed>')).not.toBeInTheDocument();
    expect(fields.queryByText(/form%3A/)).not.toBeInTheDocument();
    expect(within(dialog).getByText(/1 field without a sequence is not shown here/)).toBeVisible();
  });
  it('traces both paths to one list without including another policy’s assignment for the same type', () => {
    const data: ConfigExportView = { ...run,
      objects: [...run.objects, object('p2', 'policy', 'Other'), object('hotel', 'expenseType', 'Hotel'),
        object('entry', 'form', 'Travel'), object('f2', 'formField', 'Cost Center'), object('other', 'form', 'Other form')],
      relationships: [...run.relationships,
        { from: 'group', to: 'p2', type: 'groupPolicy', source: 'v3', status: 'resolved' },
        { from: 'policy', to: 'hotel', type: 'policyExpenseType', source: 'v3', status: 'resolved' },
        { from: 'p2', to: 'hotel', type: 'policyExpenseType', source: 'v3', status: 'resolved' },
        { from: 'hotel', to: 'entry', type: 'expenseTypeEntryForm', policyKey: 'policy', source: 'v3', status: 'partial' },
        { from: 'hotel', to: 'other', type: 'expenseTypeEntryForm', policyKey: 'p2', source: 'v3', status: 'partial' },
        { from: 'entry', to: 'f2', type: 'formField', source: 'v4', status: 'resolved' },
        { from: 'f2', to: 'list', type: 'fieldList', source: 'v4', status: 'resolved' },
      ],
    };
    const model = relationshipsOf(data);
    expect(model.allLists).toHaveLength(1);
    const refs = model.usage.get('list')!;
    expect(refs.map(ref => [ref.assignment.policy.key, ref.assignment.form?.key, ref.field.key]))
      .toEqual([['policy', 'form', 'field'], ['policy', 'entry', 'f2']]);
  });
  it('updates the detail pane when a row is selected in any category tab', async () => {
    // Expanding used to set a suppression flag that made the effect skip the
    // tab switch and the selection, so the detail pane kept the previous object
    // — a payment type or attendee type click left the group on screen.
    const user = userEvent.setup();
    getExportRun.mockResolvedValue({ ...run,
      objects: [...run.objects, object('guest', 'attendeeType', 'Business Guest')],
      relationships: [...run.relationships, { from: 'group', to: 'guest', type: 'groupAttendeeType', status: 'resolved' }],
    });
    render(<ConfigurationExportView entityId="us-uat" />);
    await screen.findByRole('option', { name: 'Bayer Austria' });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Expense group' }), 'g');
    const graph = within(await screen.findByLabelText('Configuration relationships'));
    const inspector = screen.getByRole('complementary', { name: 'Configuration object details' });
    expect(within(inspector).getByRole('heading', { name: 'Bayer Austria' })).toBeInTheDocument();

    await user.click(graph.getByRole('tab', { name: /Attendee Types/ }));
    // Every category row is named, so it is reachable by its object name.
    await user.click(graph.getByRole('button', { name: 'Business Guest' }));
    expect(within(inspector).getByRole('heading', { name: 'Business Guest' })).toBeInTheDocument();
  });

  it('keeps the relationship list scrollable inside its own pane', async () => {
    // The list must scroll in place; before the height chain was fixed the pane
    // grew to fit every row and the whole page scrolled instead.
    const user = userEvent.setup();
    render(<ConfigurationExportView entityId="us-uat" />);
    await screen.findByRole('option', { name: 'Bayer Austria' });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Expense group' }), 'g');
    const graph = await screen.findByLabelText('Configuration relationships');
    // The scroll region is a focusable element with its own overflow.
    const results = within(graph).getByLabelText('Relationship results');
    expect(results).toHaveClass('overflow-auto');
    expect(results).toHaveClass('min-h-0');
    expect(results).toHaveClass('flex-1');
  });

  it('navigates configuration relationships and shows coverage before export', async () => {
    const user = userEvent.setup();
    render(<ConfigurationExportView entityId="us-uat" />);
    await screen.findByRole('option', { name: 'Bayer Austria' });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Expense group' }), 'g');
    const graph = await screen.findByLabelText('Configuration relationships');
    expect(within(graph).getByRole('button', { name: /Austria Policy/ })).toHaveAttribute('aria-expanded', 'true');
    // The form name opens its layout in a dialog, where the list a field binds
    // is reachable and swaps the dialog body instead of stacking another one.
    await user.click(within(graph).getByRole('button', { name: /Entry Form/ }));
    const formDialog = screen.getByRole('dialog', { name: /Expense Entry Form/ });
    await user.click(within(formDialog).getByRole('button', { name: 'Cost Centers' }));
    expect(screen.getByRole('dialog', { name: 'List · Cost Centers' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Back to form' }));
    expect(screen.getByRole('dialog', { name: /Expense Entry Form/ })).toBeVisible();
    await user.click(screen.getAllByRole('button', { name: 'Close' }).pop()!);
    await user.click(screen.getByRole('tab', { name: 'Coverage' }));
    expect(screen.getByText(/2 have v4 metadata/)).toBeVisible();
    expect(screen.getByText('Form ID requires verification')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Export JSON' }));
    expect(screen.getByRole('dialog', { name: 'Export configuration JSON' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Export partial configuration' })).toBeVisible();
  });

  it('keeps the dialog open and explains a failed export inside it', async () => {
    // The toolbar alert sits behind the modal backdrop, so a download failure
    // reported there was invisible and silent to a screen reader.
    const user = userEvent.setup();
    downloadConfiguration.mockRejectedValueOnce(new Error('Export failed: HTTP 500'));
    render(<ConfigurationExportView entityId="us-uat" />);
    await screen.findByRole('option', { name: 'Bayer Austria' });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Expense group' }), 'g');
    await user.click(await screen.findByRole('button', { name: 'Export JSON' }));
    const dialog = screen.getByRole('dialog', { name: 'Export configuration JSON' });
    await user.click(within(dialog).getByRole('button', { name: 'Export partial configuration' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Export failed: HTTP 500');
    expect(within(dialog).getByText('The configuration was not exported.')).toBeVisible();
    // Still open, so the retry is one click away and nothing is lost.
    expect(screen.getByRole('dialog', { name: 'Export configuration JSON' })).toBeVisible();
    // The message lives inside the dialog, not in the toolbar alert behind the
    // modal backdrop, where it would be covered and unannounced.
    expect(within(dialog).getAllByRole('alert')).toHaveLength(1);
  });

  it('confirms a successful export by naming the file and what it contains', async () => {
    const user = userEvent.setup();
    render(<ConfigurationExportView entityId="us-uat" />);
    await screen.findByRole('option', { name: 'Bayer Austria' });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Expense group' }), 'g');
    await user.click(await screen.findByRole('button', { name: 'Export JSON' }));
    const dialog = screen.getByRole('dialog', { name: 'Export configuration JSON' });
    await user.click(within(dialog).getByRole('button', { name: 'Export partial configuration' }));

    // The dialog closes and a status line says what was written.
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Export configuration JSON' })).not.toBeInTheDocument());
    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent('bayer-austria-2026-12-24.json');
    expect(status).toHaveTextContent('revision 3');
    expect(status).toHaveTextContent('with list items');
  });

  it('does not promise a coverage review the dialog does not show', async () => {
    const user = userEvent.setup();
    render(<ConfigurationExportView entityId="us-uat" />);
    await screen.findByRole('option', { name: 'Bayer Austria' });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Expense group' }), 'g');
    await user.click(await screen.findByRole('button', { name: 'Export JSON' }));
    // The old description claimed the dialog reviewed coverage; it only shows
    // counts, so it must not assert a review that did not happen.
    expect(screen.queryByText(/Review the selected revision and its coverage/i)).not.toBeInTheDocument();
    expect(screen.getByText('Confirm what this revision contains before downloading.')).toBeVisible();
  });

  it('names the unresolved items so the confirmation is a real review', async () => {
    const user = userEvent.setup();
    render(<ConfigurationExportView entityId="us-uat" />);
    await screen.findByRole('option', { name: 'Bayer Austria' });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Expense group' }), 'g');
    await user.click(await screen.findByRole('button', { name: 'Export JSON' }));
    const dialog = screen.getByRole('dialog', { name: 'Export configuration JSON' });

    // The fixture has one partial assignment and one gap; the dialog must say so
    // by name rather than only counting them.
    expect(within(dialog).getByText('This package contains unverified items.')).toBeVisible();
    expect(within(dialog).getByText(/1 assignment without confirmed evidence/)).toBeVisible();
    expect(within(dialog).getByText(/1 retrieval gap: Form fields/)).toBeVisible();
  });
});
