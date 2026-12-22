import { describe, expect, it } from 'vitest';
import { MarketStore } from '../src/marketStore.js';
import { addDays, tradingDayStartMs } from '../src/sessionClock.js';
import { replay } from '../src/strategies/driver.js';
import { turtleSoup, type TurtleSoupState } from '../src/strategies/turtleSoup.js';
import type { Candle } from '../src/types/market.js';

type Bar = [o: number, h: number, l: number, c: number];
const H = 3_600_000;
const HOLIDAY = '2026-02-16'; // Presidents Day: no candles
const S = '2026-03-10'; // setup day: Tuesday after US DST began (Mar 8), London still on GMT

/** One 5m candle per hour from the trading day's 17:00 New York open. */
const day = (label: string, bars: Bar[]): Candle[] =>
  bars.map(([open, high, low, close], i) => ({
    symbol: 'XAUUSD', timeframe: '5m', openTimeMs: tradingDayStartMs(label) + (i + 1) * H, open, high, low, close, isClosed: true,
  }));

const isWeekday = (d: string) => ![0, 6].includes(new Date(`${d}T12:00:00Z`).getUTCDay());

/** The `n` trading days before `label`, oldest first. Weekends and the holiday have no candles. */
function daysBefore(label: string, n: number): string[] {
  const out: string[] = [];
  for (let d = addDays(label, -1); out.length < n; d = addDays(d, -1)) if (isWeekday(d) && d !== HOLIDAY) out.unshift(d);
  return out;
}

const FLAT: Bar = [100, 101, 99, 100];
/** 20-day low 95 (18 days back) and 20-day high 105 (17 days back); daily ATR(14) stays 2. */
const REFS: Record<number, Bar> = { [-18]: [100, 101, 95, 100], [-17]: [100, 105, 99, 100] };

/** 25 quiet trading days before `label`; `marks` overrides a day by its offset from the end (-1 = the day before). */
function history(label: string, marks = REFS): Candle[] {
  const days = daysBefore(label, 25);
  return days.flatMap((d, i) => day(d, [marks[i - days.length] ?? FLAT]));
}

/** Long: breaks 95 at 94 (READY), low 93.5, back up through 95.04 (TRIGGERED). */
const LONG_DAY: Bar[] = [[100, 100.5, 96, 96.5], [96.5, 96.5, 94, 94.2], [94.2, 95.5, 93.5, 95.3]];
/** Short: breaks 105 at 106 (READY), high 106.5, back down through 104.96 (TRIGGERED). */
const SHORT_DAY: Bar[] = [[100, 104, 99.5, 103.5], [103.5, 106, 103.5, 105.8], [105.8, 106.5, 104.5, 104.7]];

const run = (candles: Candle[], opts: { state?: TurtleSoupState; store?: MarketStore } = {}) => replay(turtleSoup, {}, candles, opts);
const stages = (signals: { stage: string; side: string }[]) => signals.map((s) => [s.stage, s.side]);

