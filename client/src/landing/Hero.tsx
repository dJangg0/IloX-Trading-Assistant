import { SignUpButton } from '@clerk/react';
import { STRATEGIES } from './plans';
import './hero.css';

const LIVE = STRATEGIES.filter((s) => s.live).length;

const STATS = [
  [String(LIVE), `live strategies, ${STRATEGIES.filter((s) => s.experimental).length} experimental`],
  [String(STRATEGIES.length - LIVE), 'more on the roadmap'],
  ['5', 'live symbols'],
  ['Push', 'alerts to your phone'],
];

// Decorative only; not live prices (hidden from assistive tech, labelled "sample" on screen).
const TICKER = [
  ['XAUUSD', '2,384.15', '+0.42%'],
  ['XAGUSD', '28.731', '+1.08%'],
  ['XCUUSD', '4.5120', '-0.31%'],
  ['USOUSD', '78.64', '-0.57%'],
  ['NATGAS', '2.914', '+2.16%'],
];

// Price path + bands for the decorative chart (viewBox 0 0 400 240).
const PRICE = 'M0 120 L25 112 L50 126 L75 104 L100 96 L125 110 L150 88 L175 98 L200 124 L225 150 L250 176 L270 188 L290 166 L315 142 L340 130 L365 118 L400 108';
const UPPER = 'M0 78 C60 64 120 52 180 60 S280 104 320 96 S380 70 400 66';
const MID = 'M0 116 C60 108 120 98 180 108 S280 148 320 138 S380 116 400 112';
const LOWER = 'M0 154 C60 152 120 144 180 156 S270 196 320 180 S380 160 400 158';

export function Hero() {
  return (
    <section className="lp-hero" id="top">
      <div className="lp-container lp-hero__grid">
        <div className="lp-hero__copy">
          <span className="lp-eyebrow">Real-time strategy alerts · Gold · Silver · Oil</span>
          <h1 className="lp-hero__title">
            Trade the snap-back. <span className="lp-gold-text">Never miss the setup.</span>
          </h1>
          <p className="lp-lead">
            BandAlert watches live commodity prices and fires the moment price stretches outside the
            Bollinger bands and starts to revert. No screen-staring, no missed setups: just
            rules-based alerts delivered to your phone.
          </p>
          <div className="lp-hero__ctas">
            <SignUpButton mode="modal">
              <button className="lp-btn lp-btn--gold">Start free — no card</button>
            </SignUpButton>
            <a className="lp-btn lp-btn--outline" href="#pricing">View pricing</a>
          </div>
        </div>

        <div className="lp-hero__visual" aria-hidden="true">
          <div className="lp-card lp-hero__chart">
            <div className="lp-hero__chart-head">
              <span className="lp-hero__sym">Sample · XAUUSD · 15m</span>
              <span className="lp-hero__live"><i /> Live</span>
            </div>
            <svg viewBox="0 0 400 240" preserveAspectRatio="none" className="lp-hero__svg">
              <defs>
                <linearGradient id="lp-hero-band" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stopColor="#22d3ee" stopOpacity="0.14" />
                  <stop offset="1" stopColor="#8b5cf6" stopOpacity="0.06" />
                </linearGradient>
                <linearGradient id="lp-hero-price" x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0" stopColor="#9c7a1c" />
                  <stop offset="1" stopColor="#f5d77a" />
                </linearGradient>
                <radialGradient id="lp-hero-glow">
                  <stop offset="0" stopColor="#f5d77a" stopOpacity="0.9" />
                  <stop offset="1" stopColor="#d4af37" stopOpacity="0" />
                </radialGradient>
              </defs>
              {[60, 120, 180].map((y) => (
                <line key={y} x1="0" x2="400" y1={y} y2={y} className="lp-hero__grid-line" />
              ))}
              {/* UPPER, then LOWER traced backwards, closes the band area. */}
              <path d={`${UPPER} L400 158 C380 160 370 164 320 180 C270 196 240 168 180 156 C120 144 60 152 0 154 Z`} fill="url(#lp-hero-band)" />
              <path d={UPPER} className="lp-hero__band" />
              <path d={LOWER} className="lp-hero__band" />
              <path d={MID} className="lp-hero__mid" />
              <path d={PRICE} className="lp-hero__price" stroke="url(#lp-hero-price)" />
              <circle cx="270" cy="188" r="28" fill="url(#lp-hero-glow)" className="lp-hero__pulse" />
              <circle cx="270" cy="188" r="6" fill="#f5d77a" stroke="#07070a" strokeWidth="2" />
            </svg>
          </div>
          <div className="lp-hero__badge">
            <span className="lp-hero__badge-dot" />
            <span><b>ALERT</b> · XAUUSD bullish reversion <b>+0.42%</b></span>
          </div>
        </div>
      </div>

      <div className="lp-container">
        <ul className="lp-hero__stats">
          {STATS.map(([n, label]) => (
            <li key={label} className="lp-card lp-hero__stat">
              <strong className="lp-gold-text">{n}</strong>
              <span>{label}</span>
            </li>
          ))}
        </ul>
      </div>

      <div className="lp-hero__ticker" aria-hidden="true">
        <div className="lp-hero__track">
          {[...TICKER, ...TICKER].map(([sym, px, chg], i) => (
            <span key={i} className="lp-hero__tick">
              <b>{sym}</b> {px}{' '}
              <em className={chg.startsWith('-') ? 'is-down' : 'is-up'}>{chg}</em>
            </span>
          ))}
        </div>
      </div>
    </section>
  );
}
