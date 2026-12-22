import { existsSync, readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { extractReceiptPdf, MAX_PAGES } from './receiptPdf';

/** Build a minimal PDF whose page stream is a copy of `jpeg` under DCTDecode. */
function pdfWithJpegs(jpegs: Buffer[], pages = jpegs.length): Buffer {
  const header = Buffer.from(`%PDF-1.4\n${'1 0 obj <</Type /Pages /Count ' + pages + '>>endobj\n'}`, 'latin1');
  const bodies = jpegs.map((jpeg, index) => Buffer.concat([
    Buffer.from(`\n${index + 2} 0 obj <</Type /Page /Parent 1 0 R>>endobj\n${index + 100} 0 obj <</Subtype /Image /Filter /DCTDecode /Width 10 /Height 10 /Length ${jpeg.length}>>stream\n`, 'latin1'),
    jpeg,
    Buffer.from('\nendstream endobj\n', 'latin1'),
  ]));
  return Buffer.concat([header, ...bodies, Buffer.from('trailer <</Root 1 0 R>>\n%%EOF\n')]);
}

/** Compact PDF with compact dictionaries like Concur (`/Subtype/Image`, no spaces). */
function pdfWithMixedImages(parts: Array<{ kind: 'jpeg'; bytes: Buffer } | { kind: 'flate'; width: number; height: number; rgb: Buffer }>): Buffer {
  const chunks: Buffer[] = [Buffer.from(`%PDF-1.4\n1 0 obj<</Type/Pages/Count ${parts.length}>>endobj\n`, 'latin1')];
  parts.forEach((part, index) => {
    chunks.push(Buffer.from(`${index + 2} 0 obj<</Type/Page/Parent 1 0 R>>endobj\n`, 'latin1'));
    if (part.kind === 'jpeg') {
      chunks.push(Buffer.from(`${index + 100} 0 obj<</Type/XObject/Subtype/Image/Width 10/Height 10/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode/Length ${part.bytes.length}>>stream\n`, 'latin1'));
      chunks.push(part.bytes);
      chunks.push(Buffer.from('\nendstream\nendobj\n', 'latin1'));
      return;
    }
    const row = part.width * 3 + 1;
    const raw = Buffer.alloc(row * part.height);
    for (let y = 0; y < part.height; y += 1) {
      raw[y * row] = 0;
      part.rgb.copy(raw, y * row + 1, y * part.width * 3, (y + 1) * part.width * 3);
    }
    const compressed = deflateSync(raw);
    chunks.push(Buffer.from(
      `${index + 100} 0 obj<</Type/XObject/Subtype/Image/Width ${part.width}/Height ${part.height}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/FlateDecode/DecodeParms<</Predictor 15/Colors 3/Columns ${part.width}/BitsPerComponent 8>>/Length ${compressed.length}>>stream\n`,
      'latin1',
    ));
    chunks.push(compressed);
    chunks.push(Buffer.from('\nendstream\nendobj\n', 'latin1'));
  });
  chunks.push(Buffer.from('trailer<</Root 1 0 R>>\n%%EOF\n', 'latin1'));
  return Buffer.concat(chunks);
}

// A JPEG needs no valid image data for this extractor: it only looks for markers.
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);

describe('extractReceiptPdf', () => {
  it('returns each embedded JPEG page in order', () => {
    const second = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x01, 0x02, 0xff, 0xd9]);
    const parsed = extractReceiptPdf(pdfWithJpegs([JPEG, second]));
    expect(parsed.kind).toBe('images');
    if (parsed.kind !== 'images') return;
    expect(parsed.pages.map((page) => [page.index, page.bytes.length])).toEqual([[1, JPEG.length], [2, second.length]]);
    // The extracted bytes are the JPEG itself, marker to marker.
    expect(parsed.pages[0].bytes[0]).toBe(0xff);
    expect(parsed.pages[0].bytes[1]).toBe(0xd8);
    expect(parsed.pages[0].bytes.subarray(-2)).toEqual(Buffer.from([0xff, 0xd9]));
  });

  it('caps the page count so one huge receipt cannot stall the model', () => {
    const many = Array.from({ length: MAX_PAGES + 4 }, () => JPEG);
    const parsed = extractReceiptPdf(pdfWithJpegs(many));
    expect(parsed.kind).toBe('images');
    if (parsed.kind !== 'images') return;
    expect(parsed.pages).toHaveLength(MAX_PAGES);
    expect(parsed.totalPages).toBe(MAX_PAGES + 4);
  });

  it('rejects a file that is not a PDF', () => {
    expect(extractReceiptPdf(Buffer.from('hello'))).toMatchObject({ kind: 'unsupported' });
  });

  it('falls back to text when a PDF has no image', () => {
    const text = extractReceiptPdf(Buffer.from('%PDF-1.4\n1 0 obj <</Type /Page>>endobj\ntrailer\n%%EOF'));
    expect(text.kind).toBe('unsupported');
    expect((text as { reason: string }).reason).toMatch(/neither an embedded image nor extractable text/);
  });

  it('drops tiny JPEG thumbnails when larger page images are present', () => {
    const thumbnail = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
    const pageA = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(3_000, 0x41), Buffer.from([0xff, 0xd9])]);
    const pageB = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1]), Buffer.alloc(3_000, 0x42), Buffer.from([0xff, 0xd9])]);
    const parsed = extractReceiptPdf(pdfWithJpegs([thumbnail, pageA, pageB]));
    expect(parsed.kind).toBe('images');
    if (parsed.kind !== 'images') return;
    expect(parsed.pages).toHaveLength(2);
    expect(parsed.pages.map((page) => page.bytes.length)).toEqual([pageA.length, pageB.length]);
  });

  it('keeps every JPEG when all candidates are small (unit fixtures)', () => {
    const parsed = extractReceiptPdf(pdfWithJpegs([JPEG, JPEG]));
    expect(parsed.kind).toBe('images');
    if (parsed.kind !== 'images') return;
    expect(parsed.pages).toHaveLength(2);
  });

  it('decodes a FlateDecode RGB middle page that JPEG scanning would skip', () => {
    const flateRgb = Buffer.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 10, 20, 30]); // 2x2 RGB
    const parsed = extractReceiptPdf(pdfWithMixedImages([
      { kind: 'jpeg', bytes: JPEG },
      { kind: 'flate', width: 2, height: 2, rgb: flateRgb },
      { kind: 'jpeg', bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x01, 0x02, 0xff, 0xd9]) },
    ]));
    expect(parsed.kind).toBe('images');
    if (parsed.kind !== 'images') return;
    expect(parsed.totalPages).toBe(3);
    expect(parsed.pages).toHaveLength(3);
    expect(parsed.pages.map((page) => page.contentType)).toEqual(['image/jpeg', 'image/png', 'image/jpeg']);
    expect(parsed.pages[1].bytes.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  });

  it('reads all three pages of the known ¥495 hospitality receipt when present locally', () => {
    // Local exported Report Batch data (git-ignored). Skips cleanly in CI.
    const path = 'data/us-production/reports/015431093F6B42A2A94A/2499475F8F4C964891F82621537D8C77.pdf';
    if (!existsSync(path)) return;
    const parsed = extractReceiptPdf(readFileSync(path));
    expect(parsed.kind).toBe('images');
    if (parsed.kind !== 'images') return;
    expect(parsed.pages).toHaveLength(3);
    expect(parsed.totalPages).toBe(3);
    expect(parsed.pages.map((page) => page.contentType)).toEqual(['image/jpeg', 'image/png', 'image/jpeg']);
  });
});
