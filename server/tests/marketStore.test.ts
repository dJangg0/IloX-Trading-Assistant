import { describe, expect, it } from 'vitest';
import { MarketStore } from '../src/marketStore.js';
import { candleTicks, replay } from '../src/strategies/driver.js';
import type { Strategy } from '../src/strategies/types.js';
import type { Candle } from '../src/types/market.js';

const H = 3_600_000;
const bar = (openTimeMs: number, o: number, h: number, l: number, c: number, timeframe: Candle['timeframe'] = '5m'): Candle => ({
  symbol: 'XAUUSD', timeframe, openTimeMs, open: o, high: h, low: l, close: c, isClosed: true,
});

describe('MarketStore', () => {
  it('builds 5m/15m/1h from ticks and closes them in order', () => {
    const s = new MarketStore('XAUUSD');
    const t0 = Date.parse('2026-12-22T10:00:00Z');
    s.ingest({ symbol: 'XAUUSD', price: 100, timestampMs: t0 });
    s.ingest({ symbol: 'XAUUSD', price: 105, timestampMs: t0 + 60_000 });
    const closed = s.ingest({ symbol: 'XAUUSD', price: 101, timestampMs: t0 + H });
    expect(closed.map((c) => c.timeframe)).toEqual(['5m', '15m', '1h']);
    expect(s.candles('1h')[0]).toMatchObject({ open: 100, high: 105, low: 100, close: 105 });
  });

  it('closes the daily candle at 17:00 New York, across DST', () => {
    const s = new MarketStore('XAUUSD');
    s.ingest({ symbol: 'XAUUSD', price: 100, timestampMs: Date.parse('2026-12-22T21:59:00Z') });
    const closed = s.ingest({ symbol: 'XAUUSD', price: 101, timestampMs: Date.parse('2026-12-22T22:00:00Z') });
    expect(closed.at(-1)?.timeframe).toBe('1d');
    expect(s.candles('1d')[0].openTimeMs).toBe(Date.parse('2026-12-21T22:00:00Z'));
  });

  it('derives 1d history from 1h bars, keeping only whole days', () => {
    const s = new MarketStore('XAUUSD');
    const start = Date.parse('2026-07-01T12:00:00Z'); // EDT: day boundary 21:00Z
    const hourly = Array.from({ length: 48 }, (_, i) => bar(start + i * H, 100 + i, 101 + i, 99 + i, 100.5 + i, '1h'));
    s.setHistory('1h', hourly);
    const d = s.candles('1d');
    expect(d).toHaveLength(1); // first day cut off, last day still open
    expect(new Date(d[0].openTimeMs).toISOString()).toBe('2026-07-01T21:00:00.000Z');
    expect(d[0]).toMatchObject({ open: 109, low: 108 });
  });
});

describe('driver', () => {
  it('walks bullish candles low-first and bearish high-first', () => {
    expect(candleTicks(bar(0, 10, 12, 9, 11), 300_000).map((t) => t.price)).toEqual([10, 9, 12, 11]);
    expect(candleTicks(bar(0, 10, 12, 9, 9.5), 300_000).map((t) => t.price)).toEqual([10, 12, 9, 9.5]);
  });

  it('steps once per closed candle and once per tick', () => {
    const calls: (string | null)[] = [];
    const probe: Strategy<object, number> = {
      id: 'orb', label: 'probe', experimental: false, timeframes: ['5m'], defaults: {},
      parseParams: () => ({}), init: () => 0,
      step: (ctx, _p, n) => { calls.push(ctx.closed?.timeframe ?? null); return { state: n + 1, signals: [] }; },
    };
    const t0 = Date.parse('2026-12-22T10:00:00Z');
    const { state } = replay(probe, {}, [bar(t0, 1, 2, 0.5, 1.5), bar(t0 + 300_000, 1.5, 2, 1, 1.8)]);
    expect(calls.filter((c) => c === '5m')).toHaveLength(1);
    expect(state).toBe(9); // 8 ticks + 1 close
  });
});
