import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { detectReceiptFormat, readReceiptDocument, toReceiptPage } from './receiptImage';

/** Minimal valid JPEG: the reader only inspects markers, not pixels. */
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);

/** Minimal PNG signature + IHDR, enough for format detection. */
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('0000000d49484452000000010000000108020000009077', 'hex'),
]);

/**
 * A 24-bit bottom-up BMP of `width` × `height` filled with `rgb` (3 bytes).
 * Rows are padded to a 4-byte boundary, as every BMP writer does.
 */
function bmp24(width: number, height: number, rgb: [number, number, number], topDown = false): Buffer {
  const stride = Math.ceil((width * 3) / 4) * 4;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = y * stride + x * 3;
      pixels[at] = rgb[2];
      pixels[at + 1] = rgb[1];
      pixels[at + 2] = rgb[0];
    }
  }
  const header = Buffer.alloc(54);
  header.write('BM', 0, 'latin1');
  header.writeUInt32LE(54 + pixels.length, 2);
  header.writeUInt32LE(54, 10);
  header.writeUInt32LE(40, 14);
  header.writeInt32LE(width, 18);
  header.writeInt32LE(topDown ? -height : height, 22);
  header.writeUInt16LE(1, 26);
  header.writeUInt16LE(24, 28);
  header.writeUInt32LE(0, 30);
  header.writeUInt32LE(pixels.length, 34);
  return Buffer.concat([header, pixels]);
}

/** An 8-bit palette BMP with two colours: index 0 red, index 1 blue. */
function bmp8Palette(): Buffer {
  const stride = 4; // one byte per pixel, padded to 4
  const pixels = Buffer.from([0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00]);
  const header = Buffer.alloc(54);
  header.write('BM', 0, 'latin1');
  header.writeUInt32LE(54 + 8 + pixels.length, 2);
  header.writeUInt32LE(54 + 8, 10);
  header.writeUInt32LE(40, 14);
  header.writeInt32LE(2, 18);
  header.writeInt32LE(2, 22);
  header.writeUInt16LE(1, 26);
  header.writeUInt16LE(8, 28);
  header.writeUInt32LE(0, 30);
  header.writeUInt32LE(pixels.length, 34);
  header.writeUInt32LE(2, 46);
  // BGRA palette entries.
  const palette = Buffer.from([0x00, 0x00, 0xff, 0x00, 0xff, 0x00, 0x00, 0x00]);
  return Buffer.concat([header, palette, pixels]);
}

function pdf(jpegs: Buffer[]): Buffer {
  return Buffer.concat([
    Buffer.from(`%PDF-1.4\n1 0 obj <</Type /Pages /Count ${jpegs.length}>>endobj\n`, 'latin1'),
    ...jpegs.map((jpeg) => Buffer.concat([
      Buffer.from(`\n2 0 obj <</Subtype /Image /Filter /DCTDecode /Length ${jpeg.length}>>stream\n`, 'latin1'),
      jpeg,
      Buffer.from('\nendstream endobj\n', 'latin1'),
    ])),
    Buffer.from('trailer\n%%EOF\n', 'latin1'),
  ]);
}

describe('detectReceiptFormat', () => {
  it('identifies the formats Concur receipts actually use', () => {
    expect(detectReceiptFormat(pdf([JPEG]))).toBe('pdf');
    expect(detectReceiptFormat(JPEG)).toBe('jpeg');
    expect(detectReceiptFormat(PNG)).toBe('png');
    expect(detectReceiptFormat(bmp24(2, 2, [1, 2, 3]))).toBe('bmp');
    expect(detectReceiptFormat(Buffer.from('GIF89a....', 'latin1'))).toBe('gif');
    expect(detectReceiptFormat(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(8)]))).toBe('webp');
  });

  it('names the formats it cannot read instead of guessing', () => {
    expect(detectReceiptFormat(Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08]))).toBe('tiff');
    // iPhone HEIC: an ISO-BMFF box whose brand is `heic`.
    const heic = Buffer.concat([Buffer.alloc(4), Buffer.from('ftypheic'), Buffer.alloc(8)]);
    expect(detectReceiptFormat(heic)).toBe('heic');
    expect(detectReceiptFormat(Buffer.from('hello'))).toBe('unknown');
    expect(detectReceiptFormat(Buffer.alloc(0))).toBe('unknown');
  });
});

