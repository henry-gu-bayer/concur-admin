import { describe, expect, it } from 'vitest';
import { ConcurCallError, type ConcurClient } from './reportBatchConcur';
import { processReport, type PipelineContext } from './reportBatchPipeline';

const V2 = (login: string) => `<ReportDetails xmlns="urn:x"><UserLoginID>${login}</UserLoginID></ReportDetails>`;

type Responder = unknown | Error | (() => unknown);

/** Path-prefix → response map (longest prefix wins). Errors reject; functions are called per request. */
function fakeClient(routes: Record<string, Responder>) {
  const calls: string[] = [];
  const respond = async (path: string) => {
    calls.push(path);
    const key = Object.keys(routes).filter((prefix) => path.startsWith(prefix)).sort((a, b) => b.length - a.length)[0];
    if (!key) throw new ConcurCallError(`HTTP 404 — no route for ${path}`, 404);
    const value = routes[key];
    const resolved = typeof value === 'function' ? (value as () => unknown)() : value;
    if (resolved instanceof Error) throw resolved;
    return resolved;
  };
  const client: ConcurClient = {
    getJson: async <T>(path: string) => (await respond(path)) as T,
    getText: async (path: string) => String(await respond(path)),
    getFile: async (url: string) => (await respond(url)) as { body: Buffer; contentType: string; extension: string },
  };
  return { client, calls };
}

function context(client: ConcurClient): PipelineContext {
  return { client, identityCache: new Map(), expenseConcurrency: 4 };
}

const USER = 'uuid-1';
const V4 = `/expensereports/v4/users/${USER}/context/TRAVELER/reports/r1`;
const ENTRIES = '/api/v3.0/expense/entries?limit=100&reportID=r1';
const BAD_LANGUAGE = new ConcurCallError('HTTP 400 — Accept-Language provided is invalid', 400);

function happyRoutes(overrides: Record<string, Responder> = {}): Record<string, Responder> {
  return {
    '/api/expense/expensereport/v2.0/report/r1': V2('owner@x.com'),
    '/api/v3.0/expense/reports/r1': {
      ID: 'r1', Name: 'Trip', ApprovalStatusName: 'Approved', PaymentStatusName: 'Paid', Total: 12.5, CurrencyCode: 'EUR',
      SubmitDate: '2026-11-01', HasException: true, LastComment: 'Please approve',
    },
    [ENTRIES]: {
      Items: [
        { ExpenseID: 'E1', ID: 'entry-1', HasComments: true, HasAttendees: true, HasExceptions: true, HasImage: true },
        { ExpenseID: 'e2', ID: 'entry-2', HasComments: false, HasAttendees: false, HasExceptions: false, HasImage: false },
      ],
      NextPage: null,
    },
    '/profile/identity/v4/Users': { Resources: [{ id: USER, userName: 'Owner@x.com' }] },
    [V4]: { reportNumber: 'N1' },
    [`${V4}/exceptions`]: [{ exceptionCode: 'RPT' }],
    '/expensereports/v4/reports/r1/comments?includeAllComments=false': [{ comment: 'report note' }],
    [`${V4}/expenses`]: [
      { expenseId: 'e1', hasExceptions: true, attendeeCount: 2 },
      { expenseId: 'e2', hasExceptions: false, attendeeCount: 0 },
    ],
    '/expensereports/v4/reports/r1/exceptions?expenseId=e1': [{ exceptionCode: 'EXP' }],
    '/expensereports/v4/reports/r1/comments?expenseId=e1': [{ comment: 'expense note' }],
    '/expensereports/v4/reports/r1/expenses/e1/attendees': { noShowAttendeeCount: 1, expenseAttendeeList: [{ attendeeId: 'A1' }, { attendeeId: 'a2' }] },
    '/v4/attendees': { items: [{ id: 'a1', lastName: 'One' }] },
    '/api/image/v1.0/expenseentry/entry-1': { Url: 'https://us.example.test/imaging/web/file/receipt-1' },
    'https://us.example.test/imaging/web/file/receipt-1': { body: Buffer.from('%PDF-1.4'), contentType: 'application/pdf', extension: '.pdf' },
    ...overrides,
  };
}

