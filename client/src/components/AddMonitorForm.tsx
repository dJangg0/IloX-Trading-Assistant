import { useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { BB_PERIOD, BB_STD_DEV, REVERSION_PCT, validPeriod, validStdDev } from '../lib/strategy';
import { TIMEFRAMES, type Timeframe } from '../lib/types';

interface Props {
  onCreated: () => void;
}

export function AddMonitorForm({ onCreated }: Props) {
  const [symbol, setSymbol] = useState('XAUUSD');
  const [timeframe, setTimeframe] = useState<Timeframe>('5m');
  const [period, setPeriod] = useState<number>(BB_PERIOD.default);
  const [stdDev, setStdDev] = useState<number>(BB_STD_DEV.default);
  const [pct, setPct] = useState<number>(REVERSION_PCT.default);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const settingsOk =
    validPeriod(period) && validStdDev(stdDev) && pct >= REVERSION_PCT.min && pct <= REVERSION_PCT.max;

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!settingsOk) return;
    setBusy(true);
    setError(null);
    try {
      await api.createMonitor({
        symbol: symbol.trim().toUpperCase(),
        timeframe,
        bbPeriod: period,
        bbStdDev: stdDev,
        reversionPct: pct / 100,
      });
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
      <div className="form__primary">
        <label className="field">
          <span>Symbol</span>
          <input value={symbol} onChange={(e) => setSymbol(e.target.value)} maxLength={20} required autoCapitalize="characters" />
        </label>
        <label className="field">
          <span>Timeframe</span>
          <select value={timeframe} onChange={(e) => setTimeframe(e.target.value as Timeframe)}>
            {TIMEFRAMES.map((tf) => (
              <option key={tf} value={tf}>
                {tf}
              </option>
            ))}
          </select>
        </label>
        <button className="btn btn--primary" type="submit" disabled={busy || !symbol.trim() || !settingsOk}>
          Add
        </button>
      </div>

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
          Period {BB_PERIOD.min}–{BB_PERIOD.max} (whole number), width {BB_STD_DEV.min}–{BB_STD_DEV.max}σ, reversion {REVERSION_PCT.min}–
          {REVERSION_PCT.max}%.
        </p>
      )}
      {error && <p className="error small">{error}</p>}
      <p className="muted small">
        Defaults are the classic 20 / 2σ with an 85% reversion trigger. You can change all three later on the card.
      </p>
    </form>
  );
}
