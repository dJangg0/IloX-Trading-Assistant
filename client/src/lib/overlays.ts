import { NEW_YORK, zonedTimeMs } from './strategy';
import type { ChartCandle } from './types';

/** Upper/lower line points, one per candle once `period` earlier candles exist. Time in UTC seconds. */
export interface Channel {
  upper: { time: number; value: number }[];
  lower: { time: number; value: number }[];
}

/** Donchian channel: highest high and lowest low of the `period` candles before each candle (the breakout levels). */
export function donchianChannel(candles: readonly ChartCandle[], period = 20): Channel {
  const out: Channel = { upper: [], lower: [] };
  for (let i = period; i < candles.length; i++) {
    let hi = -Infinity;
    let lo = Infinity;
    for (let j = i - period; j < i; j++) {
      hi = Math.max(hi, candles[j].high);
      lo = Math.min(lo, candles[j].low);
    }
    out.upper.push({ time: candles[i].time, value: hi });
    out.lower.push({ time: candles[i].time, value: lo });
  }
  return out;
}

/** UTC ms of the 17:00 New York roll that opened the trading day holding `ms`. */
export function tradingDayStartMs(ms: number): number {
  const roll = zonedTimeMs('17:00', NEW_YORK, ms);
  return ms >= roll ? roll : zonedTimeMs('17:00', NEW_YORK, ms - 24 * 3_600_000);
}

export interface Levels {
  high: number;
  low: number;
}

/** High and low of each trading day (17:00 New York roll) in `candles`, oldest first. */
function dailyRanges(candles: readonly ChartCandle[]): { day: number; high: number; low: number }[] {
  const days: { day: number; high: number; low: number }[] = [];
  for (const c of candles) {
    const day = tradingDayStartMs(c.time * 1000);
    const last = days.at(-1);
    if (last?.day === day) {
      last.high = Math.max(last.high, c.high);
      last.low = Math.min(last.low, c.low);
    } else days.push({ day, high: c.high, low: c.low });
  }
  return days;
}

/**
 * High and low over the `count` complete trading days before the one holding `nowMs`
 * (1 = yesterday's levels for Previous-Day Sweep, 20 = the Turtle Soup reference). Null without enough history.
 */
export function priorDaysLevels(candles: readonly ChartCandle[], nowMs: number, count: number): Levels | null {
  const today = tradingDayStartMs(nowMs);
  const prior = dailyRanges(candles).filter((d) => d.day < today);
  // shortcut: the oldest day in the fetch may be cut off; it is used only when exactly `count` days exist
  // (the 500-bar chart limit holds ~21 trading days of hourly gold), upgrade with a daily-candle endpoint.
  if (prior.length < count) return null;
  const days = prior.slice(-count);
  return { high: Math.max(...days.map((d) => d.high)), low: Math.min(...days.map((d) => d.low)) };
}
