import { SignUpButton } from '@clerk/react';
import { STRATEGIES } from './plans';
import './hero.css';

const LIVE = STRATEGIES.filter((s) => s.live).length;

const STATS = [
  [String(LIVE), `live strategies, ${STRATEGIES.filter((s) => s.experimental).length} experimental`],
  ['1m–4h', 'view any timeframe'],
  ['5', 'live symbols'],
  ['Push', 'alerts to your phone'],
];

// Illustration of a London opening-range breakout on 5m candles (viewBox y grows down, so a lower y = a higher price).
// Shapes only, no prices: it explains the idea, it is not a real trade.
const HIGH = 170; // range high
const LOW = 214; // range low = stop
const ENTRY = 162; // buy stop: range high plus a small buffer
const TARGET = ENTRY - 2 * (LOW - ENTRY); // 2R
const X0 = 30;
const STEP = 22;
const x = (i: number) => X0 + i * STEP;
const BOX_END = x(5) + 11; // 6 candles = 08:00–08:30
const BREAK = 10; // first candle through the buy stop
const RIGHT = 432;

// [open, close, high, low]
const CANDLES: [number, number, number, number][] = [
  [196, 182, 176, 204], [182, 192, 170, 198], [192, 206, 186, 214], [206, 194, 190, 210], [194, 184, 178, 200], [184, 196, 180, 202],
  [196, 188, 182, 204], [188, 200, 184, 206], [200, 186, 180, 204], [186, 178, 172, 192],
  [178, 150, 144, 182], [150, 136, 128, 156], [136, 144, 130, 150], [144, 122, 116, 148], [122, 108, 100, 128], [108, 116, 98, 122], [116, 90, 84, 120], [90, 70, 56, 96],
];

const STEPS = [
  ['forming', 'Range builds', 'The first 30 minutes of the London open set a high and a low.'],
  ['locked', 'Range locks', 'The levels freeze and extend right. A buy stop waits just above the high.'],
  ['buy', 'Break = BUY', 'A candle breaks through the level. Your phone gets a BUY alert.'],
  ['entry', 'Target / stop', 'Stop at the other side of the range, target at twice the risk.'],
] as const;

function Callout({ n, cx, cy, tone }: { n: number; cx: number; cy: number; tone: string }) {
  return (
    <g className={`lp-setup__callout lp-setup__callout--${tone}`}>
      <circle cx={cx} cy={cy} r="9" />
      <text x={cx} y={cy + 3.5} textAnchor="middle">{n}</text>
    </g>
  );
}

function Pill({ y, label, tone }: { y: number; label: string; tone: string }) {
  return (
    <g className={`lp-setup__pill lp-setup__pill--${tone}`}>
      <rect x={RIGHT + 4} y={y - 8} width="42" height="16" rx="3" />
      <text x={RIGHT + 25} y={y + 3.5} textAnchor="middle">{label}</text>
    </g>
  );
}

