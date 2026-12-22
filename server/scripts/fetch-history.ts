// Phase 0: saves XAUUSD 5m and 1h history for the backtest to server/data/history/XAUUSD-{5m,1h}.json (Candle[], oldest first).
// Usage (from server/):
//   npx tsx scripts/fetch-history.ts [--from 2023-12-01] [--max-pages 150]   Sifting REST, SIFTING_API_KEY from server/.env
//   npx tsx scripts/fetch-history.ts --csv file.csv [--tf 5m|1h]             import another source (time,open,high,low,close)
// A 5m CSV also writes the 1h file, built from it. Sifting free tier: 60 req/min, 10k calls/month; calls are paced and counted.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fetchSiftingBars, historyCheck, parseCandleCsv } from '../src/backtest/history.js';
import { aggregate } from '../src/marketStore.js';
import type { Candle } from '../src/types/market.js';

const SYMBOL = 'XAUUSD';
const OUT_DIR = resolve(import.meta.dirname, '../data/history');
const CALL_GAP_MS = 1100; // stays under 60 requests a minute

const { values: args } = parseArgs({
  options: {
    from: { type: 'string' },
    'max-pages': { type: 'string', default: '150' },
    csv: { type: 'string' },
    tf: { type: 'string', default: '5m' },
  },
});

const outPath = (tf: string) => resolve(OUT_DIR, `${SYMBOL}-${tf}.json`);
const day = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');

function save(tf: string, candles: Candle[]): void {
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(outPath(tf), JSON.stringify(candles));
  const span = candles.length ? `${day(candles[0].openTimeMs)} → ${day(candles.at(-1)!.openTimeMs)} UTC` : 'empty';
  console.log(`${tf}: ${candles.length} candles, ${span} → ${outPath(tf)}`);
}

async function fromSifting(): Promise<void> {
  const envPath = resolve(import.meta.dirname, '../.env');
  if (existsSync(envPath)) process.loadEnvFile(envPath);
  const apiKey = process.env.SIFTING_API_KEY;
  if (!apiKey) {
    throw new Error('SIFTING_API_KEY is not set (server/.env). Add the key, or import another source with --csv <file>.');
  }
  const maxPages = Number(args['max-pages']);
  if (!Number.isInteger(maxPages) || maxPages < 1) throw new Error('--max-pages must be a positive integer');
  const nowMs = Date.now();
  const startMs = args.from ? Date.parse(args.from) : nowMs - 3 * 365.25 * 86_400_000;
  if (!Number.isFinite(startMs)) throw new Error(`Bad --from date: ${args.from}`);

  let last = 0;
  const pace = async () => {
    const wait = last + CALL_GAP_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    last = Date.now();
  };
  let total = 0;
  for (const timeframe of ['5m', '1h'] as const) {
    const res = await fetchSiftingBars({ apiKey, symbol: SYMBOL, timeframe, startMs, maxPages, nowMs, beforeCall: pace });
    total += res.calls;
    save(timeframe, res.candles);
    if (res.capped) console.warn(`${timeframe}: stopped at --max-pages ${maxPages}; the newest bars are missing. Raise it or use a later --from.`);
  }
  console.log(`Sifting calls used: ${total} (free tier: 10,000 a month)`);
}

function fromCsv(file: string): void {
  const tf = args.tf;
  if (tf !== '5m' && tf !== '1h') throw new Error('--tf must be 5m or 1h');
  const candles = parseCandleCsv(readFileSync(file, 'utf8'), SYMBOL, tf);
  save(tf, candles);
  if (tf === '5m') save('1h', aggregate(candles, '1h'));
}

function report(): void {
  const load = (tf: string): Candle[] => (existsSync(outPath(tf)) ? JSON.parse(readFileSync(outPath(tf), 'utf8')) : []);
  const check = historyCheck(load('5m'), load('1h'));
  console.log(
    `Phase 0 exit check: 5m spans ${(check.span5mDays / 365.25).toFixed(2)} years (need 2), ` +
      `1h covers ${check.tradingDays1h} trading days (need 251) → ${check.pass ? 'PASS' : 'FAIL'}`,
  );
  if (!check.pass) process.exitCode = 1;
}

try {
  if (args.csv) fromCsv(args.csv);
  else await fromSifting();
  report();
} catch (err) {
  console.error('fetch-history failed:', err instanceof Error ? err.message : err);
  process.exit(1);
}
