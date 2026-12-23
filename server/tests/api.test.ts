import webpush from 'web-push';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { ChartService } from '../src/chartService.js';
import { SimulatedFeedAdapter } from '../src/adapters/simulatedFeedAdapter.js';
import { openDb, Repo } from '../src/db.js';
import { MonitorService, type MonitorView } from '../src/monitorService.js';
import { PushService } from '../src/pushService.js';
import { DEFAULT_PUSH_HOSTS, isAllowedPushEndpoint } from '../src/routes.js';
import { ALICE, BOB, authHeader, fakeAuth } from './helpers.js';
import type { Timeframe } from '../src/types/market.js';

const ADMIN_HEADERS = authHeader(ALICE); // every request below acts as Alice unless stated otherwise

let vapid: { publicKey: string; privateKey: string };

beforeAll(() => {
  vapid = webpush.generateVAPIDKeys();
});

interface Harness {
  app: FastifyInstance;
  service: MonitorService;
  repo: Repo;
}

async function harness(): Promise<Harness> {
  const db = openDb(':memory:');
  const repo = new Repo(db);
  const push = new PushService(repo, { subject: 'mailto:test@example.com', ...vapid }, { warn() {}, error() {}, info() {} });
  const adapter = new SimulatedFeedAdapter({ tickMs: 60_000, volatility: 0.0005, random: seeded(42) });
  const service = new MonitorService({ repo, adapter, push, log: { info() {}, warn() {}, error() {} } });
  const chart = new ChartService({ adapter, repo, live: (userId, symbol, tf) => service.liveFor(userId, symbol, tf) });
  const app = await buildApp({
    service,
    chart,
    repo,
    push,
    auth: fakeAuth,
    enableDebugRoutes: true,
    vapidPublicKey: vapid.publicKey,
    corsOrigins: [],
    staticDir: null,
  });
  return { app, service, repo };
}

/** Deterministic PRNG so the simulated history is stable across runs. */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

/**
 * `ready` needs history AND a live price (the live price is C_t). Prime one price, then wait for
 * the background history warm-up to finish.
 */
async function waitForReady(service: MonitorService, userId: string, id: string, prime?: { symbol: string; timeframe: Timeframe; price: number }): Promise<MonitorView> {
  if (prime) service.simulatePrice(userId, prime);
  for (let i = 0; i < 200; i++) {
    const m = service.listMonitors(userId).find((x) => x.id === id);
    if (m && m.ready) return m;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`monitor ${id} never became ready`);
}

describe('authentication', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await harness();
  });
  afterEach(async () => {
    await h.app.close();
  });

  it('rejects calls without a session with 401', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/monitors',
      payload: { symbol: 'XAUUSD', timeframe: '4h' },
    });
    expect(res.statusCode).toBe(401);
  });

  it('rejects an invalid or expired session with 401', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/monitors',
      headers: authHeader('invalid'),
      payload: { symbol: 'XAUUSD', timeframe: '4h' },
    });
    expect(res.statusCode).toBe(401);
  });

  it('requires a session for reads too', async () => {
    for (const url of ['/api/monitors', '/api/alerts', '/api/chart?symbol=XAUUSD&timeframe=1m']) {
      expect((await h.app.inject({ method: 'GET', url })).statusCode).toBe(401);
    }
    const res = await h.app.inject({ method: 'GET', url: '/api/monitors', headers: ADMIN_HEADERS });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([]);
  });

  it('requires a session to subscribe or unsubscribe a device', async () => {
    const payload = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'a', auth: 'b' } };
    expect((await h.app.inject({ method: 'POST', url: '/api/subscriptions', payload })).statusCode).toBe(401);
    expect((await h.app.inject({ method: 'DELETE', url: '/api/subscriptions', payload: { endpoint: payload.endpoint } })).statusCode).toBe(401);
  });

  it('rate limits /api per client', async () => {
    const limited = await buildApp({
      service: h.service,
      chart: new ChartService({ adapter: new SimulatedFeedAdapter({ tickMs: 60_000, volatility: 0.0005 }), repo: h.repo, live: () => ({ closed: [], active: null, price: null, feedStatus: 'STALE', monitor: null }) }),
      repo: h.repo,
      push: new PushService(h.repo, { subject: 'mailto:test@example.com', ...vapid }, { warn() {}, error() {}, info() {} }),
      auth: fakeAuth,
      vapidPublicKey: vapid.publicKey,
      corsOrigins: [],
      staticDir: null,
      rateLimitPerMin: 3,
    });
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await limited.inject({ method: 'GET', url: '/api/health' })).statusCode);
    expect(codes).toEqual([200, 200, 200, 429, 429]);
    await limited.close();
  });
});

