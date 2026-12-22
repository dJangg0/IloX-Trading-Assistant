import { describe, expect, it } from 'vitest';
import { addDays, NEW_YORK, zonedTimeToUtcMs } from '../src/sessionClock.js';
import { replay } from '../src/strategies/driver.js';
import { getStrategy } from '../src/strategies/registry.js';
import { judas, pdSweep } from '../src/strategies/sweepReclaim.js';
import type { Signal, Strategy } from '../src/strategies/types.js';
import type { Candle } from '../src/types/market.js';

type Bar = [open: number, high: number, low: number, close: number];

const at = (date: string, hhmm: string) => zonedTimeToUtcMs(date, hhmm, NEW_YORK);
const iso = (ms: number) => new Date(ms).toISOString();

/** 5m candles from `from` up to `to`: flat at `price` (true range 1) except `special` bars keyed by open time. */
function series(from: number, to: number, special: Record<number, Bar> = {}, price = 2000): Candle[] {
  const out: Candle[] = [];
  for (let t = from; t < to; t += 300_000) {
    const [open, high, low, close] = special[t] ?? [price, price + 0.5, price - 0.5, price];
    out.push({ symbol: 'XAUUSD', timeframe: '5m', openTimeMs: t, open, high, low, close, isClosed: true });
  }
  return out;
}

/** Reflects prices around `axis / 2`, turning a long fixture into the matching short. */
const mirror = (candles: Candle[], axis: number): Candle[] =>
  candles.map((c) => ({ ...c, open: axis - c.open, high: axis - c.low, low: axis - c.high, close: axis - c.close }));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = (s: Strategy<any, any>, candles: Candle[], params = s.defaults): Signal[] => replay(s, params, candles).signals;

