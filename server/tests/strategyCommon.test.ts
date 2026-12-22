import { describe, expect, it } from 'vitest';
import { atr, checkExit, exitSignal, maxChase, targetAtR, type OpenIdea } from '../src/strategies/common.js';
import type { StrategyContext } from '../src/strategies/types.js';
import type { Candle } from '../src/types/market.js';

const c = (high: number, low: number, close: number): Candle => ({
  symbol: 'XAUUSD', timeframe: '5m', openTimeMs: 0, open: close, high, low, close, isClosed: true,
});
const ctx = (price: number, nowMs = 0): StrategyContext => ({
  nowMs, price, closed: null, timeframe: '5m', candles: () => [],
});

describe('strategy common', () => {
  it('computes ATR from true ranges', () => {
    expect(atr([c(10, 8, 9), c(12, 9, 11)], 1)).toBe(3);
    expect(atr([c(10, 8, 9)], 1)).toBeNull();
  });

  it('builds chase and target levels for both sides', () => {
    expect(maxChase('LONG', 100, 96)).toBe(101);
    expect(maxChase('SHORT', 100, 104)).toBe(99);
    expect(targetAtR('LONG', 100, 96, 2.5)).toBe(110);
    expect(targetAtR('SHORT', 100, 104, 2)).toBe(92);
  });

  it('exits on stop, trail, target and time', () => {
    const idea: OpenIdea = { setupKey: 'k', side: 'LONG', entry: 100, stop: 96, initialStop: 96, target: 110, endsAtMs: 1000 };
    expect(checkExit(idea, ctx(96))).toEqual({ reason: 'stop', price: 96 });
    expect(checkExit({ ...idea, stop: 100 }, ctx(99))).toEqual({ reason: 'trail', price: 100 });
    expect(checkExit(idea, ctx(111))).toEqual({ reason: 'target', price: 110 });
    expect(checkExit(idea, ctx(105, 1000))).toEqual({ reason: 'time', price: 105 });
    expect(checkExit(idea, ctx(105, 999))).toBeNull();
    const sig = exitSignal(idea, ctx(110), 'target', 110);
    expect(sig.outcomeR).toBe(2.5);
    expect(sig.stage).toBe('EXIT');
  });
});
