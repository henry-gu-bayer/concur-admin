/**
 * Receipt images → one page image the vision model accepts.
 *
 * Concur receipt files are usually PDFs, but an entry can also carry a photo
 * the employee took with a phone (JPEG), a screenshot (PNG), or a scan (BMP).
 * The model reads raster images directly, so such a receipt is a single page —
 * but the format has to be identified from the bytes, not the file name: a
 * Report Batch download is stored as `<expenseId><extension>` and falls back to
 * `.bin` when the response carried no type, and the model trusts the MIME type
 * in the data URL.
 *
 * BMP is decoded to PNG here (palette, 16/24/32-bit, bitfield variants) so a
 * scanner or legacy tool that still writes BMP works without a native image
 * dependency. TIFF and HEIC need real decoders (LZW, HEVC), so they are
 * reported as unsupported rather than sent as opaque bytes the model cannot
 * read — a wrong MIME type makes the model answer about garbage.
 */
import { encodePngRgb, extractReceiptPdf, type ReceiptPageImage, type ReceiptPdfResult } from './receiptPdf';

export type ReceiptImageFormat = 'pdf' | 'jpeg' | 'png' | 'gif' | 'webp' | 'bmp' | 'tiff' | 'heic' | 'unknown';

/** Raster types the OpenAI-compatible vision endpoint accepts as `image_url`. */
export type ReceiptImageContentType = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif';

