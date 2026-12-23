import { useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { ORB_SESSIONS, sessionTime } from '../lib/sessions';
import { BB_PERIOD, BB_STD_DEV, REVERSION_PCT, validPeriod, validStdDev } from '../lib/strategy';
import type { StrategyId, StrategyMeta, Timeframe } from '../lib/types';

interface Props {
  /** The screen's strategy: the form only adds monitors for it. */
  strategy: StrategyId;
  strategies: StrategyMeta[];
  /** Timeframe on the screen's chart. */
  timeframe: Timeframe;
  /** Candles the strategy's rules run on; a monitor always uses one of these. */
  signalTimeframes: readonly Timeframe[];
  /** Picking a monitor timeframe also moves the chart there, so you add what you see. */
  onTimeframeChange: (tf: Timeframe) => void;
  onCreated: () => void;
}

/** "midnightFilter" → "Midnight filter". */
function humanize(key: string): string {
  const words = key.replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`);
  return words[0].toUpperCase() + words.slice(1);
}

/** Mounted per screen (keyed by strategy), so its fields start from that strategy's defaults. */
export function AddMonitorForm({ strategy, strategies, timeframe: chartTimeframe, signalTimeframes, onTimeframeChange, onCreated }: Props) {
  const meta = strategies.find((s) => s.id === strategy) ?? null;
  const [params, setParams] = useState<Record<string, unknown>>(() => ({ ...meta?.defaults }));
  const [symbol, setSymbol] = useState('XAUUSD');
  // The strategy's own candles: the chart's timeframe when the rules use it, else their first one.
  const timeframe = signalTimeframes.includes(chartTimeframe) ? chartTimeframe : signalTimeframes[0];
  const [period, setPeriod] = useState<number>(BB_PERIOD.default);
  const [stdDev, setStdDev] = useState<number>(BB_STD_DEV.default);
  const [pct, setPct] = useState<number>(REVERSION_PCT.default);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const orbOn = ORB_SESSIONS.filter((o) => params[o.param] === true).length;
  const settingsOk =
    (meta !== null && (meta.id !== 'orb' || orbOn > 0)) ||
    (validPeriod(period) && validStdDev(stdDev) && pct >= REVERSION_PCT.min && pct <= REVERSION_PCT.max);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!settingsOk) return;
    setBusy(true);
    setError(null);
    try {
      await api.createMonitor(
        meta
          ? { symbol: 'XAUUSD', timeframe, strategy, params }
          : {
              symbol: symbol.trim().toUpperCase(),
              timeframe,
              bbPeriod: period,
              bbStdDev: stdDev,
              reversionPct: pct / 100,
            },
      );
      onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create monitor');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card form add-monitor" onSubmit={onSubmit}>
      <h2>
        Add {meta ? meta.label : 'Bollinger Reversion'} monitor{' '}
        {meta?.experimental && <span className="tag tag--exp">Experimental</span>}
      </h2>
      <p className="add-monitor__tf small">
        Monitors run on <strong>{timeframe} candles</strong>
        {signalTimeframes.length > 1 ? '. Pick another below.' : '.'}
      </p>
      <div className="row">
        <label className="field">
          <span>Symbol</span>
          <input
            value={symbol}
            onChange={(e) => setSymbol(e.target.value)}
            maxLength={20}
            required
            autoCapitalize="characters"
            readOnly={meta !== null}
            title={meta ? 'This strategy runs on gold (XAUUSD) only' : undefined}
          />
        </label>
        {signalTimeframes.length > 1 && (
          <label className="field">
            <span>Candles</span>
            <select value={timeframe} onChange={(e) => onTimeframeChange(e.target.value as Timeframe)}>
              {signalTimeframes.map((tf) => (
                <option key={tf} value={tf}>
                  {tf}
                </option>
              ))}
            </select>
          </label>
        )}
        <button className="btn btn--primary" type="submit" disabled={busy || !symbol.trim() || !settingsOk}>
          Add
        </button>
      </div>

      {meta ? (
        <>
          {Object.entries(params)
            .filter(([, v]) => typeof v === 'boolean')
            .map(([key, v]) => {
              const orb = meta.id === 'orb' ? ORB_SESSIONS.find((o) => o.param === key) : undefined;
              return (
                <label key={key} className="check">
                  <input
                      type="checkbox"
                      role={orb ? 'switch' : undefined}
                      checked={v as boolean}
                      disabled={orb && v === true && orbOn === 1} // at least one session stays on
                      onChange={(e) => setParams({ ...params, [key]: e.target.checked })}
                  />
                  <span>
                    {orb ? (
                      <>
                        <strong>{orb.name} open</strong> · {sessionTime(orb.start, orb.zone, Date.now())}
                        {orb.untested && <span className="muted"> · not tested on gold yet</span>}
                      </>
                    ) : (
                      humanize(key)
                    )}
                  </span>
                </label>
              );
            })}
          <p className="muted small">
            Gold (XAUUSD) only. ILOX sends the idea with entry, stop and target; you decide, size and place every order.
            {meta.experimental && ' Experimental: close to a coin flip in published tests.'}
          </p>
        </>
      ) : (
        <>
          <div className="settings-grid">
            <label className="field">
              <span>Band period</span>
              <input
                type="number"
                min={BB_PERIOD.min}
                max={BB_PERIOD.max}
                step={1}
                value={period}
                onChange={(e) => setPeriod(Number(e.target.value))}
              />
            </label>
            <label className="field">
              <span>Width (σ)</span>
              <input
                type="number"
                min={BB_STD_DEV.min}
                max={BB_STD_DEV.max}
                step={BB_STD_DEV.step}
                value={stdDev}
                onChange={(e) => setStdDev(Number(e.target.value))}
              />
            </label>
            <label className="field">
              <span>Reversion %</span>
              <input
                type="number"
                min={REVERSION_PCT.min}
                max={REVERSION_PCT.max}
                step={1}
                value={pct}
                onChange={(e) => setPct(Number(e.target.value))}
              />
            </label>
          </div>
          {!settingsOk && (
            <p className="error small">
              Period {BB_PERIOD.min}–{BB_PERIOD.max} (whole number), width {BB_STD_DEV.min}–{BB_STD_DEV.max}σ, reversion{' '}
              {REVERSION_PCT.min}–{REVERSION_PCT.max}%.
            </p>
          )}
          <p className="muted small">
            Defaults are the classic 20 / 2σ with an 85% reversion trigger. You can change all three later on the card.
          </p>
        </>
      )}
      {error && <p className="error small">{error}</p>}
    </form>
  );
}