function SetupChart() {
  return (
    <svg
      viewBox="0 40 480 236"
      className="lp-setup__svg"
      role="img"
      aria-label="Example gold chart, 5-minute candles. 1: the opening range builds from 08:00 to 08:30. 2: the range locks and its high and low extend to the right, with a buy stop just above the high. 3: a candle breaks above the buy stop and a BUY alert fires. 4: a green target zone sits above the entry at twice the risk and a red stop zone runs down to the range low; price reaches the target."
    >
      {[60, 110, 160, 210].map((y) => (
        <line key={y} x1="0" x2={RIGHT} y1={y} y2={y} className="lp-setup__grid" />
      ))}

      {/* Position tool: target and stop zones from the signal candle to the right edge. */}
      <rect x={x(BREAK)} y={TARGET} width={RIGHT - x(BREAK)} height={ENTRY - TARGET} className="lp-setup__zone--tp" />
      <rect x={x(BREAK)} y={ENTRY} width={RIGHT - x(BREAK)} height={LOW - ENTRY} className="lp-setup__zone--sl" />

      <rect x={X0 - 11} y={HIGH} width={BOX_END - X0 + 11} height={LOW - HIGH} className="lp-setup__box" />
      <line x1={BOX_END} x2={RIGHT} y1={HIGH} y2={HIGH} className="lp-setup__level" />
      <line x1={BOX_END} x2={RIGHT} y1={LOW} y2={LOW} className="lp-setup__level" />
      <line x1={BOX_END} x2={x(BREAK)} y1={ENTRY} y2={ENTRY} className="lp-setup__pending" />
      <line x1={x(BREAK)} x2={RIGHT} y1={ENTRY} y2={ENTRY} className="lp-setup__entry" />
      <line x1={x(BREAK)} x2={RIGHT} y1={TARGET} y2={TARGET} className="lp-setup__tp" />
      <line x1={x(BREAK)} x2={RIGHT} y1={LOW} y2={LOW} className="lp-setup__sl" />

      {CANDLES.map(([o, c, h, l], i) => (
        <g key={i} className={c < o ? 'lp-setup__up' : 'lp-setup__down'}>
          <line x1={x(i)} x2={x(i)} y1={h} y2={l} />
          <rect x={x(i) - 5} y={Math.min(o, c)} width="10" height={Math.max(Math.abs(o - c), 1)} />
        </g>
      ))}

      <text x={X0 - 11} y={HIGH - 6} className="lp-setup__caption">Opening range</text>
      <text x={x(5)} y={ENTRY - 4} className="lp-setup__caption lp-setup__caption--entry">Buy stop</text>

      <g className="lp-setup__buy">
        <path d={`M${x(BREAK)} 222 l6 8 h-12 z`} />
        <rect x={x(BREAK) - 16} y="231" width="32" height="15" rx="3" />
        <text x={x(BREAK)} y="242" textAnchor="middle">BUY</text>
      </g>

      <Pill y={TARGET} label="TP 2R" tone="tp" />
      <Pill y={ENTRY} label="Entry" tone="entry" />
      <Pill y={LOW} label="SL" tone="sl" />

      <Callout n={1} cx={X0} cy={238} tone="forming" />
      <Callout n={2} cx={BOX_END} cy={238} tone="locked" />
      <Callout n={3} cx={x(BREAK) - 28} cy={238} tone="buy" />
      <Callout n={4} cx={x(BREAK) + 14} cy={TARGET + 14} tone="entry" />

      {['08:00', '08:30', '09:00', '09:30'].map((t, i) => (
        <text key={t} x={X0 - 11 + i * 6 * STEP} y="268" textAnchor="middle" className="lp-setup__time">{t}</text>
      ))}
    </svg>
  );
}

export function Hero() {
  return (
    <section className="lp-hero" id="top">
      <div className="lp-container lp-hero__grid">
        <div className="lp-hero__copy">
          <span className="lp-eyebrow">Strategy alerts for gold · Push to your phone</span>
          <h1 className="lp-hero__title">
            See the setup forming. <span className="lp-gold-text">Get told when to act.</span>
          </h1>
          <p className="lp-lead">
            BandAlert watches the chart for you. It draws each setup as it builds (the range, the trigger level,
            the stop and the target), then pushes an alert to your phone the moment the rules say buy or sell.
            You decide whether to trade.
          </p>
          <div className="lp-hero__ctas">
            <SignUpButton mode="modal">
              <button className="lp-btn lp-btn--gold">Start free, no card</button>
            </SignUpButton>
            <a className="lp-btn lp-btn--outline" href="#features">How it works</a>
          </div>
        </div>

        <figure className="lp-card lp-setup">
          <figcaption className="lp-setup__head">
            <span>XAUUSD · 5m · London opening range</span>
            <span className="lp-setup__tag">Example</span>
          </figcaption>
          <SetupChart />
          <ol className="lp-setup__steps">
            {STEPS.map(([tone, title, body], i) => (
              <li key={title} className={`lp-setup__step lp-setup__step--${tone}`}>
                <span className="lp-setup__n" aria-hidden="true">{i + 1}</span>
                <span><b>{title}</b> {body}</span>
              </li>
            ))}
          </ol>
        </figure>
      </div>

      <div className="lp-container">
        <ul className="lp-hero__stats">
          {STATS.map(([n, label]) => (
            <li key={label} className="lp-hero__stat">
              <strong>{n}</strong>
              <span>{label}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
