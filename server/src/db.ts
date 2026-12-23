import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import type { Direction, FsmState } from './bollingerEngine.js';
import type { ExitReason, Side, Stage, StrategyId } from './strategies/types.js';
import type { Timeframe } from './types/market.js';

export type Db = Database.Database;

export interface RuleRow {
  id: string;
  userId: string;
  symbol: string;
  timeframe: Timeframe;
  bbPeriod: number;
  bbStdDev: number;
  reversionPct: number;
  fsmState: FsmState;
  lastArmedPrice: number | null;
  lastTriggeredAt: string | null;
  isActive: boolean;
  createdAt: string;
  strategy: StrategyId;
  /** Parsed JSON; validated by the strategy's parseParams. */
  params: unknown;
  /** Raw JSON strategy state, null until the rule has run. */
  state: string | null;
}

export interface SubscriptionRow {
  id: string;
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent: string | null;
  createdAt: string;
}

export interface AlertRow {
  id: string;
  ruleId: string;
  symbol: string;
  timeframe: Timeframe;
  direction: Direction;
  reversionPct: number;
  triggerPrice: number;
  upperBand: number;
  middleBand: number;
  lowerBand: number;
  createdAt: string;
}

export interface InsertAlert {
  id: string;
  userId: string;
  ruleId: string;
  symbol: string;
  timeframe: Timeframe;
  direction: Direction;
  reversionPct: number;
  triggerPrice: number;
  upperBand: number;
  middleBand: number;
  lowerBand: number;
}

interface RawRule {
  id: string;
  user_id: string;
  symbol: string;
  timeframe: Timeframe;
  bb_period: number;
  bb_std_dev: number;
  reversion_pct: number;
  fsm_state: FsmState;
  last_armed_price: number | null;
  last_triggered_at: string | null;
  is_active: number;
  created_at: string;
  strategy: StrategyId;
  params: string;
  state: string | null;
}

interface RawSubscription {
  id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  user_agent: string | null;
  created_at: string;
}

interface RawAlert {
  id: string;
  rule_id: string;
  symbol: string;
  timeframe: Timeframe;
  direction: Direction;
  reversion_pct: number;
  trigger_price: number;
  upper_band: number;
  middle_band: number;
  lower_band: number;
  created_at: string;
}

export interface SignalRow {
  id: string;
  userId: string;
  ruleId: string;
  strategy: StrategyId;
  symbol: string;
  timeframe: Timeframe;
  setupKey: string;
  stage: Stage;
  side: Side;
  entry: number;
  stop: number;
  target: number | null;
  maxChase: number;
  trendScore: number | null;
  outcomeR: number | null;
  exitReason: ExitReason | null;
  exitPrice: number | null;
  missed: boolean;
  reason: string;
  expiresAtMs: number;
  atMs: number;
  createdAt: string;
}

export type InsertSignal = Omit<SignalRow, 'createdAt'>;

interface RawSignal {
  id: string;
  user_id: string;
  rule_id: string;
  strategy: StrategyId;
  symbol: string;
  timeframe: Timeframe;
  setup_key: string;
  stage: Stage;
  side: Side;
  entry: number;
  stop: number;
  target: number | null;
  max_chase: number;
  trend_score: number | null;
  outcome_r: number | null;
  exit_reason: ExitReason | null;
  exit_price: number | null;
  missed: number;
  reason: string;
  expires_at_ms: number;
  at_ms: number;
  created_at: string;
}

