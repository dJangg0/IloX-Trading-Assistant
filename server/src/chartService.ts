import { DEFAULT_BB_PERIOD, DEFAULT_BB_STD_DEV, rollingBands, type Direction, type FsmState } from './bollingerEngine.js';
import { bucketOpenMs } from './candleManager.js';
import type { Repo } from './db.js';
import type { FeedStatus, LiveTail, MonitorView } from './monitorService.js';
import { TIMEFRAME_MS, type Candle, type IMarketFeedAdapter, type Timeframe } from './types/market.js';

/** Floor on the history cache lifetime, so short timeframes (1m) don't spend the vendor quota every minute. */
const HISTORY_MIN_TTL_MS = 5 * 60_000;
/** The symbol is caller-chosen, so the shared vendor-history cache must be bounded. */
export const HISTORY_CACHE_MAX = 64;

export interface ChartCandle {
  time: number; // UTC seconds (lightweight-charts convention)
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface ChartBand {
  time: number;
  upper: number;
  middle: number;
  lower: number;
}

export interface ChartAlert {
  id: string;
  time: number;
  direction: Direction;
  price: number;
}

export interface ChartResponse {
  symbol: string;
  timeframe: Timeframe;
  asOf: number;
  /** True when vendor history could not be refreshed and a cached copy was served. */
  historyStale: boolean;
  /** No monitor on this symbol yet: candles built from live ticks only, no vendor history (no API cost). */
  liveOnly: boolean;
  candles: ChartCandle[];
  bands: ChartBand[];
  triggers: {
    monitorId: string;
    reversionPct: number;
    fsmState: FsmState;
    tBull: number | null;
    tBear: number | null;
  } | null;
  alerts: ChartAlert[];
  live: { price: number | null; feedStatus: FeedStatus };
}

export interface ChartDeps {
  adapter: IMarketFeedAdapter;
  repo: Repo;
  live: (userId: string, symbol: string, timeframe: Timeframe) => LiveTail;
  now?: () => number;
}

interface CacheEntry {
  candles: Candle[];
  requested: number;
  expiresAt: number;
}

/**
 * Builds the chart payload: vendor history merged with the live tail (for monitored pairs), Bollinger
 * bands over the merged series, the monitor's trigger levels, and alert markers. Bands use the caller's own
 * monitor settings for the pair (default 20 / 2σ when they have none), so the chart shows what the engine
 * evaluates for them. Vendor history is market data and is shared between users; markers are per user.
 */
export class ChartService {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inflight = new Map<string, Promise<Candle[]>>();
  private readonly now: () => number;

  constructor(private readonly deps: ChartDeps) {
    this.now = deps.now ?? (() => Date.now());
  }

  async getChart(userId: string, symbol: string, timeframe: Timeframe, limit: number): Promise<ChartResponse> {
    const live = this.deps.live(userId, symbol, timeframe);
    const period = live.monitor?.bbPeriod ?? DEFAULT_BB_PERIOD;
    const k = live.monitor?.bbStdDev ?? DEFAULT_BB_STD_DEV;

    // Fetch extra history so the first displayed candle already has a full window.
    // Streamed symbols keep their own history (seeded once, extended by ticks), so polling costs no vendor calls.
    // Otherwise vendor history loads only for a pair the user monitors; ticks alone are free.
    const { candles: history, stale } = live.tape
      ? { candles: live.tape, stale: false }
      : live.hasMonitor
        ? await this.history(symbol, timeframe, limit + period)
        : { candles: [], stale: false };
    const merged = mergeSeries(history, live);

    const bands = rollingBands(
      merged.map((c) => c.close),
      period,
      k,
    );

    const start = Math.max(0, merged.length - limit);
    const shown = merged.slice(start);
    const firstShownMs = shown[0]?.openTimeMs ?? Number.POSITIVE_INFINITY;

    const bandSeries: ChartBand[] = [];
    for (let i = start; i < merged.length; i++) {
      const b = bands[i];
      if (b) bandSeries.push({ time: toSec(merged[i].openTimeMs), upper: b.upper, middle: b.middle, lower: b.lower });
    }

    return {
      symbol,
      timeframe,
      asOf: this.now(),
      historyStale: stale,
      liveOnly: !live.tape && !live.hasMonitor,
      candles: shown.map((c) => ({
        time: toSec(c.openTimeMs),
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      })),
      bands: bandSeries,
      triggers: live.monitor ? triggersOf(live.monitor) : null,
      alerts: this.alertsFor(userId, symbol, timeframe, firstShownMs),
      live: { price: live.price, feedStatus: live.feedStatus },
    };
  }

