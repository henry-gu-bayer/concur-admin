/**
 * Receipt PDF → page images, without a PDF dependency.
 *
 * Concur receipt PDFs usually embed one image per page. Most pages are
 * `/Subtype/Image` + `/Filter/DCTDecode` (plain JPEG). Some middle pages —
 * notably credit-card slips and guest checks — use `/Filter/FlateDecode` with
 * PNG predictors instead. Walking Image XObjects in document order recovers
 * both; a JPEG-marker scan alone would skip the FlateDecode pages.
 *
 * If a PDF carries no page image (a text-only PDF), this returns
 * `{ kind: 'text', text }` from FlateDecode content streams so the caller can
 * still ask the text model about it.
 *
 * Limits protect the AI path: a receipt with 26 pages (observed) would cost
 * minutes and a lot of tokens, so only a bounded number of pages is returned.
 */
import { deflateSync, inflateSync } from 'node:zlib';

export const MAX_PAGES = 8;

/**
 * Concur receipt PDFs sometimes embed a tiny JPEG icon or thumbnail beside the
 * real page scans. Prefer images at or above this size when any qualify; if
 * every candidate is smaller (unit fixtures), keep them all.
 */
export const MIN_PAGE_IMAGE_BYTES = 2_048;
/** @deprecated Use MIN_PAGE_IMAGE_BYTES. */
export const MIN_PAGE_JPEG_BYTES = MIN_PAGE_IMAGE_BYTES;

export type ReceiptPageImage = {
  index: number;
  /**
   * A raster type the vision model accepts. PDF pages decode to JPEG or PNG;
   * a receipt that is itself an image keeps its original format.
   */
  contentType: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';
  bytes: Buffer;
};

export type ReceiptPdfResult =
  | { kind: 'images'; pages: ReceiptPageImage[]; totalPages: number }
  | { kind: 'text'; text: string; totalPages: number }
  | { kind: 'unsupported'; reason: string };

const SOI = [0xff, 0xd8, 0xff];
const EOI = [0xff, 0xd9];

function isAt(buffer: Buffer, index: number, marker: number[]): boolean {
  for (let i = 0; i < marker.length; i += 1) if (buffer[index + i] !== marker[i]) return false;
  return true;
}

/** Every JPEG stream in the file, in document order (legacy fallback). */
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

/** Prefer full-page scans over logo/thumbnail images when both are present. */
export function selectPageImages(images: ReceiptPageImage[], maxPages = MAX_PAGES): ReceiptPageImage[] {
  const large = images.filter((image) => image.bytes.length >= MIN_PAGE_IMAGE_BYTES);
  const chosen = (large.length > 0 ? large : images).slice(0, maxPages);
  return chosen.map((image, index) => ({ ...image, index: index + 1 }));
}

/** @deprecated Use selectPageImages. */
export function selectPageJpegs(images: Buffer[], maxPages = MAX_PAGES): Buffer[] {
  const large = images.filter((image) => image.length >= MIN_PAGE_IMAGE_BYTES);
  return (large.length > 0 ? large : images).slice(0, maxPages);
}

function countPages(buffer: Buffer): number {
  // /Type /Page (not /Pages) — spacing varies between producers.
  const latin = buffer.toString('latin1');
  return Math.max(1, (latin.match(/\/Type\s*\/Page(?![s\w])/g) ?? []).length);
}

function trimStreamEol(stream: Buffer): Buffer {
  if (stream.length >= 2 && stream[stream.length - 2] === 0x0d && stream[stream.length - 1] === 0x0a) {
    return stream.subarray(0, stream.length - 2);
  }
  if (stream.length >= 1 && stream[stream.length - 1] === 0x0a) {
    return stream.subarray(0, stream.length - 1);
  }
  return stream;
}

function nextImageMarker(latin: string, from: number): number {
  const compact = latin.indexOf('/Subtype/Image', from);
  const spaced = latin.indexOf('/Subtype /Image', from);
  const hits = [compact, spaced].filter((value) => value >= 0);
  return hits.length ? Math.min(...hits) : -1;
}

function findDictionaryStart(latin: string, markerAt: number): number {
  for (let i = markerAt; i >= Math.max(0, markerAt - 4000); i -= 1) {
    if (latin.startsWith('<<', i)) return i;
  }
  return markerAt;
}

function findDictionaryEnd(latin: string, dictStart: number): number {
  let depth = 0;
  for (let i = dictStart; i < Math.min(latin.length - 1, dictStart + 8000); i += 1) {
    if (latin[i] === '<' && latin[i + 1] === '<') {
      depth += 1;
      i += 1;
      continue;
    }
    if (latin[i] === '>' && latin[i + 1] === '>') {
      depth -= 1;
      i += 1;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

function dictNumber(dict: string, key: string): number {
  const match = dict.match(new RegExp(`\\/${key}\\s+(\\d+)`));
  return match ? Number(match[1]) : 0;
}

function dictFilter(dict: string): string {
  return (dict.match(/\/Filter\s*(\/?[A-Za-z0-9]+|\[[^\]]+\])/) ?? [])[1] ?? '';
}

function dictColorSpace(dict: string): string {
  return (dict.match(/\/ColorSpace\s*(\/?[A-Za-z0-9]+|\[[^\]]{0,160}\])/) ?? [])[1] ?? '';
}

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    crc ^= data[i];
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typeBuf = Buffer.from(type);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])));
  return Buffer.concat([length, typeBuf, data, crc]);
}

