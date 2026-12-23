import webpush from 'web-push';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { ChartService } from '../src/chartService.js';
import { openDb, Repo } from '../src/db.js';
import { DEEP_1H_BARS, MonitorService, type MonitorView, type SignalDto, TAPE_CANDLES } from '../src/monitorService.js';
import { buildSignalPayload, pushOptions, PushService, type PushPayload } from '../src/pushService.js';
import { STRATEGIES } from '../src/strategies/registry.js';
import type { Side, Signal, Stage, Strategy } from '../src/strategies/types.js';
import type { Candle, IMarketFeedAdapter, Timeframe } from '../src/types/market.js';
import { ALICE, BOB, authHeader, fakeAuth } from './helpers.js';

const quiet = { info() {}, warn() {}, error() {} };
const flush = () => new Promise((r) => setTimeout(r, 0));
const T0 = Date.UTC(2026, 11, 22, 10, 0); // a 1h boundary
const FCM = 'https://fcm.googleapis.com/fcm/send/alice';

interface FakeState {
  base: number | null;
  side: Side | null;
  done: boolean;
}

/**
 * READY both sides on the first tick, TRIGGERED once price moves `gap` away, EXIT at 2R. Swapped into the registry
 * under 'asian_breakout' for this file only.
 */
const fake: Strategy<{ gap: number }, FakeState> = {
  id: 'asian_breakout',
  label: 'Fake Breakout',
  experimental: false,
  timeframes: ['5m', '15m'],
  defaults: { gap: 10 },
  parseParams(raw) {
    const gap = (raw as { gap?: unknown }).gap ?? 10;
    if (typeof gap !== 'number' || gap <= 0) throw new Error('gap must be positive');
    return { gap };
  },
  init: () => ({ base: null, side: null, done: false }),
  step(ctx, { gap }, s) {
    if (ctx.closed) return { state: s, signals: [] };
    const mk = (stage: Stage, side: Side, base: number, extra: Partial<Signal> = {}): Signal => {
      const d = side === 'LONG' ? 1 : -1;
      return {
        setupKey: `day:${side}`,
        stage,
        side,
        entry: base + d * gap,
        stop: base,
        target: base + d * 3 * gap,
        maxChase: base + d * 1.25 * gap,
        expiresAtMs: ctx.nowMs + 3_600_000,
        atMs: ctx.nowMs,
        reason: `Fake ${stage.toLowerCase()}.`,
        ...extra,
      };
    };
    if (s.base === null) return { state: { ...s, base: ctx.price }, signals: [mk('READY', 'LONG', ctx.price), mk('READY', 'SHORT', ctx.price)] };
    if (s.side === null) {
      const side: Side | null = ctx.price >= s.base + gap ? 'LONG' : ctx.price <= s.base - gap ? 'SHORT' : null;
      return side ? { state: { ...s, side }, signals: [mk('TRIGGERED', side, s.base)] } : { state: s, signals: [] };
    }
    const target = s.base + (s.side === 'LONG' ? 3 : -3) * gap;
    if (!s.done && (s.side === 'LONG' ? ctx.price >= target : ctx.price <= target)) {
      const exit = mk('EXIT', s.side, s.base, { exitReason: 'target', exitPrice: target, outcomeR: 2 });
      return { state: { ...s, done: true }, signals: [exit] };
    }
    return { state: s, signals: [] };
  },
};

const original = STRATEGIES.asian_breakout;
beforeAll(() => {
  STRATEGIES.asian_breakout = fake;
});
afterAll(() => {
  if (original) STRATEGIES.asian_breakout = original;
  else delete STRATEGIES.asian_breakout;
});

function fakeAdapter(history: Partial<Record<Timeframe, Candle[]>> = {}) {
  const calls: Array<[Timeframe, number]> = [];
  const adapter: IMarketFeedAdapter = {
    async fetchHistoricalCandles(_symbol, tf, limit) {
      if (limit !== TAPE_CANDLES) calls.push([tf, limit]); // chart history seeds are tested in chart.test.ts
      return (history[tf] ?? []).slice(-limit);
    },
    async subscribe() {},
    async updateSubscriptions() {},
    async disconnect() {},
  };
  return { adapter, calls };
}

