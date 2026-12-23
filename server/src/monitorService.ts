import { randomUUID } from 'node:crypto';
import { CandleManager, bucketOpenMs } from './candleManager.js';
import {
  bandTouch,
  computeBands,
  computeTriggers,
  evaluateTick,
  isFlatMarket,
  isValidReversionPct,
  retracementFraction,
  DEFAULT_REVERSION_PCT,
  DEFAULT_BB_PERIOD,
  DEFAULT_BB_STD_DEV,
  isValidBbPeriod,
  isValidBbStdDev,
  MIN_BB_PERIOD,
  MAX_BB_PERIOD,
  MIN_BB_STD_DEV,
  MAX_BB_STD_DEV,
  type Bands,
  type Direction,
  type FsmState,
} from './bollingerEngine.js';
import { badRequest, conflict, notFound } from './errors.js';
import type { InsertAlert, RuleRow, Repo } from './db.js';
import { MarketStore, STORE_CAPACITY, STORE_TIMEFRAMES, storeBucketOpenMs } from './marketStore.js';
import { buildAlertPayload, buildSignalPayload, type PushService } from './pushService.js';
import { opposite } from './strategies/common.js';
import { candleTicks, replay, stepStrategy } from './strategies/driver.js';
import { getStrategy } from './strategies/registry.js';
import { trendLabel, trendScore } from './strategies/trendTag.js';
import type { ExitReason, Side, Signal, Stage, StoreTimeframe, Strategy, StrategyId } from './strategies/types.js';
import { TIMEFRAMES, TIMEFRAME_MS, type Candle, type IMarketFeedAdapter, type MarketTick, type Timeframe } from './types/market.js';

export const FEED_STALE_MS = 15_000;
export const WARMUP_MIN_CANDLES = 25;
const WARMUP_RETRY_MS = 5_000;
/** Failed warm-ups back off exponentially up to this, so a bad symbol cannot drain the vendor's shared quota. */
const WARMUP_RETRY_MAX_MS = 5 * 60_000;
/** A vendor request that never settles must not stall every user sharing its in-flight fetch. */
const HISTORY_FETCH_TIMEOUT_MS = 20_000;
/** Sign-up is open and each monitor opens a vendor feed subscription, so one account must not be able to create unlimited ones. */
export const MAX_MONITORS_PER_USER = 20;
const SYMBOL_PATTERN = /^[A-Z0-9][A-Z0-9._/-]{0,19}$/;
/** A strategy signal whose rule was met longer ago than this (outage, replay) is saved as missed and not pushed. */
export const MISSED_MS = 120_000;
/** 251 trading days of ~23 hourly bars, for the trend tag and Turtle Soup. Fetched at most once a day per symbol. */
export const DEEP_1H_BARS = 6_000; // ≈ 251 daily candles plus a margin
const DEEP_1H_TTL_MS = 24 * 3_600_000;
/** Recent bars fetched to repair a half-seen candle, or to top up a cached deep 1h history. */
const RECENT_BARS = 50;
const FIVE_MIN_MS = 300_000;
const BOLLINGER: StrategyId = 'bollinger_reversion';
/** Strategies only use XAUUSD: their sessions and defaults are tuned for gold. */
export const STRATEGY_SYMBOL = 'XAUUSD';

export type FeedStatus = 'LIVE' | 'STALE';

export function computeFeedStatus(lastTickAtMs: number | undefined, nowMs: number): FeedStatus {
  if (lastTickAtMs === undefined) return 'STALE';
  return nowMs - lastTickAtMs < FEED_STALE_MS ? 'LIVE' : 'STALE';
}

export interface MonitorView {
  id: string;
  symbol: string;
  timeframe: Timeframe;
  strategy: StrategyId;
  params: unknown;
  isActive: boolean;
  reversionPct: number;
  bbPeriod: number;
  bbStdDev: number;
  fsmState: FsmState;
  lastArmedPrice: number | null;
  lastTriggeredAt: string | null;
  ready: boolean;
  price: number | null;
  upper: number | null;
  middle: number | null;
  lower: number | null;
  tBull: number | null;
  tBear: number | null;
  feedStatus: FeedStatus;
}

export interface LiveTail {
  closed: Candle[];
  active: Candle | null;
  price: number | null;
  feedStatus: FeedStatus;
  monitor: MonitorView | null;
  /** Seeded chart history for this symbol and timeframe (closed candles), or null until it has loaded. */
  tape: Candle[] | null;
  /** The user has an active monitor on this symbol: only then does the chart fetch vendor history. */
  hasMonitor: boolean;
}

export interface AlertView {
  id: string;
  symbol: string;
  timeframe: Timeframe;
  direction: Direction;
  reversionPct: number;
  triggerPrice: number;
  upper: number;
  middle: number;
  lower: number;
  /** Share of the band-touch → median move completed when the alert fired. */
  retracedPct: number | null;
  createdAt: string;
}

export interface SignalDto {
  id: string;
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
  trendLabel: ReturnType<typeof trendLabel>;
  outcomeR: number | null;
  exitReason: ExitReason | null;
  missed: boolean;
  reason: string;
  expiresAtMs: number;
  atMs: number;
  createdAt: string;
}

/** A rule-strategy monitor (not Bollinger). */
interface StrategyRun {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  strategy: Strategy<any, any>;
  params: unknown;
  state: unknown;
  /** Last processed tick time, saved with the state so a restart replays from there. */
  lastMs: number;
  /** Last saved state JSON, to write only on change. */
  savedJson: string;
  savedMs: number;
  /** False until the restart/activation replay has caught the rule up with the store. */
  live: boolean;
}

/** One market store per symbol, shared by every strategy monitor on it. */
interface SymbolFeed {
  store: MarketStore;
  ready: boolean;
  /** Timeframes whose first live candle was seen only in part; replaced from vendor history when it closes. */
  partial: Set<StoreTimeframe>;
  /** Ticks are stepped in order; a candle repair holds the queue until vendor history arrives. */
  queue: Promise<void>;
  retryTimer: ReturnType<typeof setTimeout> | null;
  retries: number;
}

