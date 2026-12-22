/** Helpers shared by the rule strategies. Pure. */
import type { Candle } from '../types/market.js';
import type { ExitReason, Side, Signal, StrategyContext } from './types.js';

export const CHASE_R = 0.25;
export const BUFFER_ATR = 0.1;
export const TRIGGER_PUSH_MS = 5 * 60_000;

/** Mean true range of the last `period` candles, or null when there are not enough (needs period + 1). */
export function atr(candles: readonly Candle[], period = 14): number | null {
  if (candles.length < period + 1) return null;
  let sum = 0;
  for (let i = candles.length - period; i < candles.length; i++) {
    const c = candles[i];
    const prevClose = candles[i - 1].close;
    sum += Math.max(c.high - c.low, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose));
  }
  return sum / period;
}

/** Default breakout buffer: 0.10 × ATR(14). */
export function buffer(candles: readonly Candle[]): number | null {
  const a = atr(candles, 14);
  return a === null ? null : BUFFER_ATR * a;
}

export const dir = (side: Side): 1 | -1 => (side === 'LONG' ? 1 : -1);
export const opposite = (side: Side): Side => (side === 'LONG' ? 'SHORT' : 'LONG');

/** Entry ± 0.25R in the trade's direction. */
export function maxChase(side: Side, entry: number, stop: number): number {
  return entry + dir(side) * CHASE_R * Math.abs(entry - stop);
}

/** Target `r` multiples of risk away from entry. */
export function targetAtR(side: Side, entry: number, stop: number, r: number): number {
  return entry + dir(side) * r * Math.abs(entry - stop);
}

/** An idea after TRIGGERED, kept in strategy state until EXIT. */
export interface OpenIdea {
  setupKey: string;
  side: Side;
  entry: number;
  stop: number; // current (possibly trailed) stop
  initialStop: number; // defines R
  target: number | null;
  endsAtMs: number | null; // time exit, null = none
}

export function outcomeR(idea: OpenIdea, exitPrice: number): number {
  const r = Math.abs(idea.entry - idea.initialStop);
  return r > 0 ? (dir(idea.side) * (exitPrice - idea.entry)) / r : 0;
}

/**
 * Tick check of an open idea against its stop, target and time exit. Call on ticks (`ctx.closed === null`).
 * Exit price is the level itself, not the tick.
 * shortcut: gaps through a stop are filled at the stop, upgrade if backtests show large weekend gaps.
 */
export function checkExit(idea: OpenIdea, ctx: StrategyContext): { reason: ExitReason; price: number } | null {
  const d = dir(idea.side);
  if (d * (ctx.price - idea.stop) <= 0) {
    return { reason: idea.stop === idea.initialStop ? 'stop' : 'trail', price: idea.stop };
  }
  if (idea.target !== null && d * (ctx.price - idea.target) >= 0) return { reason: 'target', price: idea.target };
  if (idea.endsAtMs !== null && ctx.nowMs >= idea.endsAtMs) return { reason: 'time', price: ctx.price };
  return null;
}

export function exitSignal(idea: OpenIdea, ctx: StrategyContext, reason: ExitReason, price: number): Signal {
  const r = outcomeR(idea, price);
  const words: Record<ExitReason, string> = {
    stop: 'hit its stop',
    target: 'hit its target',
    trail: 'hit its trailing stop',
    time: 'reached its time limit',
  };
  return {
    setupKey: idea.setupKey,
    stage: 'EXIT',
    side: idea.side,
    entry: idea.entry,
    stop: idea.stop,
    target: idea.target,
    maxChase: maxChase(idea.side, idea.entry, idea.initialStop),
    expiresAtMs: ctx.nowMs,
    atMs: ctx.nowMs,
    reason: `The ${idea.side === 'LONG' ? 'long' : 'short'} idea ${words[reason]} at ${price.toFixed(2)} (${r >= 0 ? '+' : ''}${r.toFixed(2)}R). Close it if you took it.`,
    exitReason: reason,
    exitPrice: price,
    outcomeR: r,
  };
}
