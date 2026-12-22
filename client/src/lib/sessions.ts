import { fmtClock } from './format';
import { LONDON, NEW_YORK, TOKYO, zonedTimeMs } from './strategy';
import type { ChartCandle } from './types';

/** The session ranges the strategies trade from, in their home zone (clock changes handled by Intl). */
export const SESSIONS = [
  { name: 'Asian range', zone: LONDON, start: '00:00', end: '08:00', color: '#a78bfa' },
  { name: 'Tokyo open', zone: TOKYO, start: '09:00', end: '09:30', color: '#2dd4bf' },
  { name: 'London open', zone: LONDON, start: '08:00', end: '08:30', color: '#38bdf8' },
  { name: 'New York open', zone: NEW_YORK, start: '08:45', end: '09:05', color: '#f472b6' },
] as const;

/** The opens one Opening Range Breakout monitor can watch: params key, setupKey segment, name, range start. */
export const ORB_SESSIONS = [
  { param: 'asia', key: 'asia', name: 'Asia', zone: TOKYO, start: '09:00', untested: true },
  { param: 'london', key: 'london', name: 'London', zone: LONDON, start: '08:00', untested: false },
  { param: 'newYork', key: 'new_york', name: 'New York', zone: NEW_YORK, start: '08:45', untested: false },
] as const;

const CITY: Record<string, string> = { [LONDON]: 'London', [NEW_YORK]: 'New York', [TOKYO]: 'Tokyo' };

/** The zone's offset at `ms`, e.g. "GMT+9", "GMT-4"; London in winter is "GMT+0". */
export function gmtLabel(zone: string, ms: number): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' }).formatToParts(ms);
  const label = parts.find((p) => p.type === 'timeZoneName')!.value;
  return label === 'GMT' ? 'GMT+0' : label;
}

/** "08:00 London (GMT+0) · 16:00 your time" for that market time on the market's day containing `dayMs`. */
export function sessionTime(hhmm: string, zone: string, dayMs: number): string {
  const ms = zonedTimeMs(hhmm, zone, dayMs);
  return `${hhmm} ${CITY[zone]} (${gmtLabel(zone, ms)}) · ${fmtClock(ms)} your time`;
}

export interface SessionBox {
  name: string;
  color: string;
  from: number; // first candle time, UTC seconds
  to: number; // last candle time, UTC seconds
  high: number;
  low: number;
}

/**
 * Start, end, high and low of each session window seen in `candles`. A session is skipped on timeframes whose
 * candles don't fit its window exactly (e.g. the 20-minute New York range on 15m), since the box would be wrong.
 */
export function sessionBoxes(candles: readonly ChartCandle[], tfMs: number): SessionBox[] {
  const boxes = new Map<string, SessionBox>();
  // These zones have whole-hour offsets, so a session's window is the same for every candle in one UTC hour.
  const windows = new Map<string, [number, number]>();
  for (const c of candles) {
    const ms = c.time * 1000;
    for (const s of SESSIONS) {
      const wKey = `${s.name}@${Math.floor(ms / 3_600_000)}`;
      let w = windows.get(wKey);
      if (!w) windows.set(wKey, (w = [zonedTimeMs(s.start, s.zone, ms), zonedTimeMs(s.end, s.zone, ms)]));
      const [start, end] = w;
      if (ms < start || ms >= end || start % tfMs !== 0 || (end - start) % tfMs !== 0) continue;
      const key = `${s.name}@${start}`;
      const b = boxes.get(key);
      if (!b) boxes.set(key, { name: s.name, color: s.color, from: c.time, to: c.time, high: c.high, low: c.low });
      else Object.assign(b, { to: c.time, high: Math.max(b.high, c.high), low: Math.min(b.low, c.low) });
    }
  }
  return [...boxes.values()];
}
