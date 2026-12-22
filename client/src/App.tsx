import { UserButton, useAuth } from '@clerk/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AddMonitorForm } from './components/AddMonitorForm';
import { AlertHistory } from './components/AlertHistory';
import { ChartPanel } from './components/ChartPanel';
import { ToastStack } from './components/ToastStack';
import { InstallCard } from './components/InstallCard';
import { IosInstallGuide } from './components/IosInstallGuide';
import { MonitorCard } from './components/MonitorCard';
import { PushSetupCard } from './components/PushSetupCard';
import { StrategyGuide } from './components/StrategyGuide';
import { Landing } from './landing/Landing';
import { ApiError, api, setTokenGetter } from './lib/api';
import { findNewAlerts, signalToast, toToast, type ToastData } from './lib/alerts';
import { playAlertChime } from './lib/sound';
import { requiresHomeScreenInstall } from './lib/push';
import { strategyLabel } from './lib/strategy';
import {
  TIMEFRAMES,
  type AlertView,
  type MonitorView,
  type SignalDto,
  type StrategyMeta,
  type Timeframe,
} from './lib/types';

// Commodity codes from the Sifting docs, offered as suggestions in the chart's symbol box.
const SUGGESTED_SYMBOLS = ['XAUUSD', 'XAGUSD', 'XCUUSD', 'USOUSD', 'NATGAS'];

const POLL_MS = 2_000;
const MAX_TOASTS = 3;

/** Chart selection can come from the URL (?symbol=XAUUSD&tf=1m) so a view can be bookmarked or shared. */
function initialChart(): { symbol: string; timeframe: Timeframe } {
  const params = new URLSearchParams(window.location.search);
  const symbol = params.get('symbol')?.trim().toUpperCase();
  const tf = params.get('tf') as Timeframe | null;
  return {
    symbol: symbol && /^[A-Z0-9][A-Z0-9._/-]{0,19}$/.test(symbol) ? symbol : 'XAUUSD',
    timeframe: tf && (TIMEFRAMES as readonly string[]).includes(tf) ? tf : '5m',
  };
}

/** Auth gate: signed-out visitors see the marketing page; data is only requested after sign-in. */
export function App() {
  const { isLoaded, isSignedIn } = useAuth();
  if (!isLoaded) {
    return (
      <div className="shell">
        <p className="muted">Loading…</p>
      </div>
    );
  }
  return isSignedIn ? <Dashboard /> : <Landing />;
}

