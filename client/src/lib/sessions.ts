import { fmtClock } from './format';
import { LONDON, NEW_YORK, TOKYO, zonedTimeMs } from './strategy';

/** The session ranges the strategies trade from, in their home zone (clock changes handled by Intl). */
export const SESSIONS = [
  { name: 'Asian range', zone: LONDON, start: '00:00', end: '08:00', color: '#a78bfa' },
  { name: 'Tokyo open', zone: TOKYO, start: '09:00', end: '09:30', color: '#2dd4bf' },
  { name: 'London open', zone: LONDON, start: '08:00', end: '08:30', color: '#38bdf8' },
  { name: 'New York open', zone: NEW_YORK, start: '08:45', end: '09:05', color: '#f472b6' },
  { name: 'Judas range', zone: NEW_YORK, start: '20:00', end: '00:00', color: '#fbbf24' },
] as const;

export type SessionName = (typeof SESSIONS)[number]['name'];

/**
 * The opens one Opening Range Breakout monitor can watch: params key, setupKey segment, name, range window and the
 * time an untriggered setup is cancelled, all in `zone` (server/src/strategies/rangeBreakout.ts).
 */
export const ORB_SESSIONS = [
  { param: 'asia', key: 'asia', name: 'Asia', zone: TOKYO, start: '09:00', end: '09:30', cancel: '13:00', untested: true },
  { param: 'london', key: 'london', name: 'London', zone: LONDON, start: '08:00', end: '08:30', cancel: '12:00', untested: false },
  { param: 'newYork', key: 'new_york', name: 'New York', zone: NEW_YORK, start: '08:45', end: '09:05', cancel: '17:00', untested: false },
] as const;

export const CITY: Record<string, string> = { [LONDON]: 'London', [NEW_YORK]: 'New York', [TOKYO]: 'Tokyo' };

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
