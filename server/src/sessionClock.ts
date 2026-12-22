/**
 * Zone-aware session times. Sessions are stored in their home zone and converted with Intl, never with
 * fixed UTC offsets, because London and New York change clocks on different dates.
 */
export const LONDON = 'Europe/London';
export const NEW_YORK = 'America/New_York';
export const TOKYO = 'Asia/Tokyo';

export interface ZonedParts {
  date: string; // YYYY-MM-DD in the zone
  hour: number;
  minute: number;
  weekday: number; // 0 = Sunday … 6 = Saturday
}

const formatters = new Map<string, Intl.DateTimeFormat>();
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function formatter(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      weekday: 'short',
    });
    formatters.set(zone, f);
  }
  return f;
}

function rawParts(ms: number, zone: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of formatter(zone).formatToParts(ms)) out[p.type] = p.value;
  return out;
}

export function zonedParts(ms: number, zone: string): ZonedParts {
  const p = rawParts(ms, zone);
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    hour: Number(p.hour),
    minute: Number(p.minute),
    weekday: WEEKDAYS.indexOf(p.weekday),
  };
}

/** Calendar date (YYYY-MM-DD) of `ms` in `zone`. */
export function zonedDate(ms: number, zone: string): string {
  return zonedParts(ms, zone).date;
}

/** Minutes since local midnight of `ms` in `zone`. */
export function minuteOfDay(ms: number, zone: string): number {
  const p = zonedParts(ms, zone);
  return p.hour * 60 + p.minute;
}

/** Offset of `zone` from UTC at instant `ms`, in ms (local − UTC). */
function offsetMs(ms: number, zone: string): number {
  const p = rawParts(ms, zone);
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return asUtc - (ms - (ms % 1000));
}

/** UTC epoch ms of wall-clock `hhmm` ('HH:MM') on `date` ('YYYY-MM-DD') in `zone`. */
export function zonedTimeToUtcMs(date: string, hhmm: string, zone: string): number {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = hhmm.split(':').map(Number);
  const wall = Date.UTC(y, m - 1, d, hh, mm);
  // Two passes settle the offset on either side of a clock change.
  let utc = wall - offsetMs(wall, zone);
  utc = wall - offsetMs(utc, zone);
  return utc;
}

/** `date` plus `days` calendar days (YYYY-MM-DD arithmetic, zone-free). */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/**
 * Trading day of `ms`: the gold trading day ends at 17:00 New York, so 17:00 NY Monday starts Tuesday's day.
 * Returned as the New York calendar date the day ends on.
 */
export function tradingDay(ms: number): string {
  const p = zonedParts(ms, NEW_YORK);
  return p.hour >= 17 ? addDays(p.date, 1) : p.date;
}

/** UTC ms when trading day `day` starts (17:00 New York on the previous calendar date). */
export function tradingDayStartMs(day: string): number {
  return zonedTimeToUtcMs(addDays(day, -1), '17:00', NEW_YORK);
}
