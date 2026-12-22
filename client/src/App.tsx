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
import { availableScreens, initialScreen, screenFor, screenTimeframes } from './lib/screens';
import { BOLLINGER, activeSignals, strategyLabel } from './lib/strategy';
import {
  TIMEFRAMES,
  type AlertView,
  type MonitorView,
  type SignalDto,
  type StrategyId,
  type StrategyMeta,
  type Timeframe,
} from './lib/types';

// Commodity codes from the Sifting docs, offered as suggestions in the chart's symbol box.
const SUGGESTED_SYMBOLS = ['XAUUSD', 'XAGUSD', 'XCUUSD', 'USOUSD', 'NATGAS'];

const POLL_MS = 2_000;
/** The server maximum: each screen filters this list, so a busy strategy must not crowd out a quiet one. */
const SIGNALS_LIMIT = 200;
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
  // One screen per strategy. Bollinger keeps the free symbol/timeframe above; rule screens are gold-only with their own timeframe.
  const [screenId, setScreenId] = useState<StrategyId>(initialScreen);
  const [ruleTimeframes, setRuleTimeframes] = useState<Partial<Record<StrategyId, Timeframe>>>({});
  // Computed once: the install prompt only applies while the page is a regular iOS Safari tab.
  const [needsInstall] = useState(() => requiresHomeScreenInstall());

  const refresh = useCallback(async () => {
    try {
      const [m, a, sig] = await Promise.all([api.monitors(), api.alerts(50), api.getSignals({ limit: SIGNALS_LIMIT })]);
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

  const screens = availableScreens(strategies);
  const screen = screenFor(screenId);
  const meta = strategies.find((s) => s.id === screenId) ?? null;
  const isBollinger = screenId === BOLLINGER;
  const timeframes = screenTimeframes(screenId, strategies);
  const ruleTf = ruleTimeframes[screenId];
  const timeframe = isBollinger ? chartTimeframe : ruleTf && timeframes.includes(ruleTf) ? ruleTf : timeframes[0];
  const symbol = isBollinger ? chartSymbol : 'XAUUSD';
  const screenMonitors = monitors.filter((m) => m.strategy === screenId);
  const screenSignals = signals.filter((s) => s.strategy === screenId);
  const now = Date.now();

  // Keep the open screen in the URL so it survives a reload and can be shared.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (isBollinger) params.delete('strategy');
    else params.set('strategy', screenId);
    params.set('symbol', symbol);
    params.set('tf', timeframe);
    window.history.replaceState(null, '', `${window.location.pathname}?${params}`);
  }, [isBollinger, screenId, symbol, timeframe]);

  // Phones scroll the tab row: keep the open tab in view.
  useEffect(() => {
    const tab = document.getElementById(`tab-${screenId}`);
    const row = tab?.parentElement;
    if (tab && row) row.scrollTo({ left: tab.offsetLeft - (row.clientWidth - tab.offsetWidth) / 2 });
    // Re-run when the rule tabs appear (/api/strategies) and when their counts first load (they widen the tabs).
  }, [screenId, screens.length, online]);

  const onTimeframeChange = (tf: Timeframe) =>
    isBollinger ? setChartTimeframe(tf) : setRuleTimeframes((prev) => ({ ...prev, [screenId]: tf }));

  /** Arrow keys move between tabs, as in any tab list. */
  const onTabKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const i = screens.findIndex((x) => x.id === screenId);
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step || i < 0) return;
    e.preventDefault();
    const next = screens[(i + step + screens.length) % screens.length];
    setScreenId(next.id);
    document.getElementById(`tab-${next.id}`)?.focus();
  };

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <img className="brand__logo" src="/logo.png" alt="" width={44} height={44} />
          <div>
            <h1>BandAlert</h1>
            <p className="muted small">Gold strategy alerts</p>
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

      <div className="tabs" role="tablist" aria-label="Strategies" onKeyDown={onTabKey}>
        {screens.map((x) => {
          const m = strategies.find((s) => s.id === x.id);
          const inPlay = activeSignals(
            signals.filter((s) => s.strategy === x.id),
            now,
          ).length;
          const count = monitors.filter((mm) => mm.strategy === x.id).length;
          const on = x.id === screenId;
          return (
            <button
              key={x.id}
              id={`tab-${x.id}`}
              type="button"
              role="tab"
              aria-selected={on}
              aria-controls="screen"
              tabIndex={on ? 0 : -1}
              className={`tab ${on ? 'is-on' : ''}`}
              onClick={() => setScreenId(x.id)}
            >
              <span>{x.tab}</span>
              {m?.experimental && <span className="tab__exp">Exp</span>}
              {inPlay > 0 ? (
                <span className="tab__count tab__count--live" title={`${inPlay} idea${inPlay > 1 ? 's' : ''} in play`}>
                  {inPlay}
                </span>
              ) : (
                count > 0 && (
                  <span className="tab__count" title={`${count} monitor${count > 1 ? 's' : ''}`}>
                    {count}
                  </span>
                )
              )}
            </button>
          );
        })}
      </div>

      <section id="screen" className="screen" role="tabpanel" aria-labelledby={`tab-${screenId}`}>
        <div className="screen__head">
          <h2>
            {strategyLabel(screenId, strategies)}
            {!isBollinger && <span className="chip">Gold only</span>}
          </h2>
          <p className="muted small">{screen.tagline}</p>
        </div>

        {/* Main column + sidebar on desktop; a single column (in mobile order) below 1024px. */}
        <div className="layout">
          <div className="layout__main">
            <ChartPanel
              key={screenId}
              screen={screen}
              symbols={symbolOptions}
              monitors={screenMonitors}
              signals={screenSignals}
              symbol={symbol}
              symbolLocked={!isBollinger}
              timeframe={timeframe}
              timeframes={timeframes}
              onSymbolChange={setChartSymbol}
              onTimeframeChange={onTimeframeChange}
            />

            <section className="monitors" aria-label={`${screen.tab} monitors`}>
              {screenMonitors.length === 0 && online !== false && (
                <p className="muted">
                  No {strategyLabel(screenId, strategies)} monitors yet. Add one with the Add monitor form.
                </p>
              )}
              {screenMonitors.map((m) => (
                <MonitorCard
                  key={m.id}
                  monitor={m}
                  signals={screenSignals}
                  strategies={strategies}
                  onChanged={() => void refresh()}
                />
              ))}
            </section>

            <AlertHistory
              key={`history-${screenId}`}
              alerts={isBollinger ? alerts : []}
              signals={isBollinger ? [] : screenSignals}
              strategies={strategies}
            />
          </div>

          <div className="layout__side">
            <AddMonitorForm
              key={`${screenId}|${meta ? 'meta' : 'none'}`}
              strategy={screenId}
              strategies={strategies}
              timeframe={timeframe}
              onCreated={() => void refresh()}
            />
            <StrategyGuide only={screenId} />
            <InstallCard />
            {needsInstall ? <IosInstallGuide /> : <PushSetupCard />}
          </div>
        </div>
      </section>
    </div>
  );
}
