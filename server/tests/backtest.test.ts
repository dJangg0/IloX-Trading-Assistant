import { describe, expect, it } from 'vitest';
import { fetchSiftingBars, historyCheck, parseCandleCsv } from '../src/backtest/history.js';
import { gate, netR, pairTrades, reportRows, runBacktest, stats, type Trade } from '../src/backtest/report.js';
import { checkExit, exitSignal, maxChase, type OpenIdea } from '../src/strategies/common.js';
import type { Side, Signal, Strategy } from '../src/strategies/types.js';
import type { Candle } from '../src/types/market.js';

const T0 = Date.UTC(2025, 0, 6, 9, 0); // Monday
const BAR = 300_000;

const bar = (i: number, open: number, high: number, low: number, close: number): Candle => ({
  symbol: 'XAUUSD', timeframe: '5m', openTimeMs: T0 + i * BAR, open, high, low, close, isClosed: true,
});

/** Fake: one long idea on the first tick (stop 1 below, target 2 above), exits via checkExit. */
const fake: Strategy<object, { idea: OpenIdea | null; done: boolean }> = {
  id: 'orb', label: 'Fake', experimental: false, timeframes: ['5m'], defaults: {},
  parseParams: () => ({}),
  init: () => ({ idea: null, done: false }),
  step(ctx, _p, state) {
    if (ctx.closed) return { state, signals: [] };
    if (!state.done) {
      const idea: OpenIdea = { setupKey: 'k1', side: 'LONG', entry: ctx.price, stop: ctx.price - 1, initialStop: ctx.price - 1, target: ctx.price + 2, endsAtMs: null };
      const s: Signal = { setupKey: 'k1', stage: 'TRIGGERED', side: 'LONG', entry: idea.entry, stop: idea.stop, target: idea.target, maxChase: maxChase('LONG', idea.entry, idea.stop), expiresAtMs: ctx.nowMs, atMs: ctx.nowMs, reason: 'test' };
      return { state: { idea, done: true }, signals: [s] };
    }
    const hit = state.idea && checkExit(state.idea, ctx);
    if (!state.idea || !hit) return { state, signals: [] };
    return { state: { ...state, idea: null }, signals: [exitSignal(state.idea, ctx, hit.reason, hit.price)] };
  },
};

const sig = (stage: Signal['stage'], key: string, side: Side, atMs: number, extra: Partial<Signal> = {}): Signal => ({
  setupKey: key, stage, side, entry: 100, stop: side === 'LONG' ? 98 : 102, target: null, maxChase: 0,
  expiresAtMs: atMs, atMs, reason: '', ...extra,
});

const trade = (r: number, exitMs: number, extra: Partial<Trade> = {}): Trade => ({
  setupKey: `t${exitMs}`, side: 'LONG', entry: 100, risk: 1, r, exitReason: 'stop', entryMs: exitMs, exitMs, ...extra,
});

describe('backtest pairing', () => {
  it('replays a fake strategy into one paired trade', () => {
    const candles = [bar(0, 100, 100, 100, 100), bar(1, 100, 102.5, 100.5, 102)];
    const res = runBacktest(fake, {}, candles, '5m');
    expect(res.openAtEnd).toBe(0);
    expect(res.trades).toHaveLength(1);
    expect(res.trades[0]).toMatchObject({ side: 'LONG', entry: 100, risk: 1, r: 2, exitReason: 'target' });
  });

  it('counts a target in a candle that also touched the stop as a stop', () => {
    // Bearish candle: ticks go high first, so the strategy sees the target, but the low reached the stop too.
    const candles = [bar(0, 100, 100, 100, 100), bar(1, 101, 102.5, 98.5, 99)];
    const { trades } = runBacktest(fake, {}, candles, '5m');
    expect(trades[0]).toMatchObject({ r: -1, exitReason: 'stop' });
  });

  it('drops ideas still open at the end and ignores exits without a trigger', () => {
    const signals = [
      sig('TRIGGERED', 'a', 'SHORT', T0),
      sig('EXIT', 'a', 'SHORT', T0 + BAR, { exitReason: 'time', exitPrice: 97 }),
      sig('EXIT', 'ghost', 'LONG', T0 + BAR, { exitReason: 'target', exitPrice: 110 }),
      sig('TRIGGERED', 'b', 'LONG', T0 + 2 * BAR),
    ];
    const res = pairTrades(signals, []);
    expect(res.openAtEnd).toBe(1);
    expect(res.trades).toHaveLength(1);
    expect(res.trades[0]).toMatchObject({ setupKey: 'a', side: 'SHORT', risk: 2, r: 1.5, exitReason: 'time' });
  });

  it('keeps a trailed-stop tie as a trail at the trailed level', () => {
    const signals = [
      sig('TRIGGERED', 'a', 'LONG', T0),
      sig('EXIT', 'a', 'LONG', T0 + BAR + 1000, { stop: 101, exitReason: 'target', exitPrice: 106 }),
    ];
    const { trades } = pairTrades(signals, [bar(1, 102, 106, 100.5, 105)]);
    expect(trades[0]).toMatchObject({ r: 0.5, exitReason: 'trail' });
  });
});

