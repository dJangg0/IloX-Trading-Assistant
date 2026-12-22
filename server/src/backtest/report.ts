/** Backtest maths: trade pairing, cost, per-group stats and the gate. Pure; scripts/backtest.ts prints it. */
import { dir } from '../strategies/common.js';
import { replay } from '../strategies/driver.js';
import type { ExitReason, Side, Signal, Strategy } from '../strategies/types.js';
import type { Candle, Timeframe } from '../types/market.js';

const BAR_MS = 300_000;

export interface Trade {
  setupKey: string;
  side: Side;
  entry: number;
  risk: number; // |entry − initial stop|, price units: one R
  r: number; // gross R before cost
  exitReason: ExitReason;
  entryMs: number;
  exitMs: number;
}

/**
 * Pairs each TRIGGERED with the next EXIT of the same setupKey. Ideas still open at the end are counted, not traded.
 * Tie rule: a 'target' exit inside a 5m candle that also reached the idea's stop counts as a stop,
 * since four synthetic ticks per candle cannot tell which came first.
 */
export function pairTrades(signals: readonly Signal[], candles5m: readonly Candle[]): { trades: Trade[]; openAtEnd: number } {
  const bars = new Map(candles5m.map((c) => [c.openTimeMs, c]));
  const open = new Map<string, Signal>();
  const trades: Trade[] = [];
  for (const s of signals) {
    if (s.stage === 'TRIGGERED') open.set(s.setupKey, s);
    if (s.stage !== 'EXIT') continue;
    const t = open.get(s.setupKey);
    if (!t) continue;
    open.delete(s.setupKey);
    const risk = Math.abs(t.entry - t.stop);
    if (risk === 0) continue;
    let exitPrice = s.exitPrice ?? s.entry;
    let exitReason = s.exitReason ?? 'time';
    const bar = bars.get(Math.floor(s.atMs / BAR_MS) * BAR_MS);
    if (exitReason === 'target' && bar && (t.side === 'LONG' ? bar.low <= s.stop : bar.high >= s.stop)) {
      exitPrice = s.stop;
      exitReason = s.stop === t.stop ? 'stop' : 'trail';
    }
    trades.push({
      setupKey: s.setupKey,
      side: t.side,
      entry: t.entry,
      risk,
      r: (dir(t.side) * (exitPrice - t.entry)) / risk,
      exitReason,
      entryMs: t.atMs,
      exitMs: s.atMs,
    });
  }
  return { trades, openAtEnd: open.size };
}

/** Replays 5m candles through `strategy` and pairs the trades. */
export function runBacktest<P, S>(strategy: Strategy<P, S>, params: P, candles5m: readonly Candle[], timeframe: Timeframe) {
  const { signals } = replay(strategy, params, candles5m, { timeframe });
  return { signals: signals.length, ...pairTrades(signals, candles5m) };
}

/** R after a per-ounce round-trip cost. */
export const netR = (t: Trade, cost: number): number => t.r - cost / t.risk;

export interface Stats {
  trades: number;
  winRate: number; // 0..1
  profitFactor: number; // Infinity when there are no losses
  avgR: number;
  totalR: number;
  maxDrawdownR: number; // worst peak-to-trough of cumulative R, ≥ 0
}

/** Stats for trades in exit order. */
export function stats(trades: readonly Trade[], cost: number): Stats {
  const rs = [...trades].sort((a, b) => a.exitMs - b.exitMs).map((t) => netR(t, cost));
  let gain = 0;
  let loss = 0;
  let cum = 0;
  let peak = 0;
  let maxDrawdownR = 0;
  for (const r of rs) {
    if (r > 0) gain += r;
    else loss -= r;
    cum += r;
    peak = Math.max(peak, cum);
    maxDrawdownR = Math.max(maxDrawdownR, peak - cum);
  }
  const n = rs.length;
  return {
    trades: n,
    winRate: n ? rs.filter((r) => r > 0).length / n : 0,
    profitFactor: loss > 0 ? gain / loss : gain > 0 ? Infinity : 0,
    avgR: n ? cum / n : 0,
    totalR: cum,
    maxDrawdownR,
  };
}

/** Rows by entry year (UTC) and side, then totals per side and overall. */
export function reportRows(trades: readonly Trade[], cost: number): { group: string; stats: Stats }[] {
  const year = (t: Trade) => new Date(t.entryMs).getUTCFullYear();
  const years = [...new Set(trades.map(year))].sort();
  const rows: { group: string; stats: Stats }[] = [];
  for (const y of [...years, 'all'] as const) {
    const inYear = y === 'all' ? trades : trades.filter((t) => year(t) === y);
    for (const side of ['LONG', 'SHORT'] as const) {
      rows.push({ group: `${y} ${side}`, stats: stats(inYear.filter((t) => t.side === side), cost) });
    }
    rows.push({ group: `${y} both`, stats: stats(inYear, cost) });
  }
  return rows;
}

export interface GateCheck {
  name: string;
  value: number;
  pass: boolean;
}

/**
 * Proposed gate: judge only trades entered in the newest third of the data's time span (the older two thirds are for tuning).
 * Checks: trade count, PF ≥ 1.15 after cost, break-even at double cost, still profitable without the best 2% of trades.
 */
export function gate(trades: readonly Trade[], opts: { dataStartMs: number; dataEndMs: number; cost: number; minTrades: number }) {
  const splitMs = opts.dataStartMs + ((opts.dataEndMs - opts.dataStartMs) * 2) / 3;
  const judged = trades.filter((t) => t.entryMs >= splitMs);
  const base = stats(judged, opts.cost);
  const best = Math.ceil(judged.length * 0.02);
  const doubleCostR = stats(judged, opts.cost * 2).totalR;
  const withoutBestR = stats([...judged].sort((a, b) => netR(b, opts.cost) - netR(a, opts.cost)).slice(best), opts.cost).totalR;
  const checks: GateCheck[] = [
    { name: `trades ≥ ${opts.minTrades}`, value: base.trades, pass: base.trades >= opts.minTrades },
    { name: 'profit factor ≥ 1.15 after cost', value: base.profitFactor, pass: base.profitFactor >= 1.15 },
    { name: 'total R ≥ 0 at double cost', value: doubleCostR, pass: doubleCostR >= 0 },
    { name: `total R > 0 without best ${best} trade(s) (2%)`, value: withoutBestR, pass: withoutBestR > 0 },
  ];
  return { splitMs, judged: base, checks, pass: checks.every((c) => c.pass) };
}