/** Rules are per user: two users can monitor the same symbol and timeframe independently. */
const rulesDdl = (name: string) => `
CREATE TABLE ${name} (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    symbol TEXT NOT NULL,
    timeframe TEXT NOT NULL,
    bb_period INTEGER NOT NULL DEFAULT 20 CHECK (bb_period >= 5 AND bb_period <= 100),
    bb_std_dev REAL NOT NULL DEFAULT 2.0 CHECK (bb_std_dev >= 0.5 AND bb_std_dev <= 4.0),
    reversion_pct REAL NOT NULL DEFAULT 0.85 CHECK (reversion_pct >= 0.10 AND reversion_pct <= 1.00),
    fsm_state TEXT NOT NULL DEFAULT 'NEUTRAL' CHECK (fsm_state IN ('NEUTRAL', 'ARMED_LOWER', 'ARMED_UPPER')),
    last_armed_price REAL,
    last_triggered_at DATETIME,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    strategy TEXT NOT NULL DEFAULT 'bollinger_reversion',
    params TEXT NOT NULL DEFAULT '{}',
    state TEXT,
    UNIQUE(user_id, symbol, timeframe, strategy)
)`;

const ALERT_COLUMNS =
  'id, user_id, rule_id, symbol, timeframe, direction, reversion_pct, trigger_price, upper_band, middle_band, lower_band, created_at';

const alertsDdl = (name: string) => `
CREATE TABLE ${name} (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL DEFAULT '',
    rule_id TEXT NOT NULL,
    symbol TEXT NOT NULL,
    timeframe TEXT NOT NULL,
    direction TEXT NOT NULL CHECK (direction IN ('BULL_REVERSION', 'BEAR_REVERSION', 'LOWER_TOUCH', 'UPPER_TOUCH')),
    reversion_pct REAL NOT NULL,
    trigger_price REAL NOT NULL,
    upper_band REAL NOT NULL,
    middle_band REAL NOT NULL,
    lower_band REAL NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(rule_id) REFERENCES monitor_rules(id) ON DELETE CASCADE
)`;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS push_subscriptions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL DEFAULT '',
    endpoint TEXT UNIQUE NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    user_agent TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

${rulesDdl('IF NOT EXISTS monitor_rules')};

${alertsDdl('IF NOT EXISTS alert_history')};

CREATE TABLE IF NOT EXISTS signals (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    rule_id TEXT NOT NULL REFERENCES monitor_rules(id) ON DELETE CASCADE,
    strategy TEXT NOT NULL,
    symbol TEXT NOT NULL,
    timeframe TEXT NOT NULL,
    setup_key TEXT NOT NULL,
    stage TEXT NOT NULL CHECK (stage IN ('READY','TRIGGERED','CANCELLED','EXIT')),
    side TEXT NOT NULL CHECK (side IN ('LONG','SHORT')),
    entry REAL NOT NULL,
    stop REAL NOT NULL,
    target REAL,
    max_chase REAL NOT NULL,
    trend_score REAL,
    outcome_r REAL,
    exit_reason TEXT,
    exit_price REAL,
    missed INTEGER NOT NULL DEFAULT 0,
    reason TEXT NOT NULL,
    expires_at_ms INTEGER NOT NULL,
    at_ms INTEGER NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(rule_id, setup_key, stage)
);

