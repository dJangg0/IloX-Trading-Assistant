/**
 * Range breakouts on 5m: the Asian Range Breakout and the Opening Range Breakout (Asia, London and New York
 * sessions in one monitor, each switchable).
 * One engine: fix a session range when its last 5m candle closes, send READY, trigger on a tick through an entry,
 * then track the idea to EXIT. Session times live in their home zone.
 */
import { LONDON, NEW_YORK, TOKYO, zonedDate, zonedParts, zonedTimeToUtcMs } from '../sessionClock.js';
import { buffer, checkExit, dir, exitSignal, maxChase, targetAtR, type OpenIdea } from './common.js';
import type { Side, Signal, Stage, Strategy, StrategyContext } from './types.js';

const FIVE_MIN = 300_000;
const SIDES: readonly Side[] = ['LONG', 'SHORT'];

interface Setup {
  setupKey: string;
  side: Side;
  entry: number;
  stop: number;
  target: number | null;
  cancelAtMs: number;
  endsAtMs: number;
  breakevenR: number | null; // move the tracked stop to entry at this many R
  cancelBeyondStop: boolean; // one-sided New York ORB: price through the opposite edge first cancels it
  reason: string; // READY text
}

export interface RangeState {
  date: string | null; // last home-zone date whose range was handled (fixed or skipped)
  pending: Setup[]; // READY, not yet triggered
  idea: (OpenIdea & { breakevenAt: number | null }) | null;
}

interface Range {
  high: number;
  low: number;
  close: number; // close of the last candle in the window
  openAtStart: number | null; // open of the window's first candle, if it exists
}

interface Plan {
  zone: string;
  start: string;
  end: string;
  setups(range: Range, date: string, ctx: StrategyContext): Setup[]; // [] skips the day
}

const fmt = (x: number) => x.toFixed(2);

function setup(
  setupKey: string,
  side: Side,
  entry: number,
  stop: number,
  targetR: number | null,
  times: { cancelAtMs: number; endsAtMs: number },
  intro: string,
  extra: Partial<Pick<Setup, 'breakevenR' | 'cancelBeyondStop'>> = {},
): Setup {
  const target = targetR === null ? null : targetAtR(side, entry, stop, targetR);
  const breakevenR = extra.breakevenR ?? null;
  const words = `${side === 'LONG' ? 'Buy above' : 'Sell below'} ${fmt(entry)}, stop ${fmt(stop)}, ${target === null ? 'no target' : `target ${fmt(target)}`}.`;
  const trail = breakevenR === null ? '' : ` At +${breakevenR}R (${fmt(targetAtR(side, entry, stop, breakevenR))}) move the stop to entry.`;
  return {
    setupKey, side, entry, stop, target, ...times, breakevenR,
    cancelBeyondStop: extra.cancelBeyondStop ?? false,
    reason: `${intro} ${words}${trail}`,
  };
}

const rangeText = (name: string, r: Range) => `${name} ${fmt(r.low)}–${fmt(r.high)}.`;

const ASIAN: Plan = {
  zone: LONDON,
  start: '00:00',
  end: '08:00',
  setups(r, date, ctx) {
    const buf = buffer(ctx.candles('5m'));
    const width = (r.high - r.low) / r.close;
    if (buf === null || width < 0.003 || width > 0.016) return [];
    const times = { cancelAtMs: zonedTimeToUtcMs(date, '12:00', LONDON), endsAtMs: zonedTimeToUtcMs(date, '16:00', NEW_YORK) };
    return SIDES.map((side) => {
      const entry = side === 'LONG' ? r.high + buf : r.low - buf;
      const far = side === 'LONG' ? r.low : r.high;
      // Stop at the far edge, but never more than 0.6% from entry.
      const stop = entry - dir(side) * Math.min(Math.abs(entry - far), 0.006 * entry);
      return setup(`${date}:${side}`, side, entry, stop, 2.5, times, rangeText('Asian range', r), { breakevenR: 1.5 });
    });
  },
};

export interface OrbParams {
  asia: boolean;
  london: boolean;
  newYork: boolean;
  cost: number; // round-trip cost per ounce; filters ranges and gaps too small to pay for it
}

const ORB_DEFAULTS: OrbParams = { asia: true, london: true, newYork: true, cost: 0.3 };

type Session = 'asia' | 'london' | 'new_york';
export type OrbState = Record<Session, RangeState>;

