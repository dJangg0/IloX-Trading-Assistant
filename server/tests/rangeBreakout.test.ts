import { describe, expect, it } from 'vitest';
import { replay } from '../src/strategies/driver.js';
import { asianBreakout, orb, type OrbParams } from '../src/strategies/rangeBreakout.js';
import { getStrategy } from '../src/strategies/registry.js';
import type { Signal } from '../src/strategies/types.js';
import type { Candle } from '../src/types/market.js';

const MIN5 = 300_000;
const T = (iso: string) => Date.parse(iso);

/** Quiet 5m candles (mid ± 1, open = close = mid) from `from` (inclusive) to `to` (exclusive), ISO UTC. */
function quiet(from: string, to: string, mid = 2000): Candle[] {
  const out: Candle[] = [];
  for (let t = T(from); t < T(to); t += MIN5) {
    out.push({ symbol: 'XAUUSD', timeframe: '5m', openTimeMs: t, open: mid, high: mid + 1, low: mid - 1, close: mid, isClosed: true });
  }
  return out;
}

/** Overwrites the candle opening at `iso`. */
function patch(list: Candle[], iso: string, p: Partial<Candle>): Candle[] {
  const c = list.find((k) => k.openTimeMs === T(iso));
  if (!c) throw new Error(`no candle at ${iso}`);
  Object.assign(c, p);
  return list;
}

const stages = (s: Signal[]) => s.map((x) => `${x.stage} ${x.side}`);

/** Asian day in winter (London = UTC): range 1995–2005 on `date`, ATR 2 at 08:00 → buffer 0.20. */
function asianDay(date = '2026-01-13', to = '13:00'): Candle[] {
  const day = quiet(`${date}T00:00Z`, `${date}T${to}Z`);
  patch(day, `${date}T03:00Z`, { high: 2005 });
  return patch(day, `${date}T05:00Z`, { low: 1995 });
}

const ASIAN = {} as Record<string, never>;

