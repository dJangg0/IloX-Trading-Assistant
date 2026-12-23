import { CHART } from '../lib/chartColors';
import { sessionTime } from '../lib/sessions';
import { LONDON, NEW_YORK, TOKYO } from '../lib/strategy';
import { signalCandles, STRATEGY_INFO, type StrategyInfo } from '../lib/strategyInfo';
import type { StrategyId } from '../lib/types';
import './guide.css';

interface Props {
  defaultOpen?: boolean;
  /** Show only this strategy's section (a strategy screen); all of them when unset (landing page). */
  only?: StrategyId;
}

/** Key market times per strategy, shown with the reader's local time: [label, HH:MM, home zone]. */
const TIMES: Record<StrategyId, readonly (readonly [string, string, string])[]> = {
  bollinger_reversion: [],
  asian_breakout: [
    ['Range starts', '00:00', LONDON],
    ['Range locks', '08:00', LONDON],
    ['No break: cancelled', '12:00', LONDON],
    ['Open trade ends', '16:00', NEW_YORK],
  ],
  orb: [
    ['Tokyo range', '09:00', TOKYO],
    ['Tokyo locks', '09:30', TOKYO],
    ['London range', '08:00', LONDON],
    ['London locks', '08:30', LONDON],
    ['New York range', '08:45', NEW_YORK],
    ['New York locks', '09:05', NEW_YORK],
  ],
  donchian: [],
  judas: [
    ['Range starts', '20:00', NEW_YORK],
    ['Range locks', '00:00', NEW_YORK],
    ['Sweep window opens', '02:00', NEW_YORK],
    ['Sweep window closes', '05:00', NEW_YORK],
    ['Open trade ends', '16:00', NEW_YORK],
  ],
  pd_sweep: [
    ['Day ends, pause starts', '17:00', NEW_YORK],
    ['Watching again', '18:15', NEW_YORK],
  ],
  turtle_soup: [['Day ends', '17:00', NEW_YORK]],
};

/** Published evidence, shown under the rules. Other people's tests, not ILOX results. */
const EVIDENCE: Record<StrategyId, string> = {
  bollinger_reversion: 'Alerts are signals for your own review, not financial advice.',
  asian_breakout: 'Evidence: stayed positive on unseen data in one published gold test.',
  orb: 'Evidence: London held up in one test. New York failed on unseen data in another. Tokyo has not been tested on gold yet.',
  donchian:
    'Expect many small losses. In one hourly gold test only about 39% of trades won, and the best 2% made all the profit. Skipping ideas can mean missing the ones that matter.',
  judas: 'Evidence: won 50.0% of 4,841 days in one test without filters, a coin flip.',
  pd_sweep: 'Evidence: in a 22-month gold study, 47% of sweeps reversed and 49% kept going, a coin flip.',
  turtle_soup: 'Evidence: no solid test on gold found.',
};

const RULE_ROWS = [
  ['entry', 'Entry'],
  ['stop', 'Stop'],
  ['target', 'Target'],
  ['cancel', 'Cancel'],
] as const;

/** Plain-language explanation of every strategy the engine runs, shown before and after sign-in. */
export function StrategyGuide({ defaultOpen = false, only }: Props) {
  const ids = only ? [only] : (Object.keys(STRATEGY_INFO) as StrategyId[]);
  const now = Date.now();
  return (
    <details className="card guide" open={defaultOpen}>
      <summary>
        <strong>{only ? 'How this strategy works' : 'How the strategies work'}</strong>
      </summary>

      <div className="guide__intro">
        <p className="small">
          ILOX only sends ideas: direction, entry, stop, target and how long each idea is valid. You decide, choose the size and place
          every order with your broker. ILOX never sees your account.
        </p>
        <p className="muted small">
          Experimental strategies were close to a coin flip in published tests. The evidence lines are other people&apos;s tests, not
          ILOX results and not financial advice. Prices come from a mid-price feed, so check your broker&apos;s price.
        </p>
        <p className="muted small">
          <strong>R</strong> (your risk: entry-to-stop distance). A 2R target is twice as far from entry as the stop.
        </p>

        <h3 className="guide__h">Alert stages</h3>
        <dl className="guide__stages">
          <dt>Ready</dt>
          <dd>Levels are set; price has not reached them. Place pending orders, or skip.</dd>
          <dt>Triggered</dt>
          <dd>The entry rule was just met. Only act while price is within the stated limit.</dd>
          <dt>Cancelled</dt>
          <dd>The setup expired or broke. Remove any pending orders.</dd>
          <dt>Exit</dt>
          <dd>Target, stop, trailing stop or time limit reached. Close it if you took it.</dd>
        </dl>
        <p className="muted small">
          Each idea also gets a trend tag (With, Against or Mixed trend) from today&apos;s daily close against the closes 20, 60, 120
          and 250 days ago. It is information only and never blocks an alert.
        </p>
      </div>

      {ids.map((id) => (
        <Section key={id} info={STRATEGY_INFO[id]} open={only !== undefined} now={now} />
      ))}
    </details>
  );
}

