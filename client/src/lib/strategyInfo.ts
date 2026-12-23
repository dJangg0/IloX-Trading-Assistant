import type { ChartColor } from './chartColors';
import { TIMEFRAMES, type StrategyId, type Timeframe } from './types';

/**
 * Plain-language facts about each strategy, used by the picker, the setup tracker and the guide.
 * `steps` are the phases a setup goes through; the setup tracker lights them up in this order, so keep them in sync
 * with client/src/lib/formation.ts. Facts must match server/src/strategies/*.ts and server/src/bollingerEngine.ts.
 * R means the distance from entry to stop; the guide explains it once.
 */
export interface StrategyInfo {
  id: StrategyId;
  name: string;
  tab: string;
  /** One sentence for the picker card. */
  oneLiner: string;
  style: 'Breakout' | 'Reversal' | 'Mean reversion' | 'Trend';
  /** Candles the rules read; the chart can be viewed on any timeframe. */
  signalTimeframes: readonly Timeframe[];
  /** When it looks for setups, in market time, e.g. "London 08:00–08:30". */
  when: string;
  experimental: boolean;
  steps: readonly { title: string; detail: string }[];
  /** What each drawing on the chart means. */
  chartKey: readonly { color: ChartColor; label: string }[];
  rules: { entry: string; stop: string; target: string; cancel: string };
}

const RANGE_KEY = [
  { color: 'building', label: 'Range building' },
  { color: 'locked', label: 'Range locked: high and low' },
  { color: 'entry', label: 'Entry level' },
  { color: 'stop', label: 'Stop' },
  { color: 'target', label: 'Target' },
] as const;

