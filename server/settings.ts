/**
 * Operator settings — the adjustable retrieval parameters, stored server-side.
 *
 * These were a disclosure inside the configuration-export toolbar, where they
 * competed with the retrieval itself: the design system files connection and
 * scope settings under "rare goal — deferred views, never main stage". They now
 * live on their own page and the export reads the saved values as defaults,
 * overriding them for a single run when the operator asks.
 *
 * Stored per entity under `data/<entityId>/settings.json`, alongside the other
 * snapshots, so the choice survives a reload and is shared by every browser
 * pointed at this local server.
 */
import type { ServerResponse } from 'node:http';
import { join } from 'node:path';
import { entityDataDirectory } from './entityDataDirectory';
import { readJsonSnapshot, writeJsonSnapshot } from './snapshotFiles';

export interface RetrievalSettings {
  /** How far back the report search looks for a sample. */
  lookbackDays: number;
  /** Cap on how many reports one run inspects. */
  maxReports: number;
  /** Cap on Concur API calls one run may spend. */
  maxRequests: number;
  /** ISO country code to narrow the report search; empty means all. */
  candidateCountry: string;
  /** Search approved reports for form evidence at all. */
  scanReports: boolean;
  /** Legacy preference kept for older clients. Item retrieval is now requested per list. */
  listItems: boolean;
}

/**
 * Defaults mirror the values the export toolbar used, so moving the controls
 * changes where they are edited, not what a run does.
 */
export const DEFAULT_RETRIEVAL_SETTINGS: RetrievalSettings = {
  lookbackDays: 500,
  maxReports: 100,
  maxRequests: 10_000,
  candidateCountry: '',
  scanReports: true,
  listItems: false,
};

function settingsPath(entityId: string): string {
  return join(entityDataDirectory(entityId), 'settings.json');
}

function bounded(value: unknown, fallback: number, min: number, max: number): number {
  const numeric = Number(value);
  return Number.isInteger(numeric) && numeric >= min && numeric <= max ? numeric : fallback;
}

/** Coerce whatever is on disk or in a request into a complete, in-range record. */
export function normalizeRetrievalSettings(value: unknown): RetrievalSettings {
  const raw = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  return {
    lookbackDays: bounded(raw.lookbackDays, DEFAULT_RETRIEVAL_SETTINGS.lookbackDays, 1, 3650),
    maxReports: bounded(raw.maxReports, DEFAULT_RETRIEVAL_SETTINGS.maxReports, 1, 5000),
    maxRequests: bounded(raw.maxRequests, DEFAULT_RETRIEVAL_SETTINGS.maxRequests, 1, 1_000_000),
    candidateCountry: typeof raw.candidateCountry === 'string'
      ? raw.candidateCountry.trim().toUpperCase().slice(0, 2)
      : DEFAULT_RETRIEVAL_SETTINGS.candidateCountry,
    scanReports: raw.scanReports !== false,
    listItems: raw.listItems === true,
  };
}

export function readRetrievalSettings(entityId: string): RetrievalSettings {
  // A corrupt file must not block retrieval: fall back to the defaults rather
  // than throwing, since these values only tune a run.
  try {
    return normalizeRetrievalSettings(readJsonSnapshot<unknown>(settingsPath(entityId)));
  } catch {
    return { ...DEFAULT_RETRIEVAL_SETTINGS };
  }
}

export function writeRetrievalSettings(entityId: string, value: unknown): RetrievalSettings {
  const settings = normalizeRetrievalSettings(value);
  writeJsonSnapshot(settingsPath(entityId), settings, true);
  return settings;
}

function sendJson(res: ServerResponse, code: number, body: unknown): void {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function readBody(req: import('node:http').IncomingMessage, limit = 16 * 1024): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) { reject(new Error('Request body is too large')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf-8') || '{}')); } catch { reject(new Error('Request body is not valid JSON')); }
    });
    req.on('error', reject);
  });
}

/** GET /api/local/settings — the saved retrieval settings for this entity. */
export function handleGetSettings(res: ServerResponse, entityId: string): void {
  try {
    sendJson(res, 200, { retrieval: readRetrievalSettings(entityId) });
  } catch (error) {
    sendJson(res, 500, { error: error instanceof Error ? error.message : 'Could not read settings' });
  }
}

/** POST /api/local/settings — replace the saved retrieval settings. */
export async function handleSaveSettings(req: import('node:http').IncomingMessage, res: ServerResponse, entityId: string): Promise<void> {
  try {
    const body = await readBody(req) as Record<string, unknown>;
    const saved = writeRetrievalSettings(entityId, body.retrieval ?? body);
    sendJson(res, 200, { retrieval: saved });
  } catch (error) {
    sendJson(res, 400, { error: error instanceof Error ? error.message : 'Could not save settings' });
  }
}
