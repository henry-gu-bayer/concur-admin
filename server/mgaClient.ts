/**
 * myGenAssist (MGA) chat client — the only place that talks to MGA.
 *
 * The API is OpenAI-compatible and authenticated with
 * `x-baychatgpt-accesstoken` (not `Authorization: Bearer`). See
 * docs/superpowers/specs/ for the endpoint contract.
 *
 * Logging: every call is logged through the shared logger so the access token
 * is masked (SENSITIVE_HEADERS in logger.ts). Prompt and completion text is
 * *not* written to the log — it can contain personal expense data — only
 * model, message count, character count, usage, and status.
 */
import { logApiCall, logApiCallFailure } from './logger';
import type { MgaConfig } from './mgaConfig';
import { isFallbackAllowed, upstreamFetch, type NetworkMode } from './upstreamFetch';

export interface MgaTextPart {
  type: 'text';
  text: string;
}

export interface MgaImagePart {
  type: 'image_url';
  image_url: { url: string; detail?: 'low' | 'high' | 'auto' };
}

export type MgaContentPart = MgaTextPart | MgaImagePart;

export interface MgaMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | MgaContentPart[];
}

export interface MgaChatOptions {
  messages: MgaMessage[];
  /** Defaults to MGA_DEFAULT_MODEL. */
  model?: string;
  temperature?: number;
  maxTokens?: number;
  /** Whole-request budget. LLM calls are much slower than Concur calls. */
  timeoutMs?: number;
  /** Labels the log entry: which feature made the call. */
  feature: string;
}

export interface MgaChatResult {
  content: string;
  model: string;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  conversationId?: string;
  elapsedMs: number;
}

export class MgaError extends Error {
  constructor(message: string, readonly status?: number, readonly retryable = false) {
    super(message);
    this.name = 'MgaError';
  }
}

const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TRANSPORT_RETRIES = 2;

interface ChatCompletionResponse {
  model?: string;
  conversation_id?: string;
  choices?: Array<{ message?: { content?: string | null }; finish_reason?: string | null }>;
  usage?: MgaChatResult['usage'];
  detail?: unknown;
}

function detailMessage(detail: unknown): string {
  if (typeof detail === 'string') return detail;
  if (Array.isArray(detail) && detail.length) {
    const first = detail[0] as { msg?: string; message?: string } | undefined;
    if (first?.msg || first?.message) return first.msg ?? first.message!;
  }
  return '';
}

/** Keep only a short, safe description of a failure body in the log. */
function shortBody(text: string): string {
  try {
    const parsed = JSON.parse(text) as { detail?: unknown };
    const detail = detailMessage(parsed.detail);
    return detail ? `{"detail":${JSON.stringify(detail.slice(0, 160))}}` : '';
  } catch {
    return `[non-JSON ${text.length} bytes]`;
  }
}

function headerMap(headers: { forEach: (cb: (v: string, k: string) => void) => void }): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((v, k) => {
    out[k.toLowerCase()] = v;
  });
  return out;
}

function preferredMode(): NetworkMode {
  return process.env.CONCUR_NETWORK_MODE?.trim().toLowerCase() === 'proxy' ? 'proxy' : 'direct';
}

