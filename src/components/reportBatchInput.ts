/**
 * Report ID list parsing for the Report Batch input — pasted text, .txt, and
 * .csv. Files are parsed in the browser and only the normalized ID array is
 * sent, so an uploaded file is never stored server-side.
 *
 * The server re-applies the same rules (`validateReportIds` in
 * server/concurReportBatch.ts); keep both in step. This check is a
 * convenience, the server's is the guard.
 */

export const REPORT_BATCH_MAX_IDS = 500;
export const REPORT_BATCH_MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_ID_LENGTH = 64;

export interface ParsedReportIds {
  ids: string[];
  duplicates: number;
  invalid: string[];
  overCap: boolean;
}

export function isValidReportIdToken(id: string): boolean {
  // Concur v3 report IDs may contain '$'; path and query delimiters may not appear.
  return id.length <= MAX_ID_LENGTH && !/[\s\x00-\x1f\x7f/\\?#]/.test(id);
}

function normalize(tokens: string[]): ParsedReportIds {
  const ids: string[] = [];
  const seen = new Set<string>();
  const invalid: string[] = [];
  let duplicates = 0;
  for (const raw of tokens) {
    const token = raw.trim();
    if (!token) continue;
    if (!isValidReportIdToken(token)) { invalid.push(token); continue; }
    if (seen.has(token)) { duplicates += 1; continue; }
    seen.add(token);
    ids.push(token);
  }
  return { ids, duplicates, invalid, overCap: ids.length > REPORT_BATCH_MAX_IDS };
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** Pasted text and .txt files: split on newlines, commas, semicolons, tabs, and spaces. */
export function parseReportIdText(text: string): ParsedReportIds {
  return normalize(stripBom(text).split(/[\s,;]+/));
}

/** Minimal RFC 4180 row parser: quoted cells, "" escapes, CRLF. One column is all we need. */
function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') { cell += '"'; index += 1; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell === '') {
      quoted = true;
    } else if (char === ',' || char === ';' || char === '\t') {
      row.push(cell); cell = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index += 1;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else {
      cell += char;
    }
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((cells) => cells.some((value) => value.trim() !== ''));
}

const HEADER_NAMES = new Set(['reportid', 'id']);

/**
 * .csv files: a header cell named "Report ID" / "ReportID" / "report_id" /
 * "ID" selects that column; without such a header the first column is used.
 */
export function parseReportIdCsv(text: string): ParsedReportIds {
  const rows = csvRows(stripBom(text));
  if (rows.length === 0) return normalize([]);
  const header = rows[0].map((cell) => cell.trim().toLowerCase().replace(/[\s_-]+/g, ''));
  const preferred = header.findIndex((cell) => cell === 'reportid');
  const column = preferred >= 0 ? preferred : header.findIndex((cell) => HEADER_NAMES.has(cell));
  const body = column >= 0 ? rows.slice(1) : rows;
  return normalize(body.map((cells) => cells[Math.max(0, column)] ?? ''));
}

export function parseReportIdFile(name: string, text: string): ParsedReportIds {
  return /\.csv$/i.test(name) ? parseReportIdCsv(text) : parseReportIdText(text);
}
