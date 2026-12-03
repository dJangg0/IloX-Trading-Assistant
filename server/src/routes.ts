import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Repo } from './db.js';
import type { ChartService } from './chartService.js';
import { HttpError } from './errors.js';
import { normalizeSymbol, type MonitorService } from './monitorService.js';
import { buildTestPayload, type PushService } from './pushService.js';
import { TIMEFRAMES, type Timeframe } from './types/market.js';

export interface RouteDeps {
  service: MonitorService;
  chart: ChartService;
  repo: Repo;
  push: PushService;
  adminToken: string;
  vapidPublicKey: string;
  /** Extra push-service hostnames (exact or `.suffix` match) accepted besides the built-in browser vendors. */
  extraPushHosts?: string[];
}

/** Routes reachable without the token: liveness probe and the (inherently public) VAPID key. */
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

/** Protects `Admin` endpoints (handoff §6.2). The token is compared via SHA-256 digests in constant time. */
function requireAdmin(expected: string) {
  const expectedDigest = createHash('sha256').update(expected).digest();
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const header = req.headers['x-admin-token'];
    if (typeof header !== 'string' || header.length === 0) {
      return reply.code(401).send({ error: 'X-Admin-Token header required' });
    }
    const digest = createHash('sha256').update(header).digest();
    if (!timingSafeEqual(digest, expectedDigest)) {
      return reply.code(403).send({ error: 'invalid admin token' });
    }
  };
}

export function registerRoutes(app: FastifyInstance, deps: RouteDeps): void {
  const { service, repo, push } = deps;
  const pushHosts = [...DEFAULT_PUSH_HOSTS, ...(deps.extraPushHosts ?? [])];

  // Single-user app: every /api route needs the admin token except the public ones above.
  const guard = requireAdmin(deps.adminToken);
  app.addHook('onRequest', async (req, reply) => {
    const path = req.url.split('?')[0];
    if (!path.startsWith('/api/') || PUBLIC_PATHS.has(path)) return;
    return guard(req, reply);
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
    async (req) => ({ removed: repo.deleteSubscriptionByEndpoint(req.body.endpoint) > 0 }),
  );

  app.get('/api/monitors', async () => service.listMonitors());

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
      try {
        return await deps.chart.getChart(symbol, req.query.timeframe, req.query.limit ?? 200);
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
    async (req) => service.listAlerts(req.query.limit ?? 50),
  );

  // ---- Admin ----------------------------------------------------------------

  app.post<{ Body: { symbol: string; timeframe: Timeframe; reversionPct?: number } }>(
    '/api/monitors',
    {
      schema: {
        body: {
          type: 'object',
          required: ['symbol', 'timeframe'],
          properties: {
            symbol: { type: 'string', minLength: 1, maxLength: 40 },
            timeframe: { type: 'string', enum: TIMEFRAME_ENUM },
            reversionPct: { type: 'number' },
          },
        },
      },
    },
    async (req, reply) => reply.code(201).send(service.createRule(req.body)),
  );

  app.patch<{ Params: { id: string }; Body: { reversionPct?: number; isActive?: boolean } }>(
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
          },
        },
      },
    },
    async (req) => service.updateRule(req.params.id, req.body),
  );

  app.delete<{ Params: { id: string } }>('/api/monitors/:id', async (req, reply) => {
    service.deleteRule(req.params.id);
    return reply.code(204).send();
  });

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
    async (req) => service.simulatePrice(req.body),
  );

  app.post('/api/notifications/test', async () => push.dispatch(buildTestPayload(Date.now())));
}

