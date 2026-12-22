import { test } from 'node:test';
import assert from 'node:assert/strict';
import { donchianChannel, priorDaysLevels, tradingDayStartMs } from './overlays';

const H1 = 3_600_000;
const bar = (ms: number, high: number, low: number) => ({ time: ms / 1000, open: low, high, low, close: high });

test('the Donchian channel uses only the candles before each one', () => {
  const candles = [1, 2, 3, 4, 5].map((v, i) => bar(i * 60_000, 100 + v, 100 - v));
  const ch = donchianChannel(candles, 3);
  assert.deepEqual(
    ch.upper.map((p) => p.value),
    [103, 104],
  );
  assert.deepEqual(
    ch.lower.map((p) => p.value),
    [97, 96],
  );
  assert.equal(ch.upper[0].time, candles[3].time);
});

test('the trading day rolls at 17:00 New York, winter and summer', () => {
  // December: 17:00 NY = 22:00Z.
  assert.equal(tradingDayStartMs(Date.parse('2026-12-22T21:59:00Z')), Date.parse('2026-12-21T22:00:00Z'));
  assert.equal(tradingDayStartMs(Date.parse('2026-12-22T22:00:00Z')), Date.parse('2026-12-22T22:00:00Z'));
  // July: 17:00 NY = 21:00Z.
  assert.equal(tradingDayStartMs(Date.parse('2026-07-15T21:30:00Z')), Date.parse('2026-07-15T21:00:00Z'));
});

test('prior-day levels skip today, and the cut-off first day when more days exist', () => {
  // Hourly bars from 2026-12-20 23:00Z to 2026-12-23 12:00Z: days opening 12-20 22:00Z (cut off), 12-21, 12-22 (today).
  const start = Date.parse('2026-12-20T23:00:00Z');
  const candles = Array.from({ length: 62 }, (_, i) => {
    const ms = start + i * H1;
    const day = tradingDayStartMs(ms);
    const v = day === Date.parse('2026-12-21T22:00:00Z') ? 50 : 10; // the 12-21 day swings widest
    return bar(ms, 2000 + v + (i % 3), 2000 - v - (i % 3));
  });
  const now = start + 61 * H1;
  assert.deepEqual(priorDaysLevels(candles, now, 1), { high: 2052, low: 1948 });
  // Two prior days (one cut off) are enough for count 2; three are not there.
  assert.deepEqual(priorDaysLevels(candles, now, 2), { high: 2052, low: 1948 });
  assert.equal(priorDaysLevels(candles, now, 3), null);
});
