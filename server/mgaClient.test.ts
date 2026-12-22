import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { logApiCall, logApiCallFailure, upstreamFetch } = vi.hoisted(() => ({
  logApiCall: vi.fn(), logApiCallFailure: vi.fn(), upstreamFetch: vi.fn(),
}));
vi.mock('./logger', () => ({ logApiCall, logApiCallFailure }));
vi.mock('./upstreamFetch', () => ({
  upstreamFetch,
  isFallbackAllowed: (mode: string) => mode === 'direct',
}));

import { MgaError, mgaChat, mgaChatJson } from './mgaClient';
import type { MgaConfig } from './mgaConfig';

const config: MgaConfig = {
  baseUrl: 'https://chat.example.test/api/v2',
  accessToken: 'secret-token',
  defaultModel: 'deepseek-v4-flash-0731',
  imageModel: 'qwen3.8-max',
};

function completion(content: string, extra: Record<string, unknown> = {}) {
  return new Response(JSON.stringify({ model: 'deepseek-v4-flash-0731', choices: [{ message: { content } }], usage: { total_tokens: 10 }, ...extra }), { status: 200 });
}

beforeEach(() => {
  upstreamFetch.mockReset();
  logApiCall.mockReset();
  logApiCallFailure.mockReset();
  delete process.env.CONCUR_NETWORK_MODE;
});

afterEach(() => { vi.useRealTimers(); });

describe('mgaChat', () => {
  it('posts an OpenAI-compatible body with the MGA access-token header', async () => {
    upstreamFetch.mockImplementation(async () => completion('OK'));
    const result = await mgaChat(config, { feature: 'test', messages: [{ role: 'user', content: 'hi' }] });

    expect(result).toMatchObject({ content: 'OK', model: 'deepseek-v4-flash-0731' });
    const [url, init] = upstreamFetch.mock.calls[0];
    expect(url).toBe('https://chat.example.test/api/v2/chat/completions');
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({ 'x-baychatgpt-accesstoken': 'secret-token', 'Content-Type': 'application/json' });
    expect(init.headers).not.toHaveProperty('Authorization');
    expect(JSON.parse(init.body)).toMatchObject({ model: 'deepseek-v4-flash-0731', stream: false });
  });

  it('lets the caller override the model for vision requests', async () => {
    upstreamFetch.mockResolvedValue(completion('described'));
    await mgaChat(config, {
      feature: 'receipt-check',
      model: config.imageModel,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'x' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } }] }],
    });
    expect(JSON.parse(upstreamFetch.mock.calls[0][1].body).model).toBe('qwen3.8-max');
  });

  it('does not write prompt or completion text to the log', async () => {
    upstreamFetch.mockResolvedValue(completion('Sensitive expense answer'));
    await mgaChat(config, { feature: 'test', messages: [{ role: 'user', content: 'My name is Alice and I spent 500' }] });

    const logged = JSON.stringify(logApiCall.mock.calls);
    expect(logged).not.toContain('Alice');
    expect(logged).not.toContain('Sensitive expense answer');
    // Metadata is still useful: feature label, message count, status.
    expect(logApiCall.mock.calls[0][1]).toMatchObject({
      url: 'https://chat.example.test/api/v2/chat/completions',
      requestBody: expect.stringMatching(/^1 message\(s\), \d+ chars$/),
    });
  });

  it('turns a 422 detail into a non-retryable error without retrying', async () => {
    upstreamFetch.mockResolvedValue(new Response(JSON.stringify({ detail: 'Specified model is not supported' }), { status: 422 }));
    const error = await mgaChat(config, { feature: 'test', messages: [{ role: 'user', content: 'hi' }] }).catch((e) => e);
    expect(error).toBeInstanceOf(MgaError);
    expect(error).toMatchObject({ status: 422, retryable: false });
    expect(error.message).toBe('MGA 422: Specified model is not supported');
    expect(upstreamFetch).toHaveBeenCalledTimes(1);
  });

  it('retries a 503 and then succeeds', async () => {
    vi.useFakeTimers();
    upstreamFetch
      .mockResolvedValueOnce(new Response(JSON.stringify({ detail: 'temporarily unavailable' }), { status: 503 }))
      .mockResolvedValueOnce(completion('OK'));
    const pending = mgaChat(config, { feature: 'test', messages: [{ role: 'user', content: 'hi' }] });
    await vi.advanceTimersByTimeAsync(2000);
    await expect(pending).resolves.toMatchObject({ content: 'OK' });
    expect(upstreamFetch).toHaveBeenCalledTimes(2);
  });

  it('falls back from direct to proxy on a transport failure', async () => {
    upstreamFetch
      .mockRejectedValueOnce(new Error('ENOTFOUND'))
      .mockResolvedValueOnce(completion('OK'));
    const result = await mgaChat(config, { feature: 'test', messages: [{ role: 'user', content: 'hi' }] });
    expect(result.content).toBe('OK');
    expect(upstreamFetch.mock.calls[0][2]).toBe('direct');
    expect(upstreamFetch.mock.calls[1][2]).toBe('proxy');
    expect(logApiCallFailure).toHaveBeenCalled();
  });

  it('rejects an empty completion', async () => {
    upstreamFetch.mockImplementation(async () => completion('   '));
    await expect(mgaChat(config, { feature: 'test', messages: [{ role: 'user', content: 'hi' }] })).rejects.toThrow(/empty completion/);
  });
});

describe('mgaChatJson', () => {
  it('parses JSON, including a fenced block', async () => {
    upstreamFetch.mockResolvedValue(completion('```json\n{"summary":"ok","anomalies":[]}\n```'));
    const { value } = await mgaChatJson<{ summary: string }>(config, { feature: 'test', messages: [{ role: 'user', content: 'hi' }] });
    expect(value.summary).toBe('ok');
  });

  it('throws a MgaError when the answer is prose', async () => {
    upstreamFetch.mockResolvedValue(completion('This is a plain sentence.'));
    await expect(mgaChatJson(config, { feature: 'test', messages: [{ role: 'user', content: 'hi' }] }))
      .rejects.toThrow(/instead of the requested JSON/);
  });
});