describe('backtest stats', () => {
  it('subtracts cost per ounce as R', () => {
    expect(netR(trade(1, 0, { risk: 2 }), 0.3)).toBeCloseTo(0.85);
  });

  it('computes win rate, profit factor, average R and drawdown in exit order', () => {
    const s = stats([trade(1, 4), trade(2, 1), trade(-1, 2), trade(-1, 3)], 0);
    expect(s).toMatchObject({ trades: 4, winRate: 0.5, profitFactor: 1.5, avgR: 0.25, totalR: 1, maxDrawdownR: 2 });
    expect(stats([trade(1, 1)], 0).profitFactor).toBe(Infinity);
    expect(stats([], 0)).toMatchObject({ trades: 0, profitFactor: 0, maxDrawdownR: 0 });
  });

  it('groups by year and side', () => {
    const y2024 = Date.UTC(2024, 5, 1);
    const rows = reportRows([trade(1, y2024), trade(-1, T0, { side: 'SHORT' })], 0);
    expect(rows.map((r) => r.group)).toEqual([
      '2024 LONG', '2024 SHORT', '2024 both', '2025 LONG', '2025 SHORT', '2025 both', 'all LONG', 'all SHORT', 'all both',
    ]);
    expect(rows.find((r) => r.group === 'all SHORT')!.stats.totalR).toBe(-1);
  });
});

describe('backtest gate', () => {
  it('judges only the newest third of the data', () => {
    const old = Array.from({ length: 50 }, (_, i) => trade(-1, i));
    const recent = Array.from({ length: 100 }, (_, i) => trade(i % 2 ? 1.2 : -1, 200 + i));
    const g = gate([...old, ...recent], { dataStartMs: 0, dataEndMs: 300, cost: 0, minTrades: 100 });
    expect(g.splitMs).toBe(200);
    expect(g.judged.trades).toBe(100);
    expect(g.judged.profitFactor).toBeCloseTo(1.2);
    expect(g.checks.map((c) => c.pass)).toEqual([true, true, true, true]);
    expect(g.pass).toBe(true);
  });

  it('fails on double cost and when the best 2% carry the result', () => {
    const trades = [trade(20, 10), ...Array.from({ length: 99 }, (_, i) => trade(i % 2 ? 0.1 : -0.1, 11 + i))];
    const g = gate(trades, { dataStartMs: 0, dataEndMs: 0, cost: 0.05, minTrades: 100 });
    expect(g.judged.trades).toBe(100);
    expect(g.checks[2]).toMatchObject({ name: 'total R ≥ 0 at double cost', pass: true }); // 19.9 − 50 × 0.2 = 9.9
    expect(g.checks[3]).toMatchObject({ name: 'total R > 0 without best 2 trade(s) (2%)', pass: false });
    expect(gate(trades, { dataStartMs: 0, dataEndMs: 0, cost: 0.15, minTrades: 100 }).checks[2].pass).toBe(false);
  });
});

describe('history', () => {
  it('parses CSV with a header, extra columns, ISO and epoch times', () => {
    const csv = 'Time,Open,High,Low,Close,Volume\n2025-01-06 09:05:00,2,3,1,2.5,9\n1736154000000,1,2,0.5,1.5,9\n1736154000,1,2,0.5,1.6,9\n';
    const c = parseCandleCsv(csv, 'XAUUSD', '5m');
    expect(c.map((x) => x.openTimeMs)).toEqual([T0, T0 + BAR]);
    expect(c[0].close).toBe(1.6); // epoch seconds duplicate wins
    expect(() => parseCandleCsv('1736154000000,1,0.5,2,1', 'XAUUSD', '5m')).toThrow('Bad CSV row 1');
  });

  it('checks Phase 0 depth', () => {
    const hourly = Array.from({ length: 300 * 24 }, (_, i) => ({ ...bar(0, 1, 1, 1, 1), openTimeMs: T0 + i * 3_600_000 }));
    expect(historyCheck([bar(0, 1, 1, 1, 1), { ...bar(0, 1, 1, 1, 1), openTimeMs: T0 + 730 * 86_400_000 }], hourly).pass).toBe(true);
    expect(historyCheck([bar(0, 1, 1, 1, 1)], hourly)).toMatchObject({ span5mDays: 0, pass: false });
  });

  it('restarts from the earliest date, follows cursors, drops the forming bar and stops at the page cap', async () => {
    const urls: URL[] = [];
    const pages = [
      { status: 422, body: { error: 'data_unavailable', earliest: '2024-01-02' } },
      { status: 200, body: { data: [{ t: T0, o: 1, h: 2, l: 0, c: 1 }], meta: { next_cursor: 'P2' } } },
      { status: 200, body: { data: [{ t: T0 + BAR, o: 1, h: 2, l: 0, c: 1 }], meta: { next_cursor: 'P3' } } },
    ];
    const fetchFn = (async (url: URL) => {
      urls.push(url);
      const p = pages[urls.length - 1];
      return new Response(JSON.stringify(p.body), { status: p.status });
    }) as unknown as typeof fetch;
    const res = await fetchSiftingBars({ apiKey: 'k', symbol: 'XAUUSD', timeframe: '5m', startMs: 0, maxPages: 3, nowMs: T0 + BAR + 1, fetch: fetchFn });
    expect(res).toMatchObject({ calls: 3, capped: true });
    expect(res.candles.map((c) => c.openTimeMs)).toEqual([T0]);
    expect(urls[1].searchParams.get('start')).toBe('2024-01-02T00:00:00.000Z');
    expect(urls[2].searchParams.get('cursor')).toBe('P2');
  });
});