interface RuleRuntime {
  rule: RuleRow;
  /** Null for Bollinger rules (and for rules whose strategy is unknown, which stay idle). */
  strat: StrategyRun | null;
  candles: CandleManager;
  /** Evaluation is paused until history has been fetched (startup, rule activation, reconnect). */
  warmedUp: boolean;
  /** Bumped whenever the candle buffer is rebuilt, so an in-flight warm-up for the old buffer is discarded. */
  gen: number;
  lastPrice: number | null;
  /** Outer band last touched, until price is back inside (bandTouch). In memory only. */
  touchSide: 'LOWER' | 'UPPER' | null;
  retryTimer: ReturnType<typeof setTimeout> | null;
  /** Consecutive failed warm-ups, for backoff. */
  retries: number;
}

export interface MonitorServiceDeps {
  repo: Repo;
  adapter: IMarketFeedAdapter;
  push: PushService;
  now?: () => number;
  log?: Pick<Console, 'info' | 'warn' | 'error'>;
  warmupRetryMs?: number;
  /** When non-empty, only these symbols can be monitored or charted (vendor symbols are not validated otherwise). */
  allowedSymbols?: readonly string[];
  /** Max distinct symbols streamed at once across all users (the vendor's subscription limit). 0 = unlimited. */
  maxLiveSymbols?: number;
  /** Symbols streamed even with no monitor, so their chart moves. Ticks are free; only history costs vendor calls. */
  alwaysLive?: readonly string[];
}

/**
 * Chart candles kept per streamed symbol and timeframe, seeded once from vendor history then extended by ticks.
 * 1,000 keeps each seed to one Sifting page: the adapter asks for a window twice as wide (≤ 2,000 bars).
 */
export const TAPE_CANDLES = 1000;
/** Seeded from the vendor; 4h is built from the 1h bars, so a seed costs one call per entry. */
const TAPE_SOURCES = ['1m', '5m', '15m', '1h'] as const;

/**
 * Orchestrates the live path: feed tick → candle buffer → Bollinger/FSM → atomic DB write → push.
 * Ticks are processed synchronously, so there is no interleaving between evaluation and persistence.
 */
export class MonitorService {
  private readonly runtimes = new Map<string, RuleRuntime>();
  private readonly lastTickAt = new Map<string, number>();
  /** In-flight history fetches keyed by symbol|timeframe|limit, so users on the same pair share one vendor call. */
  private readonly historyInflight = new Map<string, Promise<Candle[]>>();
  private readonly feeds = new Map<string, SymbolFeed>();
  /** Chart candles built from ticks per streamed symbol and timeframe, for pairs with no Bollinger monitor. */
  private readonly tapes = new Map<string, Map<Timeframe, CandleManager>>();
  /** Symbols whose tape holds vendor history; in-flight seeds and pending retries. */
  private readonly seeded = new Set<string>();
  private readonly seeding = new Set<string>();
  private readonly seedRetry = new Map<string, { timer: ReturnType<typeof setTimeout>; tries: number }>();
  /** Deep 1h history per symbol, refetched at most once a day (vendor free tier: 10k calls a month). */
  private readonly deep1h = new Map<string, { candles: Candle[]; atMs: number }>();
  private readonly now: () => number;
  private readonly log: Pick<Console, 'info' | 'warn' | 'error'>;
  private readonly retryMs: number;
  private readonly startedAtMs: number;
  private stopped = false;

  constructor(private readonly deps: MonitorServiceDeps) {
    this.now = deps.now ?? (() => Date.now());
    this.log = deps.log ?? console;
    this.retryMs = deps.warmupRetryMs ?? WARMUP_RETRY_MS;
    this.startedAtMs = this.now();
  }

  /** Loads persisted rules, subscribes to the feed and warms up history. Warm-up never blocks startup. */
  async start(): Promise<void> {
    for (const rule of this.deps.repo.listRules()) {
      this.runtimes.set(rule.id, this.createRuntime(rule));
    }

    this.deps.adapter.onReconnect?.(() => this.resyncAll());
    await this.deps.adapter.subscribe(this.activeSymbols(), (tick) => this.handleTick(tick));

    for (const rt of this.runtimes.values()) {
      if (!rt.rule.isActive) continue;
      if (rt.strat) this.activateStrategy(rt);
      else if (isBollinger(rt.rule)) void this.warmUp(rt);
    }
    for (const symbol of this.activeSymbols()) void this.seedTape(symbol);
  }

  private tape(symbol: string): Map<Timeframe, CandleManager> {
    let tape = this.tapes.get(symbol);
    if (!tape) {
      tape = new Map(TIMEFRAMES.map((tf) => [tf, new CandleManager(symbol, tf, TAPE_CANDLES)]));
      this.tapes.set(symbol, tape);
    }
    return tape;
  }

  /** Loads chart history for a streamed symbol: one vendor call per TAPE_SOURCES entry. Retries with backoff. */
  private async seedTape(symbol: string): Promise<void> {
    if (this.stopped || this.seeding.has(symbol)) return;
    this.seeding.add(symbol);
    try {
      const [m1, m5, m15, h1] = await Promise.all(TAPE_SOURCES.map((tf) => this.fetchHistory(symbol, tf, TAPE_CANDLES)));
      if (this.stopped) return;
      const tape = this.tape(symbol);
      tape.get('1m')!.setHistory(m1);
      tape.get('5m')!.setHistory(m5);
      tape.get('15m')!.setHistory(m15);
      tape.get('1h')!.setHistory(h1);
      tape.get('4h')!.setHistory(fourHour(h1, this.now()));
      this.seeded.add(symbol);
      const retry = this.seedRetry.get(symbol);
      if (retry) clearTimeout(retry.timer);
      this.seedRetry.delete(symbol);
      this.log.info(`[chart] ${symbol} history loaded (${TAPE_SOURCES.length} vendor calls)`);
    } catch (err) {
      if (this.stopped) return;
      const tries = (this.seedRetry.get(symbol)?.tries ?? 0) + 1;
      const delay = Math.min(this.retryMs * 2 ** (tries - 1), WARMUP_RETRY_MAX_MS);
      this.log.warn(`[chart] ${symbol} history failed, retrying in ${delay}ms`, err);
      this.seedRetry.set(symbol, { tries, timer: setTimeout(() => void this.seedTape(symbol), delay) });
    } finally {
      this.seeding.delete(symbol);
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const rt of this.runtimes.values()) {
      if (rt.retryTimer) clearTimeout(rt.retryTimer);
    }
    for (const feed of this.feeds.values()) {
      if (feed.retryTimer) clearTimeout(feed.retryTimer);
    }
    for (const r of this.seedRetry.values()) clearTimeout(r.timer);
    await this.deps.adapter.disconnect();
  }

