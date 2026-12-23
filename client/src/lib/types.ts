export type Timeframe = '1m' | '5m' | '15m' | '1h' | '4h';
export const TIMEFRAMES: readonly Timeframe[] = ['1m', '5m', '15m', '1h', '4h'];

export type FsmState = 'NEUTRAL' | 'ARMED_LOWER' | 'ARMED_UPPER';
export type Direction = 'BULL_REVERSION' | 'BEAR_REVERSION' | 'LOWER_TOUCH' | 'UPPER_TOUCH';
export type FeedStatus = 'LIVE' | 'STALE';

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

/** A rule strategy from GET /api/strategies. Bollinger Reversion is not listed there. */
export interface StrategyMeta {
  id: StrategyId;
  label: string;
  experimental: boolean;
  timeframes: Timeframe[];
  defaults: Record<string, unknown>;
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
  trendLabel: string | null;
  outcomeR: number | null;
  exitReason: 'stop' | 'target' | 'trail' | 'time' | null;
  missed: boolean;
  reason: string;
  expiresAtMs: number;
  atMs: number;
  createdAt: string;
}

export interface MonitorView {
  id: string;
  symbol: string;
  timeframe: Timeframe;
  strategy: StrategyId;
  params: Record<string, unknown>;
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
  retracedPct: number | null;
  createdAt: string;
}

export interface DispatchResult {
  sent: number;
  failed: number;
  pruned: number;
}

export interface Health {
  status: 'ok';
  activeSubscriptions: number;
  uptimeSec: number;
}

export interface ChartCandle {
  time: number; // UTC seconds
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface ChartBand {
  time: number;
  upper: number;
  middle: number;
  lower: number;
}

export interface ChartAlert {
  id: string;
  time: number;
  direction: Direction;
  price: number;
}

export interface ChartResponse {
  symbol: string;
  timeframe: Timeframe;
  asOf: number;
  historyStale: boolean;
  /** No monitor on this symbol yet: live ticks only, past candles load once you add one. */
  liveOnly: boolean;
  candles: ChartCandle[];
  bands: ChartBand[];
  triggers: {
    monitorId: string;
    reversionPct: number;
    fsmState: FsmState;
    tBull: number | null;
    tBear: number | null;
  } | null;
  alerts: ChartAlert[];
  live: { price: number | null; feedStatus: FeedStatus };
}
