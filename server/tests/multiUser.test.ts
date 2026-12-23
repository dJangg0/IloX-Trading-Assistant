import { generateKeyPairSync, sign as rsaSign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import webpush from 'web-push';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { ClerkAuthVerifier, bearerToken } from '../src/auth.js';
import { ChartService } from '../src/chartService.js';
import { SimulatedFeedAdapter } from '../src/adapters/simulatedFeedAdapter.js';
import { openDb, Repo } from '../src/db.js';
import { MAX_MONITORS_PER_USER, MonitorService, type MonitorView, TAPE_CANDLES } from '../src/monitorService.js';
import { buildTestPayload, PushService } from '../src/pushService.js';
import { ALICE, BOB, authHeader, fakeAuth, seeded } from './helpers.js';

const quiet = { info() {}, warn() {}, error() {} };
const FCM = (id: string) => `https://fcm.googleapis.com/fcm/send/${id}`;

let vapid: { publicKey: string; privateKey: string };
beforeAll(() => {
  vapid = webpush.generateVAPIDKeys();
});

interface Harness {
  app: FastifyInstance;
  service: MonitorService;
  repo: Repo;
}

async function harness(
  opts: { debug?: boolean; rateLimitPerMin?: number; allowedSymbols?: string[]; maxLiveSymbols?: number } = {},
): Promise<Harness> {
  const repo = new Repo(openDb(':memory:'));
  const push = new PushService(repo, { subject: 'mailto:test@example.com', ...vapid }, quiet);
  const adapter = new SimulatedFeedAdapter({ tickMs: 60_000, volatility: 0.0005, random: seeded(42) });
  const service = new MonitorService({
    repo,
    adapter,
    push,
    log: quiet,
    allowedSymbols: opts.allowedSymbols,
    maxLiveSymbols: opts.maxLiveSymbols,
  });
  const chart = new ChartService({ adapter, repo, live: (u, s, tf) => service.liveFor(u, s, tf) });
  const app = await buildApp({
    service,
    chart,
    repo,
    push,
    auth: fakeAuth,
    enableDebugRoutes: opts.debug,
    rateLimitPerMin: opts.rateLimitPerMin,
    vapidPublicKey: vapid.publicKey,
    corsOrigins: [],
    staticDir: null,
  });
  return { app, service, repo };
}

const create = (h: Harness, user: string, payload: Record<string, unknown> = {}) =>
  h.app.inject({
    method: 'POST',
    url: '/api/monitors',
    headers: authHeader(user),
    payload: { symbol: 'XAUUSD', timeframe: '4h', ...payload },
  });

async function waitForReady(service: MonitorService, userId: string, id: string, price: number): Promise<void> {
  service.simulatePrice(userId, { symbol: 'XAUUSD', timeframe: '4h', price });
  for (let i = 0; i < 200; i++) {
    if (service.listMonitors(userId).find((m) => m.id === id)?.ready) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('monitor never became ready');
}

describe('tenant isolation', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await harness({ debug: true });
  });
  afterEach(async () => {
    await h.app.close();
  });

  it('shows each user only their own monitors', async () => {
    await create(h, ALICE);
    const bob = await h.app.inject({ method: 'GET', url: '/api/monitors', headers: authHeader(BOB) });
    expect(bob.json()).toEqual([]);
    const alice = await h.app.inject({ method: 'GET', url: '/api/monitors', headers: authHeader(ALICE) });
    expect(alice.json<MonitorView[]>()).toHaveLength(1);
  });

  it("answers 404, not 403, when touching another user's monitor", async () => {
    const id = (await create(h, ALICE)).json<MonitorView>().id;
    const patch = await h.app.inject({
      method: 'PATCH',
      url: `/api/monitors/${id}`,
      headers: authHeader(BOB),
      payload: { reversionPct: 0.5 },
    });
    expect(patch.statusCode).toBe(404);
    const del = await h.app.inject({ method: 'DELETE', url: `/api/monitors/${id}`, headers: authHeader(BOB) });
    expect(del.statusCode).toBe(404);
    // Alice's monitor is untouched.
    expect(h.service.listMonitors(ALICE)[0].reversionPct).toBe(0.85);
    expect(h.service.listMonitors(ALICE)).toHaveLength(1);
  });

  it('lets two users monitor the same symbol and timeframe, but not twice each', async () => {
    expect((await create(h, ALICE)).statusCode).toBe(201);
    expect((await create(h, BOB)).statusCode).toBe(201);
    expect((await create(h, ALICE)).statusCode).toBe(409);
  });

  it('keeps alerts private to the owner', async () => {
    const id = (await create(h, ALICE)).json<MonitorView>().id;
    await waitForReady(h.service, ALICE, id, 2350);
    h.service.simulatePrice(ALICE, { symbol: 'XAUUSD', timeframe: '4h', price: 1850 });
    h.service.simulatePrice(ALICE, { symbol: 'XAUUSD', timeframe: '4h', price: 2850 });

    const own = await h.app.inject({ method: 'GET', url: '/api/alerts', headers: authHeader(ALICE) });
    expect(own.json()).toHaveLength(3); // lower touch, bullish reversion, upper touch
    const other = await h.app.inject({ method: 'GET', url: '/api/alerts', headers: authHeader(BOB) });
    expect(other.json()).toEqual([]);
  });

  it("cannot simulate a price on another user's monitor", async () => {
    await create(h, ALICE);
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/debug/simulate-price',
      headers: authHeader(BOB),
      payload: { symbol: 'XAUUSD', timeframe: '4h', price: 2000 },
    });
    expect(res.statusCode).toBe(404);
  });
});

