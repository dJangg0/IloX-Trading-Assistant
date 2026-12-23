import type { ReactNode } from 'react';
import './features.css';

const STEPS = [
  { title: 'Pick a strategy', body: 'Each one explains in plain words how it works and which candles it reads.' },
  { title: 'Watch the setup form', body: 'The chart draws it as it builds: the range, the trigger level, the stop and the target.' },
  { title: 'Act on the alert', body: 'A push lands the moment the rules say buy or sell. You decide whether to place the trade.' },
];

const icon = (path: ReactNode) => (
  <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {path}
  </svg>
);

const FEATURES = [
  {
    title: 'Real-time commodity feeds',
    body: 'Live prices for gold, silver, energy and more. The live tick counts as the newest candle, so bands move with the market.',
    icon: icon(<polyline points="3 17 9 11 13 15 21 7" />),
  },
  {
    title: 'Push alerts to your phone',
    body: 'Install BandAlert as an app (PWA) and get notified even with the tab closed. No SMS fees, no extra app store.',
    icon: icon(<><rect x="7" y="2.5" width="10" height="19" rx="2.5" /><path d="M11 18h2" /></>),
  },
  {
    title: 'Your own band settings',
    body: 'Tune period (5–100), width σ (0.5–4) and reversion % (10–100). Alert early, or wait for stronger confirmation.',
    icon: icon(<><path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0" /><circle cx="16" cy="6" r="2" /><circle cx="10" cy="12" r="2" /><circle cx="18" cy="18" r="2" /></>),
  },
  {
    title: 'Any timeframe, 1m to 4h',
    body: 'View every strategy on any timeframe. Each one tells you which candles its rules read, so nothing is hidden.',
    icon: icon(<><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>),
  },
  {
    title: 'Alert history',
    body: 'Every fired alert is logged with price, side and time, so you can review which setups actually paid.',
    icon: icon(<><path d="M5 4h14v16H5z" /><path d="M9 9h6M9 13h6M9 17h3" /></>),
  },
  {
    title: 'No broker connection',
    body: 'We never touch your account or your funds. Alerts are signals for your own review; you place the trade.',
    icon: icon(<><path d="M12 3l8 3v6c0 4.5-3.4 8.2-8 9-4.6-.8-8-4.5-8-9V6z" /><path d="M9 12l2 2 4-4" /></>),
  },
];

/** "How it works" steps plus the feature grid. */
export function Features() {
  return (
    <section id="features" className="lp-section">
      <div className="lp-container">
        <header className="lp-feat__head">
          <span className="lp-eyebrow">How it works</span>
          <h2 className="lp-title">
            From setup to signal, <span className="lp-gold-text">step by step</span>
          </h2>
          <p className="lp-lead">No charts to babysit, no broker to connect. BandAlert watches, you decide.</p>
        </header>

        <ol className="lp-feat__steps">
          {STEPS.map((s, i) => (
            <li key={s.title} className="lp-feat__step">
              <span className="lp-feat__num lp-gold-text" aria-hidden="true">{i + 1}</span>
              <h3>{s.title}</h3>
              <p>{s.body}</p>
            </li>
          ))}
        </ol>

        <ul className="lp-feat__grid">
          {FEATURES.map((f) => (
            <li key={f.title} className="lp-card lp-feat__card">
              <span className="lp-feat__icon">{f.icon}</span>
              <h3>{f.title}</h3>
              <p>{f.body}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
