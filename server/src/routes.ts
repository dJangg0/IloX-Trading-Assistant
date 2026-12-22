import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { bearerToken, type AuthVerifier } from './auth.js';
import type { Repo } from './db.js';
import type { ChartService } from './chartService.js';
import { HttpError } from './errors.js';
import { normalizeSymbol, type MonitorService } from './monitorService.js';
import { buildTestPayload, type PushService } from './pushService.js';
import { STRATEGIES } from './strategies/registry.js';
import { TIMEFRAMES, type Timeframe } from './types/market.js';

export interface RouteDeps {
  service: MonitorService;
  chart: ChartService;
  repo: Repo;
  push: PushService;
  auth: AuthVerifier;
  /** Exposes /api/debug/simulate-price (injects a fake price into the caller's own monitor). Off in production. */
  enableDebugRoutes?: boolean;
  vapidPublicKey: string;
  /** Extra push-service hostnames (exact or `.suffix` match) accepted besides the built-in browser vendors. */
  extraPushHosts?: string[];
}

/** Routes reachable without signing in: liveness probe and the (inherently public) VAPID key. */
const PUBLIC_PATHS = new Set(['/api/health', '/api/vapid-public-key']);

/** Web Push services run by the browser vendors. Anything else is not a legitimate subscription endpoint. */
export const DEFAULT_PUSH_HOSTS = [
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  '.push.services.mozilla.com',
  '.notify.windows.com',
  'web.push.apple.com',
  '.push.apple.com',
];

export function isAllowedPushEndpoint(endpoint: string, hosts: readonly string[]): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.port !== '') return false;
  const host = url.hostname.toLowerCase();
  return hosts.some((h) => (h.startsWith('.') ? host.endsWith(h) : host === h));
}

const TIMEFRAME_ENUM = [...TIMEFRAMES];

declare module 'fastify' {
  interface FastifyRequest {
    /** Authenticated user id (Clerk `sub`); empty on public routes. */
    userId: string;
  }
}

