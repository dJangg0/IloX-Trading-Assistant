import { useState } from 'react';
import { fmtDateTime, fmtPct, fmtPrice, fmtR, fmtTime } from '../lib/format';
import { stageWord, strategyLabel } from '../lib/strategy';
import type { AlertView, SignalDto, StrategyMeta } from '../lib/types';

interface Props {
  alerts: AlertView[];
  signals: SignalDto[];
  strategies: StrategyMeta[];
}

/** Rows shown before "Show more": keeps the page short on phones. */
const PAGE = 20;

/** History for one screen: Bollinger alerts on the Bollinger screen, that strategy's ideas on a strategy screen. */
export function AlertHistory({ alerts, signals, strategies }: Props) {
  const [shown, setShown] = useState(PAGE);
  if (alerts.length === 0 && signals.length === 0) {
    return (
      <section className="card history" aria-label="Alert history">
        <h2>Alert history</h2>
        <p className="muted small">No alerts yet. A reversion fires once per outer-band touch cycle.</p>
      </section>
    );
  }

  return (
    <section className="card history" aria-label="Alert history">
      <h2>Alert history</h2>
      {signals.length > 0 && (
        <>
          <h3 className="history__h">{strategyLabel(signals[0].strategy, strategies)} ideas</h3>
          <ul className="alerts">
            {signals.slice(0, shown).map((s) => {
              const long = s.side === 'LONG';
              return (
                <li key={s.id} className="alert">
                  <span className={`dir ${long ? 'dir--bull' : 'dir--bear'}`}>{long ? '▲ Long' : '▼ Short'}</span>
                  <div className="alert__body">
                    <strong>
                      <span className="chip chip--first">{stageWord(s.stage, s.strategy)}</span>
                      {s.missed && <span className="chip">Missed</span>}
                    </strong>
                    <span className="muted small">
                      Entry {fmtPrice(s.entry)} · Stop {fmtPrice(s.stop)} · Target {s.target === null ? 'none' : fmtPrice(s.target)}
                      {s.stage === 'EXIT' && ` · Result ${fmtR(s.outcomeR)}${s.exitReason ? ` (${s.exitReason})` : ''}`}
                    </span>
                  </div>
                  <time className="muted small" dateTime={new Date(s.atMs).toISOString()}>
                    {fmtDateTime(s.atMs)}
                  </time>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {alerts.length > 0 && (
        <>
          {signals.length > 0 && <h3 className="history__h">Bollinger alerts</h3>}
          <ul className="alerts">
            {alerts.slice(0, shown).map((a) => {
              const bull = a.direction === 'BULL_REVERSION';
              const touch = a.direction === 'LOWER_TOUCH' ? 'Lower' : a.direction === 'UPPER_TOUCH' ? 'Upper' : null;
              return (
                <li key={a.id} className="alert">
                  <span className={`dir ${touch ? 'dir--touch' : bull ? 'dir--bull' : 'dir--bear'}`}>
                    {touch ? `● ${touch} band` : bull ? '▲ Bull' : '▼ Bear'}
                  </span>
                  <div className="alert__body">
                    <strong>
                      {a.symbol} <span className="chip">{a.timeframe}</span>
                    </strong>
                    <span className="muted small">
                      @ {fmtPrice(a.triggerPrice)}
                      {!touch && ` · retraced ${fmtPct(a.retracedPct, 0)} (trigger ${fmtPct(a.reversionPct, 0)})`}
                    </span>
                  </div>
                  <time className="muted small" dateTime={a.createdAt}>
                    {fmtTime(a.createdAt)}
                  </time>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {Math.max(signals.length, alerts.length) > shown && (
        <button type="button" className="btn btn--ghost history__more" onClick={() => setShown((n) => n + PAGE)}>
          Show more
        </button>
      )}
    </section>
  );
}