export const STRATEGY_INFO: Record<StrategyId, StrategyInfo> = {
  bollinger_reversion: {
    id: 'bollinger_reversion',
    name: 'Bollinger Reversion',
    tab: 'Bollinger',
    oneLiner: 'Price stretches to a band, then an alert fires as it snaps back toward the middle.',
    style: 'Mean reversion',
    signalTimeframes: ['1m', '5m', '15m', '1h', '4h'],
    when: "Any time, on your monitor's timeframe",
    experimental: false,
    steps: [
      { title: 'Watching the bands', detail: 'Price is between the bands. Nothing to do yet.' },
      { title: 'Armed: band touched', detail: 'Price touched or broke a band. A "band touched" alert fires every time it does; it is stretched, so no trade idea yet.' },
      { title: 'Recovering', detail: 'Price turns back toward the middle line.' },
      { title: 'Alert', detail: 'Price came back your reversion % of the way to the middle. The alert fires.' },
    ],
    chartKey: [
      { color: 'band', label: 'Upper and lower band' },
      { color: 'mid', label: 'Middle (average)' },
      { color: 'entry', label: 'Alert level' },
    ],
    rules: {
      entry:
        'When the alert fires. Lower band touched: an up idea. Upper band touched: a down idea. A jump straight through the opposite band fires at once.',
      stop: 'Not set by ILOX. Pick your own before you enter.',
      target: 'Not set by ILOX. The snap-back aims at the middle line.',
      cancel:
        'No cancel alert. Pausing the monitor, or changing its period or width, starts it again from Watching. In a flat market it stays quiet.',
    },
  },
  asian_breakout: {
    id: 'asian_breakout',
    name: 'Asian Range Breakout',
    tab: 'Asian Breakout',
    oneLiner: 'Marks the quiet Asian-hours range on gold, then trades the first clean break of it.',
    style: 'Breakout',
    signalTimeframes: ['5m'],
    when: 'Range 00:00–08:00 London, trades until 12:00 London',
    experimental: false,
    steps: [
      { title: 'Range building', detail: 'Recording the high and low from 00:00 to 08:00 London.' },
      { title: 'Range locked', detail: 'At 08:00 London: a buy level above the high, a sell level below the low. Alert: Ready.' },
      { title: 'Breakout', detail: 'Price reaches one level: that side is the trade. The other side is cancelled.' },
      { title: 'Trade running', detail: 'At +1.5R the stop moves to entry. Target 2.5R.' },
    ],
    chartKey: RANGE_KEY,
    rules: {
      entry:
        'Buy at the range high plus a small buffer, or sell at the range low minus it. The buffer is 0.1 × ATR (average 5m candle size). The first level reached wins.',
      stop: 'The other side of the range, never more than 0.6% from entry. At +1.5R it moves to entry, so the trade can no longer lose.',
      target: '2.5R.',
      cancel:
        'Day skipped if the range is under 0.30% or over 1.60% of price, on weekends, or when data is patchy. No break by 12:00 London cancels both sides. An open trade ends at 16:00 New York.',
    },
  },
  orb: {
    id: 'orb',
    name: 'Opening Range Breakout',
    tab: 'Opening Range',
    oneLiner: 'Marks the first minutes of the Tokyo, London and New York opens on gold and trades the break.',
    style: 'Breakout',
    signalTimeframes: ['5m'],
    when: 'Tokyo 09:00–09:30, London 08:00–08:30, New York 08:45–09:05 (each in its own city time)',
    experimental: false,
    steps: [
      { title: 'Opening range building', detail: "Recording the high and low of the session's first minutes." },
      { title: 'Range locked', detail: 'Tokyo and London: buy above the high, sell below the low. New York: one side only. Alert: Ready.' },
      { title: 'Breakout', detail: 'Price reaches a level: that side is the trade.' },
      { title: 'Trade running', detail: 'Stop at the other side of the range. Target 2R (New York: no target).' },
    ],
    chartKey: RANGE_KEY,
    rules: {
      entry:
        "Tokyo and London: range high plus a small buffer (0.1 × ATR, average 5m candle size) to buy, range low minus it to sell. New York: one side only, at the range edge. Buy if the 08:45 price is above yesterday's close, else sell.",
      stop: 'The opposite side of the range.',
      target: 'Tokyo and London: 2R. New York: none; the trade ends at 17:00 New York.',
      cancel:
        "Skipped if the range is under $1.50 (5 × trading costs). New York also needs the 08:45 price $0.90 or more from yesterday's close. No break by 13:00 Tokyo or 12:00 London cancels. New York cancels if price breaks the far edge first. Open trades end at 08:00 London (Tokyo), 16:00 New York (London) and 17:00 New York (New York).",
    },
  },
  donchian: {
    id: 'donchian',
    name: 'Donchian Breakout',
    tab: 'Donchian',
    oneLiner: 'Rides trends: buys a close above the 20-candle high, sells a close below the 20-candle low.',
    style: 'Trend',
    signalTimeframes: ['15m', '1h'],
    when: 'Any time, on 15m or 1h candles',
    experimental: false,
    steps: [
      { title: 'Channel set', detail: 'The highest high and lowest low of the last 20 candles.' },
      { title: 'Near the edge', detail: 'Price is close to the channel high or low. No alert yet.' },
      { title: 'Breakout close', detail: 'A candle closes beyond the channel. Alert: Triggered, entry at that close.' },
      { title: 'Trend riding', detail: 'The stop follows the 10-candle low (high for sells). No target.' },
    ],
    chartKey: [
      { color: 'locked', label: '20-candle high and low' },
      { color: 'stop', label: 'Trailing stop (10-candle)' },
      { color: 'entry', label: 'Entry' },
    ],
    rules: {
      entry:
        'A candle closes above the highest high of the 20 candles before it (buy) or below their lowest low (sell). Entry is that close. There is no Ready alert: the channel moves every candle.',
      stop: 'The lowest low of the last 10 candles (highest high for a sell). After each candle it can only move in your favour.',
      target: 'None. The trailing stop takes you out.',
      cancel: 'Nothing to cancel. The trade ends when price touches the trailing stop. No new idea on the same side until it ends.',
    },
  },
  judas: {
    id: 'judas',
    name: 'Judas Swing',
    tab: 'Judas Swing',
    oneLiner: 'Waits for a fake break of the overnight gold range, then trades back the other way.',
    style: 'Reversal',
    signalTimeframes: ['5m'],
    when: 'Range 20:00–00:00 New York, sweep window 02:00–05:00 New York',
    experimental: true,
    steps: [
      { title: 'Overnight range', detail: 'High and low from 20:00 to 00:00 New York, plus the midnight price.' },
      { title: 'Waiting for the sweep', detail: 'From 02:00 New York, watching for a quick poke past the range.' },
      { title: 'Swept', detail: 'Price poked past the range by more than a small buffer: the trap may be set.' },
      { title: 'Reclaim: entry', detail: 'Within an hour, a 5m candle closes back inside the range. Alert: Triggered.' },
    ],
    chartKey: RANGE_KEY,
    rules: {
      entry:
        'The close of the first 5m candle back inside the range, within 1 hour of the poke. A buy must also be below the midnight price (a sell above it).',
      stop: 'Just past the furthest point of the poke, plus a small buffer (0.1 × ATR, average 5m candle size).',
      target: 'The other side of the overnight range. The idea is skipped if that is closer than 1.5R.',
      cancel:
        'No Ready or Cancelled alerts. The day is off if both sides get poked, or if nothing triggers by 05:00 New York. An open trade ends at 16:00 New York.',
    },
  },
  pd_sweep: {
    id: 'pd_sweep',
    name: 'Previous-Day Sweep',
    tab: 'PD Sweep',
    oneLiner: "Waits for price to poke through yesterday's gold high or low and fail, then trades the reversal.",
    style: 'Reversal',
    signalTimeframes: ['5m'],
    when: 'All day except 17:00–18:15 New York',
    experimental: true,
    steps: [
      { title: "Yesterday's levels", detail: "Yesterday's high and low. Days end at 17:00 New York." },
      { title: 'Waiting for the sweep', detail: 'Price trades between the levels. Watching for a poke through one.' },
      { title: 'Swept', detail: 'Price traded through a level. Only the first touch each day counts.' },
      { title: 'Reclaim: entry', detail: 'Two 5m candles in a row close back inside. Alert: Level swept.' },
    ],
    chartKey: [
      { color: 'locked', label: "Yesterday's high and low" },
      { color: 'entry', label: 'Entry' },
      { color: 'stop', label: 'Stop' },
      { color: 'target', label: 'Target (2R)' },
    ],
    rules: {
      entry: 'The close of the second 5m candle back inside. The way back must start within 5 candles of the poke.',
      stop: 'Just past the furthest point of the poke, plus 0.1 × ATR (average 5m candle size).',
      target: '2R.',
      cancel:
        'No Cancelled alert. The setup is dropped after two closes in a row beyond the level, or if price runs one ATR past it. An open trade ends at 17:00 New York.',
    },
  },
  turtle_soup: {
    id: 'turtle_soup',
    name: 'Turtle Soup',
    tab: 'Turtle Soup',
    oneLiner: 'Trades against a failed break of the 20-day high or low on gold.',
    style: 'Reversal',
    signalTimeframes: ['5m'],
    when: 'Any time in the trading day (days end at 17:00 New York)',
    experimental: true,
    steps: [
      { title: '20-day levels', detail: 'The 20-day high and low, if set at least 4 days ago.' },
      { title: 'Break of the extreme', detail: 'Today trades past one of them. Alert: Ready, with an entry level just back inside.' },
      { title: 'Failed break: entry', detail: 'Price comes back through the entry level the same day. Alert: Triggered.' },
      { title: 'Trade running', detail: "The stop follows each day's low (high for sells). Ends after 6 trading days." },
    ],
    chartKey: [
      { color: 'locked', label: '20-day high and low' },
      { color: 'entry', label: 'Entry' },
      { color: 'stop', label: 'Stop' },
    ],
    rules: {
      entry:
        'Buy at the old 20-day low plus 0.02 × daily ATR (average daily range), once price comes back up through it the same day. Sells mirror this at the 20-day high.',
      stop: "Today's low minus $0.10 (high plus $0.10 for sells). On Ready it can still move with today's low. From the next day it follows each finished day's low.",
      target: 'None. The trailing stop or the 6-day limit ends it. The trigger day counts as day 1.',
      cancel: 'No trigger by 17:00 New York cancels it.',
    },
  },
};

/** Candles the rules read, e.g. "5m candles", "15m or 1h candles"; Bollinger runs on whatever the monitor uses. */
export function signalCandles(info: StrategyInfo): string {
  return info.signalTimeframes.length === TIMEFRAMES.length ? "your monitor's timeframe" : `${info.signalTimeframes.join(' or ')} candles`;
}
