import { fireEvent, render, screen, waitFor, within, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchLinkedReportValue, fetchReportFormFields } from '../api/reportFormFieldsApi';
import { fetchExpenseFormFields } from '../api/expenseFormFieldsApi';
import { customFieldTypeCode, fitEntryColumnsToListWidth, fitToWidthUrl, ReportsView } from './ReportsView';
import { getActiveEntityId } from '../entities/entityStore';
import { getCategoryNavigationRequest, peekReportSearch, requestReportSearch, resetViewNavigation, takeUserProfile } from '../state/viewNavigation';
import { WorkspaceVisible } from '../state/workspaceVisibility';
import type { EntriesResult, ExpenseEntry, ExpenseReport, ReportSearchResult, TravelRequestExpectedExpenseV4 } from '../types';

const {
  searchReports,
  fetchAllReports,
  fetchReportEntries,
  fetchReportById,
  resolveReportOwnerLoginId,
  fetchReportV4,
  fetchReportExceptionsV4,
  fetchReportCommentsV4,
  fetchReportRequestAssociations,
  fetchTravelRequestV4,
  fetchTravelRequestCustomFieldDetail,
  fetchTravelRequestExpectedExpenseV4,
  fetchReportExpensesV4,
  fetchExpenseEntryReceipt,
  fetchExpenseReportImage,
  fetchExpenseExceptionsV4,
  fetchExpenseCommentsV4,
  fetchExpenseAttendeesV4,
  resolveIdentityUserIdV4,
  getUserProfile,
  fetchSpendDocumentReceipt,
  downloadSpendDocument,
  references,
  loadReportReferences,
  ensureLocationsLoaded,
  getReportReferences,
} = vi.hoisted(() => ({
  fetchSpendDocumentReceipt: vi.fn(),
  downloadSpendDocument: vi.fn(),
  searchReports: vi.fn(),
  fetchAllReports: vi.fn(),
  fetchReportEntries: vi.fn(),
  fetchReportById: vi.fn(),
  resolveReportOwnerLoginId: vi.fn(),
  fetchReportV4: vi.fn(),
  fetchReportExceptionsV4: vi.fn(),
  fetchReportCommentsV4: vi.fn(),
  fetchReportRequestAssociations: vi.fn(),
  fetchTravelRequestV4: vi.fn(),
  fetchTravelRequestCustomFieldDetail: vi.fn(),
  fetchTravelRequestExpectedExpenseV4: vi.fn(),
  fetchReportExpensesV4: vi.fn(),
  fetchExpenseEntryReceipt: vi.fn(),
  fetchExpenseReportImage: vi.fn(),
  fetchExpenseExceptionsV4: vi.fn(),
  fetchExpenseCommentsV4: vi.fn(),
  fetchExpenseAttendeesV4: vi.fn(),
  resolveIdentityUserIdV4: vi.fn(),
  getUserProfile: vi.fn(),
  references: {
    policyNameById: new Map<string, string>(),
    paymentTypeNameById: new Map<string, string>(),
    expenseTypeNameByCode: new Map<string, string>(),
    attendeeTypeNameByCode: new Map<string, string>(),
    formNameById: new Map<string, string>(),
    locationNameById: new Map<string, string>(),
  },
  loadReportReferences: vi.fn(),
  ensureLocationsLoaded: vi.fn(),
  getReportReferences: vi.fn(),
}));

vi.mock('../api/reportsApi', () => ({
  searchReports,
  fetchAllReports,
  fetchReportEntries,
  fetchReportById,
  resolveReportOwnerLoginId,
  fetchReportV4,
  fetchReportExceptionsV4,
  fetchReportCommentsV4,
  fetchReportRequestAssociations,
  fetchTravelRequestV4,
  fetchTravelRequestCustomFieldDetail,
  fetchTravelRequestExpectedExpenseV4,
  fetchReportExpensesV4,
  fetchExpenseEntryReceipt,
  fetchExpenseReportImage,
  fetchExpenseExceptionsV4,
  fetchExpenseCommentsV4,
  fetchExpenseAttendeesV4,
  resolveIdentityUserIdV4,
}));

vi.mock('../api/reportFormFieldsApi', () => ({
  fetchReportFormFields: vi.fn().mockResolvedValue([]),
  fetchLinkedReportValue: vi.fn(),
}));

vi.mock('../api/expenseFormFieldsApi', () => ({ fetchExpenseFormFields: vi.fn().mockResolvedValue([]) }));

vi.mock('../api/identityApi', () => ({ getUserProfile }));

vi.mock('../api/spendDocumentsApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/spendDocumentsApi')>()),
  fetchSpendDocumentReceipt,
  downloadSpendDocument,
}));

vi.mock('./reportsReferences', () => ({
  EMPTY_REFERENCES: references,
  loadReportReferences,
  ensureLocationsLoaded,
  getReportReferences,
}));

const REPORT1: ExpenseReport = {
  ID: 'rpt-1',
  Name: 'Berlin trip',
  Total: 1900,
  CurrencyCode: 'EUR',
  Country: 'DE',
  CountrySubdivision: 'DE-BE',
  CreateDate: '2026-01-05T10:00:00',
  SubmitDate: '2026-01-08T09:30:00',
  ProcessingPaymentDate: '2026-01-20T00:00:00',
  PaidDate: '2026-02-01T00:00:00',
  OwnerLoginID: 'jane.doe@example.com',
  OwnerName: 'Jane Doe',
  ApproverLoginID: 'max.manager@example.com',
  ApproverName: 'Max Manager',
  ApprovalStatusName: 'Approved',
  ApprovalStatusCode: 'A_APPR',
  PaymentStatusName: 'Paid',
  PaymentStatusCode: 'P_PAID',
  LastModifiedDate: '2026-02-01T01:00:00',
  PersonalAmount: 50,
  AmountDueEmployee: 1800,
  AmountDueCompanyCard: 50,
  TotalClaimedAmount: 1870,
  TotalApprovedAmount: 1850,
  LedgerName: 'DEFAULT',
  PolicyID: 'policy-1',
  EverSentBack: false,
  HasException: false,
  ReceiptsReceived: true,
  URI: 'https://us.api.concursolutions.com/api/v3.0/expense/reports/rpt-1',
};

const REPORT2: ExpenseReport = {
  ID: 'rpt-2',
  Name: 'Office supplies',
  Total: 42.5,
  CurrencyCode: 'USD',
  Country: 'US',
  CreateDate: '2025-12-20T14:00:00',
  SubmitDate: '2026-01-02T09:00:00',
  OwnerLoginID: 'john.smith@example.com',
  OwnerName: 'John Smith',
  ApprovalStatusName: 'Not Submitted',
  ApprovalStatusCode: 'A_NOTF',
  PaymentStatusName: 'Not Paid',
  PaymentStatusCode: 'P_NOTP',
};

const ENTRY1: ExpenseEntry = {
  ID: 'e1',
  ExpenseID: 'exp-uuid-1',
  ExpenseTypeName: 'Hotel',
  ExpenseTypeCode: 'HOTEL',
  TransactionDate: '2026-01-06',
  TransactionAmount: 800,
  TransactionCurrencyCode: 'EUR',
  PostedAmount: 820,
  VendorDescription: 'Hotel Berlin Mitte',
  Description: 'Two nights',
  PaymentTypeName: 'Cash',
  LocationName: 'Berlin',
  LocationCountry: 'DE',
  SpendCategoryName: 'Lodging',
  AllocationType: 'N',
  IsPersonal: false,
  HasExceptions: true,
  HasImage: true,
  LastModified: '2026-01-09T12:30:00',
  Comment: '',
  VendorListItemName: null,
  Custom1: { Type: 'Text', Value: 'Cost center 42', Code: 'CC42' },
  Custom2: { Type: 'Text', Value: '' },
};

const ENTRY2: ExpenseEntry = {
  ID: 'e2',
  ExpenseID: 'exp-uuid-2',
  ExpenseTypeName: 'Dinner',
  TransactionDate: '2026-01-07',
  TransactionAmount: 65.5,
  TransactionCurrencyCode: 'EUR',
  PostedAmount: 65.5,
  VendorDescription: 'Restaurant',
  PaymentTypeName: 'Cash',
  HasComments: true,
  IsPersonal: true,
};

function reportsResult(reports: ExpenseReport[], hasMore = false): ReportSearchResult {
  return { reports, hasMore };
}

function entriesResult(entries: ExpenseEntry[], hasMore = false): EntriesResult {
  return { entries, hasMore };
}

beforeEach(() => {
  vi.clearAllMocks();
  resetViewNavigation();
  vi.mocked(fetchReportFormFields).mockResolvedValue([]);
  vi.mocked(fetchExpenseFormFields).mockResolvedValue([]);
  vi.mocked(fetchLinkedReportValue).mockResolvedValue('Operations');
  sessionStorage.clear();
  references.policyNameById.clear();
  references.paymentTypeNameById.clear();
  references.expenseTypeNameByCode.clear();
  references.attendeeTypeNameByCode.clear();
  references.formNameById.clear();
  references.locationNameById.clear();
  loadReportReferences.mockResolvedValue(references);
  ensureLocationsLoaded.mockResolvedValue(undefined);
  getReportReferences.mockReturnValue(references);
  fetchReportV4.mockResolvedValue({ userId: 'user-uuid', report: {} });
  fetchReportExceptionsV4.mockResolvedValue([]);
  fetchReportCommentsV4.mockResolvedValue([]);
  fetchReportRequestAssociations.mockResolvedValue([]);
  fetchTravelRequestV4.mockResolvedValue({});
  fetchTravelRequestExpectedExpenseV4.mockResolvedValue({});
  fetchTravelRequestCustomFieldDetail.mockResolvedValue({});
  resolveIdentityUserIdV4.mockResolvedValue('user-uuid');
  fetchReportExpensesV4.mockResolvedValue([]);
  fetchExpenseEntryReceipt.mockResolvedValue({
    id: 'e1',
    sourceUrl: 'https://www-us.example.test/imaging/web/file/signed',
    blob: new Blob(['receipt'], { type: 'application/pdf' }),
    contentType: 'application/pdf',
  });
  fetchExpenseReportImage.mockResolvedValue({
    id: 'rpt-1',
    sourceUrl: 'https://www-us.example.test/imaging/web/file/report',
    blob: new Blob(['report'], { type: 'application/pdf' }),
    contentType: 'application/pdf',
  });
  fetchExpenseExceptionsV4.mockResolvedValue([]);
  fetchExpenseCommentsV4.mockResolvedValue([]);
  fetchExpenseAttendeesV4.mockResolvedValue({ attendees: [], noShowAttendeeCount: 0 });
  getUserProfile.mockImplementation((id: string) => Promise.resolve({ id, userName: `${id}@example.com` }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function searchByLoginId(loginId = 'jane') {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Login ID'), loginId);
  await user.click(screen.getByRole('button', { name: /^search$/i }));
  return user;
}

/** Select the first report and open the focused entries workspace. */
async function openEntriesDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByText('Berlin trip'));
  const panel = screen.getByRole('complementary', { name: /report details/i });
  await user.click(within(panel).getByRole('button', { name: /retrieve entries/i }));
  return screen.findByRole('region', { name: /expense entries for berlin trip/i });
}

/** Open the Advance search dialog. */
async function openAdvancedDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /advance search/i }));
  return screen.findByRole('dialog', { name: /advance search/i });
}

async function expandReportSection(
  user: ReturnType<typeof userEvent.setup>,
  panel: HTMLElement,
  title: string,
) {
  const button = within(panel).getByRole('button', { name: new RegExp(`expand ${title}`, 'i') });
  await user.click(button);
  return button;
}

async function openApiDetails(user: ReturnType<typeof userEvent.setup>, panel: HTMLElement) {
  await user.click(within(panel).getByRole('button', { name: 'API details' }));
  return screen.findByRole('dialog', { name: 'Report API details' });
}

async function openEntryApiDetails(user: ReturnType<typeof userEvent.setup>, details: HTMLElement) {
  await user.click(within(details).getByRole('button', { name: 'API details' }));
  return screen.findByRole('dialog', { name: 'Entry API details' });
}