describe('monitor validation & lifecycle', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await harness();
  });
  afterEach(async () => {
    await h.app.close();
  });

  it('creates a rule with the 0.85 default and warms it up', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/monitors',
      headers: ADMIN_HEADERS,
      payload: { symbol: 'xauusd', timeframe: '4h' },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json<MonitorView>();
    expect(body).toMatchObject({ symbol: 'XAUUSD', timeframe: '4h', reversionPct: 0.85, fsmState: 'NEUTRAL' });

    const ready = await waitForReady(h.service, ALICE, body.id, { symbol: 'XAUUSD', timeframe: '4h', price: 2350 });
    expect(ready.upper).toBeGreaterThan(ready.middle!);
    expect(ready.lower).toBeLessThan(ready.middle!);
    expect(ready.tBull).toBeGreaterThan(ready.lower!);
  });

  it('rejects a reversionPct outside [0.10, 1.00] with 400', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/monitors',
      headers: ADMIN_HEADERS,
      payload: { symbol: 'EURUSD', timeframe: '1h', reversionPct: 1.5 },
    });
    expect(res.statusCode).toBe(400);
  });

  it('rejects an unknown timeframe with 400', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/monitors',
      headers: ADMIN_HEADERS,
      payload: { symbol: 'EURUSD', timeframe: '2m' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('rejects a duplicate (symbol, timeframe) with 409', async () => {
    const first = await h.app.inject({
      method: 'POST',
      url: '/api/monitors',
      headers: ADMIN_HEADERS,
      payload: { symbol: 'EURUSD', timeframe: '1h' },
    });
    expect(first.statusCode).toBe(201);
    const dup = await h.app.inject({
      method: 'POST',
      url: '/api/monitors',
      headers: ADMIN_HEADERS,
      payload: { symbol: 'EURUSD', timeframe: '1h' },
    });
    expect(dup.statusCode).toBe(409);
  });

  it('PATCH validates the range (400) and persists a valid reversionPct', async () => {
    const created = (
      await h.app.inject({
        method: 'POST',
        url: '/api/monitors',
        headers: ADMIN_HEADERS,
        payload: { symbol: 'EURUSD', timeframe: '15m' },
      })
    ).json<MonitorView>();

    const bad = await h.app.inject({
      method: 'PATCH',
      url: `/api/monitors/${created.id}`,
      headers: ADMIN_HEADERS,
      payload: { reversionPct: 0.05 },
    });
    expect(bad.statusCode).toBe(400);

    const ok = await h.app.inject({
      method: 'PATCH',
      url: `/api/monitors/${created.id}`,
      headers: ADMIN_HEADERS,
      payload: { reversionPct: 0.6 },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json<MonitorView>().reversionPct).toBe(0.6);
  });

  it('reports feedStatus STALE until a tick arrives', async () => {
    const created = (
      await h.app.inject({
        method: 'POST',
        url: '/api/monitors',
        headers: ADMIN_HEADERS,
        payload: { symbol: 'EURUSD', timeframe: '1h' },
      })
    ).json<MonitorView>();
    expect(created.feedStatus).toBe('STALE');
  });

  it('deletes a rule and returns 204', async () => {
    const created = (
      await h.app.inject({
        method: 'POST',
        url: '/api/monitors',
        headers: ADMIN_HEADERS,
        payload: { symbol: 'NAS100', timeframe: '5m' },
      })
    ).json<MonitorView>();

    const del = await h.app.inject({ method: 'DELETE', url: `/api/monitors/${created.id}`, headers: ADMIN_HEADERS });
    expect(del.statusCode).toBe(204);
    const list = await h.app.inject({ method: 'GET', url: '/api/monitors', headers: ADMIN_HEADERS });
    expect(list.json()).toEqual([]);
  });
});

describe('end-to-end through the debug price injector', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await harness();
  });
  afterEach(async () => {
    await h.app.close();
  });

  it('touch alerts on each band hit; a crash arms, then an extreme spike fires bullish and arms the upper watch', async () => {
    const created = (
      await h.app.inject({
        method: 'POST',
        url: '/api/monitors',
        headers: ADMIN_HEADERS,
        payload: { symbol: 'XAUUSD', timeframe: '4h' },
      })
    ).json<MonitorView>();
    await waitForReady(h.service, ALICE, created.id, { symbol: 'XAUUSD', timeframe: '4h', price: 2350 });

    const inject = (price: number) =>
      h.app.inject({
        method: 'POST',
        url: '/api/debug/simulate-price',
        headers: ADMIN_HEADERS,
        payload: { symbol: 'XAUUSD', timeframe: '4h', price },
      });

    const directions = async () =>
      (await h.app.inject({ method: 'GET', url: '/api/alerts?limit=20', headers: ADMIN_HEADERS }))
        .json<Array<{ direction: string; triggerPrice: number }>>()
        .map((a) => `${a.direction}@${a.triggerPrice}`)
        .reverse();

    // Crash far below the lower band → ARMED_LOWER, and a lower-band touch alert.
    const armed = (await inject(1850)).json<MonitorView>();
    expect(armed.fsmState).toBe('ARMED_LOWER');
    expect(await directions()).toEqual(['LOWER_TOUCH@1850']);

    // Still beyond the band: no second touch.
    await inject(1840);
    expect(await directions()).toEqual(['LOWER_TOUCH@1850']);

    // Spike far above the upper band → fires bullish, arms upper, and touches the upper band.
    const spiked = (await inject(2850)).json<MonitorView>();
    expect(spiked.fsmState).toBe('ARMED_UPPER');
    expect((await directions()).slice(1).sort()).toEqual(['BULL_REVERSION@2850', 'UPPER_TOUCH@2850']);

    // Back below the lower band again: a fresh lower touch fires (the re-trigger this alert exists for).
    await inject(1850);
    expect((await directions()).filter((d) => d.startsWith('LOWER_TOUCH'))).toEqual(['LOWER_TOUCH@1850', 'LOWER_TOUCH@1850']);
  });

  it('returns 404 for an unknown monitor and 409 for a paused one', async () => {
    const missing = await h.app.inject({
      method: 'POST',
      url: '/api/debug/simulate-price',
      headers: ADMIN_HEADERS,
      payload: { symbol: 'XAUUSD', timeframe: '4h', price: 2350 },
    });
    expect(missing.statusCode).toBe(404);

    const created = (
      await h.app.inject({
        method: 'POST',
        url: '/api/monitors',
        headers: ADMIN_HEADERS,
        payload: { symbol: 'XAUUSD', timeframe: '4h' },
      })
    ).json<MonitorView>();
    await h.app.inject({
      method: 'PATCH',
      url: `/api/monitors/${created.id}`,
      headers: ADMIN_HEADERS,
      payload: { isActive: false },
    });
    const paused = await h.app.inject({
      method: 'POST',
      url: '/api/debug/simulate-price',
      headers: ADMIN_HEADERS,
      payload: { symbol: 'XAUUSD', timeframe: '4h', price: 2350 },
    });
    expect(paused.statusCode).toBe(409);
  });
});

