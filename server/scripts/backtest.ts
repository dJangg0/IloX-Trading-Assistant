// Phase 3: replays saved 5m candles through a registry strategy and prints the report and the proposed gate.
// Usage (from server/): npx tsx scripts/backtest.ts <strategyId> [--data data/history/XAUUSD-5m.json]
//   [--params '{json}'] [--timeframe 15m] [--cost 0.30] [--json]
// ORB runs all three sessions by default; backtest one alone with e.g.
//   npx tsx scripts/backtest.ts orb --params '{"asia":false,"london":true,"newYork":false}'
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { gate, reportRows, runBacktest, type Stats } from '../src/backtest/report.js';
import { getStrategy } from '../src/strategies/registry.js';
import type { Candle, Timeframe } from '../src/types/market.js';

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    data: { type: 'string', default: 'data/history/XAUUSD-5m.json' },
    params: { type: 'string', default: '{}' },
    timeframe: { type: 'string' },
    cost: { type: 'string', default: '0.30' },
    json: { type: 'boolean', default: false },
  },
});

function main(): void {
  const id = positionals[0];
  const strategy = id ? getStrategy(id) : undefined;
  if (!strategy) throw new Error(`Usage: backtest.ts <strategyId> …  (unknown strategy "${id ?? ''}")`);
  const params = strategy.parseParams(JSON.parse(args.params));
  const timeframe = (args.timeframe ?? strategy.timeframes[0]) as Timeframe;
  if (!strategy.timeframes.includes(timeframe)) throw new Error(`${id} runs on ${strategy.timeframes.join(', ')}, not ${timeframe}`);
  const cost = Number(args.cost);
  if (!Number.isFinite(cost) || cost < 0) throw new Error('--cost must be a non-negative number');

  const candles = JSON.parse(readFileSync(args.data, 'utf8')) as Candle[];
  if (!candles.length) throw new Error(`No candles in ${args.data}`);
  const { signals, trades, openAtEnd } = runBacktest(strategy, params, candles, timeframe);
  const rows = reportRows(trades, cost);
  const g = gate(trades, {
    dataStartMs: candles[0].openTimeMs,
    dataEndMs: candles.at(-1)!.openTimeMs,
    cost,
    minTrades: id === 'turtle_soup' ? 30 : 100,
  });
  const span = `${iso(candles[0].openTimeMs)} → ${iso(candles.at(-1)!.openTimeMs)}`;

  if (args.json) {
    // Infinity (profit factor with no losses) serialises as null.
    console.log(JSON.stringify({ strategy: id, params, timeframe, cost, span, candles: candles.length, signals, openAtEnd, rows, gate: g }, null, 2));
    return;
  }

  console.log(`${strategy.label} (${id}) on ${timeframe}, ${candles.length} × 5m candles, ${span}`);
  console.log(`params ${JSON.stringify(params)}, cost $${cost.toFixed(2)}/oz, ${signals} signals, ${trades.length} trades, ${openAtEnd} still open at the end (dropped)\n`);
  table(rows.map((r) => [r.group, ...cells(r.stats)]));
  console.log(`\nGate: judged on trades entered after ${iso(g.splitMs)} (newest third)`);
  table([['judged', ...cells(g.judged)]]);
  for (const c of g.checks) console.log(`  ${c.pass ? 'PASS' : 'FAIL'}  ${c.name}: ${fmt(c.value)}`);
  if (id === 'donchian') console.log('  note: trend followers often fail the best-2% check; the Donchian guide must say so if it does');
  console.log(`Gate ${g.pass ? 'PASSED' : 'FAILED'} (thresholds are proposals for the owner to confirm)`);
}

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));

function cells(s: Stats): string[] {
  return [String(s.trades), `${(s.winRate * 100).toFixed(1)}%`, fmt(s.profitFactor), fmt(s.avgR), fmt(s.totalR), fmt(s.maxDrawdownR)];
}

function table(rows: string[][]): void {
  const all = [['group', 'trades', 'win', 'PF', 'avg R', 'total R', 'max DD R'], ...rows];
  const widths = all[0].map((_, i) => Math.max(...all.map((r) => r[i].length)));
  for (const r of all) console.log(r.map((cell, i) => (i === 0 ? cell.padEnd(widths[i]) : cell.padStart(widths[i]))).join('  '));
}

try {
  main();
} catch (err) {
  console.error('backtest failed:', err instanceof Error ? err.message : err);
  process.exit(1);
}
