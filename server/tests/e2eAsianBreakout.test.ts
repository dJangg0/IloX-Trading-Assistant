/**
 * Phase 2 exit check with the real Asian Breakout: on a simulated London day, a phone receives READY, TRIGGERED
 * and EXIT once each, including across a server restart on the same database file.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import webpush from 'web-push';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDb, Repo } from '../src/db.js';
import { MonitorService } from '../src/monitorService.js';
import { PushService, type PushPayload } from '../src/pushService.js';
import { candleTicks } from '../src/strategies/driver.js';
import type { Candle, IMarketFeedAdapter } from '../src/types/market.js';
import { ALICE } from './helpers.js';

const quiet = { info() {}, warn() {}, error() {} };
const flush = () => new Promise((r) => setTimeout(r, 0));
const M5 = 300_000;
const at = (hhmm: string, day = 22) => Date.UTC(2026, 11, day, Number(hhmm.slice(0, 2)), Number(hhmm.slice(3))); // London = UTC in December

const candle = (openTimeMs: number, open: number, high: number, low: number, close: number): Candle => ({
  symbol: 'XAUUSD', timeframe: '5m', openTimeMs, open, high, low, close, isClosed: true,
});

/**
 * Tuesday 2026-12-22. Flat 2599–2601 bars (true range 2, so ATR14 = 2 and the buffer is 0.20) from Monday noon,
 * with one spike to 2612 and one dip to 2592 inside 00:00–08:00 London: range width 20 / 2600 = 0.77%.
 * Long: entry 2612.20, stop capped at 0.6% (2596.5268), R = 15.6732, 1.5R 2635.71, target 2.5R 2651.383.
 */
const day: Candle[] = [];
for (let t = at('12:00', 21); t < at('08:00'); t += M5) {
  day.push(candle(t, 2600, t === at('03:00') ? 2612 : 2601, t === at('05:00') ? 2592 : 2599, 2600));
}
day.push(
  candle(at('08:00'), 2600, 2614, 2599.5, 2613), // through the long entry at 08:02:30
  candle(at('08:05'), 2613, 2620, 2610, 2618), // outage from here …
  candle(at('08:10'), 2618, 2625, 2615, 2622),
  candle(at('08:15'), 2622, 2638, 2620, 2628), // … past 1.5R: stop to entry, during the restart replay
  candle(at('08:20'), 2628, 2655, 2626, 2650), // target at 08:22:30
);
const ticks = day.filter((c) => c.openTimeMs >= at('07:55')).flatMap((c) => candleTicks(c, M5));

describe('Asian Breakout end to end', () => {
  let dir: string;
  let send: ReturnType<typeof vi.spyOn>;
  const clock = { ms: 0 };
  // The vendor serves every 5m bar closed by now; other timeframes are empty.
  const adapter: IMarketFeedAdapter = {
    async fetchHistoricalCandles(_symbol, tf, limit) {
      return tf === '5m' ? day.filter((c) => c.openTimeMs + M5 <= clock.ms).slice(-limit) : [];
    },
    async subscribe() {},
    async updateSubscriptions() {},
    async disconnect() {},
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'e2e-asian-'));
    send = vi.spyOn(webpush, 'sendNotification').mockResolvedValue({ statusCode: 201, body: '', headers: {} });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  async function boot(nowMs: number) {
    clock.ms = nowMs;
    const repo = new Repo(openDb(join(dir, 'app.db')));
    const vapid = webpush.generateVAPIDKeys();
    const push = new PushService(repo, { subject: 'mailto:test@example.com', ...vapid }, quiet);
    const service = new MonitorService({ repo, adapter, push, log: quiet, now: () => clock.ms });
    await service.start();
    await flush();
    return { repo, service };
  }

  /** Feeds the scripted ticks in [fromMs, toMs], each processed 200 ms after it happened. */
  async function feed(service: MonitorService, fromMs: number, toMs: number) {
    for (const tick of ticks.filter((t) => t.timestampMs >= fromMs && t.timestampMs <= toMs)) {
      clock.ms = tick.timestampMs + 200;
      service.handleTick(tick);
      await flush();
    }
  }

  const phone = () => send.mock.calls.map((c) => JSON.parse(c[1] as string) as PushPayload);

  it('pushes READY, TRIGGERED and EXIT once each across a restart', async () => {
    const first = await boot(at('07:55'));
    first.repo.upsertSubscription({ id: 's1', userId: ALICE, endpoint: 'https://fcm.googleapis.com/fcm/send/alice', p256dh: 'p', auth: 'a', userAgent: null });
    const ruleId = first.service.createRule(ALICE, { symbol: 'XAUUSD', strategy: 'asian_breakout' }).id;
    await flush();
    expect(send).not.toHaveBeenCalled(); // history replay before 08:00 has nothing to say

    // 07:55 bar, then 08:00:00 closes it: range fixed, both sides READY in one push.
    await feed(first.service, at('07:55'), at('08:00'));
    expect(phone().map((p) => p.title)).toEqual(['Ready · Asian Breakout · XAUUSD']);
    expect(phone()[0].body).toContain('Buy above 2612.20 · Stop 2596.53 · Target 2651.38');
    expect(phone()[0].body).toContain('Sell below 2591.80');

    // Through the long entry: TRIGGERED, short side CANCELLED.
    await feed(first.service, at('08:00') + 1, at('08:02') + 30_000);
    expect(phone().map((p) => p.title).slice(1)).toEqual(['Triggered · Asian Breakout · XAUUSD', 'Cancelled · Asian Breakout · XAUUSD']);
    await first.service.stop();
    first.repo.db.close();

    // Restart after an 18-minute outage on the same file; the vendor now has bars up to 08:20.
    const pushedBefore = send.mock.calls.length;
    const second = await boot(at('08:20'));
    expect(send.mock.calls.length).toBe(pushedBefore); // the replay pushes nothing
    expect(second.service.listSignals(ALICE, ruleId, 50)).toHaveLength(4);
    const saved = JSON.parse(second.repo.getRule(ruleId)!.state!) as { lastMs: number; state: { idea: { stop: number; entry: number } } };
    expect(saved.lastMs).toBe(at('08:20') - 1); // the replay ran through 08:15
    expect(saved.state.idea.stop).toBe(saved.state.idea.entry); // and moved the stop to entry at 1.5R

    await feed(second.service, at('08:20'), at('08:25'));
    expect(phone().map((p) => p.signal?.stage)).toEqual(['READY', 'TRIGGERED', 'CANCELLED', 'EXIT']);
    expect(phone().every((p) => p.signal?.strategy === 'asian_breakout')).toBe(true);

    const rows = second.service.listSignals(ALICE, ruleId, 50);
    expect(rows.map((r) => `${r.stage}:${r.side}:${r.missed}`)).toEqual([
      'EXIT:LONG:false', 'CANCELLED:SHORT:false', 'TRIGGERED:LONG:false', 'READY:SHORT:false', 'READY:LONG:false',
    ]);
    expect(rows[0].exitReason).toBe('target');
    expect(rows[0].outcomeR).toBeCloseTo(2.5, 9);
    expect(rows[0].atMs).toBe(at('08:22') + 30_000);
    const dupes = second.repo.db
      .prepare('SELECT rule_id, setup_key, stage, COUNT(*) n FROM signals GROUP BY rule_id, setup_key, stage HAVING n > 1')
      .all();
    expect(dupes).toEqual([]);

    await second.service.stop();
    second.repo.db.close();
  });
});
