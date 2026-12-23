import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formation, type Drawing, type FormationInput } from './formation';
import type { ChartCandle, MonitorView, SignalDto } from './types';

const M5 = 300_000;
const H1 = 3_600_000;
const ms = (iso: string) => Date.parse(iso);
const sec = (iso: string) => ms(iso) / 1000;

// London open 08:00–08:30Z (December): high 2651.20, low 2640.05. Outside it price sits at 2644–2646.
const LONDON_HIGHS = [2648, 2651.2, 2650, 2649, 2647, 2646];
const LONDON_LOWS = [2642, 2641, 2640.05, 2643, 2644, 2645];
function bars(fromIso: string, toIso: string, tfMs = M5): ChartCandle[] {
  const out: ChartCandle[] = [];
  for (let t = ms(fromIso); t < ms(toIso); t += tfMs) {
    const k = (t - ms('2026-12-22T08:00:00Z')) / M5;
    const inside = tfMs === M5 && k >= 0 && k < 6;
    out.push({ time: t / 1000, open: 2645, high: inside ? LONDON_HIGHS[k] : 2646, low: inside ? LONDON_LOWS[k] : 2644, close: 2645 });
  }
  return out;
}

const input = (over: Partial<FormationInput>): FormationInput => ({
  strategy: 'orb', candles: [], timeframe: '5m', candles5m: null, levels: null, signals: [], monitor: null, price: null, nowMs: 0, ...over,
});

const sig = (over: Partial<SignalDto>): SignalDto => ({
  id: 'x', ruleId: 'r', strategy: 'orb', symbol: 'XAUUSD', timeframe: '5m', setupKey: '', stage: 'READY', side: 'LONG',
  entry: 0, stop: 0, target: null, maxChase: 0, trendScore: null, trendLabel: null, outcomeR: null, exitReason: null,
  missed: false, reason: '', expiresAtMs: ms('2026-12-22T12:00:00Z'), atMs: ms('2026-12-22T08:30:00Z'), createdAt: '', ...over,
});

const READY_LONG = sig({ setupKey: '2026-12-22:london:LONG', entry: 2651.4, stop: 2640.05, target: 2674.1 });
const READY_SHORT = sig({ setupKey: '2026-12-22:london:SHORT', side: 'SHORT', entry: 2639.85, stop: 2651.2, target: 2617.15 });
const TRIGGERED = { ...READY_LONG, stage: 'TRIGGERED' as const, atMs: ms('2026-12-22T08:52:00Z') };
const CANCELLED = { ...READY_SHORT, stage: 'CANCELLED' as const, atMs: ms('2026-12-22T08:52:00Z') };
const EXIT = { ...READY_LONG, stage: 'EXIT' as const, atMs: ms('2026-12-22T10:00:00Z'), outcomeR: 2, exitReason: 'target' as const };

const of = <K extends Drawing['kind']>(f: { drawings: Drawing[] }, kind: K) =>
  f.drawings.filter((d): d is Extract<Drawing, { kind: K }> => d.kind === kind);
const statuses = (f: { steps: { status: string }[] }) => f.steps.map((s) => s.status);

test('ORB London building: live box, step 0 active with the range so far', () => {
  const candles = bars('2026-12-22T07:00:00Z', '2026-12-22T08:15:00Z');
  const f = formation(input({ candles, candles5m: candles, nowMs: ms('2026-12-22T08:12:00Z') }));
  const [box] = of(f, 'box');
  assert.equal(box.color, 'building');
  assert.equal(box.live, true);
  assert.equal(box.from, sec('2026-12-22T08:00:00Z'));
  assert.equal(box.high, 2651.2);
  assert.deepEqual(statuses(f), ['active', 'pending', 'pending', 'pending']);
  assert.match(f.steps[0].note!, /H 2651\.20 · L 2640\.05 · 12\/30 min/);
  assert.match(f.headline, /^London open: range building/);
  assert.equal(f.focus, 'London open · 08:00–08:30 London');
});

test('ORB locked without READY: range high/low rays, step 1 active', () => {
  const candles = bars('2026-12-22T07:00:00Z', '2026-12-22T08:45:00Z');
  const f = formation(input({ candles, candles5m: candles, nowMs: ms('2026-12-22T08:36:00Z') }));
  assert.equal(of(f, 'box')[0].color, 'locked');
  const rays = of(f, 'ray');
  assert.deepEqual(rays.map((r) => r.label), ['Range H 2651.20', 'Range L 2640.05']);
  assert.equal(rays[0].from, sec('2026-12-22T08:30:00Z'));
  assert.equal(rays[0].to, null);
  assert.deepEqual(statuses(f), ['done', 'active', 'pending', 'pending']);
  assert.match(f.steps[1].note!, /Entry levels arrive/);
});