function Dashboard() {
  const { getToken } = useAuth();
  // Set during render so the very first poll already carries the session token.
  setTokenGetter(() => getToken());
  const [monitors, setMonitors] = useState<MonitorView[]>([]);
  const [alerts, setAlerts] = useState<AlertView[]>([]);
  const [signals, setSignals] = useState<SignalDto[]>([]);
  const [strategies, setStrategies] = useState<StrategyMeta[]>([]);
  // Read inside the polling callback, which is created once.
  const strategiesRef = useRef<StrategyMeta[]>([]);
  const [toasts, setToasts] = useState<ToastData[]>([]);
  // null until the first load. Alerts already in history at load time must not pop up.
  const seenAlerts = useRef<Set<string> | null>(null);
  const seenSignals = useRef<Set<string> | null>(null);
  const [online, setOnline] = useState<boolean | null>(null);
  // True when the server rejected the session (e.g. it expired): Clerk renews it, so the next poll recovers.
  const [locked, setLocked] = useState(false);
  const [initial] = useState(initialChart);
  const [chartSymbol, setChartSymbol] = useState(initial.symbol);
  const [chartTimeframe, setChartTimeframe] = useState<Timeframe>(initial.timeframe);
  // Computed once: the install prompt only applies while the page is a regular iOS Safari tab.
  const [needsInstall] = useState(() => requiresHomeScreenInstall());

  const refresh = useCallback(async () => {
    try {
      const [m, a, sig] = await Promise.all([api.monitors(), api.alerts(50), api.getSignals({ limit: 50 })]);
      setMonitors(m);
      setAlerts(a);
      setSignals(sig);
      setOnline(true);
      setLocked(false);

      const newToasts: ToastData[] = [];
      if (seenAlerts.current === null) {
        seenAlerts.current = new Set(a.map((x) => x.id));
      } else {
        const fresh = findNewAlerts(seenAlerts.current, a);
        for (const x of fresh) seenAlerts.current.add(x.id);
        newToasts.push(...fresh.map(toToast));
      }
      if (seenSignals.current === null) {
        seenSignals.current = new Set(sig.map((x) => x.id));
      } else {
        const fresh = findNewAlerts(seenSignals.current, sig);
        for (const x of fresh) seenSignals.current.add(x.id);
        // Missed signals were never pushed (the rule was met too long ago), so they do not pop up either.
        for (const x of fresh) if (!x.missed) newToasts.push(signalToast(x, strategyLabel(x.strategy, strategiesRef.current)));
      }
      if (newToasts.length > 0) {
        setToasts((prev) => [...newToasts, ...prev].slice(0, MAX_TOASTS));
        playAlertChime();
      }
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        // The server answered, so it is online; the session was rejected.
        setOnline(true);
        setLocked(true);
        setMonitors([]);
        setAlerts([]);
        setSignals([]);
      } else {
        setOnline(false);
      }
    }
  }, []);

  useEffect(() => {
    // Picker metadata; if it fails, only Bollinger Reversion is offered.
    api
      .getStrategies()
      .then((list) => {
        strategiesRef.current = list;
        setStrategies(list);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), POLL_MS);
    // Refresh immediately when the PWA returns to the foreground.
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh]);

  const dismissToast = useCallback((id: string) => setToasts((prev) => prev.filter((t) => t.id !== id)), []);

  const symbolOptions = [...new Set([...monitors.map((m) => m.symbol), ...SUGGESTED_SYMBOLS])];

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <img className="brand__logo" src="/logo.png" alt="" width={44} height={44} />
          <div>
            <h1>BandAlert</h1>
            <p className="muted small">Bollinger reversion monitor</p>
          </div>
        </div>
        <div className="topbar__right">
          <span className={`conn ${online === false ? 'conn--down' : online ? 'conn--up' : ''}`}>
            {online === null ? 'Connecting…' : online ? 'Server online' : 'Server unreachable'}
          </span>
          <UserButton />
        </div>
      </header>

      {locked && (
        <p className="card muted" role="alert">
          Your session expired or was rejected. Reload the page or sign in again.
        </p>
      )}

      <ToastStack toasts={toasts} onDismiss={dismissToast} />

      {/* Main column + sidebar on desktop; a single column (in mobile order) below 1024px. */}
      <div className="layout">
        <div className="layout__main">
          <ChartPanel
            symbols={symbolOptions}
            monitors={monitors}
            signals={signals}
            symbol={chartSymbol}
            timeframe={chartTimeframe}
            onSymbolChange={setChartSymbol}
            onTimeframeChange={setChartTimeframe}
          />

          <section className="monitors" aria-label="Monitors">
            {monitors.length === 0 && online !== false && (
              <p className="muted">No monitors yet. Add one with the Add monitor form.</p>
            )}
            {monitors.map((m) => (
              <MonitorCard
                key={m.id}
                monitor={m}
                signals={signals}
                strategies={strategies}
                onChanged={() => void refresh()}
              />
            ))}
          </section>

          <AlertHistory alerts={alerts} signals={signals} strategies={strategies} />
        </div>

        <div className="layout__side">
          <InstallCard />
          {needsInstall ? <IosInstallGuide /> : <PushSetupCard />}
          <StrategyGuide />
          <AddMonitorForm strategies={strategies} onCreated={() => void refresh()} />
        </div>
      </div>
    </div>
  );
}