describe('Turtle Soup', () => {
  it('builds daily candles on the 17:00 New York boundary across the March clock change', () => {
    const { store } = run([...history(S), ...day(S, [FLAT])]);
    const opens = store.candles('1d').map((d) => new Date(d.openTimeMs).toISOString());
    expect(opens).toHaveLength(25);
    expect(opens.slice(-2)).toEqual(['2026-03-05T22:00:00.000Z', '2026-03-08T21:00:00.000Z']);
  });

  it('fades a failed break of the 20-day low, then trails the daily low', () => {
    const candles = [
      ...history(S),
      ...day(S, LONG_DAY),
      ...day('2026-03-11', [[95.3, 97, 95, 96.5]]),
      ...day('2026-03-12', [[96.5, 97, 94.9, 95]]),
    ];
    const { signals } = run(candles);
    expect(stages(signals)).toEqual([['READY', 'LONG'], ['TRIGGERED', 'LONG'], ['EXIT', 'LONG']]);
    const [ready, triggered, exit] = signals;
    expect(ready).toMatchObject({ setupKey: `${S}:LONG`, stop: 93.9, target: null });
    expect(ready.entry).toBeCloseTo(95.04, 10);
    expect(ready.expiresAtMs).toBe(Date.parse('2026-03-10T21:00:00Z')); // 17:00 New York, EDT
    expect(triggered).toMatchObject({ setupKey: `${S}:LONG`, stop: 93.4, target: null });
    expect(triggered.maxChase).toBeCloseTo(95.04 + 0.25 * 1.64, 10);
    expect(triggered.expiresAtMs).toBe(Date.parse('2026-03-17T21:00:00Z')); // 6 trading days, weekend skipped
    // Mar 10 low 93.5, then Mar 11 low 95: Mar 12 touches 95.
    expect(exit).toMatchObject({ exitReason: 'trail', exitPrice: 95 });
  });

  it('mirrors for a short', () => {
    const { signals } = run([...history(S), ...day(S, SHORT_DAY), ...day('2026-03-11', [[104.7, 106.7, 104, 106]])]);
    expect(stages(signals)).toEqual([['READY', 'SHORT'], ['TRIGGERED', 'SHORT'], ['EXIT', 'SHORT']]);
    expect(signals[0]).toMatchObject({ setupKey: `${S}:SHORT`, stop: 106.1 });
    expect(signals[0].entry).toBeCloseTo(104.96, 10);
    expect(signals[1]).toMatchObject({ stop: 106.6 });
    expect(signals[2]).toMatchObject({ exitReason: 'trail', exitPrice: 106.5 }); // trailed to Mar 10's high
  });

  it('takes both sides on the same day', () => {
    const shortLeg = SHORT_DAY.map(([o, h, l, c], i): Bar => (i === 0 ? [95.3, h, 95.3, c] : [o, h, l, c]));
    const { signals } = run([...history(S), ...day(S, [...LONG_DAY, ...shortLeg])]);
    expect(stages(signals)).toEqual([['READY', 'LONG'], ['TRIGGERED', 'LONG'], ['READY', 'SHORT'], ['TRIGGERED', 'SHORT']]);
    expect(signals[3]).toMatchObject({ stop: 106.6 });
  });

  it('ignores a 20-day low from the last 3 trading days, counting days not calendar dates', () => {
    // -3 is Thursday Mar 5: five calendar days back but only three trading days.
    expect(run([...history(S, { [-3]: [100, 101, 95, 100] }), ...day(S, LONG_DAY)]).signals).toEqual([]);
    expect(stages(run([...history(S, { [-4]: [100, 101, 95, 100] }), ...day(S, LONG_DAY)]).signals)).toEqual([
      ['READY', 'LONG'],
      ['TRIGGERED', 'LONG'],
    ]);
  });

  it('cancels at the 17:00 close without a trigger, across the weekend', () => {
    const friday = '2026-03-13';
    const { signals } = run([...history(friday), ...day(friday, LONG_DAY.slice(0, 2)), ...day('2026-03-16', [FLAT])]);
    expect(stages(signals)).toEqual([['READY', 'LONG'], ['CANCELLED', 'LONG']]);
    expect(signals[0].expiresAtMs).toBe(Date.parse('2026-03-13T21:00:00Z'));
    expect(signals[1]).toMatchObject({ setupKey: `${friday}:LONG`, atMs: tradingDayStartMs('2026-03-16') + H });
  });

  it('exits on time after 6 trading days', () => {
    const rising = ['2026-03-11', '2026-03-12', '2026-03-13', '2026-03-16', '2026-03-17', '2026-03-18'].flatMap((d, i) =>
      day(d, [[96 + i, 97 + i, 95.5 + i, 96.5 + i]]),
    );
    const { signals } = run([...history(S), ...day(S, LONG_DAY), ...rising]);
    expect(stages(signals)).toEqual([['READY', 'LONG'], ['TRIGGERED', 'LONG'], ['EXIT', 'LONG']]);
    expect(signals[2]).toMatchObject({ exitReason: 'time', exitPrice: 101, stop: 99.5, atMs: tradingDayStartMs('2026-03-18') + H });
  });

  it('gives the same signals after a restart mid-setup', () => {
    const candles = [...history(S), ...day(S, LONG_DAY), ...day('2026-03-11', [[95.3, 97, 95, 96.5]]), ...day('2026-03-12', [[96.5, 97, 94.9, 95]])];
    const full = run(candles).signals;
    const cut = 25 + 2; // after READY, before TRIGGERED
    const first = run(candles.slice(0, cut));
    expect(stages(first.signals)).toEqual([['READY', 'LONG']]);
    const state = JSON.parse(JSON.stringify(first.state)) as TurtleSoupState;
    const rest = run(candles.slice(cut), { state, store: first.store });
    expect([...first.signals, ...rest.signals]).toEqual(full);
  });
});