test('ORB locked with READY: entry and target rays, distance to each level', () => {
  const candles = bars('2026-12-22T07:00:00Z', '2026-12-22T08:45:00Z');
  const f = formation(input({ candles, candles5m: candles, signals: [READY_SHORT, READY_LONG], price: 2648, nowMs: ms('2026-12-22T08:40:00Z') }));
  const labels = of(f, 'ray').map((r) => r.label);
  assert.ok(labels.includes('Buy stop 2651.40'));
  assert.ok(labels.includes('Sell stop 2639.85'));
  assert.ok(labels.includes('TP 2674.10'));
  assert.ok(!labels.some((l) => l.startsWith('SL')), 'stops sit on the range edges, already drawn');
  assert.deepEqual(statuses(f), ['done', 'active', 'pending', 'pending']);
  assert.match(f.steps[1].note!, /3\.40 to buy/);
  assert.match(f.headline, /waiting for a break/);
});

test('ORB TRIGGERED: BUY marker pinned to the entry, target and stop zones running', () => {
  const candles = bars('2026-12-22T07:00:00Z', '2026-12-22T09:00:00Z');
  const signals = [TRIGGERED, CANCELLED, READY_SHORT, READY_LONG];
  const f = formation(input({ candles, candles5m: candles, signals, price: 2655, nowMs: ms('2026-12-22T09:00:00Z') }));
  const buy = of(f, 'marker').find((m) => m.text === 'BUY')!;
  assert.deepEqual([buy.shape, buy.position, buy.color, buy.price, buy.time], ['arrowUp', 'below', 'up', 2651.4, sec('2026-12-22T08:50:00Z')]);
  const zones = of(f, 'zone');
  assert.deepEqual(zones.map((z) => [z.color, z.to]), [['stop', null], ['target', null]]);
  assert.deepEqual(statuses(f), ['done', 'done', 'done', 'active']);
  // The trade's lines replace the READY levels; the range lines end at the trigger bar.
  const labels = of(f, 'ray').map((r) => r.label);
  assert.deepEqual(labels, ['Range H 2651.20', 'Range L 2640.05', 'Entry 2651.40', 'SL 2640.05 (−1R)', 'TP 2674.10 (+2.0R)']);
  assert.equal(of(f, 'ray')[0].to, sec('2026-12-22T08:50:00Z'));
  assert.ok(!buy.faded, 'the focused setup is full strength');
});

test('ORB EXIT: result marker, zones end at the exit, all steps done', () => {
  const candles = bars('2026-12-22T07:00:00Z', '2026-12-22T10:05:00Z');
  const signals = [EXIT, TRIGGERED, CANCELLED, READY_SHORT, READY_LONG];
  const f = formation(input({ candles, candles5m: candles, signals, nowMs: ms('2026-12-22T10:05:00Z') }));
  const exit = of(f, 'marker').find((m) => m.shape === 'circle')!;
  assert.equal(exit.text, 'TP +2.00R');
  assert.equal(exit.color, 'up');
  assert.ok(of(f, 'zone').every((z) => z.to === sec('2026-12-22T10:00:00Z')));
  assert.deepEqual(statuses(f), ['done', 'done', 'done', 'done']);
  assert.match(f.headline, /trade closed TP \+2\.00R/);
});

test('ORB on a 1h chart: windows come from 5m candles, drawings snap to 1h bars', () => {
  const candles5m = bars('2026-12-22T07:00:00Z', '2026-12-22T09:00:00Z');
  const f = formation(input({
    timeframe: '1h', candles: bars('2026-12-22T00:00:00Z', '2026-12-22T10:00:00Z', H1), candles5m,
    signals: [TRIGGERED, CANCELLED, READY_SHORT, READY_LONG], nowMs: ms('2026-12-22T09:00:00Z'),
  }));
  const london = of(f, 'box').find((b) => b.label.startsWith('London'))!;
  assert.equal(london.from, sec('2026-12-22T08:00:00Z'));
  assert.equal(london.to, sec('2026-12-22T08:00:00Z'));
  assert.equal(london.high, 2651.2);
  assert.ok(of(f, 'ray').every((r) => r.from % 3600 === 0));
  assert.equal(of(f, 'marker').find((m) => m.text === 'BUY')!.time, sec('2026-12-22T08:00:00Z'));
});