  // ---------------------------------------------------------------------------
  // Feed path
  // ---------------------------------------------------------------------------

  handleTick(tick: MarketTick): void {
    this.lastTickAt.set(tick.symbol, this.now());
    for (const candles of this.tape(tick.symbol).values()) candles.ingest(tick);
    for (const rt of this.runtimes.values()) {
      if (rt.rule.symbol === tick.symbol && rt.rule.isActive && isBollinger(rt.rule)) this.processTick(rt, tick);
    }
    const feed = this.feeds.get(tick.symbol);
    if (feed) {
      feed.queue = feed.queue
        .then(() => this.feedTick(feed, tick))
        .catch((err) => this.log.error(`[strategy] ${tick.symbol} tick failed`, err));
    }
  }

  private processTick(rt: RuleRuntime, tick: MarketTick): void {
    rt.candles.ingest(tick);
    rt.lastPrice = tick.price;

    if (!rt.warmedUp || rt.candles.closedCount() < rt.candles.capacity) return;

    // Window = 19 closed candles + the live price as C_t (handoff §3.1).
    const window = [...rt.candles.closedCloses(), tick.price];
    const bands = computeBands(window, rt.rule.bbStdDev);
    const result = evaluateTick({
      state: rt.rule.fsmState,
      lastArmedPrice: rt.rule.lastArmedPrice,
      price: tick.price,
      bands,
      reversionPct: rt.rule.reversionPct,
    });

    if (result.halted) return;

    // shortcut: touchSide is in memory, so a restart while price is beyond a band re-sends that touch once.
    const touch = bandTouch(rt.touchSide, tick.price, bands);
    rt.touchSide = touch.side;
    const fired: Direction[] = touch.fired ? [touch.fired, ...result.fired] : result.fired;

    if (result.nextState === rt.rule.fsmState && fired.length === 0) return;

    this.commitTransition(rt, result.nextState, result.lastArmedPrice, fired, bands, tick.price);
  }

  /**
   * §5.3: rule update and alert insert commit in one synchronous transaction, and only then is the
   * push handed to the async dispatcher. A restart therefore cannot re-send an alert that was committed.
   */
  private commitTransition(
    rt: RuleRuntime,
    nextState: FsmState,
    lastArmedPrice: number | null,
    fired: Direction[],
    bands: Bands,
    price: number,
  ): void {
    const { rule } = rt;
    const nowMs = this.now();
    // lastTriggeredAt tracks the snap-back alert only; a band touch is not a reversion.
    const triggeredAt = fired.some((d) => d.endsWith('_REVERSION')) ? new Date(nowMs).toISOString() : null;

    const alerts: InsertAlert[] = fired.map((direction) => ({
      id: randomUUID(),
      userId: rule.userId,
      ruleId: rule.id,
      symbol: rule.symbol,
      timeframe: rule.timeframe,
      direction,
      reversionPct: rule.reversionPct,
      triggerPrice: price,
      upperBand: bands.upper,
      middleBand: bands.middle,
      lowerBand: bands.lower,
    }));

    const repo = this.deps.repo;
    repo.db.transaction(() => {
      if (triggeredAt) repo.updateFsmTriggered(rule.id, nextState, lastArmedPrice, triggeredAt);
      else repo.updateFsm(rule.id, nextState, lastArmedPrice);
      for (const a of alerts) repo.insertAlert(a);
    })();

    rt.rule = {
      ...rule,
      fsmState: nextState,
      lastArmedPrice,
      lastTriggeredAt: triggeredAt ?? rule.lastTriggeredAt,
    };

    for (const a of alerts) {
      this.log.info(
        `[alert] ${a.direction} ${a.symbol} ${a.timeframe} @ ${price} (r=${rule.reversionPct})`,
      );
      const payload = buildAlertPayload({
        symbol: a.symbol,
        timeframe: a.timeframe,
        direction: a.direction,
        triggerPrice: price,
        reversionPct: a.reversionPct,
        timestamp: nowMs,
      });
      this.deps.push.dispatch(rule.userId, payload).catch((err) => this.log.error('alert dispatch failed', err));
    }
  }

  // ---------------------------------------------------------------------------
  // Strategy path: tick → shared market store → strategy step → signals table → push
  // ---------------------------------------------------------------------------

  private async feedTick(feed: SymbolFeed, tick: MarketTick): Promise<void> {
    const closed = feed.store.ingest(tick);
    if (!feed.ready) return;
    // Half-seen candles (first after startup/reconnect) are replaced from vendor history before any strategy reads them.
    const repair = new Set<RepairTf>();
    for (const c of closed) {
      if (feed.partial.delete(c.timeframe as StoreTimeframe)) repair.add(c.timeframe === '1d' ? '1h' : (c.timeframe as RepairTf));
    }
    for (const tf of repair) await this.repairCandles(feed, tf);
    if (this.feeds.get(tick.symbol) !== feed) return;

    for (const rt of this.runtimes.values()) {
      const run = rt.strat;
      if (!run?.live || !rt.rule.isActive || rt.rule.symbol !== tick.symbol || tick.timestampMs < run.lastMs) continue;
      rt.lastPrice = tick.price;
      const res = stepStrategy(run.strategy, run.params, run.state, feed.store, tick, closedSince(feed.store, run.lastMs), rt.rule.timeframe);
      this.commitStrategy(rt, feed.store, res.state, res.signals, tick.timestampMs, true);
    }
  }

