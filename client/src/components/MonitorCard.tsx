import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { fmtClock, fmtCountdown, fmtDateTime, fmtPrice, fmtR, fmtTime } from '../lib/format';
import { ORB_SESSIONS } from '../lib/sessions';
import { BB_PERIOD, BB_STD_DEV, BOLLINGER, activeSignals, stageWord, validPeriod, validStdDev } from '../lib/strategy';
import type { FsmState, MonitorView, SignalDto, StrategyMeta } from '../lib/types';

interface Props {
  monitor: MonitorView;
  signals: SignalDto[];
  strategies: StrategyMeta[];
  onChanged: () => void;
}

const FSM_LABEL: Record<FsmState, string> = {
  NEUTRAL: 'Neutral',
  ARMED_LOWER: 'Armed · lower band touched',
  ARMED_UPPER: 'Armed · upper band touched',
};

export function MonitorCard({ monitor: m, signals, strategies, onChanged }: Props) {
  const rule = m.strategy !== BOLLINGER;
  const meta = strategies.find((s) => s.id === m.strategy);
  const [draftPct, setDraftPct] = useState(Math.round(m.reversionPct * 100));
  const [draftPeriod, setDraftPeriod] = useState(m.bbPeriod);
  const [draftStdDev, setDraftStdDev] = useState(m.bbStdDev);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const dragging = useRef(false);

  // Follow the server value unless the user is mid-drag.
  useEffect(() => {
    if (!dragging.current) setDraftPct(Math.round(m.reversionPct * 100));
  }, [m.reversionPct]);

  useEffect(() => setDraftPeriod(m.bbPeriod), [m.bbPeriod]);
  useEffect(() => setDraftStdDev(m.bbStdDev), [m.bbStdDev]);

  const bandsDirty = draftPeriod !== m.bbPeriod || draftStdDev !== m.bbStdDev;
  const bandsValid = validPeriod(draftPeriod) && validStdDev(draftStdDev);

  const r = draftPct / 100;
  const hasBands = m.upper !== null && m.middle !== null && m.lower !== null;
  // Live dollar preview of the thresholds at the slider's current value.
  const previewBull = hasBands ? m.lower! + r * (m.middle! - m.lower!) : null;
  const previewBear = hasBands ? m.upper! - r * (m.upper! - m.middle!) : null;

  const armed = !rule && m.fsmState !== 'NEUTRAL';
  const progress = recoveryProgress(m);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed');
    } finally {
      setBusy(false);
    }
  }

  function commitThreshold() {
    dragging.current = false;
    const pct = draftPct / 100;
    if (Math.abs(pct - m.reversionPct) < 1e-9) return;
    void run(() => api.updateMonitor(m.id, { reversionPct: pct }));
  }

  return (
    <article className={`card monitor ${armed ? 'is-armed' : ''}`}>
      <header className="monitor__head">
        <div>
          <h2 className="monitor__symbol">
            {m.symbol} <span className="chip">{m.timeframe}</span>{' '}
            {rule ? (
              <span className="chip">
                {meta?.label ?? m.strategy}
                {m.strategy === 'orb' &&
                  ` · ${ORB_SESSIONS.filter((o) => m.params[o.param] !== false).map((o) => o.name).join(', ')}`}
              </span>
            ) : (
              <span className="chip" title="Band period / width">
                {m.bbPeriod} · {m.bbStdDev}σ
              </span>
            )}
          </h2>
          <div className="badges">
            <span className={`badge ${m.feedStatus === 'LIVE' ? 'badge--live' : 'badge--paused'}`}>
              {m.feedStatus === 'LIVE' ? '● Live' : 'Feed Paused / Market Closed'}
            </span>
            {rule ? (
              meta?.experimental && <span className="badge badge--armed">Experimental</span>
            ) : (
              <span className={`badge ${armed ? 'badge--armed' : 'badge--neutral'}`}>{FSM_LABEL[m.fsmState]}</span>
            )}
            {!m.isActive && <span className="badge badge--neutral">Paused</span>}
          </div>
        </div>
        <div className="price">
          <span className="label">Price</span>
          <strong>{fmtPrice(m.price)}</strong>
        </div>
      </header>

      {!m.ready && <p className="muted small">Warming up history…</p>}

      {rule ? (
        <SignalPanel signals={signals.filter((s) => s.ruleId === m.id)} />
      ) : (
        <>
          <dl className="levels">
            <div>
              <dt>Upper</dt>
              <dd>{fmtPrice(m.upper)}</dd>
            </div>
            <div>
              <dt>Middle</dt>
              <dd>{fmtPrice(m.middle)}</dd>
            </div>
            <div>
              <dt>Lower</dt>
              <dd>{fmtPrice(m.lower)}</dd>
            </div>
          </dl>

          {progress !== null && (
            <div className="progress" aria-label="Recovery toward the median">
              <div className="progress__fill" style={{ width: `${progress * 100}%` }} />
              <div className="progress__marker" style={{ left: `${draftPct}%` }} title={`Trigger at ${draftPct}%`} />
            </div>
          )}

          <div className="threshold">
            <div className="threshold__head">
              <label htmlFor={`pct-${m.id}`}>Reversion trigger</label>
              <strong>{draftPct}%</strong>
            </div>
            <input
              id={`pct-${m.id}`}
              type="range"
              min={10}
              max={100}
              step={1}
              value={draftPct}
              disabled={busy}
              onChange={(e) => setDraftPct(Number(e.target.value))}
              onPointerDown={() => (dragging.current = true)}
              onPointerUp={commitThreshold}
              onKeyUp={commitThreshold}
            />
            <div className="preview">
              <span>
                Bull trigger <strong>{fmtPrice(previewBull)}</strong>
              </span>
              <span>
                Bear trigger <strong>{fmtPrice(previewBear)}</strong>
              </span>
            </div>
            {m.lastTriggeredAt && <p className="muted small">Last fired {fmtTime(m.lastTriggeredAt)}</p>}
          </div>

          <div className="settings-grid settings-grid--card">
            <label className="field">
              <span>Band period</span>
              <input
                type="number"
                min={BB_PERIOD.min}
                max={BB_PERIOD.max}
                step={1}
                value={draftPeriod}
                disabled={busy}
                onChange={(e) => setDraftPeriod(Number(e.target.value))}
              />
            </label>
            <label className="field">
              <span>Width (σ)</span>
              <input
                type="number"
                min={BB_STD_DEV.min}
                max={BB_STD_DEV.max}
                step={BB_STD_DEV.step}
                value={draftStdDev}
                disabled={busy}
                onChange={(e) => setDraftStdDev(Number(e.target.value))}
              />
            </label>
            <button
              className="btn btn--ghost"
              disabled={busy || !bandsDirty || !bandsValid}
              onClick={() => void run(() => api.updateMonitor(m.id, { bbPeriod: draftPeriod, bbStdDev: draftStdDev }))}
            >
              Apply
            </button>
          </div>
          {bandsDirty && bandsValid && <p className="muted small">Applying new bands restarts this monitor from Neutral.</p>}
        </>
      )}

      <footer className="actions">
        <button
          className="btn btn--ghost"
          disabled={busy}
          onClick={() => void run(() => api.updateMonitor(m.id, { isActive: !m.isActive }))}
        >
          {m.isActive ? 'Pause' : 'Resume'}
        </button>
        {confirmingDelete ? (
          <button className="btn btn--danger" disabled={busy} onClick={() => void run(() => api.deleteMonitor(m.id))}>
            Confirm delete
          </button>
        ) : (
          <button className="btn btn--ghost" disabled={busy} onClick={() => setConfirmingDelete(true)}>
            Delete
          </button>
        )}
      </footer>

      {error && <p className="error small">{error}</p>}
    </article>
  );
}

