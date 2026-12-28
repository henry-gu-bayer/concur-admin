import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logApiCall, logApiCallFailure, logAppStartup, logClientInfo, logTokenExchange, logTokenExchangeFailure } from './logger';

const directories: string[] = [];

function logDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'concur-logger-'));
  directories.push(directory);
  return directory;
}

function readEntries(directory: string, entityId: string): Record<string, unknown>[] {
  return readFileSync(join(directory, entityId, 'api.log'), 'utf-8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

beforeEach(() => {
  vi.stubEnv('LOG_LEVEL', 'info');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe('operator and client logging', () => {
  it('writes startup operator info to app.log and the terminal', () => {
    const directory = logDirectory();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    logAppStartup({
      username: 'alice',
      userDomain: 'CORP',
      hostname: 'LAPTOP-1',
      platform: 'win32',
      release: '10.0.26200',
      arch: 'x64',
    }, directory);

    const [entry] = readFileSync(join(directory, 'app.log'), 'utf-8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(entry).toMatchObject({
      kind: 'startup',
      level: 'info',
      operator: {
        username: 'alice',
        userDomain: 'CORP',
        hostname: 'LAPTOP-1',
        platform: 'win32',
        release: '10.0.26200',
        arch: 'x64',
      },
    });
    expect(entry.requestDateTime).toEqual(expect.any(String));
    expect(log).toHaveBeenCalledWith(expect.stringMatching(
      /^\[app\] \d{2}:\d{2}:\d{2} INFO startup user=alice domain=CORP host=LAPTOP-1 platform=win32 10\.0\.26200 x64$/,
    ));
  });

  it('writes browser client info to the entity api.log once requested', () => {
    const directory = logDirectory();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    logClientInfo('us-uat', {
      userAgent: 'Mozilla/5.0',
      language: 'en-US',
      languages: 'en-US,en',
      platform: 'Win32',
      uaData: null,
    }, directory);

    const [entry] = readEntries(directory, 'us-uat');
    expect(entry).toMatchObject({
      entityId: 'us-uat',
      kind: 'client',
      level: 'info',
      client: {
        userAgent: 'Mozilla/5.0',
        language: 'en-US',
        languages: 'en-US,en',
        platform: 'Win32',
        uaData: null,
      },
    });
    expect(log).toHaveBeenCalledWith(expect.stringMatching(
      /^\[us-uat\] \d{2}:\d{2}:\d{2} INFO client platform=Win32 lang=en-US ua=Mozilla\/5\.0$/,
    ));
  });
});

describe('token exchange JWT decoding', () => {
  const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const jwt = (payload: unknown) => `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64(payload)}.c2lnbmF0dXJlLXNlY3JldA`;

  it('stores decoded token claims, keeps tokens masked, and leaves geolocation readable', () => {
    const directory = logDirectory();
    const accessToken = jwt({ sub: 'user-1', exp: 1767225600 });
    const idToken = jwt({ sub: 'user-1', aud: 'client' });

    logTokenExchange('us-uat', 'https://us.example.test/oauth2/v0/token', {
      requestHeaders: {},
      requestBody: 'grant_type=refresh_token',
      response: {
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          access_token: accessToken, id_token: idToken, refresh_token: 'refresh-secret-value',
          refresh_expires_in: 1767225600, geolocation: 'https://us.api.concursolutions.com',
        }),
      },
      responseTimeMs: 5,
    }, directory);

    const [entry] = readEntries(directory, 'us-uat');
    const raw = readFileSync(join(directory, 'us-uat', 'api.log'), 'utf-8');
    expect(entry.tokenClaims).toEqual({
      access_token: { header: { alg: 'RS256', typ: 'JWT' }, payload: { sub: 'user-1', exp: 1767225600 } },
      id_token: { header: { alg: 'RS256', typ: 'JWT' }, payload: { sub: 'user-1', aud: 'client' } },
    });
    expect(entry.responseBody).toMatchObject({ geolocation: 'https://us.api.concursolutions.com', refresh_expires_in: 1767225600 });
    expect(raw).not.toContain(accessToken);
    expect(raw).not.toContain(idToken);
    expect(raw).not.toContain('refresh-secret-value');
    expect(raw).not.toContain('c2lnbmF0dXJlLXNlY3JldA');
  });
});

describe('failure logging', () => {
  it('persists a failed token exchange with status 0 and masked credentials', () => {
    const directory = logDirectory();

    logTokenExchangeFailure('us-uat', 'https://us.example.test/oauth2/v0/token', {
      requestHeaders: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Bearer should-be-masked' },
      requestBody: 'client_id=us-client&client_secret=us-secret&grant_type=refresh_token&refresh_token=us-refresh',
      error: 'connect ETIMEDOUT 10.0.0.1:443',
      responseTimeMs: 1200,
    }, directory);

    const [entry] = readEntries(directory, 'us-uat');
    expect(entry).toMatchObject({
      entityId: 'us-uat',
      kind: 'auth',
      level: 'error',
      method: 'POST',
      url: 'https://us.example.test/oauth2/v0/token',
      responseStatus: 0,
      correlationId: null,
      responseTimeMs: 1200,
      responseBody: { error: 'connect ETIMEDOUT 10.0.0.1:443' },
    });
    expect(entry.requestParams).toContain('client_id=***');
    expect(entry.requestParams).toContain('grant_type=refresh_token');
    expect(entry.requestParams).not.toContain('us-secret');
    expect(entry.requestParams).not.toContain('us-refresh');
    expect((entry.requestHeaders as Record<string, unknown>).Authorization).toBe('***');
  });

  it('persists a failed proxied API call with status 0 and the transport error', () => {
    const directory = logDirectory();

    logApiCallFailure('us-uat', {
      method: 'GET',
      url: 'https://us.example.test/profile/spend/v4.1/Users/x',
      requestHeaders: { Authorization: 'Bearer should-be-masked' },
      requestBody: '',
      error: 'socket hang up',
      responseTimeMs: 300,
    }, directory);

    const [entry] = readEntries(directory, 'us-uat');
    expect(entry).toMatchObject({
      entityId: 'us-uat',
      kind: 'api',
      level: 'error',
      method: 'GET',
      url: 'https://us.example.test/profile/spend/v4.1/Users/x',
      responseStatus: 0,
      correlationId: null,
      responseTimeMs: 300,
      responseBody: { error: 'socket hang up' },
    });
    expect((entry.requestHeaders as Record<string, unknown>).Authorization).toBe('***');
  });

  it('masks sensitive URL query parameters before persisting an API call', () => {
    const directory = logDirectory();

    logApiCall('us-uat', {
      method: 'GET',
      url: 'https://us.example.test/api?countryCode=CN&access_token=visible-token&client_secret=visible-secret',
      requestHeaders: {},
      requestBody: '',
      response: { status: 200, headers: {}, body: '{}' },
      responseTimeMs: 12,
    }, directory);

    const [entry] = readEntries(directory, 'us-uat');
    expect(entry.url).toContain('countryCode=CN');
    expect(entry.url).toContain('access_token=***');
    expect(entry.url).toContain('client_secret=***');
    expect(entry.url).not.toContain('visible-token');
    expect(entry.url).not.toContain('visible-secret');
  });

  it('deeply masks JSON request and response bodies for proxied API calls', () => {
    const directory = logDirectory();

    logApiCall('us-uat', {
      method: 'POST',
      url: 'https://us.example.test/profile/search',
      requestHeaders: { 'Content-Type': 'application/json', Authorization: 'Bearer header-secret' },
      requestBody: JSON.stringify({ filter: 'active eq true', nested: { access_token: 'request-secret-token' } }),
      response: {
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ Resources: [{ id: 'one', refresh_token: 'response-secret-token' }] }),
      },
      responseTimeMs: 20,
    }, directory);

    const [entry] = readEntries(directory, 'us-uat');
    expect(entry.requestParams).toMatchObject({ filter: 'active eq true', nested: { access_token: expect.stringContaining('***') } });
    expect(entry.responseBody).toMatchObject({ Resources: [{ id: 'one', refresh_token: expect.stringContaining('***') }] });
    expect(JSON.stringify(entry)).not.toContain('request-secret-token');
    expect(JSON.stringify(entry)).not.toContain('response-secret-token');
  });

  it('masks the MGA access token header like any other bearer credential', () => {
    const directory = logDirectory();

    logApiCall('us-uat', {
      method: 'POST',
      url: 'https://chat.example.test/api/v2/chat/completions',
      requestHeaders: {
        'Content-Type': 'application/json',
        'x-baychatgpt-accesstoken': 'mga-access-token-value',
        Accept: 'application/json',
      },
      requestBody: JSON.stringify({ model: 'qwen3.8-flash', messages: [{ role: 'user', content: 'hi' }] }),
      response: { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'qwen3.8-flash' }) },
      responseTimeMs: 900,
    }, directory);

    const [entry] = readEntries(directory, 'us-uat');
    expect(JSON.stringify(entry)).not.toContain('mga-access-token-value');
    expect(entry.requestHeaders).toMatchObject({ 'x-baychatgpt-accesstoken': '***' });
    // Other headers stay readable: only the credential is masked.
    expect(Object.values(entry.requestHeaders)).toContain('application/json');
  });

  it('masks signed receipt URLs returned by Image v1', () => {
    const directory = logDirectory();
    const signedUrl = 'https://www-us.example.test/imaging/web/file/secret-path?id=secret';

    logApiCall('us-uat', {
      method: 'GET',
      url: 'https://us.example.test/api/image/v1.0/expenseentry/entry-1',
      requestHeaders: {},
      requestBody: '',
      response: { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ Id: 'entry-1', Url: signedUrl }) },
      responseTimeMs: 12,
    }, directory);

    const [entry] = readEntries(directory, 'us-uat');
    expect(JSON.stringify(entry)).not.toContain('secret-path');
    expect(entry.responseBody).toMatchObject({ Id: 'entry-1', Url: expect.stringContaining('***') });
  });
});