test('next session: after London is over, the headline counts down to New York', () => {
  const f = formation(input({ timeframe: '15m', nowMs: ms('2026-12-22T12:30:00Z') }));
  assert.equal(f.headline, 'Next: New York open in 1h 15m'); // 08:45 New York = 13:45Z in December
  assert.deepEqual(statuses(f), ['pending', 'pending', 'pending', 'pending']);
  const weekend = formation(input({ nowMs: ms('2026-12-26T12:00:00Z') })); // Saturday
  assert.match(weekend.headline, /^Next: Asia open in 36h/);
});

test('Asian breakout cancelled without a break: step 1 failed', () => {
  const candles = bars('2026-12-22T00:00:00Z', '2026-12-22T09:00:00Z');
  const ready = sig({ strategy: 'asian_breakout', setupKey: '2026-12-22:LONG', entry: 2652, stop: 2640, target: 2682, atMs: ms('2026-12-22T08:00:00Z') });
  const cancel = { ...ready, stage: 'CANCELLED' as const, atMs: ms('2026-12-22T12:00:00Z') };
  const f = formation(input({ strategy: 'asian_breakout', candles, candles5m: candles, signals: [cancel, ready], nowMs: ms('2026-12-22T12:01:00Z') }));
  assert.deepEqual(statuses(f), ['done', 'failed', 'pending', 'pending']);
  assert.equal(f.steps[1].note, 'Cancelled: no break before 12:00 London');
  assert.deepEqual(of(f, 'ray').map((r) => r.label), ['Range H 2646.00', 'Range L 2644.00'], 'cancelled levels are dropped');
});

test('Judas: a poke below the overnight range inside 02:00–05:00 New York is a sweep', () => {
  // Range 20:00–00:00 New York = 01:00Z–05:00Z; sweep window 07:00Z–10:00Z.
  const candles: ChartCandle[] = [];
  for (let t = ms('2026-12-22T00:00:00Z'); t < ms('2026-12-22T08:00:00Z'); t += M5) {
    const sweep = t === ms('2026-12-22T07:30:00Z');
    candles.push({ time: t / 1000, open: 2645, high: 2650, low: sweep ? 2638 : 2640, close: 2645 });
  }
  const f = formation(input({ strategy: 'judas', candles, candles5m: candles, nowMs: ms('2026-12-22T08:00:00Z') }));
  assert.deepEqual(statuses(f), ['done', 'done', 'active', 'pending']);
  assert.match(f.steps[2].note!, /Swept NY L 2640\.00 by 2\.00/);
  const swept = of(f, 'marker').find((m) => m.text === 'Swept NY L')!;
  assert.deepEqual([swept.time, swept.price, swept.color], [sec('2026-12-22T07:30:00Z'), 2640, 'sweep']);
  assert.ok(of(f, 'box').some((b) => b.label === 'Sweep window'));
});

test('PD sweep: today trading above yesterday\'s high marks the sweep', () => {
  // Trading day from 17:00 New York = 22:00Z the day before.
  const candles: ChartCandle[] = [];
  for (let t = ms('2026-12-21T22:00:00Z'); t < ms('2026-12-22T15:00:00Z'); t += M5) {
    candles.push({ time: t / 1000, open: 2625, high: t === ms('2026-12-22T10:00:00Z') ? 2652 : 2630, low: 2620, close: 2625 });
  }
  const f = formation(input({
    strategy: 'pd_sweep', candles, candles5m: candles, levels: { high: 2650, low: 2600 }, price: 2640, nowMs: ms('2026-12-22T15:00:00Z'),
  }));
  const pdh = of(f, 'ray').find((r) => r.label === 'PDH 2650.00')!;
  assert.equal(pdh.from, sec('2026-12-21T22:00:00Z'));
  const swept = of(f, 'marker').find((m) => m.text === 'Swept PDH')!;
  assert.equal(swept.price, 2650);
  assert.deepEqual(statuses(f), ['done', 'done', 'active', 'pending']);
  assert.match(f.steps[2].note!, /Swept PDH 2650\.00 by 2\.00/);
});

