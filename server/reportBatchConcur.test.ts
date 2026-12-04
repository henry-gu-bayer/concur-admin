import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getServerAccessToken, refreshServerAccessToken, upstreamFetch, logApiCall, logApiCallFailure } = vi.hoisted(() => ({
  getServerAccessToken: vi.fn(), refreshServerAccessToken: vi.fn(), upstreamFetch: vi.fn(), logApiCall: vi.fn(), logApiCallFailure: vi.fn(),
}));

vi.mock('./concurAuth', () => ({ getServerAccessToken, refreshServerAccessToken }));
vi.mock('./upstreamFetch', () => ({ upstreamFetch }));
vi.mock('./logger', () => ({ logApiCall, logApiCallFailure }));

import { ConcurCallError, createConcurClient, fileExtension, parseUserLoginId, reportBatchPaths } from './reportBatchConcur';

const SAMPLE_V2_XML = `<?xml version="1.0"?>
<ReportDetails xmlns="http://www.concursolutions.com/api/expense/expensereport/2012/07">
  <UserLoginID>admin-GERAP_EU@bayer.com</UserLoginID>
  <ReportID>A936F95349584D38B4B1</ReportID>
</ReportDetails>`;

const sleep = vi.fn(async () => undefined);

beforeEach(() => {
  process.env.CONCUR_ENTITIES = 'us-uat';
  process.env.CONCUR_US_UAT_BASE_URL = 'https://us-uat.example.test';
  process.env.CONCUR_US_UAT_CLIENT_ID = 'client-id';
  process.env.CONCUR_US_UAT_CLIENT_SECRET = 'client-secret';
  process.env.CONCUR_US_UAT_REFRESH_TOKEN = 'refresh-token';
  getServerAccessToken.mockReset(); getServerAccessToken.mockResolvedValue('server-token');
  refreshServerAccessToken.mockReset(); refreshServerAccessToken.mockResolvedValue('refreshed-token');
  upstreamFetch.mockReset(); logApiCall.mockReset(); logApiCallFailure.mockReset(); sleep.mockClear();
});

describe('reportBatchPaths', () => {
  it('matches the browser report clients, encoding every segment', () => {
    expect(reportBatchPaths.reportV2(' rpt$1 ')).toBe('/api/expense/expensereport/v2.0/report/rpt%241');
    expect(reportBatchPaths.reportV3('rpt$1', ' a@b.com ')).toBe('/api/v3.0/expense/reports/rpt%241?user=a%40b.com');
    expect(reportBatchPaths.reportV4('uuid-1', 'rpt-1')).toBe('/expensereports/v4/users/uuid-1/context/TRAVELER/reports/rpt-1');
    expect(reportBatchPaths.reportExceptionsV4('uuid-1', 'rpt-1'))
      .toBe('/expensereports/v4/users/uuid-1/context/TRAVELER/reports/rpt-1/exceptions?excludeExpenses=true');
    expect(reportBatchPaths.reportCommentsV4('rpt-1')).toBe('/expensereports/v4/reports/rpt-1/comments?includeAllComments=false');
    expect(reportBatchPaths.entriesV3('rpt$1', 'a@b.com')).toBe('/api/v3.0/expense/entries?limit=100&reportID=rpt%241&user=a%40b.com');
    expect(reportBatchPaths.expensesV4('uuid-1', 'rpt-1')).toBe('/expensereports/v4/users/uuid-1/context/TRAVELER/reports/rpt-1/expenses');
    expect(reportBatchPaths.expenseExceptionsV4('rpt-1', 'exp-1')).toBe('/expensereports/v4/reports/rpt-1/exceptions?expenseId=exp-1');
    expect(reportBatchPaths.expenseCommentsV4('rpt-1', 'exp-1'))
      .toBe('/expensereports/v4/reports/rpt-1/comments?expenseId=exp-1&includeAllComments=true');
    expect(reportBatchPaths.expenseAttendeesV4('rpt-1', 'exp/1')).toBe('/expensereports/v4/reports/rpt-1/expenses/exp%2F1/attendees');
    expect(reportBatchPaths.attendeesV4(['a', 'b'])).toBe('/v4/attendees?id=a%2Cb');
  });

  it('escapes SCIM string literals in the Identity filter', () => {
    const path = reportBatchPaths.identityByLogin('we"ird\\user');
    const params = new URLSearchParams(path.split('?')[1]);
    expect(path.startsWith('/profile/identity/v4/Users?')).toBe(true);
    expect(params.get('filter')).toBe('userName eq "we\\"ird\\\\user"');
    expect(params.get('attributes')).toBe('id,userName');
    expect(params.get('count')).toBe('2');
  });

  it('rejects empty segments and oversized attendee batches', () => {
    expect(() => reportBatchPaths.reportV2('  ')).toThrow(/report ID/);
    expect(() => reportBatchPaths.identityByLogin(' ')).toThrow(/login ID/);
    expect(() => reportBatchPaths.attendeesV4(Array.from({ length: 11 }, (_, i) => `a${i}`))).toThrow(/1 to 10/);
  });
});

