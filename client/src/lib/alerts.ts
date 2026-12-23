import { fmtClock, fmtPct, fmtPrice, fmtR } from './format';
import { stageWord } from './strategy';
import type { AlertView, SignalDto } from './types';

export interface ToastData {
  id: string;
  title: string;
  body: string;
  tone: 'bull' | 'bear' | 'touch';
}

/** Alerts not seen before. Used so a pop-up appears only for alerts that arrive while the page is open. */
export function findNewAlerts<T extends { id: string }>(seen: ReadonlySet<string>, alerts: readonly T[]): T[] {
  return alerts.filter((a) => !seen.has(a.id));
}

export function toToast(a: AlertView): ToastData {
  if (a.direction === 'LOWER_TOUCH' || a.direction === 'UPPER_TOUCH') {
    const band = a.direction === 'LOWER_TOUCH' ? 'Lower' : 'Upper';
    return { id: a.id, title: `● ${band} band touched · ${a.symbol} ${a.timeframe}`, body: `@ ${fmtPrice(a.triggerPrice)}`, tone: 'touch' };
  }
  const bull = a.direction === 'BULL_REVERSION';
  const retraced =
    a.retracedPct === null
      ? ''
      : a.retracedPct >= 1
        ? ' · through the median'
        : ` · ${fmtPct(a.retracedPct)} back to the median`;
  return {
    id: a.id,
    title: `${bull ? '▲ Bullish' : '▼ Bearish'} reversion · ${a.symbol} ${a.timeframe}`,
    body: `@ ${fmtPrice(a.triggerPrice)}${retraced}`,
    tone: bull ? 'bull' : 'bear',
  };
}

/** Toast for a strategy signal, worded like its push: a trade idea, never an open position. */
export function signalToast(s: SignalDto, label: string): ToastData {
  return {
    id: `signal:${s.id}`,
    title: `${stageWord(s.stage, s.strategy)} · ${label} · ${s.symbol}`,
    body: signalText(s),
    tone: s.side === 'LONG' ? 'bull' : 'bear',
  };
}

/** One line per signal: levels and expiry while the idea is open, the reason (and result in R) once it ended. */
export function signalText(s: SignalDto): string {
  const long = s.side === 'LONG';
  const levels = `Stop ${fmtPrice(s.stop)} · ${s.target === null ? 'No fixed target' : `Target ${fmtPrice(s.target)}`}`;
  const tail = `Valid until ${fmtClock(s.expiresAtMs)}${s.trendLabel ? ` · ${s.trendLabel}` : ''}`;
  switch (s.stage) {
    case 'READY':
      return `${long ? 'Buy above' : 'Sell below'} ${fmtPrice(s.entry)} · ${levels} · ${tail}`;
    case 'TRIGGERED':
      return `${long ? 'Buy' : 'Sell'} near ${fmtPrice(s.entry)}, not beyond ${fmtPrice(s.maxChase)} · ${levels} · ${tail}`;
    case 'EXIT':
      return `${s.reason} · Result ${fmtR(s.outcomeR)}`;
    case 'CANCELLED':
      return s.reason;
  }
}