function retryAfterMs(headers: Record<string, string>): number | undefined {
  const raw = headers['retry-after'];
  if (!raw) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(raw);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Prompt text never reaches the log; the metadata is what an operator needs. */
function promptSummary(messages: MgaMessage[]): string {
  const chars = messages.reduce((total, message) => total
    + (typeof message.content === 'string' ? message.content.length : JSON.stringify(message.content).length), 0);
  const images = messages.reduce((total, message) => total
    + (typeof message.content === 'string' ? 0 : message.content.filter((part) => part.type === 'image_url').length), 0);
  return `${messages.length} message(s), ${chars} chars${images ? `, ${images} image(s)` : ''}`;
}

/**
 * One chat completion. Non-streaming: the UI shows the answer once it is
 * complete, which keeps the server path simple and the payload auditable.
 */
export async function mgaChat(config: MgaConfig, options: MgaChatOptions): Promise<MgaChatResult> {
  const model = options.model?.trim() || config.defaultModel;
  if (!model) throw new MgaError('No MGA model configured');
  const url = `${config.baseUrl}/chat/completions`;
  const body = JSON.stringify({
    model,
    messages: options.messages,
    stream: false,
    ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
    ...(options.maxTokens === undefined ? {} : { max_tokens: options.maxTokens }),
  });
  const requestHeaders = {
    'x-baychatgpt-accesstoken': config.accessToken,
    'Content-Type': 'application/json',
    accept: 'application/json',
  };
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const primaryMode = preferredMode();

  const attempt = async (mode: NetworkMode): Promise<MgaChatResult> => {
    const startedAt = Date.now();
    let response: Awaited<ReturnType<typeof upstreamFetch>>;
    try {
      response = await upstreamFetch(url, {
        method: 'POST',
        headers: requestHeaders,
        body,
        signal: AbortSignal.timeout(timeoutMs),
      }, mode);
    } catch (error) {
      logApiCallFailure('ai', {
        method: 'POST', url, requestHeaders, requestBody: promptSummary(options.messages),
        error: error instanceof Error ? error.message : String(error), responseTimeMs: Date.now() - startedAt,
      });
      throw new MgaError(`MGA request failed: ${error instanceof Error ? error.message : String(error)}`, undefined, true);
    }
    const text = await response.text();
    const headers = headerMap(response.headers);
    const elapsedMs = Date.now() - startedAt;
    logApiCall('ai', {
      method: 'POST', url, requestHeaders, requestBody: promptSummary(options.messages),
      // Only a summary of the response: the completion may quote expense data.
      response: { status: response.status, headers, body: `[${options.feature}] ${shortBody(text) || `response ${text.length} chars`}` },
      responseTimeMs: elapsedMs,
    });

    if (!response.ok) {
      let detail = '';
      try { detail = detailMessage((JSON.parse(text) as { detail?: unknown }).detail); } catch { detail = ''; }
      // 400/403/404/422 are deterministic (bad model, disabled account, wrong
      // path, invalid parameter); 429/503 and transport errors are retryable.
      const retryable = response.status === 429 || response.status === 503 || response.status >= 500;
      throw new MgaError(
        detail ? `MGA ${response.status}: ${detail}` : `MGA request failed with HTTP ${response.status}`,
        response.status,
        retryable,
      );
    }

    let parsed: ChatCompletionResponse;
    try {
      parsed = JSON.parse(text) as ChatCompletionResponse;
    } catch {
      throw new MgaError('MGA returned a response that is not valid JSON');
    }
    const content = parsed.choices?.[0]?.message?.content?.trim();
    if (!content) throw new MgaError('MGA returned an empty completion');
    return { content, model: parsed.model ?? model, usage: parsed.usage, conversationId: parsed.conversation_id, elapsedMs };
  };

  let mode = primaryMode;
  for (let retry = 0; ; retry += 1) {
    try {
      return await attempt(mode);
    } catch (error) {
      if (!(error instanceof MgaError)) throw error;
      // A transport failure may be the route itself; otherwise retry in place.
      const routeFailed = error.status === undefined;
      if (routeFailed && mode === 'direct' && isFallbackAllowed('direct')) {
        mode = 'proxy';
        continue;
      }
      if (!error.retryable || retry >= MAX_TRANSPORT_RETRIES) throw error;
      await sleep(Math.min(10_000, 1_000 * 2 ** retry));
    }
  }
}

/**
 * Ask the model for JSON and parse it. Models sometimes wrap JSON in a code
 * fence; the caller still validates the shape, because a valid-JSON answer of
 * the wrong shape must degrade to text rather than crash a view.
 */
export async function mgaChatJson<T>(config: MgaConfig, options: MgaChatOptions): Promise<{ value: T; raw: string; result: MgaChatResult }> {
  const result = await mgaChat(config, options);
  const raw = result.content.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  try {
    return { value: JSON.parse(raw) as T, raw, result };
  } catch {
    throw new MgaError('MGA returned text instead of the requested JSON');
  }
}