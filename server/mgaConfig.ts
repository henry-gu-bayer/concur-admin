/**
 * myGenAssist (MGA) — server-side configuration.
 *
 * The access token is a bearer credential: it is read from the server process
 * environment only (copied out of `.env` by `concurBackendPlugin`, never with a
 * `VITE_` prefix) and never travels to the browser.
 *
 * Every AI feature is optional. A missing MGA_* key therefore reports the
 * feature as "not configured" instead of throwing at startup — the same
 * approach the Concur entity registry uses for a half-configured entity.
 */

/**
 * Default number of receipt pages sent to the vision model when MGA_RECEIPT_PAGES
 * is unset. Matches the PDF extractor's hard cap so multi-page invoices are
 * read in full unless an operator deliberately lowers the limit.
 */
export const MAX_RECEIPT_PAGES = 20;
export const DEFAULT_RECEIPT_PAGES = MAX_RECEIPT_PAGES;

export interface MgaConfig {
  /** Base URL including the version segment, e.g. https://host/api/v2 (no trailing slash). */
  baseUrl: string;
  accessToken: string;
  defaultModel: string;
  imageModel: string;
  /**
   * Pages of each receipt PDF sent to the image model (1–8).
   * Defaults to 8 (the extractor cap): every embedded page is sent in one
   * request so the model can merge a multi-page invoice. Lower the value to
   * trade completeness for speed/cost (~30–75 s per page).
   */
  receiptPages: number;
}

/**
 * Validate the MGA_* values.
 * - `null` when the feature is not configured (no base URL or no token).
 * - Throws when a value is present but malformed, because a typo such as a
 *   missing /api/v2 must surface as a clear message rather than a 404 later.
 */
export function readMgaConfig(env: Record<string, string | undefined> = process.env): MgaConfig | null {
  const baseUrl = env.MGA_BASE_URL?.trim();
  const accessToken = env.MGA_ACCESS_TOKEN?.trim();
  if (!baseUrl || !accessToken) return null;

  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error('Invalid MGA_BASE_URL: expected an absolute http:// or https:// URL (including the /api/v2 segment)');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Invalid MGA_BASE_URL: expected an http:// or https:// URL');
  }

  const defaultModel = env.MGA_DEFAULT_MODEL?.trim();
  const imageModel = env.MGA_IMAGE_MODEL?.trim();
  if (!defaultModel) throw new Error('MGA_DEFAULT_MODEL is required when MGA access is configured');

  return {
    baseUrl: baseUrl.replace(/\/+$/, ''),
    accessToken,
    defaultModel,
    // Vision is optional: a text-only deployment has no image model, and the
    // receipt features then report themselves as unavailable.
    imageModel: imageModel ?? '',
    receiptPages: readReceiptPages(env.MGA_RECEIPT_PAGES),
  };
}

function readReceiptPages(raw: string | undefined): number {
  const value = raw?.trim();
  if (!value) return DEFAULT_RECEIPT_PAGES;
  const pages = Number(value);
  if (!Number.isInteger(pages) || pages < 1 || pages > MAX_RECEIPT_PAGES) {
    throw new Error(`Invalid MGA_RECEIPT_PAGES: use an integer from 1 to ${MAX_RECEIPT_PAGES}`);
  }
  return pages;
}

/** Non-sensitive description for the UI status endpoint. */
export function describeMgaConfig(config: MgaConfig | null): {
  configured: boolean;
  baseUrl?: string;
  defaultModel?: string;
  imageModel?: string;
  receiptPages?: number;
} {
  if (!config) return { configured: false };
  return {
    configured: true,
    // The host is safe to show: it is the same endpoint the user selected.
    baseUrl: config.baseUrl,
    defaultModel: config.defaultModel,
    imageModel: config.imageModel || undefined,
    receiptPages: config.receiptPages,
  };
}