export function registerRoutes(app: FastifyInstance, deps: RouteDeps): void {
  const { service, repo, push } = deps;
  const pushHosts = [...DEFAULT_PUSH_HOSTS, ...(deps.extraPushHosts ?? [])];

  // Multi-user: every /api route except the public ones needs a valid session. All data is scoped to req.userId.
  app.decorateRequest('userId', '');
  app.addHook('onRequest', async (req, reply) => {
    const path = req.url.split('?')[0];
    if (!path.startsWith('/api/') || PUBLIC_PATHS.has(path)) return;
    const token = bearerToken(req.headers.authorization);
    if (!token) return reply.code(401).send({ error: 'sign in required' });
    const userId = await deps.auth.verify(token);
    if (!userId) return reply.code(401).send({ error: 'invalid or expired session' });
    req.userId = userId;
  });

  // ---- Public (health, VAPID key) and token-protected routes -----------------

  app.get('/api/health', async () => service.health());

  app.get('/api/vapid-public-key', async () => ({ publicKey: deps.vapidPublicKey }));

  app.post<{
    Body: { endpoint: string; keys: { p256dh: string; auth: string } };
  }>(
    '/api/subscriptions',
    {
      schema: {
        body: {
          type: 'object',
          required: ['endpoint', 'keys'],
          properties: {
            endpoint: { type: 'string', minLength: 8, maxLength: 2048, pattern: '^https://' },
            keys: {
              type: 'object',
              required: ['p256dh', 'auth'],
              properties: {
                p256dh: { type: 'string', minLength: 1, maxLength: 256 },
                auth: { type: 'string', minLength: 1, maxLength: 256 },
              },
            },
          },
        },
      },
    },
    async (req, reply) => {
      if (!isAllowedPushEndpoint(req.body.endpoint, pushHosts)) {
        throw new HttpError(400, 'push endpoint host is not an allowed push service');
      }
      const ua = req.headers['user-agent'];
      repo.upsertSubscription({
        id: randomUUID(),
        userId: req.userId,
        endpoint: req.body.endpoint,
        p256dh: req.body.keys.p256dh,
        auth: req.body.keys.auth,
        userAgent: typeof ua === 'string' ? ua.slice(0, 512) : null,
      });
      return reply.code(201).send({ subscribed: true });
    },
  );

  app.delete<{ Body: { endpoint: string } }>(
    '/api/subscriptions',
    {
      schema: {
        body: {
          type: 'object',
          required: ['endpoint'],
          properties: { endpoint: { type: 'string', minLength: 8, maxLength: 2048 } },
        },
      },
    },
    async (req) => ({ removed: repo.deleteSubscriptionByEndpoint(req.userId, req.body.endpoint) > 0 }),
  );

  app.get('/api/monitors', async (req) => service.listMonitors(req.userId));

  app.get<{ Querystring: { symbol: string; timeframe: Timeframe; limit?: number } }>(
    '/api/chart',
    {
      schema: {
        querystring: {
          type: 'object',
          required: ['symbol', 'timeframe'],
          properties: {
            symbol: { type: 'string', minLength: 1, maxLength: 40 },
            timeframe: { type: 'string', enum: TIMEFRAME_ENUM },
            limit: { type: 'integer', minimum: 20, maximum: 500, default: 200 },
          },
        },
      },
    },
    async (req) => {
      const symbol = normalizeSymbol(req.query.symbol);
      service.assertSymbolAllowed(symbol);
      try {
        return await deps.chart.getChart(req.userId, symbol, req.query.timeframe, req.query.limit ?? 200);
      } catch (err) {
        throw new HttpError(502, `market history unavailable: ${err instanceof Error ? err.message : 'unknown error'}`);
      }
    },
  );

  app.get<{ Querystring: { limit?: number } }>(
    '/api/alerts',
    {
      schema: {
        querystring: {
          type: 'object',
          properties: { limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 } },
        },
      },
    },
    async (req) => service.listAlerts(req.userId, req.query.limit ?? 50),
  );

  app.get('/api/strategies', async () => ({
    strategies: Object.values(STRATEGIES).map((s) => ({
      id: s.id,
      label: s.label,
      experimental: s.experimental,
      timeframes: s.timeframes,
      defaults: s.defaults,
    })),
  }));

  app.get<{ Querystring: { ruleId?: string; limit?: number } }>(
    '/api/signals',
    {
      schema: {
        querystring: {
          type: 'object',
          properties: {
            ruleId: { type: 'string', minLength: 1, maxLength: 64 },
            limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 },
          },
        },
      },
    },
    async (req) => ({ signals: service.listSignals(req.userId, req.query.ruleId ?? null, req.query.limit ?? 50) }),
  );

  // ---- Monitors (per user) ----------------------------------------------------

  app.post<{
    Body: {
      symbol: string;
      timeframe?: Timeframe;
      strategy?: string;
      params?: Record<string, unknown>;
      reversionPct?: number;
      bbPeriod?: number;
      bbStdDev?: number;
    };
  }>(
    '/api/monitors',
    {
      schema: {
        body: {
          type: 'object',
          required: ['symbol'],
          properties: {
            symbol: { type: 'string', minLength: 1, maxLength: 40 },
            timeframe: { type: 'string', enum: TIMEFRAME_ENUM },
            strategy: { type: 'string', minLength: 1, maxLength: 40 },
            params: { type: 'object' },
            reversionPct: { type: 'number' },
            bbPeriod: { type: 'number' },
            bbStdDev: { type: 'number' },
          },
        },
      },
    },
    async (req, reply) => reply.code(201).send(service.createRule(req.userId, req.body)),
  );

  app.patch<{
    Params: { id: string };
    Body: { reversionPct?: number; isActive?: boolean; bbPeriod?: number; bbStdDev?: number };
  }>(
    '/api/monitors/:id',
    {
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          minProperties: 1,
          properties: {
            reversionPct: { type: 'number' },
            isActive: { type: 'boolean' },
            bbPeriod: { type: 'number' },
            bbStdDev: { type: 'number' },
          },
        },
      },
    },
    async (req) => service.updateRule(req.userId, req.params.id, req.body),
  );

  app.delete<{ Params: { id: string } }>('/api/monitors/:id', async (req, reply) => {
    service.deleteRule(req.userId, req.params.id);
    return reply.code(204).send();
  });

  if (deps.enableDebugRoutes) {
    app.post<{ Body: { symbol: string; timeframe: Timeframe; price: number } }>(
      '/api/debug/simulate-price',
      {
        schema: {
          body: {
            type: 'object',
            required: ['symbol', 'timeframe', 'price'],
            properties: {
              symbol: { type: 'string', minLength: 1, maxLength: 40 },
              timeframe: { type: 'string', enum: TIMEFRAME_ENUM },
              price: { type: 'number' },
            },
          },
        },
      },
      async (req) => service.simulatePrice(req.userId, req.body),
    );
  }

  app.post('/api/notifications/test', async (req) => push.dispatch(req.userId, buildTestPayload(Date.now())));
}

