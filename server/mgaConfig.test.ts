import { describe, expect, it } from 'vitest';
import { describeMgaConfig, readMgaConfig } from './mgaConfig';

const BASE = {
  MGA_BASE_URL: 'https://chat.example.test/api/v2/',
  MGA_ACCESS_TOKEN: 'token-value',
  MGA_DEFAULT_MODEL: 'deepseek-v4-flash-0731',
  MGA_IMAGE_MODEL: 'qwen3.8-max',
};

describe('readMgaConfig', () => {
  it('returns null when the feature is not configured', () => {
    expect(readMgaConfig({})).toBeNull();
    expect(readMgaConfig({ MGA_BASE_URL: BASE.MGA_BASE_URL })).toBeNull();
    expect(readMgaConfig({ MGA_ACCESS_TOKEN: BASE.MGA_ACCESS_TOKEN })).toBeNull();
    expect(readMgaConfig({ ...BASE, MGA_ACCESS_TOKEN: '  ' })).toBeNull();
  });

  it('trims values and removes the trailing slash from the base URL', () => {
    expect(readMgaConfig({ ...BASE, MGA_BASE_URL: ' https://chat.example.test/api/v2/ ', MGA_ACCESS_TOKEN: ' t ' }))
      .toEqual({
        baseUrl: 'https://chat.example.test/api/v2',
        accessToken: 't',
        defaultModel: 'deepseek-v4-flash-0731',
        imageModel: 'qwen3.8-max',
        receiptPages: 20,
      });
  });

  it('defaults to every extractable page and reads MGA_RECEIPT_PAGES', () => {
    expect(readMgaConfig(BASE)?.receiptPages).toBe(20);
    expect(readMgaConfig({ ...BASE, MGA_RECEIPT_PAGES: '3' })?.receiptPages).toBe(3);
    expect(readMgaConfig({ ...BASE, MGA_RECEIPT_PAGES: '20' })?.receiptPages).toBe(20);
    for (const bad of ['0', '21', 'abc', '1.5']) {
      expect(() => readMgaConfig({ ...BASE, MGA_RECEIPT_PAGES: bad })).toThrow(/MGA_RECEIPT_PAGES/);
    }
  });

  it('treats a missing image model as text-only rather than an error', () => {
    const config = readMgaConfig({ ...BASE, MGA_IMAGE_MODEL: '' });
    expect(config?.imageModel).toBe('');
  });

  it('rejects a malformed base URL and a missing default model', () => {
    expect(() => readMgaConfig({ ...BASE, MGA_BASE_URL: 'chat.example.test/api/v2' })).toThrow(/MGA_BASE_URL/);
    expect(() => readMgaConfig({ ...BASE, MGA_BASE_URL: 'ftp://host/api' })).toThrow(/http/);
    expect(() => readMgaConfig({ ...BASE, MGA_DEFAULT_MODEL: '' })).toThrow(/MGA_DEFAULT_MODEL/);
  });

  it('never exposes the token in the status description', () => {
    const config = readMgaConfig(BASE)!;
    const status = describeMgaConfig(config);
    expect(status).toMatchObject({ configured: true, defaultModel: 'deepseek-v4-flash-0731', imageModel: 'qwen3.8-max', receiptPages: 20 });
    expect(JSON.stringify(status)).not.toContain('token-value');
    expect(describeMgaConfig(null)).toEqual({ configured: false });
  });
});