/** Trend tag shown on every alert. Informational only: it never blocks a signal. */
import type { Candle } from '../types/market.js';
import type { Side } from './types.js';

const LOOKBACKS = [20, 60, 120, 250];

/** Mean of ±1 comparing the last daily close with the closes 20, 60, 120 and 250 days earlier. Null below 251 dailies. */
export function trendScore(daily: readonly Candle[]): number | null {
  if (daily.length < 251) return null;
  const last = daily.length - 1;
  const votes = LOOKBACKS.map((n) => (daily[last].close > daily[last - n].close ? 1 : -1));
  return votes.reduce((a, b) => a + b, 0) / LOOKBACKS.length;
}

export function trendLabel(side: Side, score: number | null): 'With trend' | 'Against trend' | 'Mixed trend' | null {
  if (score === null) return null;
  if (score === 0) return 'Mixed trend';
  return score > 0 === (side === 'LONG') ? 'With trend' : 'Against trend';
}