export function encodePngRgb(width: number, height: number, rgb: Buffer): Buffer {
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    rgb.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function paethPredictor(left: number, above: number, upperLeft: number): number {
  const estimate = left + above - upperLeft;
  const distanceLeft = Math.abs(estimate - left);
  const distanceAbove = Math.abs(estimate - above);
  const distanceUpperLeft = Math.abs(estimate - upperLeft);
  if (distanceLeft <= distanceAbove && distanceLeft <= distanceUpperLeft) return left;
  if (distanceAbove <= distanceUpperLeft) return above;
  return upperLeft;
}

/**
 * Undo PNG-style row filters used by PDF Predictor 10–15 (and Predictor 15
 * with a filter byte on every row). Output is packed RGB bytes.
 */
function unfilterPngRgb(width: number, height: number, inflated: Buffer): Buffer | null {
  const bpp = 3;
  const stride = width * bpp;
  const row = stride + 1;
  if (inflated.length < row * height) return null;
  const out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filterType = inflated[y * row];
    const src = y * row + 1;
    const dest = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const sample = inflated[src + x];
      const left = x >= bpp ? out[dest + x - bpp] : 0;
      const up = y > 0 ? out[dest - stride + x] : 0;
      const upLeft = y > 0 && x >= bpp ? out[dest - stride + x - bpp] : 0;
      if (filterType === 0) out[dest + x] = sample;
      else if (filterType === 1) out[dest + x] = (sample + left) & 0xff;
      else if (filterType === 2) out[dest + x] = (sample + up) & 0xff;
      else if (filterType === 3) out[dest + x] = (sample + Math.floor((left + up) / 2)) & 0xff;
      else if (filterType === 4) out[dest + x] = (sample + paethPredictor(left, up, upLeft)) & 0xff;
      else return null;
    }
  }
  return out;
}

function decodeFlateRgbImage(dict: string, stream: Buffer): Buffer | null {
  const width = dictNumber(dict, 'Width');
  const height = dictNumber(dict, 'Height');
  const bpc = dictNumber(dict, 'BitsPerComponent') || 8;
  const color = dictColorSpace(dict);
  if (!width || !height || bpc !== 8 || !/DeviceRGB/i.test(color)) return null;
  let inflated: Buffer;
  try {
    inflated = inflateSync(trimStreamEol(stream));
  } catch {
    return null;
  }
  const predictor = dictNumber(dict, 'Predictor') || 1;
  const stride = width * 3;
  let rgb: Buffer | null = null;
  if (predictor >= 10 || inflated.length === (stride + 1) * height) {
    rgb = unfilterPngRgb(width, height, inflated);
  } else if (inflated.length >= stride * height) {
    rgb = inflated.subarray(0, stride * height);
  }
  if (!rgb) return null;
  return encodePngRgb(width, height, rgb);
}

/**
 * Walk `/Subtype/Image` XObjects in file order and decode DCT (JPEG) or
 * Flate+DeviceRGB (PNG) page images.
 */
function extractImageXObjects(buffer: Buffer): ReceiptPageImage[] {
  const latin = buffer.toString('latin1');
  const pages: ReceiptPageImage[] = [];
  let from = 0;
  while (pages.length < MAX_PAGES * 2) {
    const markerAt = nextImageMarker(latin, from);
    if (markerAt < 0) break;
    from = markerAt + 1;
    const dictStart = findDictionaryStart(latin, markerAt);
    const dictEnd = findDictionaryEnd(latin, dictStart);
    if (dictEnd < 0) continue;
    const dict = latin.slice(dictStart, dictEnd);
    const streamAt = latin.indexOf('stream', dictEnd);
    if (streamAt < 0 || streamAt - dictEnd > 48) continue;
    const headerLen = latin.startsWith('stream\r\n', streamAt) ? 8 : latin.startsWith('stream\n', streamAt) ? 7 : 6;
    const streamStart = streamAt + headerLen;
    const streamEnd = latin.indexOf('endstream', streamStart);
    if (streamEnd < 0) continue;
    const stream = buffer.subarray(streamStart, streamEnd);
    const filter = dictFilter(dict);

    if (/DCTDecode/.test(filter)) {
      const jpeg = trimStreamEol(stream);
      if (jpeg.length >= 4 && jpeg[0] === 0xff && jpeg[1] === 0xd8) {
        pages.push({ index: pages.length + 1, contentType: 'image/jpeg', bytes: Buffer.from(jpeg) });
      }
      continue;
    }

    if (/FlateDecode/.test(filter)) {
      const png = decodeFlateRgbImage(dict, stream);
      if (png) pages.push({ index: pages.length + 1, contentType: 'image/png', bytes: png });
    }
  }
  return pages;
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
  const xObjects = extractImageXObjects(buffer);
  if (xObjects.length > 0) {
    const selected = selectPageImages(xObjects);
    return {
      kind: 'images',
      totalPages: Math.max(totalPages, xObjects.length),
      pages: selected,
    };
  }

  // Older fixtures and odd producers: fall back to a JPEG-marker scan.
  const jpegs = scanJpegs(buffer);
  if (jpegs.length > 0) {
    const selected = selectPageJpegs(jpegs);
    return {
      kind: 'images',
      totalPages: Math.max(totalPages, jpegs.length),
      pages: selected.map((bytes, index) => ({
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