test('Donchian: near the 20-candle high lights step 1, mid-channel does not', () => {
  const candles = Array.from({ length: 25 }, (_, i) => ({
    time: sec('2026-12-22T00:00:00Z') + i * 900, open: 105, high: i % 2 ? 110 : 106, low: i % 2 ? 104 : 100, close: 105,
  }));
  const near = formation(input({ strategy: 'donchian', timeframe: '15m', candles, price: 109.5, nowMs: ms('2026-12-22T06:15:00Z') }));
  assert.deepEqual(statuses(near), ['done', 'active', 'pending', 'pending']);
  assert.equal(near.steps[1].note, '0.50 below the 20-candle high');
  assert.equal(near.headline, 'Waiting for a 15m candle to close above 110.00');
  const mid = formation(input({ strategy: 'donchian', timeframe: '15m', candles, price: 105, nowMs: ms('2026-12-22T06:15:00Z') }));
  assert.equal(mid.steps[1].status, 'pending');
  const off = formation(input({ strategy: 'donchian', timeframe: '5m', candles, price: 105, nowMs: ms('2026-12-22T06:15:00Z') }));
  assert.match(off.steps[0].note!, /Switch to 15m or 1h/);
});

test('Bollinger: armed past the band, then recovering inside it; no monitor asks for one', () => {
  const monitor = {
    timeframe: '5m', bbPeriod: 20, bbStdDev: 2, reversionPct: 0.85, fsmState: 'ARMED_LOWER', lastTriggeredAt: null,
    upper: 2660, middle: 2630, lower: 2600, tBull: 2625.5, tBear: 2634.5, price: 2598,
  } as MonitorView;
  const armed = formation(input({ strategy: 'bollinger_reversion', monitor, nowMs: 0 }));
  assert.deepEqual(statuses(armed), ['done', 'active', 'pending', 'pending']);
  assert.deepEqual(armed.drawings, []);
  assert.equal(armed.focus, '5m · BB 20, 2 · alert at 85% back'); // reversionPct is a fraction
  const back = formation(input({ strategy: 'bollinger_reversion', monitor: { ...monitor, price: 2602 }, nowMs: 0 }));
  assert.deepEqual(statuses(back), ['done', 'done', 'active', 'pending']);
  assert.match(back.steps[2].note!, /Alert at 2625\.50 · 23\.50 away/);
  const none = formation(input({ strategy: 'bollinger_reversion', nowMs: 0 }));
  assert.equal(none.headline, 'Add a monitor on this timeframe to track it.');
});

test('Turtle Soup: a break of the 20-day high with a Ready sell lights step 1 and draws the sell stop', () => {
  const candles: ChartCandle[] = [];
  for (let t = ms('2026-12-21T22:00:00Z'); t < ms('2026-12-22T15:00:00Z'); t += M5) {
    candles.push({ time: t / 1000, open: 2645, high: t === ms('2026-12-22T10:00:00Z') ? 2655 : 2648, low: 2640, close: 2645 });
  }
  const ready = sig({
    strategy: 'turtle_soup', setupKey: '2026-12-22:SHORT', side: 'SHORT', entry: 2649.9, stop: 2655.5,
    atMs: ms('2026-12-22T10:05:00Z'), expiresAtMs: ms('2026-12-22T22:00:00Z'),
  });
  const base = { strategy: 'turtle_soup' as const, candles, candles5m: candles, levels: { high: 2650, low: 2600 }, price: 2647, nowMs: ms('2026-12-22T15:00:00Z') };
  const f = formation(input({ ...base, signals: [ready] }));
  assert.deepEqual(statuses(f), ['done', 'active', 'pending', 'pending']);
  assert.match(f.steps[1].note!, /Swept 20D H 2650\.00 by 5\.00 · Sell stop 2649\.90/);
  assert.ok(of(f, 'ray').some((r) => r.label === 'Sell stop 2649.90'));
  assert.ok(of(f, 'ray').some((r) => r.label === 'SL 2655.50 (provisional)'));
  const quiet = formation(input({ ...base, candles: candles.map((c) => ({ ...c, high: 2648 })), candles5m: null }));
  assert.deepEqual(statuses(quiet), ['active', 'pending', 'pending', 'pending']);
  assert.match(quiet.steps[0].note!, /3\.00 below 20D H · 47\.00 above 20D L/);
});
