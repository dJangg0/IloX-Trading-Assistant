import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildApp } from './app.js';
import { ClerkAuthVerifier } from './auth.js';
import { SimulatedFeedAdapter } from './adapters/simulatedFeedAdapter.js';
import { CustomFeedAdapter } from './adapters/customFeedAdapter.js';
import { SiftingFeedAdapter } from './adapters/siftingFeedAdapter.js';
import { ChartService } from './chartService.js';
import { ConfigError, loadConfig, type Config } from './config.js';
import { openDb, Repo, type Db } from './db.js';
import { startKeepAlive } from './keepAlive.js';
import { MonitorService } from './monitorService.js';
import { PushService } from './pushService.js';
import type { IMarketFeedAdapter } from './types/market.js';

// Node 22: load server/.env into process.env when present (no dotenv dependency).
const envFile = resolve(process.cwd(), '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

function createAdapter(config: Config): IMarketFeedAdapter {
  if (config.feedAdapter === 'custom') return new CustomFeedAdapter();
  if (config.feedAdapter === 'sifting') return new SiftingFeedAdapter({ apiKey: config.siftingApiKey });
  return new SimulatedFeedAdapter({ tickMs: config.sim.tickMs, volatility: config.sim.volatility });
}

async function main(): Promise<void> {
  const config = loadConfig();
  const db: Db = openDb(config.dbPath, { legacyOwnerId: config.legacyOwnerId });
  const repo = new Repo(db);
  const push = new PushService(repo, config.vapid);
  const adapter = createAdapter(config);
  if (config.feedAdapter === 'sifting' && config.allowedSymbols.length === 0) {
    console.warn('[config] ALLOWED_SYMBOLS is unset: any user can fill the vendor live-symbol slots with unknown symbols');
  }
  const service = new MonitorService({
    repo,
    adapter,
    push,
    allowedSymbols: config.allowedSymbols,
    maxLiveSymbols: config.maxLiveSymbols,
    // Every strategy screen charts gold, so stream it even before anyone adds a monitor.
    alwaysLive: ['XAUUSD'],
  });
  const chart = new ChartService({ adapter, repo, live: (userId, symbol, tf) => service.liveFor(userId, symbol, tf) });

  await service.start();

  const app = await buildApp({
    service,
    chart,
    repo,
    push,
    auth: new ClerkAuthVerifier(config.clerkSecretKey, config.clerkAuthorizedParties),
    enableDebugRoutes: config.enableDebugRoutes,
    vapidPublicKey: config.vapid.publicKey,
    extraPushHosts: config.extraPushHosts,
    corsOrigins: config.corsOrigins,
    staticDir: config.staticDir,
    logger: true,
  });

  await app.listen({ port: config.port, host: config.host });
  console.log(
    `BandAlert server on http://${config.host}:${config.port} · feed=${config.feedAdapter} · db=${config.dbPath}` +
      (config.staticDir ? ` · serving ${config.staticDir}` : ''),
  );

  const stopKeepAlive = config.keepAlive ? startKeepAlive(config.keepAlive) : () => {};

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`${signal} received, shutting down`);
    stopKeepAlive();
    try {
      await service.stop(); // adapter.disconnect()
      await app.close();
      db.pragma('wal_checkpoint(TRUNCATE)');
      db.close();
    } catch (err) {
      console.error('error during shutdown', err);
      process.exitCode = 1;
    } finally {
      process.exit(process.exitCode ?? 0);
    }
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err: unknown) => {
  if (err instanceof ConfigError) {
    console.error(`Config error: ${err.message}`);
  } else {
    console.error(err);
  }
  process.exit(1);
});