  /** Cached vendor history. Concurrent requests share one fetch. Falls back to stale data if the vendor fails. */
  private async history(symbol: string, timeframe: Timeframe, count: number): Promise<{ candles: Candle[]; stale: boolean }> {
    const key = `${symbol}|${timeframe}`;
    const cached = this.cache.get(key);
    if (cached && cached.requested >= count && this.now() < cached.expiresAt) {
      return { candles: cached.candles, stale: false };
    }

    let pending = this.inflight.get(key);
    if (!pending) {
      pending = this.deps.adapter
        .fetchHistoricalCandles(symbol, timeframe, count)
        .then((candles) => {
          this.cache.delete(key);
          // Vendor history is closed candles only, so it can't change before the next candle closes.
          const now = this.now();
          const nextClose = bucketOpenMs(now, timeframe) + TIMEFRAME_MS[timeframe];
          this.cache.set(key, { candles, requested: count, expiresAt: Math.max(nextClose, now + HISTORY_MIN_TTL_MS) });
          while (this.cache.size > HISTORY_CACHE_MAX) {
            const oldest = this.cache.keys().next().value;
            if (oldest === undefined) break;
            this.cache.delete(oldest);
          }
          return candles;
        })
        .finally(() => this.inflight.delete(key));
      this.inflight.set(key, pending);
    }

    try {
      return { candles: await pending, stale: false };
    } catch (err) {
      if (cached) return { candles: cached.candles, stale: true };
      throw err;
    }
  }

  private alertsFor(userId: string, symbol: string, timeframe: Timeframe, fromMs: number): ChartAlert[] {
    return this.deps.repo
      .listAlertsFor(userId, symbol, timeframe, 200)
      .map((a) => ({
        id: a.id,
        time: toSec(bucketOpenMs(parseSqliteUtc(a.createdAt), timeframe)),
        direction: a.direction,
        price: a.triggerPrice,
      }))
      .filter((a) => a.time * 1000 >= fromMs)
      .sort((x, y) => x.time - y.time);
  }
}

/**
 * Joins vendor history with the live tail. For monitored pairs, tick-built candles replace vendor candles
 * from the tail's first open time onward, so the chart matches what the engine saw.
 */
export function mergeSeries(history: readonly Candle[], tail: Pick<LiveTail, 'closed' | 'active'>): Candle[] {
  const tailCandles = [...tail.closed, ...(tail.active ? [tail.active] : [])];
  if (tailCandles.length === 0) return [...history].sort((a, b) => a.openTimeMs - b.openTimeMs);

  const tailStart = tailCandles[0].openTimeMs;
  const base = history.filter((c) => c.openTimeMs < tailStart).sort((a, b) => a.openTimeMs - b.openTimeMs);
  return [...base, ...tailCandles];
}

function triggersOf(m: MonitorView): NonNullable<ChartResponse['triggers']> {
  return { monitorId: m.id, reversionPct: m.reversionPct, fsmState: m.fsmState, tBull: m.tBull, tBear: m.tBear };
}

function toSec(ms: number): number {
  return Math.floor(ms / 1000);
}

/** SQLite CURRENT_TIMESTAMP is "YYYY-MM-DD HH:MM:SS" in UTC with no zone marker. */
function parseSqliteUtc(s: string): number {
  const iso = s.includes('T') ? s : `${s.replace(' ', 'T')}Z`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

