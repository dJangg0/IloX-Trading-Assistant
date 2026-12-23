/**
 * How far each strategy's setup has formed, and what to draw for it. Pure: no clock, no fetch.
 * CONTRACT between Agent B1 (ChartPanel, annotations primitive, SetupTracker) and Agent B2 (this file's logic + tests).
 * Types are fixed; B2 implements `formation`. Steps index into STRATEGY_INFO[id].steps.
 *
 * Server signals are the authority for entry, stop, target and every stage; this file only adds what the server
 * does not send: ranges building live, range and level lines, sweeps seen, and how near price is to an edge.
 */
import type { ChartColor } from './chartColors';
import { fmtClock, fmtCountdown, fmtPrice, fmtR } from './format';
import { donchianChannel, tradingDayStartMs, type Levels } from './overlays';
import { CITY, ORB_SESSIONS } from './sessions';
import { LONDON, NEW_YORK, activeSignals, zonedTimeMs } from './strategy';
import { STRATEGY_INFO } from './strategyInfo';
import type { ChartCandle, MonitorView, Side, SignalDto, Stage, StrategyId, Timeframe } from './types';

/** `faded`: a past setup (earlier session or day, exited or cancelled idea), drawn at ~35% opacity. */
export type Drawing =
  /** Shaded rectangle, e.g. a session range. `live` = still building (dashed outline, pulsing label). Times in UTC seconds. */
  | { kind: 'box'; from: number; to: number; high: number; low: number; color: ChartColor; label: string; live: boolean; faded?: boolean }
  /** Horizontal level from `from` to the right edge of the chart (or to `to`). */
  | { kind: 'ray'; from: number; to: number | null; price: number; color: ChartColor; style: 'solid' | 'dashed' | 'dotted'; label: string; faded?: boolean }
  /** Translucent price zone, e.g. entry→target (green) and entry→stop (red) like TradingView's position tool. */
  | { kind: 'zone'; from: number; to: number | null; top: number; bottom: number; color: ChartColor; faded?: boolean }
  /**
   * Marker on a candle: BUY/SELL at a trigger, result at an exit, "Swept" at a sweep. `price`: the entry or swept
   * level to pin it to (atPriceBottom/atPriceTop); without it the marker sits above/below the bar.
   */
  | {
      kind: 'marker'; time: number; position: 'above' | 'below'; shape: 'arrowUp' | 'arrowDown' | 'circle' | 'square';
      color: ChartColor; text: string; price?: number; faded?: boolean;
    };

/** `failed`: the setup was cancelled at this step (the note says why). */
export type StepStatus = 'done' | 'active' | 'pending' | 'failed';

export interface Formation {
  /** Same length as STRATEGY_INFO[id].steps. */
  steps: { status: StepStatus; note: string | null }[];
  /** One line above the tracker, e.g. "London open: range locked, waiting for a break" or "Next: London open in 2h 14m". */
  headline: string;
  /** What the setup is about, e.g. "London open · 08:00–08:30 London". Null when not applicable. */
  focus: string | null;
  drawings: Drawing[];
}

export interface FormationInput {
  strategy: StrategyId;
  /** Candles of the timeframe on screen, oldest first. */
  candles: readonly ChartCandle[];
  timeframe: Timeframe;
  /** 5m candles (the rules' own feed) for strategies whose levels come from 5m data; may equal `candles`. Null if not loaded. */
  candles5m: readonly ChartCandle[] | null;
  /** Previous-day (pd_sweep) or 20-day (turtle_soup) levels, else null. */
  levels: Levels | null;
  /** This screen's signals for the symbol, newest first. */
  signals: readonly SignalDto[];
  /** Bollinger only: the monitor for this symbol and timeframe, if any. */
  monitor: MonitorView | null;
  price: number | null;
  nowMs: number;
}

export function formation(input: FormationInput): Formation {
  switch (input.strategy) {
    case 'bollinger_reversion':
      return bollinger(input, input.monitor);
    case 'asian_breakout':
      return rangeBreakout(input, [ASIAN]);
    case 'orb':
      return rangeBreakout(input, ORB);
    case 'judas':
      return judas(input);
    case 'donchian':
      return donchian(input);
    case 'pd_sweep':
      return pdSweep(input);
    case 'turtle_soup':
      return turtleSoup(input);
  }
}

// ---------- shared helpers ----------

const MIN = 60_000;
const DAY = 86_400_000;
const TF_SEC: Record<Timeframe, number> = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14_400 };