CREATE INDEX IF NOT EXISTS idx_signals_user ON signals(user_id, at_ms DESC);
CREATE INDEX IF NOT EXISTS idx_alert_history_created_at ON alert_history(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_alert_history_user ON alert_history(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(user_id);
`;

export const DEFAULT_LEGACY_OWNER_ID = 'legacy';

export interface OpenDbOptions {
  /** Owner assigned to rows created before multi-user support. Set to your own user id to keep them. */
  legacyOwnerId?: string;
}

function columnsOf(db: Db, table: string): string[] {
  return (db.pragma(`table_info(${table})`) as Array<{ name: string }>).map((c) => c.name);
}

/**
 * Upgrades a single-user database in place: every existing rule, alert and subscription is assigned to
 * `legacyOwnerId`, and the rules' uniqueness becomes (user, symbol, timeframe). Idempotent.
 */
function migrateToMultiUser(db: Db, legacyOwnerId: string): void {
  const rules = columnsOf(db, 'monitor_rules');
  if (rules.length > 0 && !rules.includes('user_id')) {
    // SQLite cannot change a UNIQUE constraint in place, so rebuild the table. Foreign keys must be off
    // while it is dropped, otherwise ON DELETE CASCADE would wipe the alert history.
    db.pragma('foreign_keys = OFF');
    try {
      db.transaction(() => {
        db.exec(rulesDdl('monitor_rules_new'));
        db.prepare(
          `INSERT INTO monitor_rules_new
             (id, user_id, symbol, timeframe, bb_period, bb_std_dev, reversion_pct, fsm_state,
              last_armed_price, last_triggered_at, is_active, created_at)
           SELECT id, ?, symbol, timeframe, bb_period, bb_std_dev, reversion_pct, fsm_state,
                  last_armed_price, last_triggered_at, is_active, created_at
           FROM monitor_rules`,
        ).run(legacyOwnerId);
        db.exec('DROP TABLE monitor_rules');
        db.exec('ALTER TABLE monitor_rules_new RENAME TO monitor_rules');
      })();
    } finally {
      db.pragma('foreign_keys = ON');
    }
  }

  for (const table of ['alert_history', 'push_subscriptions']) {
    const cols = columnsOf(db, table);
    if (cols.length > 0 && !cols.includes('user_id')) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN user_id TEXT NOT NULL DEFAULT ''`);
      db.prepare(`UPDATE ${table} SET user_id = ? WHERE user_id = ''`).run(legacyOwnerId);
    }
  }
}

/**
 * Adds the strategy columns to monitor_rules and widens its uniqueness to (user, symbol, timeframe, strategy).
 * Same rebuild as migrateToMultiUser, with foreign keys off so the alert history survives. Idempotent.
 */
function migrateToStrategies(db: Db): void {
  const rules = columnsOf(db, 'monitor_rules');
  if (rules.length === 0 || rules.includes('strategy')) return;
  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      db.exec(rulesDdl('monitor_rules_new'));
      db.exec(
        `INSERT INTO monitor_rules_new
           (id, user_id, symbol, timeframe, bb_period, bb_std_dev, reversion_pct, fsm_state,
            last_armed_price, last_triggered_at, is_active, created_at)
         SELECT id, user_id, symbol, timeframe, bb_period, bb_std_dev, reversion_pct, fsm_state,
                last_armed_price, last_triggered_at, is_active, created_at
         FROM monitor_rules`,
      );
      db.exec('DROP TABLE monitor_rules');
      db.exec('ALTER TABLE monitor_rules_new RENAME TO monitor_rules');
    })();
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

/**
 * Widens alert_history's direction CHECK to allow band-touch alerts. SQLite cannot alter a CHECK, so the table is
 * rebuilt with every row kept; its indexes are recreated by SCHEMA. Idempotent.
 */
function migrateAlertTouches(db: Db): void {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'alert_history'").get() as
    | { sql: string }
    | undefined;
  if (!row || row.sql.includes('LOWER_TOUCH')) return;
  db.transaction(() => {
    db.exec(alertsDdl('alert_history_new'));
    db.exec(`INSERT INTO alert_history_new (${ALERT_COLUMNS}) SELECT ${ALERT_COLUMNS} FROM alert_history`);
    db.exec('DROP TABLE alert_history');
    db.exec('ALTER TABLE alert_history_new RENAME TO alert_history');
  })();
}

/** Opens (or creates) the SQLite file with the handoff §5.1 pragmas and applies the schema. */
export function openDb(path: string, opts: OpenDbOptions = {}): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });

  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('busy_timeout = 5000');
  db.pragma('foreign_keys = ON');
  migrateToMultiUser(db, opts.legacyOwnerId ?? DEFAULT_LEGACY_OWNER_ID);
  migrateToStrategies(db);
  migrateAlertTouches(db);
  db.exec(SCHEMA);
  return db;
}

