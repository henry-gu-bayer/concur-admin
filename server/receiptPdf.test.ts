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
});