  /** Saves signals (deduped) and the state snapshot in one transaction, then pushes what is new and on time. */
  private commitStrategy(rt: RuleRuntime, store: MarketStore, state: unknown, signals: Signal[], lastMs: number, live: boolean): void {
    const run = rt.strat!;
    const json = JSON.stringify(state);
    // Also save on each new 5m candle, so a restart replays minutes, not everything since the last state change.
    const sameCandle = Math.floor(lastMs / FIVE_MIN_MS) === Math.floor(run.savedMs / FIVE_MIN_MS);
    if (signals.length === 0 && json === run.savedJson && sameCandle) {
      run.state = state;
      run.lastMs = lastMs;
      return;
    }

    let fresh: Signal[] = [];
    // Memory moves on only after the write succeeds, so a failed write re-emits the signal on the next tick.
    this.deps.repo.db.transaction(() => {
      fresh = this.saveSignals(rt, store, signals, !live);
      this.deps.repo.updateState(rt.rule.id, JSON.stringify({ lastMs, state }));
    })();
    run.state = state;
    run.lastMs = lastMs;
    run.savedJson = json;
    run.savedMs = lastMs;
    if (!live) return;

    const score = trendScore(store.candles('1d'));
    const ready = fresh.filter((s) => s.stage === 'READY');
    const groups = [...(ready.length ? [ready] : []), ...fresh.filter((s) => s.stage !== 'READY').map((s) => [s])];
    for (const group of groups) {
      this.log.info(
        `[signal] ${group[0].stage} ${run.strategy.id} ${rt.rule.symbol} ${group.map((s) => s.side).join('/')} rule=${rt.rule.id} setup=${group[0].setupKey}`,
      );
      const payload = buildSignalPayload({
        strategy: run.strategy,
        symbol: rt.rule.symbol,
        timeframe: rt.rule.timeframe,
        signals: group,
        trendScore: score,
        timestamp: this.now(),
      });
      this.deps.push
        .dispatch(rt.rule.userId, payload)
        .catch((err) => this.log.error(`[signal] dispatch failed rule=${rt.rule.id}`, err));
    }
  }

  /**
   * Inserts each signal once (UNIQUE rule, setup, stage). Returns the newly saved ones that are not missed.
   * Missed: replayed, more than 2 min late, or a CANCELLED/EXIT for a setup the trader was never sent.
   */
  private saveSignals(rt: RuleRuntime, store: MarketStore, signals: Signal[], replayed = false): Signal[] {
    const { rule } = rt;
    const repo = this.deps.repo;
    const score = trendScore(store.candles('1d'));
    const fresh: Signal[] = [];
    for (const s of signals) {
      let reason = s.reason;
      if (s.stage === 'TRIGGERED') {
        const other = repo.openTriggered(rule.userId, rule.symbol, opposite(s.side), rule.id);
        if (other) reason += ` Opposite signal active: ${getStrategy(other.strategy)?.label ?? other.strategy} ${other.side.toLowerCase()}.`;
      }
      const orphan = (s.stage === 'CANCELLED' || s.stage === 'EXIT') && !repo.wasPushed(rule.id, s.setupKey);
      const missed = replayed || orphan || this.now() - s.atMs > MISSED_MS;
      const inserted = repo.insertSignal({
        id: randomUUID(),
        userId: rule.userId,
        ruleId: rule.id,
        strategy: rule.strategy,
        symbol: rule.symbol,
        timeframe: rule.timeframe,
        setupKey: s.setupKey,
        stage: s.stage,
        side: s.side,
        entry: s.entry,
        stop: s.stop,
        target: s.target,
        maxChase: s.maxChase,
        trendScore: score,
        outcomeR: s.outcomeR ?? null,
        exitReason: s.exitReason ?? null,
        exitPrice: s.exitPrice ?? null,
        missed,
        reason,
        expiresAtMs: s.expiresAtMs,
        atMs: s.atMs,
      });
      if (inserted && !missed) fresh.push({ ...s, reason });
    }
    return fresh;
  }

  /**
   * Replays closed 5m candles after the rule's last processed tick, with pushes off, then lets it go live.
   * The replay store holds only history from before the replay start, so no candle is seen early.
   */
  private catchUp(store: MarketStore, rt: RuleRuntime): void {
    const run = rt.strat!;
    const m5 = store.candles('5m');
    const todo = m5.filter((c) => c.openTimeMs > run.lastMs);
    if (todo.length > 0) {
      const start = todo[0].openTimeMs;
      // Seed up to the start of its hour, then walk that hour's 5m candles in, so the first 15m/1h candles are whole.
      // shortcut: the replay's first 1d candle is still partial; only matters if a 17:00 NY close falls inside the replay.
      // shortcut: ticks between the last live tick and the end of its 5m candle are not replayed (candles replay as 4 ticks).
      // The hour of the candle holding the last tick, so that candle's 5m/15m/1h closes are stepped in the replay.
      const preStart = storeBucketOpenMs(start - FIVE_MIN_MS, '1h');
      const tmp = new MarketStore(rt.rule.symbol);
      for (const tf of REPAIR_TFS) tmp.setHistory(tf, store.candles(tf).filter((c) => c.openTimeMs < preStart));
      for (const c of m5) {
        if (c.openTimeMs >= preStart && c.openTimeMs < start) for (const t of candleTicks(c, FIVE_MIN_MS)) tmp.ingest(t);
      }
      const res = replay(run.strategy, run.params, todo, {
        state: run.state,
        store: tmp,
        timeframe: rt.rule.timeframe,
        onSignals: (signals) => this.saveSignals(rt, tmp, signals, true),
      });
      this.commitStrategy(rt, tmp, res.state, [], todo.at(-1)!.openTimeMs + FIVE_MIN_MS - 1, false);
    } else if (run.lastMs === 0) {
      run.lastMs = this.now(); // no history at all: start live from now
    }
    run.live = true;
  }

  private activateStrategy(rt: RuleRuntime): void {
    rt.strat!.live = false;
    const feed = this.feeds.get(rt.rule.symbol) ?? this.openFeed(rt.rule.symbol).feed;
    if (feed.ready) this.catchUp(feed.store, rt);
  }

  private openFeed(symbol: string): { feed: SymbolFeed; warm: Promise<void> } {
    const feed: SymbolFeed = {
      store: new MarketStore(symbol),
      ready: false,
      partial: new Set(STORE_TIMEFRAMES),
      queue: Promise.resolve(),
      retryTimer: null,
      retries: 0,
    };
    this.feeds.set(symbol, feed);
    return { feed, warm: this.warmStore(feed) };
  }

  /** Drops stores no active strategy monitor uses any more. The deep 1h cache stays. */
  private dropIdleFeeds(): void {
    for (const [symbol, feed] of this.feeds) {
      if ([...this.runtimes.values()].some((rt) => rt.strat && rt.rule.isActive && rt.rule.symbol === symbol)) continue;
      if (feed.retryTimer) clearTimeout(feed.retryTimer);
      this.feeds.delete(symbol);
    }
  }