function toRule(r: RawRule): RuleRow {
  return {
    id: r.id,
    userId: r.user_id,
    symbol: r.symbol,
    timeframe: r.timeframe,
    bbPeriod: r.bb_period,
    bbStdDev: r.bb_std_dev,
    reversionPct: r.reversion_pct,
    fsmState: r.fsm_state,
    lastArmedPrice: r.last_armed_price,
    lastTriggeredAt: r.last_triggered_at,
    isActive: r.is_active === 1,
    createdAt: r.created_at,
    strategy: r.strategy,
    params: JSON.parse(r.params) as unknown,
    state: r.state,
  };
}

function toSignal(r: RawSignal): SignalRow {
  return {
    id: r.id,
    userId: r.user_id,
    ruleId: r.rule_id,
    strategy: r.strategy,
    symbol: r.symbol,
    timeframe: r.timeframe,
    setupKey: r.setup_key,
    stage: r.stage,
    side: r.side,
    entry: r.entry,
    stop: r.stop,
    target: r.target,
    maxChase: r.max_chase,
    trendScore: r.trend_score,
    outcomeR: r.outcome_r,
    exitReason: r.exit_reason,
    exitPrice: r.exit_price,
    missed: r.missed === 1,
    reason: r.reason,
    expiresAtMs: r.expires_at_ms,
    atMs: r.at_ms,
    createdAt: r.created_at,
  };
}

function toSubscription(r: RawSubscription): SubscriptionRow {
  return {
    id: r.id,
    userId: r.user_id,
    endpoint: r.endpoint,
    p256dh: r.p256dh,
    auth: r.auth,
    userAgent: r.user_agent,
    createdAt: r.created_at,
  };
}

function toAlert(r: RawAlert): AlertRow {
  return {
    id: r.id,
    ruleId: r.rule_id,
    symbol: r.symbol,
    timeframe: r.timeframe,
    direction: r.direction,
    reversionPct: r.reversion_pct,
    triggerPrice: r.trigger_price,
    upperBand: r.upper_band,
    middleBand: r.middle_band,
    lowerBand: r.lower_band,
    createdAt: r.created_at,
  };
}

export class Repo {
  private readonly stmts;