function setup(opts: { repo?: Repo; history?: Partial<Record<Timeframe, Candle[]>>; now?: number } = {}) {
  const repo = opts.repo ?? new Repo(openDb(':memory:'));
  const clock = { ms: opts.now ?? T0 };
  const vapid = webpush.generateVAPIDKeys();
  const push = new PushService(repo, { subject: 'mailto:test@example.com', ...vapid }, quiet);
  const dispatch = vi.spyOn(push, 'dispatch').mockResolvedValue({ sent: 1, failed: 0, pruned: 0 });
  const { adapter, calls } = fakeAdapter(opts.history);
  const service = new MonitorService({ repo, adapter, push, log: quiet, now: () => clock.ms });
  const payloads = () => dispatch.mock.calls.map((c) => c[1] as PushPayload);
  const tick = async (price: number, timestampMs: number) => {
    service.handleTick({ symbol: 'XAUUSD', price, timestampMs });
    await flush();
  };
  return { repo, clock, push, dispatch, payloads, adapter, calls, service, tick, vapid };
}

const candle = (openTimeMs: number, open: number, high: number, low: number, close: number): Candle => ({
  symbol: 'XAUUSD',
  timeframe: '5m',
  openTimeMs,
  open,
  high,
  low,
  close,
  isClosed: true,
});

afterEach(() => vi.restoreAllMocks());

