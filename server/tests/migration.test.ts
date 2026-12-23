import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDb, Repo } from '../src/db.js';

/** The multi-user schema as shipped at fd168c8, before strategies. */
const FD168C8_SCHEMA = `
CREATE TABLE push_subscriptions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL DEFAULT '', endpoint TEXT UNIQUE NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, user_agent TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE monitor_rules (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, symbol TEXT NOT NULL, timeframe TEXT NOT NULL,
    bb_period INTEGER NOT NULL DEFAULT 20 CHECK (bb_period >= 5 AND bb_period <= 100),
    bb_std_dev REAL NOT NULL DEFAULT 2.0 CHECK (bb_std_dev >= 0.5 AND bb_std_dev <= 4.0),
    reversion_pct REAL NOT NULL DEFAULT 0.85 CHECK (reversion_pct >= 0.10 AND reversion_pct <= 1.00),
    fsm_state TEXT NOT NULL DEFAULT 'NEUTRAL' CHECK (fsm_state IN ('NEUTRAL', 'ARMED_LOWER', 'ARMED_UPPER')),
    last_armed_price REAL, last_triggered_at DATETIME, is_active INTEGER NOT NULL DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP, UNIQUE(user_id, symbol, timeframe));
CREATE TABLE alert_history (id TEXT PRIMARY KEY, user_id TEXT NOT NULL DEFAULT '', rule_id TEXT NOT NULL, symbol TEXT NOT NULL, timeframe TEXT NOT NULL,
    direction TEXT NOT NULL CHECK (direction IN ('BULL_REVERSION', 'BEAR_REVERSION')), reversion_pct REAL NOT NULL, trigger_price REAL NOT NULL,
    upper_band REAL NOT NULL, middle_band REAL NOT NULL, lower_band REAL NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(rule_id) REFERENCES monitor_rules(id) ON DELETE CASCADE);
INSERT INTO monitor_rules (id, user_id, symbol, timeframe, bb_period, bb_std_dev, reversion_pct, fsm_state, last_armed_price, last_triggered_at, is_active)
  VALUES ('r1', 'u1', 'XAUUSD', '5m', 30, 2.5, 0.7, 'ARMED_LOWER', 1900, '2026-12-01T10:00:00.000Z', 1),
         ('r2', 'u2', 'XAUUSD', '1h', 20, 2.0, 0.85, 'NEUTRAL', NULL, NULL, 0);
INSERT INTO alert_history (id, user_id, rule_id, symbol, timeframe, direction, reversion_pct, trigger_price, upper_band, middle_band, lower_band)
  VALUES ('a1', 'u1', 'r1', 'XAUUSD', '5m', 'BULL_REVERSION', 0.7, 1950, 2000, 1960, 1920),
         ('a2', 'u1', 'r1', 'XAUUSD', '5m', 'BEAR_REVERSION', 0.7, 1990, 2000, 1960, 1920),
         ('a3', 'u2', 'r2', 'XAUUSD', '1h', 'BULL_REVERSION', 0.85, 1940, 2000, 1960, 1920);
`;

describe('strategy columns migration', () => {
  let dir: string;
  let path: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ilox-migrate-'));
    path = join(dir, 'live-copy.db');
    const old = new Database(path);
    old.pragma('foreign_keys = ON');
    old.exec(FD168C8_SCHEMA);
    old.close();
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('keeps every rule and alert, with Bollinger fields intact and strategy defaults filled', () => {
    const repo = new Repo(openDb(path));
    expect(repo.listRules()).toHaveLength(2);
    expect(repo.getRule('r1')).toMatchObject({
      userId: 'u1',
      symbol: 'XAUUSD',
      timeframe: '5m',
      bbPeriod: 30,
      bbStdDev: 2.5,
      reversionPct: 0.7,
      fsmState: 'ARMED_LOWER',
      lastArmedPrice: 1900,
      lastTriggeredAt: '2026-12-01T10:00:00.000Z',
      isActive: true,
      strategy: 'bollinger_reversion',
      params: {},
      state: null,
    });
    expect(repo.getRule('r2')?.isActive).toBe(false);
    expect(repo.listAlerts('u1', 10)).toHaveLength(2);
    expect(repo.listAlerts('u2', 10)).toHaveLength(1);
    repo.db.close();
  });

  it('is idempotent and allows one monitor per strategy on the same pair', () => {
    openDb(path).close();
    const repo = new Repo(openDb(path));
    expect(repo.listRules()).toHaveLength(2);
    expect(repo.listAlerts('u1', 10)).toHaveLength(2);

    const base = { userId: 'u1', symbol: 'XAUUSD', timeframe: '5m' as const, bbPeriod: 20, bbStdDev: 2, reversionPct: 0.85 };
    repo.insertRule({ ...base, id: 'r3', strategy: 'asian_breakout' });
    expect(() => repo.insertRule({ ...base, id: 'r4', strategy: 'asian_breakout' })).toThrow(/UNIQUE/);
    expect(() => repo.insertRule({ ...base, id: 'r5' })).toThrow(/UNIQUE/); // r1 is the Bollinger one
    expect(repo.getRule('r3')).toMatchObject({ strategy: 'asian_breakout', params: {}, state: null });

    // The rebuilt alert table accepts band-touch alerts and still rejects unknown directions.
    const alert = { userId: 'u1', ruleId: 'r1', symbol: 'XAUUSD', timeframe: '5m' as const, reversionPct: 0.85, triggerPrice: 1900, upperBand: 2000, middleBand: 1960, lowerBand: 1920 };
    repo.insertAlert({ ...alert, id: 'a4', direction: 'LOWER_TOUCH' });
    expect(() => repo.insertAlert({ ...alert, id: 'a5', direction: 'SIDEWAYS' as never })).toThrow(/CHECK/);
    expect(repo.listAlerts('u1', 10)).toHaveLength(3);

    // Deleting a rule still cascades to its alerts after the rebuild.
    repo.deleteRule('r1');
    expect(repo.listAlerts('u1', 10)).toEqual([]);
    repo.db.close();
  });
});