/** Both sides, entry at the range edge ± buffer, stop at the opposite edge, 2R target, skip a range under 5 × cost. */
function twoSided(
  session: Session, name: string, zone: string, start: string, end: string, cancelAt: string,
  exit: { at: string; zone: string }, cost: number,
): Plan {
  return {
    zone,
    start,
    end,
    setups(r, date, ctx) {
      const buf = buffer(ctx.candles('5m'));
      if (buf === null || r.high - r.low < 5 * cost) return [];
      const times = { cancelAtMs: zonedTimeToUtcMs(date, cancelAt, zone), endsAtMs: zonedTimeToUtcMs(date, exit.at, exit.zone) };
      return SIDES.map((side) => {
        const [entry, stop] = side === 'LONG' ? [r.high + buf, r.low] : [r.low - buf, r.high];
        return setup(`${date}:${session}:${side}`, side, entry, stop, 2, times, rangeText(name, r));
      });
    },
  };
}

/** One plan per session; each keeps its own state, so one never blocks or cancels another. */
function orbPlans(cost: number): Record<Session, Plan> {
  return {
    // Asia is untested on gold. † starting values: cancel 13:00 Tokyo, time exit 08:00 London (closes before London opens).
    asia: twoSided('asia', 'Asia opening range (not tested on gold yet)', TOKYO, '09:00', '09:30', '13:00', { at: '08:00', zone: LONDON }, cost),
    london: twoSided('london', 'London opening range', LONDON, '08:00', '08:30', '12:00', { at: '16:00', zone: NEW_YORK }, cost),
    new_york: {
      zone: NEW_YORK,
      start: '08:45',
      end: '09:05',
      setups(r, date, ctx) {
        const prevClose = ctx.candles('1d').at(-1)?.close;
        const open = r.openAtStart;
        if (prevClose === undefined || open === null) return [];
        if (r.high - r.low < 5 * cost || Math.abs(open - prevClose) < 3 * cost) return [];
        const side: Side = open > prevClose ? 'LONG' : 'SHORT';
        const [entry, stop] = side === 'LONG' ? [r.high, r.low] : [r.low, r.high];
        const end = zonedTimeToUtcMs(date, '17:00', NEW_YORK);
        const intro = `${rangeText('New York opening range', r)} Price opened ${side === 'LONG' ? 'above' : 'below'} the previous close of ${fmt(prevClose)}.`;
        return [setup(`${date}:new_york:${side}`, side, entry, stop, null, { cancelAtMs: end, endsAtMs: end }, intro, { cancelBeyondStop: true })];
      },
    },
  };
}

function signal(s: Setup, stage: Stage, atMs: number, expiresAtMs: number, reason: string): Signal {
  const { setupKey, side, entry, stop, target } = s;
  return { setupKey, stage, side, entry, stop, target, maxChase: maxChase(side, entry, stop), expiresAtMs, atMs, reason };
}

/** Fixes the range when the first 5m candle at or after the window end closes. */
function fixRange(plan: Plan, ctx: StrategyContext, state: RangeState): Setup[] {
  const c = ctx.closed!;
  const date = zonedDate(c.openTimeMs, plan.zone);
  const startMs = zonedTimeToUtcMs(date, plan.start, plan.zone);
  const endMs = zonedTimeToUtcMs(date, plan.end, plan.zone);
  if (state.date === date || c.openTimeMs + FIVE_MIN < endMs) return [];
  state.date = date;
  const weekday = zonedParts(c.openTimeMs, plan.zone).weekday;
  if (weekday === 0 || weekday === 6) return [];
  const inWindow = ctx.candles('5m').filter((k) => k.openTimeMs >= startMs && k.openTimeMs < endMs);
  // Holiday or Monday gaps: too little data to trust the range.
  if (inWindow.length * 2 < (endMs - startMs) / FIVE_MIN) return [];
  const range: Range = {
    high: Math.max(...inWindow.map((k) => k.high)),
    low: Math.min(...inWindow.map((k) => k.low)),
    close: inWindow.at(-1)!.close,
    openAtStart: inWindow[0].openTimeMs === startMs ? inWindow[0].open : null,
  };
  return plan.setups(range, date, ctx).filter((s) => ctx.nowMs < s.cancelAtMs);
}

