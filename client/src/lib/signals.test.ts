import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LONDON, NEW_YORK, activeSignals, stageWord, strategyLabel, zonedTimeMs } from './strategy';
import { signalToast } from './alerts';
import { fmtClock, fmtCountdown, fmtR } from './format';
import type { SignalDto } from './types';

const signal = (id: string, over: Partial<SignalDto> = {}): SignalDto => ({
  id,
  ruleId: 'r1',
  strategy: 'asian_breakout',
  symbol: 'XAUUSD',
  timeframe: '5m',
  setupKey: '2026-12-22:LONG',
  stage: 'READY',
  side: 'LONG',
  entry: 2650.1,
  stop: 2640,
  target: 2675.35,
  maxChase: 2652.63,
  trendScore: 0.5,
  trendLabel: 'With trend',
  outcomeR: null,
  exitReason: null,
  missed: false,
  reason: 'Asian range set.',
  expiresAtMs: 2_000,
  atMs: 1_000,
  createdAt: '2026-12-22 08:00:00',
  ...over,
});

test('activeSignals keeps the newest signal per setup while READY (unexpired) or TRIGGERED', () => {
  const list = [
    signal('s4', { setupKey: 'd:SHORT', stage: 'CANCELLED' }),
    signal('s3', { setupKey: 'd:LONG', stage: 'TRIGGERED' }),
    signal('s2', { setupKey: 'd:SHORT' }),
    signal('s1', { setupKey: 'd:LONG' }),
    signal('s0', { setupKey: 'old:LONG', expiresAtMs: 500 }),
  ];
  assert.deepEqual(activeSignals(list, 1_000).map((s) => s.id), ['s3']);
});

test('activeSignals keeps both READY sides and drops an expired READY', () => {
  const list = [signal('b', { setupKey: 'd:SHORT' }), signal('a', { setupKey: 'd:LONG' })];
  assert.deepEqual(activeSignals(list, 1_000).map((s) => s.id), ['b', 'a']);
  assert.deepEqual(activeSignals(list, 2_000), []);
});

test('stageWord uses "Level swept" for a Previous-Day Sweep trigger', () => {
  assert.equal(stageWord('TRIGGERED', 'pd_sweep'), 'Level swept');
  assert.equal(stageWord('TRIGGERED', 'orb'), 'Triggered');
  assert.equal(stageWord('EXIT', 'pd_sweep'), 'Exit');
});

test('strategyLabel prefixes experimental strategies and falls back to the id', () => {
  const metas = [{ id: 'judas' as const, label: 'Judas Swing', experimental: true, timeframes: ['5m' as const], defaults: {} }];
  assert.equal(strategyLabel('judas', metas), 'Experimental Judas Swing');
  assert.equal(strategyLabel('donchian', metas), 'donchian');
  assert.equal(strategyLabel('bollinger_reversion', []), 'Bollinger Reversion');
});

test('zonedTimeMs converts session times across both daylight-saving regimes', () => {
  const winter = Date.UTC(2026, 11, 22, 12);
  assert.equal(zonedTimeMs('08:00', LONDON, winter), Date.UTC(2026, 11, 22, 8, 0));
  assert.equal(zonedTimeMs('09:05', NEW_YORK, winter), Date.UTC(2026, 11, 22, 14, 5));
  const summer = Date.UTC(2026, 6, 1, 12);
  assert.equal(zonedTimeMs('08:00', LONDON, summer), Date.UTC(2026, 6, 1, 7, 0));
  assert.equal(zonedTimeMs('17:00', NEW_YORK, summer), Date.UTC(2026, 6, 1, 21, 0));
  // London and New York change clocks on different dates: 2026-03-10 is summer time in New York only.
  assert.equal(zonedTimeMs('08:00', LONDON, Date.UTC(2026, 2, 10, 12)), Date.UTC(2026, 2, 10, 8, 0));
  assert.equal(zonedTimeMs('08:00', NEW_YORK, Date.UTC(2026, 2, 10, 12)), Date.UTC(2026, 2, 10, 12, 0));
});

test('fmtCountdown and fmtR', () => {
  assert.equal(fmtCountdown(3_900_000), '1h 05m');
  assert.equal(fmtCountdown(249_000), '4m 09s');
  assert.equal(fmtCountdown(-5), '0s');
  assert.equal(fmtR(2.5), '+2.50R');
  assert.equal(fmtR(-1), '-1.00R');
  assert.equal(fmtR(null), '—');
});

test('signalToast words a READY idea like its push, with expiry in local time', () => {
  const s = signal('s1', { expiresAtMs: Date.UTC(2026, 11, 22, 12) });
  const t = signalToast(s, 'Asian Breakout');
  assert.equal(t.id, 'signal:s1');
  assert.equal(t.tone, 'bull');
  assert.equal(t.title, 'Ready · Asian Breakout · XAUUSD');
  assert.equal(
    t.body,
    `Buy above 2650.10 · Stop 2640.00 · Target 2675.35 · Valid until ${fmtClock(s.expiresAtMs)} · With trend`,
  );
});

test('signalToast: sweep trigger title, short without target, and an exit result in R', () => {
  const sweep = signalToast(
    signal('s2', { strategy: 'pd_sweep', stage: 'TRIGGERED', side: 'SHORT', target: null, maxChase: 2647.5, trendLabel: null }),
    'Experimental Previous-Day Sweep',
  );
  assert.equal(sweep.title, 'Level swept · Experimental Previous-Day Sweep · XAUUSD');
  assert.equal(sweep.tone, 'bear');
  assert.match(sweep.body, /^Sell near 2650\.10, not beyond 2647\.50 · Stop 2640\.00 · No fixed target · Valid until /);

  const exit = signalToast(signal('s3', { stage: 'EXIT', outcomeR: 2.5, reason: 'The long idea hit its target.' }), 'Asian Breakout');
  assert.equal(exit.title, 'Exit · Asian Breakout · XAUUSD');
  assert.equal(exit.body, 'The long idea hit its target. · Result +2.50R');
});