/** Types trusted when the bytes carry no signature the reader recognises. */
const DECLARABLE_TYPES = new Set<ReceiptImageContentType>(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

/** MIME type of a receipt file whose bytes identify its format. */
export const RECEIPT_MIME_BY_FORMAT: Record<string, string> = {
  pdf: 'application/pdf',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  tiff: 'image/tiff',
  heic: 'image/heic',
};

export type ReceiptPageSource =
  | { kind: 'page'; contentType: ReceiptImageContentType; bytes: Buffer }
  | { kind: 'unsupported'; reason: string };

/** A BMP wider/taller than this is refused instead of exhausting memory. */
const MAX_BMP_PIXELS = 40_000_000;

function startsWith(buffer: Buffer, bytes: number[], offset = 0): boolean {
  if (buffer.length < offset + bytes.length) return false;
  for (let i = 0; i < bytes.length; i += 1) if (buffer[offset + i] !== bytes[i]) return false;
  return true;
}

/**
 * Identify a receipt file by its magic bytes. `%PDF-` and the raster signatures
 * are unambiguous; HEIC/HEIF is recognised only so the caller can explain why
 * an iPhone photo cannot be read.
 */
export function detectReceiptFormat(buffer: Buffer): ReceiptImageFormat {
  if (buffer.length < 4) return 'unknown';
  if (startsWith(buffer, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'pdf'; // %PDF-
  if (startsWith(buffer, [0xff, 0xd8, 0xff])) return 'jpeg';
  if (startsWith(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  if (startsWith(buffer, [0x47, 0x49, 0x46, 0x38])) return 'gif'; // GIF8
  if (startsWith(buffer, [0x52, 0x49, 0x46, 0x46]) && startsWith(buffer, [0x57, 0x45, 0x42, 0x50], 8)) return 'webp';
  if (startsWith(buffer, [0x42, 0x4d]) && buffer.length >= 26) {
    // BITMAPINFOHEADER and its later variants; the OS/2 core header (12) has
    // no compression or palette-count fields, so it is left unsupported.
    const headerSize = buffer.readUInt32LE(14);
    if ([40, 52, 56, 64, 108, 124].includes(headerSize)) return 'bmp';
  }
  if (startsWith(buffer, [0x49, 0x49, 0x2a, 0x00]) || startsWith(buffer, [0x4d, 0x4d, 0x00, 0x2a])) return 'tiff';
  if (startsWith(buffer, [0x66, 0x74, 0x79, 0x70], 4)) {
    const brand = buffer.toString('latin1', 8, 12);
    if (['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1'].includes(brand)) return 'heic';
  }
  return 'unknown';
}

interface ChannelMask {
  mask: number;
  shift: number;
  bits: number;
}

/** Locate the contiguous bit range a BMP colour mask selects. */
function channelMask(mask: number): ChannelMask | null {
  if (!mask) return null;
  let shift = 0;
  while (shift < 32 && ((mask >>> shift) & 1) === 0) shift += 1;
  let bits = 0;
  while (shift + bits < 32 && ((mask >>> (shift + bits)) & 1) === 1) bits += 1;
  return { mask, shift, bits };
}

function channelValue(pixel: number, channel: ChannelMask | null): number {
  if (!channel) return 0;
  const raw = (pixel & channel.mask) >>> channel.shift;
  return channel.bits >= 8 ? raw >> (channel.bits - 8) : Math.round((raw * 255) / ((1 << channel.bits) - 1));
}

/** One row of a BMP, top-down, as packed RGB. */
function bmpRgb(width: number, height: number, topDown: boolean, buffer: Buffer): Buffer | null {
  const pixelOffset = buffer.readUInt32LE(10);
  const headerSize = buffer.readUInt32LE(14);
  const bitCount = buffer.readUInt16LE(28);
  const compression = buffer.readUInt32LE(30);
  if (![1, 4, 8, 16, 24, 32].includes(bitCount)) return null;
  // BI_RGB, BI_BITFIELDS and BI_ALPHABITFIELDS are the layouts scanners and
  // phone tools produce. RLE and OS/2 embedded-JPEG BMPs are refused.
  if (compression !== 0 && compression !== 3 && compression !== 6) return null;

  const paletteStart = 14 + headerSize;
  const paletteCount = bitCount <= 8
    ? (headerSize >= 40 ? buffer.readUInt32LE(46) : 0) || 1 << bitCount
    : 0;
  if (bitCount <= 8 && paletteStart + paletteCount * 4 > buffer.length) return null;

  let redMask = 0;
  let greenMask = 0;
  let blueMask = 0;
  if (bitCount === 16 || bitCount === 32) {
    if (compression === 3 || compression === 6) {
      // V4/V5 headers carry the masks inside the header; the 40-byte header
      // appends them right after it.
      const maskStart = headerSize >= 52 ? 54 : paletteStart;
      if (maskStart + 12 > buffer.length) return null;
      redMask = buffer.readUInt32LE(maskStart);
      greenMask = buffer.readUInt32LE(maskStart + 4);
      blueMask = buffer.readUInt32LE(maskStart + 8);
    } else if (bitCount === 16) {
      redMask = 0x7c00;
      greenMask = 0x03e0;
      blueMask = 0x001f;
    } else {
      redMask = 0x00ff0000;
      greenMask = 0x0000ff00;
      blueMask = 0x000000ff;
    }
  }
  const red = channelMask(redMask);
  const green = channelMask(greenMask);
  const blue = channelMask(blueMask);

  const stride = Math.ceil((width * bitCount) / 32) * 4;
  if (pixelOffset + stride * height > buffer.length) return null;

  const rgb = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    // A positive height means the rows are stored bottom-up.
    const row = pixelOffset + (topDown ? y : height - 1 - y) * stride;
    for (let x = 0; x < width; x += 1) {
      const dest = (y * width + x) * 3;
      if (bitCount <= 8) {
        const perByte = 8 / bitCount;
        const index = (buffer[row + Math.floor(x / perByte)] >> (8 - bitCount * ((x % perByte) + 1))) & ((1 << bitCount) - 1);
        const entry = paletteStart + index * 4;
        if (entry + 2 >= buffer.length) return null;
        rgb[dest] = buffer[entry + 2];
        rgb[dest + 1] = buffer[entry + 1];
        rgb[dest + 2] = buffer[entry];
        continue;
      }
      if (bitCount === 24) {
        const at = row + x * 3;
        if (at + 2 >= buffer.length) return null;
        rgb[dest] = buffer[at + 2];
        rgb[dest + 1] = buffer[at + 1];
        rgb[dest + 2] = buffer[at];
        continue;
      }
      const at = row + x * (bitCount / 8);
      if (at + bitCount / 8 > buffer.length) return null;
      const pixel = bitCount === 16 ? buffer.readUInt16LE(at) : buffer.readUInt32LE(at);
      rgb[dest] = channelValue(pixel, red);
      rgb[dest + 1] = channelValue(pixel, green);
      rgb[dest + 2] = channelValue(pixel, blue);
    }
  }
  return rgb;
}

function decodeBmp(buffer: Buffer): Buffer | null {
  // The pixel data, palette and masks are all read by offset, so a truncated
  // file must be refused before any read.
  const headerSize = buffer.readUInt32LE(14);
  if (buffer.length < 14 + headerSize) return null;
  const width = buffer.readInt32LE(18);
  const rawHeight = buffer.readInt32LE(22);
  const height = Math.abs(rawHeight);
  if (width <= 0 || height <= 0 || width * height > MAX_BMP_PIXELS) return null;
  const rgb = bmpRgb(width, height, rawHeight < 0, buffer);
  return rgb ? encodePngRgb(width, height, rgb) : null;
}

/**
 * Turn one receipt file into the page image to send, or explain why it cannot
 * be read. PDFs are not handled here — the caller keeps its page walker for
 * multi-page documents.
 *
 * `declaredContentType` is the type the download reported (Concur's response
 * header, persisted with the receipt). It is used only when the bytes match no
 * known signature, so a real file that a proxy re-typed still reaches the
 * model; a detected format always wins over a contradicting declaration.
 */
export function toReceiptPage(buffer: Buffer, declaredContentType?: string): ReceiptPageSource {
  const format = detectReceiptFormat(buffer);
  if (format === 'unknown') {
    const declared = declaredContentType?.split(';')[0].trim().toLowerCase();
    if (declared && DECLARABLE_TYPES.has(declared)) {
      return { kind: 'page', contentType: declared as ReceiptImageContentType, bytes: buffer };
    }
  }
  switch (format) {
    case 'jpeg':
      return { kind: 'page', contentType: 'image/jpeg', bytes: buffer };
    case 'png':
      return { kind: 'page', contentType: 'image/png', bytes: buffer };
    case 'gif':
      return { kind: 'page', contentType: 'image/gif', bytes: buffer };
    case 'webp':
      return { kind: 'page', contentType: 'image/webp', bytes: buffer };
    case 'bmp': {
      const png = decodeBmp(buffer);
      return png
        ? { kind: 'page', contentType: 'image/png', bytes: png }
        : { kind: 'unsupported', reason: 'The BMP receipt uses a compression or colour layout that could not be decoded; convert it to JPEG or PNG.' };
    }
    case 'tiff':
      return { kind: 'unsupported', reason: 'TIFF receipts are not supported yet; convert the file to JPEG or PNG.' };
    case 'heic':
      return { kind: 'unsupported', reason: 'HEIC/HEIF photos are not supported yet; convert the photo to JPEG before attaching it.' };
    case 'pdf':
      return { kind: 'unsupported', reason: 'The file is a PDF, not an image.' };
    default:
      return { kind: 'unsupported', reason: 'The receipt is neither a PDF nor a supported image (JPEG, PNG, GIF, WEBP, BMP).' };
  }
}

/**
 * Read any receipt file — a PDF with embedded page images, a text PDF, or one
 * raster image — into the shape the extraction prompt consumes.
 */
export function readReceiptDocument(buffer: Buffer, declaredContentType?: string): ReceiptPdfResult {
  if (detectReceiptFormat(buffer) === 'pdf') return extractReceiptPdf(buffer);
  const page = toReceiptPage(buffer, declaredContentType);
  if (page.kind === 'unsupported') return { kind: 'unsupported', reason: page.reason };
  const images: ReceiptPageImage[] = [{ index: 1, contentType: page.contentType, bytes: page.bytes }];
  return { kind: 'images', pages: images, totalPages: 1 };
}
