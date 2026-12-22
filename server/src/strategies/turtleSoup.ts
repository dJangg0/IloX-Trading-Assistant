/**
 * Turtle Soup (Connors and Raschke): fade a failed break of the 20-day low (high for shorts). Daily candles end at
 * 17:00 New York. READY when today trades beyond an old 20-day extreme, TRIGGERED when it trades back through the
 * entry the same day, then the stop trails each finished day's low until a 6-trading-day time exit.
 */
import { addDays, tradingDay, tradingDayStartMs } from '../sessionClock.js';
import type { Candle } from '../types/market.js';
import { atr, checkExit, dir, exitSignal, maxChase, type OpenIdea } from './common.js';
import type { Side, Signal, StrategyContext, Strategy } from './types.js';

const ENTRY_ATR = 0.02; // † handoff starting value
const STOP_OFFSET = 0.1; // † dollars beyond today's extreme
const HOLD_DAYS = 6; // † trading days, the trigger day counts as the first

interface Pending {
  setupKey: string;
  side: Side;
  entry: number;
  stop: number; // provisional stop from READY
  triggered: boolean;
}

export interface TurtleSoupState {
  day: string | null; // trading day the fields below belong to
  low: number | null; // today's extremes from ticks
  high: number | null;
  pending: Pending[]; // today's READY setups, at most one per side
  open: OpenIdea[];
}

/** Lowest low (long) or highest high (short) of the last 20 completed days, if it is not from the most recent 3. */
function reference(daily: readonly Candle[], side: Side): number | null {
  if (daily.length < 20) return null;
  const points = daily.slice(-20).map((c) => (side === 'LONG' ? c.low : c.high));
  const ref = side === 'LONG' ? Math.min(...points) : Math.max(...points);
  return points.lastIndexOf(ref) < 17 ? ref : null;
}

/** `day` plus `n` weekday trading days. shortcut: holidays count as trading days, upgrade if time exits land on them. */
function addTradingDays(day: string, n: number): string {
  while (n > 0) {
    day = addDays(day, 1);
    const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
    if (weekday !== 0 && weekday !== 6) n--;
  }
  return day;
}

const words = (side: Side) =>
  side === 'LONG'
    ? { extreme: 'low', beyond: 'below', back: 'up', order: 'buy', offset: 'less' }
    : { extreme: 'high', beyond: 'above', back: 'down', order: 'sell', offset: 'plus' };

function cancelled(p: Pending, ctx: StrategyContext): Signal {
  return {
    setupKey: p.setupKey,
    stage: 'CANCELLED',
    side: p.side,
    entry: p.entry,
    stop: p.stop,
    target: null,
    maxChase: maxChase(p.side, p.entry, p.stop),
    expiresAtMs: ctx.nowMs,
    atMs: ctx.nowMs,
    reason: `No trigger before the 17:00 New York close. Remove the pending ${words(p.side).order} stop at ${p.entry.toFixed(2)}.`,
  };
}

export const turtleSoup: Strategy<object, TurtleSoupState> = {
  id: 'turtle_soup',
  label: 'Turtle Soup',
  experimental: true,
  timeframes: ['5m'],
  defaults: {},
  parseParams: () => ({}),
  init: () => ({ day: null, low: null, high: null, pending: [], open: [] }),

  step(ctx, _params, prev) {
    const state = structuredClone(prev);
    const signals: Signal[] = [];

    const today = tradingDay(ctx.nowMs);
    if (state.day !== today) {
      for (const p of state.pending) if (!p.triggered) signals.push(cancelled(p, ctx));
      Object.assign(state, { day: today, low: null, high: null, pending: [] });
    }

    if (ctx.closed?.timeframe === '1d') {
      const { low, high } = ctx.closed;
      for (const idea of state.open) {
        idea.stop = idea.side === 'LONG' ? Math.max(idea.stop, low) : Math.min(idea.stop, high);
      }
    }
    if (ctx.closed !== null) return { state, signals };

    state.low = Math.min(state.low ?? ctx.price, ctx.price);
    state.high = Math.max(state.high ?? ctx.price, ctx.price);
    const extreme = (side: Side) => (side === 'LONG' ? state.low! : state.high!);

    state.open = state.open.filter((idea) => {
      const hit = checkExit(idea, ctx);
      if (hit) signals.push(exitSignal(idea, ctx, hit.reason, hit.price));
      return !hit;
    });

    for (const p of state.pending) {
      if (p.triggered || dir(p.side) * (ctx.price - p.entry) < 0) continue;
      p.triggered = true;
      const stop = extreme(p.side) - dir(p.side) * STOP_OFFSET;
      const endsAtMs = tradingDayStartMs(addTradingDays(today, HOLD_DAYS));
      const w = words(p.side);
      state.open.push({ setupKey: p.setupKey, side: p.side, entry: p.entry, stop, initialStop: stop, target: null, endsAtMs });
      signals.push({
        setupKey: p.setupKey,
        stage: 'TRIGGERED',
        side: p.side,
        entry: p.entry,
        stop,
        target: null,
        maxChase: maxChase(p.side, p.entry, stop),
        expiresAtMs: endsAtMs,
        atMs: ctx.nowMs,
        reason:
          `Price traded back ${w.back} through ${p.entry.toFixed(2)} after the failed break. The stop is today's ` +
          `${w.extreme} ${w.offset} 0.10 at ${stop.toFixed(2)} and trails each day's ` +
          `${w.extreme}; the idea ends after ${HOLD_DAYS} trading days.`,
      });
    }

    const daily = ctx.candles('1d');
    const dailyAtr = atr(daily, 14);
    if (dailyAtr === null) return { state, signals };
    for (const side of ['LONG', 'SHORT'] as const) {
      if (state.pending.some((p) => p.side === side)) continue;
      const ref = reference(daily, side);
      if (ref === null || dir(side) * (ref - ctx.price) <= 0) continue;
      const entry = ref + dir(side) * ENTRY_ATR * dailyAtr;
      const stop = extreme(side) - dir(side) * STOP_OFFSET;
      const setupKey = `${today}:${side}`;
      const w = words(side);
      state.pending.push({ setupKey, side, entry, stop, triggered: false });
      signals.push({
        setupKey,
        stage: 'READY',
        side,
        entry,
        stop,
        target: null,
        maxChase: maxChase(side, entry, stop),
        expiresAtMs: tradingDayStartMs(addDays(today, 1)),
        atMs: ctx.nowMs,
        reason:
          `Price broke ${w.beyond} the 20-day ${w.extreme} of ${ref.toFixed(2)}. Place a ${w.order} ` +
          `stop at ${entry.toFixed(2)} if it trades back ${w.back} today; the stop at ${stop.toFixed(2)} is provisional ` +
          `until it triggers.`,
      });
    }
    return { state, signals };
  },
};
