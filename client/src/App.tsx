import { UserButton, useAuth } from '@clerk/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AddMonitorForm } from './components/AddMonitorForm';
import { AlertHistory } from './components/AlertHistory';
import { ChartPanel } from './components/ChartPanel';
import { ToastStack } from './components/ToastStack';
import { InstallCard } from './components/InstallCard';
import { IosInstallGuide } from './components/IosInstallGuide';
import { LevelsCard } from './components/LevelsCard';
import { MonitorCard } from './components/MonitorCard';
import { PushSetupCard } from './components/PushSetupCard';
import { StrategyGuide } from './components/StrategyGuide';
import { StrategyPicker } from './components/StrategyPicker';
import { Landing } from './landing/Landing';
import { ApiError, api, setTokenGetter } from './lib/api';
import { findNewAlerts, signalToast, toToast, type ToastData } from './lib/alerts';
import { playAlertChime } from './lib/sound';
import { requiresHomeScreenInstall } from './lib/push';
import { availableScreens, initialScreen, screenFor, signalTimeframes, strategyStatus } from './lib/screens';
import { BOLLINGER, strategyLabel } from './lib/strategy';
import { STRATEGY_INFO, signalCandles } from './lib/strategyInfo';
import { fmtPrice } from './lib/format';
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

/** Chart selection can come from the URL (?strategy=orb&symbol=XAUUSD&tf=1m) so a view can be bookmarked or shared. */
function initialChart(): { screen: StrategyId; symbol: string; timeframe: Timeframe | null } {
  const params = new URLSearchParams(window.location.search);
  const symbol = params.get('symbol')?.trim().toUpperCase();
  const tf = params.get('tf') as Timeframe | null;
  return {
    screen: initialScreen(),
    symbol: symbol && /^[A-Z0-9][A-Z0-9._/-]{0,19}$/.test(symbol) ? symbol : 'XAUUSD',
    timeframe: tf && (TIMEFRAMES as readonly string[]).includes(tf) ? tf : null,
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
  const [chartTimeframe, setChartTimeframe] = useState<Timeframe>(initial.timeframe ?? '5m');
  // One screen per strategy. Bollinger keeps the free symbol/timeframe above; rule screens are gold-only and open on
  // their own candles, remembering a timeframe the user picks (a shared ?tf= link counts as picked).
  const [screenId, setScreenId] = useState<StrategyId>(initial.screen);
  const [ruleTimeframes, setRuleTimeframes] = useState<Partial<Record<StrategyId, Timeframe>>>(() =>
    initial.timeframe && initial.screen !== BOLLINGER ? { [initial.screen]: initial.timeframe } : {},
  );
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
  const info = STRATEGY_INFO[screenId];
  const meta = strategies.find((s) => s.id === screenId) ?? null;
  const isBollinger = screenId === BOLLINGER;
  const sigTfs = signalTimeframes(screenId, strategies);
  const timeframe = isBollinger ? chartTimeframe : (ruleTimeframes[screenId] ?? sigTfs[0]);
  const symbol = isBollinger ? chartSymbol : 'XAUUSD';
  const screenMonitors = monitors.filter((m) => m.strategy === screenId);
  const screenSignals = signals.filter((s) => s.strategy === screenId);
  const now = Date.now();
  const status = strategyStatus(screenSignals, screenMonitors, now);
  const experimental = meta?.experimental ?? info.experimental;
  // Gold price from any gold monitor: the polls already carry it, so the top bar needs no extra request.
  const goldPrice = monitors.find((m) => m.symbol === 'XAUUSD' && m.price !== null)?.price ?? null;

  // Keep the open screen in the URL so it survives a reload and can be shared.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (isBollinger) params.delete('strategy');
    else params.set('strategy', screenId);
    params.set('symbol', symbol);
    params.set('tf', timeframe);
    window.history.replaceState(null, '', `${window.location.pathname}?${params}`);
  }, [isBollinger, screenId, symbol, timeframe]);

  const onTimeframeChange = (tf: Timeframe) =>
    isBollinger ? setChartTimeframe(tf) : setRuleTimeframes((prev) => ({ ...prev, [screenId]: tf }));

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <img className="brand__logo" src="/logo.png" alt="" width={28} height={28} />
          <span className="brand__name">BandAlert</span>
        </div>
        {goldPrice !== null && (
          <span className="topbar__quote">
            <span className="muted">XAUUSD</span> <strong>{fmtPrice(goldPrice)}</strong>
          </span>
        )}
        <div className="topbar__right">
          <span className={`conn ${online === false ? 'conn--down' : online ? 'conn--up' : ''}`}>
            {online === null ? 'Connecting…' : online ? 'Online' : 'Server unreachable'}
          </span>
          <UserButton />
        </div>
      </header>

      {locked && (
        <p className="banner" role="alert">
          Your session expired or was rejected. Reload the page or sign in again.
        </p>
      )}

      <ToastStack toasts={toasts} onDismiss={dismissToast} />

      {/* Desktop: picker rail | main | side rail. Tablet: picker row over main + side. Phone: one column (CSS order). */}
      <div className="dash">
        <aside className="dash__rail">
          <StrategyPicker
            available={screens.map((x) => x.id)}
            strategies={strategies}
            selected={screenId}
            onSelect={setScreenId}
            signals={signals}
            monitors={monitors}
            now={now}
          />
        </aside>

        <main className="dash__main" aria-labelledby="strategy-title">
          <header className="strat-head">
            <div className="strat-head__title">
              <h1 id="strategy-title">{info.name}</h1>
              <span className={`pill pill--${status.tone}`}>{status.label}</span>
            </div>
            <ul className="strat-head__chips" aria-label="Strategy facts">
              <li className="chip chip--accent">Signals: {signalCandles(info)}</li>
              <li className="chip chip--when" title={info.when}>
                {info.when}
              </li>
              <li className="chip">{info.style}</li>
              {!isBollinger && <li className="chip">Gold only</li>}
              {experimental && <li className="chip chip--exp">Experimental</li>}
            </ul>
            <p className="strat-head__line">{info.oneLiner}</p>
          </header>

          <div className="slot slot--chart">
            <ChartPanel
              key={screenId}
              screen={screen}
              symbols={symbolOptions}
              monitors={screenMonitors}
              signals={screenSignals}
              symbol={symbol}
              symbolLocked={!isBollinger}
              timeframe={timeframe}
              timeframes={TIMEFRAMES}
              signalTimeframes={sigTfs}
              onSymbolChange={setChartSymbol}
              onTimeframeChange={onTimeframeChange}
            />
          </div>

          <section className="monitors" aria-label={`${info.name} monitors`}>
            {screenMonitors.length === 0 && online !== false && (
              <p className="muted small monitors__empty">
                No {strategyLabel(screenId, strategies)} monitors yet. Add one with the Add monitor form.
              </p>
            )}
            {screenMonitors.map((m) => (
              <MonitorCard key={m.id} monitor={m} signals={screenSignals} strategies={strategies} onChanged={() => void refresh()} />
            ))}
          </section>

          <AlertHistory
            key={`history-${screenId}`}
            alerts={isBollinger ? alerts : []}
            signals={isBollinger ? [] : screenSignals}
            strategies={strategies}
          />
        </main>

        <aside className="dash__side" aria-label="Setup and settings">
          {!isBollinger && (
            <LevelsCard
              signals={screenSignals}
              priceFor={(ruleId) => monitors.find((m) => m.id === ruleId)?.price ?? goldPrice}
              now={now}
            />
          )}
          {/* A rule screen opened from the URL waits for /api/strategies, or it would offer the Bollinger form. */}
          {(isBollinger || meta) && (
            <AddMonitorForm
              key={`${screenId}|${meta ? 'meta' : 'none'}`}
              strategy={screenId}
              strategies={strategies}
              timeframe={timeframe}
              signalTimeframes={sigTfs}
              onTimeframeChange={onTimeframeChange}
              onCreated={() => void refresh()}
            />
          )}
          <div className="slot slot--guide">
            <StrategyGuide only={screenId} />
          </div>
          <div className="slot slot--device">
            <InstallCard />
            {needsInstall ? <IosInstallGuide /> : <PushSetupCard />}
          </div>
        </aside>
      </div>
    </div>
  );
}
