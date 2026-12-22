import { describe, expect, it } from 'vitest';
import {
  LONDON,
  NEW_YORK,
  minuteOfDay,
  tradingDay,
  tradingDayStartMs,
  zonedDate,
  zonedTimeToUtcMs,
} from '../src/sessionClock.js';

const iso = (ms: number) => new Date(ms).toISOString();

describe('sessionClock', () => {
  it('converts London and New York wall times across DST', () => {
    expect(iso(zonedTimeToUtcMs('2026-12-22', '08:00', LONDON))).toBe('2026-12-22T08:00:00.000Z'); // GMT
    expect(iso(zonedTimeToUtcMs('2026-07-01', '08:00', LONDON))).toBe('2026-07-01T07:00:00.000Z'); // BST
    expect(iso(zonedTimeToUtcMs('2026-12-22', '17:00', NEW_YORK))).toBe('2026-12-22T22:00:00.000Z'); // EST
    expect(iso(zonedTimeToUtcMs('2026-07-01', '17:00', NEW_YORK))).toBe('2026-07-01T21:00:00.000Z'); // EDT
  });

  it('handles the March weeks when New York has changed clocks and London has not', () => {
    // 2026: US DST starts Mar 8, UK BST starts Mar 29.
    expect(iso(zonedTimeToUtcMs('2026-03-16', '08:00', LONDON))).toBe('2026-03-16T08:00:00.000Z');
    expect(iso(zonedTimeToUtcMs('2026-03-16', '08:45', NEW_YORK))).toBe('2026-03-16T12:45:00.000Z');
    expect(iso(zonedTimeToUtcMs('2026-03-30', '08:00', LONDON))).toBe('2026-03-30T07:00:00.000Z');
  });

  it('reads local date and minute of day', () => {
    const ms = Date.parse('2026-12-22T04:30:00Z');
    expect(zonedDate(ms, NEW_YORK)).toBe('2026-12-21');
    expect(minuteOfDay(ms, NEW_YORK)).toBe(23 * 60 + 30);
    expect(minuteOfDay(ms, LONDON)).toBe(4 * 60 + 30);
  });

  it('rolls the trading day at 17:00 New York', () => {
    expect(tradingDay(Date.parse('2026-12-22T21:59:00Z'))).toBe('2026-12-22');
    expect(tradingDay(Date.parse('2026-12-22T22:00:00Z'))).toBe('2026-12-23');
    expect(tradingDay(Date.parse('2026-07-01T21:00:00Z'))).toBe('2026-07-02');
    expect(iso(tradingDayStartMs('2026-12-23'))).toBe('2026-12-22T22:00:00.000Z');
    expect(iso(tradingDayStartMs('2026-07-02'))).toBe('2026-07-01T21:00:00.000Z');
    // Monday's trading day starts Sunday 17:00 New York.
    expect(tradingDay(Date.parse('2026-12-20T23:00:00Z'))).toBe('2026-12-21');
  });
});
