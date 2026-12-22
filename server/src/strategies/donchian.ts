/**
 * Donchian Breakout: a close beyond the 20-candle channel triggers; the stop trails the 10-candle low (high for
 * shorts) until a tick touches it. No READY (the channel moves every candle) and no target.
 */
import { checkExit, exitSignal, maxChase, TRIGGER_PUSH_MS, type OpenIdea } from './common.js';
import type { Signal, StoreTimeframe, Strategy } from './types.js';

export interface DonchianState {
  open: OpenIdea[]; // at most one per side
}

export const donchian: Strategy<object, DonchianState> = {
  id: 'donchian',
  label: 'Donchian Breakout',
  experimental: false,
  timeframes: ['15m', '1h'],
  defaults: {},
  parseParams: () => ({}),
  init: () => ({ open: [] }),

  step(ctx, _params, prev) {
    const state = structuredClone(prev);
    const signals: Signal[] = [];

    if (ctx.closed === null) {
      state.open = state.open.filter((idea) => {
        const hit = checkExit(idea, ctx);
        if (hit) signals.push(exitSignal(idea, ctx, hit.reason, hit.price));
        return !hit;
      });
      return { state, signals };
    }
    if (ctx.closed.timeframe !== ctx.timeframe) return { state, signals };

    const candles = ctx.candles(ctx.timeframe as StoreTimeframe); // ends with ctx.closed
    if (candles.length < 21) return { state, signals };
    const last10 = candles.slice(-10);
    const low10 = Math.min(...last10.map((c) => c.low));
    const high10 = Math.max(...last10.map((c) => c.high));
    for (const idea of state.open) {
      idea.stop = idea.side === 'LONG' ? Math.max(idea.stop, low10) : Math.min(idea.stop, high10);
    }

    const prior = candles.slice(-21, -1);
    const upper = Math.max(...prior.map((c) => c.high));
    const lower = Math.min(...prior.map((c) => c.low));
    const { close, openTimeMs } = ctx.closed;
    const side = close > upper ? 'LONG' : close < lower ? 'SHORT' : null;
    if (side === null || state.open.some((idea) => idea.side === side)) return { state, signals };

    const long = side === 'LONG';
    const stop = long ? low10 : high10;
    const setupKey = `${new Date(openTimeMs).toISOString()}:${side}`;
    state.open.push({ setupKey, side, entry: close, stop, initialStop: stop, target: null, endsAtMs: null });
    signals.push({
      setupKey,
      stage: 'TRIGGERED',
      side,
      entry: close,
      stop,
      target: null,
      maxChase: maxChase(side, close, stop),
      expiresAtMs: ctx.nowMs + TRIGGER_PUSH_MS,
      atMs: ctx.nowMs,
      reason:
        `Closed at ${close.toFixed(2)}, ${long ? 'above the 20-candle high' : 'below the 20-candle low'} of ` +
        `${(long ? upper : lower).toFixed(2)}. The stop starts at the 10-candle ${long ? 'low' : 'high'} of ` +
        `${stop.toFixed(2)} and trails it; there is no target. Expect many small losses: a few long trends pay for them.`,
    });
    return { state, signals };
  },
};