describe('strategy signals in the monitor service', () => {
  it('combines the READY pair into one push, then pushes TRIGGERED and EXIT, saving each once', async () => {
    const h = setup();
    await h.service.start();
    const m = h.service.createRule(ALICE, { symbol: 'XAUUSD', strategy: 'asian_breakout' });
    expect(m).toMatchObject({ strategy: 'asian_breakout', timeframe: '5m', params: { gap: 10 } });
    await flush();
    expect(h.service.listMonitors(ALICE)[0].ready).toBe(true);

    await h.tick(2000, T0 + 1_000);
    expect(h.payloads()).toHaveLength(1);
    const ready = h.payloads()[0];
    expect(ready.title).toBe('Ready · Fake Breakout · XAUUSD');
    expect(ready.body).toContain('Buy above 2010.00 · Stop 2000.00 · Target 2030.00');
    expect(ready.body).toContain('Sell below 1990.00 · Stop 2000.00 · Target 1970.00');
    expect(ready.body.endsWith("Check your broker's price")).toBe(true);
    expect(ready.signal).toEqual({ stage: 'READY', strategy: 'asian_breakout', side: 'LONG', expiresAtMs: T0 + 1_000 + 3_600_000 });

    await h.tick(2011, T0 + 2_000);
    await h.tick(2031, T0 + 3_000);
    expect(h.payloads().map((p) => p.title)).toEqual([
      'Ready · Fake Breakout · XAUUSD',
      'Triggered · Fake Breakout · XAUUSD',
      'Exit · Fake Breakout · XAUUSD',
    ]);

    const rows = h.service.listSignals(ALICE, null, 50);
    expect(rows.map((r) => r.stage)).toEqual(['EXIT', 'TRIGGERED', 'READY', 'READY']);
    expect(rows[0]).toMatchObject({ outcomeR: 2, exitReason: 'target', missed: false, ruleId: m.id });
    expect(h.repo.getRule(m.id)?.state).toContain(`"lastMs":${T0 + 3_000}`);
    await h.service.stop();
  });

  it('dedupes across a restart: the same signal again is not saved or pushed twice', async () => {
    const first = setup();
    await first.service.start();
    const id = first.service.createRule(ALICE, { symbol: 'XAUUSD', strategy: 'asian_breakout' }).id;
    await flush();
    await first.tick(2000, T0 + 1_000);
    await first.tick(2011, T0 + 2_000);
    await first.service.stop();
    expect(first.dispatch).toHaveBeenCalledTimes(2);

    // Lose the saved state, so the restarted rule emits the same READY and TRIGGERED again.
    first.repo.db.prepare('UPDATE monitor_rules SET state = NULL WHERE id = ?').run(id);
    const second = setup({ repo: first.repo });
    await second.service.start();
    await flush();
    await second.tick(2000, T0 + 1_000);
    await second.tick(2011, T0 + 2_000);
    expect(second.dispatch).not.toHaveBeenCalled();
    expect(second.service.listSignals(ALICE, id, 50)).toHaveLength(3);
    await second.service.stop();
  });

  it('saves a late signal as missed and does not push it', async () => {
    const h = setup();
    await h.service.start();
    h.service.createRule(ALICE, { symbol: 'XAUUSD', strategy: 'asian_breakout' });
    await flush();
    h.clock.ms = T0 + 10 * 60_000; // the tick is 10 minutes old by the time it is processed
    await h.tick(2000, T0 + 1_000);
    expect(h.dispatch).not.toHaveBeenCalled();
    expect(h.service.listSignals(ALICE, null, 50).map((s) => s.missed)).toEqual([true, true]);
    await h.service.stop();
  });

  it('replays 5m history after the saved time with pushes off, then repairs the half-seen first candle', async () => {
    const history = {
      '5m': Array.from({ length: 12 }, (_, i) => {
        const open = T0 - (12 - i) * 300_000;
        return i === 8 ? candle(open, 2000, 2015, 1999, 2012) : candle(open, 2000, 2001, 1999, 2000);
      }),
    };
    const h = setup({ history });
    await h.service.start();
    const id = h.service.createRule(ALICE, { symbol: 'XAUUSD', strategy: 'asian_breakout' }).id;
    await flush();

    expect(h.dispatch).not.toHaveBeenCalled();
    const rows = h.service.listSignals(ALICE, id, 50);
    expect(rows.map((r) => `${r.stage}:${r.side}:${r.missed}`)).toEqual(['TRIGGERED:LONG:true', 'READY:SHORT:true', 'READY:LONG:true']);
    expect(rows[0].atMs).toBeLessThan(T0);
    expect(h.repo.getRule(id)?.state).toContain(`"lastMs":${T0 - 1}`);

    // First live candle (started before the first tick) is refetched when it closes.
    await h.tick(2000, T0 + 1_000);
    expect(h.calls.filter(([tf, n]) => tf === '5m' && n < 600)).toHaveLength(0);
    await h.tick(2000, T0 + 300_000 + 1);
    expect(h.calls.filter(([tf, n]) => tf === '5m' && n < 600)).toHaveLength(1);
    await h.tick(2000, T0 + 600_000 + 1);
    expect(h.calls.filter(([tf, n]) => tf === '5m' && n < 600)).toHaveLength(1); // only the first one
    await h.service.stop();
  });

  it('never pushes the EXIT of an idea the trader was not sent', async () => {
    const history = {
      '5m': Array.from({ length: 12 }, (_, i) => {
        const open = T0 - (12 - i) * 300_000;
        return i === 8 ? candle(open, 2000, 2015, 1999, 2012) : candle(open, 2000, 2001, 1999, 2000);
      }),
    };
    const h = setup({ history });
    await h.service.start();
    const id = h.service.createRule(ALICE, { symbol: 'XAUUSD', strategy: 'asian_breakout' }).id;
    await flush();
    await h.tick(2031, T0 + 1_000); // the replayed (never pushed) long idea reaches its target live
    expect(h.dispatch).not.toHaveBeenCalled();
    expect(h.service.listSignals(ALICE, id, 50)[0]).toMatchObject({ stage: 'EXIT', missed: true });
    await h.service.stop();
  });

  it('replays the closes of the candle holding the last tick when it sits in the last 5 minutes of an hour', async () => {
    const history = { '5m': Array.from({ length: 16 }, (_, i) => candle(T0 - 3_600_000 + i * 300_000, 2000, 2001, 1999, 2000)) };
    const first = setup({ history, now: T0 + 20 * 60_000 });
    await first.service.start();
    const id = first.service.createRule(ALICE, { symbol: 'XAUUSD', strategy: 'asian_breakout' }).id;
    await flush();
    await first.service.stop();
    const state = { lastMs: T0 - 3 * 60_000, state: { base: 2000, side: 'LONG', done: true } };
    first.repo.db.prepare('UPDATE monitor_rules SET state = ? WHERE id = ?').run(JSON.stringify(state), id);

    const step = vi.spyOn(fake, 'step');
    const second = setup({ repo: first.repo, history, now: T0 + 20 * 60_000 });
    await second.service.start();
    await flush();
    const closes = step.mock.calls.map(([ctx]) => ctx.closed && `${ctx.closed.timeframe}@${ctx.closed.openTimeMs - T0}`);
    expect(closes).toEqual(expect.arrayContaining(['5m@-300000', '15m@-900000', '1h@-3600000']));
    await second.service.stop();
  });

  it('fetches the deep 1h history at most once a day per symbol', async () => {
    const h = setup();
    await h.service.start();
    const id = h.service.createRule(ALICE, { symbol: 'XAUUSD', strategy: 'asian_breakout' }).id;
    await flush();
    h.service.deleteRule(ALICE, id);
    h.service.createRule(ALICE, { symbol: 'XAUUSD', strategy: 'asian_breakout' });
    await flush();
    expect(h.calls.filter(([tf, n]) => tf === '1h' && n === DEEP_1H_BARS)).toHaveLength(1);
    expect(h.calls.filter(([tf, n]) => tf === '1h' && n < DEEP_1H_BARS)).toHaveLength(1);
    await h.service.stop();
  });

  it('notes an open opposite signal from another rule on the same symbol', async () => {
    const h = setup();
    await h.service.start();
    h.service.createRule(ALICE, { symbol: 'XAUUSD', strategy: 'asian_breakout', timeframe: '5m', params: { gap: 10 } });
    h.service.createRule(ALICE, { symbol: 'XAUUSD', strategy: 'asian_breakout', timeframe: '15m', params: { gap: 5 } });
    await flush();
    await h.tick(2000, T0 + 1_000);
    await h.tick(1994, T0 + 2_000); // 15m rule: SHORT
    await h.tick(2011, T0 + 3_000); // 5m rule: LONG while the short is open
    const triggered = h.service.listSignals(ALICE, null, 50).filter((s) => s.stage === 'TRIGGERED');
    expect(triggered.map((s) => s.reason)).toEqual(['Fake triggered. Opposite signal active: Fake Breakout short.', 'Fake triggered.']);
    await h.service.stop();
  });

  it('leaves Bollinger rules on their own path', async () => {
    const h = setup();
    await h.service.start();
    const b = h.service.createRule(ALICE, { symbol: 'XAUUSD', timeframe: '5m' });
    expect(b).toMatchObject({ strategy: 'bollinger_reversion', params: {} });
    await h.tick(2000, T0 + 1_000);
    expect(h.calls.every(([tf, n]) => tf === '5m' && n === 25)).toBe(true); // no market store for Bollinger
    await h.service.stop();
  });
});

