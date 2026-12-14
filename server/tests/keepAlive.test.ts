import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { startKeepAlive } from '../src/keepAlive.js';

const quiet = { info: () => {}, warn: () => {} };

describe('startKeepAlive', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('pings /api/health on every interval until stopped', async () => {
    const fetchFn = vi.fn(async () => new Response('{}', { status: 200 }));
    const stop = startKeepAlive({
      baseUrl: 'https://bandalert.onrender.com',
      intervalMs: 10 * 60_000,
      fetchFn: fetchFn as unknown as typeof fetch,
      log: quiet,
    });

    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(fetchFn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(String((fetchFn.mock.calls[0] as unknown[])[0])).toBe('https://bandalert.onrender.com/api/health');
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(fetchFn).toHaveBeenCalledTimes(3);

    stop();
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it('survives failed pings', async () => {
    const warn = vi.fn();
    const fetchFn = vi.fn(async () => {
      throw new Error('network down');
    });
    const stop = startKeepAlive({
      baseUrl: 'https://x.example',
      intervalMs: 1000,
      fetchFn: fetchFn as unknown as typeof fetch,
      log: { info: () => {}, warn },
    });
    await vi.advanceTimersByTimeAsync(2000);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(2);
    stop();
  });
});

describe('keep-alive config', () => {
  const base = { CLERK_SECRET_KEY: 'sk', VAPID_PUBLIC_KEY: 'p', VAPID_PRIVATE_KEY: 'k' };

  it('is off locally and on by default on Render', () => {
    expect(loadConfig(base).keepAlive).toBeNull();
    expect(loadConfig({ ...base, RENDER_EXTERNAL_URL: 'https://a.onrender.com' }).keepAlive).toEqual({
      baseUrl: 'https://a.onrender.com',
      intervalMs: 600_000,
    });
  });

  it('parses the symbol allowlist and live-symbol cap', () => {
    expect(loadConfig(base).maxLiveSymbols).toBe(0);
    expect(loadConfig({ ...base, FEED_ADAPTER: 'sifting', SIFTING_API_KEY: 'k' }).maxLiveSymbols).toBe(5);
    expect(loadConfig({ ...base, FEED_ADAPTER: 'sifting', SIFTING_API_KEY: 'k', MAX_LIVE_SYMBOLS: '0' }).maxLiveSymbols).toBe(0);
    expect(loadConfig({ ...base, ALLOWED_SYMBOLS: ' xauusd, XAGUSD ,' }).allowedSymbols).toEqual(['XAUUSD', 'XAGUSD']);
  });

  it('can be overridden or disabled', () => {
    const render = { ...base, RENDER_EXTERNAL_URL: 'https://a.onrender.com' };
    expect(loadConfig({ ...render, KEEPALIVE_URL: 'off' }).keepAlive).toBeNull();
    expect(loadConfig({ ...render, KEEPALIVE_URL: 'https://b.example', KEEPALIVE_INTERVAL_MIN: '5' }).keepAlive).toEqual({
      baseUrl: 'https://b.example',
      intervalMs: 300_000,
    });
    expect(() => loadConfig({ ...render, KEEPALIVE_INTERVAL_MIN: '15' })).toThrow(/under 15/);
  });
});
