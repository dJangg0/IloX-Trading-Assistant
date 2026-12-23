import type { SessionName } from './sessions';
import { BOLLINGER, activeSignals } from './strategy';
import { STRATEGY_INFO } from './strategyInfo';
import type { MonitorView, SignalDto, StrategyId, StrategyMeta, Timeframe } from './types';

/** What a strategy's own screen draws over the shared candle feed. */
export type Overlay =
  | { kind: 'bands' }
  | { kind: 'sessions'; names: readonly SessionName[] }
  | { kind: 'donchian' }
  | { kind: 'priorDays'; days: number; label: string };

export interface Screen {
  id: StrategyId;
  /** Short tab label. */
  tab: string;
  /** One line under the title: what this screen watches. */
  tagline: string;
  overlay: Overlay;
}

/** Tab order and per-strategy chart. Labels, timeframes and the experimental flag come from /api/strategies. */
export const SCREENS: readonly Screen[] = [
  { id: BOLLINGER, tab: 'Bollinger', tagline: 'Band touch, then a recovery toward the middle', overlay: { kind: 'bands' } },
  {
    id: 'asian_breakout',
    tab: 'Asian Breakout',
    tagline: 'Break of the 00:00–08:00 London range',
    overlay: { kind: 'sessions', names: ['Asian range'] },
  },
  {
    id: 'orb',
    tab: 'Opening Range',
    tagline: 'Break of the Tokyo, London and New York opening ranges',
    overlay: { kind: 'sessions', names: ['Tokyo open', 'London open', 'New York open'] },
  },
  { id: 'donchian', tab: 'Donchian', tagline: 'Close beyond the 20-candle channel', overlay: { kind: 'donchian' } },
  {
    id: 'judas',
    tab: 'Judas Swing',
    tagline: 'False break of the 20:00–00:00 New York range',
    overlay: { kind: 'sessions', names: ['Judas range'] },
  },
  {
    id: 'pd_sweep',
    tab: 'PD Sweep',
    tagline: "Sweep and reclaim of yesterday's high or low",
    overlay: { kind: 'priorDays', days: 1, label: 'Previous day' },
  },
  {
    id: 'turtle_soup',
    tab: 'Turtle Soup',
    tagline: 'Failed break of the 20-day high or low',
    overlay: { kind: 'priorDays', days: 20, label: '20-day' },
  },
];

/** Screens to offer: Bollinger always, rule strategies once the server has listed them. */
export function availableScreens(strategies: readonly StrategyMeta[]): Screen[] {
  return SCREENS.filter((s) => s.id === BOLLINGER || strategies.some((m) => m.id === s.id));
}

export function screenFor(id: StrategyId): Screen {
  return SCREENS.find((s) => s.id === id) ?? SCREENS[0];
}

/**
 * Candles a strategy's rules run on: its own timeframes (STRATEGY_INFO), narrowed to what the server accepts once
 * /api/strategies has loaded. Bollinger runs on any. The chart itself can show every timeframe.
 */
export function signalTimeframes(id: StrategyId, strategies: readonly StrategyMeta[]): readonly Timeframe[] {
  const own = STRATEGY_INFO[id].signalTimeframes;
  const meta = strategies.find((s) => s.id === id);
  if (!meta) return own;
  const both = own.filter((tf) => meta.timeframes.includes(tf));
  // The server decides what a monitor may use, so it wins if the two ever disagree.
  return both.length > 0 ? both : meta.timeframes;
}

export type StatusTone = 'buy' | 'sell' | 'ready' | 'forming' | 'idle';

/** Picker / header pill: an idea in play beats an armed Bollinger monitor beats the monitor count. */
export function strategyStatus(
  signals: readonly SignalDto[],
  monitors: readonly MonitorView[],
  nowMs: number,
): { label: string; tone: StatusTone } {
  const active = activeSignals(signals, nowMs);
  const triggered = active.find((s) => s.stage === 'TRIGGERED');
  if (triggered) return triggered.side === 'LONG' ? { label: 'Triggered buy', tone: 'buy' } : { label: 'Triggered sell', tone: 'sell' };
  if (active.length > 0) return { label: 'Ready', tone: 'ready' };
  if (monitors.some((m) => m.fsmState !== 'NEUTRAL')) return { label: 'Armed', tone: 'forming' };
  if (monitors.length > 0) return { label: `${monitors.length} monitor${monitors.length > 1 ? 's' : ''}`, tone: 'idle' };
  return { label: 'Idle', tone: 'idle' };
}

/** Strategy from the URL (?strategy=orb), so a screen can be bookmarked or shared. */
export function initialScreen(): StrategyId {
  const id = new URLSearchParams(window.location.search).get('strategy');
  return SCREENS.find((s) => s.id === id)?.id ?? BOLLINGER;
}
