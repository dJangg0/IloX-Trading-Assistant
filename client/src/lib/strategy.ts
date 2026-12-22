import type { SignalDto, Stage, StrategyId, StrategyMeta } from './types';

/** Limits for the per-monitor strategy settings. Mirrors the server, which validates them again. */
export const BB_PERIOD = { min: 5, max: 100, default: 20 } as const;
export const BB_STD_DEV = { min: 0.5, max: 4, step: 0.1, default: 2 } as const;
export const REVERSION_PCT = { min: 10, max: 100, default: 85 } as const;

export function validPeriod(n: number): boolean {
  return Number.isInteger(n) && n >= BB_PERIOD.min && n <= BB_PERIOD.max;
}

export function validStdDev(n: number): boolean {
  return Number.isFinite(n) && n >= BB_STD_DEV.min && n <= BB_STD_DEV.max;
}

export const BOLLINGER: StrategyId = 'bollinger_reversion';
export const LONDON = 'Europe/London';
export const NEW_YORK = 'America/New_York';
export const TOKYO = 'Asia/Tokyo';

const STAGE_WORD: Record<Stage, string> = { READY: 'Ready', TRIGGERED: 'Triggered', CANCELLED: 'Cancelled', EXIT: 'Exit' };

/** Stage word as in push titles; a Previous-Day Sweep trigger reads "Level swept". */
export function stageWord(stage: Stage, strategy: StrategyId): string {
  return stage === 'TRIGGERED' && strategy === 'pd_sweep' ? 'Level swept' : STAGE_WORD[stage];
}

/** Display name; experimental strategies say so. Falls back to the id until /api/strategies has loaded. */
export function strategyLabel(id: StrategyId, strategies: readonly StrategyMeta[]): string {
  if (id === BOLLINGER) return 'Bollinger Reversion';
  const meta = strategies.find((s) => s.id === id);
  return meta ? `${meta.experimental ? 'Experimental ' : ''}${meta.label}` : id;
}

/** Setups still in play: the newest signal per setup when it is TRIGGERED or an unexpired READY. Input is newest first. */
export function activeSignals(signals: readonly SignalDto[], nowMs: number): SignalDto[] {
  const seen = new Set<string>();
  const out: SignalDto[] = [];
  for (const s of signals) {
    const key = `${s.ruleId}|${s.setupKey}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (s.stage === 'TRIGGERED' || (s.stage === 'READY' && s.expiresAtMs > nowMs)) out.push(s);
  }
  return out;
}

// Building an Intl.DateTimeFormat is slow and the chart calls zonedTimeMs ~1,600 times per poll, so reuse one per zone.
const zoneFormats = new Map<string, Intl.DateTimeFormat>();

/** UTC ms of a wall-clock time ("HH:MM") in a home zone, on that zone's calendar day containing `dayMs`. */
export function zonedTimeMs(hhmm: string, zone: string, dayMs: number): number {
  let fmt = zoneFormats.get(zone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
    });
    zoneFormats.set(zone, fmt);
  }
  const wallOf = (ms: number) => {
    const p = Object.fromEntries(fmt.formatToParts(ms).map((x) => [x.type, Number(x.value)]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  };
  const day = new Date(wallOf(dayMs));
  const [h, m] = hhmm.split(':').map(Number);
  const wall = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), h, m);
  // Subtract the zone's offset; a second pass settles it when the first guess lands across a clock change.
  let ms = wall;
  for (let i = 0; i < 2; i++) ms = wall - (wallOf(ms) - ms);
  return ms;
}
