/**
 * Sweep-and-reclaim engine shared by Judas Swing and Previous-Day Sweep: a tick beyond a level arms a side and
 * tracks the extreme, closed 5m candles back inside the level trigger the idea. Rules are written for a long.
 */
import { addDays, minuteOfDay, NEW_YORK, tradingDay, tradingDayStartMs, zonedDate, zonedTimeToUtcMs } from '../sessionClock.js';
import { atr, buffer, BUFFER_ATR, checkExit, dir, exitSignal, maxChase, targetAtR, type OpenIdea } from './common.js';
import type { Side, Signal, Strategy, StrategyContext } from './types.js';

interface Watch {
  side: Side;
  level: number;
  extreme: number; // lowest price since the break (highest for a short)
  closes: number; // 5m closes since the break, the break candle included
  inside: number; // closes back inside the level in a row
  beyond: number; // closes beyond the level in a row
}

interface Day {
  key: string; // New York date (Judas) or trading day (PD sweep)
  low: number;
  high: number;
  midnightOpen: number; // Judas only
  inside: boolean; // PD sweep: a tick strictly between the levels has been seen
  used: Side[]; // sides already swept today; only the first sweep counts
  watches: Watch[];
}

export interface SweepState {
  day: Day | null;
  ideas: OpenIdea[];
}

interface Rules {
  maxCloses: number; // the reclaim must start within this many closes of the break
  closesInside: number; // closes back inside in a row that trigger
  dropBeyond: number; // closes beyond the level in a row that drop the setup
}

const SIDES: readonly Side[] = ['LONG', 'SHORT'];
const JUDAS_RULES: Rules = { maxCloses: 12, closesInside: 1, dropBeyond: Infinity };
const PD_RULES: Rules = { maxCloses: 5, closesInside: 2, dropBeyond: 2 };
const JUDAS_MIN_RR = 1.5;
const PD_TARGET_R = 2;

const init = (): SweepState => ({ day: null, ideas: [] });
const deadDay = (key: string): Day => ({ key, low: 0, high: 0, midnightOpen: 0, inside: false, used: [...SIDES], watches: [] });
const px = (n: number) => n.toFixed(2);

function asObject(raw: unknown): Record<string, unknown> {
  if (raw != null && typeof raw !== 'object') throw new Error('params must be an object');
  return (raw ?? {}) as Record<string, unknown>;
}

/** Tick: stop, target and time exits of open ideas. */
function exits(ctx: StrategyContext, s: SweepState): Signal[] {
  if (ctx.closed) return [];
  const out: Signal[] = [];
  s.ideas = s.ideas.filter((idea) => {
    const hit = checkExit(idea, ctx);
    if (hit) out.push(exitSignal(idea, ctx, hit.reason, hit.price));
    return !hit;
  });
  return out;
}

/** Tick: a price more than `offset` beyond an unused level sweeps that side; it arms only when `ok`. */
function arm(day: Day, price: number, offset: number, ok: boolean): void {
  for (const side of SIDES) {
    const level = side === 'LONG' ? day.low : day.high;
    if (day.used.includes(side) || dir(side) * (level - price) <= offset) continue;
    day.used.push(side);
    if (ok) day.watches.push({ side, level, extreme: price, closes: 0, inside: 0, beyond: 0 });
  }
  for (const w of day.watches) w.extreme = w.side === 'LONG' ? Math.min(w.extreme, price) : Math.max(w.extreme, price);
}

/** Closed 5m candle: fires `trigger` for watches whose reclaim completed and keeps those still pending. */
function onClose(day: Day, close: number, rules: Rules, trigger: (w: Watch) => void): void {
  day.watches = day.watches.filter((w) => {
    w.closes++;
    if (dir(w.side) * (close - w.level) > 0) [w.inside, w.beyond] = [w.inside + 1, 0];
    else [w.inside, w.beyond] = [0, w.beyond + 1];
    if (w.inside >= rules.closesInside && w.closes - w.inside < rules.maxCloses) {
      trigger(w);
      return false;
    }
    return w.beyond < rules.dropBeyond && w.closes - w.inside < rules.maxCloses;
  });
}

function open(s: SweepState, ctx: StrategyContext, idea: OpenIdea, reason: string): Signal {
  s.ideas.push(idea);
  const { setupKey, side, entry, initialStop: stop, target, endsAtMs } = idea;
  return {
    setupKey,
    stage: 'TRIGGERED',
    side,
    entry,
    stop,
    target,
    maxChase: maxChase(side, entry, stop),
    expiresAtMs: endsAtMs!,
    atMs: ctx.nowMs,
    reason,
  };
}

/** Range of 5m candles opening 20:00–00:00 New York the evening before `date`, plus the 00:00 open. */
function judasDay(ctx: StrategyContext, date: string): Day {
  const from = zonedTimeToUtcMs(addDays(date, -1), '20:00', NEW_YORK);
  const midnight = zonedTimeToUtcMs(date, '00:00', NEW_YORK);
  const candles = ctx.candles('5m');
  const range = candles.filter((c) => c.openTimeMs >= from && c.openTimeMs < midnight);
  const mid = candles.find((c) => c.openTimeMs === midnight);
  if (!range.length || !mid) return deadDay(date);
  const low = Math.min(...range.map((c) => c.low));
  const high = Math.max(...range.map((c) => c.high));
  return { ...deadDay(date), low, high, midnightOpen: mid.open, used: [] };
}