  private async warmStore(feed: SymbolFeed): Promise<void> {
    const { symbol } = feed.store;
    if (this.stopped) return;
    try {
      const [m5, m15, h1] = await Promise.all([
        this.fetchHistory(symbol, '5m', STORE_CAPACITY['5m']),
        this.fetchHistory(symbol, '15m', STORE_CAPACITY['15m']),
        this.hourlyHistory(symbol),
      ]);
      if (this.stopped || this.feeds.get(symbol) !== feed) return;
      mergeHistory(feed.store, '5m', m5);
      mergeHistory(feed.store, '15m', m15);
      mergeHistory(feed.store, '1h', h1);
      feed.ready = true;
      feed.retries = 0;
      this.log.info(`[warmup] ${symbol} store: ${feed.store.candles('1d').length} daily candles`);
      for (const rt of this.runtimes.values()) {
        if (rt.strat && rt.rule.isActive && rt.rule.symbol === symbol) this.catchUp(feed.store, rt);
      }
    } catch (err) {
      if (this.stopped || this.feeds.get(symbol) !== feed) return;
      const delay = Math.min(this.retryMs * 2 ** feed.retries, WARMUP_RETRY_MAX_MS);
      feed.retries++;
      this.log.warn(`[warmup] ${symbol} store failed, retrying in ${delay}ms`, err);
      if (feed.retryTimer) clearTimeout(feed.retryTimer);
      feed.retryTimer = setTimeout(() => void this.warmStore(feed), delay);
    }
  }

  /** Deep 1h history: one big fetch a day per symbol, topped up with recent bars in between. */
  private async hourlyHistory(symbol: string): Promise<Candle[]> {
    const cached = this.deep1h.get(symbol);
    if (cached && this.now() - cached.atMs < DEEP_1H_TTL_MS) {
      return [...cached.candles, ...(await this.fetchHistory(symbol, '1h', RECENT_BARS))];
    }
    let candles: Candle[];
    try {
      candles = await this.fetchHistory(symbol, '1h', DEEP_1H_BARS);
    } catch (err) {
      // The vendor may not hold ~16 months of 1h bars. Don't block 5m/15m warm-up or retry the deep fetch all day:
      // fall back to recent bars (no trend tag / Turtle Soup until enough dailies exist) and cache that for the day.
      this.log.warn(`[warmup] ${symbol} deep 1h history failed, using recent bars`, err);
      candles = await this.fetchHistory(symbol, '1h', STORE_CAPACITY['15m']);
    }
    this.deep1h.set(symbol, { candles, atMs: this.now() });
    return candles;
  }

  /** shortcut: if the vendor has not published the just-closed bar yet, the live-built candle stays. */
  private async repairCandles(feed: SymbolFeed, tf: RepairTf): Promise<void> {
    try {
      mergeHistory(feed.store, tf, await this.fetchHistory(feed.store.symbol, tf, RECENT_BARS));
    } catch (err) {
      this.log.warn(`[store] ${feed.store.symbol} ${tf} repair failed, keeping the live-built candle`, err);
    }
  }

  // ---------------------------------------------------------------------------
  // History warm-up & reconnect re-sync (handoff §4.1)
  // ---------------------------------------------------------------------------

  private async warmUp(rt: RuleRuntime): Promise<void> {
    if (this.stopped) return;
    const { symbol, timeframe } = rt.rule;
    const gen = rt.gen;
    const limit = Math.max(WARMUP_MIN_CANDLES, rt.rule.bbPeriod + 5);
    try {
      const candles = await this.fetchHistory(symbol, timeframe, limit);
      if (this.stopped || this.runtimes.get(rt.rule.id) !== rt || rt.gen !== gen) return;
      rt.candles.setHistory(candles);
      rt.warmedUp = true;
      rt.retries = 0;
      if (rt.retryTimer) {
        clearTimeout(rt.retryTimer);
        rt.retryTimer = null;
      }
      this.log.info(`[warmup] ${symbol} ${timeframe}: ${rt.candles.closedCount()} closed candles loaded`);
    } catch (err) {
      if (this.stopped || this.runtimes.get(rt.rule.id) !== rt || rt.gen !== gen) return;
      const delay = Math.min(this.retryMs * 2 ** rt.retries, WARMUP_RETRY_MAX_MS);
      rt.retries++;
      this.log.warn(`[warmup] ${symbol} ${timeframe} failed, retrying in ${delay}ms`, err);
      if (rt.retryTimer) clearTimeout(rt.retryTimer); // a reconnect re-sync can fail while an earlier retry is pending
      rt.retryTimer = setTimeout(() => void this.warmUp(rt), delay);
    }
  }

