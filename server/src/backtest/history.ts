/** Backtest history: Sifting paging, CSV import and the Phase 0 depth check. Used by scripts/fetch-history.ts. */
import { SIFTING_REST_BASE } from '../adapters/siftingFeedAdapter.js';
import { tradingDay } from '../sessionClock.js';
import { TIMEFRAME_MS, type Candle, type Timeframe } from '../types/market.js';

const DAY_MS = 86_400_000;
const PAGE_LIMIT = 2000;

export interface FetchBarsOptions {
  apiKey: string;
  symbol: string;
  timeframe: '5m' | '1h';
  startMs: number;
  maxPages: number;
  nowMs: number;
  fetch?: typeof fetch;
  /** Called before each request; the script uses it to pace calls under 60/min. */
  beforeCall?: () => Promise<void>;
}

/**
 * Pages forward (order=asc, next_cursor) from `startMs`, like the adapter's private fetchBarsAsc, but with a
 * caller-set page cap and a restart from `earliest` when Sifting says the start is before its history.
 */
export async function fetchSiftingBars(opts: FetchBarsOptions): Promise<{ candles: Candle[]; calls: number; capped: boolean }> {
  const fetchImpl = opts.fetch ?? fetch;
  const byOpen = new Map<number, Candle>();
  let startMs = opts.startMs;
  let cursor: string | undefined;
  let calls = 0;
  let restarted = false;
  while (calls < opts.maxPages) {
    const url = new URL(`/v1/hist/commodities/${encodeURIComponent(opts.symbol)}/bars`, SIFTING_REST_BASE);
    url.searchParams.set('start', new Date(startMs).toISOString());
    url.searchParams.set('interval', opts.timeframe);
    url.searchParams.set('order', 'asc');
    url.searchParams.set('limit', String(PAGE_LIMIT));
    if (cursor) url.searchParams.set('cursor', cursor);
    await opts.beforeCall?.();
    calls++;
    const res = await fetchImpl(url, { headers: { 'X-API-Key': opts.apiKey, 'Accept-Encoding': 'gzip' } });
    const body = (await res.json().catch(() => ({}))) as {
      data?: { t: number; o: number; h: number; l: number; c: number }[];
      meta?: { next_cursor?: string };
      error?: string;
      earliest?: string;
    };
    if (res.status === 422 && body.earliest && !restarted) {
      restarted = true;
      startMs = Date.parse(body.earliest);
      cursor = undefined;
      continue;
    }
    if (!res.ok) throw new Error(`Sifting bars request failed: HTTP ${res.status}${body.error ? ` (${body.error})` : ''}`);
    for (const b of body.data ?? []) {
      // Drop the bar still forming.
      if (!Number.isFinite(b.t) || b.t + TIMEFRAME_MS[opts.timeframe] > opts.nowMs) continue;
      byOpen.set(b.t, { symbol: opts.symbol, timeframe: opts.timeframe, openTimeMs: b.t, open: b.o, high: b.h, low: b.l, close: b.c, isClosed: true });
    }
    cursor = body.meta?.next_cursor;
    if (!cursor) return { candles: sorted(byOpen), calls, capped: false };
  }
  return { candles: sorted(byOpen), calls, capped: true };
}

/**
 * Parses `time,open,high,low,close` CSV (extra columns ignored; header optional, matched by name when present).
 * Time is ISO (no zone = UTC) or epoch ms (epoch seconds are accepted too). Returns candles oldest first, deduped.
 */
export function parseCandleCsv(text: string, symbol: string, timeframe: Timeframe): Candle[] {
  const rows = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => l.split(',').map((f) => f.trim()));
  let idx = [0, 1, 2, 3, 4];
  if (rows[0] && /time/i.test(rows[0][0] ?? '')) {
    const head = rows.shift()!.map((h) => h.toLowerCase());
    idx = ['time', 'open', 'high', 'low', 'close'].map((name) => {
      const i = head.findIndex((h) => h === name || (name === 'time' && /time|date/.test(h)));
      if (i < 0) throw new Error(`CSV header has no "${name}" column`);
      return i;
    });
  }
  const byOpen = new Map<number, Candle>();
  rows.forEach((r, n) => {
    const [t, o, h, l, c] = idx.map((i) => r[i] ?? '');
    const openTimeMs = parseTime(t);
    const [open, high, low, close] = [o, h, l, c].map(Number);
    if (!Number.isFinite(openTimeMs) || ![open, high, low, close].every(Number.isFinite) || high < low) {
      throw new Error(`Bad CSV row ${n + 1}: ${r.join(',')}`);
    }
    byOpen.set(openTimeMs, { symbol, timeframe, openTimeMs, open, high, low, close, isClosed: true });
  });
  return sorted(byOpen);
}

function parseTime(t: string): number {
  if (/^\d+$/.test(t)) {
    const n = Number(t);
    return n < 1e11 ? n * 1000 : n; // epoch seconds vs ms
  }
  const iso = t.replace(' ', 'T');
  return Date.parse(/(Z|[+-]\d\d:?\d\d)$/i.test(iso) ? iso : `${iso}Z`);
}

/** Phase 0 exit check: ≥ 2 years of 5m bars and ≥ 251 trading days of 1h bars. */
export function historyCheck(c5m: readonly Candle[], c1h: readonly Candle[]) {
  const span5mDays = c5m.length ? (c5m.at(-1)!.openTimeMs - c5m[0].openTimeMs) / DAY_MS : 0;
  const tradingDays1h = new Set(c1h.map((c) => tradingDay(c.openTimeMs))).size;
  return { span5mDays, tradingDays1h, pass: span5mDays >= 730 && tradingDays1h >= 251 };
}

function sorted(byOpen: Map<number, Candle>): Candle[] {
  return [...byOpen.values()].sort((a, b) => a.openTimeMs - b.openTimeMs);
}
