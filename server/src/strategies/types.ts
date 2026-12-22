/**
 * Shared strategy contract. Every strategy is a pure function of its arguments: no clock, no database,
 * no network. The live service and the backtest call the same code.
 */
import type { Candle, Timeframe } from '../types/market.js';

export type StrategyId =
  | 'bollinger_reversion'
  | 'asian_breakout'
  | 'orb'
  | 'donchian'
  | 'judas'
  | 'pd_sweep'
  | 'turtle_soup';

export type Side = 'LONG' | 'SHORT';
export type Stage = 'READY' | 'TRIGGERED' | 'CANCELLED' | 'EXIT';
export type ExitReason = 'stop' | 'target' | 'trail' | 'time';

/** Timeframes the market store keeps. `1d` is store-only (17:00 New York boundary), never a Bollinger monitor. */
export type StoreTimeframe = '5m' | '15m' | '1h' | '1d';

export interface Signal {
  setupKey: string; // e.g. '2026-12-22:LONG'; stable across restarts
  stage: Stage;
  side: Side;
  entry: number;
  stop: number;
  target: number | null; // null = trailing or time exit
  maxChase: number; // do not enter beyond this price
  /** READY: when the setup cancels. TRIGGERED: the idea's time exit, or atMs + 5 min if it has none. CANCELLED/EXIT: atMs. */
  expiresAtMs: number;
  /** When the rule was met (ctx.nowMs). The service marks a signal missed when this is > 2 min behind the wall clock. */
  atMs: number;
  reason: string; // plain sentence shown in the push
  /** EXIT only. */
  exitReason?: ExitReason;
  exitPrice?: number;
  outcomeR?: number;
}

export interface StrategyContext {
  nowMs: number; // from the tick or candle, never Date.now()
  price: number; // latest tick price
  /**
   * Set only when a candle has just closed. The caller makes one step per closed candle (5m, 15m, 1h, 1d order),
   * then one step with `closed = null` for the tick itself. Tick rules run when `closed === null`;
   * close rules run when `closed` is set and has the timeframe the rule needs.
   */
  closed: Candle | null;
  /** The monitor's timeframe (Donchian uses it; session strategies run on 5m). */
  timeframe: Timeframe;
  candles(tf: StoreTimeframe): readonly Candle[]; // closed only, oldest first
}

export interface Strategy<P = unknown, S = unknown> {
  id: StrategyId;
  label: string; // e.g. 'Asian Breakout'
  experimental: boolean;
  /** Monitor timeframes offered for this strategy; the first is the default. */
  timeframes: readonly Timeframe[];
  defaults: P;
  parseParams(raw: unknown): P; // throws on bad input; missing keys take defaults
  init(): S; // state must be JSON-safe
  step(ctx: StrategyContext, params: P, state: S): { state: S; signals: Signal[] };
}