  private fetchHistory(symbol: string, timeframe: Timeframe, limit: number): Promise<Candle[]> {
    const key = `${symbol}|${timeframe}|${limit}`;
    let pending = this.historyInflight.get(key);
    if (!pending) {
      let timer: ReturnType<typeof setTimeout>;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`history fetch timed out after ${HISTORY_FETCH_TIMEOUT_MS}ms`)), HISTORY_FETCH_TIMEOUT_MS);
      });
      pending = Promise.race([this.deps.adapter.fetchHistoricalCandles(symbol, timeframe, limit), timeout]).finally(() => {
        clearTimeout(timer);
        this.historyInflight.delete(key);
      });
      this.historyInflight.set(key, pending);
    }
    return pending;
  }

  private async resyncAll(): Promise<void> {
    this.log.info('[feed] reconnected, re-syncing candle history');
    const tasks: Promise<void>[] = [];
    for (const rt of this.runtimes.values()) {
      if (!rt.rule.isActive) continue;
      if (rt.strat) rt.strat.live = false;
      else if (isBollinger(rt.rule)) {
        rt.warmedUp = false;
        tasks.push(this.warmUp(rt));
      }
    }
    // Chart history too: candles formed while disconnected are missing from the tapes.
    for (const symbol of this.activeSymbols()) tasks.push(this.seedTape(symbol));
    // Fresh stores: ticks were missed while disconnected. Rules replay the gap from their saved time.
    for (const [symbol, feed] of [...this.feeds]) {
      if (feed.retryTimer) clearTimeout(feed.retryTimer);
      tasks.push(this.openFeed(symbol).warm);
    }
    await Promise.all(tasks);
  }

  // ---------------------------------------------------------------------------
  // Rule management (called from REST handlers)
  // ---------------------------------------------------------------------------

  createRule(
    userId: string,
    input: {
      symbol: string;
      timeframe?: Timeframe;
      strategy?: string;
      params?: unknown;
      reversionPct?: number;
      bbPeriod?: number;
      bbStdDev?: number;
    },
  ): MonitorView {
    const symbol = normalizeSymbol(input.symbol);
    const strategyId = (input.strategy ?? BOLLINGER) as StrategyId;
    let timeframe = input.timeframe;
    let params: unknown = {};
    if (strategyId !== BOLLINGER) {
      const strategy = getStrategy(strategyId);
      if (!strategy) throw badRequest(`unknown strategy ${strategyId}`);
      if (symbol !== STRATEGY_SYMBOL) throw badRequest(`${strategy.label} only runs on ${STRATEGY_SYMBOL}`);
      timeframe ??= strategy.timeframes[0];
      if (!strategy.timeframes.includes(timeframe)) {
        throw badRequest(`timeframe for ${strategy.label} must be one of ${strategy.timeframes.join(', ')}`);
      }
      try {
        params = strategy.parseParams(input.params ?? {});
      } catch (err) {
        throw badRequest(`invalid params: ${err instanceof Error ? err.message : 'rejected'}`);
      }
    }
    if (timeframe === undefined || !TIMEFRAMES.includes(timeframe)) {
      throw badRequest(`timeframe must be one of ${TIMEFRAMES.join(', ')}`);
    }
    const reversionPct = input.reversionPct ?? DEFAULT_REVERSION_PCT;
    const bbPeriod = input.bbPeriod ?? DEFAULT_BB_PERIOD;
    const bbStdDev = input.bbStdDev ?? DEFAULT_BB_STD_DEV;
    assertValidSettings({ reversionPct, bbPeriod, bbStdDev });
    this.assertSymbolAllowed(symbol);
    if (this.findRuntime(userId, symbol, timeframe, strategyId)) {
      throw conflict(`a monitor for ${symbol} ${timeframe} already exists`);
    }
    if (this.listMonitors(userId).length >= MAX_MONITORS_PER_USER) {
      throw badRequest(`monitor limit reached (${MAX_MONITORS_PER_USER}); delete one to add another`);
    }
    this.assertLiveCapacity(symbol);

    const id = randomUUID();
    this.deps.repo.insertRule({ id, userId, symbol, timeframe, bbPeriod, bbStdDev, reversionPct, strategy: strategyId, params });
    const rule = this.deps.repo.getRule(id);
    if (!rule) throw new Error('rule vanished after insert');

    const rt = this.createRuntime(rule);
    this.runtimes.set(id, rt);
    void this.syncSubscriptions();
    if (rt.strat) this.activateStrategy(rt);
    else void this.warmUp(rt);
    return this.view(rt);
  }

  updateRule(
    userId: string,
    id: string,
    patch: { reversionPct?: number; isActive?: boolean; bbPeriod?: number; bbStdDev?: number },
  ): MonitorView {
    const rt = this.requireRuntime(userId, id);

    // Validate everything first so a bad field cannot leave the rule half-updated.
    if (!isBollinger(rt.rule) && (patch.reversionPct ?? patch.bbPeriod ?? patch.bbStdDev) !== undefined) {
      throw badRequest('only isActive can be changed on a strategy monitor');
    }
    if (patch.reversionPct !== undefined) assertValidSettings({ reversionPct: patch.reversionPct });
    if (patch.bbPeriod !== undefined) assertValidSettings({ bbPeriod: patch.bbPeriod });
    if (patch.bbStdDev !== undefined) assertValidSettings({ bbStdDev: patch.bbStdDev });
    if (patch.isActive && !rt.rule.isActive) {
      this.assertSymbolAllowed(rt.rule.symbol);
      this.assertLiveCapacity(rt.rule.symbol);
    }

    if (patch.reversionPct !== undefined) {
      // Guardrail C: persisted immediately; the next tick evaluates against the new threshold.
      this.deps.repo.updateReversion(id, patch.reversionPct);
      rt.rule = { ...rt.rule, reversionPct: patch.reversionPct };
    }

    const bbPeriod = patch.bbPeriod ?? rt.rule.bbPeriod;
    const bbStdDev = patch.bbStdDev ?? rt.rule.bbStdDev;
    if (bbPeriod !== rt.rule.bbPeriod || bbStdDev !== rt.rule.bbStdDev) {
      // New bands invalidate the armed state and the candle window, so restart cleanly from NEUTRAL.
      this.deps.repo.updateBands(id, bbPeriod, bbStdDev);
      this.deps.repo.resetFsm(id);
      rt.rule = { ...rt.rule, bbPeriod, bbStdDev, fsmState: 'NEUTRAL', lastArmedPrice: null };
      this.rebuild(rt);
      if (rt.rule.isActive) void this.warmUp(rt);
    }

    if (patch.isActive !== undefined && patch.isActive !== rt.rule.isActive) {
      this.deps.repo.updateActive(id, patch.isActive);
      rt.rule = { ...rt.rule, isActive: patch.isActive };
      if (!isBollinger(rt.rule)) {
        if (patch.isActive && rt.strat) this.activateStrategy(rt);
        else this.dropIdleFeeds();
      } else if (patch.isActive) {
        this.rebuild(rt);
        void this.warmUp(rt);
      } else {
        // Paused rules restart from NEUTRAL on resume, so a stale armed state can never fire late.
        this.deps.repo.resetFsm(id);
        rt.rule = { ...rt.rule, fsmState: 'NEUTRAL', lastArmedPrice: null };
        if (rt.retryTimer) {
          clearTimeout(rt.retryTimer);
          rt.retryTimer = null;
        }
      }
      void this.syncSubscriptions();
    }

    return this.view(rt);
  }

  deleteRule(userId: string, id: string): void {
    const rt = this.requireRuntime(userId, id);
    this.deps.repo.deleteRule(id);
    if (rt.retryTimer) clearTimeout(rt.retryTimer);
    this.runtimes.delete(id);
    this.dropIdleFeeds();
    void this.syncSubscriptions();
  }

  /** Rejects symbols outside the configured allowlist. Also used by the chart route, which fetches vendor history. */
  assertSymbolAllowed(symbol: string): void {
    const allowed = this.deps.allowedSymbols ?? [];
    if (allowed.length > 0 && !allowed.includes(symbol)) {
      throw badRequest(`symbol ${symbol} is not supported; choose one of ${allowed.join(', ')}`);
    }
  }

  /** A symbol nobody streams yet needs a free vendor subscription slot. */
  private assertLiveCapacity(symbol: string): void {
    const max = this.deps.maxLiveSymbols ?? 0;
    const live = this.activeSymbols();
    if (max > 0 && !live.includes(symbol) && live.length >= max) {
      throw conflict(`live symbol limit reached (${max}); monitor one of ${live.join(', ')} instead`);
    }
  }

  /** Debug/QA: injects a synthetic price into one of the caller's rules (handoff §6.1). Does not mark the feed LIVE. */
  simulatePrice(userId: string, input: { symbol: string; timeframe: Timeframe; price: number }): MonitorView {
    const symbol = normalizeSymbol(input.symbol);
    const rt = this.findRuntime(userId, symbol, input.timeframe, BOLLINGER);
    if (!rt) throw notFound(`monitor ${symbol} ${input.timeframe}`);
    if (!rt.rule.isActive) throw conflict('monitor is paused');
    if (!Number.isFinite(input.price) || input.price <= 0) throw badRequest('price must be a positive number');

    this.processTick(rt, { symbol, price: input.price, timestampMs: this.now() });
    return this.view(rt);
  }

  // ---------------------------------------------------------------------------
  // Read models
  // ---------------------------------------------------------------------------

  listMonitors(userId: string): MonitorView[] {
    return [...this.runtimes.values()].filter((rt) => rt.rule.userId === userId).map((rt) => this.view(rt));
  }

  listAlerts(userId: string, limit: number): AlertView[] {
    return this.deps.repo.listAlerts(userId, limit).map((a) => ({
      id: a.id,
      symbol: a.symbol,
      timeframe: a.timeframe,
      direction: a.direction,
      reversionPct: a.reversionPct,
      triggerPrice: a.triggerPrice,
      upper: a.upperBand,
      middle: a.middleBand,
      lower: a.lowerBand,
      retracedPct: retracementFraction(a.direction, a.triggerPrice, {
        upper: a.upperBand,
        middle: a.middleBand,
        lower: a.lowerBand,
      }),
      createdAt: a.createdAt,
    }));
  }

  listSignals(userId: string, ruleId: string | null, limit: number): SignalDto[] {
    return this.deps.repo.listSignals(userId, ruleId, limit).map((s) => ({
      id: s.id,
      ruleId: s.ruleId,
      strategy: s.strategy,
      symbol: s.symbol,
      timeframe: s.timeframe,
      setupKey: s.setupKey,
      stage: s.stage,
      side: s.side,
      entry: s.entry,
      stop: s.stop,
      target: s.target,
      maxChase: s.maxChase,
      trendScore: s.trendScore,
      trendLabel: trendLabel(s.side, s.trendScore),
      outcomeR: s.outcomeR,
      exitReason: s.exitReason,
      missed: s.missed,
      reason: s.reason,
      expiresAtMs: s.expiresAtMs,
      atMs: s.atMs,
      createdAt: s.createdAt,
    }));
  }

  /**
   * Live tail for one (symbol, timeframe), used by the chart: the user's Bollinger buffer when they have one,
   * else candles built from ticks. `hasMonitor`: the user monitors this symbol, so the chart may load history.
   */
  liveFor(userId: string, symbol: string, timeframe: Timeframe): LiveTail {
    const rt = this.findRuntime(userId, symbol, timeframe, BOLLINGER);
    const tape = this.tapes.get(symbol)?.get(timeframe);
    const candles = rt?.candles ?? tape;
    return {
      closed: candles?.closedCandles() ?? [],
      active: candles?.activeCandle() ?? null,
      price: rt?.lastPrice ?? candles?.lastPrice() ?? null,
      tape: tape && this.seeded.has(symbol) ? tape.closedCandles() : null,
      hasMonitor: [...this.runtimes.values()].some((r) => r.rule.userId === userId && r.rule.symbol === symbol && r.rule.isActive),
      feedStatus: computeFeedStatus(this.lastTickAt.get(symbol), this.now()),
      monitor: rt ? this.view(rt) : null,
    };
  }

  health(): { status: 'ok'; activeSubscriptions: number; uptimeSec: number } {
    return {
      status: 'ok',
      activeSubscriptions: this.activeSymbols().length,
      uptimeSec: Math.floor((this.now() - this.startedAtMs) / 1000),
    };
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  private createRuntime(rule: RuleRow): RuleRuntime {
    return {
      rule,
      strat: this.loadStrategy(rule),
      candles: newBuffer(rule),
      warmedUp: false,
      gen: 0,
      lastPrice: null,
      touchSide: null,
      retryTimer: null,
      retries: 0,
    };
  }

  private loadStrategy(rule: RuleRow): StrategyRun | null {
    if (isBollinger(rule)) return null;
    const strategy = getStrategy(rule.strategy);
    try {
      if (!strategy) throw new Error('unknown strategy');
      const saved = rule.state === null ? null : (JSON.parse(rule.state) as { lastMs: number; state: unknown });
      const state = saved ? saved.state : strategy.init();
      return {
        strategy,
        params: strategy.parseParams(rule.params),
        state,
        lastMs: saved?.lastMs ?? 0,
        savedJson: JSON.stringify(state),
        savedMs: saved?.lastMs ?? 0,
        live: false,
      };
    } catch (err) {
      this.log.warn(`[strategy] rule ${rule.id} (${rule.strategy}) cannot run and stays idle`, err);
      return null;
    }
  }

  /** Fresh candle window for the rule's current settings; any warm-up already in flight becomes stale. */
  private rebuild(rt: RuleRuntime): void {
    rt.gen++;
    rt.candles = newBuffer(rt.rule);
    rt.lastPrice = null;
    rt.warmedUp = false;
    rt.retries = 0;
    if (rt.retryTimer) {
      clearTimeout(rt.retryTimer);
      rt.retryTimer = null;
    }
  }

  private findRuntime(userId: string, symbol: string, timeframe: Timeframe, strategy: StrategyId): RuleRuntime | undefined {
    for (const rt of this.runtimes.values()) {
      const r = rt.rule;
      if (r.userId === userId && r.symbol === symbol && r.timeframe === timeframe && r.strategy === strategy) return rt;
    }
    return undefined;
  }

  /** Another user's monitor is reported as missing, never as forbidden, so ids cannot be probed. */
  private requireRuntime(userId: string, id: string): RuleRuntime {
    const rt = this.runtimes.get(id);
    if (!rt || rt.rule.userId !== userId) throw notFound('monitor');
    return rt;
  }

  private activeSymbols(): string[] {
    const set = new Set<string>(this.deps.alwaysLive ?? []);
    for (const rt of this.runtimes.values()) if (rt.rule.isActive) set.add(rt.rule.symbol);
    return [...set];
  }

  private async syncSubscriptions(): Promise<void> {
    try {
      const live = this.activeSymbols();
      await this.deps.adapter.updateSubscriptions(live);
      // A symbol no longer streamed stops getting ticks: reload its history if it comes back.
      for (const symbol of this.seeded) if (!live.includes(symbol)) this.seeded.delete(symbol);
      for (const symbol of live) if (!this.seeded.has(symbol)) void this.seedTape(symbol);
    } catch (err) {
      this.log.error('feed subscription update failed', err);
    }
  }

  private view(rt: RuleRuntime): MonitorView {
    const { rule } = rt;
    const price = rt.lastPrice;
    const bollinger = isBollinger(rule);
    const ready = bollinger
      ? rt.warmedUp && rt.candles.closedCount() >= rt.candles.capacity && price !== null
      : !!rt.strat?.live && rule.isActive;

    let bands: Bands | null = null;
    let tBull: number | null = null;
    let tBear: number | null = null;
    if (bollinger && ready && price !== null) {
      bands = computeBands([...rt.candles.closedCloses(), price], rule.bbStdDev);
      if (!isFlatMarket(bands)) {
        const t = computeTriggers(bands, rule.reversionPct);
        tBull = t.tBull;
        tBear = t.tBear;
      }
    }

    return {
      id: rule.id,
      symbol: rule.symbol,
      timeframe: rule.timeframe,
      strategy: rule.strategy,
      params: rule.params,
      isActive: rule.isActive,
      reversionPct: rule.reversionPct,
      bbPeriod: rule.bbPeriod,
      bbStdDev: rule.bbStdDev,
      fsmState: rule.fsmState,
      lastArmedPrice: rule.lastArmedPrice,
      lastTriggeredAt: rule.lastTriggeredAt,
      ready,
      price,
      upper: bands?.upper ?? null,
      middle: bands?.middle ?? null,
      lower: bands?.lower ?? null,
      tBull,
      tBear,
      feedStatus: computeFeedStatus(this.lastTickAt.get(rule.symbol), this.now()),
    };
  }
}