  constructor(readonly db: Db) {
    this.stmts = {
      listRules: db.prepare<[], RawRule>('SELECT * FROM monitor_rules ORDER BY created_at, id'),
      getRule: db.prepare<[string], RawRule>('SELECT * FROM monitor_rules WHERE id = ?'),
      insertRule: db.prepare<[string, string, string, Timeframe, number, number, number, string, string]>(
        `INSERT INTO monitor_rules (id, user_id, symbol, timeframe, bb_period, bb_std_dev, reversion_pct, strategy, params)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ),
      updateState: db.prepare<[string, string]>('UPDATE monitor_rules SET state = ? WHERE id = ?'),
      updateBands: db.prepare<[number, number, string]>(
        'UPDATE monitor_rules SET bb_period = ?, bb_std_dev = ? WHERE id = ?',
      ),
      updateReversion: db.prepare<[number, string]>('UPDATE monitor_rules SET reversion_pct = ? WHERE id = ?'),
      updateActive: db.prepare<[number, string]>('UPDATE monitor_rules SET is_active = ? WHERE id = ?'),
      updateFsm: db.prepare<[FsmState, number | null, string]>(
        'UPDATE monitor_rules SET fsm_state = ?, last_armed_price = ? WHERE id = ?',
      ),
      updateFsmTriggered: db.prepare<[FsmState, number | null, string, string]>(
        'UPDATE monitor_rules SET fsm_state = ?, last_armed_price = ?, last_triggered_at = ? WHERE id = ?',
      ),
      resetFsm: db.prepare<[string]>(
        "UPDATE monitor_rules SET fsm_state = 'NEUTRAL', last_armed_price = NULL WHERE id = ?",
      ),
      deleteRule: db.prepare<[string]>('DELETE FROM monitor_rules WHERE id = ?'),

      insertAlert: db.prepare<
        [string, string, string, string, Timeframe, Direction, number, number, number, number, number]
      >(
        `INSERT INTO alert_history
           (id, user_id, rule_id, symbol, timeframe, direction, reversion_pct, trigger_price, upper_band, middle_band, lower_band)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ),
      listAlerts: db.prepare<[string, number], RawAlert>(
        'SELECT * FROM alert_history WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?',
      ),
      listAlertsFor: db.prepare<[string, string, string, number], RawAlert>(
        'SELECT * FROM alert_history WHERE user_id = ? AND symbol = ? AND timeframe = ? ORDER BY created_at DESC, rowid DESC LIMIT ?',
      ),

      insertSignal: db.prepare(
        `INSERT OR IGNORE INTO signals
           (id, user_id, rule_id, strategy, symbol, timeframe, setup_key, stage, side, entry, stop, target, max_chase,
            trend_score, outcome_r, exit_reason, exit_price, missed, reason, expires_at_ms, at_ms)
         VALUES (@id, @userId, @ruleId, @strategy, @symbol, @timeframe, @setupKey, @stage, @side, @entry, @stop, @target,
                 @maxChase, @trendScore, @outcomeR, @exitReason, @exitPrice, @missed, @reason, @expiresAtMs, @atMs)`,
      ),
      listSignals: db.prepare<[string, string | null, string | null, number], RawSignal>(
        'SELECT * FROM signals WHERE user_id = ? AND (? IS NULL OR rule_id = ?) ORDER BY at_ms DESC, rowid DESC LIMIT ?',
      ),
      wasPushed: db.prepare<[string, string], { n: number }>(
        `SELECT COUNT(*) AS n FROM signals WHERE rule_id = ? AND setup_key = ? AND stage IN ('READY', 'TRIGGERED') AND missed = 0`,
      ),
      openTriggered: db.prepare<[string, string, Side, string], RawSignal>(
        `SELECT * FROM signals s
         WHERE s.user_id = ? AND s.symbol = ? AND s.side = ? AND s.rule_id <> ? AND s.stage = 'TRIGGERED'
           AND NOT EXISTS (SELECT 1 FROM signals e WHERE e.rule_id = s.rule_id AND e.setup_key = s.setup_key
                           AND e.stage IN ('EXIT', 'CANCELLED'))
         ORDER BY s.at_ms DESC LIMIT 1`,
      ),

      upsertSubscription: db.prepare<[string, string, string, string, string, string | null]>(
        `INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, user_agent)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(endpoint) DO UPDATE SET
           user_id = excluded.user_id,
           p256dh = excluded.p256dh,
           auth = excluded.auth,
           user_agent = excluded.user_agent`,
      ),
      listSubscriptionsFor: db.prepare<[string], RawSubscription>('SELECT * FROM push_subscriptions WHERE user_id = ?'),
      countSubscriptions: db.prepare<[], { n: number }>('SELECT COUNT(*) AS n FROM push_subscriptions'),
      deleteSubscriptionByEndpoint: db.prepare<[string, string]>(
        'DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?',
      ),
      deleteSubscriptionById: db.prepare<[string]>('DELETE FROM push_subscriptions WHERE id = ?'),
    };
  }

  listRules(): RuleRow[] {
    return this.stmts.listRules.all().map(toRule);
  }

  getRule(id: string): RuleRow | undefined {
    const row = this.stmts.getRule.get(id);
    return row ? toRule(row) : undefined;
  }

  insertRule(input: {
    id: string;
    userId: string;
    symbol: string;
    timeframe: Timeframe;
    bbPeriod: number;
    bbStdDev: number;
    reversionPct: number;
    strategy?: StrategyId;
    params?: unknown;
  }): void {
    this.stmts.insertRule.run(
      input.id,
      input.userId,
      input.symbol,
      input.timeframe,
      input.bbPeriod,
      input.bbStdDev,
      input.reversionPct,
      input.strategy ?? 'bollinger_reversion',
      JSON.stringify(input.params ?? {}),
    );
  }

