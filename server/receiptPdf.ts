/**
 * Receipt PDF → page images, without a PDF dependency.
 *
 * Concur receipt PDFs (verified across the exported UAT/production data) wrap
 * one scanned image per page: every file is `/Subtype /Image` + `/DCTDecode`
 * with no text layer and no fonts. That means the page image is a plain JPEG
 * embedded in a stream, and scanning for JPEG markers recovers it exactly —
 * no rasterisation, no browser, no native module.
 *
 * If a PDF carries no JPEG (a text-only PDF, e.g. a generated invoice), this
 * returns `{ kind: 'text', text }` from the FlateDecode content streams instead,
 * so the caller can still ask the text model about it.
 *
 * Limits protect the AI path: a receipt with 26 pages (observed) would cost
 * minutes and a lot of tokens, so only a bounded number of pages is returned.
 */
import { inflateSync } from 'node:zlib';

export const MAX_PAGES = 8;

export type ReceiptPdfResult =
  | { kind: 'images'; pages: Array<{ index: number; contentType: 'image/jpeg'; bytes: Buffer }>; totalPages: number }
  | { kind: 'text'; text: string; totalPages: number }
  | { kind: 'unsupported'; reason: string };

const JPEG_START = 0xff;
const SOI = [0xff, 0xd8, 0xff];
const EOI = [0xff, 0xd9];

function isAt(buffer: Buffer, index: number, marker: number[]): boolean {
  for (let i = 0; i < marker.length; i += 1) if (buffer[index + i] !== marker[i]) return false;
  return true;
}

/** Every JPEG stream in the file, in document order. */
function scanJpegs(buffer: Buffer): Buffer[] {
  const images: Buffer[] = [];
  let index = 0;
  while (index < buffer.length - 2) {
    if (isAt(buffer, index, SOI)) {
      let end = -1;
      for (let cursor = index + 2; cursor < buffer.length - 1; cursor += 1) {
        if (isAt(buffer, cursor, EOI)) { end = cursor + 2; break; }
      }
      if (end > 0) {
        images.push(buffer.subarray(index, end));
        index = end;
        continue;
      }
    }
    index += 1;
  }
  return images;
}

function countPages(buffer: Buffer): number {
  // /Type /Page (not /Pages) — spacing varies between producers.
  const latin = buffer.toString('latin1');
  return Math.max(1, (latin.match(/\/Type\s*\/Page(?![s\w])/g) ?? []).length);
}

/**
 * Pull the text of a PDF whose streams are FlateDecode-compressed: inflate each
 * stream and keep the text-showing operators (Tj / TJ). Best effort — this path
 * exists so a text PDF is not silently dropped.
 */
function extractFlateText(buffer: Buffer): string {
  const latin = buffer.toString('latin1');
  const parts: string[] = [];
  const streamRe = /stream\r?\n/g;
  let match: RegExpExecArray | null;
  while ((match = streamRe.exec(latin))) {
    const start = match.index + match[0].length;
    const end = latin.indexOf('endstream', start);
    if (end < 0) break;
    const chunk = buffer.subarray(start, end);
    let inflated: Buffer;
    try {
      inflated = inflateSync(chunk);
    } catch {
      continue;
    }
    const content = inflated.toString('latin1');
    // Parenthesised literals inside Tj/TJ operators; PDF escapes \( \) \\.
    for (const literal of content.matchAll(/\((?:\\.|[^\\()])*\)/g)) {
      const text = literal[0]
        .slice(1, -1)
        .replace(/\\([nrt])/g, (_, c: string) => (c === 'n' ? '\n' : c === 'r' ? '' : '\t'))
        .replace(/\\([()\\])/g, '$1');
      if (text.trim()) parts.push(text);
    }
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

export function extractReceiptPdf(buffer: Buffer): ReceiptPdfResult {
  if (buffer.subarray(0, 5).toString('latin1') !== '%PDF-') {
    return { kind: 'unsupported', reason: 'The file is not a PDF.' };
  }
  const totalPages = countPages(buffer);
  const images = scanJpegs(buffer);
  if (images.length > 0) {
    return {
      kind: 'images',
      totalPages: Math.max(totalPages, images.length),
      pages: images.slice(0, MAX_PAGES).map((bytes, index) => ({
        index: index + 1,
        contentType: 'image/jpeg' as const,
        bytes,
      })),
    };
  }
  const text = extractFlateText(buffer);
  if (text) return { kind: 'text', text, totalPages };
  return { kind: 'unsupported', reason: 'The PDF has neither an embedded image nor extractable text.' };
}