type RepairTf = Exclude<StoreTimeframe, '1d'>;
const REPAIR_TFS: readonly RepairTf[] = ['5m', '15m', '1h'];

function isBollinger(rule: RuleRow): boolean {
  return rule.strategy === BOLLINGER;
}

/** Vendor candles win over tick-built ones with the same open time. */
function mergeHistory(store: MarketStore, tf: RepairTf, candles: readonly Candle[]): void {
  store.setHistory(tf, [...store.candles(tf), ...candles]);
}

function closeMs(c: Candle): number {
  // A trading day lasts 23–25 h, so 36 h after its open always falls in the next one.
  if (c.timeframe === '1d') return storeBucketOpenMs(c.openTimeMs + 36 * 3_600_000, '1d');
  return c.openTimeMs + TIMEFRAME_MS[c.timeframe];
}

/**
 * Store candles that closed after `afterMs`, in 5m, 15m, 1h, 1d order. On a normal tick that is exactly what
 * the store just closed; after a replay or repair it also covers the boundary the replay stopped at.
 */
function closedSince(store: MarketStore, afterMs: number): Candle[] {
  const out: Candle[] = [];
  for (const tf of STORE_TIMEFRAMES) {
    const list = store.candles(tf);
    let i = list.length;
    while (i > 0 && closeMs(list[i - 1]) > afterMs) i--;
    out.push(...list.slice(i));
  }
  return out;
}