describe('terminal output', () => {
  it('prefixes API call lines with the entity name instead of concur:api', () => {
    vi.stubEnv('LOG_LEVEL', 'info');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const directory = logDirectory();

    logApiCall('us-uat', {
      method: 'GET',
      url: 'https://us.example.test/profile',
      requestHeaders: {},
      requestBody: '',
      response: { status: 200, headers: { 'concur-correlationid': 'abc' }, body: '{}' },
      responseTimeMs: 12,
    }, directory);

    expect(log).toHaveBeenCalledWith(expect.stringMatching(/^\[us-uat\] \d{2}:\d{2}:\d{2} INFO GET https:\/\/us\.example\.test\/profile → 200 12ms$/));
    expect(log.mock.calls.flat().join('\n')).not.toMatch(/\[concur:(auth|api)\]/);
    // The correlation id stays in the JSONL entry for support escalation, but is
    // no longer echoed to the terminal.
    expect(log.mock.calls.flat().join('\n')).not.toContain('corr=');
  });

  it('prefixes token-exchange lines with the entity name instead of concur:auth', () => {
    vi.stubEnv('LOG_LEVEL', 'info');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const directory = logDirectory();

    logTokenExchange('us-production', 'https://us.example.test/oauth2/v0/token', {
      requestHeaders: { 'Content-Type': 'application/x-www-form-urlencoded' },
      requestBody: 'grant_type=refresh_token',
      response: { status: 200, headers: { 'content-type': 'application/json' }, body: '{"token_type":"Bearer"}' },
      responseTimeMs: 80,
    }, directory);

    expect(log).toHaveBeenCalledWith(expect.stringMatching(/^\[us-production\] \d{2}:\d{2}:\d{2} INFO POST https:\/\/us\.example\.test\/oauth2\/v0\/token → 200 80ms$/));
    expect(log.mock.calls.flat().join('\n')).not.toMatch(/\[concur:(auth|api)\]/);
  });

  it('uses terminal severity methods and suppresses entries below the configured level', () => {
    vi.stubEnv('LOG_LEVEL', 'warn');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    logApiCall('eu-production', {
      method: 'GET',
      url: 'https://eu.example.test/profile',
      requestHeaders: {},
      requestBody: '',
      response: { status: 200, headers: {}, body: '{}' },
      responseTimeMs: 9,
    }, logDirectory());

    logApiCall('eu-production', {
      method: 'GET', url: 'https://eu.example.test/profile', requestHeaders: {}, requestBody: '',
      response: { status: 404, headers: {}, body: '{}' }, responseTimeMs: 9,
    }, logDirectory());
    logApiCall('eu-production', {
      method: 'GET', url: 'https://eu.example.test/profile', requestHeaders: {}, requestBody: '',
      response: { status: 503, headers: {}, body: '{}' }, responseTimeMs: 9,
    }, logDirectory());

    expect(log).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^\[eu-production\] \d{2}:\d{2}:\d{2} WARN GET /));
    expect(error).toHaveBeenCalledWith(expect.stringMatching(/^\[eu-production\] \d{2}:\d{2}:\d{2} ERROR GET /));
  });

  it('colours only warnings and errors, and only for a real terminal', () => {
    vi.stubEnv('LOG_LEVEL', 'info');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const directory = logDirectory();
    const call = (status: number) => logApiCall('us-uat', {
      method: 'GET', url: 'https://us.example.test/profile', requestHeaders: {}, requestBody: '',
      response: { status, headers: {}, body: '{}' }, responseTimeMs: 5,
    }, directory);

    vi.stubEnv('FORCE_COLOR', '1');
    call(200); call(404); call(503);
    // INFO stays plain so the common case does not look like an alert.
    expect(log.mock.calls[0][0]).not.toMatch(/\u001b\[/);
    expect(warn.mock.calls[0][0]).toMatch(/^\u001b\[93m/);
    expect(error.mock.calls[0][0]).toMatch(/^\u001b\[91m/);
    // Every coloured line is reset, so the colour cannot bleed into the next one.
    expect(warn.mock.calls[0][0].endsWith('\u001b[0m')).toBe(true);
    expect(error.mock.calls[0][0].endsWith('\u001b[0m')).toBe(true);

    log.mockClear(); warn.mockClear(); error.mockClear();
    vi.stubEnv('FORCE_COLOR', '');
    vi.stubEnv('NO_COLOR', '1');
    call(200); call(404); call(503);
    // Captured or opted-out output stays plain, so logs and assertions read cleanly.
    for (const spy of [log, warn, error]) expect(spy.mock.calls[0][0]).not.toMatch(/\u001b\[/);
  });

  it('keeps file and terminal output disabled when LOG_LEVEL is silent', () => {
    vi.stubEnv('LOG_LEVEL', 'silent');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const directory = logDirectory();

    logApiCall('us-uat', {
      method: 'GET', url: 'https://us.example.test/profile', requestHeaders: {}, requestBody: '',
      response: { status: 200, headers: {}, body: '{}' }, responseTimeMs: 1,
    }, directory);

    expect(log).not.toHaveBeenCalled();
    expect(existsSync(join(directory, 'us-uat', 'api.log'))).toBe(false);
  });

  it('dumps masked full entries to the terminal only at debug level', () => {
    vi.stubEnv('LOG_LEVEL', 'debug');
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});

    logApiCall('us-uat', {
      method: 'GET', url: 'https://us.example.test/profile', requestHeaders: {}, requestBody: '',
      response: { status: 200, headers: {}, body: '{"access_token":"masked-token"}' }, responseTimeMs: 1,
    }, logDirectory());

    expect(debug).toHaveBeenCalledWith(expect.stringContaining('"level": "info"'));
    expect(debug.mock.calls.flat().join('\n')).not.toContain('masked-token');
  });
});