function Section({ info, open, now }: { info: StrategyInfo; open: boolean; now: number }) {
  const times = TIMES[info.id];
  return (
    <details className="guide__strategy" open={open}>
      <summary className="guide__head">
        <span className="guide__title">
          <strong>{info.name}</strong>
          <span className="guide__chip">{info.style}</span>
          {info.experimental && <span className="guide__chip guide__chip--exp">Experimental</span>}
        </span>
        <span className="guide__tf">Signals: {signalCandles(info)} · Viewable on any timeframe</span>
      </summary>

      <p className="small">{info.oneLiner}</p>

      <h4 className="guide__h">When</h4>
      <p className="small">{info.when}</p>
      {times.length > 0 && (
        <ul className="guide__times">
          {times.map(([label, hhmm, zone]) => (
            <li key={label}>
              <span className="muted">{label}</span>
              <span>{sessionTime(hhmm, zone, now)}</span>
            </li>
          ))}
        </ul>
      )}

      <h4 className="guide__h">How it forms</h4>
      <ol className="guide__stepper">
        {info.steps.map((s, i) => (
          <li key={s.title}>
            <span className="guide__num" aria-hidden="true">
              {i + 1}
            </span>
            <span>
              <strong>{s.title}</strong>
              <span className="guide__detail">{s.detail}</span>
            </span>
          </li>
        ))}
      </ol>
      {info.id === 'bollinger_reversion' && <BollingerDiagram />}

      <h4 className="guide__h">What you&apos;ll see on the chart</h4>
      <ul className="guide__key">
        {info.chartKey.map((k) => (
          <li key={k.label}>
            <span className="guide__swatch" style={{ background: CHART[k.color] }} aria-hidden="true" />
            {k.label}
          </li>
        ))}
      </ul>

      <h4 className="guide__h">Rules</h4>
      <table className="guide__rules">
        <tbody>
          {RULE_ROWS.map(([key, label]) => (
            <tr key={key}>
              <th scope="row">{label}</th>
              <td>{info.rules[key]}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {info.id === 'bollinger_reversion' && (
        <>
          <h4 className="guide__h">Your settings</h4>
          <ul className="guide__list small">
            <li>
              <strong>Period (5–100, default 20):</strong> candles in the average. Shorter reacts faster; longer is smoother.
            </li>
            <li>
              <strong>Width σ (0.5–4, default 2):</strong> how far the bands sit from the middle. Wider bands arm less often.
            </li>
            <li>
              <strong>Reversion % (10–100, default 85):</strong> how far back toward the middle before the alert. Lower alerts sooner.
            </li>
          </ul>
        </>
      )}
      {info.id === 'orb' && (
        <p className="muted small">
          One monitor watches all three opens, each on its own: a result in one never changes another. Switch off any you don&apos;t
          want; at least one stays on.
        </p>
      )}
      <p className="muted small">{EVIDENCE[info.id]}</p>
    </details>
  );
}

function BollingerDiagram() {
  return (
    <svg className="guide__chart" viewBox="0 0 320 120" role="img" aria-label="Price touches the lower band, then recovers toward the middle line and the alert fires">
      <line x1="0" y1="25" x2="320" y2="25" stroke={CHART.band} />
      <line x1="0" y1="60" x2="320" y2="60" stroke={CHART.mid} strokeDasharray="4 3" />
      <line x1="0" y1="95" x2="320" y2="95" stroke={CHART.band} />
      <line x1="0" y1="68" x2="320" y2="68" stroke={CHART.entry} strokeDasharray="2 3" />
      <polyline className="guide__price" points="10,62 50,72 90,88 125,100 150,92 185,80 215,66 260,58 310,52" />
      <circle cx="125" cy="100" r="4" fill={CHART.locked} />
      <circle cx="215" cy="66" r="4" fill={CHART.entry} />
      <text x="6" y="20">Upper band</text>
      <text x="6" y="55">Middle (average)</text>
      <text x="6" y="112">Lower band</text>
      <text x="86" y="117">① armed</text>
      <text x="196" y="86">② alert</text>
    </svg>
  );
}
