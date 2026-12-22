import { useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { ORB_SESSIONS, sessionTime } from '../lib/sessions';
import { BB_PERIOD, BB_STD_DEV, BOLLINGER, REVERSION_PCT, validPeriod, validStdDev } from '../lib/strategy';
import { TIMEFRAMES, type StrategyId, type StrategyMeta, type Timeframe } from '../lib/types';

interface Props {
  strategies: StrategyMeta[];
  onCreated: () => void;
}

/** "midnightFilter" → "Midnight filter". */
function humanize(key: string): string {
  const words = key.replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`);
  return words[0].toUpperCase() + words.slice(1);
}

export function AddMonitorForm({ strategies, onCreated }: Props) {
  const [strategy, setStrategy] = useState<StrategyId>(BOLLINGER);
  const [params, setParams] = useState<Record<string, unknown>>({});
  const [symbol, setSymbol] = useState('XAUUSD');
  const [timeframe, setTimeframe] = useState<Timeframe>('5m');
  const [period, setPeriod] = useState<number>(BB_PERIOD.default);
  const [stdDev, setStdDev] = useState<number>(BB_STD_DEV.default);
  const [pct, setPct] = useState<number>(REVERSION_PCT.default);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const meta = strategies.find((s) => s.id === strategy) ?? null;
  const orbOn = ORB_SESSIONS.filter((o) => params[o.param] === true).length;
  const settingsOk =
    (meta !== null && (meta.id !== 'orb' || orbOn > 0)) ||
    (validPeriod(period) && validStdDev(stdDev) && pct >= REVERSION_PCT.min && pct <= REVERSION_PCT.max);

  function pickStrategy(id: StrategyId) {
    const next = strategies.find((s) => s.id === id);
    setStrategy(id);
    setParams(next ? { ...next.defaults } : {});
    if (next) {
      setSymbol('XAUUSD'); // rule strategies are written and tested for gold only
      setTimeframe(next.timeframes[0]);
    }
  }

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
    <form className="card form" onSubmit={onSubmit}>
      <h2>Add monitor</h2>
      <label className="field">
        <span>
          Strategy {meta?.experimental && <span className="badge badge--armed">Experimental</span>}
        </span>
        <select value={strategy} onChange={(e) => pickStrategy(e.target.value as StrategyId)}>
          <option value={BOLLINGER}>Bollinger Reversion</option>
          {strategies.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
              {s.experimental ? ' (Experimental)' : ''}
            </option>
          ))}
        </select>
      </label>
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
        {(!meta || meta.timeframes.length > 1) && (
          <label className="field">
            <span>Timeframe</span>
            <select value={timeframe} onChange={(e) => setTimeframe(e.target.value as Timeframe)}>
              {(meta?.timeframes ?? TIMEFRAMES).map((tf) => (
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
                <label key={key} className="field">
                  <span>
                    <input
                      type="checkbox"
                      role={orb ? 'switch' : undefined}
                      checked={v as boolean}
                      disabled={orb && v === true && orbOn === 1} // at least one session stays on
                      onChange={(e) => setParams({ ...params, [key]: e.target.checked })}
                    />{' '}
                    {orb
                      ? `${orb.name} open · ${sessionTime(orb.start, orb.zone, Date.now())}${orb.untested ? ' · not tested on gold yet' : ''}`
                      : humanize(key)}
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