/** Open time (UTC seconds) of the on-screen candle holding `ms`, so every drawing lands on a real bar. */
const bar = (ms: number, tf: Timeframe) => Math.floor(ms / 1000 / TF_SEC[tf]) * TF_SEC[tf];
const p = fmtPrice;
const num = (x: number) => Math.abs(x).toFixed(2);
const verb = (side: Side) => (side === 'LONG' ? 'Buy' : 'Sell');
const left = (ms: number) => (ms >= 3_600_000 ? fmtCountdown(ms) : `${Math.max(1, Math.ceil(ms / MIN))}m`);
const priceOf = (input: FormationInput) => input.price ?? input.candles.at(-1)?.close ?? null;
const find = (signals: readonly SignalDto[], key: string, stage: Stage) =>
  signals.find((s) => s.setupKey === key && s.stage === stage);

/** The rules' 5m feed; a 1m or 5m chart can stand in while it loads. */
const feedOf = (input: FormationInput) =>
  input.candles5m ?? (input.timeframe === '5m' || input.timeframe === '1m' ? input.candles : null);

/**
 * Steps before `at` done, step `at` active (or `pending`/`failed`), the rest pending. `at` past the end = all done,
 * -1 = nothing started.
 */
function track(
  id: StrategyId, at: number, notes: readonly (string | null | undefined)[], status: StepStatus = 'active',
): Formation['steps'] {
  return STRATEGY_INFO[id].steps.map((_, i) => ({ status: i < at ? 'done' : i === at ? status : 'pending', note: notes[i] ?? null }));
}

const fade = (ds: Drawing[], faded: boolean): Drawing[] => (faded ? ds.map((d) => ({ ...d, faded: true })) : ds);

