/**
 * Runs a strategy against a MarketStore: one step per just-closed candle, then one for the tick itself.
 * The live service, restart replay and the backtest all go through here.
 */
import { MarketStore } from '../marketStore.js';
import type { Candle, MarketTick, Timeframe } from '../types/market.js';
import type { Signal, Strategy } from './types.js';

export function stepStrategy<P, S>(
  strategy: Strategy<P, S>,
  params: P,
  state: S,
  store: MarketStore,
  tick: MarketTick,
  justClosed: readonly Candle[],
  timeframe: Timeframe,
): { state: S; signals: Signal[] } {
  const signals: Signal[] = [];
  const base = { nowMs: tick.timestampMs, price: tick.price, timeframe, candles: store.candles.bind(store) };
  for (const closed of [...justClosed, null]) {
    const res = strategy.step({ ...base, closed }, params, state);
    state = res.state;
    signals.push(...res.signals);
  }
  return { state, signals };
}

/**
 * Four ticks that walk a closed candle: open, nearer extreme, farther extreme, close
 * (bullish candles go low first, bearish high first). Timestamps stay inside the candle.
 */
export function candleTicks(c: Candle, durationMs: number): MarketTick[] {
  const lowFirst = c.close >= c.open;
  const path = lowFirst ? [c.open, c.low, c.high, c.close] : [c.open, c.high, c.low, c.close];
  const at = [0, 0.25, 0.5, 1].map((f) => c.openTimeMs + Math.min(Math.round(f * durationMs), durationMs - 1));
  return path.map((price, i) => ({ symbol: c.symbol, price, timestampMs: at[i] }));
}

/** Replays 5m candles (oldest first) through a strategy. Used by tests, restart replay and the backtest. */
export function replay<P, S>(
  strategy: Strategy<P, S>,
  params: P,
  candles5m: readonly Candle[],
  opts: { state?: S; store?: MarketStore; timeframe?: Timeframe; onSignals?: (s: Signal[], tick: MarketTick) => void } = {},
): { state: S; signals: Signal[]; store: MarketStore } {
  const store = opts.store ?? new MarketStore(candles5m[0]?.symbol ?? 'XAUUSD');
  let state = opts.state ?? strategy.init();
  const all: Signal[] = [];
  for (const c of candles5m) {
    for (const tick of candleTicks(c, 300_000)) {
      const res = stepStrategy(strategy, params, state, store, tick, store.ingest(tick), opts.timeframe ?? '5m');
      state = res.state;
      if (res.signals.length) {
        all.push(...res.signals);
        opts.onSignals?.(res.signals, tick);
      }
    }
  }
  return { state, signals: all, store };
}