  updateState(id: string, state: string): void {
    this.stmts.updateState.run(state, id);
  }

  /** INSERT OR IGNORE on UNIQUE(rule_id, setup_key, stage). Returns false for a duplicate. */
  insertSignal(s: InsertSignal): boolean {
    return this.stmts.insertSignal.run({ ...s, missed: s.missed ? 1 : 0 }).changes > 0;
  }

  /** Newest first. */
  listSignals(userId: string, ruleId: string | null, limit: number): SignalRow[] {
    return this.stmts.listSignals.all(userId, ruleId, ruleId, limit).map(toSignal);
  }

  /** True when the trader was sent this setup's READY or TRIGGERED, so its CANCELLED/EXIT means something to them. */
  wasPushed(ruleId: string, setupKey: string): boolean {
    return this.stmts.wasPushed.get(ruleId, setupKey)!.n > 0;
  }

  /** Latest TRIGGERED on `side` from another of the user's rules on `symbol` that has no EXIT or CANCELLED yet. */
  openTriggered(userId: string, symbol: string, side: Side, exceptRuleId: string): SignalRow | undefined {
    const row = this.stmts.openTriggered.get(userId, symbol, side, exceptRuleId);
    return row ? toSignal(row) : undefined;
  }

  updateBands(id: string, bbPeriod: number, bbStdDev: number): void {
    this.stmts.updateBands.run(bbPeriod, bbStdDev, id);
  }

  updateReversion(id: string, reversionPct: number): void {
    this.stmts.updateReversion.run(reversionPct, id);
  }

  updateActive(id: string, isActive: boolean): void {
    this.stmts.updateActive.run(isActive ? 1 : 0, id);
  }

  updateFsm(id: string, state: FsmState, lastArmedPrice: number | null): void {
    this.stmts.updateFsm.run(state, lastArmedPrice, id);
  }

  updateFsmTriggered(id: string, state: FsmState, lastArmedPrice: number | null, triggeredAt: string): void {
    this.stmts.updateFsmTriggered.run(state, lastArmedPrice, triggeredAt, id);
  }

  resetFsm(id: string): void {
    this.stmts.resetFsm.run(id);
  }

  deleteRule(id: string): void {
    this.stmts.deleteRule.run(id);
  }

  insertAlert(a: InsertAlert): void {
    this.stmts.insertAlert.run(
      a.id,
      a.userId,
      a.ruleId,
      a.symbol,
      a.timeframe,
      a.direction,
      a.reversionPct,
      a.triggerPrice,
      a.upperBand,
      a.middleBand,
      a.lowerBand,
    );
  }

  listAlerts(userId: string, limit: number): AlertRow[] {
    return this.stmts.listAlerts.all(userId, limit).map(toAlert);
  }

  listAlertsFor(userId: string, symbol: string, timeframe: Timeframe, limit: number): AlertRow[] {
    return this.stmts.listAlertsFor.all(userId, symbol, timeframe, limit).map(toAlert);
  }

  upsertSubscription(input: {
    id: string;
    userId: string;
    endpoint: string;
    p256dh: string;
    auth: string;
    userAgent: string | null;
  }): void {
    this.stmts.upsertSubscription.run(input.id, input.userId, input.endpoint, input.p256dh, input.auth, input.userAgent);
  }

  listSubscriptionsFor(userId: string): SubscriptionRow[] {
    return this.stmts.listSubscriptionsFor.all(userId).map(toSubscription);
  }

  countSubscriptions(): number {
    return this.stmts.countSubscriptions.get()?.n ?? 0;
  }

  deleteSubscriptionByEndpoint(userId: string, endpoint: string): number {
    return this.stmts.deleteSubscriptionByEndpoint.run(userId, endpoint).changes;
  }

  deleteSubscriptionById(id: string): void {
    this.stmts.deleteSubscriptionById.run(id);
  }
}