function run(plan: Plan, ctx: StrategyContext, prev: RangeState): { state: RangeState; signals: Signal[] } {
  const state: RangeState = { ...prev, pending: [...prev.pending] };
  const signals: Signal[] = [];
  const cancel = (s: Setup, why: string) => signals.push(signal(s, 'CANCELLED', ctx.nowMs, ctx.nowMs, `${why} Remove any pending order.`));

  // Expiry runs on every step, so a new day's range never replaces a setup that was not cancelled.
  for (const s of state.pending.filter((p) => ctx.nowMs >= p.cancelAtMs)) cancel(s, 'No breakout before the time limit.');
  state.pending = state.pending.filter((p) => ctx.nowMs < p.cancelAtMs);

  if (ctx.closed?.timeframe === '5m') {
    const fresh = fixRange(plan, ctx, state);
    if (fresh.length) {
      state.pending = fresh;
      for (const s of fresh) signals.push(signal(s, 'READY', ctx.nowMs, s.cancelAtMs, s.reason));
    }
  }
  if (ctx.closed !== null) return { state, signals };

  const idea = state.idea;
  if (idea) {
    const hit = checkExit(idea, ctx);
    if (hit) {
      signals.push(exitSignal(idea, ctx, hit.reason, hit.price));
      state.idea = null;
    } else if (idea.breakevenAt !== null && dir(idea.side) * (ctx.price - idea.breakevenAt) >= 0) {
      state.idea = { ...idea, stop: idea.entry, breakevenAt: null };
    }
  }

  const hit = state.pending.find((s) => dir(s.side) * (ctx.price - s.entry) >= 0);
  if (hit) {
    const { setupKey, side, entry, stop, target, endsAtMs, breakevenR } = hit;
    const goal = target === null ? 'no target' : `target ${fmt(target)}`;
    signals.push(
      signal(hit, 'TRIGGERED', ctx.nowMs, endsAtMs,
        `Price ${side === 'LONG' ? 'broke above' : 'broke below'} ${fmt(entry)}. Entry ${fmt(entry)}, stop ${fmt(stop)}, ${goal}. Skip it beyond ${fmt(maxChase(side, entry, stop))}.`),
    );
    for (const s of state.pending) if (s !== hit) cancel(s, 'The other side triggered first.');
    state.pending = [];
    state.idea = {
      setupKey, side, entry, stop, initialStop: stop, target, endsAtMs,
      breakevenAt: breakevenR === null ? null : targetAtR(side, entry, stop, breakevenR),
    };
  } else {
    const broken = state.pending.filter((s) => s.cancelBeyondStop && dir(s.side) * (ctx.price - s.stop) < 0);
    for (const s of broken) cancel(s, 'Price broke the opposite side of the range first.');
    state.pending = state.pending.filter((s) => !broken.includes(s));
  }
  return { state, signals };
}

const init = (): RangeState => ({ date: null, pending: [], idea: null });

export const asianBreakout: Strategy<Record<string, never>, RangeState> = {
  id: 'asian_breakout',
  label: 'Asian Breakout',
  experimental: false,
  timeframes: ['5m'],
  defaults: {},
  parseParams(raw) {
    if (raw != null && typeof raw !== 'object') throw new Error('params must be an object');
    return {};
  },
  init,
  step: (ctx, _params, state) => run(ASIAN, ctx, state),
};

export const orb: Strategy<OrbParams, OrbState> = {
  id: 'orb',
  label: 'Opening Range Breakout',
  experimental: false,
  timeframes: ['5m'],
  defaults: ORB_DEFAULTS,
  parseParams(raw) {
    if (raw != null && typeof raw !== 'object') throw new Error('params must be an object');
    const o = (raw ?? {}) as Record<string, unknown>;
    const out = { ...ORB_DEFAULTS };
    for (const k of ['asia', 'london', 'newYork'] as const) {
      const v = o[k] ?? ORB_DEFAULTS[k];
      if (typeof v !== 'boolean') throw new Error(`${k} must be true or false`);
      out[k] = v;
    }
    const cost = o.cost ?? ORB_DEFAULTS.cost;
    if (typeof cost !== 'number' || !Number.isFinite(cost) || cost <= 0) throw new Error('cost must be a positive number');
    if (!out.asia && !out.london && !out.newYork) throw new Error('turn on at least one session');
    return { ...out, cost };
  },
  init: () => ({ asia: init(), london: init(), new_york: init() }),
  step(ctx, params, prev) {
    const on: Record<Session, boolean> = { asia: params.asia, london: params.london, new_york: params.newYork };
    const state = { ...prev };
    const signals: Signal[] = [];
    for (const [session, plan] of Object.entries(orbPlans(params.cost)) as [Session, Plan][]) {
      if (!on[session]) continue;
      const res = run(plan, ctx, prev[session]);
      state[session] = res.state;
      signals.push(...res.signals);
    }
    return { state, signals };
  },
};
