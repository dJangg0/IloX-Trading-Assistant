/**
 * Shared candles per symbol for the rule strategies: 5m, 15m, 1h and 1d (17:00 New York boundary).
 * Pure: the caller feeds ticks and vendor history. One store per symbol, however many monitors watch it.
 */
import { bucketOpenMs } from './candleManager.js';
import { tradingDay, tradingDayStartMs } from './sessionClock.js';
import type { StoreTimeframe } from './strategies/types.js';
import type { Candle, MarketTick } from './types/market.js';

export const STORE_TIMEFRAMES: readonly StoreTimeframe[] = ['5m', '15m', '1h', '1d'];

/** History depth kept per timeframe (handoff: ≥ 500 × 5m, 300 × 15m, 300 × 1h; 1h also feeds 251 dailies). */
export const STORE_CAPACITY: Record<StoreTimeframe, number> = { '5m': 600, '15m': 400, '1h': 6000, '1d': 300 };

export function storeBucketOpenMs(ms: number, tf: StoreTimeframe): number {
  return tf === '1d' ? tradingDayStartMs(tradingDay(ms)) : bucketOpenMs(ms, tf);
}

/** Groups closed candles (oldest first) into `tf` buckets. Used to build 1d history from 1h bars. */
export function aggregate(candles: readonly Candle[], tf: StoreTimeframe): Candle[] {
  const out: Candle[] = [];
  for (const c of candles) {
    const open = storeBucketOpenMs(c.openTimeMs, tf);
    const last = out.at(-1);
    if (last && last.openTimeMs === open) {
      last.high = Math.max(last.high, c.high);
      last.low = Math.min(last.low, c.low);
      last.close = c.close;
    } else {
      out.push({ ...c, timeframe: tf, openTimeMs: open, isClosed: true });
    }
  }
  return out;
}

export class MarketStore {
  private closed = new Map<StoreTimeframe, Candle[]>(STORE_TIMEFRAMES.map((tf) => [tf, []]));
  private active = new Map<StoreTimeframe, Candle>();

  constructor(
    readonly symbol: string,
    private readonly capacity: Record<StoreTimeframe, number> = STORE_CAPACITY,
  ) {}

  /** Feeds a tick. Returns candles that just closed, in 5m, 15m, 1h, 1d order. Ticks older than the live bucket are dropped. */
  ingest(tick: MarketTick): Candle[] {
    const justClosed: Candle[] = [];
    for (const tf of STORE_TIMEFRAMES) {
      const bucket = storeBucketOpenMs(tick.timestampMs, tf);
      const a = this.active.get(tf);
      if (a && bucket < a.openTimeMs) continue;
      if (a && bucket === a.openTimeMs) {
        a.high = Math.max(a.high, tick.price);
        a.low = Math.min(a.low, tick.price);
        a.close = tick.price;
        continue;
      }
      if (a) {
        const done = { ...a, isClosed: true };
        this.push(tf, done);
        justClosed.push(done);
      }
      const p = tick.price;
      this.active.set(tf, { symbol: this.symbol, timeframe: tf, openTimeMs: bucket, open: p, high: p, low: p, close: p, isClosed: false });
    }
    return justClosed;
  }

  /**
   * Replaces closed history for `tf` (warm-up, reconnect, partial-candle repair). Setting 1h also rebuilds 1d,
   * except the live trading day. Candles at or after the live bucket are ignored.
   */
  setHistory(tf: Exclude<StoreTimeframe, '1d'>, candles: readonly Candle[]): void {
    this.replace(tf, candles);
    if (tf === '1h') {
      const hourly = this.closed.get('1h')!;
      const last = hourly.at(-1);
      // Keep only finished days, and drop the first: the history window cuts it off.
      const today = last ? storeBucketOpenMs(last.openTimeMs + 3_600_000, '1d') : 0;
      this.replace('1d', aggregate(hourly, '1d').slice(1).filter((d) => d.openTimeMs < today));
    }
  }

  candles(tf: StoreTimeframe): readonly Candle[] {
    return this.closed.get(tf)!;
  }

  activeCandle(tf: StoreTimeframe): Candle | null {
    const a = this.active.get(tf);
    return a ? { ...a } : null;
  }

  private replace(tf: StoreTimeframe, candles: readonly Candle[]): void {
    const cutoff = this.active.get(tf)?.openTimeMs ?? Number.POSITIVE_INFINITY;
    const byOpen = new Map<number, Candle>();
    for (const c of [...candles].sort((x, y) => x.openTimeMs - y.openTimeMs)) {
      if (c.isClosed && c.openTimeMs < cutoff) byOpen.set(c.openTimeMs, { ...c, timeframe: tf });
    }
    this.closed.set(tf, [...byOpen.values()].slice(-this.capacity[tf]));
  }

  private push(tf: StoreTimeframe, c: Candle): void {
    const list = this.closed.get(tf)!;
    if (list.at(-1)?.openTimeMs === c.openTimeMs) list[list.length - 1] = c;
    else list.push(c);
    if (list.length > this.capacity[tf]) list.splice(0, list.length - this.capacity[tf]);
  }
}
