import type { ReactNode } from 'react';
import './features.css';

const STEPS = [
  { title: 'Pick a strategy', body: 'Start with Bollinger reversion: the monitor arms when price stretches to a band.' },
  { title: 'Set your market & timeframe', body: 'Gold, silver, oil and more, on any candle from 1m to 1d.' },
  { title: 'Get the alert on your phone', body: 'A push lands the moment price snaps back toward the average.' },
];

const icon = (path: ReactNode) => (
  <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {path}
  </svg>
);

const FEATURES = [
  {
    tone: 'gold',
    title: 'Real-time commodity feeds',
    body: 'Live prices for gold, silver, energy and more. The live tick counts as the newest candle, so bands move with the market.',
    icon: icon(<polyline points="3 17 9 11 13 15 21 7" />),
  },
  {
    tone: 'emerald',
    title: 'Push alerts to your phone',
    body: 'Install BandAlert as an app (PWA) and get notified even with the tab closed. No SMS fees, no extra app store.',
    icon: icon(<><rect x="7" y="2.5" width="10" height="19" rx="2.5" /><path d="M11 18h2" /></>),
  },
  {
    tone: 'violet',
    title: 'Your own band settings',
    body: 'Tune period (5–100), width σ (0.5–4) and reversion % (10–100). Alert early, or wait for stronger confirmation.',
    icon: icon(<><path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0" /><circle cx="16" cy="6" r="2" /><circle cx="10" cy="12" r="2" /><circle cx="18" cy="18" r="2" /></>),
  },
  {
    tone: 'cyan',
    title: 'Multi-timeframe, 1m to 1d',
    body: 'Scalp the one-minute or swing the daily. Run separate monitors on each timeframe you trade.',
    icon: icon(<><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>),
  },
  {
    tone: 'gold',
    title: 'Alert history',
    body: 'Every fired alert is logged with price, side and time, so you can review which setups actually paid.',
    icon: icon(<><path d="M5 4h14v16H5z" /><path d="M9 9h6M9 13h6M9 17h3" /></>),
  },
  {
    tone: 'emerald',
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
            Built like a <span className="lp-gold-text">trading desk</span>
          </h2>
          <p className="lp-lead">Three steps from setup to signal. No charts to babysit, no broker to connect.</p>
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
            <li key={f.title} className={`lp-card lp-feat__card lp-feat__card--${f.tone}`}>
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