describe('strategy push payload and TTL', () => {
  const sig = (stage: Stage, side: Side = 'LONG'): Signal => ({
    setupKey: 'k',
    stage,
    side,
    entry: 2010,
    stop: 2000,
    target: null,
    maxChase: 2012.5,
    expiresAtMs: 1_000 + 3_600_000,
    atMs: 1_000,
    reason: 'Plain reason.',
  });
  const payload = (stage: Stage, strategy: Pick<Strategy, 'id' | 'label' | 'experimental'> = fake, trend: number | null = null) =>
    buildSignalPayload({ strategy, symbol: 'XAUUSD', timeframe: '5m', signals: [sig(stage)], trendScore: trend, timestamp: 1_000 });

  it('sets the push lifetime by stage; Bollinger keeps 300 s', () => {
    expect(pushOptions(payload('READY')).TTL).toBe(3_600);
    const longReady = { ...payload('READY'), signal: { ...payload('READY').signal!, expiresAtMs: 1_000 + 10 * 3_600_000 } };
    expect(pushOptions(longReady).TTL).toBe(4 * 3_600);
    expect(pushOptions(payload('TRIGGERED')).TTL).toBe(300);
    expect(pushOptions(payload('CANCELLED')).TTL).toBe(3_600);
    expect(pushOptions(payload('EXIT')).TTL).toBe(3_600);
    expect(pushOptions({ type: 'alert', title: '', body: '', symbol: 'X', timeframe: '5m', timestamp: 1 }).TTL).toBe(300);
  });

  it('passes the stage TTL to the push service', async () => {
    const repo = new Repo(openDb(':memory:'));
    repo.upsertSubscription({ id: 's1', userId: ALICE, endpoint: FCM, p256dh: 'p', auth: 'a', userAgent: null });
    const send = vi.spyOn(webpush, 'sendNotification').mockResolvedValue({ statusCode: 201, body: '', headers: {} });
    const push = new PushService(repo, { subject: 'mailto:test@example.com', ...webpush.generateVAPIDKeys() }, quiet);
    await push.dispatch(ALICE, payload('EXIT'));
    expect(send.mock.calls[0][2]).toMatchObject({ TTL: 3_600, headers: { Urgency: 'high' } });
  });

  it('words titles and bodies per stage, strategy and trend', () => {
    const t = payload('TRIGGERED', { id: 'pd_sweep', label: 'Previous-Day Sweep', experimental: true }, 1);
    expect(t.title).toBe('Level swept · Experimental Previous-Day Sweep · XAUUSD');
    expect(t.body).toBe("Long 2010.00 · Stop 2000.00 · Skip above 2012.50\nPlain reason.\nWith trend (long) · Check your broker's price");
    expect(payload('CANCELLED', fake, 0).body).toBe("Plain reason.\nMixed trend · Check your broker's price");
    expect(payload('EXIT').title).toBe('Exit · Fake Breakout · XAUUSD');
    expect(t.body).not.toMatch(/\d\d:\d\d/); // no wall-clock times; the service worker adds them
  });
});