const dateFormats = new Map<string, Intl.DateTimeFormat>();
/** "2026-12-22": the zone's calendar date at `ms`, as the server writes it into setup keys. */
function zoneDate(ms: number, zone: string): string {
  let f = dateFormats.get(zone);
  if (!f) dateFormats.set(zone, (f = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' })));
  return f.format(ms);
}
const weekend = (date: string) => [0, 6].includes(new Date(`${date}T12:00:00Z`).getUTCDay());

function hiLo(candles: readonly ChartCandle[]): Levels {
  return { high: Math.max(...candles.map((c) => c.high)), low: Math.min(...candles.map((c) => c.low)) };
}

function rMultiple(s: SignalDto, price: number): number {
  const risk = Math.abs(s.entry - s.stop);
  return risk > 0 ? ((s.side === 'LONG' ? 1 : -1) * (price - s.entry)) / risk : 0;
}

const triggerNote = (t: SignalDto) => `${t.side === 'LONG' ? 'BUY' : 'SELL'} at ${p(t.entry)} · ${fmtClock(t.atMs)}`;
const tradeNote = (t: SignalDto, price: number | null) =>
  `${t.side === 'LONG' ? 'Long' : 'Short'} from ${p(t.entry)} · SL ${p(t.stop)}` +
  (t.target === null ? '' : ` · TP ${p(t.target)}`) +
  (price === null ? '' : ` · ${fmtR(rMultiple(t, price))} now`);
const exitText = (x: SignalDto) =>
  `${x.exitReason === 'target' ? 'TP' : x.exitReason === 'stop' || x.exitReason === 'trail' ? 'SL' : 'Exit'} ${fmtR(x.outcomeR)}`;

/**
 * BUY/SELL marker, entry, stop and target lines with their zones from the trigger to the exit (or the right edge).
 * Trades other than the `current` setup are faded.
 */
function tradeDrawings(signals: readonly SignalDto[], tf: Timeframe, trailing: boolean, current: (key: string) => boolean): Drawing[] {
  return signals
    .filter((s) => s.stage === 'TRIGGERED')
    .flatMap((t) => {
      const exit = find(signals, t.setupKey, 'EXIT');
      const from = bar(t.atMs, tf);
      const to = exit ? bar(exit.atMs, tf) : null;
      const long = t.side === 'LONG';
      const out: Drawing[] = [
        { kind: 'marker', time: from, position: long ? 'below' : 'above', shape: long ? 'arrowUp' : 'arrowDown', color: long ? 'up' : 'down', text: long ? 'BUY' : 'SELL', price: t.entry },
        { kind: 'ray', from, to, price: t.entry, color: 'entry', style: 'solid', label: `Entry ${p(t.entry)}` },
        { kind: 'ray', from, to, price: t.stop, color: 'stop', style: 'dotted', label: trailing ? `Trailing stop ${p(t.stop)}` : `SL ${p(t.stop)} (−1R)` },
        { kind: 'zone', from, to, top: Math.max(t.entry, t.stop), bottom: Math.min(t.entry, t.stop), color: 'stop' },
      ];
      if (t.target !== null) {
        const r = Math.abs(t.target - t.entry) / Math.abs(t.entry - t.stop);
        out.push(
          { kind: 'ray', from, to, price: t.target, color: 'target', style: 'dashed', label: `TP ${p(t.target)} (+${r.toFixed(1)}R)` },
          { kind: 'zone', from, to, top: Math.max(t.entry, t.target), bottom: Math.min(t.entry, t.target), color: 'target' },
        );
      }
      if (exit) {
        const color: ChartColor = exit.exitReason === 'time' ? 'mid' : (exit.outcomeR ?? 0) >= 0 ? 'up' : 'down';
        out.push({ kind: 'marker', time: bar(exit.atMs, tf), position: long ? 'above' : 'below', shape: 'circle', color, text: exitText(exit) });
      }
      return fade(out, !current(t.setupKey));
    });
}

/**
 * A READY setup's pending entry, stop and target while it waits. Nothing once it triggered (the trade's own lines
 * replace it) or was cancelled (the tracker's failed step says why).
 */
function readyRays(
  ready: SignalDto, group: readonly SignalDto[], from: number, to: number | null, edges: readonly number[], stopNote: string,
): Drawing[] {
  if (find(group, ready.setupKey, 'TRIGGERED') || find(group, ready.setupKey, 'CANCELLED')) return [];
  const out: Drawing[] = [{ kind: 'ray', from, to, price: ready.entry, color: 'entry', style: 'dashed', label: `${verb(ready.side)} stop ${p(ready.entry)}` }];
  // A stop on the range edge is already drawn as that edge.
  if (!edges.includes(ready.stop)) out.push({ kind: 'ray', from, to, price: ready.stop, color: 'stop', style: 'dotted', label: `SL ${p(ready.stop)} ${stopNote}` });
  if (ready.target !== null) out.push({ kind: 'ray', from, to, price: ready.target, color: 'target', style: 'dashed', label: `TP ${p(ready.target)}` });
  return out;
}

/** First candle trading above `high` and first trading below `low`. */
function sweeps(candles: readonly ChartCandle[], { high, low }: Levels) {
  return { high: candles.find((c) => c.high > high), low: candles.find((c) => c.low < low) };
}

/** Small box from the level to the wick tip, plus a marker naming the level. */
function sweepDrawings(s: ReturnType<typeof sweeps>, lv: Levels, tf: Timeframe, names: readonly [string, string]): Drawing[] {
  const out: Drawing[] = [];
  if (s.high) {
    const t = bar(s.high.time * 1000, tf);
    out.push(
      { kind: 'box', from: t, to: t, high: s.high.high, low: lv.high, color: 'sweep', label: 'Sweep', live: false },
      { kind: 'marker', time: t, position: 'above', shape: 'square', color: 'sweep', text: `Swept ${names[0]}`, price: lv.high },
    );
  }
  if (s.low) {
    const t = bar(s.low.time * 1000, tf);
    out.push(
      { kind: 'box', from: t, to: t, high: lv.low, low: s.low.low, color: 'sweep', label: 'Sweep', live: false },
      { kind: 'marker', time: t, position: 'below', shape: 'square', color: 'sweep', text: `Swept ${names[1]}`, price: lv.low },
    );
  }
  return out;
}

function sweepNote(s: ReturnType<typeof sweeps>, lv: Levels, names: readonly [string, string]): string | null {
  const parts = [
    s.high && `Swept ${names[0]} ${p(lv.high)} by ${num(s.high.high - lv.high)}`,
    s.low && `Swept ${names[1]} ${p(lv.low)} by ${num(lv.low - s.low.low)}`,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : null;
}

function levelRays(lv: Levels, from: number, names: readonly [string, string]): Drawing[] {
  return [
    { kind: 'ray', from, to: null, price: lv.high, color: 'locked', style: 'dashed', label: `${names[0]} ${p(lv.high)}` },
    { kind: 'ray', from, to: null, price: lv.low, color: 'locked', style: 'dashed', label: `${names[1]} ${p(lv.low)}` },
  ];
}

/** "3.70 below PDH · 2.10 above PDL" */
const distanceNote = (lv: Levels, price: number, names: readonly [string, string]) =>
  `${num(lv.high - price)} ${price <= lv.high ? 'below' : 'above'} ${names[0]} · ${num(price - lv.low)} ${price >= lv.low ? 'above' : 'below'} ${names[1]}`;

// ---------- session ranges: Asian Range, Opening Range, Judas ----------

interface RangeSession {
  key: string | null; // setupKey segment after the date (ORB), null when the key is `${date}:${side}`
  name: string;
  zone: string;
  start: string;
  end: string;
  cancel: string; // an untriggered setup ends here (Judas: the sweep window ends)
  startsDayBefore?: boolean; // Judas: the range opens at 20:00 the evening before the setup's date
  edges: readonly [string, string];
}

const ASIAN: RangeSession = { key: null, name: 'Asian range', zone: LONDON, start: '00:00', end: '08:00', cancel: '12:00', edges: ['Range H', 'Range L'] };
const ORB: RangeSession[] = ORB_SESSIONS.map((s) => ({ key: s.key, name: `${s.name} open`, zone: s.zone, start: s.start, end: s.end, cancel: s.cancel, edges: ['Range H', 'Range L'] }));
const JUDAS: RangeSession = { key: null, name: 'Judas range', zone: NEW_YORK, start: '20:00', end: '00:00', cancel: '05:00', startsDayBefore: true, edges: ['NY H', 'NY L'] };

interface Win {
  s: RangeSession;
  date: string; // the setup keys' date
  start: number;
  end: number;
  cancelAt: number;
  candles: ChartCandle[]; // 5m candles inside the window so far
  signals: SignalDto[]; // this window's signals, newest first
}

/** Every weekday window from a day before the feed starts to four days ahead (past a weekend), oldest first. */
function windows(sessions: readonly RangeSession[], feed: readonly ChartCandle[] | null, signals: readonly SignalDto[], nowMs: number): Win[] {
  const from = Math.min(feed?.length ? feed[0].time * 1000 : nowMs, nowMs) - DAY;
  const out: Win[] = [];
  for (const s of sessions) {
    for (let day = zonedTimeMs('12:00', s.zone, from); day < nowMs + 4 * DAY; day += DAY) {
      const date = zoneDate(day, s.zone);
      if (weekend(date)) continue;
      const start = zonedTimeMs(s.start, s.zone, s.startsDayBefore ? day - DAY : day);
      const end = zonedTimeMs(s.end, s.zone, day);
      const prefix = s.key ? `${date}:${s.key}:` : `${date}:`;
      out.push({
        s, date, start, end,
        cancelAt: zonedTimeMs(s.cancel, s.zone, day),
        candles: feed?.filter((c) => c.time * 1000 >= start && c.time * 1000 < end) ?? [],
        signals: signals.filter((x) => x.setupKey.startsWith(prefix)),
      });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

/** The window the tracker follows: one in play, else today's with a setup, else the next one. */
function pickWindow(wins: readonly Win[], signals: readonly SignalDto[], nowMs: number): Win {
  const live = new Set(activeSignals(signals, nowMs).map((s) => s.setupKey));
  const started = wins.filter((w) => w.start <= nowMs).reverse();
  return (
    started.find((w) => nowMs < w.cancelAt || w.signals.some((s) => live.has(s.setupKey))) ??
    started.find((w) => w.signals.length > 0 && zoneDate(nowMs, w.s.zone) === w.date) ??
    wins.find((w) => w.start > nowMs) ??
    started[0] ??
    wins[0]
  );
}

/** "12/30 min" for short windows, "3h 05m left" for long ones. */
function progress(w: Win, nowMs: number): string {
  const total = (w.end - w.start) / MIN;
  return total <= 60 ? `${Math.floor((nowMs - w.start) / MIN)}/${total} min` : `${left(w.end - nowMs)} left`;
}

/** Live box while building; then the locked box, its high/low extended right, and any READY entry levels. */
function rangeDrawings(w: Win, input: FormationInput): Drawing[] {
  const { timeframe: tf, nowMs } = input;
  if (!w.candles.length || w.start > nowMs) return [];
  const { high, low } = hiLo(w.candles);
  const from = bar(w.start, tf);
  const last = bar(w.candles.at(-1)!.time * 1000, tf);
  if (nowMs < w.end) {
    return [{ kind: 'box', from, to: last, high, low, color: 'building', live: true, label: `${w.s.name} · building · ${progress(w, nowMs)}` }];
  }
  const rayFrom = bar(w.end, tf);
  const trig = w.signals.find((s) => s.stage === 'TRIGGERED');
  // Once a side triggers, the range lines stop at the trigger bar and the trade's lines take over.
  const to = trig ? bar(trig.atMs, tf) : nowMs < w.cancelAt ? null : bar(w.cancelAt, tf);
  const [hName, lName] = w.s.edges;
  return [
    { kind: 'box', from, to: last, high, low, color: 'locked', live: false, label: `${w.s.name} · range ${num(high - low)}` },
    { kind: 'ray', from: rayFrom, to, price: high, color: 'locked', style: 'dashed', label: `${hName} ${p(high)}` },
    { kind: 'ray', from: rayFrom, to, price: low, color: 'locked', style: 'dashed', label: `${lName} ${p(low)}` },
    ...w.signals
      .filter((s) => s.stage === 'READY')
      .flatMap((r) => (trig ? [] : readyRays(r, w.signals, rayFrom, to, [high, low], '(−1R)'))),
  ];
}

const focusOf = (s: RangeSession) => `${s.name} · ${s.start}–${s.end} ${CITY[s.zone]}`;

/** The parts every session range shares: drawings, the followed window and its first two phases. */
function sessionRange(input: FormationInput, sessions: readonly RangeSession[]) {
  const feed = feedOf(input);
  const wins = windows(sessions, feed, input.signals, input.nowMs);
  const w = pickWindow(wins, input.signals, input.nowMs);
  const current = new Set(w.signals.map((s) => s.setupKey));
  const drawings = [
    ...wins.flatMap((x) => fade(rangeDrawings(x, input), x !== w)),
    ...tradeDrawings(input.signals, input.timeframe, false, (key) => current.has(key)),
  ];
  const hl = w.candles.length ? `H ${p(hiLo(w.candles).high)} · L ${p(hiLo(w.candles).low)}` : feed ? 'No 5m candles in the window' : 'Loading 5m candles';
  const base = { focus: focusOf(w.s), drawings };
  let early: Formation | null = null;
  if (input.nowMs < w.start) {
    early = { ...base, steps: track(input.strategy, -1, []), headline: `Next: ${w.s.name} in ${left(w.start - input.nowMs)}` };
  } else if (input.nowMs < w.end) {
    early = {
      ...base,
      steps: track(input.strategy, 0, [`${hl} · ${progress(w, input.nowMs)}`]),
      headline: `${w.s.name}: range building, entry levels arrive when it locks`,
    };
  }
  return { w, hl, base, early };
}

function rangeBreakout(input: FormationInput, sessions: readonly RangeSession[]): Formation {
  const { w, hl, base, early } = sessionRange(input, sessions);
  if (early) return early;
  const { strategy: id, nowMs } = input;
  const name = w.s.name;
  const price = priceOf(input);
  const locked = w.candles.length ? `${hl} · width ${num(hiLo(w.candles).high - hiLo(w.candles).low)}` : hl;
  const trig = w.signals.find((s) => s.stage === 'TRIGGERED');
  if (trig) {
    const exit = find(w.signals, trig.setupKey, 'EXIT');
    if (exit) return { ...base, steps: track(id, 4, [locked, null, triggerNote(trig), `Closed ${exitText(exit)}`]), headline: `${name}: trade closed ${exitText(exit)}` };
    return {
      ...base,
      steps: track(id, 3, [locked, null, triggerNote(trig), tradeNote(trig, price)]),
      headline: `${name}: ${trig.side === 'LONG' ? 'buy' : 'sell'} trade running`,
    };
  }
  const readies = w.signals.filter((s) => s.stage === 'READY');
  if (!readies.length) {
    const waiting = nowMs - w.end < 10 * MIN;
    const note = waiting ? 'Entry levels arrive with the Ready alert' : 'No setup: range skipped (too small, too wide or thin data)';
    return { ...base, steps: track(id, 1, [locked, note], waiting ? 'active' : 'failed'), headline: `${name}: range locked${waiting ? '' : ', no setup'}` };
  }
  const open = readies.filter((r) => !find(w.signals, r.setupKey, 'CANCELLED'));
  if (!open.length) {
    const why = `Cancelled: no break before ${w.s.cancel} ${CITY[w.s.zone]}`;
    return { ...base, steps: track(id, 1, [locked, why], 'failed'), headline: `${name}: no break, setup cancelled` };
  }
  const levels = open.map((r) => `${verb(r.side)} stop ${p(r.entry)}`).join(' · ');
  const away = price === null ? '' : ` · ${open.map((r) => `${num(r.entry - price)} to ${verb(r.side).toLowerCase()}`).join(' / ')}`;
  return { ...base, steps: track(id, 1, [locked, levels + away]), headline: `${name}: range locked, waiting for a break` };
}

function judas(input: FormationInput): Formation {
  const { w, hl, base, early } = sessionRange(input, [JUDAS]);
  const { timeframe: tf, nowMs } = input;
  // The sweep window and sweeps for every locked range on screen.
  for (const x of windows([JUDAS], feedOf(input), [], nowMs)) {
    if (!x.candles.length || nowMs < x.end) continue;
    const range = hiLo(x.candles);
    const sweepStart = zonedTimeMs('02:00', NEW_YORK, x.end);
    const inWindow = (feedOf(input) ?? []).filter((c) => c.time * 1000 >= sweepStart && c.time * 1000 < x.cancelAt);
    const box = inWindow.length ? hiLo([...x.candles, ...inWindow]) : range;
    const past = x.start !== w.start;
    base.drawings.push(
      ...fade([
        { kind: 'box', from: bar(sweepStart, tf), to: bar(x.cancelAt - 1, tf), ...box, color: 'cancelled', label: 'Sweep window', live: false },
        ...sweepDrawings(sweeps(inWindow, range), range, tf, x.s.edges),
      ], past),
    );
  }
  if (early) return early;
  const sweepStart = zonedTimeMs('02:00', NEW_YORK, w.end);
  if (nowMs < sweepStart) {
    return { ...base, steps: track('judas', 1, [hl, `Sweep window opens in ${left(sweepStart - nowMs)}`]), headline: 'Judas: range set, waiting for 02:00 New York' };
  }
  const range = w.candles.length ? hiLo(w.candles) : null;
  const inWindow = (feedOf(input) ?? []).filter((c) => c.time * 1000 >= sweepStart && c.time * 1000 < w.cancelAt);
  const swept = range ? sweepNote(sweeps(inWindow, range), range, w.s.edges) : null;
  const trig = w.signals.find((s) => s.stage === 'TRIGGERED');
  const exit = trig && find(w.signals, trig.setupKey, 'EXIT');
  const open = nowMs < w.cancelAt;
  if (exit) return { ...base, steps: track('judas', 4, [hl, null, swept, `Closed ${exitText(exit)}`]), headline: `Judas: trade closed ${exitText(exit)}` };
  if (trig) {
    return {
      ...base,
      steps: track('judas', 3, [hl, null, swept, tradeNote(trig, priceOf(input))]),
      headline: `Judas: ${trig.side === 'LONG' ? 'buy' : 'sell'} trade running`,
    };
  }
  if (swept) {
    return {
      ...base,
      steps: track('judas', 2, [hl, null, `${swept} · ${open ? 'waiting for a 5m close back inside' : 'no reclaim in time'}`], open ? 'active' : 'failed'),
      headline: open ? 'Judas: range swept, waiting for a close back inside' : 'Judas: no reclaim today',
    };
  }
  return {
    ...base,
    steps: track('judas', 1, [hl, open ? `Watching until 05:00 New York · ${left(w.cancelAt - nowMs)} left` : 'No sweep today'], open ? 'active' : 'failed'),
    headline: open ? 'Judas: watching for a poke beyond the range' : 'Judas: no sweep today',
  };
}

// ---------- daily levels: Previous-Day Sweep, Turtle Soup ----------

/** Today's candles (trading day from 17:00 New York) from whichever feed reaches back further. */
function todayCandles(input: FormationInput, dayStart: number): ChartCandle[] {
  const feed = feedOf(input);
  const src = feed?.length && feed[0].time <= (input.candles[0]?.time ?? Infinity) ? feed : input.candles;
  return src.filter((c) => c.time * 1000 >= dayStart);
}

const PD_NAMES = ['PDH', 'PDL'] as const;
const TURTLE_NAMES = ['20D H', '20D L'] as const;

function pdSweep(input: FormationInput): Formation {
  const { levels: lv, nowMs, timeframe: tf, signals } = input;
  const today = (key: string) => signals.some((x) => x.setupKey === key && x.atMs >= tradingDayStartMs(nowMs));
  const drawings = tradeDrawings(signals, tf, false, today);
  if (!lv) return { steps: track('pd_sweep', 0, ["Loading yesterday's high and low"]), headline: "Loading yesterday's levels", focus: null, drawings };
  const dayStart = tradingDayStartMs(nowMs);
  const s = sweeps(todayCandles(input, dayStart), lv);
  drawings.unshift(...levelRays(lv, bar(dayStart, tf), PD_NAMES), ...sweepDrawings(s, lv, tf, PD_NAMES));
  const base = { focus: `PDH ${p(lv.high)} · PDL ${p(lv.low)} · day ends 17:00 New York`, drawings };
  const hl = `PDH ${p(lv.high)} · PDL ${p(lv.low)}`;
  const swept = sweepNote(s, lv, PD_NAMES);
  const price = priceOf(input);
  const trig = activeSignals(signals, nowMs).find((x) => x.stage === 'TRIGGERED');
  const exit = signals.find((x) => x.stage === 'EXIT' && x.atMs >= dayStart);
  if (trig) {
    return { ...base, steps: track('pd_sweep', 3, [hl, null, swept, tradeNote(trig, price)]), headline: `Level swept: ${trig.side === 'LONG' ? 'buy' : 'sell'} trade running` };
  }
  if (exit) return { ...base, steps: track('pd_sweep', 4, [hl, null, swept, `Closed ${exitText(exit)}`]), headline: `Previous-day sweep: trade closed ${exitText(exit)}` };
  if (swept) {
    return { ...base, steps: track('pd_sweep', 2, [hl, null, `${swept} · waiting for two 5m closes back inside`]), headline: 'Level swept: waiting for a reclaim' };
  }
  return {
    ...base,
    steps: track('pd_sweep', 1, [hl, price === null ? null : distanceNote(lv, price, PD_NAMES)]),
    headline: "Waiting for price to poke through yesterday's high or low",
  };
}

function turtleSoup(input: FormationInput): Formation {
  const { levels: lv, nowMs, timeframe: tf, signals } = input;
  // A Turtle Soup trade runs for days: every trade still open is current.
  const live = new Set(activeSignals(signals, nowMs).map((x) => x.setupKey));
  const current = (key: string) => live.has(key) || signals.some((x) => x.setupKey === key && x.atMs >= tradingDayStartMs(nowMs));
  const drawings = tradeDrawings(signals, tf, true, current);
  if (!lv) return { steps: track('turtle_soup', 0, ['Loading the 20-day high and low']), headline: 'Loading 20-day levels', focus: null, drawings };
  const dayStart = tradingDayStartMs(nowMs);
  const s = sweeps(todayCandles(input, dayStart), lv);
  const readies = signals.filter((x) => x.stage === 'READY' && x.atMs >= dayStart);
  drawings.unshift(
    ...levelRays(lv, bar(dayStart, tf), TURTLE_NAMES),
    ...sweepDrawings(s, lv, tf, TURTLE_NAMES),
    ...readies.flatMap((r) => readyRays(r, signals, bar(r.atMs, tf), null, [], '(provisional)')),
  );
  const base = { focus: `20-day high ${p(lv.high)} · low ${p(lv.low)}`, drawings };
  const hl = `20D H ${p(lv.high)} · 20D L ${p(lv.low)}`;
  const broke = sweepNote(s, lv, TURTLE_NAMES);
  const price = priceOf(input);
  const trig = activeSignals(signals, nowMs).find((x) => x.stage === 'TRIGGERED');
  const exit = signals.find((x) => x.stage === 'EXIT' && x.atMs >= dayStart);
  if (trig) {
    return { ...base, steps: track('turtle_soup', 3, [hl, broke, triggerNote(trig), tradeNote(trig, price)]), headline: `Turtle Soup: ${trig.side === 'LONG' ? 'buy' : 'sell'} trade running` };
  }
  if (exit) return { ...base, steps: track('turtle_soup', 4, [hl, broke, null, `Closed ${exitText(exit)}`]), headline: `Turtle Soup: trade closed ${exitText(exit)}` };
  const open = readies.filter((r) => !find(signals, r.setupKey, 'CANCELLED'));
  if (broke || open.length) {
    const entries = open.map((r) => `${verb(r.side)} stop ${p(r.entry)}`).join(' · ');
    return {
      ...base,
      steps: track('turtle_soup', 1, [hl, [broke, entries].filter(Boolean).join(' · ')]),
      headline: 'Broke a 20-day extreme: waiting for price to fail back through the entry',
    };
  }
  return {
    ...base,
    steps: track('turtle_soup', 0, [price === null ? hl : `${hl} · ${distanceNote(lv, price, TURTLE_NAMES)}`]),
    headline: 'Waiting for today to trade beyond a 20-day extreme',
  };
}

// ---------- Donchian ----------

function donchian(input: FormationInput): Formation {
  const { timeframe: tf, nowMs } = input;
  const onTf = STRATEGY_INFO.donchian.signalTimeframes.includes(tf);
  const signals = onTf ? input.signals.filter((s) => s.timeframe === tf) : input.signals;
  // The newest trade is the current one; older ones fade.
  const newest = signals.find((s) => s.stage === 'TRIGGERED')?.setupKey;
  const base = { focus: `20-candle channel on ${onTf ? tf : '15m or 1h'} candles`, drawings: tradeDrawings(signals, tf, true, (key) => key === newest) };
  const ch = onTf ? donchianChannel(input.candles) : null;
  const high = ch?.upper.at(-1)?.value;
  const low = ch?.lower.at(-1)?.value;
  const channel = high !== undefined && low !== undefined ? `H ${p(high)} · L ${p(low)}` : onTf ? 'Needs 21 candles' : 'Switch to 15m or 1h to see the channel';
  const trig = activeSignals(signals, nowMs).find((s) => s.stage === 'TRIGGERED');
  const exit = signals.find((s) => s.stage === 'EXIT' && s.atMs >= tradingDayStartMs(nowMs));
  const price = priceOf(input);
  if (trig) {
    return { ...base, steps: track('donchian', 3, [channel, null, triggerNote(trig), tradeNote(trig, price)]), headline: `Donchian: ${trig.side === 'LONG' ? 'buy' : 'sell'} trend trade running` };
  }
  if (exit) return { ...base, steps: track('donchian', 4, [channel, null, null, `Closed ${exitText(exit)}`]), headline: `Donchian: trade closed ${exitText(exit)}` };
  if (high === undefined || low === undefined || price === null) {
    return { ...base, steps: track('donchian', 1, [channel], 'pending'), headline: onTf ? 'Waiting for 21 candles' : 'Switch to 15m or 1h to follow the channel' };
  }
  const toHigh = high - price;
  const toLow = price - low;
  const nearHigh = toHigh <= toLow;
  const edge = nearHigh
    ? toHigh < 0 ? 'Above the 20-candle high: a close here buys' : `${num(toHigh)} below the 20-candle high`
    : toLow < 0 ? 'Below the 20-candle low: a close here sells' : `${num(toLow)} above the 20-candle low`;
  const near = Math.min(toHigh, toLow) <= 0.25 * (high - low);
  return {
    ...base,
    steps: track('donchian', 1, [channel, edge], near ? 'active' : 'pending'),
    headline: near
      ? `Waiting for a ${tf} candle to close ${nearHigh ? `above ${p(high)}` : `below ${p(low)}`}`
      : 'Inside the channel: waiting for price to reach an edge',
  };
}

// ---------- Bollinger ----------

/** SQLite "YYYY-MM-DD HH:MM:SS" (UTC, no zone) or ISO. */
const parseUtc = (s: string) => Date.parse(s.includes('T') ? s : `${s.replace(' ', 'T')}Z`);

function bollinger(input: FormationInput, m: MonitorView | null): Formation {
  const id = 'bollinger_reversion';
  if (!m) return { steps: track(id, -1, []), headline: 'Add a monitor on this timeframe to track it.', focus: null, drawings: [] };
  const base = { focus: `${m.timeframe} · BB ${m.bbPeriod}, ${m.bbStdDev} · alert at ${Math.round(m.reversionPct * 100)}% back`, drawings: [] };
  const price = m.price ?? input.price;
  const bands = m.upper !== null && m.lower !== null ? `Upper ${p(m.upper)} · Lower ${p(m.lower)}` : 'Bands warming up';
  if (m.fsmState === 'NEUTRAL') {
    const last = m.lastTriggeredAt ? parseUtc(m.lastTriggeredAt) : NaN;
    if (input.nowMs - last < 5 * MIN) {
      return { ...base, steps: track(id, 3, [bands, null, null, `Alert at ${fmtClock(last)}`]), headline: 'Alert: price snapped back toward the middle' };
    }
    return { ...base, steps: track(id, 0, [bands]), headline: 'Watching: waiting for price to touch a band' };
  }
  const lower = m.fsmState === 'ARMED_LOWER';
  const band = lower ? m.lower : m.upper;
  const alertAt = lower ? m.tBull : m.tBear;
  const side = lower ? 'lower' : 'upper';
  const alert = alertAt === null ? null : `Alert at ${p(alertAt)}${price === null ? '' : ` · ${num(alertAt - price)} away`}`;
  const inside = price !== null && band !== null && (lower ? price > band : price < band);
  if (inside) {
    return { ...base, steps: track(id, 2, [bands, `Touched the ${side} band`, alert]), headline: `Recovering toward the middle${alertAt === null ? '' : `: alert at ${p(alertAt)}`}` };
  }
  return { ...base, steps: track(id, 1, [bands, [`Beyond the ${side} band`, alert].filter(Boolean).join(' · ')]), headline: `Armed: price stretched past the ${side} band` };
}