/** Restart test: split, JSON round-trip the state, continue with the same store. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function runSplit(s: Strategy<any, any>, candles: Candle[], splitAt: number): Signal[] {
  const first = replay(s, s.defaults, candles.slice(0, splitAt));
  const state = JSON.parse(JSON.stringify(first.state));
  return [...first.signals, ...replay(s, s.defaults, candles.slice(splitAt), { state, store: first.store }).signals];
}

describe('Judas Swing', () => {
  // Range 20:00–00:00 New York: flat 2000 plus one bar spanning 1995–2010. Midnight open 2000.
  function day(date: string, special: Record<number, Bar> = {}, until = '06:00'): Candle[] {
    const eve = addDays(date, -1);
    return series(at(eve, '20:00'), at(date, until), { [at(eve, '21:00')]: [2000, 2010, 1995, 2000], ...special });
  }
  // Break below 1995 − buffer to 1993 at 02:30, reclaim close 1997 at 02:35 (low 1992.5), target hit at 02:40.
  const longBars = (date: string): Record<number, Bar> => ({
    [at(date, '02:30')]: [2000, 2000.5, 1993, 1994],
    [at(date, '02:35')]: [1994, 1998, 1992.5, 1997],
    [at(date, '02:40')]: [1997, 2011, 1996, 2009],
  });
  // At the reclaim close, ATR(14) = (12 × 1 + 7.5 + 5.5) / 14, buffer = 0.1 × ATR.
  const buf = 25 / 14 / 10;
  const R = 1997 - (1992.5 - buf);

  it('triggers a clean long on the reclaim close and exits at the range high', () => {
    const D = '2026-01-14';
    const [trig, exit] = run(judas, day(D, longBars(D)));
    expect(trig).toMatchObject({ setupKey: '2026-01-14:LONG', stage: 'TRIGGERED', side: 'LONG', entry: 1997, target: 2010 });
    expect(trig.stop).toBeCloseTo(1992.5 - buf, 9);
    expect(trig.maxChase).toBeCloseTo(1997 + 0.25 * R, 9);
    expect(trig.reason).toContain('1995.00');
    // EST: 02:40 New York = 07:40Z; the idea's time exit is 16:00 New York.
    expect(iso(trig.atMs)).toBe('2026-01-14T07:40:00.000Z');
    expect(iso(trig.expiresAtMs)).toBe('2026-01-14T21:00:00.000Z');
    expect(exit).toMatchObject({ stage: 'EXIT', exitReason: 'target', exitPrice: 2010, atMs: at(D, '02:40') + 150_000 });
    expect(exit.outcomeR).toBeCloseTo(13 / R, 9);
  });

  it('triggers the mirrored clean short', () => {
    const D = '2026-01-14';
    const [trig, exit] = run(judas, mirror(day(D, longBars(D)), 4005));
    expect(trig).toMatchObject({ setupKey: '2026-01-14:SHORT', side: 'SHORT', entry: 2008, target: 1995 });
    expect(trig.stop).toBeCloseTo(2012.5 + buf, 9);
    expect(trig.maxChase).toBeCloseTo(2008 - 0.25 * R, 9);
    expect(exit).toMatchObject({ stage: 'EXIT', exitReason: 'target', exitPrice: 1995 });
  });

  it('skips when the target is closer than 1.5R', () => {
    const D = '2026-01-14';
    const candles = day(D, { [at('2026-01-13', '21:00')]: [2000, 2003, 1995, 2000], ...longBars(D) });
    expect(run(judas, candles)).toEqual([]);
  });

  it('applies the midnight-open filter only when it is on', () => {
    const D = '2026-01-14';
    const candles = day(D, { [at(D, '00:00')]: [1996, 1996.5, 1995.5, 1996], ...longBars(D) });
    expect(run(judas, candles)).toEqual([]);
    expect(run(judas, candles, { belowMidnightOpen: false })[0]).toMatchObject({ stage: 'TRIGGERED', entry: 1997 });
  });

  it('needs the reclaim within 12 candles of the break', () => {
    const D = '2026-01-14';
    const swept = day(D, { [at(D, '02:30')]: [2000, 2000.5, 1993, 1994] }, '02:35');
    const reclaim = (hhmm: string) => [...swept, ...series(at(D, '02:35'), at(D, '06:00'), { [at(D, hhmm)]: [1993, 1998, 1992.8, 1997] }, 1993)];
    expect(run(judas, reclaim('03:25'))[0]).toMatchObject({ stage: 'TRIGGERED', entry: 1997 }); // 12th close
    expect(run(judas, reclaim('03:30'))).toEqual([]); // 13th close
    expect(run(judas, reclaim('04:55'))).toEqual([]);
  });

  it('needs the break to clear the range low by the buffer', () => {
    const D = '2026-01-14';
    const shallow = day(D, { [at(D, '02:30')]: [2000, 2000.5, 1994.95, 1994.97], [at(D, '02:35')]: [1994.97, 1998, 1994.96, 1997] });
    expect(run(judas, shallow)).toEqual([]); // buffer 0.1: the break needed a tick below 1994.90
  });

  it('stops watching at 05:00 with no trigger', () => {
    const D = '2026-01-14';
    const late = day(D, { [at(D, '04:55')]: [2000, 2000.5, 1993, 1994], [at(D, '05:00')]: [1994, 1998, 1993.5, 1997] });
    expect(run(judas, late)).toEqual([]);
  });

  it('cancels the day when both sides are swept', () => {
    const D = '2026-01-14';
    const candles = day(D, {
      [at(D, '02:30')]: [2000, 2000.5, 1993, 1994],
      [at(D, '02:35')]: [1994, 2012, 1993.5, 2009], // sweeps the high too; the short reclaim would pass every filter
    });
    expect(run(judas, candles)).toEqual([]);
  });

  it('gives the same signals after a restart mid-setup', () => {
    const D = '2026-01-14';
    const candles = day(D, longBars(D));
    const split = candles.findIndex((c) => c.openTimeMs === at(D, '02:35')); // armed, waiting for the reclaim
    const all = run(judas, candles);
    expect(all).toHaveLength(2);
    expect(runSplit(judas, candles, split)).toEqual(all);
  });

  it('uses New York time in the March weeks when London is still on GMT', () => {
    const D = '2026-03-11';
    const [trig] = run(judas, day(D, longBars(D)));
    expect(trig.setupKey).toBe('2026-03-11:LONG');
    expect(iso(trig.atMs)).toBe('2026-03-11T06:40:00.000Z'); // EDT
    expect(iso(trig.expiresAtMs)).toBe('2026-03-11T20:00:00.000Z');
  });

  it('handles Monday and holiday gaps', () => {
    const monday = '2026-01-12'; // range comes from Sunday evening
    expect(run(judas, day(monday, longBars(monday)))[0]).toMatchObject({ setupKey: '2026-01-12:LONG', entry: 1997 });
    const D = '2026-01-14';
    const holes = day(D, longBars(D)).filter((c) => c.openTimeMs < at('2026-01-13', '22:00') || c.openTimeMs >= at('2026-01-13', '23:30'));
    expect(run(judas, holes)[0]).toMatchObject({ entry: 1997, target: 2010 });
    const noRange = day(D, longBars(D)).filter((c) => c.openTimeMs >= at(D, '00:00'));
    expect(run(judas, noRange)).toEqual([]);
  });

  it('validates params', () => {
    expect(judas.parseParams(undefined)).toEqual({ belowMidnightOpen: true });
    expect(judas.parseParams({ belowMidnightOpen: false })).toEqual({ belowMidnightOpen: false });
    expect(() => judas.parseParams({ belowMidnightOpen: 'yes' })).toThrow();
    expect(getStrategy('judas')).toBe(judas);
  });
});

describe('Previous-Day Sweep', () => {
  const T = '2026-01-14';
  // Previous trading day (17:00–17:00 New York) spans 1990–2010; day T trades inside at 2000, then 1991 from 02:00.
  function fixture(day: string, sweep: Record<number, Bar>, prevStart = at(addDays(day, -2), '17:00'), dayStart = at(addDays(day, -1), '17:00')): Candle[] {
    return [
      ...series(prevStart, prevStart + 86_400_000, { [prevStart + 15 * 3_600_000]: [2000, 2010, 1990, 2000] }),
      ...series(dayStart, at(day, '02:00')),
      ...series(at(day, '02:00'), at(day, '17:10'), sweep, 1991),
    ];
  }
  // Tick to 1989.4 arms, 03:05 closes back above (sweep, low 1989.2), 03:10 closes above again: TRIGGERED at 1991.5.
  const longBars = (day: string): Record<number, Bar> => ({
    [at(day, '03:00')]: [1991, 1991.5, 1989.4, 1989.6],
    [at(day, '03:05')]: [1989.6, 1991, 1989.2, 1990.5],
    [at(day, '03:10')]: [1990.5, 1992, 1990.2, 1991.5],
  });
  // At the trigger close, ATR(14) = (11 × 1 + 2.1 + 1.8 + 1.8) / 14.
  const buf = 16.7 / 14 / 10;
  const R = 1991.5 - (1989.2 - buf);

  it('triggers a clean long after two closes back above the low and exits at the end of the trading day', () => {
    const [trig, exit, ...rest] = run(pdSweep, fixture(T, longBars(T)));
    expect(rest).toEqual([]);
    expect(trig).toMatchObject({ setupKey: '2026-01-14:PDL', stage: 'TRIGGERED', side: 'LONG', entry: 1991.5, atMs: at(T, '03:15') });
    expect(trig.stop).toBeCloseTo(1989.2 - buf, 9);
    expect(trig.target).toBeCloseTo(1991.5 + 2 * R, 9);
    expect(trig.maxChase).toBeCloseTo(1991.5 + 0.25 * R, 9);
    expect(trig.reason.startsWith('Level swept:')).toBe(true);
    expect(trig.expiresAtMs).toBe(at(T, '17:00'));
    expect(exit).toMatchObject({ stage: 'EXIT', exitReason: 'time', exitPrice: 1991, atMs: at(T, '17:00') });
  });

  it('triggers the mirrored clean short at the previous-day high', () => {
    const [trig] = run(pdSweep, mirror(fixture(T, longBars(T)), 4000));
    expect(trig).toMatchObject({ setupKey: '2026-01-14:PDH', side: 'SHORT', entry: 2008.5 });
    expect(trig.stop).toBeCloseTo(2010.8 + buf, 9);
    expect(trig.target).toBeCloseTo(2008.5 - 2 * R, 9);
  });

  it('ignores a touch that did not approach from inside', () => {
    // Day T reopens below the low and closes back above twice: not from inside, so neither that nor the 03:00 sweep counts.
    const candles = fixture(T, longBars(T)).map((c) =>
      c.openTimeMs === at('2026-01-13', '18:15') ? { ...c, open: 1989.6, high: 1990, low: 1989.5, close: 1989.6 } : c,
    );
    expect(run(pdSweep, candles)).toEqual([]);
  });

  it('ignores ticks in the 17:00–18:15 reopen', () => {
    const candles = fixture(T, longBars(T)).map((c) =>
      c.openTimeMs === at('2026-01-13', '17:30') ? { ...c, low: 1985 } : c,
    );
    expect(run(pdSweep, candles)[0]).toMatchObject({ setupKey: '2026-01-14:PDL', entry: 1991.5 });
  });

  it('drops the setup after two closes in a row below the level', () => {
    const bars = { ...longBars(T), [at(T, '03:05')]: [1989.6, 1989.9, 1989.3, 1989.7] as Bar };
    expect(run(pdSweep, fixture(T, bars))).toEqual([]);
  });

  it('drops the setup when price runs 1 ATR past the level', () => {
    const bars = { ...longBars(T), [at(T, '03:05')]: [1989.6, 1991, 1987.5, 1990.5] as Bar };
    expect(run(pdSweep, fixture(T, bars))).toEqual([]);
  });

  it('expires when no sweep is confirmed within 5 candles', () => {
    const bars: Record<number, Bar> = { [at(T, '03:00')]: [1991, 1991.5, 1989.4, 1989.6] };
    // Closes after the break alternate above, below, above, below: the 5th close ends the setup unconfirmed,
    // so the two closes above at 03:25 and 03:30 come too late.
    ['03:05', '03:10', '03:15', '03:20'].forEach((hhmm, i) => (bars[at(T, hhmm)] = [1989.8, 1990.4, 1989.4, i % 2 ? 1989.6 : 1990.1]));
    bars[at(T, '03:25')] = [1990.1, 1990.6, 1989.9, 1990.3];
    bars[at(T, '03:30')] = [1990.3, 1990.8, 1990.1, 1990.5];
    expect(run(pdSweep, fixture(T, bars))).toEqual([]);
  });

  it('gives the same signals after a restart mid-setup', () => {
    const candles = fixture(T, longBars(T));
    const split = candles.findIndex((c) => c.openTimeMs === at(T, '03:10')); // sweep marked, waiting for the second close
    const all = run(pdSweep, candles);
    expect(all).toHaveLength(2);
    expect(runSplit(pdSweep, candles, split)).toEqual(all);
  });

  it('uses the 17:00 New York roll in the March weeks', () => {
    const D = '2026-03-11';
    const [trig] = run(pdSweep, fixture(D, longBars(D)));
    expect(trig.setupKey).toBe('2026-03-11:PDL');
    expect(iso(trig.atMs)).toBe('2026-03-11T07:15:00.000Z'); // EDT
    expect(iso(trig.expiresAtMs)).toBe('2026-03-11T21:00:00.000Z');
  });

  it('uses Friday levels on Monday across the weekend gap', () => {
    const monday = '2026-01-12';
    const candles = fixture(monday, longBars(monday), at('2026-01-08', '17:00'), at('2026-01-11', '18:00'));
    expect(run(pdSweep, candles)[0]).toMatchObject({ setupKey: '2026-01-12:PDL', entry: 1991.5 });
  });

  it('validates params', () => {
    expect(pdSweep.parseParams({})).toEqual({});
    expect(() => pdSweep.parseParams(3)).toThrow();
    expect(getStrategy('pd_sweep')).toBe(pdSweep);
  });
});