describe('Asian Breakout', () => {
  it('clean long: READY both sides at 08:00, trigger, cancel the other side, target at 2.5R', () => {
    const day = asianDay();
    patch(day, '2026-01-13T09:00Z', { open: 2000, high: 2006, low: 2000, close: 2006 });
    patch(day, '2026-01-13T09:05Z', { open: 2006, high: 2031, low: 2006, close: 2031 });
    const { signals } = replay(asianBreakout, ASIAN, day);
    expect(stages(signals)).toEqual(['READY LONG', 'READY SHORT', 'TRIGGERED LONG', 'CANCELLED SHORT', 'EXIT LONG']);
    const [long, short, trig, , exit] = signals;
    expect(long.setupKey).toBe('2026-01-13:LONG');
    expect(long.atMs).toBe(T('2026-01-13T08:00Z'));
    expect(long.expiresAtMs).toBe(T('2026-01-13T12:00Z'));
    expect(long.entry).toBeCloseTo(2005.2, 9);
    expect(long.stop).toBe(1995);
    expect(long.target).toBeCloseTo(2030.7, 9);
    expect(long.maxChase).toBeCloseTo(2007.75, 9);
    expect(long.reason).toContain('move the stop to entry');
    expect(short.entry).toBeCloseTo(1994.8, 9);
    expect(short.stop).toBe(2005);
    expect(short.target).toBeCloseTo(1969.3, 9);
    expect(trig.atMs).toBe(T('2026-01-13T09:02:30Z'));
    expect(trig.expiresAtMs).toBe(T('2026-01-13T21:00Z')); // 16:00 New York
    expect(exit.exitReason).toBe('target');
    expect(exit.outcomeR).toBeCloseTo(2.5, 9);
  });

  it('clean short', () => {
    const day = asianDay();
    patch(day, '2026-01-13T09:00Z', { open: 2000, high: 2000, low: 1994, close: 1994 });
    patch(day, '2026-01-13T09:05Z', { open: 1994, high: 1994, low: 1969, close: 1969 });
    const { signals } = replay(asianBreakout, ASIAN, day);
    expect(stages(signals)).toEqual(['READY LONG', 'READY SHORT', 'TRIGGERED SHORT', 'CANCELLED LONG', 'EXIT SHORT']);
    expect(signals[2].setupKey).toBe('2026-01-13:SHORT');
    expect(signals[4].exitPrice).toBeCloseTo(1969.3, 9);
  });

  it('caps the stop at 0.6% of entry', () => {
    const day = patch(patch(quiet('2026-01-13T00:00Z', '2026-01-13T09:00Z'), '2026-01-13T03:00Z', { high: 2010 }), '2026-01-13T05:00Z', { low: 1990 });
    const [long] = replay(asianBreakout, ASIAN, day).signals;
    expect(long.entry).toBeCloseTo(2010.2, 9);
    expect(long.stop).toBeCloseTo(2010.2 * 0.994, 9);
  });

  it('moves the stop to entry at +1.5R and exits there on a pullback', () => {
    const day = asianDay();
    patch(day, '2026-01-13T09:00Z', { open: 2000, high: 2006, low: 2000, close: 2006 });
    patch(day, '2026-01-13T09:05Z', { open: 2006, high: 2021, low: 2006, close: 2021 });
    patch(day, '2026-01-13T09:10Z', { open: 2021, high: 2021, low: 2004, close: 2004 });
    const exit = replay(asianBreakout, ASIAN, day).signals.at(-1)!;
    expect(exit.exitReason).toBe('trail');
    expect(exit.outcomeR).toBeCloseTo(0, 9);
  });

  it('skips days whose range is too small or too large', () => {
    expect(replay(asianBreakout, ASIAN, quiet('2026-01-13T00:00Z', '2026-01-13T13:00Z')).signals).toEqual([]);
    const wide = patch(quiet('2026-01-13T00:00Z', '2026-01-13T13:00Z'), '2026-01-13T03:00Z', { high: 2040, low: 1960 });
    expect(replay(asianBreakout, ASIAN, wide).signals).toEqual([]);
  });

  it('cancels both sides at 12:00 London with no trigger', () => {
    const { signals } = replay(asianBreakout, ASIAN, asianDay());
    expect(stages(signals)).toEqual(['READY LONG', 'READY SHORT', 'CANCELLED LONG', 'CANCELLED SHORT']);
    expect(signals[2].atMs).toBe(T('2026-01-13T12:00Z'));
  });

  it('both sides hit the same day: only the first triggers, the idea then stops out', () => {
    const day = asianDay();
    patch(day, '2026-01-13T09:00Z', { open: 2000, high: 2006, low: 2000, close: 2006 });
    patch(day, '2026-01-13T10:00Z', { open: 2000, high: 2000, low: 1990, close: 1990 });
    const { signals } = replay(asianBreakout, ASIAN, day);
    expect(stages(signals)).toEqual(['READY LONG', 'READY SHORT', 'TRIGGERED LONG', 'CANCELLED SHORT', 'EXIT LONG']);
    expect(signals[4].exitReason).toBe('stop');
  });

  it('restart mid-setup gives the same signals with no duplicates', () => {
    const day = asianDay();
    patch(day, '2026-01-13T09:00Z', { open: 2000, high: 2006, low: 2000, close: 2006 });
    patch(day, '2026-01-13T09:05Z', { open: 2006, high: 2031, low: 2006, close: 2031 });
    const full = replay(asianBreakout, ASIAN, day).signals;
    const cut = day.findIndex((c) => c.openTimeMs === T('2026-01-13T08:30Z'));
    const first = replay(asianBreakout, ASIAN, day.slice(0, cut));
    const state = JSON.parse(JSON.stringify(first.state));
    expect(state).toEqual(first.state);
    const second = replay(asianBreakout, ASIAN, day.slice(cut), { state, store: first.store });
    expect([...first.signals, ...second.signals]).toEqual(full);
  });

  it('keeps state JSON-safe while an idea is open', () => {
    const day = asianDay('2026-01-13', '09:30');
    patch(day, '2026-01-13T09:00Z', { open: 2000, high: 2006, low: 2000, close: 2006 });
    const { state } = replay(asianBreakout, ASIAN, day);
    expect(state.idea).not.toBeNull();
    expect(JSON.parse(JSON.stringify(state))).toEqual(state);
  });

  it('stamps each signal with the tick that met the rule (the service decides missed)', () => {
    const day = asianDay();
    patch(day, '2026-01-13T09:00Z', { open: 2000, high: 2006, low: 2000, close: 2006 });
    let seen = 0;
    replay(asianBreakout, ASIAN, day, {
      onSignals: (signals, tick) => {
        for (const s of signals) expect(s.atMs).toBe(tick.timestampMs);
        seen += signals.length;
      },
    });
    expect(seen).toBe(4);
  });

  it('uses 08:00 London in the March weeks when New York is already on summer time', () => {
    const day = asianDay('2026-03-17');
    patch(day, '2026-03-17T09:00Z', { open: 2000, high: 2006, low: 2000, close: 2006 });
    const { signals } = replay(asianBreakout, ASIAN, day);
    expect(signals[0].atMs).toBe(T('2026-03-17T08:00Z'));
    expect(signals[2].expiresAtMs).toBe(T('2026-03-17T20:00Z')); // 16:00 EDT
  });

  it('skips weekends and thin windows, but trades Monday after the weekend gap', () => {
    const fri = asianDay('2026-01-09', '22:00');
    const mon = asianDay('2026-01-12');
    const candles = [...fri, ...quiet('2026-01-11T23:00Z', '2026-01-12T00:00Z'), ...mon];
    const keys = replay(asianBreakout, ASIAN, candles).signals.filter((s) => s.stage === 'READY').map((s) => s.setupKey);
    expect(keys).toEqual(['2026-01-09:LONG', '2026-01-09:SHORT', '2026-01-12:LONG', '2026-01-12:SHORT']);

    // Holiday: only 06:00–08:00 of the window traded (24 of 96 candles).
    const thin = asianDay().filter((c) => c.openTimeMs >= T('2026-01-13T06:00Z'));
    patch(thin, '2026-01-13T06:00Z', { high: 2005, low: 1995 });
    expect(replay(asianBreakout, ASIAN, thin).signals).toEqual([]);
  });

  it('parses params', () => {
    expect(asianBreakout.parseParams(undefined)).toEqual({});
    expect(() => asianBreakout.parseParams('x')).toThrow();
    expect(getStrategy('asian_breakout')).toBe(asianBreakout);
  });
});

