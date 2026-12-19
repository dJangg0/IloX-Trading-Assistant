import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { DEFAULT_LEGACY_OWNER_ID } from './db.js';
import type { VapidConfig } from './pushService.js';

export type FeedAdapterName = 'simulated' | 'sifting' | 'custom';

export interface Config {
  port: number;
  host: string;
  clerkSecretKey: string;
  /** Optional allowlist of page origins accepted in the session token's `azp` claim (CLERK_AUTHORIZED_PARTIES). */
  clerkAuthorizedParties: string[];
  /** Owner of rules/alerts/subscriptions created before multi-user support. */
  legacyOwnerId: string;
  enableDebugRoutes: boolean;
  vapid: VapidConfig;
  dbPath: string;
  feedAdapter: FeedAdapterName;
  siftingApiKey: string;
  /** ALLOWED_SYMBOLS: comma-separated; empty = any symbol. */
  allowedSymbols: string[];
  /** MAX_LIVE_SYMBOLS: distinct symbols streamed at once. Defaults to Sifting's free-tier 5; 0 = unlimited. */
  maxLiveSymbols: number;
  corsOrigins: string[];
  /** Additional push-service hostnames allowed for subscriptions (comma-separated in EXTRA_PUSH_HOSTS). */
  extraPushHosts: string[];
  /** Built client to serve from the same origin (for single-tunnel HTTPS). Null when absent. */
  staticDir: string | null;
  sim: { tickMs: number; volatility: number };
  /** Self-ping target to stop Render's free tier from sleeping. Null disables it. */
  keepAlive: { baseUrl: string; intervalMs: number } | null;
}

export class ConfigError extends Error {}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const clerkSecretKey = env.CLERK_SECRET_KEY ?? '';
  if (!clerkSecretKey) {
    throw new ConfigError('CLERK_SECRET_KEY is required (Clerk Dashboard → API keys). See server/.env.example.');
  }

  const publicKey = env.VAPID_PUBLIC_KEY ?? '';
  const privateKey = env.VAPID_PRIVATE_KEY ?? '';
  if (!publicKey || !privateKey) {
    throw new ConfigError('VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are required. Run: npx web-push generate-vapid-keys');
  }

  const feedAdapter = (env.FEED_ADAPTER ?? 'simulated') as FeedAdapterName;
  if (feedAdapter !== 'simulated' && feedAdapter !== 'sifting' && feedAdapter !== 'custom') {
    throw new ConfigError(`FEED_ADAPTER must be "simulated", "sifting" or "custom", got "${feedAdapter}"`);
  }

  const siftingApiKey = env.SIFTING_API_KEY ?? '';
  if (feedAdapter === 'sifting' && !siftingApiKey) {
    throw new ConfigError('FEED_ADAPTER=sifting requires SIFTING_API_KEY');
  }

  const clientDist = resolve(process.cwd(), env.STATIC_DIR ?? '../client/dist');

  return {
    port: parseIntEnv(env.PORT, 3001, 'PORT'),
    host: env.HOST ?? '127.0.0.1',
    clerkSecretKey,
    clerkAuthorizedParties: (env.CLERK_AUTHORIZED_PARTIES ?? '').split(',').map((o) => o.trim()).filter(Boolean),
    legacyOwnerId: env.LEGACY_OWNER_ID?.trim() || DEFAULT_LEGACY_OWNER_ID,
    enableDebugRoutes: env.ENABLE_DEBUG_ROUTES === 'true',
    vapid: {
      subject: vapidSubject(env),
      publicKey,
      privateKey,
    },
    dbPath: resolve(process.cwd(), env.DB_PATH ?? './data/bandalert.db'),
    feedAdapter,
    siftingApiKey,
    allowedSymbols: (env.ALLOWED_SYMBOLS ?? '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean),
    maxLiveSymbols:
      env.MAX_LIVE_SYMBOLS === '0' ? 0 : parseIntEnv(env.MAX_LIVE_SYMBOLS, feedAdapter === 'sifting' ? 5 : 0, 'MAX_LIVE_SYMBOLS'),
    corsOrigins: (env.CORS_ORIGIN ?? 'http://localhost:5173').split(',').map((s) => s.trim()).filter(Boolean),
    extraPushHosts: (env.EXTRA_PUSH_HOSTS ?? '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean),
    staticDir: existsSync(resolve(clientDist, 'index.html')) ? clientDist : null,
    sim: {
      tickMs: parseIntEnv(env.SIM_TICK_MS, 1000, 'SIM_TICK_MS'),
      volatility: Number(env.SIM_VOLATILITY ?? 0.0005),
    },
    keepAlive: keepAliveConfig(env),
  };
}

const PLACEHOLDER_SUBJECT = 'mailto:bandalert@example.com';

/** Apple rejects placeholder subjects (403 BadJwtToken), so production must supply a real mailto:/https: contact. */
export function vapidSubject(env: NodeJS.ProcessEnv): string {
  const raw = (env.VAPID_SUBJECT ?? '').trim();
  const valid = /^(mailto:|https:\/\/)/.test(raw) && !/example\.com|localhost/i.test(raw);
  if (valid) return raw;
  if (env.NODE_ENV === 'production') {
    throw new ConfigError(
      'VAPID_SUBJECT must be a real contact starting with mailto: or https:// (not example.com/localhost); Apple rejects placeholders.',
    );
  }
  console.warn(`[config] VAPID_SUBJECT is ${raw ? 'invalid' : 'missing'}; using a placeholder. Apple push will fail until it is set.`);
  return PLACEHOLDER_SUBJECT;
}

/**
 * KEEPALIVE_URL wins; otherwise Render's automatic RENDER_EXTERNAL_URL is used, so it is on by default on Render
 * and off locally. KEEPALIVE_URL=off disables it. Interval: KEEPALIVE_INTERVAL_MIN (default 10, must be < 15).
 */
function keepAliveConfig(env: NodeJS.ProcessEnv): Config['keepAlive'] {
  const raw = (env.KEEPALIVE_URL ?? env.RENDER_EXTERNAL_URL ?? '').trim();
  if (!raw || raw.toLowerCase() === 'off') return null;
  try {
    new URL(raw);
  } catch {
    throw new ConfigError(`KEEPALIVE_URL must be an absolute URL, got "${raw}"`);
  }
  const minutes = parseIntEnv(env.KEEPALIVE_INTERVAL_MIN, 10, 'KEEPALIVE_INTERVAL_MIN');
  if (minutes >= 15) throw new ConfigError('KEEPALIVE_INTERVAL_MIN must be under 15 (Render sleeps after 15 min idle)');
  return { baseUrl: raw, intervalMs: minutes * 60_000 };
}

function parseIntEnv(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw === '') return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0) throw new ConfigError(`${name} must be a positive integer`);
  return n;
}