export interface JudasParams {
  belowMidnightOpen: boolean;
}

export const judas: Strategy<JudasParams, SweepState> = {
  id: 'judas',
  label: 'Judas Swing',
  experimental: true,
  timeframes: ['5m'],
  defaults: { belowMidnightOpen: true },
  parseParams(raw) {
    const v = asObject(raw).belowMidnightOpen ?? true;
    if (typeof v !== 'boolean') throw new Error('belowMidnightOpen must be a boolean');
    return { belowMidnightOpen: v };
  },
  init,
  step(ctx, params, prev) {
    const s = structuredClone(prev);
    const signals = exits(ctx, s);
    if (ctx.closed && ctx.closed.timeframe !== '5m') return { state: s, signals };
    const t = ctx.closed?.openTimeMs ?? ctx.nowMs;
    const min = minuteOfDay(t, NEW_YORK);
    // Window 02:00–05:00 New York; outside it an untriggered setup is simply dropped (no READY was sent).
    if (min < 120 || min >= 300) {
      s.day = null;
      return { state: s, signals };
    }
    const date = zonedDate(t, NEW_YORK);
    if (s.day?.key !== date) s.day = judasDay(ctx, date);
    const day = s.day;
    const buf = buffer(ctx.candles('5m'));
    if (buf === null) return { state: s, signals };

    if (!ctx.closed) {
      arm(day, ctx.price, buf, true);
      if (day.used.length === 2) day.watches = []; // both sides swept: the day is off
      return { state: s, signals };
    }
    const entry = ctx.closed.close;
    onClose(day, entry, JUDAS_RULES, (w) => {
      const d = dir(w.side);
      const stop = w.extreme - d * buf;
      const target = w.side === 'LONG' ? day.high : day.low;
      if (params.belowMidnightOpen && d * (entry - day.midnightOpen) >= 0) return;
      if (d * (target - entry) < JUDAS_MIN_RR * Math.abs(entry - stop)) return;
      const range = w.side === 'LONG' ? 'low' : 'high';
      signals.push(
        open(
          s,
          ctx,
          { setupKey: `${date}:${w.side}`, side: w.side, entry, stop, initialStop: stop, target, endsAtMs: zonedTimeToUtcMs(date, '16:00', NEW_YORK) },
          `Price swept the overnight range ${range} at ${px(w.level)} and a 5m candle closed back inside at ${px(entry)}. ` +
            `Stop ${px(stop)}, target ${px(target)} (the range ${w.side === 'LONG' ? 'high' : 'low'}).`,
        ),
      );
    });
    return { state: s, signals };
  },
};

/** Levels of the last trading day completed before `day`. */
function pdDay(ctx: StrategyContext, day: string): Day {
  const start = tradingDayStartMs(day);
  const prev = ctx.candles('1d').filter((c) => c.openTimeMs < start).at(-1);
  return prev ? { ...deadDay(day), low: prev.low, high: prev.high, used: [] } : deadDay(day);
}

export const pdSweep: Strategy<Record<string, never>, SweepState> = {
  id: 'pd_sweep',
  label: 'Previous-Day Sweep',
  experimental: true,
  timeframes: ['5m'],
  defaults: {},
  parseParams(raw) {
    asObject(raw);
    return {};
  },
  init,
  step(ctx, _params, prev) {
    const s = structuredClone(prev);
    const signals = exits(ctx, s);
    if (ctx.closed && ctx.closed.timeframe !== '5m') return { state: s, signals };
    const t = ctx.closed?.openTimeMs ?? ctx.nowMs;
    const min = minuteOfDay(t, NEW_YORK);
    if (min >= 17 * 60 && min < 18 * 60 + 15) return { state: s, signals }; // daily break and thin reopen
    const key = tradingDay(t);
    if (s.day?.key !== key) s.day = pdDay(ctx, key);
    const day = s.day;
    const a = atr(ctx.candles('5m'));
    if (a === null) return { state: s, signals };

    if (!ctx.closed) {
      if (ctx.price > day.low && ctx.price < day.high) day.inside = true;
      arm(day, ctx.price, 0, day.inside);
      day.watches = day.watches.filter((w) => dir(w.side) * (w.level - w.extreme) < a); // ran 1 ATR through: dropped
      return { state: s, signals };
    }
    const entry = ctx.closed.close;
    onClose(day, entry, PD_RULES, (w) => {
      const stop = w.extreme - dir(w.side) * BUFFER_ATR * a;
      const target = targetAtR(w.side, entry, stop, PD_TARGET_R);
      const name = w.side === 'LONG' ? 'low' : 'high';
      signals.push(
        open(
          s,
          ctx,
          // † Time exit at the end of the trading day (17:00 New York) is a starting value.
          { setupKey: `${key}:${w.side === 'LONG' ? 'PDL' : 'PDH'}`, side: w.side, entry, stop, initialStop: stop, target, endsAtMs: tradingDayStartMs(addDays(key, 1)) },
          `Level swept: price poked through the previous day's ${name} at ${px(w.level)} and two 5m candles closed back inside, the last at ${px(entry)}. ` +
            `Stop ${px(stop)}, target ${px(target)} (2R).`,
        ),
      );
    });
    return { state: s, signals };
  },
};