const OFF = { asia: false, london: false, newYork: false, cost: 0.3 };
const ASIA_ORB: OrbParams = { ...OFF, asia: true };
const LONDON_ORB: OrbParams = { ...OFF, london: true };
const NY_ORB: OrbParams = { ...OFF, newYork: true };
const ALL_ORB = orb.defaults;
const BUF = 0.1 * (31 / 14); // ATR14 when the range closes: twelve TR 2, one TR 4, one TR 3

/** Asia ORB day: range 1998–2003 from 09:00–09:30 Tokyo (00:00–00:30 UTC), quiet at 2000 from 22:00 UTC the day before. */
function asiaDay(date: string, to: string): Candle[] {
  const prev = new Date(T(`${date}T00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const day = quiet(`${prev}T22:00Z`, `${date}T${to}Z`);
  patch(day, `${date}T00:10Z`, { high: 2003 });
  return patch(day, `${date}T00:20Z`, { low: 1998 });
}

/** London ORB day in winter: range 1998–2003 from 08:00–08:30 UTC. */
function londonDay(): Candle[] {
  const day = quiet('2026-01-13T06:00Z', '2026-01-13T12:30Z');
  patch(day, '2026-01-13T08:10Z', { high: 2003 });
  return patch(day, '2026-01-13T08:20Z', { low: 1998 });
}

/**
 * New York ORB with the window opening at `startIso` (08:45 NY): prior session quiet at `prev`,
 * window opens at 2003 with range 2002–2006, afterwards quiet at 2004 (inside the range).
 */
function nyDay(fromIso: string, startIso: string, toIso: string, prev = 2000): Candle[] {
  const start = T(startIso);
  const before = quiet(fromIso, startIso, prev);
  const window = [0, 1, 2, 3].map((i): Candle => ({
    symbol: 'XAUUSD', timeframe: '5m', openTimeMs: start + i * MIN5, open: 2003, high: i === 1 ? 2006 : 2004, low: i === 2 ? 2002 : 2003, close: 2003, isClosed: true,
  }));
  return [...before, ...window, ...quiet(new Date(start + 4 * MIN5).toISOString(), toIso, 2004)];
}

describe('Opening Range Breakout', () => {
  it('london: both sides with buffer, 2R target, setup key carries the session', () => {
    const day = londonDay();
    patch(day, '2026-01-13T09:00Z', { open: 2000, high: 2004, low: 2000, close: 2004 });
    patch(day, '2026-01-13T09:05Z', { open: 2004, high: 2014, low: 2004, close: 2014 });
    const { signals } = replay(orb, LONDON_ORB, day);
    expect(stages(signals)).toEqual(['READY LONG', 'READY SHORT', 'TRIGGERED LONG', 'CANCELLED SHORT', 'EXIT LONG']);
    const buf = BUF;
    const [long, short] = signals;
    expect(long.setupKey).toBe('2026-01-13:london:LONG');
    expect(long.atMs).toBe(T('2026-01-13T08:30Z'));
    expect(long.entry).toBeCloseTo(2003 + buf, 9);
    expect(long.stop).toBe(1998);
    expect(long.target).toBeCloseTo(2003 + buf + 2 * (5 + buf), 9);
    expect(short.entry).toBeCloseTo(1998 - buf, 9);
    expect(short.stop).toBe(2003);
    expect(signals[4].outcomeR).toBeCloseTo(2, 9);
  });

  it('london: skips a range under 5 × cost and cancels with no break by 12:00 London', () => {
    expect(replay(orb, { ...LONDON_ORB, cost: 2 }, londonDay()).signals).toEqual([]);
    const { signals } = replay(orb, LONDON_ORB, londonDay());
    expect(stages(signals)).toEqual(['READY LONG', 'READY SHORT', 'CANCELLED LONG', 'CANCELLED SHORT']);
    expect(signals[0].expiresAtMs).toBe(T('2026-01-13T12:00Z'));
  });

  it('new_york in March (EDT, London still GMT): one side, no target, time exit at 17:00 New York', () => {
    const day = nyDay('2026-03-16T12:00Z', '2026-03-17T12:45Z', '2026-03-17T21:30Z');
    patch(day, '2026-03-17T13:10Z', { open: 2003, high: 2007, low: 2003, close: 2006.5 });
    const { signals } = replay(orb, NY_ORB, day);
    expect(stages(signals)).toEqual(['READY LONG', 'TRIGGERED LONG', 'EXIT LONG']);
    const [ready, trig, exit] = signals;
    expect(ready.setupKey).toBe('2026-03-17:new_york:LONG');
    expect(ready.atMs).toBe(T('2026-03-17T13:05Z'));
    expect(ready.entry).toBe(2006);
    expect(ready.stop).toBe(2002);
    expect(ready.target).toBeNull();
    expect(ready.reason).toContain('previous close of 2000.00');
    expect(ready.expiresAtMs).toBe(T('2026-03-17T21:00Z'));
    expect(trig.expiresAtMs).toBe(T('2026-03-17T21:00Z'));
    expect(exit.exitReason).toBe('time');
    expect(exit.atMs).toBe(T('2026-03-17T21:00Z'));
  });

  it('new_york: price through the opposite edge first cancels; no daily close or small gap skips', () => {
    const day = nyDay('2026-03-16T12:00Z', '2026-03-17T12:45Z', '2026-03-17T15:00Z');
    patch(day, '2026-03-17T13:10Z', { open: 2003, high: 2003, low: 2001, close: 2001 });
    expect(stages(replay(orb, NY_ORB, day).signals)).toEqual(['READY LONG', 'CANCELLED LONG']);

    const noHistory = nyDay('2026-03-17T10:00Z', '2026-03-17T12:45Z', '2026-03-17T15:00Z');
    expect(replay(orb, NY_ORB, noHistory).signals).toEqual([]);

    // Opens 0.50 above the previous close: under 3 × cost.
    expect(replay(orb, NY_ORB, nyDay('2026-03-16T12:00Z', '2026-03-17T12:45Z', '2026-03-17T15:00Z', 2002.5)).signals).toEqual([]);
  });

  it('new_york on Monday uses Friday’s close across the weekend gap', () => {
    const fri = quiet('2026-01-09T12:00Z', '2026-01-09T22:00Z');
    const mon = nyDay('2026-01-11T23:00Z', '2026-01-12T13:45Z', '2026-01-12T15:00Z'); // 08:45 EST = 13:45Z
    const { signals } = replay(orb, NY_ORB, [...fri, ...mon]);
    expect(signals[0].setupKey).toBe('2026-01-12:new_york:LONG');
    expect(signals[0].atMs).toBe(T('2026-01-12T14:05Z'));
  });

  it('asia: clean long with exact levels, READY at 09:30 Tokyo, cancel 13:00 Tokyo, time exit 08:00 London', () => {
    const day = asiaDay('2026-01-13', '06:00');
    patch(day, '2026-01-13T01:00Z', { open: 2000, high: 2004, low: 2000, close: 2004 });
    patch(day, '2026-01-13T01:05Z', { open: 2004, high: 2014, low: 2004, close: 2014 });
    const { signals } = replay(orb, ASIA_ORB, day);
    expect(stages(signals)).toEqual(['READY LONG', 'READY SHORT', 'TRIGGERED LONG', 'CANCELLED SHORT', 'EXIT LONG']);
    const [long, short, trig, , exit] = signals;
    expect(long.setupKey).toBe('2026-01-13:asia:LONG');
    expect(long.atMs).toBe(T('2026-01-13T00:30Z'));
    expect(long.expiresAtMs).toBe(T('2026-01-13T04:00Z'));
    expect(long.reason).toContain('Asia opening range (not tested on gold yet)');
    expect(long.entry).toBeCloseTo(2003 + BUF, 9);
    expect(long.stop).toBe(1998);
    expect(long.target).toBeCloseTo(2003 + BUF + 2 * (5 + BUF), 9);
    expect(short.entry).toBeCloseTo(1998 - BUF, 9);
    expect(short.stop).toBe(2003);
    expect(trig.expiresAtMs).toBe(T('2026-01-13T08:00Z'));
    expect(exit.exitReason).toBe('target');
    expect(exit.outcomeR).toBeCloseTo(2, 9);
  });

  it('asia: clean short in summer exits at 08:00 London (07:00 UTC)', () => {
    const day = asiaDay('2026-07-14', '08:00');
    patch(day, '2026-07-14T01:00Z', { open: 2000, high: 2000, low: 1997, close: 1997 });
    const { signals } = replay(orb, ASIA_ORB, day);
    expect(stages(signals)).toEqual(['READY LONG', 'READY SHORT', 'TRIGGERED SHORT', 'CANCELLED LONG', 'EXIT SHORT']);
    const [, short, trig, , exit] = signals;
    expect(short.setupKey).toBe('2026-07-14:asia:SHORT');
    expect(short.atMs).toBe(T('2026-07-14T00:30Z'));
    expect(short.entry).toBeCloseTo(1998 - BUF, 9);
    expect(short.stop).toBe(2003);
    expect(short.target).toBeCloseTo(1998 - BUF - 2 * (5 + BUF), 9);
    expect(trig.expiresAtMs).toBe(T('2026-07-14T07:00Z'));
    expect(exit.exitReason).toBe('time');
    expect(exit.atMs).toBe(T('2026-07-14T07:00Z'));
  });

  it('asia: cancels at 13:00 Tokyo and skips a weekend in Tokyo', () => {
    const { signals } = replay(orb, ASIA_ORB, asiaDay('2026-01-13', '06:00'));
    expect(stages(signals)).toEqual(['READY LONG', 'READY SHORT', 'CANCELLED LONG', 'CANCELLED SHORT']);
    expect(signals[2].atMs).toBe(T('2026-01-13T04:00Z'));
    expect(replay(orb, ASIA_ORB, asiaDay('2026-01-11', '06:00')).signals).toEqual([]); // Sunday
  });

  /**
   * Winter Tuesday 2026-01-13 with all three sessions: Asia short hits its target, London long runs to its
   * 16:00 New York time exit while New York (window 13:45–14:05 UTC, opens 2003 above the 2000 close) triggers long.
   */
  function fullDay(): Candle[] {
    const day = [
      ...quiet('2026-01-12T12:00Z', '2026-01-13T13:45Z'),
      ...nyDay('2026-01-13T13:45Z', '2026-01-13T13:45Z', '2026-01-13T22:30Z'),
    ];
    patch(day, '2026-01-13T00:10Z', { high: 2003 });
    patch(day, '2026-01-13T00:20Z', { low: 1998 });
    patch(day, '2026-01-13T01:00Z', { open: 2000, high: 2000, low: 1997, close: 1997 });
    patch(day, '2026-01-13T01:05Z', { open: 1997, high: 1997, low: 1987, close: 1987 });
    patch(day, '2026-01-13T08:10Z', { high: 2003 });
    patch(day, '2026-01-13T08:20Z', { low: 1998 });
    patch(day, '2026-01-13T09:00Z', { open: 2000, high: 2004, low: 2000, close: 2004 });
    return patch(day, '2026-01-13T14:10Z', { open: 2003, high: 2007, low: 2003, close: 2006.5 });
  }

  it('one monitor: Asia, London and New York fire independently on one day', () => {
    const { signals } = replay(orb, ALL_ORB, fullDay());
    expect(signals.map((s) => `${s.stage} ${s.setupKey}`)).toEqual([
      'READY 2026-01-13:asia:LONG',
      'READY 2026-01-13:asia:SHORT',
      'TRIGGERED 2026-01-13:asia:SHORT',
      'CANCELLED 2026-01-13:asia:LONG',
      'EXIT 2026-01-13:asia:SHORT',
      'READY 2026-01-13:london:LONG',
      'READY 2026-01-13:london:SHORT',
      'TRIGGERED 2026-01-13:london:LONG',
      'CANCELLED 2026-01-13:london:SHORT',
      'READY 2026-01-13:new_york:LONG',
      'TRIGGERED 2026-01-13:new_york:LONG',
      'EXIT 2026-01-13:london:LONG',
      'EXIT 2026-01-13:new_york:LONG',
    ]);
    const at = (stage: string, key: string) => signals.find((s) => s.stage === stage && s.setupKey === key)!.atMs;
    expect(at('READY', '2026-01-13:asia:LONG')).toBe(T('2026-01-13T00:30Z'));
    expect(at('READY', '2026-01-13:london:LONG')).toBe(T('2026-01-13T08:30Z'));
    expect(at('READY', '2026-01-13:new_york:LONG')).toBe(T('2026-01-13T14:05Z'));
    expect(at('EXIT', '2026-01-13:london:LONG')).toBe(T('2026-01-13T21:00Z'));
    expect(at('EXIT', '2026-01-13:new_york:LONG')).toBe(T('2026-01-13T22:00Z'));
  });

  it('a session switched off sends nothing and leaves the others unchanged', () => {
    const full = replay(orb, ALL_ORB, fullDay()).signals;
    for (const [key, session] of [['asia', 'asia'], ['london', 'london'], ['newYork', 'new_york']] as const) {
      const { signals } = replay(orb, { ...ALL_ORB, [key]: false }, fullDay());
      expect(signals).toEqual(full.filter((s) => !s.setupKey.includes(`:${session}:`)));
    }
  });

  it('restart mid-day across sessions gives identical signals', () => {
    const day = fullDay();
    const full = replay(orb, ALL_ORB, day).signals;
    // 10:00: Asia done, London idea open. 14:10: London idea open, New York READY pending.
    for (const iso of ['2026-01-13T10:00Z', '2026-01-13T14:10Z']) {
      const cut = day.findIndex((c) => c.openTimeMs === T(iso));
      const first = replay(orb, ALL_ORB, day.slice(0, cut));
      const state = JSON.parse(JSON.stringify(first.state));
      expect(state).toEqual(first.state);
      const second = replay(orb, ALL_ORB, day.slice(cut), { state, store: first.store });
      expect([...first.signals, ...second.signals]).toEqual(full);
    }
  });

  it('parses params with defaults and rejects bad values', () => {
    expect(orb.parseParams(undefined)).toEqual({ asia: true, london: true, newYork: true, cost: 0.3 });
    expect(orb.parseParams({ preset: 'new_york', asia: false })).toEqual({ asia: false, london: true, newYork: true, cost: 0.3 });
    expect(orb.parseParams({ asia: false, london: false, cost: 0.5 })).toEqual({ asia: false, london: false, newYork: true, cost: 0.5 });
    expect(() => orb.parseParams('x')).toThrow();
    expect(() => orb.parseParams({ asia: false, london: false, newYork: false })).toThrow();
    expect(() => orb.parseParams({ london: 'yes' })).toThrow();
    expect(() => orb.parseParams({ newYork: 1 })).toThrow();
    expect(() => orb.parseParams({ cost: 0 })).toThrow();
    expect(() => orb.parseParams({ cost: -1 })).toThrow();
    expect(() => orb.parseParams({ cost: Number.NaN })).toThrow();
    expect(() => orb.parseParams({ cost: Infinity })).toThrow();
    expect(() => orb.parseParams({ cost: '1' })).toThrow();
    expect(getStrategy('orb')).toBe(orb);
  });
});