describe('public endpoints', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await harness();
  });
  afterEach(async () => {
    await h.app.close();
  });

  it('serves health and the VAPID public key', async () => {
    const health = await h.app.inject({ method: 'GET', url: '/api/health' });
    expect(health.json()).toMatchObject({ status: 'ok', activeSubscriptions: 0 });

    const key = await h.app.inject({ method: 'GET', url: '/api/vapid-public-key' });
    expect(key.json()).toEqual({ publicKey: vapid.publicKey });
  });

  it('upserts and removes a device push subscription', async () => {
    const payload = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc123',
      keys: { p256dh: 'BPk0e', auth: 'auth-secret' },
    };
    const created = await h.app.inject({ method: 'POST', url: '/api/subscriptions', headers: ADMIN_HEADERS, payload });
    expect(created.statusCode).toBe(201);

    // Re-subscribing the same endpoint must upsert, not duplicate.
    await h.app.inject({ method: 'POST', url: '/api/subscriptions', headers: ADMIN_HEADERS, payload });
    expect(h.repo.countSubscriptions()).toBe(1);

    const removed = await h.app.inject({
      method: 'DELETE',
      url: '/api/subscriptions',
      headers: ADMIN_HEADERS,
      payload: { endpoint: payload.endpoint },
    });
    expect(removed.json()).toEqual({ removed: true });
  });

  it('rejects a non-https push endpoint with 400', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/subscriptions',
      headers: ADMIN_HEADERS,
      payload: { endpoint: 'http://insecure.example/x', keys: { p256dh: 'a', auth: 'b' } },
    });
    expect(res.statusCode).toBe(400);
  });

  it('rejects endpoints that are not a known push service', async () => {
    for (const endpoint of [
      'https://evil.example.com/hook',
      'https://fcm.googleapis.com.evil.com/x',
      'https://fcm.googleapis.com:8443/x',
      'https://127.0.0.1/x',
    ]) {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/subscriptions',
        headers: ADMIN_HEADERS,
        payload: { endpoint, keys: { p256dh: 'a', auth: 'b' } },
      });
      expect(res.statusCode, endpoint).toBe(400);
    }
    expect(h.repo.countSubscriptions()).toBe(0);
  });

  it('accepts vendor subdomains, and extra hosts only when configured', () => {
    expect(isAllowedPushEndpoint('https://wns2-par02p.notify.windows.com/w/?token=x', DEFAULT_PUSH_HOSTS)).toBe(true);
    expect(isAllowedPushEndpoint('https://push.example.test/x', DEFAULT_PUSH_HOSTS)).toBe(false);
    expect(isAllowedPushEndpoint('https://push.example.test/x', [...DEFAULT_PUSH_HOSTS, 'push.example.test'])).toBe(true);
  });

  it('returns 404 for unknown API routes rather than the SPA fallback', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/api/does-not-exist', headers: ADMIN_HEADERS });
    expect(res.statusCode).toBe(404);
  });
});
