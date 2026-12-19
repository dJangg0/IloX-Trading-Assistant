import webpush from 'web-push';
import type { Repo, SubscriptionRow } from './db.js';
import type { Direction } from './bollingerEngine.js';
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
}

export interface DispatchResult {
  sent: number;
  failed: number;
  pruned: number;
  /** Deduplicated short failure reasons (status + start of the push service's response). */
  errors: string[];
}

/** Handoff §7.5: TTL expires stale trading alerts after 5 minutes; Urgency high for non-silent delivery. */
export const PUSH_OPTIONS = { TTL: 300, headers: { Urgency: 'high' } } as const;

/** Only a VAPID key mismatch means the subscription is dead; a bad subject (BadJwtToken) is a server config issue. */
const KEY_MISMATCH = /VapidPkHashMismatch|do not correspond|UnauthorizedRegistration/i;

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
    if (subs.length === 0) return { sent: 0, failed: 0, pruned: 0, errors: [] };

    const body = JSON.stringify(payload);
    const errors = new Set<string>();
    const results = await Promise.allSettled(subs.map((s) => this.sendOne(s, body, errors)));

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
        errors.add(`crashed: ${String(r.reason).slice(0, 200)}`);
        this.log.error('push dispatch crashed', r.reason);
      }
    }

    if (pruned > 0) this.log.info(`pruned ${pruned} expired push subscription(s)`);
    return { sent, failed, pruned, errors: [...errors] };
  }

  private async sendOne(sub: SubscriptionRow, body: string, errors: Set<string>, retried = false): Promise<'sent' | 'pruned' | 'failed'> {
    try {
      await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        body,
        PUSH_OPTIONS,
      );
      return 'sent';
    } catch (err) {
      const { statusCode: status, body: resBody } = err as { statusCode?: number; body?: unknown };
      const text = typeof resBody === 'string' ? resBody : '';
      if (status === 404 || status === 410 || ((status === 401 || status === 403) && KEY_MISMATCH.test(text))) {
        this.repo.deleteSubscriptionById(sub.id);
        return 'pruned';
      }
      // Rate limits, push-service 5xx and network errors are transient: retry once (TTL still drops stale alerts).
      if (!retried && (status === undefined || status === 429 || status >= 500)) {
        await new Promise((r) => setTimeout(r, this.retryDelayMs));
        return this.sendOne(sub, body, errors, true);
      }
      const reason = `${status ?? 'network'}: ${text.slice(0, 200) || (err as Error).message?.slice(0, 200) || 'no body'}`;
      errors.add(reason);
      this.log.warn(`push to subscription ${sub.id} failed (${reason})`);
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
  return {
    type: 'alert',
    title: `${bullish ? '🟢 Bullish' : '🔴 Bearish'} reversion · ${input.symbol} ${input.timeframe}`,
    body: `Price ${input.triggerPrice} retraced ${pct}% back toward the middle band.`,
    symbol: input.symbol,
    timeframe: input.timeframe,
    direction: input.direction,
    triggerPrice: input.triggerPrice,
    reversionPct: input.reversionPct,
    timestamp: input.timestamp,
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
