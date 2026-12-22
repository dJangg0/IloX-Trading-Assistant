import type {
  AlertView,
  ChartResponse,
  DispatchResult,
  Health,
  MonitorView,
  SignalDto,
  StrategyId,
  StrategyMeta,
  Timeframe,
} from './types';

type TokenGetter = () => Promise<string | null>;
let getToken: TokenGetter = async () => null;

/** Wired to Clerk's `getToken` once the user is signed in. Tokens are short-lived, so one is fetched per request. */
export function setTokenGetter(fn: TokenGetter): void {
  getToken = fn;
}

/** The three strategy settings each user controls per monitor. */
export interface MonitorSettingsInput {
  reversionPct?: number;
  bbPeriod?: number;
  bbStdDev?: number;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** Public routes (health, VAPID key) are called without the token. */
  public?: boolean;
}

async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (!opts.public) {
    const token = await getToken();
    if (!token) throw new ApiError(401, 'Sign in to continue');
    headers['Authorization'] = `Bearer ${token}`;
  }

  const res = await fetch(path, {
    method: opts.method ?? 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });

  if (res.status === 204) return undefined as T;

  const data: unknown = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = (data as { error?: string }).error ?? `Request failed (${res.status})`;
    throw new ApiError(res.status, message);
  }
  return data as T;
}

export const api = {
  health: () => request<Health>('/api/health', { public: true }),
  vapidPublicKey: () => request<{ publicKey: string }>('/api/vapid-public-key', { public: true }),
  monitors: () => request<MonitorView[]>('/api/monitors'),
  alerts: (limit = 50) => request<AlertView[]>(`/api/alerts?limit=${limit}`),
  getStrategies: () => request<{ strategies: StrategyMeta[] }>('/api/strategies').then((r) => r.strategies),
  getSignals: ({ ruleId, limit = 50 }: { ruleId?: string; limit?: number } = {}) =>
    request<{ signals: SignalDto[] }>(
      `/api/signals?limit=${limit}${ruleId ? `&ruleId=${encodeURIComponent(ruleId)}` : ''}`,
    ).then((r) => r.signals),
  chart: (symbol: string, timeframe: Timeframe, limit = 200) =>
    request<ChartResponse>(`/api/chart?symbol=${encodeURIComponent(symbol)}&timeframe=${timeframe}&limit=${limit}`),

  subscribe: (sub: { endpoint: string; keys: { p256dh: string; auth: string } }) =>
    request<{ subscribed: boolean }>('/api/subscriptions', { method: 'POST', body: sub }),
  unsubscribe: (endpoint: string) =>
    request<{ removed: boolean }>('/api/subscriptions', { method: 'DELETE', body: { endpoint } }),

  createMonitor: (
    input: MonitorSettingsInput & {
      symbol: string;
      timeframe: Timeframe;
      strategy?: StrategyId;
      params?: Record<string, unknown>;
    },
  ) =>
    request<MonitorView>('/api/monitors', { method: 'POST', body: input }),
  updateMonitor: (id: string, patch: MonitorSettingsInput & { isActive?: boolean }) =>
    request<MonitorView>(`/api/monitors/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch }),
  deleteMonitor: (id: string) =>
    request<void>(`/api/monitors/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  sendTest: () => request<DispatchResult>('/api/notifications/test', { method: 'POST' }),
};