describe('processReport', () => {
  it('retrieves every indicated section and marks the report complete', async () => {
    const { client, calls } = fakeClient(happyRoutes());
    const { row, result } = await processReport('r1', context(client));

    expect(row).toMatchObject({
      reportId: 'r1', status: 'complete', ownerLoginId: 'owner@x.com', reportName: 'Trip', approvalStatus: 'Approved',
      paymentStatus: 'Paid', total: 12.5, currencyCode: 'EUR', submitDate: '2026-11-01', expenseCount: 2,
    });
    expect(calls.slice(0, 2)).toEqual([
      '/api/expense/expensereport/v2.0/report/r1',
      '/api/v3.0/expense/reports/r1?user=owner%40x.com',
    ]);
    expect(calls).toContain(`${ENTRIES}&user=owner%40x.com`);
    expect(result.headerV4).toEqual({ state: 'ok', data: { reportNumber: 'N1' } });
    expect(result.reportExceptions).toEqual({ state: 'ok', data: [{ exceptionCode: 'RPT' }] });
    expect(result.reportComments).toEqual({ state: 'ok', data: [{ comment: 'report note' }] });
    expect(result.expenses[0].exceptions).toEqual({ state: 'ok', data: [{ exceptionCode: 'EXP' }] });
    expect(result.expenses[0].comments).toEqual({ state: 'ok', data: [{ comment: 'expense note' }] });
    expect(result.expenses[0].attendees).toEqual({
      state: 'ok',
      data: {
        noShowAttendeeCount: 1,
        attendees: [
          { id: 'a1', lastName: 'One', association: { attendeeId: 'A1' } },
          { id: 'a2', association: { attendeeId: 'a2' } },
        ],
      },
    });
  });

  it('does not call a section an indicator rules out, and stores it as none', async () => {
    const { client, calls } = fakeClient(happyRoutes());
    const { result } = await processReport('r1', context(client));
    expect(result.expenses[1]).toMatchObject({ exceptions: { state: 'none' }, comments: { state: 'none' }, attendees: { state: 'none' } });
    expect(calls.some((path) => path.includes('e2'))).toBe(false);
  });

  it('skips report exceptions and comments when the v3 header says there are none', async () => {
    const { client, calls } = fakeClient(happyRoutes({
      '/api/v3.0/expense/reports/r1': { ID: 'r1', HasException: false, LastComment: '' },
    }));
    const { row, result } = await processReport('r1', context(client));
    expect(result.reportExceptions).toEqual({ state: 'none' });
    expect(result.reportComments).toEqual({ state: 'none' });
    expect(calls.some((path) => path.includes('/exceptions?excludeExpenses'))).toBe(false);
    expect(calls.some((path) => path.includes('includeAllComments=false'))).toBe(false);
    expect(row.status).toBe('complete');
  });

  it('uses attendeeCount 0 to skip attendees even without Entries v3 flags', async () => {
    const { client, calls } = fakeClient(happyRoutes({
      [ENTRIES]: new ConcurCallError('HTTP 403', 403),
      [`${V4}/expenses`]: [{ expenseId: 'e1', hasExceptions: false, attendeeCount: 0 }],
    }));
    const { result } = await processReport('r1', context(client));
    expect(result.expenses[0].attendees).toEqual({ state: 'none' });
    expect(calls.some((path) => path.includes('/attendees'))).toBe(false);
    // Unknown comment indicator (no Entries v3 flags, no v4 hasComments) still calls.
    expect(calls).toContain('/expensereports/v4/reports/r1/comments?expenseId=e1&includeAllComments=true');
  });

  it('follows Entries v3 NextPage for flags', async () => {
    const { client } = fakeClient(happyRoutes({
      [ENTRIES]: { Items: [{ ExpenseID: 'e1', ID: 'entry-1', HasComments: true, HasAttendees: true, HasExceptions: true, HasImage: true }], NextPage: 'https://us.example.test/api/v3.0/expense/entries?offset=p2' },
      '/api/v3.0/expense/entries?offset=p2': { Items: [{ ExpenseID: 'e2', ID: 'entry-2', HasComments: false, HasAttendees: false, HasExceptions: false, HasImage: false }] },
      [`${V4}/expenses`]: [{ expenseId: 'e2' }],
    }));
    const { result } = await processReport('r1', context(client));
    expect(result.expenses[0]).toMatchObject({ exceptions: { state: 'none' }, comments: { state: 'none' }, attendees: { state: 'none' } });
  });

  it('treats a 404 section as none, not a failure', async () => {
    const { client } = fakeClient(happyRoutes({
      '/expensereports/v4/reports/r1/comments?expenseId=e1': new ConcurCallError('HTTP 404', 404),
    }));
    const { row, result } = await processReport('r1', context(client));
    expect(result.expenses[0].comments).toEqual({ state: 'none' });
    expect(row.status).toBe('complete');
  });

  it('keeps only the status of a failed section, never the error payload', async () => {
    const { client } = fakeClient(happyRoutes({
      '/expensereports/v4/reports/r1/comments?includeAllComments=false': BAD_LANGUAGE,
      '/expensereports/v4/reports/r1/comments?expenseId=e1': BAD_LANGUAGE,
      '/expensereports/v4/reports/r1/expenses/e1/attendees': BAD_LANGUAGE,
    }));
    const { row, result } = await processReport('r1', context(client));
    expect(result.reportComments).toEqual({ state: 'unavailable', status: 400 });
    expect(result.expenses[0].comments).toEqual({ state: 'unavailable', status: 400 });
    expect(result.expenses[0].attendees).toEqual({ state: 'unavailable', status: 400 });
    expect(JSON.stringify(result)).not.toContain('Accept-Language');
    expect(row).toMatchObject({ status: 'partial', sectionErrors: 3 });
  });

  it('marks a v4 header failure unavailable and partial', async () => {
    const { client } = fakeClient(happyRoutes({ [V4]: new ConcurCallError('HTTP 500', 500) }));
    const { row, result } = await processReport('r1', context(client));
    expect(result.headerV4).toEqual({ state: 'unavailable', status: 500 });
    expect(row).toMatchObject({ status: 'partial', sectionErrors: 1 });
  });

  it('downloads the receipt named after the v4 expense ID when the entry has an image', async () => {
    const { client, calls } = fakeClient(happyRoutes());
    const { result } = await processReport('r1', context(client));
    expect(calls).toContain('/api/image/v1.0/expenseentry/entry-1');
    expect(calls).toContain('https://us.example.test/imaging/web/file/receipt-1');
    const receipt = result.expenses[0].receipt;
    expect(receipt).toMatchObject({ state: 'ok', data: { fileName: 'e1.pdf', contentType: 'application/pdf' } });
    expect(Buffer.isBuffer(receipt!.state === 'ok' ? receipt!.data.body : null)).toBe(true);
    expect(result.expenses[0].entryId).toBe('entry-1');
  });

  it('does not call Image v1 when the entry has no image', async () => {
    const { client, calls } = fakeClient(happyRoutes());
    const { result } = await processReport('r1', context(client));
    expect(result.expenses[1].receipt).toEqual({ state: 'none' });
    expect(calls.some((path) => path.includes('/api/image/'))).toBe(true); // only for e1
    expect(calls.some((path) => path.includes('entry-2'))).toBe(false);
  });

  it('keeps only the status when the receipt download fails', async () => {
    const { client } = fakeClient(happyRoutes({
      'https://us.example.test/imaging/web/file/receipt-1': new ConcurCallError('Receipt image download failed: HTTP 403', 403),
    }));
    const { row, result } = await processReport('r1', context(client));
    expect(result.expenses[0].receipt).toEqual({ state: 'unavailable', status: 403 });
    expect(row).toMatchObject({ status: 'partial', sectionErrors: 1 });
  });

  it('batches attendee IDs by ten', async () => {
    const list = Array.from({ length: 12 }, (_, i) => ({ attendeeId: `a${i}` }));
    const { client, calls } = fakeClient(happyRoutes({
      '/expensereports/v4/reports/r1/expenses/e1/attendees': { expenseAttendeeList: list },
      '/v4/attendees': { items: [] },
    }));
    await processReport('r1', context(client));
    const batches = calls.filter((path) => path.startsWith('/v4/attendees'));
    expect(batches).toHaveLength(2);
    expect(new URLSearchParams(batches[1].split('?')[1]).get('id')).toBe('a10,a11');
  });

  it('fails at resolve-owner without calling v3', async () => {
    const { client, calls } = fakeClient(happyRoutes({ '/api/expense/expensereport/v2.0/report/r1': new ConcurCallError('HTTP 404', 404) }));
    const { row } = await processReport('r1', context(client));
    expect(row).toMatchObject({ status: 'failed', failedStep: 'resolve-owner', error: 'No report found for this ID (HTTP 404)' });
    expect(calls).toHaveLength(1);
  });

  it('treats a v3 Error payload as a header-v3 failure and keeps the owner', async () => {
    const { client } = fakeClient(happyRoutes({ '/api/v3.0/expense/reports/r1': { Error: { Message: 'Report not found' } } }));
    const { row, result } = await processReport('r1', context(client));
    expect(row).toMatchObject({ status: 'failed', failedStep: 'header-v3', error: 'Report not found', ownerLoginId: 'owner@x.com' });
    expect(result.ownerLoginId).toBe('owner@x.com');
  });

  it('still retrieves report comments when the Identity UUID fails', async () => {
    const { client } = fakeClient(happyRoutes({ '/profile/identity/v4/Users': { Resources: [] } }));
    const { row, result } = await processReport('r1', context(client));
    expect(row).toMatchObject({ status: 'failed', failedStep: 'identity', reportName: 'Trip' });
    expect(result.reportComments).toEqual({ state: 'ok', data: [{ comment: 'report note' }] });
    expect(result.reportExceptions).toEqual({ state: 'unavailable' });
    expect(result.headerV3).toMatchObject({ ID: 'r1' });
  });

  it('fails at expenses-v4 and keeps the headers', async () => {
    const { client } = fakeClient(happyRoutes({ [`${V4}/expenses`]: new ConcurCallError('HTTP 403 — denied', 403) }));
    const { row, result } = await processReport('r1', context(client));
    expect(row).toMatchObject({ status: 'failed', failedStep: 'expenses-v4', error: 'HTTP 403 — denied' });
    expect(result.headerV4).toEqual({ state: 'ok', data: { reportNumber: 'N1' } });
  });

  it('shares one Identity call across concurrent reports with the same owner', async () => {
    const routes = happyRoutes({
      '/api/expense/expensereport/v2.0/report/r2': V2('OWNER@x.com'),
      '/api/v3.0/expense/reports/r2': { ID: 'r2' },
      [`/expensereports/v4/users/${USER}/context/TRAVELER/reports/r2`]: {},
      [`/expensereports/v4/users/${USER}/context/TRAVELER/reports/r2/expenses`]: [],
      '/expensereports/v4/reports/r2/comments': [],
      '/api/v3.0/expense/entries?limit=100&reportID=r2': { Items: [] },
    });
    const { client, calls } = fakeClient(routes);
    const shared = context(client);
    await Promise.all([processReport('r1', shared), processReport('r2', shared)]);
    expect(calls.filter((path) => path.startsWith('/profile/identity')).length).toBe(1);
  });

  it('evicts a failed Identity lookup so a later attempt retries', async () => {
    let identityCalls = 0;
    const { client } = fakeClient(happyRoutes({
      '/profile/identity/v4/Users': () => {
        identityCalls += 1;
        return identityCalls === 1 ? new ConcurCallError('HTTP 503', 503) : { Resources: [{ id: USER, userName: 'owner@x.com' }] };
      },
    }));
    const shared = context(client);
    expect((await processReport('r1', shared)).row.status).toBe('failed');
    expect((await processReport('r1', shared)).row.status).toBe('complete');
    expect(identityCalls).toBe(2);
  });
});