/** Share of the band-touch → median move completed, for the armed side only. */
function recoveryProgress(m: MonitorView): number | null {
  if (m.price === null || m.upper === null || m.middle === null || m.lower === null) return null;
  if (m.fsmState === 'ARMED_LOWER' && m.middle > m.lower) {
    return clamp01((m.price - m.lower) / (m.middle - m.lower));
  }
  if (m.fsmState === 'ARMED_UPPER' && m.upper > m.middle) {
    return clamp01((m.upper - m.price) / (m.upper - m.middle));
  }
  return null;
}

function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x));
}

/** Ideas still in play for one strategy monitor (both sides while READY), else its latest signal. */
function SignalPanel({ signals }: { signals: SignalDto[] }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);

  const active = activeSignals(signals, now);
  const shown = active.length > 0 ? active : signals.slice(0, 1);
  if (shown.length === 0) return <p className="muted small">Watching for a setup. No idea yet.</p>;

  return shown.map((s) => {
    const long = s.side === 'LONG';
    const open = s.stage === 'READY' || s.stage === 'TRIGGERED';
    // ORB setup keys are "<date>:<asia|london|new_york>:<side>".
    const session = ORB_SESSIONS.find((o) => s.setupKey.split(':')[1] === o.key);
    return (
      <div key={s.id} className="threshold">
        <div className="badges">
          <span className={`dir ${long ? 'dir--bull' : 'dir--bear'}`}>{long ? '▲ Long idea' : '▼ Short idea'}</span>
          <span className={`badge ${open ? 'badge--armed' : 'badge--neutral'}`}>{stageWord(s.stage, s.strategy)}</span>
          {session && <span className="badge badge--neutral">{session.name}</span>}
          {s.trendLabel && <span className="badge badge--neutral">{s.trendLabel}</span>}
          {s.missed && <span className="badge badge--paused">Missed</span>}
        </div>
        <dl className="levels">
          <div>
            <dt>Entry</dt>
            <dd>{fmtPrice(s.entry)}</dd>
          </div>
          <div>
            <dt>Stop</dt>
            <dd>{fmtPrice(s.stop)}</dd>
          </div>
          <div>
            <dt>Target</dt>
            <dd>{s.target === null ? 'None' : fmtPrice(s.target)}</dd>
          </div>
        </dl>
        {open && s.expiresAtMs > now && (
          <p className="small">
            Valid for <strong>{fmtCountdown(s.expiresAtMs - now)}</strong> (until {fmtClock(s.expiresAtMs)})
          </p>
        )}
        {s.stage === 'TRIGGERED' && <p className="muted small">Skip it if price is already past {fmtPrice(s.maxChase)}.</p>}
        {s.stage === 'EXIT' && <p className="small">Result {fmtR(s.outcomeR)} if taken</p>}
        <p className="muted small">
          {s.reason} · {fmtDateTime(s.atMs)}
        </p>
      </div>
    );
  });
}