describe('strategy routes', () => {
  async function api() {
    const h = setup();
    const chart = new ChartService({ adapter: h.adapter, repo: h.repo, live: (u, s, tf) => h.service.liveFor(u, s, tf) });
    const app = await buildApp({
      service: h.service,
      chart,
      repo: h.repo,
      push: h.push,
      auth: fakeAuth,
      vapidPublicKey: h.vapid.publicKey,
      corsOrigins: [],
      staticDir: null,
    });
    await h.service.start();
    const post = (user: string, payload: Record<string, unknown>) =>
      app.inject({ method: 'POST', url: '/api/monitors', headers: authHeader(user), payload: { symbol: 'XAUUSD', ...payload } });
    const get = (user: string, url: string) => app.inject({ url, headers: authHeader(user) });
    return { ...h, app, post, get };
  }

  it('creates strategy monitors with validated params, symbol and timeframe', async () => {
    const h = await api();
    const res = await h.post(ALICE, { strategy: 'asian_breakout', params: { gap: 4 } });
    expect(res.statusCode).toBe(201);
    expect(res.json<MonitorView>()).toMatchObject({ strategy: 'asian_breakout', timeframe: '5m', params: { gap: 4 } });
    expect((await h.post(ALICE, { strategy: 'asian_breakout' })).statusCode).toBe(409);
    expect((await h.post(ALICE, { strategy: 'asian_breakout', timeframe: '15m' })).statusCode).toBe(201);
    expect((await h.post(ALICE, { strategy: 'asian_breakout', timeframe: '1h' })).statusCode).toBe(400);
    expect((await h.post(ALICE, { strategy: 'asian_breakout', symbol: 'XAGUSD' })).statusCode).toBe(400);
    expect((await h.post(BOB, { strategy: 'asian_breakout', params: { gap: -1 } })).statusCode).toBe(400);
    expect((await h.post(BOB, { strategy: 'nope' })).statusCode).toBe(400);
    expect((await h.post(BOB, {})).statusCode).toBe(400); // Bollinger still needs a timeframe
    const bollinger = await h.post(BOB, { timeframe: '5m' });
    expect(bollinger.json<MonitorView>()).toMatchObject({ strategy: 'bollinger_reversion', params: {} });

    const strategies = (await h.get(ALICE, '/api/strategies')).json<{ strategies: Array<{ id: string }> }>().strategies;
    expect(strategies.find((s) => s.id === 'asian_breakout')).toEqual({
      id: 'asian_breakout',
      label: 'Fake Breakout',
      experimental: false,
      timeframes: ['5m', '15m'],
      defaults: { gap: 10 },
    });
    await h.app.close();
  });

  it('lists only the caller’s signals, filtered by rule and limited', async () => {
    const h = await api();
    const a1 = (await h.post(ALICE, { strategy: 'asian_breakout' })).json<MonitorView>().id;
    await h.post(ALICE, { strategy: 'asian_breakout', timeframe: '15m' });
    await flush();
    await h.tick(2000, T0 + 1_000);

    const all = (await h.get(ALICE, '/api/signals')).json<{ signals: SignalDto[] }>().signals;
    expect(all).toHaveLength(4);
    expect(Object.keys(all[0]).sort()).toEqual(
      ['id', 'ruleId', 'strategy', 'symbol', 'timeframe', 'setupKey', 'stage', 'side', 'entry', 'stop', 'target', 'maxChase',
        'trendScore', 'trendLabel', 'outcomeR', 'exitReason', 'missed', 'reason', 'expiresAtMs', 'atMs', 'createdAt'].sort(),
    );
    expect((await h.get(ALICE, `/api/signals?ruleId=${a1}`)).json().signals).toHaveLength(2);
    expect((await h.get(ALICE, '/api/signals?limit=1')).json().signals).toHaveLength(1);
    expect((await h.get(ALICE, '/api/signals?limit=201')).statusCode).toBe(400);
    expect((await h.get(BOB, '/api/signals')).json()).toEqual({ signals: [] });
    expect((await h.get(BOB, `/api/signals?ruleId=${a1}`)).json()).toEqual({ signals: [] });
    expect((await h.app.inject({ url: '/api/signals' })).statusCode).toBe(401);
    await h.app.close();
  });
});
