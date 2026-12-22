import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { handleListApiLogs, listLogFiles, parseApiLogSource, readLogEntries, resolveApiLogDirectory } from './apiLogs';
import { logApiCall } from './logger';

const directories: string[] = [];

function logDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'concur-api-logs-'));
  directories.push(directory);
  return directory;
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe('API log files', () => {
  it('lists only rolling API log files newest first', () => {
    const directory = logDirectory();
    writeFileSync(join(directory, 'api.log'), '{}\n');
    writeFileSync(join(directory, 'api.1.log'), '{}\n');
    writeFileSync(join(directory, 'notes.log'), '{}\n');

    expect(listLogFiles(directory).map((file) => file.name)).toEqual(['api.log', 'api.1.log']);
  });

  it('rejects invalid filenames and returns valid entries newest first', () => {
    const directory = logDirectory();
    writeFileSync(
      join(directory, 'api.log'),
      [
        JSON.stringify({ requestDateTime: '2026-08-05T09:00:00.000Z', url: '/old' }),
        'not json',
        JSON.stringify({ requestDateTime: '2026-08-05T10:00:00.000Z', url: '/new' }),
      ].join('\n')
    );

    expect(readLogEntries(directory, '../api.log')).toEqual([]);
    expect(readLogEntries(directory, 'api.log').map((entry) => entry.url)).toEqual(['/new', '/old']);
  });

  it('keeps writes and listings scoped to an entity log directory', () => {
    const directory = logDirectory();
    logApiCall('us-uat', {
      method: 'GET',
      url: 'https://us.example.test/list/v4/lists',
      requestHeaders: {},
      requestBody: '',
      response: { status: 200, headers: {}, body: '{}' },
      responseTimeMs: 12,
    }, directory);

    const entityDirectory = join(directory, 'us-uat');
    expect(existsSync(join(entityDirectory, 'api.log'))).toBe(true);
    expect(listLogFiles(entityDirectory).map((file) => file.name)).toEqual(['api.log']);
    expect(readLogEntries(entityDirectory, 'api.log')[0]).toMatchObject({ entityId: 'us-uat' });
    expect(readFileSync(join(entityDirectory, 'api.log'), 'utf-8')).not.toContain('Authorization');
  });

  it('masks sensitive values again when reading legacy log entries', () => {
    const directory = logDirectory();
    writeFileSync(join(directory, 'api.log'), JSON.stringify({
      requestDateTime: '2026-08-05T10:00:00.000Z',
      requestParams: JSON.stringify({ access_token: 'legacy-request-secret' }),
      responseBody: JSON.stringify({ nested: { client_secret: 'legacy-response-secret' } }),
    }));

    const [entry] = readLogEntries(directory, 'api.log');
    expect(entry.requestParams).toMatchObject({ access_token: expect.stringContaining('***') });
    expect(entry.responseBody).toMatchObject({ nested: { client_secret: expect.stringContaining('***') } });
    expect(JSON.stringify(entry)).not.toContain('legacy-request-secret');
    expect(JSON.stringify(entry)).not.toContain('legacy-response-secret');
  });

  it('infers a level for legacy records without rewriting their stored JSONL', () => {
    const directory = logDirectory();
    writeFileSync(join(directory, 'api.log'), JSON.stringify({
      requestDateTime: '2026-08-05T10:00:00.000Z',
      responseStatus: 404,
    }));

    expect(readLogEntries(directory, 'api.log')[0]).toMatchObject({ level: 'warn', responseStatus: 404 });
  });

  it('resolves the AI log directory independently of the active Concur entity', () => {
    expect(parseApiLogSource('ai')).toBe('ai');
    expect(parseApiLogSource('Concur')).toBe('concur');
    expect(resolveApiLogDirectory('us-production', 'ai', '/tmp/logs')).toBe(join('/tmp/logs', 'ai'));
    expect(resolveApiLogDirectory('us-production', 'concur', '/tmp/logs')).toBe(join('/tmp/logs', 'us-production'));
  });

  it('lists AI logs from logs/ai when source=ai', () => {
    const root = logDirectory();
    const previousLogDir = process.env.LOG_DIR;
    process.env.LOG_DIR = root;
    mkdirSync(join(root, 'us-uat'), { recursive: true });
    mkdirSync(join(root, 'ai'), { recursive: true });
    writeFileSync(join(root, 'us-uat', 'api.log'), `${JSON.stringify({ requestDateTime: '2026-08-05T09:00:00.000Z', url: '/concur' })}\n`);
    writeFileSync(join(root, 'ai', 'api.log'), `${JSON.stringify({
      requestDateTime: '2026-08-05T10:00:00.000Z',
      url: 'https://chat.example.test/api/v2/chat/completions',
      requestParams: '2 message(s), 100 chars, 3 image(s)',
      responseBody: '[receipt-extract] response 12 chars',
      responseStatus: 200,
    })}\n`);

    try {
      const chunks: string[] = [];
      handleListApiLogs({
        writeHead() { /* no-op */ },
        end(body) { if (body) chunks.push(body); },
      }, 'us-uat', 'ai');

      expect(JSON.parse(chunks.join(''))).toMatchObject({
        source: 'ai',
        files: [{ name: 'api.log' }],
      });
      expect(readLogEntries(resolveApiLogDirectory('us-uat', 'ai', root), 'api.log')[0]).toMatchObject({
        url: 'https://chat.example.test/api/v2/chat/completions',
        requestParams: '2 message(s), 100 chars, 3 image(s)',
      });
    } finally {
      if (previousLogDir === undefined) delete process.env.LOG_DIR;
      else process.env.LOG_DIR = previousLogDir;
    }
  });
});
