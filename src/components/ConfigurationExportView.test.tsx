import { cleanup, render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { relationshipsOf } from './configurationRelationshipsModel';
import { ConfigurationExportView } from './ConfigurationExportView';
import type { ConfigExportView, ConfigObject, ConfigObjectType } from '../configurationExportTypes';

const { getExportGroups, getExportRuns, getExportRun, downloadConfiguration } = vi.hoisted(() => ({ getExportGroups: vi.fn(), getExportRuns: vi.fn(), getExportRun: vi.fn(), downloadConfiguration: vi.fn() }));
vi.mock('../api/configurationExportApi', () => ({ getExportGroups, getExportRuns, getExportRun, downloadConfiguration, changeExportRun: vi.fn(), startExportRun: vi.fn(), getExportListItems: vi.fn(async () => ({ items: [], total: 0 })) }));
const object = (key: string, type: ConfigObjectType, name: string): ConfigObject => ({ key, type, name, sourceIds: { v4: key }, definition: {}, observations: [], status: 'resolved' });
const run: ConfigExportView = {
  id: 'run', entityId: 'us-uat', groupId: 'g', groupName: 'Bayer Austria', state: 'finished', startedAt: '2026-12-24T00:00:00Z', updatedAt: '2026-12-24T00:01:00Z', revision: 3,
  options: { groupId: 'g', lookbackDays: 90, maxReports: 100, maxRequests: 10000, candidateCountry: 'AT', scanReports: true, listItems: true, refresh: false, reportIds: [] },
  stage: 'Validation', requests: 8, reportsListed: 1, reportsInspected: 1, reportsAccepted: 1, pending: 0,
  assignmentsExpected: 2, assignmentsObserved: 1, assignmentsEnriched: 2, listsKnown: 1, listsResolved: 1, itemCount: 0, gapCount: 1, objectCount: 5,
  objects: [object('group', 'expenseGroup', 'Bayer Austria'), object('policy', 'policy', 'Austria Policy'), object('form', 'form', 'Entry Form'), object('field', 'formField', 'Cost Center'), object('list', 'list', 'Cost Centers')],
  relationships: [{ from: 'group', to: 'policy', type: 'groupPolicy', source: 'v3', status: 'resolved' }, { from: 'policy', to: 'form', type: 'policyReportForm', source: 'v4', status: 'partial' }, { from: 'form', to: 'field', type: 'formField', source: 'v4', status: 'resolved' }, { from: 'field', to: 'list', type: 'fieldList', source: 'v4', status: 'resolved' }],
  assignments: [{ key: 'assignment', policyKey: 'policy', formKeys: ['form'], status: 'partial', reason: 'Form ID requires verification', metadataOnly: true }],
  gaps: [{ key: 'missing', objectKey: 'form', stage: 'Form fields', reason: 'Form name unverified', retryable: false }], events: [{ time: '2026-12-24T00:01:00Z', stage: 'Validation', message: 'Collection finished' }],
};
beforeEach(() => {
  getExportGroups.mockResolvedValue({ groups: [{ id: 'g', name: 'Bayer Austria' }] });
  getExportRuns.mockResolvedValue({ runs: [run] });
  getExportRun.mockResolvedValue(run);
  downloadConfiguration.mockResolvedValue(new Blob(['{}'], { type: 'application/json' }));
  // jsdom implements neither method; the download path needs both to run.
  if (typeof URL.createObjectURL !== 'function') {
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: () => 'blob:mock-configuration' });
  }
  if (typeof URL.revokeObjectURL !== 'function') {
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: () => undefined });
  }
});
afterEach(cleanup);
describe('Configuration Export workspace', () => {
  it('offers a report country and modification window for new runs without user filters', async () => {
    getExportRuns.mockResolvedValue({ runs: [] });
    render(<ConfigurationExportView entityId="us-uat" />);
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Expense group' }), 'g');
    await userEvent.click(screen.getByText('Retrieval options'));
    expect(screen.getByLabelText('Report country (ISO code)')).toHaveValue('AT');
    expect(screen.getByLabelText('Modified within (days)')).toHaveValue(90);
    expect(screen.getByLabelText('Search approved reports')).toBeChecked();
    expect(screen.queryByText(/Maximum users/)).not.toBeInTheDocument();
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
    expect(select).toHaveValue('g');
    await user.type(search, 'missing');
    expect(screen.getByText('No matching expense groups')).toBeVisible();
    expect(select).toHaveValue('g');
    await user.clear(search);
    await user.type(search, 'A-42{Enter}');
    expect(select).toHaveValue('a-42');
    expect(search).toHaveValue('');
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
    await user.click(hotel.getByRole('button', { name: /Hotel Entry/ }));
    expect(hotel.getByRole('button', { name: /Hotel Entry/ })).toHaveAttribute('aria-expanded', 'true');
    expect(entries.getByRole('button', { name: /Mileage Entry/ })).toHaveAttribute('aria-expanded', 'false');
    await user.click(graph.getByRole('tab', { name: /Lists/ }));
    await user.click(graph.getByRole('button', { name: /Cost Centers/ }));
    expect(graph.getByRole('table', { name: 'List usage' })).toHaveTextContent('Cost Center');
  });
  it('shows all entry fields in sequence, including fields without lists, and keeps them visible when inspecting a field', async () => {
    const user = userEvent.setup();
    getExportRun.mockResolvedValue({ ...run,
      objects: [...run.objects, object('hotel', 'expenseType', 'Hotel'),
        { ...object('entry', 'form', 'Hotel Entry'), definition: { formType: 'expenseEntry' } },
        { ...object('amount', 'formField', 'Amount'), definition: { fieldSequence: 2, isRequired: false, dataType: 'Decimal', controlType: 'Edit' } },
        { ...object('date', 'formField', 'Date'), definition: { Sequence: '1', Required: 'Y' } }],
      relationships: [...run.relationships,
        { from: 'policy', to: 'hotel', type: 'policyExpenseType', source: 'v3', status: 'resolved' },
        { from: 'hotel', to: 'entry', type: 'expenseTypeEntryForm', policyKey: 'policy', source: 'v3', status: 'resolved' },
        { from: 'entry', to: 'amount', type: 'formField', source: 'v4', status: 'resolved' },
        { from: 'entry', to: 'date', type: 'formField', source: 'v1.1', status: 'resolved' }],
    });
    render(<ConfigurationExportView entityId="us-uat" />);
    await screen.findByRole('option', { name: 'Bayer Austria' });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Expense group' }), 'g');
    const graph = within(await screen.findByLabelText('Configuration relationships'));
    await user.click(graph.getByRole('button', { name: /Hotel Entry/ }));
    expect(graph.getAllByRole('button', { name: /^(Date|Amount)$/ }).map(node => node.textContent)).toEqual(['Date', 'Amount']);
    const fields = within(graph.getByRole('table', { name: 'Form fields' }));
    expect(fields.getByRole('row', { name: /Amount/ })).toHaveTextContent('EditDecimalNo');
    expect(fields.getByRole('row', { name: /Date/ })).toHaveTextContent('Yes');
    await user.click(graph.getByRole('button', { name: 'Amount' }));
    expect(graph.getByRole('button', { name: 'Date' })).toBeVisible();
  });
  it('shows a readable label for a field that is defined but not enabled on the form', async () => {
    // These fields come back with no fieldName and no fieldSequence. The server
    // marks them `<Unnamed>`; the table must not render that marker or the
    // internal key, and must offer the readable field ID instead.
    const user = userEvent.setup();
    getExportRun.mockResolvedValue({ ...run,
      objects: [...run.objects, object('hotel', 'expenseType', 'Hotel'),
        { ...object('entry', 'form', 'Hotel Entry'), definition: { formType: 'expenseEntry' } },
        { key: 'formField:form%3AexpenseEntry%3Aabc:taxAuthorityId1', type: 'formField', name: '<Unnamed>',
          sourceIds: { fieldId: 'taxAuthorityId1' }, definition: { controlType: 'Picklist' }, observations: [], status: 'resolved' }],
      relationships: [...run.relationships,
        { from: 'policy', to: 'hotel', type: 'policyExpenseType', source: 'v3', status: 'resolved' },
        { from: 'hotel', to: 'entry', type: 'expenseTypeEntryForm', policyKey: 'policy', source: 'v3', status: 'resolved' },
        { from: 'entry', to: 'formField:form%3AexpenseEntry%3Aabc:taxAuthorityId1', type: 'formField', source: 'v4', status: 'resolved' }],
    });
    render(<ConfigurationExportView entityId="us-uat" />);
    await screen.findByRole('option', { name: 'Bayer Austria' });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Expense group' }), 'g');
    const graph = within(await screen.findByLabelText('Configuration relationships'));
    await user.click(graph.getByRole('button', { name: /Hotel Entry/ }));

    const fields = within(graph.getByRole('table', { name: 'Form fields' }));
    expect(fields.getByRole('button', { name: 'taxAuthorityId1 (not enabled)' })).toBeVisible();
    // Neither the marker nor the encoded internal key reaches the UI.
    expect(fields.queryByText('<Unnamed>')).not.toBeInTheDocument();
    expect(fields.queryByText(/form%3A/)).not.toBeInTheDocument();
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
  it('navigates configuration relationships and shows coverage before export', async () => {
    const user = userEvent.setup();
    render(<ConfigurationExportView entityId="us-uat" />);
    await screen.findByRole('option', { name: 'Bayer Austria' });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Expense group' }), 'g');
    const graph = await screen.findByLabelText('Configuration relationships');
    expect(within(graph).getByRole('button', { name: /Austria Policy/ })).toHaveAttribute('aria-expanded', 'true');
    await user.click(within(graph).getByRole('button', { name: /Entry Form/ }));
    const headerFields = within(graph).getByRole('table', { name: 'Form fields' });
    expect(within(headerFields).getByRole('button', { name: 'Cost Centers' })).toBeVisible();
    await user.click(within(graph).getByRole('button', { name: /^Cost Center$/ }));
    const inspector = screen.getByRole('complementary', { name: 'Configuration object details' });
    expect(within(inspector).getByRole('heading', { name: 'Cost Center' })).toBeInTheDocument();
    await user.click(within(inspector).getByRole('button', { name: /Cost Centers/ }));
    await waitFor(() => expect(within(inspector).getByRole('heading', { name: 'Cost Centers' })).toBeInTheDocument());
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
    expect(status).toHaveTextContent('bayer-austria-configuration-r3-2026-12-24.json');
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