/** Closed 1h candles (oldest first) grouped into closed UTC 4h candles, as the adapter builds 4h. */
export function fourHour(h1: readonly Candle[], nowMs: number): Candle[] {
  const out: Candle[] = [];
  for (const c of h1) {
    const open = bucketOpenMs(c.openTimeMs, '4h');
    if (open + TIMEFRAME_MS['4h'] > nowMs) break; // still forming: the ticks build it
    const last = out.at(-1);
    if (last && last.openTimeMs === open) {
      last.high = Math.max(last.high, c.high);
      last.low = Math.min(last.low, c.low);
      last.close = c.close;
    } else {
      out.push({ ...c, timeframe: '4h', openTimeMs: open, isClosed: true });
    }
  }
  return out;
}

function newBuffer(rule: RuleRow): CandleManager {
  // The window is bbPeriod − 1 closed candles plus the live price (handoff §3.1).
  return new CandleManager(rule.symbol, rule.timeframe, rule.bbPeriod - 1);
}

export function normalizeSymbol(raw: string): string {
  const symbol = String(raw ?? '').trim().toUpperCase();
  if (!SYMBOL_PATTERN.test(symbol)) {
    throw badRequest('symbol must be 1–20 chars: A–Z, 0–9, and . _ / -');
  }
  return symbol;
}

export function assertValidSettings(s: { reversionPct?: number; bbPeriod?: number; bbStdDev?: number }): void {
  if (s.reversionPct !== undefined && !isValidReversionPct(s.reversionPct)) {
    throw badRequest('reversionPct must be between 0.10 and 1.00');
  }
  if (s.bbPeriod !== undefined && !isValidBbPeriod(s.bbPeriod)) {
    throw badRequest(`bbPeriod must be a whole number from ${MIN_BB_PERIOD} to ${MAX_BB_PERIOD}`);
  }
  if (s.bbStdDev !== undefined && !isValidBbStdDev(s.bbStdDev)) {
    throw badRequest(`bbStdDev must be between ${MIN_BB_STD_DEV} and ${MAX_BB_STD_DEV}`);
  }
}