describe('level filtering', () => {
  it('persists only entries at or above the configured threshold', () => {
    vi.stubEnv('LOG_LEVEL', 'warn');
    const directory = logDirectory();
    const call = (status: number) => logApiCall('us-uat', {
      method: 'GET', url: `https://us.example.test/status/${status}`, requestHeaders: {}, requestBody: '',
      response: { status, headers: {}, body: '{}' }, responseTimeMs: 1,
    }, directory);

    call(200);
    call(404);
    call(503);

    expect(readEntries(directory, 'us-uat').map((entry) => entry.level)).toEqual(['warn', 'error']);
  });

  it('keeps only server and transport failures at error level', () => {
    vi.stubEnv('LOG_LEVEL', 'error');
    const directory = logDirectory();
    logApiCall('us-uat', {
      method: 'GET', url: 'https://us.example.test/not-found', requestHeaders: {}, requestBody: '',
      response: { status: 404, headers: {}, body: '{}' }, responseTimeMs: 1,
    }, directory);
    logApiCallFailure('us-uat', {
      method: 'GET', url: 'https://us.example.test/unreachable', requestHeaders: {}, requestBody: '', error: 'timeout', responseTimeMs: 1,
    }, directory);

    expect(readEntries(directory, 'us-uat')).toHaveLength(1);
    expect(readEntries(directory, 'us-uat')[0]).toMatchObject({ level: 'error', responseStatus: 0 });
  });
});
