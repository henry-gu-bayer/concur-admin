import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { maskStoredLogValue } from './logger';

const LOG_FILE_NAME = /^api(?:\.([1-9]\d*))?\.log$/;
const MAX_ENTRIES = 1000;

/** Synthetic log entity used by mgaClient (`logApiCall('ai', …)`). */
export const AI_LOG_ENTITY_ID = 'ai';

export type ApiLogSource = 'concur' | 'ai';

export function parseApiLogSource(raw: string | null | undefined): ApiLogSource {
  return raw?.trim().toLowerCase() === 'ai' ? 'ai' : 'concur';
}

export function resolveApiLogDirectory(entityId: string, source: ApiLogSource = 'concur', rootDirectory = process.env.LOG_DIR ?? 'logs'): string {
  return join(rootDirectory, source === 'ai' ? AI_LOG_ENTITY_ID : entityId);
}

export interface ApiLogFile {
  name: string;
  size: number;
  modifiedAt: string;
}

export interface ApiLogEntry {
  level?: 'info' | 'warn' | 'error';
  requestDateTime?: string;
  method?: string;
  url?: string;
  responseStatus?: number;
  responseTimeMs?: number;
  correlationId?: string | null;
  responseBody?: unknown;
  [key: string]: unknown;
}

function isLogFile(name: string): boolean {
  return LOG_FILE_NAME.test(name);
}

function logFileRank(name: string): number {
  const match = LOG_FILE_NAME.exec(name);
  return match?.[1] ? Number(match[1]) : 0;
}

/** Preserve readable level filters for JSONL records written before severity was added. */
function entryLevel(entry: ApiLogEntry): ApiLogEntry['level'] {
  if (entry.level === 'info' || entry.level === 'warn' || entry.level === 'error') return entry.level;
  if (typeof entry.responseStatus !== 'number') return undefined;
  if (entry.responseStatus === 0 || entry.responseStatus >= 500) return 'error';
  if (entry.responseStatus >= 400) return 'warn';
  return 'info';
}

export function listLogFiles(logDirectory: string): ApiLogFile[] {
  if (!existsSync(logDirectory)) return [];

  return readdirSync(logDirectory)
    .filter(isLogFile)
    .map((name) => {
      const stat = statSync(join(logDirectory, name));
      return { name, size: stat.size, modifiedAt: stat.mtime.toISOString() };
    })
    .sort((a, b) => logFileRank(a.name) - logFileRank(b.name));
}

export function readLogEntries(logDirectory: string, name: string, limit = MAX_ENTRIES): ApiLogEntry[] {
  if (!isLogFile(name)) return [];
  const filePath = join(logDirectory, name);
  if (!existsSync(filePath)) return [];

  const entries: ApiLogEntry[] = [];
  for (const line of readFileSync(filePath, 'utf-8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line) as ApiLogEntry;
      entries.push({
        ...entry,
        level: entryLevel(entry),
        requestParams: maskStoredLogValue(entry.requestParams),
        responseBody: maskStoredLogValue(entry.responseBody),
      });
    } catch {
      // Ignore incomplete or malformed JSONL records.
    }
  }

  return entries
    .sort((a, b) => String(b.requestDateTime ?? '').localeCompare(String(a.requestDateTime ?? '')))
    .slice(0, limit);
}

type Response = {
  writeHead: (code: number, headers: Record<string, string>) => void;
  end: (body?: string) => void;
};

export function handleListApiLogs(res: Response, entityId: string, source: ApiLogSource = 'concur'): void {
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify({ source, files: listLogFiles(resolveApiLogDirectory(entityId, source)) }));
}

export function handleGetApiLogEntries(res: Response, entityId: string, name: string, source: ApiLogSource = 'concur'): void {
  if (!isLogFile(name)) {
    res.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ error: 'Invalid log filename.' }));
    return;
  }
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify({ source, entries: readLogEntries(resolveApiLogDirectory(entityId, source), name) }));
}
