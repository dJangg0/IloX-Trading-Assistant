import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fmtClock } from './format';
import { gmtLabel, sessionBoxes, sessionTime } from './sessions';
import { LONDON, NEW_YORK, TOKYO } from './strategy';

const M5 = 300_000;
const bars = (fromIso: string, count: number, tfMs = M5) =>
  Array.from({ length: count }, (_, i) => {
    const time = (Date.parse(fromIso) + i * tfMs) / 1000;
    return { time, open: 100, high: 100 + i, low: 100 - i, close: 100 };
  });

test('boxes the London and New York ranges with start, end, high and low (winter)', () => {
  // 07:30Z–09:30Z: London 08:00–08:30 is 08:00Z–08:30Z in December.
  const boxes = sessionBoxes(bars('2026-12-22T07:30:00Z', 24), M5);
  const london = boxes.find((b) => b.name === 'London open')!;
  assert.equal(new Date(london.from * 1000).toISOString(), '2026-12-22T08:00:00.000Z');
  assert.equal(new Date(london.to * 1000).toISOString(), '2026-12-22T08:25:00.000Z');
  assert.equal(london.high, 111); // bars 6..11
  assert.equal(london.low, 89);
  assert.equal(boxes.find((b) => b.name === 'Asian range')!.to, Date.parse('2026-12-22T07:55:00Z') / 1000);
});

test('follows the March weeks when New York has changed clocks and London has not', () => {
  // 2026-03-16: New York on EDT, so 08:45 NY = 12:45Z.
  const ny = sessionBoxes(bars('2026-03-16T12:30:00Z', 12), M5).find((b) => b.name === 'New York open')!;
  assert.equal(new Date(ny.from * 1000).toISOString(), '2026-03-16T12:45:00.000Z');
  assert.equal(new Date(ny.to * 1000).toISOString(), '2026-03-16T13:00:00.000Z');
});

test('skips sessions whose window does not fit the timeframe', () => {
  const names = sessionBoxes(bars('2026-12-22T00:00:00Z', 24, 3_600_000), 3_600_000).map((b) => b.name);
  assert.deepEqual(names, ['Asian range', 'Judas range']); // the 30- and 20-minute ranges can't be drawn from 1h candles
});

test('the Judas range runs 20:00 to midnight New York, across the UTC date', () => {
  // December: 20:00–00:00 NY = 01:00Z–05:00Z the next UTC day.
  const judas = sessionBoxes(bars('2026-12-22T00:00:00Z', 72), M5, ['Judas range']);
  assert.equal(judas.length, 1);
  assert.equal(new Date(judas[0].from * 1000).toISOString(), '2026-12-22T01:00:00.000Z');
  assert.equal(new Date(judas[0].to * 1000).toISOString(), '2026-12-22T04:55:00.000Z');
});

test('boxes the Tokyo open 09:00–09:30 Tokyo time (00:00Z–00:30Z)', () => {
  const tokyo = sessionBoxes(bars('2026-12-22T00:00:00Z', 12), M5).find((b) => b.name === 'Tokyo open')!;
  assert.equal(new Date(tokyo.from * 1000).toISOString(), '2026-12-22T00:00:00.000Z');
  assert.equal(new Date(tokyo.to * 1000).toISOString(), '2026-12-22T00:25:00.000Z');
  assert.equal(tokyo.high, 105);
});

test('GMT offsets follow each market on the date asked, including the March gap', () => {
  const winter = Date.parse('2026-12-22T12:00:00Z');
  const march = Date.parse('2026-03-16T12:00:00Z'); // New York on EDT, London still on GMT
  const summer = Date.parse('2026-07-01T12:00:00Z');
  assert.equal(gmtLabel(LONDON, winter), 'GMT+0');
  assert.equal(gmtLabel(NEW_YORK, winter), 'GMT-5');
  assert.equal(gmtLabel(TOKYO, winter), 'GMT+9');
  assert.equal(gmtLabel(LONDON, march), 'GMT+0');
  assert.equal(gmtLabel(NEW_YORK, march), 'GMT-4');
  assert.equal(gmtLabel(LONDON, summer), 'GMT+1');
});

test('sessionTime shows market time, offset and the device time', () => {
  const march = Date.parse('2026-03-16T12:00:00Z');
  assert.equal(
    sessionTime('08:45', NEW_YORK, march),
    `08:45 New York (GMT-4) · ${fmtClock(Date.parse('2026-03-16T12:45:00Z'))} your time`,
  );
  assert.equal(
    sessionTime('08:00', LONDON, march),
    `08:00 London (GMT+0) · ${fmtClock(Date.parse('2026-03-16T08:00:00Z'))} your time`,
  );
});