describe('toReceiptPage', () => {
  it('passes a JPEG photo through unchanged, with its real type', () => {
    const page = toReceiptPage(JPEG);
    expect(page).toMatchObject({ kind: 'page', contentType: 'image/jpeg' });
    if (page.kind !== 'page') return;
    expect(page.bytes).toBe(JPEG);
  });

  it('keeps PNG, GIF and WEBP as they are', () => {
    expect(toReceiptPage(PNG)).toMatchObject({ kind: 'page', contentType: 'image/png' });
    expect(toReceiptPage(Buffer.from('GIF89a....', 'latin1'))).toMatchObject({ kind: 'page', contentType: 'image/gif' });
    expect(toReceiptPage(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(8)])))
      .toMatchObject({ kind: 'page', contentType: 'image/webp' });
  });

  it('decodes a 24-bit BMP to PNG so the model gets a readable image', () => {
    const page = toReceiptPage(bmp24(3, 2, [10, 20, 30]));
    expect(page).toMatchObject({ kind: 'page', contentType: 'image/png' });
    if (page.kind !== 'page') return;
    // PNG signature, then the IHDR the decoder rebuilt.
    expect(page.bytes.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(page.bytes.readUInt32BE(16)).toBe(3); // width
    expect(page.bytes.readUInt32BE(20)).toBe(2); // height
  });

  it('decodes a top-down BMP and an 8-bit palette BMP', () => {
    expect(toReceiptPage(bmp24(2, 2, [1, 2, 3], true))).toMatchObject({ kind: 'page', contentType: 'image/png' });
    expect(toReceiptPage(bmp8Palette())).toMatchObject({ kind: 'page', contentType: 'image/png' });
  });

  it('refuses a truncated BMP instead of reading past its end', () => {
    const truncated = bmp24(4, 4, [9, 9, 9]).subarray(0, 60);
    expect(toReceiptPage(truncated)).toMatchObject({ kind: 'unsupported' });
  });

  it('keeps the palette colours of a decoded BMP in RGB order', () => {
    const page = toReceiptPage(bmp8Palette());
    if (page.kind !== 'page') throw new Error('expected a page');
    // Inflate the single IDAT chunk and read the first row (filter byte 0).
    const length = page.bytes.readUInt32BE(33);
    const idat = page.bytes.subarray(41, 41 + length);
    const raw = inflateSync(idat);
    // Rows are stored bottom-up, so the first decoded row is the stored second
    // row: palette index 0 (red) then index 0 again. The stored first row
    // (index 1, blue) follows.
    expect([raw[1], raw[2], raw[3]]).toEqual([255, 0, 0]);
    expect([raw[4], raw[5], raw[6]]).toEqual([255, 0, 0]);
    expect([raw[8], raw[9], raw[10]]).toEqual([0, 0, 255]);
  });

  it('explains why a TIFF, HEIC, PDF or unknown file cannot be sent', () => {
    expect(toReceiptPage(Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08]))).toMatchObject({ kind: 'unsupported' });
    expect(toReceiptPage(Buffer.concat([Buffer.alloc(4), Buffer.from('ftypheic'), Buffer.alloc(8)])))
      .toMatchObject({ kind: 'unsupported', reason: expect.stringMatching(/HEIC/i) });
    expect(toReceiptPage(pdf([JPEG]))).toMatchObject({ kind: 'unsupported', reason: expect.stringMatching(/PDF/i) });
    expect(toReceiptPage(Buffer.from('hello'))).toMatchObject({ kind: 'unsupported', reason: expect.stringMatching(/JPEG, PNG/gi) });
  });
});

describe('readReceiptDocument', () => {
  it('reads a PDF through the page walker', () => {
    const parsed = readReceiptDocument(pdf([JPEG]));
    expect(parsed.kind).toBe('images');
    if (parsed.kind !== 'images') return;
    expect(parsed.pages).toHaveLength(1);
    expect(parsed.totalPages).toBe(1);
  });

  it('treats a single image receipt as one page', () => {
    const parsed = readReceiptDocument(JPEG);
    expect(parsed.kind).toBe('images');
    if (parsed.kind !== 'images') return;
    expect(parsed.totalPages).toBe(1);
    expect(parsed.pages.map((page) => page.contentType)).toEqual(['image/jpeg']);
  });

  it('reports an unsupported file instead of sending opaque bytes', () => {
    const parsed = readReceiptDocument(Buffer.from('hello'));
    expect(parsed.kind).toBe('unsupported');
    expect((parsed as { reason: string }).reason).toMatch(/neither a PDF nor a supported image/);
  });

  it('does not mistake an inflated PNG for a PDF page stream', () => {
    // A PNG body can contain arbitrary compressed data; it must stay one page.
    const parsed = readReceiptDocument(PNG);
    expect(parsed.kind).toBe('images');
    if (parsed.kind !== 'images') return;
    expect(parsed.pages).toHaveLength(1);
    expect(parsed.pages[0].bytes).toBe(PNG);
  });
});
