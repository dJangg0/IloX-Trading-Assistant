import { describe, expect, it } from 'vitest';
import { trendLabel, trendScore } from '../src/strategies/trendTag.js';
import type { Candle } from '../src/types/market.js';

const daily = (closes: number[]): Candle[] =>
  closes.map((close, i) => ({ symbol: 'XAUUSD', timeframe: '1d', openTimeMs: i, open: close, high: close, low: close, close, isClosed: true }));

/** 251 closes, all 100, with the given closes at "n days before the last" and the last close. */
const series = (last: number, back: Record<number, number> = {}): Candle[] =>
  daily(Array.from({ length: 251 }, (_, i) => (i === 250 ? last : (back[250 - i] ?? 100))));

describe('trendScore', () => {
  it('needs 251 daily candles', () => {
    expect(trendScore(series(101).slice(1))).toBeNull();
    expect(trendScore(series(101))).toBe(1);
  });

  it('averages +1 / −1 votes against 20, 60, 120 and 250 days back', () => {
    expect(trendScore(series(99))).toBe(-1);
    expect(trendScore(series(101, { 20: 102 }))).toBe(0.5);
    expect(trendScore(series(101, { 20: 102, 250: 105 }))).toBe(0);
  });

  it('scores an exact tie as −1', () => {
    expect(trendScore(series(100))).toBe(-1);
  });
});

describe('trendLabel', () => {
  it('labels with, against and mixed', () => {
    expect(trendLabel('LONG', 0.5)).toBe('With trend');
    expect(trendLabel('SHORT', -1)).toBe('With trend');
    expect(trendLabel('LONG', -0.5)).toBe('Against trend');
    expect(trendLabel('SHORT', 1)).toBe('Against trend');
    expect(trendLabel('LONG', 0)).toBe('Mixed trend');
    expect(trendLabel('SHORT', null)).toBeNull();
  });
});
