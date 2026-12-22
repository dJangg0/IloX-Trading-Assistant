import { describe, expect, it } from 'vitest';
import { MarketStore } from '../src/marketStore.js';
import { donchian, type DonchianState } from '../src/strategies/donchian.js';
import { replay } from '../src/strategies/driver.js';
import type { Candle } from '../src/types/market.js';

type Bar = [o: number, h: number, l: number, c: number];
const M15 = 900_000;
const DAY = 86_400_000;
const T0 = Date.parse('2026-12-18T16:00:00Z'); // Friday 11:00 New York

/** One 5m candle per 15m slot, so each 15m candle has exactly these levels. Bars 24+ resume Sunday 17:00 New York. */
const candles = (list: Bar[]): Candle[] =>
  list.map(([open, high, low, close], i) => ({
    symbol: 'XAUUSD', timeframe: '5m', openTimeMs: T0 + i * M15 + (i >= 24 ? 2 * DAY : 0), open, high, low, close, isClosed: true,
  }));

const FLAT: Bar = [100, 101, 99, 100];
/** 20 quiet bars, a close above the 20-high, 15 rising bars, then a drop through the trailing stop. */
const LONG_RUN: Bar[] = [
  ...Array<Bar>(20).fill(FLAT),
  [100, 103, 99.5, 102.5],
  ...Array.from({ length: 15 }, (_, k): Bar => [103 + k, 104.5 + k, 102.5 + k, 104 + k]),
  [118, 118.5, 100, 101],
  FLAT,
];
const mirror = (bars: Bar[]): Bar[] => bars.map(([o, h, l, c]) => [200 - o, 200 - l, 200 - h, 200 - c]);

const run = (bars: Bar[]) => replay(donchian, {}, candles(bars), { timeframe: '15m' });

describe('Donchian breakout', () => {
  it('triggers a long on a close above the 20-candle high and exits on the trailing stop', () => {
    const { signals } = run(LONG_RUN);
    const bars = candles(LONG_RUN);
    expect(signals.map((s) => [s.stage, s.side])).toEqual([['TRIGGERED', 'LONG'], ['EXIT', 'LONG']]); // rising closes ignored
    expect(signals[0]).toMatchObject({
      setupKey: `${new Date(bars[20].openTimeMs).toISOString()}:LONG`,
      entry: 102.5,
      stop: 99,
      target: null,
      maxChase: 103.375,
      atMs: bars[21].openTimeMs,
      expiresAtMs: bars[21].openTimeMs + 300_000,
    });
    expect(signals[0].reason).toMatch(/many small losses/);
    expect(signals[1]).toMatchObject({ exitReason: 'trail', exitPrice: 107.5, stop: 107.5 });
    expect(signals[1].outcomeR).toBeCloseTo(5 / 3.5, 10);
  });

  it('mirrors for a short', () => {
    const { signals } = run(mirror(LONG_RUN));
    expect(signals.map((s) => [s.stage, s.side])).toEqual([['TRIGGERED', 'SHORT'], ['EXIT', 'SHORT']]);
    expect(signals[0]).toMatchObject({ entry: 97.5, stop: 101, maxChase: 96.625 });
    expect(signals[1]).toMatchObject({ exitReason: 'trail', exitPrice: 92.5 });
  });

  it('stays quiet without a close beyond the channel', () => {
    expect(run([...Array<Bar>(20).fill(FLAT), [100, 101.5, 99.5, 101], FLAT, FLAT]).signals).toEqual([]);
  });

  it('only ever trails the stop up', () => {
    const store = new MarketStore('XAUUSD');
    let state = donchian.init();
    const stops: number[] = [];
    for (const c of candles(LONG_RUN.slice(0, 36))) {
      ({ state } = replay(donchian, {}, [c], { state, store, timeframe: '15m' }));
      if (state.open[0]) stops.push(state.open[0].stop);
    }
    expect(stops).toEqual([...stops].sort((a, b) => a - b));
    expect([stops[0], stops.at(-1)]).toEqual([99, 106.5]); // 107.5 once bar 35 closes
  });

  it('takes the other side after an exit', () => {
    const { signals } = run([...LONG_RUN.slice(0, 37), [101, 101.5, 98, 98.5], FLAT]);
    expect(signals.map((s) => [s.stage, s.side])).toEqual([['TRIGGERED', 'LONG'], ['EXIT', 'LONG'], ['TRIGGERED', 'SHORT']]);
    expect(signals[2]).toMatchObject({ entry: 98.5, stop: 118.5 });
  });

  it('gives the same signals after a restart mid-idea', () => {
    const bars = candles(LONG_RUN);
    const full = run(LONG_RUN).signals;
    const first = replay(donchian, {}, bars.slice(0, 25), { timeframe: '15m' });
    const state = JSON.parse(JSON.stringify(first.state)) as DonchianState;
    const rest = replay(donchian, {}, bars.slice(25), { state, store: first.store, timeframe: '15m' });
    expect([...first.signals, ...rest.signals]).toEqual(full);
  });
});
