import webpush from 'web-push';
import type { Repo, SubscriptionRow } from './db.js';
import type { Direction } from './bollingerEngine.js';
import type { Side, Signal, Stage, Strategy, StrategyId } from './strategies/types.js';
import { trendLabel } from './strategies/trendTag.js';
import type { Timeframe } from './types/market.js';

export interface VapidConfig {
  subject: string;
  publicKey: string;
  privateKey: string;
}

export interface PushPayload {
  type: 'alert' | 'test';
  title: string;
  body: string;
  symbol: string;
  timeframe: Timeframe | 'TEST';
  direction?: Direction;
  triggerPrice?: number;
  reversionPct?: number;
  timestamp: number;
  /** Strategy signals only. The service worker appends "Valid until HH:MM" (device time) for READY/TRIGGERED. */
  signal?: { stage: Stage; strategy: StrategyId; side: Side; expiresAtMs: number };
}

export interface DispatchResult {
  sent: number;
  failed: number;
  pruned: number;
}

/** Handoff §7.5: TTL expires stale trading alerts after 5 minutes; Urgency high for non-silent delivery. */
export const PUSH_OPTIONS = { TTL: 300, headers: { Urgency: 'high' } } as const;

const READY_MAX_TTL_S = 4 * 3600;

/** Per-stage lifetime: READY until it expires (≤ 4 h), TRIGGERED 5 min, CANCELLED/EXIT 1 h. Bollinger keeps 300 s. */
export function pushOptions(payload: PushPayload): { TTL: number; headers: { Urgency: 'high' } } {
  const sig = payload.signal;
  if (!sig) return PUSH_OPTIONS;
  const ttl =
    sig.stage === 'READY'
      ? Math.max(0, Math.min(Math.floor((sig.expiresAtMs - payload.timestamp) / 1000), READY_MAX_TTL_S))
      : sig.stage === 'TRIGGERED'
        ? 300
        : 3600;
  return { ...PUSH_OPTIONS, TTL: ttl };
}

export class PushService {
  constructor(
    private readonly repo: Repo,
    vapid: VapidConfig,
    private readonly log: Pick<Console, 'warn' | 'error' | 'info'> = console,
    private readonly retryDelayMs = 3_000,
  ) {
    webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
  }

  activeSubscriptions(): number {
    return this.repo.countSubscriptions();
  }

  /** Fans out to the devices registered by `userId` only. Never throws; failures are counted and logged. */
  async dispatch(userId: string, payload: PushPayload): Promise<DispatchResult> {
    const subs = this.repo.listSubscriptionsFor(userId);
    if (subs.length === 0) return { sent: 0, failed: 0, pruned: 0 };

    const body = JSON.stringify(payload);
    const options = pushOptions(payload);
    const results = await Promise.allSettled(subs.map((s) => this.sendOne(s, body, options)));

    let sent = 0;
    let failed = 0;
    let pruned = 0;
    for (const r of results) {
      if (r.status === 'fulfilled') {
        if (r.value === 'sent') sent++;
        else if (r.value === 'pruned') pruned++;
        else failed++;
      } else {
        failed++;
        this.log.error('push dispatch crashed', r.reason);
      }
    }

    if (pruned > 0) this.log.info(`pruned ${pruned} expired push subscription(s)`);
    return { sent, failed, pruned };
  }

  private async sendOne(
    sub: SubscriptionRow,
    body: string,
    options: ReturnType<typeof pushOptions>,
    retried = false,
  ): Promise<'sent' | 'pruned' | 'failed'> {
    try {
      await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        body,
        options,
      );
      return 'sent';
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) {
        this.repo.deleteSubscriptionById(sub.id);
        return 'pruned';
      }
      // Rate limits, push-service 5xx and network errors are transient: retry once (TTL still drops stale alerts).
      if (!retried && (status === undefined || status === 429 || status >= 500)) {
        await new Promise((r) => setTimeout(r, this.retryDelayMs));
        return this.sendOne(sub, body, options, true);
      }
      this.log.warn(`push to subscription ${sub.id} failed (status ${status ?? 'n/a'})`);
      return 'failed';
    }
  }
}

