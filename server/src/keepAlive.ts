/**
 * Self-ping to keep a Render free-tier service awake.
 *
 * Render spins a free web service down after 15 minutes without *inbound* HTTP traffic. Its own health checks
 * and our outbound market-feed connection don't count. Requesting our own public URL goes through Render's
 * edge, so it counts as inbound traffic and resets the idle timer.
 *
 * Note: this only keeps an already-running instance awake. It can't wake a sleeping one (nothing runs then).
 */

export interface KeepAliveOptions {
  /** Public base URL of this service, e.g. https://bandalert.onrender.com */
  baseUrl: string;
  intervalMs: number;
  fetchFn?: typeof fetch;
  log?: Pick<Console, 'info' | 'warn'>;
  timeoutMs?: number;
}

export function startKeepAlive(opts: KeepAliveOptions): () => void {
  const fetchFn = opts.fetchFn ?? fetch;
  const log = opts.log ?? console;
  const url = new URL('/api/health', opts.baseUrl).toString();
  const timeoutMs = opts.timeoutMs ?? 30_000;

  const ping = async (): Promise<void> => {
    try {
      const res = await fetchFn(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) log.warn(`[keepalive] ${url} -> HTTP ${res.status}`);
    } catch (err) {
      log.warn(`[keepalive] ${url} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const timer = setInterval(() => void ping(), opts.intervalMs);
  timer.unref(); // never keep the process alive on its own (clean shutdown)
  log.info(`[keepalive] pinging ${url} every ${Math.round(opts.intervalMs / 60_000)} min`);
  return () => clearInterval(timer);
}