describe('parseUserLoginId', () => {
  it('reads UserLoginID from namespaced Report v2 XML', () => {
    expect(parseUserLoginId(SAMPLE_V2_XML)).toBe('admin-GERAP_EU@bayer.com');
  });

  it('rejects a missing UserLoginID and malformed XML', () => {
    expect(() => parseUserLoginId('<ReportDetails><ReportID>1</ReportID></ReportDetails>')).toThrow(/UserLoginID/);
    expect(() => parseUserLoginId('<ReportDetails><UserLoginID>a</ReportDetails>')).toThrow(/unparseable/);
    expect(() => parseUserLoginId('')).toThrow(/unparseable/);
  });
});

describe('createConcurClient', () => {
  it('sends the server Bearer token and logs the call', async () => {
    upstreamFetch.mockResolvedValue(new Response('{"ok":true}', { status: 200 }));
    const client = createConcurClient('us-uat', { sleep });

    await expect(client.getJson('/v4/x')).resolves.toEqual({ ok: true });

    // Accept-Language is required: Expense v4 comments/attendees reject undici's default '*' with HTTP 400.
    expect(upstreamFetch).toHaveBeenCalledWith('https://us-uat.example.test/v4/x', expect.objectContaining({
      method: 'GET', headers: { Authorization: 'Bearer server-token', Accept: 'application/json', 'Accept-Language': 'en-US' },
    }));
    expect(logApiCall).toHaveBeenCalledTimes(1);
  });

  it('retries a transient 503 and logs both attempts', async () => {
    upstreamFetch
      .mockResolvedValueOnce(new Response('busy', { status: 503 }))
      .mockResolvedValueOnce(new Response('[]', { status: 200 }));
    const client = createConcurClient('us-uat', { sleep });

    await expect(client.getJson('/v4/x')).resolves.toEqual([]);
    expect(upstreamFetch).toHaveBeenCalledTimes(2);
    expect(logApiCall).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it('honours Retry-After on 429', async () => {
    upstreamFetch
      .mockResolvedValueOnce(new Response('slow down', { status: 429, headers: { 'Retry-After': '2' } }))
      .mockResolvedValueOnce(new Response('{}', { status: 200 }));
    await createConcurClient('us-uat', { sleep }).getJson('/v4/x');
    expect(sleep).toHaveBeenCalledWith(2000);
  });

  it('does not retry a 404', async () => {
    upstreamFetch.mockResolvedValue(new Response('not found', { status: 404 }));
    const error = await createConcurClient('us-uat', { sleep }).getJson('/v4/x').catch((e) => e);
    expect(error).toBeInstanceOf(ConcurCallError);
    expect(error).toMatchObject({ status: 404, message: 'HTTP 404' });
    expect(upstreamFetch).toHaveBeenCalledTimes(1);
  });

  it('keeps only Concur\'s message from an error body, not the raw payload', async () => {
    upstreamFetch.mockResolvedValue(new Response(JSON.stringify({
      timestamp: '2026-12-03T07:48:58.560+00:00', httpStatus: '400 - Bad Request', errorMessage: 'Accept-Language provided is invalid', path: '/x',
    }), { status: 400 }));
    await expect(createConcurClient('us-uat', { sleep }).getJson('/v4/x'))
      .rejects.toMatchObject({ status: 400, message: 'HTTP 400 — Accept-Language provided is invalid' });
  });

  it('refreshes the token once on 401', async () => {
    upstreamFetch
      .mockResolvedValueOnce(new Response('expired', { status: 401 }))
      .mockResolvedValueOnce(new Response('{}', { status: 200 }));
    await createConcurClient('us-uat', { sleep }).getJson('/v4/x');
    expect(refreshServerAccessToken).toHaveBeenCalledTimes(1);
    expect(upstreamFetch.mock.calls[1][1].headers.Authorization).toBe('Bearer refreshed-token');
  });

  it('logs and retries a transport failure', async () => {
    upstreamFetch
      .mockRejectedValueOnce(new Error('ECONNRESET'))
      .mockResolvedValueOnce(new Response('<x/>', { status: 200 }));
    await expect(createConcurClient('us-uat', { sleep }).getText('/v2/x', 'application/xml')).resolves.toBe('<x/>');
    expect(logApiCallFailure).toHaveBeenCalledWith('us-uat', expect.objectContaining({ error: 'ECONNRESET' }));
    expect(upstreamFetch.mock.calls[1][1].headers.Accept).toBe('application/xml');
  });

  it('gives up after the retry limit', async () => {
    upstreamFetch.mockImplementation(async () => new Response('down', { status: 502 }));
    await expect(createConcurClient('us-uat', { sleep }).getJson('/v4/x')).rejects.toMatchObject({ status: 502 });
    expect(upstreamFetch).toHaveBeenCalledTimes(5);
  });
});

describe('getFile', () => {
  it('refuses an imaging URL outside the selected entity', async () => {
    const client = createConcurClient('us-uat', { sleep });
    for (const url of [
      'https://evil.example/imaging/web/file/x.pdf',
      'http://us-uat.example.test/imaging/web/file/x.pdf',
      'https://us-uat.example.test/api/v4/other',
    ]) {
      await expect(client.getFile(url)).rejects.toThrow(/outside the selected Concur entity/);
    }
    expect(upstreamFetch).not.toHaveBeenCalled();
  });

  it('downloads a signed receipt without the Bearer token and logs only the endpoint', async () => {
    upstreamFetch.mockResolvedValue(new Response(new Uint8Array([37, 80, 68, 70]), {
      status: 200, headers: { 'Content-Type': 'application/pdf' },
    }));
    const file = await createConcurClient('us-uat', { sleep }).getFile('https://us-uat.example.test/imaging/web/file/abc?token=secret');
    expect(file).toMatchObject({ contentType: 'application/pdf', extension: '.pdf' });
    expect(file.body.length).toBe(4);
    expect(upstreamFetch.mock.calls[0][1].headers).not.toHaveProperty('Authorization');
    expect(logApiCall).toHaveBeenCalledWith('us-uat', expect.objectContaining({
      url: 'https://us-uat.example.test/imaging/web/file/***',
      response: expect.objectContaining({ body: '[binary application/pdf 4 bytes]' }),
    }));
  });

  it('records the download failure status', async () => {
    upstreamFetch.mockResolvedValue(new Response('denied', { status: 403 }));
    await expect(createConcurClient('us-uat', { sleep }).getFile('https://us-uat.example.test/imaging/web/file/abc'))
      .rejects.toMatchObject({ status: 403 });
  });

  it('derives the extension from the content type, falling back to the URL', () => {
    expect(fileExtension('image/jpeg', 'https://x/y')).toBe('.jpg');
    expect(fileExtension('image/tiff; charset=binary', 'https://x/y')).toBe('.tif');
    expect(fileExtension('application/octet-stream', 'https://x/y.PNG?v=1')).toBe('.png');
    expect(fileExtension('', 'https://x/y')).toBe('.bin');
  });
});