export function buildAlertPayload(input: {
  symbol: string;
  timeframe: Timeframe;
  direction: Direction;
  triggerPrice: number;
  reversionPct: number;
  timestamp: number;
}): PushPayload {
  const bullish = input.direction === 'BULL_REVERSION';
  const pct = Math.round(input.reversionPct * 100);
  const touch = input.direction === 'LOWER_TOUCH' ? 'lower' : input.direction === 'UPPER_TOUCH' ? 'upper' : null;
  return {
    type: 'alert',
    title: touch
      ? `${touch === 'lower' ? '🟡 Lower' : '🟡 Upper'} band touched · ${input.symbol} ${input.timeframe}`
      : `${bullish ? '🟢 Bullish' : '🔴 Bearish'} reversion · ${input.symbol} ${input.timeframe}`,
    body: touch
      ? `Price ${input.triggerPrice} reached the ${touch} band. A reversion alert follows if it snaps back ${pct}%.`
      : `Price ${input.triggerPrice} retraced ${pct}% back toward the middle band.`,
    symbol: input.symbol,
    timeframe: input.timeframe,
    direction: input.direction,
    triggerPrice: input.triggerPrice,
    reversionPct: input.reversionPct,
    timestamp: input.timestamp,
  };
}

const STAGE_WORD: Record<Stage, string> = { READY: 'Ready', TRIGGERED: 'Triggered', CANCELLED: 'Cancelled', EXIT: 'Exit' };
const px = (n: number) => n.toFixed(2);

/**
 * One push for the signals one rule emitted in one step with the same stage (two READYs are combined).
 * The body has no wall-clock times: the service worker adds "Valid until" in the device's own zone.
 */
export function buildSignalPayload(input: {
  strategy: Pick<Strategy, 'id' | 'label' | 'experimental'>;
  symbol: string;
  timeframe: Timeframe;
  signals: readonly Signal[];
  trendScore: number | null;
  timestamp: number;
}): PushPayload {
  const { strategy, signals } = input;
  const first = signals[0];
  const word = strategy.id === 'pd_sweep' && first.stage === 'TRIGGERED' ? 'Level swept' : STAGE_WORD[first.stage];
  const label = `${strategy.experimental ? 'Experimental ' : ''}${strategy.label}`;

  const lines: string[] = [];
  for (const s of signals) {
    const long = s.side === 'LONG';
    const target = s.target === null ? '' : ` · Target ${px(s.target)}`;
    if (s.stage === 'READY') lines.push(`${long ? 'Buy above' : 'Sell below'} ${px(s.entry)} · Stop ${px(s.stop)}${target}`);
    else if (s.stage === 'TRIGGERED')
      lines.push(`${long ? 'Long' : 'Short'} ${px(s.entry)} · Stop ${px(s.stop)}${target} · Skip ${long ? 'above' : 'below'} ${px(s.maxChase)}`);
  }
  lines.push(...new Set(signals.map((s) => s.reason)));

  // A READY pair is tagged for the side the trend favours.
  const tagSide: Side = signals.length > 1 ? ((input.trendScore ?? 0) < 0 ? 'SHORT' : 'LONG') : first.side;
  const tag = trendLabel(tagSide, input.trendScore);
  const tail = tag === null ? '' : tag === 'Mixed trend' ? `${tag} · ` : `${tag} (${tagSide.toLowerCase()}) · `;
  lines.push(`${tail}Check your broker's price`);

  return {
    type: 'alert',
    title: `${word} · ${label} · ${input.symbol}`,
    body: lines.join('\n'),
    symbol: input.symbol,
    timeframe: input.timeframe,
    timestamp: input.timestamp,
    signal: {
      stage: first.stage,
      strategy: strategy.id,
      side: first.side,
      expiresAtMs: Math.min(...signals.map((s) => s.expiresAtMs)),
    },
  };
}

export function buildTestPayload(timestamp: number): PushPayload {
  return {
    type: 'test',
    title: 'BandAlert test',
    body: 'Push delivery is working.',
    symbol: 'TEST',
    timeframe: 'TEST',
    timestamp,
  };
}