describe('ReportsView', () => {
  it('opens receipt PDFs fitted to the pane width and leaves images untouched', () => {
    expect(fitToWidthUrl('blob:receipt-pdf', 'application/pdf'))
      .toBe('blob:receipt-pdf#zoom=page-width&view=FitH');
    // The replacement keeps the fragment out of the fetched resource and
    // replaces any fragment the caller already supplied.
    expect(fitToWidthUrl('blob:receipt-pdf#page=2', 'application/pdf'))
      .toBe('blob:receipt-pdf#zoom=page-width&view=FitH');
    expect(fitToWidthUrl('blob:receipt-jpg', 'image/jpeg')).toBe('blob:receipt-jpg');
  });

  it('fits entry columns to the available list width while preserving readable minimums', () => {
    expect(fitEntryColumnsToListWidth(420)).toEqual([128, 240, 160]);
    expect(fitEntryColumnsToListWidth(648)).toEqual([143, 321, 184]);
    expect(fitEntryColumnsToListWidth(1000)).toEqual([176, 584, 240]);
  });

  it('refits entry columns when the entry list pane is resized', async () => {
    const callbacks: ResizeObserverCallback[] = [];
    class ResizeObserverMock {
      constructor(callback: ResizeObserverCallback) {
        callbacks.push(callback);
      }

      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', ResizeObserverMock);
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    fetchReportEntries.mockResolvedValue(entriesResult([ENTRY1]));
    render(<ReportsView />);
    const user = await searchByLoginId();
    await openEntriesDialog(user);

    const entryList = screen.getByLabelText('Scrollable entry list');
    Object.defineProperty(entryList, 'clientWidth', { configurable: true, value: 900 });
    callbacks.forEach((callback) => callback([], {} as ResizeObserver));

    await waitFor(() => {
      expect(screen.getByRole('separator', { name: 'Resize Date column' })).toHaveAttribute('aria-valuenow', '176');
      expect(screen.getByRole('separator', { name: 'Resize Expense type column' })).toHaveAttribute('aria-valuenow', '484');
      expect(screen.getByRole('separator', { name: 'Resize Amount column' })).toHaveAttribute('aria-valuenow', '240');
    });

    Object.defineProperty(entryList, 'clientWidth', { configurable: true, value: 700 });
    callbacks.forEach((callback) => callback([], {} as ResizeObserver));

    await waitFor(() => {
      expect(screen.getByRole('separator', { name: 'Resize Date column' })).toHaveAttribute('aria-valuenow', '154');
      expect(screen.getByRole('separator', { name: 'Resize Expense type column' })).toHaveAttribute('aria-valuenow', '347');
      expect(screen.getByRole('separator', { name: 'Resize Amount column' })).toHaveAttribute('aria-valuenow', '199');
    });
  });

  it('uses compact letter codes for known custom field types', () => {
    expect(['Amount', 'Boolean', 'Connected List', 'Date', 'Integer', 'List', 'Number', 'Text'].map(customFieldTypeCode))
      .toEqual(['A', 'B', 'C', 'D', 'I', 'L', 'N', 'T']);
    expect(customFieldTypeCode('t')).toBe('T');
    expect(customFieldTypeCode('Unsupported')).toBe('Unsupported');
  });

  it('keeps only login ID and report ID on the main row; the rest lives in the advanced dialog', async () => {
    const user = userEvent.setup();
    render(<ReportsView />);

    const filterRow = screen.getByTestId('report-filter-row');
    expect(within(filterRow).getByLabelText('Login ID')).toBeInTheDocument();
    expect(within(filterRow).getByLabelText('Report ID')).toBeInTheDocument();
    expect(within(filterRow).getByRole('button', { name: /^search$/i })).toBeDisabled();
    expect(within(filterRow).getByRole('button', { name: /^clear$/i })).toBeDisabled();
    expect(within(filterRow).getByRole('button', { name: /advance search/i })).toBeInTheDocument();
    expect(filterRow).toHaveClass('flex-nowrap', 'min-w-0');
    // Each filter sits in an equal-share flex slot so the row stays within the page.
    const flexSlots = filterRow.querySelectorAll(':scope > .min-w-0.flex-1.basis-0');
    expect(flexSlots).toHaveLength(2);

    // The advanced filters are hidden until the dialog is opened.
    expect(screen.queryByLabelText('Approval status')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Payment status')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Country/Region')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Has images')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Has attendees')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Expense type code')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Attendee type code')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Created from')).not.toBeInTheDocument();

    const dialog = await openAdvancedDialog(user);
    expect(within(dialog).getByLabelText('Approver Login ID')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Approval status')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Payment status')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Country/Region')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Has images')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Has attendees')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Expense type code')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Attendee type code')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Created from')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Created to')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Submitted from')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Submitted to')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Paid from')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Paid to')).toBeInTheDocument();

    expect(screen.getByText(/search expense reports/i)).toBeInTheDocument();
  });

  it('orders the country options by two-letter code rather than by name', async () => {
    const user = userEvent.setup();
    render(<ReportsView />);

    const dialog = await openAdvancedDialog(user);
    const codes = within(within(dialog).getByLabelText('Country/Region'))
      .getAllByRole('option')
      .slice(1)
      .map((option) => (option as HTMLOptionElement).value);

    expect(codes.length).toBeGreaterThan(200);
    expect(codes).toEqual([...codes].sort((a, b) => a.localeCompare(b)));
    // The name-ordered source file starts with Afghanistan (AF); by code the
    // first entry is Andorra (AD) and Germany lands among the D codes.
    expect(codes[0]).toBe('AD');
    expect(codes.indexOf('DE')).toBeGreaterThan(codes.indexOf('CZ'));
    expect(codes.indexOf('DE')).toBeLessThan(codes.indexOf('FR'));
  });

  it('offers expense type codes and names from the expense group snapshot as a dropdown', async () => {
    references.expenseTypeNameByCode.set('AIRFR', 'Airfare');
    references.expenseTypeNameByCode.set('HOTEL', 'Lodging');
    const user = userEvent.setup();
    searchReports.mockResolvedValue(reportsResult([]));
    render(<ReportsView />);

    const dialog = await openAdvancedDialog(user);
    const select = within(dialog).getByLabelText('Expense type code');
    expect(select.tagName).toBe('SELECT');
    const options = within(select).getAllByRole('option').map((option) => option.textContent);
    // Sorted by code, with the raw code kept as the option value because that
    // is what the Reports v3 filter matches on.
    expect(options).toEqual(['Any', 'AIRFR — Airfare', 'HOTEL — Lodging']);
    expect(within(select).getByRole('option', { name: 'AIRFR — Airfare' })).toHaveValue('AIRFR');

    await user.selectOptions(select, 'HOTEL');
    await user.click(within(dialog).getByRole('button', { name: /^done$/i }));

    const filters = screen.getByLabelText('Active advance search filters');
    expect(within(filters).getByText(/Expense type:/)).toBeInTheDocument();
    expect(within(filters).getByText('HOTEL — Lodging')).toBeInTheDocument();
    expect(within(filters).getByRole('button', { name: 'Remove Expense type filter' })).toBeInTheDocument();
  });

  it('offers attendee type codes from the expense group snapshot and searches with the code', async () => {
    references.attendeeTypeNameByCode.set('BUSGUEST', 'Business guest');
    references.attendeeTypeNameByCode.set('EMPLOYEE', 'Employee');
    const user = userEvent.setup();
    searchReports.mockResolvedValue(reportsResult([]));
    render(<ReportsView />);

    const dialog = await openAdvancedDialog(user);
    const select = within(dialog).getByLabelText('Attendee type code');
    expect(within(select).getAllByRole('option').map((option) => option.textContent))
      .toEqual(['Any', 'BUSGUEST — Business guest', 'EMPLOYEE — Employee']);

    await user.selectOptions(select, 'EMPLOYEE');
    await user.click(within(dialog).getByRole('button', { name: /^done$/i }));

    const filters = screen.getByLabelText('Active advance search filters');
    expect(within(filters).getByText('EMPLOYEE — Employee')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^search$/i }));
    await waitFor(() => expect(searchReports).toHaveBeenCalledWith({ attendeeTypeCode: 'EMPLOYEE' }));
  });

  it('keeps a restored attendee type code selectable when the snapshot no longer has it', async () => {
    sessionStorage.setItem('concur-admin:reports-view:default', JSON.stringify({
      loginId: 'jane.doe@example.com',
      reportId: '',
      advanced: { attendeeTypeCode: 'RETIRED' },
      result: null,
      lastQuery: null,
      selectedId: null,
      entries: null,
      entriesOpen: false,
    }));
    const user = userEvent.setup();
    render(<ReportsView />);

    const dialog = await openAdvancedDialog(user);
    const select = within(dialog).getByLabelText('Attendee type code');
    await waitFor(() => expect(select).toHaveValue('RETIRED'));
    expect(within(select).getByRole('option', { name: 'RETIRED — not in the current snapshot' }))
      .toHaveValue('RETIRED');
  });

  it('keeps a restored expense type code selectable when the snapshot no longer has it', async () => {
    // A code from an earlier session must stay applied: silently dropping it
    // would change the search without the user asking.
    sessionStorage.setItem('concur-admin:reports-view:default', JSON.stringify({
      loginId: 'jane.doe@example.com',
      reportId: '',
      advanced: { expenseTypeCode: 'RETIRED' },
      result: null,
      lastQuery: null,
      selectedId: null,
      entries: null,
      entriesOpen: false,
    }));
    const user = userEvent.setup();
    render(<ReportsView />);

    const dialog = await openAdvancedDialog(user);
    const select = within(dialog).getByLabelText('Expense type code');
    await waitFor(() => expect(select).toHaveValue('RETIRED'));
    expect(within(select).getByRole('option', { name: 'RETIRED — not in the current snapshot' }))
      .toHaveValue('RETIRED');

    await user.click(screen.getByRole('button', { name: /^search$/i }));
    await waitFor(() => expect(searchReports).toHaveBeenCalledWith({ loginId: 'jane.doe@example.com', expenseTypeCode: 'RETIRED' }));
  });

  it('searches with the combined filters and renders the result list', async () => {
    const user = userEvent.setup();
    references.expenseTypeNameByCode.set('AIRFR', 'Airfare');
    searchReports.mockResolvedValue(reportsResult([REPORT1, REPORT2]));
    render(<ReportsView />);

    await user.type(screen.getByLabelText('Login ID'), 'jane.doe@example.com');
    const dialog = await openAdvancedDialog(user);
    await user.selectOptions(within(dialog).getByLabelText('Approval status'), 'A_APPR');
    await user.selectOptions(within(dialog).getByLabelText('Payment status'), 'P_PAID');
    await user.selectOptions(within(dialog).getByLabelText('Country/Region'), 'DE');
    fireEvent.change(within(dialog).getByLabelText('Created from'), { target: { value: '2026-01-01' } });
    fireEvent.change(within(dialog).getByLabelText('Created to'), { target: { value: '2026-01-31' } });
    fireEvent.change(within(dialog).getByLabelText('Submitted from'), { target: { value: '2026-01-05' } });
    fireEvent.change(within(dialog).getByLabelText('Submitted to'), { target: { value: '2026-01-15' } });
    fireEvent.change(within(dialog).getByLabelText('Paid from'), { target: { value: '2026-02-01' } });
    fireEvent.change(within(dialog).getByLabelText('Paid to'), { target: { value: '2026-02-28' } });
    await user.selectOptions(within(dialog).getByLabelText('Has images'), 'true');
    await user.selectOptions(within(dialog).getByLabelText('Has attendees'), 'false');
    await user.selectOptions(within(dialog).getByLabelText('Expense type code'), 'AIRFR');
    await user.click(within(dialog).getByRole('button', { name: /^done$/i }));
    await user.click(screen.getByRole('button', { name: /^search$/i }));

    await waitFor(() =>
      expect(searchReports).toHaveBeenCalledWith({
        loginId: 'jane.doe@example.com',
        approvalStatusCode: 'A_APPR',
        paymentStatusCode: 'P_PAID',
        countryCode: 'DE',
        createdAfter: '2026-01-01',
        createdBefore: '2026-01-31',
        submittedAfter: '2026-01-05',
        submittedBefore: '2026-01-15',
        paidAfter: '2026-02-01',
        paidBefore: '2026-02-28',
        expenseTypeCode: 'AIRFR',
        hasImages: true,
        hasAttendees: false,
      }),
    );

    const list = await screen.findByRole('list', { name: /report search results/i });
    const cards = within(list).getAllByRole('listitem');
    expect(cards).toHaveLength(2);
    expect(within(cards[0]).getByText('Berlin trip')).toBeInTheDocument();
    expect(within(cards[0]).getByText('Jane Doe')).toBeInTheDocument();
    expect(within(cards[0]).getByText('Approved')).toBeInTheDocument();
    expect(within(cards[0]).getByText('Paid')).toBeInTheDocument();
    expect(within(cards[0]).queryByText(/Approval:/)).not.toBeInTheDocument();
    expect(within(cards[0]).getByText(REPORT1.ID)).toBeInTheDocument();
    expect(within(cards[0]).queryByRole('button', { name: 'Header details' })).not.toBeInTheDocument();
    expect(within(cards[0]).getByRole('button', { name: 'Open report' })).toBeInTheDocument();
    expect(within(cards[0]).getByText(/1,900\.00 EUR/)).toBeInTheDocument();
    expect(within(cards[0]).getByText('Submitted')).toBeInTheDocument();
    expect(within(cards[0]).getByText('2026-01-08')).toBeInTheDocument();
    expect(screen.getByText('2 results')).toBeInTheDocument();
    expect(list).toHaveClass('2xl:grid-cols-3');
  });

  it('searches the queued login ID on mount when arriving from a user profile', async () => {
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    requestReportSearch(' henry.gu@example.com ');

    render(<ReportsView />);

    await waitFor(() => expect(searchReports).toHaveBeenCalledWith({ loginId: 'henry.gu@example.com' }));
    expect(screen.getByLabelText('Login ID')).toHaveValue('henry.gu@example.com');
    expect(await screen.findByText('Berlin trip')).toBeInTheDocument();
    // The request is one-shot: it must not replay on the next mount.
    expect(peekReportSearch()).toBeNull();
  });

  it('clears stale advanced filters when auto-searching an arriving user', async () => {
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    // A previous session left advanced filters behind; those belong to an
    // earlier search, not to the user we were sent here to inspect.
    sessionStorage.setItem('concur-admin:reports-view:default', JSON.stringify({
      loginId: 'someone.else@example.com',
      reportId: '',
      advanced: { approvalStatusCode: 'A_APPR', countryCode: 'DE' },
      result: null,
      lastQuery: null,
      selectedId: null,
      entries: null,
      entriesOpen: false,
    }));
    requestReportSearch('henry.gu@example.com');

    render(<ReportsView />);

    await waitFor(() => expect(searchReports).toHaveBeenCalledWith({ loginId: 'henry.gu@example.com' }));
    expect(screen.queryByText('Approval:')).not.toBeInTheDocument();
  });

  it('searches a queued login ID when returning to an open Reports workspace', async () => {
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    const view = (visible: boolean) => <WorkspaceVisible.Provider value={visible}><ReportsView /></WorkspaceVisible.Provider>;
    const { rerender } = render(view(true));

    rerender(view(false));
    requestReportSearch('henry.gu@example.com');
    expect(searchReports).not.toHaveBeenCalled();
    rerender(view(true));

    expect(await screen.findByText('Berlin trip')).toBeVisible();
    expect(searchReports).toHaveBeenCalledExactlyOnceWith({ loginId: 'henry.gu@example.com' });
  });

  it('does not search when no report request is queued', async () => {
    render(<ReportsView />);

    await waitFor(() => expect(screen.getByLabelText('Login ID')).toHaveValue(''));
    expect(searchReports).not.toHaveBeenCalled();
  });

  it('marks exceptions beside the report name without adding an exception status pill', async () => {
    searchReports.mockResolvedValue(reportsResult([{ ...REPORT1, HasException: true }]));
    render(<ReportsView />);
    await searchByLoginId();

    const card = within(await screen.findByRole('list', { name: /report search results/i })).getByRole('listitem');
    expect(within(card).getByRole('img', { name: 'Exception' })).toBeInTheDocument();
    expect(within(card).queryByText(/^Exception$/)).not.toBeInTheDocument();
  });

  it('defaults to newest creation dates first and sorts every report card field in both directions', async () => {
    searchReports.mockResolvedValue(reportsResult([REPORT2, REPORT1]));
    render(<ReportsView />);
    const user = await searchByLoginId();

    const list = await screen.findByRole('list', { name: /report search results/i });
    expect(within(list).getByText('2026-01-05')).toBeInTheDocument();
    expect(within(list).getByText('2025-12-20')).toBeInTheDocument();

    const visibleCardNames = () => within(list).getAllByRole('listitem')
      .map((card) => within(card).getByRole('heading').textContent);
    const sortSelect = screen.getByLabelText('Sort reports by');
    const direction = screen.getByRole('button', { name: /toggle report sort direction/i });
    expect(sortSelect).toHaveValue('created');
    expect(within(sortSelect).queryByRole('option', { name: 'API order' })).not.toBeInTheDocument();
    expect(direction).toHaveTextContent('Descending');
    expect(visibleCardNames()).toEqual(['Berlin trip', 'Office supplies']);
    await user.click(direction);
    expect(direction).toHaveTextContent('Ascending');
    expect(visibleCardNames()).toEqual(['Office supplies', 'Berlin trip']);
    await user.click(direction);
    expect(direction).toHaveTextContent('Descending');
    expect(visibleCardNames()).toEqual(['Berlin trip', 'Office supplies']);

    for (const value of ['name', 'owner', 'approval', 'payment', 'total', 'submitted']) {
      await user.selectOptions(sortSelect, value);
      expect(direction).toHaveTextContent('Ascending');
      await user.click(direction);
      expect(direction).toHaveTextContent('Descending');
    }
    await user.selectOptions(sortSelect, 'created');
    expect(direction).toHaveTextContent('Descending');
    expect(visibleCardNames()).toEqual(['Berlin trip', 'Office supplies']);
  });

  it('applies creation-time sorting to all loaded results and leaves undated reports last', async () => {
    const older = { ID: 'older', Name: 'Older report', CreateDate: '2026-01-05T09:30:00+02:00' };
    const newer = { ID: 'newer', Name: 'Newer report', CreateDate: '2026-01-05T08:00:00Z' };
    const undated = { ID: 'undated', Name: 'Undated report' };
    searchReports.mockResolvedValue(reportsResult([undated, older], true));
    fetchAllReports.mockResolvedValue(reportsResult([undated, older, newer]));
    render(<ReportsView />);
    const user = await searchByLoginId();

    const list = await screen.findByRole('list', { name: /report search results/i });
    const names = () => within(list).getAllByRole('heading').map((heading) => heading.textContent);
    expect(names()).toEqual(['Older report', 'Undated report']);
    await user.click(screen.getByRole('button', { name: 'Load all' }));
    await waitFor(() => expect(names()).toEqual(['Newer report', 'Older report', 'Undated report']));
  });

  it('enables search with any single advanced criterion', async () => {
    const user = userEvent.setup();
    searchReports.mockResolvedValue(reportsResult([]));
    render(<ReportsView />);

    const dialog = await openAdvancedDialog(user);
    await user.selectOptions(within(dialog).getByLabelText('Payment status'), 'P_NOTP');
    await user.click(within(dialog).getByRole('button', { name: /^done$/i }));

    expect(screen.getByRole('button', { name: /^search$/i })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: /^search$/i }));
    await waitFor(() => expect(searchReports).toHaveBeenCalledWith({ paymentStatusCode: 'P_NOTP' }));
    expect(await screen.findByText(/no reports found/i)).toBeInTheDocument();
  });

  it('searches by approver login ID alone from the advance search dialog', async () => {
    const user = userEvent.setup();
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    render(<ReportsView />);

    const dialog = await openAdvancedDialog(user);
    await user.type(within(dialog).getByLabelText('Approver Login ID'), ' approver@example.com ');
    await user.click(within(dialog).getByRole('button', { name: /^done$/i }));

    // Approver alone is a valid criterion — the owner user becomes ALL.
    expect(screen.getByRole('button', { name: /^search$/i })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: /^search$/i }));
    await waitFor(() => expect(searchReports).toHaveBeenCalledWith({ approverLoginId: 'approver@example.com' }));

    const filters = screen.getByLabelText('Active advance search filters');
    expect(within(filters).getByText(/Approver:/)).toBeInTheDocument();
    expect(within(filters).getByText('approver@example.com')).toBeInTheDocument();

    await user.click(within(filters).getByRole('button', { name: 'Remove Approver filter' }));
    expect(screen.queryByLabelText('Active advance search filters')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^search$/i })).toBeDisabled();
  });

  it('combines the approver login ID with the owner login ID', async () => {
    const user = userEvent.setup();
    searchReports.mockResolvedValue(reportsResult([]));
    render(<ReportsView />);

    await user.type(screen.getByLabelText('Login ID'), 'jane.doe@example.com');
    const dialog = await openAdvancedDialog(user);
    await user.type(within(dialog).getByLabelText('Approver Login ID'), 'approver@example.com');
    await user.click(within(dialog).getByRole('button', { name: /^done$/i }));
    await user.click(screen.getByRole('button', { name: /^search$/i }));

    await waitFor(() => expect(searchReports).toHaveBeenCalledWith({
      loginId: 'jane.doe@example.com',
      approverLoginId: 'approver@example.com',
    }));
  });

  it('shows each advanced criterion as a removable search tag', async () => {
    const user = userEvent.setup();
    searchReports.mockResolvedValue(reportsResult([]));
    render(<ReportsView />);

    const dialog = await openAdvancedDialog(user);
    await user.selectOptions(within(dialog).getByLabelText('Approval status'), 'A_APPR');
    await user.selectOptions(within(dialog).getByLabelText('Country/Region'), 'DE');
    await user.selectOptions(within(dialog).getByLabelText('Has images'), 'true');
    fireEvent.change(within(dialog).getByLabelText('Created from'), { target: { value: '2026-01-01' } });
    await user.click(within(dialog).getByRole('button', { name: /^done$/i }));

    const filters = screen.getByLabelText('Active advance search filters');
    expect(within(filters).getByText(/Approval:/)).toBeInTheDocument();
    expect(within(filters).getByText('Approved')).toBeInTheDocument();
    expect(within(filters).getByText(/Country:/)).toBeInTheDocument();
    expect(within(filters).getByText(/Germany \(DE\)/)).toBeInTheDocument();
    expect(within(filters).getByText(/Created from:/)).toBeInTheDocument();
    expect(within(filters).getByText('2026-01-01')).toBeInTheDocument();
    expect(within(filters).getByText(/Has images:/)).toBeInTheDocument();
    expect(within(filters).getByText('Yes')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Advance search (4)' })).toBeInTheDocument();
    await user.click(within(filters).getByRole('button', { name: 'Remove Country filter' }));
    expect(within(filters).queryByText(/Germany \(DE\)/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Advance search (3)' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^search$/i }));
    await waitFor(() => expect(searchReports).toHaveBeenCalledWith({
      approvalStatusCode: 'A_APPR',
      createdAfter: '2026-01-01',
      hasImages: true,
    }));
  });

  it('clears all report search inputs, filters, results, and selection from the main toolbar', async () => {
    const user = userEvent.setup();
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    render(<ReportsView />);

    await user.type(screen.getByLabelText('Login ID'), 'jane.doe@example.com');
    const dialog = await openAdvancedDialog(user);
    await user.selectOptions(within(dialog).getByLabelText('Approval status'), 'A_APPR');
    await user.click(within(dialog).getByRole('button', { name: /^done$/i }));
    await user.click(screen.getByRole('button', { name: /^search$/i }));
    await user.click(await screen.findByText('Berlin trip'));
    await user.type(screen.getByLabelText('Report ID'), 'rpt-1');

    expect(screen.getByRole('list', { name: /report search results/i })).toBeInTheDocument();
    expect(screen.getByRole('complementary', { name: /report details/i })).toHaveTextContent('Berlin trip');
    expect(screen.getByLabelText('Active advance search filters')).toBeInTheDocument();

    const clearButton = screen.getByRole('button', { name: /^clear$/i });
    await user.click(clearButton);

    expect(screen.getByLabelText('Login ID')).toHaveValue('');
    expect(screen.getByLabelText('Report ID')).toHaveValue('');
    expect(screen.queryByLabelText('Active advance search filters')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Advance search' })).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: /report search results/i })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /search expense reports/i })).toBeInTheDocument();
    expect(screen.getByRole('complementary', { name: /report details/i })).toHaveTextContent('No report selected');
    expect(screen.getByRole('button', { name: /^search$/i })).toBeDisabled();
    expect(clearButton).toBeDisabled();
  });

  it('exposes a resizable separator between report results and details', () => {
    render(<ReportsView />);

    expect(screen.getByRole('separator', { name: /resize report results and details/i })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: /report search results/i })).toBeInTheDocument();
    expect(screen.getByRole('complementary', { name: /report details/i })).toBeInTheDocument();
  });

  it('retrieves a report directly by report ID and selects it', async () => {
    const user = userEvent.setup();
    fetchReportById.mockResolvedValue(REPORT1);
    render(<ReportsView />);

    await user.type(screen.getByLabelText('Login ID'), 'jane.doe@example.com');
    await user.type(screen.getByLabelText('Report ID'), '  rpt-1  ');
    await user.click(screen.getByRole('button', { name: /^search$/i }));

    await waitFor(() => expect(fetchReportById).toHaveBeenCalledWith('rpt-1', 'jane.doe@example.com'));
    expect(resolveReportOwnerLoginId).not.toHaveBeenCalled();
    expect(searchReports).not.toHaveBeenCalled();
    expect(await screen.findByText('1 result')).toBeInTheDocument();

    // The single report is auto-selected, showing its header details.
    const panel = screen.getByRole('complementary', { name: /report details/i });
    expect(within(panel).getByRole('heading', { name: 'Berlin trip' })).toBeInTheDocument();
    expect(within(panel).getByText('rpt-1')).toBeInTheDocument();
  });

  it('resolves the owner login ID from Report v2 when only report ID is given', async () => {
    const user = userEvent.setup();
    resolveReportOwnerLoginId.mockResolvedValue('jane.doe@example.com');
    fetchReportById.mockResolvedValue(REPORT1);
    render(<ReportsView />);

    await user.type(screen.getByLabelText('Report ID'), 'rpt-1');
    expect(screen.getByRole('button', { name: /^search$/i })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: /^search$/i }));

    await waitFor(() => expect(resolveReportOwnerLoginId).toHaveBeenCalledWith('rpt-1'));
    await waitFor(() => expect(fetchReportById).toHaveBeenCalledWith('rpt-1', 'jane.doe@example.com'));
    expect(screen.getByLabelText('Login ID')).toHaveValue('jane.doe@example.com');
    expect(await screen.findByText('1 result')).toBeInTheDocument();
  });

  it('shows a report ID error when owner resolve fails', async () => {
    const user = userEvent.setup();
    resolveReportOwnerLoginId.mockRejectedValue(new Error('No report found for this ID (HTTP 404)'));
    render(<ReportsView />);

    await user.type(screen.getByLabelText('Report ID'), 'missing');
    await user.click(screen.getByRole('button', { name: /^search$/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/no report found/i);
    expect(fetchReportById).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Login ID')).toHaveValue('');
  });

  it('shows an error when the report ID lookup fails', async () => {
    const user = userEvent.setup();
    fetchReportById.mockRejectedValue(new Error('HTTP 404'));
    render(<ReportsView />);

    await user.type(screen.getByLabelText('Login ID'), 'jane.doe@example.com');
    await user.type(screen.getByLabelText('Report ID'), 'unknown-id');
    await user.click(screen.getByRole('button', { name: /^search$/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent('HTTP 404');
    expect(screen.queryByRole('list', { name: /report search results/i })).not.toBeInTheDocument();
  });

  it('clears all advanced filters at once from the dialog', async () => {
    const user = userEvent.setup();
    searchReports.mockResolvedValue(reportsResult([]));
    render(<ReportsView />);

    const dialog = await openAdvancedDialog(user);
    await user.selectOptions(within(dialog).getByLabelText('Approval status'), 'A_APPR');
    await user.selectOptions(within(dialog).getByLabelText('Country/Region'), 'DE');
    await user.click(within(dialog).getByRole('button', { name: /clear all/i }));
    await user.click(within(dialog).getByRole('button', { name: /^done$/i }));

    await user.type(screen.getByLabelText('Login ID'), 'jane');
    await user.click(screen.getByRole('button', { name: /^search$/i }));
    await waitFor(() => expect(searchReports).toHaveBeenCalledWith({ loginId: 'jane' }));
  });

  it('shows the report header details with a compact highlighted entries button on top', async () => {
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    render(<ReportsView />);
    const user = await searchByLoginId();

    await user.click(await screen.findByText('Berlin trip'));

    const panel = screen.getByRole('complementary', { name: /report details/i });
    const actions = within(panel).getByRole('group', { name: 'Report actions' });
    for (const label of ['Header form fields', 'API details', 'View image', 'Travel requests', 'Exceptions', 'Comments']) {
      expect(within(actions).getByRole('button', { name: label })).toHaveClass('text-action');
    }
    const entriesButton = within(actions).getByRole('button', { name: /retrieve entries/i });
    expect(entriesButton).toHaveClass('bg-primary', 'text-primary-foreground');
    expect(entriesButton).not.toHaveClass('text-action');
    expect(entriesButton).not.toHaveClass('w-full');
    // The action stays in the fixed detail header rather than scrolling with the fields.
    expect(entriesButton.closest('header')).toContainElement(within(panel).getByRole('heading', { name: 'Berlin trip' }));

    expect(within(panel).getByText('rpt-1')).toBeInTheDocument();
    expect(within(panel).getByRole('region', { name: 'Report header form' })).toBeInTheDocument();
    expect(within(panel).queryByText('Max Manager')).not.toBeInTheDocument();
    const apiDialog = await openApiDetails(user, panel);
    expect(within(apiDialog).getAllByText('Jane Doe')).toHaveLength(2);
    expect(within(apiDialog).getByText('jane.doe@example.com')).toBeInTheDocument();
    expect(within(apiDialog).getByText('Max Manager')).toBeInTheDocument();
    expect(within(apiDialog).getByText(/Germany \(DE\)/)).toBeInTheDocument();
    await expandReportSection(user, apiDialog, 'Amounts');
    await expandReportSection(user, apiDialog, 'Policy & workflow');
    expect(within(apiDialog).getAllByText(/1,900\.00 EUR/)).toHaveLength(2);
    expect(within(apiDialog).getByText('DEFAULT')).toBeInTheDocument();
    // The raw URI is noise and stays hidden.
    expect(within(apiDialog).queryByText(/api\/v3\.0\/expense\/reports\/rpt-1/)).not.toBeInTheDocument();
  });

  it('shows a full report title and places status badges beside field width without captions', async () => {
    const name = 'International customer visits and travel expenses across multiple regions for the September reporting period';
    searchReports.mockResolvedValue(reportsResult([{ ...REPORT1, Name: name, EverSentBack: true }]));
    render(<ReportsView />);
    const user = await searchByLoginId();
    await user.click(await screen.findByText(name));

    const panel = screen.getByRole('complementary', { name: /report details/i });
    expect(within(panel).getByRole('heading', { name })).toBeVisible();
    const statuses = within(panel).getByLabelText('Report statuses');
    expect(within(statuses).getByText('Approved')).toBeVisible();
    expect(within(statuses).getByText('Paid')).toBeVisible();
    expect(within(statuses).getByText('Sent back')).toBeVisible();
    for (const caption of ['Approval', 'Payment', 'History']) {
      expect(within(panel).queryByText(caption, { exact: true })).not.toBeInTheDocument();
    }
    const controls = within(panel).getByRole('group', { name: 'Report status and field controls' });
    expect(controls).toContainElement(statuses);
    expect(within(controls).getByRole('slider', { name: 'Field label width' })).toBeVisible();
    expect(within(statuses).queryByRole('button')).not.toBeInTheDocument();

    const actions = within(panel).getByRole('group', { name: 'Report actions' });
    for (const label of ['Header form fields', 'API details', 'View image', 'Travel requests', 'Exceptions', 'Comments', 'Retrieve entries']) {
      expect(within(actions).getByRole('button', { name: label })).toBeVisible();
    }
    expect(within(actions).queryByText('Sent back')).not.toBeInTheDocument();
  });

  it('opens the report image viewer immediately, shows large-file progress, and displays the Image v1 file', async () => {
    let resolveImage!: (image: {
      id: string;
      sourceUrl: string;
      blob: Blob;
      contentType: string;
    }) => void;
    fetchExpenseReportImage.mockReturnValue(new Promise((resolve) => {
      resolveImage = resolve;
    }));
    const NativeUrl = URL;
    const createObjectURL = vi.fn(() => 'blob:report-image');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', class extends NativeUrl {
      static createObjectURL = createObjectURL;
      static revokeObjectURL = revokeObjectURL;
    });
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    fetchReportEntries.mockResolvedValue(entriesResult([{ ...ENTRY1, HasImage: false }]));
    render(<ReportsView />);
    const user = await searchByLoginId();
    const workspace = await openEntriesDialog(user);
    await user.click(within(workspace).getByRole('button', { name: /report header/i }));

    const headerDialog = screen.getByRole('dialog', { name: /^report header$/i });
    const panel = within(headerDialog).getByRole('complementary', { name: /report details/i });
    await user.click(within(panel).getByRole('button', { name: /view image/i }));

    const dialog = screen.getByRole('dialog', { name: /report image/i });
    expect(within(dialog).getByRole('status')).toHaveTextContent(/large report files may take a little longer/i);
    expect(fetchExpenseReportImage).toHaveBeenCalledWith('rpt-1', expect.any(AbortSignal));

    resolveImage({
      id: 'rpt-1',
      sourceUrl: 'https://www-us.example.test/imaging/web/file/report',
      blob: new Blob(['report'], { type: 'application/pdf' }),
      contentType: 'application/pdf',
    });

    expect(await within(dialog).findByLabelText('Report image for Berlin trip')).toHaveAttribute('data', 'blob:report-image');
    expect(createObjectURL).toHaveBeenCalledOnce();
    await user.click(within(dialog).getByRole('button', { name: /close report image viewer/i }));
    expect(screen.queryByRole('dialog', { name: /report image/i })).not.toBeInTheDocument();
    expect(headerDialog).toBeInTheDocument();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:report-image');
  });

  it('loads associated Travel Requests and shows summaries plus separated safe detail sections', async () => {
    const firstExpenseHref = 'https://us.api.concursolutions.com/travelrequest/v4/expenses/expense-1?userId=user-uuid';
    const secondExpenseHref = '/travelrequest/v4/expenses/expense-2';
    let resolveFirstExpense!: (expense: TravelRequestExpectedExpenseV4) => void;
    let resolveSecondExpense!: (expense: TravelRequestExpectedExpenseV4) => void;
    const firstExpense = new Promise<TravelRequestExpectedExpenseV4>((resolve) => {
      resolveFirstExpense = resolve;
    });
    const secondExpense = new Promise<TravelRequestExpectedExpenseV4>((resolve) => {
      resolveSecondExpense = resolve;
    });
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    fetchReportRequestAssociations.mockResolvedValue(['request-1', 'request-2']);
    fetchTravelRequestV4
      .mockResolvedValueOnce({
        id: 'request-1',
        href: 'https://us.api.concursolutions.com/travelrequest/v4/requests/request-1',
        name: 'Berlin customer meeting',
        owner: { name: 'Jane Doe', loginId: 'jane.doe@example.com' },
        approvalStatus: { code: 'APPROVED', name: 'Approved' },
        startDate: '2026-01-05',
        endDate: '2026-01-08',
        mainDestination: { city: 'Berlin', countryCode: 'DE' },
        businessPurpose: 'Customer workshop',
        totalApprovedAmount: { value: 1200, currency: 'EUR' },
        itinerary: { segments: [{ carrier: 'LH' }] },
        custom1: {
          name: 'Visit type',
          value: 'Client visit',
          code: 'BER',
          href: 'https://us.api.concursolutions.com/travelrequest/v4/list-items/client-visit',
        },
        expenses: [
          { id: 'expense-1', href: firstExpenseHref },
          { id: 'expense-2', href: secondExpenseHref },
        ],
        operations: [{
          rel: 'submit',
          href: 'https://us.api.concursolutions.com/travelrequest/v4/requests/request-1/submit',
        }],
      })
      .mockResolvedValueOnce({ id: 'request-2', name: 'Follow-up trip' });
    fetchTravelRequestExpectedExpenseV4
      .mockImplementationOnce(() => firstExpense)
      .mockImplementationOnce(() => secondExpense);
    fetchTravelRequestCustomFieldDetail.mockResolvedValue({
      name: 'Client Visit',
      code: 'BER',
      description: 'Customer-site travel request category',
      id: 'list-item-uuid',
      href: 'https://us.api.concursolutions.com/travelrequest/v4/list-items/client-visit',
    });
    render(<ReportsView />);
    const user = await searchByLoginId();
    await user.click(await screen.findByText('Berlin trip'));

    await waitFor(() => expect(fetchReportRequestAssociations).toHaveBeenCalledWith('rpt-1', 'user-uuid'));
    await waitFor(() => expect(fetchTravelRequestV4).toHaveBeenCalledTimes(2));
    const panel = screen.getByRole('complementary', { name: /report details/i });
    await user.click(await within(panel).findByRole('button', { name: /travel requests \(2\)/i }));

    const dialog = screen.getByRole('dialog', { name: /associated travel requests/i });
    expect(within(dialog).getByRole('heading', { name: 'Berlin customer meeting' })).toBeInTheDocument();
    expect(within(dialog).getByText('Jane Doe · jane.doe@example.com')).toBeInTheDocument();
    expect(within(dialog).getByText('1,200.00 EUR')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /expand expected expenses \(2\)/i })).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: /expand expected expenses \(2\)/i }));
    expect(within(dialog).getByRole('status')).toHaveTextContent(/loading expected expenses/i);
    expect(fetchTravelRequestExpectedExpenseV4).toHaveBeenCalledWith(firstExpenseHref);
    expect(fetchTravelRequestExpectedExpenseV4).toHaveBeenCalledWith(secondExpenseHref);

    expect(within(dialog).queryByText('Itinerary › Segments [1] › Carrier')).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: /expand trip data \(1\)/i }));
    const requestSegment = within(dialog).getByRole('region', { name: 'Travel request 1 trip data segment 1' });
    expect(within(requestSegment).getByText('LH')).toBeInTheDocument();
    expect(within(dialog).queryByText(/custom 1/i)).not.toBeInTheDocument();
    expect(within(dialog).queryByText(/expenses \[1\]/i)).not.toBeInTheDocument();
    expect(within(dialog).queryByText(/operations/i)).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: /expand custom fields \(1\)/i }));
    expect(within(dialog).getByRole('heading', { name: 'Custom 1' })).toBeInTheDocument();
    expect(within(dialog).queryByText('custom1')).not.toBeInTheDocument();
    expect(within(dialog).getAllByText('BER').length).toBeGreaterThan(0);
    expect(fetchTravelRequestCustomFieldDetail).toHaveBeenCalledWith(
      'https://us.api.concursolutions.com/travelrequest/v4/list-items/client-visit',
    );
    expect(await within(dialog).findByRole('button', { name: 'Expand details for Custom 1' })).toHaveAttribute('aria-expanded', 'false');
    expect(within(dialog).queryByText('Customer-site travel request category')).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Expand details for Custom 1' }));
    expect(within(dialog).getByText('Customer-site travel request category')).toBeInTheDocument();
    expect(within(dialog).getByText('Client Visit')).toBeInTheDocument();
    expect(within(dialog).queryByText('list-item-uuid')).not.toBeInTheDocument();

    resolveFirstExpense({
      id: 'expense-1',
      href: firstExpenseHref,
      expenseType: {
        name: 'Airfare',
        href: 'https://us.api.concursolutions.com/travelrequest/v4/expense-types/airfare',
      },
      transactionAmount: { value: 450, currency: 'EUR' },
      approvedAmount: { value: 425, currency: 'EUR' },
      postedAmount: { value: 400, currency: 'EUR' },
      allocations: [
        {
          id: 'allocation-one',
          costCenter: 'BER-SALES',
          allocationAmount: { value: 888, currency: 'CNY' },
          approvedAmount: { value: 800, currency: 'CNY' },
          postedAmount: { value: 750, currency: 'CNY' },
          href: 'https://example.test/allocations/1',
        },
        { allocationId: 'allocation-two', costCenter: 'BER-MARKETING', allocationAmount: { value: 12, currency: 'CNY' } },
      ],
      emptyNote: '',
    });
    resolveSecondExpense({
      id: 'expense-2',
      transactionDate: '2026-01-07',
      tripData: {
        segments: [{
          id: 'segment-uuid',
          carrier: 'LH',
          legs: [{
            id: 'leg-uuid',
            startLocation: { city: 'Berlin', countryCode: 'DE' },
            startDate: '2026-01-07T08:30:00Z',
            endLocation: { city: 'Munich', countryCode: 'DE' },
            endDate: '2026-01-07T10:00:00Z',
          }],
        }],
        template: 'https://example.test/templates/trip',
      },
      vendor: { name: 'Lufthansa', website: 'https://www.lufthansa.com' },
      emptyObject: {},
    });

    expect(await within(dialog).findByText('EUR 450')).toBeInTheDocument();
    expect(within(dialog).getByText('EUR 425')).toBeInTheDocument();
    expect(within(dialog).getByText('EUR 400')).toBeInTheDocument();
    expect(within(dialog).getByText('Airfare')).toBeInTheDocument();
    const firstAllocation = within(dialog).getByRole('region', { name: 'Expected expense 1 allocation 1' });
    expect(within(firstAllocation).getByText('CNY 888')).toBeInTheDocument();
    expect(within(firstAllocation).getByText('CNY 800')).toBeInTheDocument();
    expect(within(firstAllocation).getByText('CNY 750')).toBeInTheDocument();
    expect(within(dialog).getByRole('region', { name: 'Expected expense 1 allocation 2' })).toHaveTextContent('CNY 12');
    const expenseSegment = within(dialog).getByRole('region', { name: 'Expected expense 2 trip data segment 1' });
    expect(within(expenseSegment).getByText('LH')).toBeInTheDocument();
    const leg = within(expenseSegment).getByRole('region', { name: 'Expected expense 2 trip data segment 1 leg 1' });
    expect(within(leg).getByText('Berlin · DE')).toBeInTheDocument();
    expect(within(leg).getByText('2026-01-07T08:30:00Z')).toBeInTheDocument();
    expect(within(leg).getByText('Munich · DE')).toBeInTheDocument();
    expect(within(leg).getByText('2026-01-07T10:00:00Z')).toBeInTheDocument();
    expect(within(dialog).getByText('Lufthansa')).toBeInTheDocument();
    expect(dialog).not.toHaveTextContent('expense-1');
    expect(dialog).not.toHaveTextContent('allocation-one');
    expect(dialog).not.toHaveTextContent('segment-uuid');
    expect(dialog).not.toHaveTextContent('leg-uuid');
    expect(within(dialog).queryByText('Empty Note')).not.toBeInTheDocument();
    expect(within(dialog).queryByText('Empty Object')).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('link')).toBeNull();
    expect(dialog).not.toHaveTextContent(firstExpenseHref);
    expect(dialog).not.toHaveTextContent('https://us.api.concursolutions.com/travelrequest/v4/requests/request-1');
    expect(dialog).not.toHaveTextContent('https://us.api.concursolutions.com/travelrequest/v4/list-items/client-visit');
    expect(dialog).not.toHaveTextContent('https://us.api.concursolutions.com/travelrequest/v4/requests/request-1/submit');
    expect(dialog).not.toHaveTextContent('https://example.test/templates/trip');
    expect(dialog).not.toHaveTextContent('https://www.lufthansa.com');
  });

  it('keeps loaded expected expenses visible beside a per-expense failure', async () => {
    const firstExpenseHref = '/travelrequest/v4/expenses/expense-failed?userId=user-uuid';
    const secondExpenseHref = '/travelrequest/v4/expenses/expense-ok?userId=user-uuid';
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    fetchReportRequestAssociations.mockResolvedValue(['request-1']);
    fetchTravelRequestV4.mockResolvedValue({
      id: 'request-1',
      name: 'Partially loaded request',
      expenses: [
        { id: 'expense-failed', href: firstExpenseHref },
        { id: 'expense-ok', href: secondExpenseHref },
      ],
    });
    fetchTravelRequestExpectedExpenseV4
      .mockRejectedValueOnce(new Error('HTTP 403'))
      .mockResolvedValueOnce({
        id: 'expense-ok',
        expenseType: { name: 'Rail' },
        transactionAmount: { value: 89, currency: 'EUR' },
      });
    render(<ReportsView />);
    const user = await searchByLoginId();
    await user.click(await screen.findByText('Berlin trip'));

    const panel = screen.getByRole('complementary', { name: /report details/i });
    await user.click(await within(panel).findByRole('button', { name: /travel requests \(1\)/i }));
    const dialog = screen.getByRole('dialog', { name: /associated travel requests/i });
    await user.click(await within(dialog).findByRole('button', { name: /expand expected expenses \(2\)/i }));

    expect(await within(dialog).findByText('Rail')).toBeInTheDocument();
    expect(within(dialog).getByRole('heading', { name: 'Expected expense 2' })).toBeInTheDocument();
    expect(within(dialog).getByText('EUR 89')).toBeInTheDocument();
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/expense-failed.*HTTP 403/i);
  });

  it('does not process pending expected-expense results after unmount', async () => {
    let rejectExpense!: (reason: unknown) => void;
    const pendingExpense = new Promise<TravelRequestExpectedExpenseV4>((_resolve, reject) => {
      rejectExpense = reject;
    });
    const staleReason = { toString: vi.fn(() => 'stale expense failure') };
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    fetchReportRequestAssociations.mockResolvedValue(['request-1']);
    fetchTravelRequestV4.mockResolvedValue({
      id: 'request-1',
      name: 'Pending request',
      expenses: [{ id: 'expense-1', href: '/travelrequest/v4/expenses/expense-1' }],
    });
    fetchTravelRequestExpectedExpenseV4.mockReturnValue(pendingExpense);
    const view = render(<ReportsView />);
    const user = await searchByLoginId();
    await user.click(await screen.findByText('Berlin trip'));
    await waitFor(() => expect(fetchTravelRequestExpectedExpenseV4).toHaveBeenCalledTimes(1));

    view.unmount();
    rejectExpense(staleReason);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(staleReason.toString).not.toHaveBeenCalled();
  });

  it('shows successful Travel Requests beside a detail failure', async () => {
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    fetchReportRequestAssociations.mockResolvedValue(['request-ok', 'request-failed']);
    fetchTravelRequestV4
      .mockResolvedValueOnce({ id: 'request-ok', name: 'Loaded request' })
      .mockRejectedValueOnce(new Error('HTTP 403'));
    render(<ReportsView />);
    const user = await searchByLoginId();
    await user.click(await screen.findByText('Berlin trip'));

    const panel = screen.getByRole('complementary', { name: /report details/i });
    await user.click(await within(panel).findByRole('button', { name: /travel requests \(2\)/i }));
    const dialog = screen.getByRole('dialog', { name: /associated travel requests/i });
    expect(within(dialog).getByRole('heading', { name: 'Loaded request' })).toBeInTheDocument();
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/request-failed.*HTTP 403/i);
  });

  it('keeps the Travel Requests entry point visible but disabled when no associations exist', async () => {
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    render(<ReportsView />);
    const user = await searchByLoginId();
    await user.click(await screen.findByText('Berlin trip'));

    await waitFor(() => expect(fetchReportRequestAssociations).toHaveBeenCalledWith('rpt-1', 'user-uuid'));
    const panel = screen.getByRole('complementary', { name: /report details/i });
    await waitFor(() => expect(within(panel).getByRole('button', { name: /^travel requests$/i })).toBeDisabled());
    expect(fetchTravelRequestV4).not.toHaveBeenCalled();
  });

  it('shows an association-level error in the Travel Requests popup', async () => {
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    fetchReportRequestAssociations.mockRejectedValue(new Error('HTTP 403 — travelrequest scope missing'));
    render(<ReportsView />);
    const user = await searchByLoginId();
    await user.click(await screen.findByText('Berlin trip'));

    const panel = screen.getByRole('complementary', { name: /report details/i });
    await user.click(await within(panel).findByRole('button', { name: /^travel requests$/i }));
    expect(screen.getByRole('dialog', { name: /associated travel requests/i }))
      .toHaveTextContent(/associations are unavailable.*HTTP 403.*scope missing/i);
  });

  it('merges Reports v4-only fields into the matching collapsible v3 groups and marks them', async () => {
    references.policyNameById.set('policy-1', 'Resolved policy');
    searchReports.mockResolvedValue(reportsResult([{
      ...REPORT1,
      Custom3: { Type: 'Text', Value: 'Reports v3 custom value' },
    }]));
    fetchReportV4.mockResolvedValue({
      userId: 'user-uuid',
      report: {
        reportId: 'rpt-1',
        reportNumber: 'RPT-2026-0042',
        name: 'Berlin trip',
        reportTotal: { value: 1900, currencyCode: 'EUR' },
        approvalStatus: 'Approved in v4',
        approvalStatusId: 'approval-v4-id',
        paymentStatus: 'Paid in v4',
        paymentStatusId: 'payment-v4-id',
        canAddExpense: false,
        isSubmitted: true,
        isSentBack: false,
        submitterId: 'submitter-uuid',
        businessPurpose: 'Customer workshop',
        reportType: 'Regular',
        policy: 'Resolved policy',
        canReopen: false,
        amountCompanyPaid: { value: 250, currencyCode: 'EUR' },
        ledgerId: 'ledger-v4',
        customData: [
          { id: 'custom1', value: 'Only in Reports v4' },
          { id: 'custom2', value: '' },
        ],
      },
    });
    render(<ReportsView />);
    const user = await searchByLoginId();
    await user.click(await screen.findByText('Berlin trip'));

    await waitFor(() => expect(fetchReportV4).toHaveBeenCalledWith('rpt-1', 'jane.doe@example.com'));
    const panel = screen.getByRole('complementary', { name: /report details/i });
    const apiDialog = await openApiDetails(user, panel);
    expect(within(apiDialog).queryByRole('button', { name: /additional fields/i })).not.toBeInTheDocument();
    const businessPurpose = within(apiDialog).getByText('Business purpose');
    expect(businessPurpose).toHaveClass('text-blue-700');
    expect(within(businessPurpose).getByText('v4')).toBeInTheDocument();
    expect(within(apiDialog).getByText('Customer workshop')).toHaveClass('text-blue-950');
    expect(within(apiDialog).getByText('Report type')).toBeInTheDocument();
    expect(within(apiDialog).getByText('RPT-2026-0042')).toBeInTheDocument();
    expect(within(apiDialog).getByText('submitter-uuid@example.com')).toBeInTheDocument();
    expect(within(apiDialog).getByText('submitter-uuid')).toBeInTheDocument();
    expect(getUserProfile).toHaveBeenCalledWith('submitter-uuid');
    await expandReportSection(user, apiDialog, 'Amounts');
    expect(within(apiDialog).getByText('250.00 EUR')).toBeInTheDocument();
    await expandReportSection(user, apiDialog, 'Policy & workflow');
    expect(within(apiDialog).getByText('Can reopen')).toBeInTheDocument();
    expect(within(apiDialog).getByText('ledger-v4')).toBeInTheDocument();
    expect(within(apiDialog).getByLabelText('Approval status source v4').nextElementSibling).toHaveTextContent('Approved in v4');
    expect(within(apiDialog).getByLabelText('Approval status ID source v4').nextElementSibling).toHaveTextContent('approval-v4-id');
    expect(within(apiDialog).getByLabelText('Payment status source v4').nextElementSibling).toHaveTextContent('Paid in v4');
    expect(within(apiDialog).getByLabelText('Payment status ID source v4').nextElementSibling).toHaveTextContent('payment-v4-id');
    expect(within(apiDialog).getByLabelText('Can add expense source v4').nextElementSibling).toHaveTextContent('No');
    expect(within(apiDialog).getByLabelText('Is submitted source v4').nextElementSibling).toHaveTextContent('Yes');
    expect(within(apiDialog).getByLabelText('Is sent back source v4').nextElementSibling).toHaveTextContent('No');
    expect(within(apiDialog).getAllByText('Policy name')).toHaveLength(1);
    await expandReportSection(user, apiDialog, 'Custom fields');
    expect(within(apiDialog).getByText('Only in Reports v4')).toBeInTheDocument();
    expect(within(apiDialog).queryByText('Report total')).not.toBeInTheDocument();
  });

  it('shows the report owner name, login ID, and UUID in the details header', async () => {
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    render(<ReportsView />);
    const user = await searchByLoginId();
    await user.click(await screen.findByText('Berlin trip'));

    const panel = screen.getByRole('complementary', { name: /report details/i });
    const owner = within(panel).getByLabelText('Report owner');
    expect(owner).toHaveTextContent('Jane Doe');
    expect(owner).toHaveTextContent('jane.doe@example.com');
    await waitFor(() => expect(owner).toHaveTextContent('user-uuid'));
  });

  it('opens Identity for the report owner from the report header dialog', async () => {
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    fetchReportEntries.mockResolvedValue(entriesResult([ENTRY1]));
    render(<ReportsView />);
    const user = await searchByLoginId();
    const workspace = await openEntriesDialog(user);
    await user.click(within(workspace).getByRole('button', { name: /report header/i }));

    const header = await screen.findByRole('dialog', { name: /^report header$/i });
    const owner = within(header).getByLabelText('Report owner');
    await waitFor(() => expect(owner).toHaveTextContent('user-uuid'));
    expect(owner).toHaveTextContent('jane.doe@example.com');
    await user.click(within(owner).getByRole('button', { name: 'View profile for Jane Doe' }));

    expect(getCategoryNavigationRequest()?.categoryId).toBe('users');
    expect(takeUserProfile(getActiveEntityId())).toMatchObject({
      userId: 'user-uuid', loginId: 'jane.doe@example.com', displayName: 'Jane Doe',
    });
    expect(takeUserProfile(getActiveEntityId())).toBeNull();
  });

  it('marks the report owner UUID unavailable when Reports v4 enrichment fails', async () => {
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    fetchReportV4.mockRejectedValue(new Error('HTTP 403 — expense.report.read scope missing'));
    render(<ReportsView />);
    const user = await searchByLoginId();
    await user.click(await screen.findByText('Berlin trip'));

    const panel = screen.getByRole('complementary', { name: /report details/i });
    await within(panel).findByText(/Reports v4 enrichment unavailable/i);
    const owner = within(panel).getByLabelText('Report owner');
    expect(owner).toHaveTextContent('Jane Doe');
    expect(owner).toHaveTextContent('jane.doe@example.com');
    expect(owner).toHaveTextContent('UUID unavailable');
    await user.click(within(owner).getByRole('button', { name: 'View profile for Jane Doe' }));
    expect(getCategoryNavigationRequest()?.categoryId).toBe('users');
    expect(takeUserProfile(getActiveEntityId())).toMatchObject({ userId: undefined, loginId: 'jane.doe@example.com' });
  });

  it('keeps Reports v3 details usable when Reports v4 enrichment fails', async () => {
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    fetchReportV4.mockRejectedValue(new Error('HTTP 403 — expense.report.read scope missing'));
    render(<ReportsView />);
    const user = await searchByLoginId();
    await user.click(await screen.findByText('Berlin trip'));

    const panel = screen.getByRole('complementary', { name: /report details/i });
    expect(await within(panel).findByText(/Reports v4 enrichment unavailable: HTTP 403/i)).toBeInTheDocument();
    const apiDialog = await openApiDetails(user, panel);
    expect(within(apiDialog).getByText('jane.doe@example.com')).toBeInTheDocument();
    expect(within(apiDialog).getByText(/1,900\.00 EUR/)).toBeInTheDocument();
    expect(within(apiDialog).queryByText('v4')).not.toBeInTheDocument();
  });

  it('marks v3-only report fields in orange and allows adjusting the label width', async () => {
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    render(<ReportsView />);
    const user = await searchByLoginId();
    await user.click(await screen.findByText('Berlin trip'));

    const panel = screen.getByRole('complementary', { name: /report details/i });
    const apiDialog = await openApiDetails(user, panel);
    expect(within(apiDialog).getByLabelText('Owner login ID source v3')).toHaveClass('text-orange-700');
    expect(within(apiDialog).queryByLabelText('Country source v3')).not.toBeInTheDocument();
    const width = within(panel).getByRole('slider', { name: /field label width/i });
    fireEvent.change(width, { target: { value: '232' } });
    expect(width).toHaveValue('232');
    expect(within(panel).getByLabelText('Scrollable report details')).toHaveStyle({ '--detail-label-width': '232px' });
  });

  it('lists remaining Reports v3 fields with source indicators', async () => {
    const reportWithExtra = {
      ...REPORT1,
      NewAuditFlag: true,
    } as ExpenseReport & Record<string, unknown>;
    searchReports.mockResolvedValue(reportsResult([reportWithExtra]));
    fetchReportV4.mockResolvedValue({
      userId: 'user-uuid',
      report: { futureV4Value: 'v4 addition' } as never,
    });
    render(<ReportsView />);
    const user = await searchByLoginId();
    await user.click(await screen.findByText('Berlin trip'));

    const panel = screen.getByRole('complementary', { name: /report details/i });
    await waitFor(() => expect(fetchReportV4).toHaveBeenCalled());
    const apiDialog = await openApiDetails(user, panel);
    await expandReportSection(user, apiDialog, 'Other fields');

    expect(within(apiDialog).getByLabelText('Approval status code source v3')).toHaveClass('text-orange-700');
    expect(within(apiDialog).getByLabelText('Has exception source v3')).toHaveClass('text-orange-700');
    expect(within(apiDialog).getByLabelText('New audit flag source v3')).toHaveClass('text-orange-700');
    expect(within(apiDialog).getByLabelText(/future v4 value source v4/i)).toHaveClass('text-blue-700');
    expect(within(apiDialog).queryByLabelText('Owner name source v3')).not.toBeInTheDocument();
    expect(within(apiDialog).queryByText(REPORT1.URI!)).not.toBeInTheDocument();
  });

  it('loads report-header exceptions only for flagged reports and displays them as a list', async () => {
    searchReports.mockResolvedValue(reportsResult([{ ...REPORT1, HasException: true }]));
    fetchReportExceptionsV4.mockResolvedValue([
      {
        exceptionCode: 'ITEMDIFF',
        exceptionVisibility: 'ALL',
        isBlocking: true,
        message: 'The report total does not match its entries.',
        expenseId: 'expense-1',
      },
      {
        exceptionCode: 'RECEIPT',
        exceptionVisibility: 'AUDITOR',
        isBlocking: false,
        message: 'A receipt is recommended.',
      },
    ]);
    render(<ReportsView />);
    const user = await searchByLoginId();
    await user.click(await screen.findByText('Berlin trip'));

    await waitFor(() => expect(fetchReportExceptionsV4).toHaveBeenCalledWith('rpt-1', 'user-uuid'));
    const panel = screen.getByRole('complementary', { name: /report details/i });
    expect(within(panel).queryByText(/^Exception$/)).not.toBeInTheDocument();
    expect(within(panel).queryByText(/^Reports v4$/)).not.toBeInTheDocument();
    await user.click(within(panel).getByRole('button', { name: 'Exceptions (2)' }));

    const dialog = await screen.findByRole('dialog', { name: /report exceptions/i });
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(2);
    expect(within(dialog).getByText('ITEMDIFF')).toBeInTheDocument();
    expect(within(dialog).getByText('Blocking')).toBeInTheDocument();
    expect(within(dialog).getByText('The report total does not match its entries.')).toBeInTheDocument();
    expect(within(dialog).queryByText('expense-1')).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: /expand details for exception 1/i }));
    expect(within(dialog).getByText('expense-1')).toBeInTheDocument();
    expect(within(dialog).getByText('RECEIPT')).toBeInTheDocument();
    expect(within(dialog).getByText('Warning')).toBeInTheDocument();
    expect(within(dialog).queryByText('AUDITOR')).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: /expand details for exception 2/i }));
    expect(within(dialog).getByText('AUDITOR')).toBeInTheDocument();
  });

  it('does not call Exceptions v4 when the report header has no exception', async () => {
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    render(<ReportsView />);
    const user = await searchByLoginId();
    await user.click(await screen.findByText('Berlin trip'));

    await waitFor(() => expect(fetchReportV4).toHaveBeenCalled());
    await waitFor(() => expect(fetchReportCommentsV4).toHaveBeenCalledWith('rpt-1'));
    expect(fetchReportExceptionsV4).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Exceptions' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Comments' })).toBeDisabled();
  });

  it('preloads report-header comments, enables the button, and keeps identity metadata collapsed', async () => {
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    fetchReportCommentsV4.mockResolvedValue([
      {
        comment: 'Reviewed and approved by Finance.',
        author: { employeeId: 'EMP-42', employeeUuid: 'author-uuid' },
        creationDate: '2026-02-01T11:30:00Z',
        isAuditorComment: true,
        isLatest: true,
        stepInstanceId: 'step-1',
      },
      {
        comment: 'Receipt confirmed.',
        createdForEmployee: { employeeId: 'EMP-7', employeeUuid: 'created-for-uuid' },
        creationDate: '2026-01-31T09:15:00Z',
      },
    ]);
    getUserProfile.mockImplementation((id: string) => Promise.resolve({
      id,
      userName: id === 'author-uuid' ? 'finance@example.com' : 'traveler@example.com',
    }));
    render(<ReportsView />);
    const user = await searchByLoginId();
    await user.click(await screen.findByText('Berlin trip'));

    await waitFor(() => expect(fetchReportCommentsV4).toHaveBeenCalledWith('rpt-1'));
    expect(getUserProfile).toHaveBeenCalledWith('author-uuid');
    expect(getUserProfile).toHaveBeenCalledWith('created-for-uuid');
    const panel = screen.getByRole('complementary', { name: /report details/i });
    await user.click(await within(panel).findByRole('button', { name: 'Comments (2)' }));

    const dialog = await screen.findByRole('dialog', { name: /report header comments/i });
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(2);
    expect(within(dialog).getByText('Reviewed and approved by Finance.')).toBeInTheDocument();
    expect(within(dialog).getByText('Auditor')).toBeInTheDocument();
    expect(within(dialog).getByText('Latest')).toBeInTheDocument();
    expect(within(dialog).getByText('Receipt confirmed.')).toBeInTheDocument();
    expect(within(dialog).getByText('2026-02-01 11:30')).toBeInTheDocument();
    expect(within(dialog).queryByText('finance@example.com')).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: /expand metadata for comment 1/i }));
    expect(within(dialog).getByText('finance@example.com')).toBeInTheDocument();
    expect(within(dialog).getByText('EMP-42')).toBeInTheDocument();
    expect(within(dialog).getByText('author-uuid')).toBeInTheDocument();
    expect(within(dialog).getByText('step-1')).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: /expand metadata for comment 2/i }));
    expect(within(dialog).getByText('traveler@example.com')).toBeInTheDocument();
    expect(within(dialog).getByText('EMP-7')).toBeInTheDocument();
  });

  it('shows the policy name next to the policy ID when it is cached locally', async () => {
    references.policyNameById.set('policy-1', 'Germany Travel Policy');
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    render(<ReportsView />);
    const user = await searchByLoginId();

    await user.click(await screen.findByText('Berlin trip'));

    const panel = screen.getByRole('complementary', { name: /report details/i });
    const apiDialog = await openApiDetails(user, panel);
    await expandReportSection(user, apiDialog, 'Policy & workflow');
    expect(within(apiDialog).getByText('policy-1')).toBeInTheDocument();
    expect(await within(apiDialog).findByText('Germany Travel Policy')).toBeInTheDocument();
    expect(within(apiDialog).getByText('Policy name')).toBeInTheDocument();
  });

  it('shows a letter type code for custom fields in report details', async () => {
    searchReports.mockResolvedValue(reportsResult([{
      ...REPORT1,
      Custom1: { Type: 'List', Value: 'Client A', Code: 'CLIENT-A' },
    }]));
    render(<ReportsView />);
    const user = await searchByLoginId();

    await user.click(await screen.findByText('Berlin trip'));

    const panel = screen.getByRole('complementary', { name: /report details/i });
    const apiDialog = await openApiDetails(user, panel);
    await expandReportSection(user, apiDialog, 'Custom fields');
    expect(within(apiDialog).getByText('Custom 1')).toBeInTheDocument();
    expect(within(apiDialog).getByText('L')).toBeInTheDocument();
    expect(within(apiDialog).queryByText('List')).not.toBeInTheDocument();
  });

  it('collapses API detail regions independently while keeping the summary visible', async () => {
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    render(<ReportsView />);
    const user = await searchByLoginId();
    await user.click(await screen.findByText('Berlin trip'));

    const panel = screen.getByRole('complementary', { name: /report details/i });
    const apiDialog = await openApiDetails(user, panel);
    const peopleToggle = within(apiDialog).getByRole('button', { name: /collapse people & scope/i });
    const amountsToggle = within(apiDialog).getByRole('button', { name: /expand amounts/i });
    expect(peopleToggle).toHaveAttribute('aria-expanded', 'true');
    expect(amountsToggle).toHaveAttribute('aria-expanded', 'false');
    expect(within(apiDialog).getByText('jane.doe@example.com')).toBeInTheDocument();
    expect(within(apiDialog).getByText(/1,900\.00 EUR/)).toBeInTheDocument();

    await user.click(peopleToggle);
    expect(peopleToggle).toHaveAttribute('aria-expanded', 'false');
    expect(within(apiDialog).queryByText('jane.doe@example.com')).not.toBeInTheDocument();
    expect(within(apiDialog).getByText(/1,900\.00 EUR/)).toBeInTheDocument();

    await user.click(amountsToggle);
    expect(amountsToggle).toHaveAttribute('aria-expanded', 'true');
    expect(within(apiDialog).getAllByText(/1,900\.00 EUR/)).toHaveLength(2);
  });

  it('retrieves entries and lists all of them in a dialog', async () => {
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    fetchReportEntries.mockResolvedValue(entriesResult([ENTRY1, ENTRY2]));
    render(<ReportsView />);
    const user = await searchByLoginId();

    const dialog = await openEntriesDialog(user);

    await waitFor(() => expect(fetchReportEntries).toHaveBeenCalledWith('rpt-1', 'jane.doe@example.com'));
    expect(within(dialog).getByText(/2 entries/)).toBeInTheDocument();

    const table = within(dialog).getByRole('table', { name: /entries for berlin trip/i });
    const headers = within(table).getAllByRole('columnheader');
    expect(headers.map((header) => header.textContent?.trim())).toEqual(['Date', 'Expense type', 'Amount']);
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getAllByRole('cell')).toHaveLength(3);
    expect(within(rows[0]).getByText('Hotel')).toBeInTheDocument();
    expect(within(rows[0]).getByText('Hotel Berlin Mitte')).toBeInTheDocument();
    expect(within(rows[0]).getByText(/800\.00 EUR/)).toBeInTheDocument();
    expect(within(rows[0]).getByText('Cash')).toBeInTheDocument();
    expect(within(rows[0]).getByText('2026-01-06')).toBeInTheDocument();
    const exceptionSignal = within(rows[0]).getByRole('img', { name: 'Exception' });
    expect(exceptionSignal).toHaveClass('h-3.5', 'w-3.5');
    expect(exceptionSignal).not.toHaveClass('border');
    expect(exceptionSignal.parentElement).toHaveClass('flex-nowrap', 'gap-0.5');
    expect(exceptionSignal.parentElement?.previousElementSibling).toHaveAccessibleName('View entry Hotel details from date');
    expect(exceptionSignal.parentElement?.parentElement).toHaveClass('flex-col', 'items-start');
    expect(within(rows[0]).getByRole('img', { name: 'Receipt image' })).toBeInTheDocument();
    expect(within(rows[1]).getByText('Dinner')).toBeInTheDocument();
    expect(within(rows[1]).getByRole('img', { name: 'Personal' })).toBeInTheDocument();
    expect(within(rows[1]).getByRole('img', { name: 'Comments' })).toBeInTheDocument();
    expect(within(dialog).getAllByRole('separator', { name: /resize .* column/i })).toHaveLength(3);

    const dateResize = within(dialog).getByRole('separator', { name: 'Resize Date column' });
    expect(dateResize).toHaveAttribute('aria-valuenow', '144');
    fireEvent.keyDown(dateResize, { key: 'ArrowRight' });
    expect(dateResize).toHaveAttribute('aria-valuenow', '160');
  });

  it('opens a report directly from its result card and exposes report-level actions', async () => {
    searchReports.mockResolvedValue(reportsResult([REPORT1, REPORT2]));
    fetchReportEntries.mockResolvedValue(entriesResult([ENTRY1]));
    render(<ReportsView />);
    const user = await searchByLoginId();

    const list = await screen.findByRole('list', { name: /report search results/i });
    const reportCard = within(list).getAllByRole('listitem')
      .find((card) => within(card).queryByRole('heading', { name: 'Berlin trip' }));
    expect(reportCard).toBeDefined();
    await user.click(within(reportCard!).getByRole('button', { name: /^open report$/i }));

    const workspace = await screen.findByRole('region', { name: /expense entries for berlin trip/i });
    await waitFor(() => expect(fetchReportEntries).toHaveBeenCalledWith('rpt-1', 'jane.doe@example.com'));
    const reportActions = within(workspace).getByRole('navigation', { name: /report actions/i });
    expect(within(reportActions).getByRole('button', { name: /^comments$/i })).toBeDisabled();
    expect(within(reportActions).getByRole('button', { name: /^exceptions$/i })).toBeDisabled();
    expect(within(reportActions).getByRole('button', { name: /^associated requests$/i })).toBeDisabled();

    await user.click(within(reportActions).getByRole('button', { name: /report header/i }));
    const headerDialog = await screen.findByRole('dialog', { name: /report header/i });
    expect(headerDialog).toHaveClass('flex', 'max-h-[calc(100vh-2rem)]', 'flex-col');
    expect(within(headerDialog).getByRole('complementary', { name: /report details/i })).toHaveClass('h-full', 'min-h-0');
    expect(within(headerDialog).getByLabelText('Scrollable report details')).toHaveClass('overflow-auto');
    expect(within(headerDialog).getAllByRole('button', { name: 'Close' })).toHaveLength(2);
  });

  it('opens API details from an opened report and returns to the same header view', async () => {
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView });
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    fetchReportEntries.mockResolvedValue(entriesResult([ENTRY1]));
    render(<ReportsView />);
    const user = await searchByLoginId();
    const workspace = await openEntriesDialog(user);
    await user.click(within(workspace).getByRole('button', { name: /report header/i }));

    const dialog = await screen.findByRole('dialog', { name: /^report header$/i });
    const panel = within(dialog).getByRole('complementary', { name: /report details/i });
    expect(within(panel).getByRole('region', { name: 'Report header form' })).toBeInTheDocument();
    const apiDialog = await openApiDetails(user, panel);
    expect(screen.queryByRole('dialog', { name: /^report header$/i })).not.toBeInTheDocument();
    await user.click(within(apiDialog).getByRole('button', { name: /expand policy & workflow/i }));
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start' }));
    await user.click(within(apiDialog).getAllByRole('button', { name: 'Close' })[1]);
    expect(await screen.findByRole('dialog', { name: /^report header$/i })).toContainElement(
      screen.getByRole('region', { name: 'Report header form' }),
    );
  });

  it('shows the same configured header fields after opening a report', async () => {
    vi.mocked(fetchReportFormFields).mockResolvedValue([{ fieldId: 'Name', fieldName: 'Report name', fieldSequence: 1, isRequired: true }]);
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    fetchReportEntries.mockResolvedValue(entriesResult([ENTRY1]));
    render(<ReportsView />);
    const user = await searchByLoginId();
    await user.click(await screen.findByText('Berlin trip'));

    const panel = screen.getByRole('complementary', { name: /report details/i });
    const searchHeader = within(panel).getByRole('region', { name: 'Report header form' });
    expect(await within(searchHeader).findByText('Report name')).toBeVisible();
    expect(within(searchHeader).getByText('Berlin trip')).toBeVisible();

    await user.click(within(panel).getByRole('button', { name: /retrieve entries/i }));
    const workspace = await screen.findByRole('region', { name: /expense entries for berlin trip/i });
    await user.click(within(workspace).getByRole('button', { name: /report header/i }));
    const openedHeader = within(screen.getByRole('dialog', { name: /^report header$/i })).getByRole('region', { name: 'Report header form' });
    expect(await within(openedHeader).findByText('Report name')).toBeVisible();
    expect(within(openedHeader).getByText('Berlin trip')).toBeVisible();
    expect(within(openedHeader).getAllByLabelText('required')).toHaveLength(1);
  });

  it('shows entry exceptions and comments only from their actions, alongside the Image v1 receipt PDF', async () => {
    const openReceiptViewer = vi.spyOn(window, 'open').mockReturnValue(null);
    const NativeUrl = URL;
    vi.stubGlobal('URL', class extends NativeUrl {
      static createObjectURL = vi.fn(() => 'blob:receipt-pdf');
      static revokeObjectURL = vi.fn();
    });
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    fetchReportEntries.mockResolvedValue(entriesResult([{ ...ENTRY1, HasComments: true }]));
    fetchReportExpensesV4.mockResolvedValue([{
      expenseId: 'exp-uuid-1',
      receiptImageId: 'receipt-image-1',
      ereceiptImageId: 'ereceipt-image-1',
      imageCertificationStatus: 'CERTIFIED',
    }]);
    fetchExpenseExceptionsV4.mockResolvedValue([{
      exceptionCode: 'RECEIPT',
      isBlocking: true,
      message: 'Receipt amount requires review.',
    }]);
    fetchExpenseCommentsV4.mockResolvedValue([{
      comment: 'Taxi receipt confirmed by Finance.',
      creationDate: '2026-01-08T10:30:00Z',
    }]);
    render(<ReportsView />);
    const user = await searchByLoginId();
    const workspace = await openEntriesDialog(user);

    const details = within(workspace).getByRole('group', { name: /entry details/i });
    await waitFor(() => expect(fetchExpenseExceptionsV4).toHaveBeenCalledWith('rpt-1', 'exp-uuid-1'));
    await waitFor(() => expect(fetchExpenseCommentsV4).toHaveBeenCalledWith('rpt-1', 'exp-uuid-1'));
    expect(within(details).queryByRole('region', { name: /entry comments and exceptions/i })).not.toBeInTheDocument();
    expect(within(details).queryByText(/Receipt amount requires review/)).not.toBeInTheDocument();
    expect(within(details).queryByText('Taxi receipt confirmed by Finance.')).not.toBeInTheDocument();
    const exceptionsButton = within(details).getByRole('button', { name: 'Exceptions (1)' });
    const commentsButton = within(details).getByRole('button', { name: 'Comments (1)' });
    expect(exceptionsButton.querySelector('svg')).not.toBeNull();
    expect(commentsButton.querySelector('svg')).not.toBeNull();
    await user.click(exceptionsButton);
    const exceptionsDialog = await screen.findByRole('dialog', { name: /expense exceptions/i });
    expect(within(exceptionsDialog).getByText(/Receipt amount requires review/)).toBeInTheDocument();
    await user.click(within(exceptionsDialog).getAllByRole('button', { name: 'Close' })[1]);
    await user.click(commentsButton);
    const commentsDialog = await screen.findByRole('dialog', { name: /expense comments/i });
    expect(within(commentsDialog).getByText('Taxi receipt confirmed by Finance.')).toBeInTheDocument();
    expect(within(details).getByText('Image').closest('span')?.querySelector('svg')).not.toBeNull();
    const receipt = within(details).getByRole('complementary', { name: /receipt preview/i });
    // The PDF opens with page-width fit so the whole receipt is legible at once.
    expect(await within(receipt).findByLabelText('Receipt PDF for Hotel'))
      .toHaveAttribute('data', 'blob:receipt-pdf#zoom=page-width&view=FitH');
    const receiptResize = within(details).getByRole('separator', { name: /resize receipt preview/i });
    expect(receiptResize).toHaveAttribute('aria-valuenow', '64');
    fireEvent.keyDown(receiptResize, { key: 'Home' });
    expect(receiptResize).toHaveAttribute('aria-valuenow', '44');
    await user.click(within(receipt).getByRole('button', { name: /pop out/i }));
    expect(openReceiptViewer).toHaveBeenCalledWith(
      'blob:receipt-pdf#zoom=page-width&view=FitH',
      'concur-receipt-viewer',
      'popup=yes,width=1180,height=860,resizable=yes,scrollbars=yes',
    );
    expect(fetchExpenseEntryReceipt).toHaveBeenCalledWith('e1');
    expect(within(receipt).getByText('receipt-image-1')).toBeInTheDocument();
    expect(within(receipt).getByText('ereceipt-image-1')).toBeInTheDocument();
    expect(within(receipt).getByText('CERTIFIED')).toBeInTheDocument();
  });

  it('merges Expenses v4-only fields into matching collapsible entry groups and marks them', async () => {
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    fetchReportEntries.mockResolvedValue(entriesResult([{ ...ENTRY1, ExchangeRate: 1 }]));
    fetchReportExpensesV4.mockResolvedValue([{
      expenseId: 'EXP-UUID-1',
      businessPurpose: 'Customer workshop',
      exchangeRate: { value: 1, operation: 'MULTIPLY' },
      expenseType: { id: 'HOTEL', name: 'Hotel', code: 'LODGING', isDeleted: false },
      location: { name: 'Berlin', city: 'Berlin', countryCode: 'DE' },
      paymentType: { name: 'Cash', code: 'CASH' },
    }]);
    render(<ReportsView />);
    const user = await searchByLoginId();
    const workspace = await openEntriesDialog(user);

    await waitFor(() => expect(fetchReportExpensesV4).toHaveBeenCalledWith('rpt-1', 'user-uuid'));
    const details = within(workspace).getByRole('group', { name: /entry details/i });
    expect(within(details).queryByRole('button', { name: /additional fields/i })).not.toBeInTheDocument();
    const apiDetails = await openEntryApiDetails(user, details);
    expect(within(apiDetails).getByText('Customer workshop')).toBeInTheDocument();
    const city = within(apiDetails).getByText('Location · City');
    expect(within(city).getByText('v4')).toBeInTheDocument();
    await user.click(within(apiDetails).getByRole('button', { name: /expand amounts/i }));
    expect(within(apiDetails).getByText('MULTIPLY')).toBeInTheDocument();
    await user.click(within(apiDetails).getByRole('button', { name: /expand vendor & payment/i }));
    expect(within(apiDetails).getByText('Payment type · Code')).toBeInTheDocument();
    expect(within(apiDetails).queryByText('Expense type · Name')).not.toBeInTheDocument();
    expect(within(apiDetails).queryByText('Payment type · Name')).not.toBeInTheDocument();
    expect(within(workspace).getByRole('button', { name: /back to reports/i })).toHaveClass('bg-card');

    const entryActions = within(workspace).getByRole('navigation', { name: 'Report actions' });
    for (const label of ['Report header', 'Comments', 'Exceptions', 'Associated requests', 'Refresh entries']) {
      expect(within(entryActions).getByRole('button', { name: label })).toHaveClass('text-action');
    }
  });

  it('keeps the v3 entry ID in API details and adjusts API field width independently', async () => {
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    fetchReportEntries.mockResolvedValue(entriesResult([{ ...ENTRY1, VendorDescription: undefined }]));
    fetchReportExpensesV4.mockResolvedValue([{ expenseId: 'exp-uuid-1', expenseType: { name: 'Hotel' } }]);
    render(<ReportsView />);
    const user = await searchByLoginId();
    const workspace = await openEntriesDialog(user);
    await waitFor(() => expect(fetchReportExpensesV4).toHaveBeenCalled());
    const details = within(workspace).getByRole('group', { name: /entry details/i });
    expect(within(details).queryByText('e1')).not.toBeInTheDocument();
    const detailWidth = within(details).getByRole('slider', { name: 'Field label width' });
    const apiDetails = await openEntryApiDetails(user, details);
    expect(within(apiDetails).queryByLabelText('Expense type name source v3')).not.toBeInTheDocument();
    const entryId = within(apiDetails).getByLabelText('Entry ID source v3');
    expect(entryId).toHaveClass('text-orange-700');
    expect(entryId.nextElementSibling).toHaveTextContent('e1');
    const apiWidth = within(apiDetails).getByRole('slider', { name: 'Field label width' });
    fireEvent.change(apiWidth, { target: { value: '232' } });
    expect(apiWidth).toHaveValue('232');
    expect(entryId.closest('dl')?.parentElement).toHaveStyle({ '--detail-label-width': '232px' });
    expect(detailWidth).toHaveValue('144');
    await user.click(within(apiDetails).getByRole('button', { name: /expand accounting & controls/i }));
    expect(within(apiDetails).getAllByText('Entry ID')).toHaveLength(1);
  });

  it('shows each expense form beside the receipt with required and hidden fields and on-demand metadata', async () => {
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    fetchReportEntries.mockResolvedValue(entriesResult([ENTRY1, ENTRY2]));
    fetchReportExpensesV4.mockResolvedValue([{
      expenseId: 'exp-uuid-1', expenseType: { name: 'Lodging' },
      customData: [{ id: 'Custom1', value: 'opaque-id', listItemUrl: 'https://us.api.concursolutions.com/list/v4/items/opaque-id' }],
    }]);
    vi.mocked(fetchExpenseFormFields).mockResolvedValue([
      { fieldId: 'Custom1', fieldName: 'Cost center', fieldSequence: 2, fieldAccess: 'HD', isRequired: true, maximumLength: 0, tooltip: null },
      { fieldId: 'ExpName', fieldName: 'Expense type', fieldSequence: 1, fieldAccess: 'RW', isRequired: true },
    ]);
    render(<ReportsView />);
    const user = await searchByLoginId();
    const workspace = await openEntriesDialog(user);
    const details = within(workspace).getByRole('group', { name: /entry details/i });
    const form = within(details).getByRole('region', { name: 'Expense entry form' });

    expect(await within(form).findByText('Lodging')).toBeVisible();
    expect(fetchExpenseFormFields).toHaveBeenCalledWith('rpt-1', 'exp-uuid-1', expect.any(String), expect.any(AbortSignal));
    expect(within(form).getAllByLabelText('required')).toHaveLength(2);
    expect(await within(form).findByText('Operations')).toBeVisible();
    expect(within(form).getByText('Operations').closest('dd')).toHaveClass('bg-muted');
    await user.click(within(form).getByRole('button', { name: 'Properties for Cost center' }));
    const popup = screen.getByRole('dialog', { name: 'Cost center properties' });
    expect(within(popup).getByText('fieldAccess')).toBeInTheDocument();
    expect(within(popup).getByText('0')).toBeInTheDocument();
    expect(within(popup).queryByText('tooltip')).not.toBeInTheDocument();
    // Expense entry fields list their configured value alongside the definition.
    expect(within(popup).getByText('Value').parentElement).toHaveTextContent('Operations');
    await user.click(within(popup).getByRole('button', { name: 'Close' }));

    await user.click(within(workspace).getByRole('button', { name: /view entry dinner details from type/i }));
    await waitFor(() => expect(fetchExpenseFormFields).toHaveBeenCalledWith('rpt-1', 'exp-uuid-2', expect.any(String), expect.any(AbortSignal)));
  });

  it('loads Spend Documents receipts on demand and downloads a document', async () => {
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    fetchReportEntries.mockResolvedValue(entriesResult([ENTRY1]));
    fetchReportExpensesV4.mockResolvedValue([{
      expenseId: 'exp-uuid-1',
      expenseSourceIdentifiers: {
        receipts: [
          { id: 'receipt-1', imageId: 'IMG1', feature: 'eReceipt' },
          { id: 'receipt-2', imageId: 'IMG2' },
          { imageId: 'IMG3' },
        ],
      },
    }]);
    const href = 'https://us.api.concursolutions.com/spend-documents/v4/receipts/receipt-1/representations?type=display';
    fetchSpendDocumentReceipt.mockImplementation(async (id: string) => {
      if (id === 'receipt-2') throw new Error('HTTP 404 — not found');
      return {
        metadata: {
          id: 'receipt-1',
          origin: 'vendor',
          provider: 'vendor',
          status: 'processed',
          feature: 'eReceipt',
          compliance: { status: 'compliant', type: 'signed', reviewer: 'auto' },
        },
        receiptData: {
          transactionDateTime: '2026-05-12T16:30:00Z',
          amount: { total: '32.50', currency: 'USD' },
          vendor: { name: 'Uber', country: 'US' },
          paymentTypes: [{ method: 'Credit Card', amount: '32.50', creditCard: { type: 'Visa', lastFour: '1234' } }],
        },
        documents: [
          { representation: 'display', type: 'application/pdf', name: 'receipt.pdf', href },
          { representation: 'original', type: 'image/png', name: 'original.png' },
        ],
      };
    });
    downloadSpendDocument.mockResolvedValue({ blob: new Blob(['pdf'], { type: 'application/pdf' }), contentType: 'application/pdf' });
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;
    const createObjectURL = vi.fn(() => 'blob:spend-document');
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    render(<ReportsView />);
    const user = await searchByLoginId();
    const workspace = await openEntriesDialog(user);
    const details = within(workspace).getByRole('group', { name: /entry details/i });
    const button = await within(details).findByRole('button', { name: 'Spend documents (3)' });
    expect(fetchSpendDocumentReceipt).not.toHaveBeenCalled();

    await user.click(button);
    const dialog = await screen.findByRole('dialog', { name: 'Spend document receipts' });
    expect(fetchSpendDocumentReceipt).toHaveBeenCalledTimes(2);
    expect(fetchSpendDocumentReceipt).toHaveBeenCalledWith('receipt-1');
    expect(fetchSpendDocumentReceipt).toHaveBeenCalledWith('receipt-2');
    expect(within(dialog).getByText(/1 receipt reference has no receipt ID/i)).toBeInTheDocument();

    const first = await within(dialog).findByRole('article', { name: 'Spend document receipt 1' });
    const data = within(first).getByRole('region', { name: 'Receipt data' });
    expect(data).toHaveTextContent('2026-05-12 16:30:00 UTC');
    expect(data).toHaveTextContent('32.50 USD');
    expect(within(first).getByRole('region', { name: 'Vendor' })).toHaveTextContent('Uber');
    const payment = within(first).getByRole('region', { name: 'Payment type' });
    expect(payment).toHaveTextContent('MethodCredit Card');
    expect(payment).toHaveTextContent('Card typeVisa');
    expect(payment).toHaveTextContent('Last 4 digits•••• 1234');
    const metadata = within(first).getByRole('region', { name: 'Receipt metadata' });
    expect(metadata).toHaveTextContent('vendor');
    expect(metadata).toHaveTextContent('Compliance statuscompliant');
    expect(metadata).toHaveTextContent('Compliance typesigned');
    expect(metadata).toHaveTextContent('Compliance reviewerauto');
    const documents = within(first).getByRole('table', { name: 'Receipt 1 documents' });
    expect(within(documents).getByText('original.png')).toBeInTheDocument();
    expect(within(documents).getByText('No link')).toBeInTheDocument();
    expect(downloadSpendDocument).not.toHaveBeenCalled();

    await user.click(within(documents).getByRole('button', { name: 'Download receipt.pdf' }));
    await waitFor(() => expect(downloadSpendDocument).toHaveBeenCalledWith(href));
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(createObjectURL).toHaveBeenCalled();

    const second = within(dialog).getByRole('article', { name: 'Spend document receipt 2' });
    expect(within(second).getByRole('alert')).toHaveTextContent(/unavailable for this receipt: HTTP 404/i);
    click.mockRestore();
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
  });

  it('hides the Spend documents action when Expenses v4 has no receipt references', async () => {
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    fetchReportEntries.mockResolvedValue(entriesResult([ENTRY1]));
    fetchReportExpensesV4.mockResolvedValue([{ expenseId: 'exp-uuid-1', expenseSourceIdentifiers: { receipts: [] } }]);
    render(<ReportsView />);
    const user = await searchByLoginId();
    const workspace = await openEntriesDialog(user);
    await waitFor(() => expect(fetchReportExpensesV4).toHaveBeenCalled());
    const details = within(workspace).getByRole('group', { name: /entry details/i });
    expect(within(details).queryByRole('button', { name: /spend documents/i })).not.toBeInTheDocument();
  });

  it('loads and displays associated attendee details when Expenses v4 reports attendees', async () => {
    references.attendeeTypeNameByCode.set('BUSGUEST', 'Business guest');
    references.attendeeTypeNameByCode.set('EMPLOYEE', 'Employee');
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    fetchReportEntries.mockResolvedValue(entriesResult([ENTRY1]));
    fetchReportExpensesV4.mockResolvedValue([{ expenseId: 'exp-uuid-1', attendeeCount: 2 }]);
    fetchExpenseAttendeesV4.mockResolvedValue({
      noShowAttendeeCount: 1,
      attendees: [
        {
          id: 'attendee-1',
          firstName: 'Jane',
          lastName: 'Doe',
          company: 'Bayer',
          attendeeTypeCode: 'BUSGUEST',
          title: 'Director',
          externalId: 'EXT-1',
          custom1: { type: 'Text', value: 'Key account' },
          association: {
            attendeeId: 'attendee-1',
            isTraveling: true,
            transactionAmount: { value: 400, currencyCode: 'EUR' },
          },
        },
        {
          id: 'attendee-2',
          firstName: 'John',
          lastName: 'Smith',
          company: 'Acme',
          attendeeTypeCode: 'EMPLOYEE',
          association: { attendeeId: 'attendee-2' },
        },
      ],
    });
    render(<ReportsView />);
    const user = await searchByLoginId();
    const workspace = await openEntriesDialog(user);

    const attendeesButton = await within(workspace).findByRole('button', { name: 'Attendees (2)' });
    expect(fetchExpenseAttendeesV4).not.toHaveBeenCalled();
    await user.click(attendeesButton);
    await waitFor(() => expect(fetchExpenseAttendeesV4).toHaveBeenCalledWith('rpt-1', 'exp-uuid-1'));

    const dialog = await screen.findByRole('dialog', { name: /expense attendees/i });
    const table = within(dialog).getByRole('table', { name: 'Expense attendee list' });
    expect(within(table).getAllByRole('row')).toHaveLength(3); // header + two attendees
    expect(within(table).getByText('Jane Doe')).toBeInTheDocument();
    expect(within(table).getByText('Bayer')).toBeInTheDocument();
    expect(within(table).getByText('Business guest (BUSGUEST)')).toBeInTheDocument();
    expect(within(table).getByText('John Smith')).toBeInTheDocument();
    // The summary line is the orientation: headcount, type split, no-shows.
    expect(within(dialog).getByLabelText('Attendee summary')).toHaveTextContent(
      '2 attendees · 1 Business guest (BUSGUEST) · 1 Employee (EMPLOYEE) · 1 traveling · 1 no-show',
    );
    expect(within(dialog).queryByText('EXT-1')).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: /expand details for attendee 1/i }));
    const identity = within(dialog).getByRole('region', { name: 'Identity for attendee 1' });
    expect(within(identity).getByText('EXT-1')).toBeInTheDocument();
    expect(within(dialog).getByRole('region', { name: 'Amounts & history for attendee 1' })).toHaveTextContent('400.00 EUR');
    expect(within(dialog).getByRole('region', { name: 'Custom fields for attendee 1' })).toHaveTextContent('Key account');

    await user.click(within(dialog).getByRole('button', { name: /collapse details for attendee 1/i }));
    expect(within(dialog).queryByText('EXT-1')).not.toBeInTheDocument();
  });

  it('marks entries that have attendees in the entry list without a separate request', async () => {
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    fetchReportEntries.mockResolvedValue(entriesResult([ENTRY1, ENTRY2]));
    fetchReportExpensesV4.mockResolvedValue([{ expenseId: 'exp-uuid-1', attendeeCount: 2 }]);
    render(<ReportsView />);
    const user = await searchByLoginId();
    const workspace = await openEntriesDialog(user);

    // The marker appears as soon as the report-wide Expenses v4 load arrives.
    expect(await within(workspace).findByLabelText('2 attendees')).toBeInTheDocument();
    const table = within(workspace).getByRole('table', { name: /entries for berlin trip/i });
    const [, hotelRow, dinnerRow] = within(table).getAllByRole('row');
    expect(within(hotelRow).getByLabelText('2 attendees')).toBeInTheDocument();
    // e2 has no v4 attendees and no v3 HasAttendees flag.
    expect(within(dinnerRow).queryByLabelText(/^Attendees/)).not.toBeInTheDocument();
    expect(fetchExpenseAttendeesV4).not.toHaveBeenCalled();
  });

  it('falls back to the v3 attendee flag while the Expenses v4 load is in flight', async () => {
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    fetchReportEntries.mockResolvedValue(entriesResult([{ ...ENTRY1, HasAttendees: true }]));
    // Never resolves: the marker must not wait for v4.
    fetchReportExpensesV4.mockReturnValue(new Promise(() => {}));
    render(<ReportsView />);
    const user = await searchByLoginId();
    const workspace = await openEntriesDialog(user);

    expect(await within(workspace).findByLabelText('Attendees')).toBeInTheDocument();
    expect(fetchExpenseAttendeesV4).not.toHaveBeenCalled();
  });

  it('keeps report list and report detail independently scrollable', async () => {
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    render(<ReportsView />);
    const user = await searchByLoginId();
    await user.click(await screen.findByText('Berlin trip'));

    expect(screen.getByLabelText('Scrollable report list')).toHaveClass('overflow-auto');
    expect(screen.getByLabelText('Scrollable report details')).toHaveClass('overflow-auto');
    expect(screen.getByLabelText('Scrollable report list')).not.toBe(screen.getByLabelText('Scrollable report details'));
  });

  it('keeps entry list and entry detail independently scrollable', async () => {
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    fetchReportEntries.mockResolvedValue(entriesResult([ENTRY1, ENTRY2]));
    render(<ReportsView />);
    const user = await searchByLoginId();
    await openEntriesDialog(user);

    const entryResize = screen.getByRole('separator', { name: /resize entry list and details/i });
    expect(entryResize).toBeInTheDocument();
    expect(entryResize.parentElement?.parentElement).toHaveClass('xl:h-[calc(100vh-20rem)]', 'min-h-[360px]');
    expect(screen.getByLabelText('Scrollable entry list')).toHaveClass('entry-list-scroll', 'overflow-x-scroll', 'overflow-y-auto');
    expect(screen.queryByLabelText('Scroll entry columns horizontally')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Scrollable entry details')).toHaveClass('xl:overflow-auto');
    expect(screen.getByLabelText('Scrollable entry list')).not.toBe(screen.getByLabelText('Scrollable entry details'));
  });

  it('shows every populated field of a clicked entry and hides empty ones', async () => {
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    fetchReportEntries.mockResolvedValue(entriesResult([ENTRY1, ENTRY2]));
    render(<ReportsView />);
    const user = await searchByLoginId();
    const dialog = await openEntriesDialog(user);

    await user.click(within(dialog).getByRole('button', { name: /view entry hotel details from type/i }));

    const details = within(dialog).getByRole('group', { name: /entry details/i });
    const apiDetails = await openEntryApiDetails(user, details);
    await user.click(within(apiDetails).getByRole('button', { name: /expand amounts/i }));
    await user.click(within(apiDetails).getByRole('button', { name: /expand vendor & payment/i }));
    await user.click(within(apiDetails).getByRole('button', { name: /expand accounting & controls/i }));
    await user.click(within(apiDetails).getByRole('button', { name: /expand custom fields/i }));
    expect(within(apiDetails).getByText('Entry ID')).toBeInTheDocument();
    expect(within(apiDetails).getByText('e1')).toBeInTheDocument();
    expect(within(apiDetails).getByText('Expense type code')).toBeInTheDocument();
    expect(within(apiDetails).getByText('HOTEL')).toBeInTheDocument();
    expect(within(apiDetails).getByText('Spend category')).toBeInTheDocument();
    expect(within(apiDetails).getByText('Lodging')).toBeInTheDocument();
    expect(within(apiDetails).getByText('Allocation type')).toBeInTheDocument();
    expect(within(apiDetails).getByText('Custom 1')).toBeInTheDocument();
    expect(within(apiDetails).getByText('Cost center 42 (CC42)')).toBeInTheDocument();
    expect(within(apiDetails).getByText('Has exceptions')).toBeInTheDocument();
    expect(within(apiDetails).getByText('2026-01-09 12:30')).toBeInTheDocument();

    // Empty, null, and blank-value fields are omitted.
    expect(within(apiDetails).queryByText('Comment')).not.toBeInTheDocument();
    expect(within(apiDetails).queryByText('Vendor list item name')).not.toBeInTheDocument();
    expect(within(apiDetails).queryByText('Custom 2')).not.toBeInTheDocument();
    expect(within(apiDetails).queryByText('Trip ID')).not.toBeInTheDocument();

    // Switching entries swaps the details.
    await user.click(within(apiDetails).getAllByRole('button', { name: 'Close' })[1]);
    await user.click(within(dialog).getByRole('button', { name: /view entry dinner details from type/i }));
    const dinnerDetails = within(dialog).getByRole('group', { name: /entry details/i });
    const dinnerApiDetails = await openEntryApiDetails(user, dinnerDetails);
    await user.click(within(dinnerApiDetails).getByRole('button', { name: /expand accounting & controls/i }));
    expect(within(dinnerApiDetails).getByText('e2')).toBeInTheDocument();
  });

  it('loads entry details when a date, type, vendor, or amount is clicked', async () => {
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    fetchReportEntries.mockResolvedValue(entriesResult([ENTRY1, ENTRY2]));
    render(<ReportsView />);
    const user = await searchByLoginId();
    const dialog = await openEntriesDialog(user);
    const entryList = within(dialog).getByRole('table', { name: /entries for berlin trip/i });
    const details = within(dialog).getByRole('group', { name: /entry details/i });

    const entrySelections: Array<[ExpenseEntry, 'date' | 'type' | 'vendor' | 'amount']> = [
      [ENTRY2, 'date'],
      [ENTRY1, 'type'],
      [ENTRY2, 'vendor'],
      [ENTRY1, 'amount'],
    ];

    for (const [entry, source] of entrySelections) {
      const typeLabel = entry.ExpenseTypeName ?? entry.ExpenseTypeCode ?? entry.ID;
      await user.click(within(entryList).getByRole('button', { name: `View entry ${typeLabel} details from ${source}` }));
      expect(within(details).getByRole('heading', { name: typeLabel })).toBeInTheDocument();
    }
  });

  it('shows a collapsed payload view with all populated Entries v3 fields', async () => {
    const entryWithUnknown = {
      ...ENTRY1,
      NewEntryFlag: true,
      URI: 'https://example.test/entry/e1',
    } as ExpenseEntry & Record<string, unknown>;
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    fetchReportEntries.mockResolvedValue(entriesResult([entryWithUnknown]));
    render(<ReportsView />);
    const user = await searchByLoginId();
    const workspace = await openEntriesDialog(user);

    const details = within(workspace).getByRole('group', { name: /entry details/i });
    const apiDetails = await openEntryApiDetails(user, details);
    const sectionButton = within(apiDetails).getByRole('button', { name: /expand all entries v3 fields/i });
    expect(sectionButton).toHaveAttribute('aria-expanded', 'false');
    expect(within(apiDetails).getByRole('button', { name: /collapse transaction/i })).toBeInTheDocument();

    await user.click(sectionButton);

    const transactionAmount = within(apiDetails).getByLabelText('TransactionAmount source v3');
    expect(transactionAmount).toHaveClass('text-orange-700');
    expect(transactionAmount.nextElementSibling).toHaveTextContent('800');
    expect(within(apiDetails).getByLabelText('IsPersonal source v3').nextElementSibling).toHaveTextContent('No');
    expect(within(apiDetails).getByLabelText('Custom1 source v3').nextElementSibling).toHaveTextContent(
      '{"Type":"Text","Value":"Cost center 42","Code":"CC42"}',
    );
    expect(within(apiDetails).getByLabelText('NewEntryFlag source v3').nextElementSibling).toHaveTextContent('Yes');
    expect(within(apiDetails).queryByLabelText('URI source v3')).not.toBeInTheDocument();
  });

  it('resolves payment type, location, and form IDs to names and badges custom field types', async () => {
    references.paymentTypeNameById.set('pt-cash', 'Cash');
    references.locationNameById.set('loc-ber', 'Berlin, Germany');
    references.formNameById.set('form-de', 'German Entry Form');
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    fetchReportEntries.mockResolvedValue(entriesResult([
      {
        ...ENTRY1,
        PaymentTypeID: 'pt-cash',
        LocationID: 'loc-ber',
        FormID: 'form-de',
        URI: 'https://us.api.concursolutions.com/api/v3.0/expense/entries/e1',
      },
    ]));
    render(<ReportsView />);
    const user = await searchByLoginId();
    const dialog = await openEntriesDialog(user);

    await user.click(within(dialog).getByRole('button', { name: /view entry hotel details from type/i }));
    const details = within(dialog).getByRole('group', { name: /entry details/i });
    const apiDetails = await openEntryApiDetails(user, details);
    await user.click(within(apiDetails).getByRole('button', { name: /expand vendor & payment/i }));
    await user.click(within(apiDetails).getByRole('button', { name: /expand accounting & controls/i }));
    await user.click(within(apiDetails).getByRole('button', { name: /expand custom fields/i }));

    expect(within(apiDetails).getByText('Payment type ID')).toBeInTheDocument();
    expect(within(apiDetails).getByText('pt-cash')).toBeInTheDocument();
    const paymentTypeNameLabel = within(apiDetails).getByText('Payment type name');
    expect(paymentTypeNameLabel.nextElementSibling).toHaveTextContent('Cash');
    expect(within(apiDetails).getByText('Location ID')).toBeInTheDocument();
    expect(within(apiDetails).getByText('Location name')).toBeInTheDocument();
    expect(within(apiDetails).getByText('Berlin, Germany')).toBeInTheDocument();
    expect(within(apiDetails).getByText('Form ID')).toBeInTheDocument();
    expect(within(apiDetails).getByText('Form name')).toBeInTheDocument();
    expect(within(apiDetails).getByText('German Entry Form')).toBeInTheDocument();
    // Custom field type renders as a badge next to the label.
    expect(within(apiDetails).getByText('T')).toBeInTheDocument();
    expect(within(apiDetails).queryByText('Text')).not.toBeInTheDocument();
    // URI/links are hidden.
    expect(within(apiDetails).queryByText('URI')).not.toBeInTheDocument();
    expect(within(apiDetails).queryByText(/api\/v3\.0\/expense\/entries/)).not.toBeInTheDocument();
  });

  it('returns from the entries workspace and reopens it without refetching', async () => {
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    fetchReportEntries.mockResolvedValue(entriesResult([ENTRY1]));
    render(<ReportsView />);
    const user = await searchByLoginId();
    const dialog = await openEntriesDialog(user);

    await user.click(within(dialog).getByRole('button', { name: /back to reports/i }));
    expect(screen.queryByRole('region', { name: /expense entries for berlin trip/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /view entries \(1\)/i }));
    expect(await screen.findByRole('region', { name: /expense entries for berlin trip/i })).toBeInTheDocument();
    expect(fetchReportEntries).toHaveBeenCalledTimes(1);
  });

  it('clears loaded entries when another report is selected', async () => {
    searchReports.mockResolvedValue(reportsResult([REPORT1, REPORT2]));
    fetchReportEntries.mockResolvedValue(entriesResult([ENTRY1]));
    render(<ReportsView />);
    const user = await searchByLoginId();
    const dialog = await openEntriesDialog(user);
    await user.click(within(dialog).getByRole('button', { name: /back to reports/i }));

    await user.click(screen.getByText('Office supplies'));
    const panel = screen.getByRole('complementary', { name: /report details/i });
    expect(within(panel).getByRole('heading', { name: 'Office supplies' })).toBeInTheDocument();
    expect(within(panel).getByRole('button', { name: /retrieve entries/i })).toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: /view entries/i })).not.toBeInTheDocument();
  });

  it('shows an entries error when retrieval fails', async () => {
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    fetchReportEntries.mockRejectedValue(new Error('HTTP 403'));
    render(<ReportsView />);
    const user = await searchByLoginId();

    await user.click(await screen.findByText('Berlin trip'));
    await user.click(screen.getByRole('button', { name: /retrieve entries/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent('HTTP 403');
    expect(screen.queryByRole('region', { name: /expense entries/i })).not.toBeInTheDocument();
  });

  it('shows a search error when the query fails', async () => {
    searchReports.mockRejectedValue(new Error('HTTP 500'));
    render(<ReportsView />);
    await searchByLoginId();
    expect(await screen.findByRole('alert')).toHaveTextContent('HTTP 500');
  });

  it('offers loading all reports when the first page has more on the server', async () => {
    searchReports.mockResolvedValue(reportsResult([REPORT1], true));
    fetchAllReports.mockResolvedValue(reportsResult([REPORT1, REPORT2]));
    render(<ReportsView />);
    const user = await searchByLoginId();

    expect(await screen.findByText(/more reports match/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /load all/i }));

    await waitFor(() => expect(fetchAllReports).toHaveBeenCalledWith({ loginId: 'jane' }));
    expect(await screen.findByText('Office supplies')).toBeInTheDocument();
    expect(screen.getByText('2 results')).toBeInTheDocument();
  });

  it('restores the search parameters and results from the session cache after a page switch', async () => {
    searchReports.mockResolvedValue(reportsResult([REPORT1]));
    fetchReportEntries.mockResolvedValue(entriesResult([ENTRY1]));
    const first = render(<ReportsView />);
    const user = userEvent.setup();

    await user.type(screen.getByLabelText('Login ID'), 'jane');
    await user.click(screen.getByRole('button', { name: /^search$/i }));
    await user.click(await screen.findByText('Berlin trip'));
    const panel = screen.getByRole('complementary', { name: /report details/i });
    await user.click(within(panel).getByRole('button', { name: /retrieve entries/i }));
    await screen.findByRole('region', { name: /expense entries for berlin trip/i });

    // Simulate a page switch: unmount, then mount again (as App does).
    first.unmount();
    cleanup();
    render(<ReportsView />);

    // The restored session resumes the focused entries workspace.
    const restoredEntries = await screen.findByRole('region', { name: /expense entries for berlin trip/i });
    await user.click(within(restoredEntries).getByRole('button', { name: /back to reports/i }));
    expect(screen.getByLabelText('Login ID')).toHaveValue('jane');
    const list = await screen.findByRole('list', { name: /report search results/i });
    expect(within(list).getByText('Berlin trip')).toBeInTheDocument();
    expect(screen.getByText('1 result')).toBeInTheDocument();
    // No new search was fired — the result came from the cache.
    expect(searchReports).toHaveBeenCalledTimes(1);
    // The selected report and its entries are restored too.
    const restoredPanel = screen.getByRole('complementary', { name: /report details/i });
    expect(within(restoredPanel).getByRole('heading', { name: 'Berlin trip' })).toBeInTheDocument();
    expect(within(restoredPanel).getByRole('button', { name: /view entries \(1\)/i })).toBeInTheDocument();
  });
});