describe('per-user monitor cap', () => {
  it('rejects monitors beyond the limit for that user only', async () => {
    const h = await harness();
    for (let i = 0; i < MAX_MONITORS_PER_USER; i++) {
      expect((await create(h, ALICE, { symbol: `SYM${i}` })).statusCode).toBe(201);
    }
    expect((await create(h, ALICE, { symbol: 'EXTRA' })).statusCode).toBe(400);
    expect((await create(h, BOB, { symbol: 'EXTRA' })).statusCode).toBe(201);
    await h.app.close();
  });
});

describe('shared vendor limits', () => {
  it('rejects symbols outside the allowlist, for monitors and charts', async () => {
    const h = await harness({ allowedSymbols: ['XAUUSD', 'XAGUSD'] });
    expect((await create(h, ALICE, { symbol: 'xagusd' })).statusCode).toBe(201);
    const bad = await create(h, ALICE, { symbol: 'XAUSD' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toContain('XAUUSD, XAGUSD');
    const chart = await h.app.inject({ url: '/api/chart?symbol=FOO&timeframe=1h', headers: authHeader(ALICE) });
    expect(chart.statusCode).toBe(400);
    await h.service.stop();
  });

  it('caps distinct live symbols across all users, but not monitors on symbols already streamed', async () => {
    const h = await harness({ maxLiveSymbols: 2 });
    expect((await create(h, ALICE, { symbol: 'AAA' })).statusCode).toBe(201);
    const bbb = await create(h, BOB, { symbol: 'BBB' });
    expect(bbb.statusCode).toBe(201);
    expect((await create(h, BOB, { symbol: 'CCC' })).statusCode).toBe(409);
    expect((await create(h, BOB, { symbol: 'AAA', timeframe: '1h' })).statusCode).toBe(201);

    // Pausing frees the slot; resuming fails while someone else holds it.
    const bbbId = bbb.json().id;
    const patch = (isActive: boolean) =>
      h.app.inject({ method: 'PATCH', url: `/api/monitors/${bbbId}`, headers: authHeader(BOB), payload: { isActive } });
    expect((await patch(false)).statusCode).toBe(200);
    expect((await create(h, ALICE, { symbol: 'CCC' })).statusCode).toBe(201);
    expect((await patch(true)).statusCode).toBe(409);
    await h.service.stop();
  });
});

describe('history warm-up', () => {
  function countingAdapter(fail: boolean) {
    const sim = new SimulatedFeedAdapter({ tickMs: 60_000, volatility: 0.0005, random: seeded(7) });
    const calls = { n: 0 };
    const adapter = Object.assign(Object.create(sim), {
      fetchHistoricalCandles: async (...args: Parameters<typeof sim.fetchHistoricalCandles>) => {
        if (args[2] === TAPE_CANDLES) return []; // chart history seeds are tested in chart.test.ts
        calls.n++;
        if (fail) throw new Error('unknown symbol');
        return sim.fetchHistoricalCandles(...args);
      },
    }) as SimulatedFeedAdapter;
    return { adapter, calls };
  }

  it('shares one vendor fetch between users on the same pair', async () => {
    const repo = new Repo(openDb(':memory:'));
    const push = new PushService(repo, { subject: 'mailto:test@example.com', ...vapid }, quiet);
    const { adapter, calls } = countingAdapter(false);
    const service = new MonitorService({ repo, adapter, push, log: quiet });
    await service.start();
    service.createRule(ALICE, { symbol: 'XAUUSD', timeframe: '1h' });
    service.createRule(BOB, { symbol: 'XAUUSD', timeframe: '1h' });
    await new Promise((r) => setTimeout(r, 20));
    expect(calls.n).toBe(1);
    await service.stop();
  });

  it('times out a hung history fetch so later warm-ups can retry', async () => {
    vi.useFakeTimers();
    try {
      const repo = new Repo(openDb(':memory:'));
      const push = new PushService(repo, { subject: 'mailto:test@example.com', ...vapid }, quiet);
      const sim = new SimulatedFeedAdapter({ tickMs: 60_000, volatility: 0.0005, random: seeded(7) });
      let calls = 0;
      const adapter = Object.assign(Object.create(sim), {
        fetchHistoricalCandles: (_s: string, _tf: string, limit: number) =>
          limit === TAPE_CANDLES ? Promise.resolve([]) : ++calls === 1 ? new Promise<never>(() => {}) : sim.fetchHistoricalCandles('XAUUSD', '1h', 25),
      }) as SimulatedFeedAdapter;
      const service = new MonitorService({ repo, adapter, push, log: quiet, warmupRetryMs: 1000 });
      await service.start();
      service.createRule(ALICE, { symbol: 'XAUUSD', timeframe: '1h' });
      await vi.advanceTimersByTimeAsync(25_000); // 20s timeout, then 1s retry
      expect(calls).toBe(2);
      await service.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('backs off exponentially when history keeps failing', async () => {
    vi.useFakeTimers();
    try {
      const repo = new Repo(openDb(':memory:'));
      const push = new PushService(repo, { subject: 'mailto:test@example.com', ...vapid }, quiet);
      const { adapter, calls } = countingAdapter(true);
      const service = new MonitorService({ repo, adapter, push, log: quiet, warmupRetryMs: 1000 });
      await service.start();
      service.createRule(ALICE, { symbol: 'NOPE', timeframe: '1h' });
      // Retries at +1s, +2s, +4s, +8s: 5 calls in 15s (a fixed 1s retry would make 16).
      await vi.advanceTimersByTimeAsync(15_000);
      expect(calls.n).toBe(5);
      await service.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('per-user Bollinger settings', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await harness();
  });
  afterEach(async () => {
    await h.app.close();
  });

  it('defaults to 20 / 2σ / 85% and accepts custom values', async () => {
    const def = (await create(h, ALICE)).json<MonitorView>();
    expect(def).toMatchObject({ bbPeriod: 20, bbStdDev: 2, reversionPct: 0.85 });

    const custom = (await create(h, BOB, { bbPeriod: 10, bbStdDev: 1.5, reversionPct: 0.6 })).json<MonitorView>();
    expect(custom).toMatchObject({ bbPeriod: 10, bbStdDev: 1.5, reversionPct: 0.6 });
  });

  it('rejects out-of-range or non-integer settings with 400', async () => {
    for (const bad of [{ bbPeriod: 4 }, { bbPeriod: 101 }, { bbPeriod: 20.5 }, { bbStdDev: 0.4 }, { bbStdDev: 4.5 }, { reversionPct: 1.5 }]) {
      expect((await create(h, ALICE, bad)).statusCode, JSON.stringify(bad)).toBe(400);
    }
    expect(h.service.listMonitors(ALICE)).toEqual([]);
  });

  it('changing the bands restarts the rule from NEUTRAL with a fresh window', async () => {
    const id = (await create(h, ALICE)).json<MonitorView>().id;
    await waitForReady(h.service, ALICE, id, 2350);
    h.service.simulatePrice(ALICE, { symbol: 'XAUUSD', timeframe: '4h', price: 1850 });
    expect(h.service.listMonitors(ALICE)[0].fsmState).toBe('ARMED_LOWER');

    const res = await h.app.inject({
      method: 'PATCH',
      url: `/api/monitors/${id}`,
      headers: authHeader(ALICE),
      payload: { bbPeriod: 30, bbStdDev: 2.5 },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json<MonitorView>()).toMatchObject({ bbPeriod: 30, bbStdDev: 2.5, fsmState: 'NEUTRAL', ready: false });
    expect(h.repo.getRule(id)).toMatchObject({ bbPeriod: 30, bbStdDev: 2.5, fsmState: 'NEUTRAL' });
  });

  it('applies none of a patch when one field is invalid', async () => {
    const id = (await create(h, ALICE)).json<MonitorView>().id;
    const res = await h.app.inject({
      method: 'PATCH',
      url: `/api/monitors/${id}`,
      headers: authHeader(ALICE),
      payload: { reversionPct: 0.5, bbPeriod: 2 },
    });
    expect(res.statusCode).toBe(400);
    expect(h.repo.getRule(id)?.reversionPct).toBe(0.85);
  });
});

describe('push delivery is per user', () => {
  afterEach(() => vi.restoreAllMocks());

  it('sends only to the devices of the user it is addressed to', async () => {
    const repo = new Repo(openDb(':memory:'));
    repo.upsertSubscription({ id: 's1', userId: ALICE, endpoint: FCM('alice'), p256dh: 'a', auth: 'a', userAgent: null });
    repo.upsertSubscription({ id: 's2', userId: BOB, endpoint: FCM('bob'), p256dh: 'b', auth: 'b', userAgent: null });
    const send = vi.spyOn(webpush, 'sendNotification').mockResolvedValue({ statusCode: 201, body: '', headers: {} });
    const push = new PushService(repo, { subject: 'mailto:test@example.com', ...vapid }, quiet);

    const result = await push.dispatch(ALICE, buildTestPayload(1));

    expect(result.sent).toBe(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toMatchObject({ endpoint: FCM('alice') });
  });

  it('retries once on a transient push-service error, but not on a permanent one', async () => {
    const repo = new Repo(openDb(':memory:'));
    repo.upsertSubscription({ id: 's1', userId: ALICE, endpoint: FCM('alice'), p256dh: 'a', auth: 'a', userAgent: null });
    const send = vi
      .spyOn(webpush, 'sendNotification')
      .mockRejectedValueOnce(Object.assign(new Error('busy'), { statusCode: 503 }))
      .mockResolvedValueOnce({ statusCode: 201, body: '', headers: {} });
    const push = new PushService(repo, { subject: 'mailto:test@example.com', ...vapid }, quiet, 0);

    expect(await push.dispatch(ALICE, buildTestPayload(1))).toEqual({ sent: 1, failed: 0, pruned: 0 });
    expect(send).toHaveBeenCalledTimes(2);

    send.mockReset().mockRejectedValue(Object.assign(new Error('bad'), { statusCode: 400 }));
    expect(await push.dispatch(ALICE, buildTestPayload(2))).toEqual({ sent: 0, failed: 1, pruned: 0 });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("an alert fires to its owner's devices only", async () => {
    const h = await harness({ debug: true });
    h.repo.upsertSubscription({ id: 's1', userId: ALICE, endpoint: FCM('alice'), p256dh: 'a', auth: 'a', userAgent: null });
    h.repo.upsertSubscription({ id: 's2', userId: BOB, endpoint: FCM('bob'), p256dh: 'b', auth: 'b', userAgent: null });
    const send = vi.spyOn(webpush, 'sendNotification').mockResolvedValue({ statusCode: 201, body: '', headers: {} });

    const id = (await create(h, ALICE)).json<MonitorView>().id;
    await waitForReady(h.service, ALICE, id, 2350);
    h.service.simulatePrice(ALICE, { symbol: 'XAUUSD', timeframe: '4h', price: 1850 });
    h.service.simulatePrice(ALICE, { symbol: 'XAUUSD', timeframe: '4h', price: 2850 });
    await new Promise((r) => setTimeout(r, 20));

    expect(send).toHaveBeenCalledTimes(3); // lower touch, bullish reversion, upper touch
    for (const [sub] of send.mock.calls) expect(sub).toMatchObject({ endpoint: FCM('alice') });
    await h.app.close();
  });

  it("one user cannot remove another user's device", async () => {
    const h = await harness();
    h.repo.upsertSubscription({ id: 's1', userId: ALICE, endpoint: FCM('alice'), p256dh: 'a', auth: 'a', userAgent: null });
    const res = await h.app.inject({
      method: 'DELETE',
      url: '/api/subscriptions',
      headers: authHeader(BOB),
      payload: { endpoint: FCM('alice') },
    });
    expect(res.json()).toEqual({ removed: false });
    expect(h.repo.listSubscriptionsFor(ALICE)).toHaveLength(1);
    await h.app.close();
  });
});

describe('debug route and rate limit', () => {
  it('does not expose simulate-price unless enabled', async () => {
    const h = await harness();
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/debug/simulate-price',
      headers: authHeader(ALICE),
      payload: { symbol: 'XAUUSD', timeframe: '4h', price: 2000 },
    });
    expect(res.statusCode).toBe(404);
    await h.app.close();
  });

  it('rate limits each user separately', async () => {
    const h = await harness({ rateLimitPerMin: 3 });
    const hit = async (user: string) =>
      (await h.app.inject({ method: 'GET', url: '/api/monitors', headers: authHeader(user) })).statusCode;
    expect([await hit(ALICE), await hit(ALICE), await hit(ALICE), await hit(ALICE)]).toEqual([200, 200, 200, 429]);
    expect(await hit(BOB)).toBe(200); // same IP, different user: not throttled by Alice's traffic
    await h.app.close();
  });
});

/** A Clerk-style RS256 session token (`cat` = Clerk's session-token category) signed with a local key, so verification runs without the network. */
function signedSessionToken(claims: Record<string, unknown>) {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: 'RS256', typ: 'JWT', kid: 'ins_test', cat: 'cl_B7d4PD111AAA' })}.${b64({
    iss: 'https://example.clerk.accounts.dev', sid: 'sess_test', iat: now, nbf: now - 5, exp: now + 60, ...claims,
  })}`;
  const sig = rsaSign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url');
  return { token: `${body}.${sig}`, jwtKey: publicKey.export({ type: 'spki', format: 'pem' }).toString() };
}

describe('Clerk token handling', () => {
  const silenced = () => vi.spyOn(console, 'warn').mockImplementation(() => {});
  afterEach(() => vi.restoreAllMocks());

  it('accepts a valid session token and returns its user id', async () => {
    const { token, jwtKey } = signedSessionToken({ sub: 'user_alice', azp: 'https://app.example.com' });
    const verifier = new ClerkAuthVerifier('sk_test_dummy', ['https://app.example.com'], jwtKey);
    expect(await verifier.verify(token)).toBe('user_alice');
  });

  it('rejects a token issued for another origin (azp)', async () => {
    silenced();
    const { token, jwtKey } = signedSessionToken({ sub: 'user_alice', azp: 'https://evil.example.com' });
    expect(await new ClerkAuthVerifier('sk_test_dummy', ['https://app.example.com'], jwtKey).verify(token)).toBeNull();
  });

  it('rejects an expired token', async () => {
    silenced();
    const past = Math.floor(Date.now() / 1000) - 3600;
    const { token, jwtKey } = signedSessionToken({ sub: 'user_alice', iat: past, nbf: past, exp: past + 60 });
    expect(await new ClerkAuthVerifier('sk_test_dummy', undefined, jwtKey).verify(token)).toBeNull();
  });

  it('rejects a token signed with a different key', async () => {
    silenced();
    const { token } = signedSessionToken({ sub: 'user_alice' });
    const { jwtKey: otherKey } = signedSessionToken({ sub: 'x' });
    expect(await new ClerkAuthVerifier('sk_test_dummy', undefined, otherKey).verify(token)).toBeNull();
  });

  it('rejects a malformed token without calling the network', async () => {
    silenced();
    expect(await new ClerkAuthVerifier('sk_test_dummy').verify('not-a-jwt')).toBeNull();
  });

  it('requires a secret key', () => {
    expect(() => new ClerkAuthVerifier('')).toThrow();
  });

  it('parses only well-formed bearer headers', () => {
    expect(bearerToken('Bearer abc.def')).toBe('abc.def');
    expect(bearerToken('bearer abc')).toBe('abc');
    expect(bearerToken('Basic abc')).toBeNull();
    expect(bearerToken('Bearer')).toBeNull();
    expect(bearerToken(undefined)).toBeNull();
  });
});

describe('upgrade from the single-user database', () => {
  let dir: string;
  let path: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'bandalert-'));
    path = join(dir, 'legacy.db');
    const old = new Database(path);
    old.pragma('foreign_keys = ON');
    old.exec(`
      CREATE TABLE push_subscriptions (id TEXT PRIMARY KEY, endpoint TEXT UNIQUE NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, user_agent TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP);
      CREATE TABLE monitor_rules (id TEXT PRIMARY KEY, symbol TEXT NOT NULL, timeframe TEXT NOT NULL, bb_period INTEGER NOT NULL DEFAULT 20, bb_std_dev REAL NOT NULL DEFAULT 2.0, reversion_pct REAL NOT NULL DEFAULT 0.85, fsm_state TEXT NOT NULL DEFAULT 'NEUTRAL', last_armed_price REAL, last_triggered_at DATETIME, is_active INTEGER NOT NULL DEFAULT 1, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, UNIQUE(symbol, timeframe));
      CREATE TABLE alert_history (id TEXT PRIMARY KEY, rule_id TEXT NOT NULL, symbol TEXT NOT NULL, timeframe TEXT NOT NULL, direction TEXT NOT NULL, reversion_pct REAL NOT NULL, trigger_price REAL NOT NULL, upper_band REAL NOT NULL, middle_band REAL NOT NULL, lower_band REAL NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(rule_id) REFERENCES monitor_rules(id) ON DELETE CASCADE);
      INSERT INTO monitor_rules (id, symbol, timeframe, reversion_pct, fsm_state, last_armed_price) VALUES ('r1', 'XAUUSD', '5m', 0.7, 'ARMED_LOWER', 1900);
      INSERT INTO alert_history (id, rule_id, symbol, timeframe, direction, reversion_pct, trigger_price, upper_band, middle_band, lower_band) VALUES ('a1', 'r1', 'XAUUSD', '5m', 'BULL_REVERSION', 0.7, 1950, 2000, 1960, 1920);
      INSERT INTO push_subscriptions (id, endpoint, p256dh, auth) VALUES ('s1', 'https://fcm.googleapis.com/fcm/send/old', 'p', 'a');
    `);
    old.close();
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('assigns existing rows to the legacy owner and keeps the alert history', () => {
    const repo = new Repo(openDb(path, { legacyOwnerId: 'user_owner' }));
    expect(repo.getRule('r1')).toMatchObject({ userId: 'user_owner', reversionPct: 0.7, fsmState: 'ARMED_LOWER', lastArmedPrice: 1900 });
    expect(repo.listAlerts('user_owner', 10)).toHaveLength(1); // cascade must not have wiped it during the rebuild
    expect(repo.listSubscriptionsFor('user_owner')).toHaveLength(1);
    expect(repo.listAlerts(BOB, 10)).toEqual([]);
  });

  it('is idempotent, and lets other users reuse the same symbol and timeframe afterwards', () => {
    openDb(path, { legacyOwnerId: 'user_owner' }).close();
    const repo = new Repo(openDb(path, { legacyOwnerId: 'someone_else' }));
    expect(repo.getRule('r1')?.userId).toBe('user_owner');
    repo.insertRule({ id: 'r2', userId: BOB, symbol: 'XAUUSD', timeframe: '5m', bbPeriod: 20, bbStdDev: 2, reversionPct: 0.85 });
    expect(repo.listRules()).toHaveLength(2);
  });
});
