import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fmtClock } from './format';
import { gmtLabel, sessionTime } from './sessions';
import { LONDON, NEW_YORK, TOKYO } from './strategy';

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
