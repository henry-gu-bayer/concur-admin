import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiLogsView, formatLogDateTime, formatResponsePayload, formatRequestParams, formatRequestPayload, formatUnixTimeUtc } from './ApiLogsView';

const { getLogFiles, getLogEntries } = vi.hoisted(() => ({
  getLogFiles: vi.fn(),
  getLogEntries: vi.fn(),
}));

vi.mock('../api/apiLogsApi', () => ({ getLogFiles, getLogEntries }));

describe('ApiLogsView', () => {
  afterEach(cleanup);

  beforeEach(() => {
    getLogFiles.mockResolvedValue([{ name: 'api.log', size: 128, modifiedAt: '2026-08-05T10:00:00.000Z' }]);
    getLogEntries.mockResolvedValue([
      {
        requestDateTime: '2026-08-05T10:00:00.000Z',
        method: 'POST',
        url: 'https://api.concursolutions.com/expense/v4/expensegroups?countryCode=CN&subdivisionCode=CN-SH',
        requestParams: '{"includeInactive":false,"limit":100}',
        level: 'info',
        responseStatus: 200,
        responseTimeMs: 184,
        correlationId: 'corr-1',
        responseBody: '{"Items":[{"Name":"Bayer Corporate"}]}',
      },
    ]);
  });

  it('filters compact rows and shows the selected response payload beside them', async () => {
    const user = userEvent.setup();
    render(<ApiLogsView />);

    await waitFor(() => expect(screen.getByRole('button', { name: /expensegroups/i })).toBeInTheDocument());
    expect(getLogFiles).toHaveBeenCalledWith('concur');
    expect(getLogEntries).toHaveBeenCalledWith('api.log', 'concur');
    expect(screen.getByText('184ms')).toBeInTheDocument();
    expect(screen.getAllByText('info')).toHaveLength(2);
    expect(screen.getByLabelText('Select log source')).toHaveValue('concur');
    expect(screen.getByLabelText('Filter by level')).toHaveValue('all');
    expect(screen.getByLabelText('Filter by status')).toHaveValue('all');
    expect(screen.getByLabelText('Select log file')).toHaveValue('api.log');

    expect(screen.getByLabelText('Selected API log response').tagName).toBe('ASIDE');
    expect(screen.getByRole('button', { name: /request parameters/i })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/"countryCode": "CN"/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /request payload/i })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/"includeInactive": false/)).toBeInTheDocument();
    expect(screen.getByText(/"Bayer Corporate"/)).toBeInTheDocument();

    await user.type(screen.getByRole('textbox', { name: 'Filter API logs' }), 'not-found');
    expect(screen.queryByRole('button', { name: /expensegroups/i })).not.toBeInTheDocument();
  });

  it('shows refresh-token expiry in UTC and decoded JWT claims for token exchanges', async () => {
    getLogEntries.mockResolvedValueOnce([
      {
        requestDateTime: '2026-08-05T10:00:00.000Z', method: 'POST', url: 'https://us.api.concursolutions.com/oauth2/v0/token',
        level: 'info', responseStatus: 200, responseTimeMs: 90,
        responseBody: { access_token: 'eyJh…***(900)', refresh_expires_in: 1767225600, geolocation: 'https://us.api.concursolutions.com' },
        tokenClaims: { access_token: { header: { alg: 'RS256' }, payload: { sub: 'user-1', exp: 1754391600 } } },
      },
    ]);
    render(<ApiLogsView />);

    expect(await screen.findByRole('button', { name: /token expiry \(utc\)/i })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('2026-01-01 00:00:00 UTC')).toBeInTheDocument();
    expect(screen.getByText('2025-08-05 11:00:00 UTC')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /decoded jwt tokens/i })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/"sub": "user-1"/)).toBeInTheDocument();
    expect(screen.getByText(/"geolocation": "https:\/\/us\.api\.concursolutions\.com"/)).toBeInTheDocument();
  });

  it('formats UNIX seconds and milliseconds as UTC', () => {
    expect(formatUnixTimeUtc(1767225600)).toBe('2026-01-01 00:00:00 UTC');
    expect(formatUnixTimeUtc(1767225600000)).toBe('2026-01-01 00:00:00 UTC');
    expect(formatUnixTimeUtc('nope')).toBeNull();
  });

  it('switches to the AI (MGA) log source', async () => {
    const user = userEvent.setup();
    render(<ApiLogsView />);
    await waitFor(() => expect(screen.getByRole('button', { name: /expensegroups/i })).toBeInTheDocument());

    getLogFiles.mockClear();
    getLogEntries.mockClear();
    getLogFiles.mockResolvedValue([{ name: 'api.log', size: 64, modifiedAt: '2026-08-05T10:00:00.000Z' }]);
    getLogEntries.mockResolvedValue([
      {
        requestDateTime: '2026-08-05T10:00:00.000Z',
        method: 'POST',
        url: 'https://chat.example.test/api/v2/chat/completions',
        requestParams: '2 message(s), 100 chars, 3 image(s)',
        level: 'info',
        responseStatus: 200,
        responseTimeMs: 92000,
        responseBody: '[receipt-extract] response 12 chars',
      },
    ]);

    await user.selectOptions(screen.getByLabelText('Select log source'), 'ai');
    await waitFor(() => expect(getLogFiles).toHaveBeenCalledWith('ai'));
    expect(getLogEntries).toHaveBeenCalledWith('api.log', 'ai');
    expect(await screen.findByRole('button', { name: /chat\/completions/i })).toBeInTheDocument();
    expect(screen.getByText(/logs\/ai/)).toBeInTheDocument();
    expect(screen.getByText(/3 image\(s\)/)).toBeInTheDocument();
  });

  it('filters log rows by their persisted severity', async () => {
    getLogEntries.mockResolvedValueOnce([
      {
        requestDateTime: '2026-08-05T10:00:00.000Z', method: 'GET', url: 'https://api.concursolutions.com/lists',
        level: 'info', responseStatus: 200, responseTimeMs: 10,
      },
      {
        requestDateTime: '2026-08-05T10:01:00.000Z', method: 'GET', url: 'https://api.concursolutions.com/unavailable',
        level: 'error', responseStatus: 503, responseTimeMs: 10,
      },
    ]);
    const user = userEvent.setup();
    render(<ApiLogsView />);

    await screen.findByRole('button', { name: /unavailable/i });
    await user.selectOptions(screen.getByLabelText('Filter by level'), 'error');

    expect(screen.getByRole('button', { name: /unavailable/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /\/lists/i })).not.toBeInTheDocument();
  });

  it('formats XML response payloads for readable inspection', () => {
    expect(formatResponsePayload('<root><item>value</item></root>')).toContain('\n');
  });

  it('formats request query parameters and request payloads for readable inspection', () => {
    expect(formatRequestParams('https://api.example.test/path?countryCode=CN&limit=100')).toContain('"countryCode": "CN"');
    expect(formatRequestPayload('{"filter":{"active":true}}')).toContain('"active": true');
    expect(formatRequestPayload('countryCode=CN&client_secret=***')).toContain('"countryCode": "CN"');
  });

  it('masks sensitive request query parameters', () => {
    const formatted = formatRequestParams(
      'https://api.example.test/path?countryCode=CN&access_token=visible-token&client_secret=visible-secret'
    );

    expect(formatted).toContain('"countryCode": "CN"');
    expect(formatted).toContain('"access_token": "***"');
    expect(formatted).toContain('"client_secret": "***"');
    expect(formatted).not.toContain('visible-token');
    expect(formatted).not.toContain('visible-secret');
  });

  it('formats log timestamps as MM-DD HH:MM:SS', () => {
    expect(formatLogDateTime('2026-08-05T10:00:00.000Z')).toMatch(/^\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  });

  it('uses a side-by-side payload inspector on wide screens', async () => {
    render(<ApiLogsView />);

    await waitFor(() => expect(screen.getByLabelText('Selected API log response').tagName).toBe('ASIDE'));
    expect(screen.getByRole('separator', { name: 'Resize log panes' })).toBeInTheDocument();
  });

  it('keeps the log list scroll separate from request/response details', async () => {
    render(<ApiLogsView />);

    const listScroller = await screen.findByLabelText('API log entries list');
    const detailScroller = await screen.findByLabelText('API log request and response details');

    expect(listScroller).toHaveClass('overflow-auto');
    expect(detailScroller).toHaveClass('overflow-auto');
    expect(listScroller).not.toBe(detailScroller);
  });

  it('allows every payload section to scroll long unbroken values horizontally', async () => {
    render(<ApiLogsView />);

    const details = await screen.findByLabelText('API log request and response details');
    const payloads = details.querySelectorAll('pre');

    expect(payloads).toHaveLength(3);
    for (const payload of payloads) expect(payload).toHaveClass('overflow-x-auto', 'whitespace-pre');
  });
});
