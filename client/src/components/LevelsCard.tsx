import { fmtPrice } from '../lib/format';
import { activeSignals, stageWord } from '../lib/strategy';
import type { SignalDto } from '../lib/types';

interface Props {
  /** The screen's signals, newest first. */
  signals: SignalDto[];
  /** Live price per monitor (rule id) and the gold fallback. */
  priceFor: (ruleId: string) => number | null;
  now: number;
}

/** Gold-only screens, so distances are dollars with 2 decimals. */
const gap = (a: number, b: number) => Math.abs(a - b).toFixed(2);

/** Entry / stop / target of the ideas in play, with how far live price is from each ("3.70 to entry"). */
export function LevelsCard({ signals, priceFor, now }: Props) {
  const active = activeSignals(signals, now);
  return (
    <section className="card levels-card" aria-labelledby="levels-title">
      <h2 id="levels-title">Levels</h2>
      {active.length === 0 && <p className="muted small">No idea in play. Entry, stop and target appear here once a setup is Ready.</p>}
      {active.map((s) => {
        const long = s.side === 'LONG';
        const price = priceFor(s.ruleId);
        const rows: [string, number | null, string][] = [
          ['Entry', s.entry, 'entry'],
          ['Stop', s.stop, 'stop'],
          ['Target', s.target, 'target'],
        ];
        return (
          <div key={s.id} className="levels-card__idea">
            <div className="levels-card__head">
              <span className={`pill pill--${long ? 'buy' : 'sell'}`}>{long ? '▲ Buy' : '▼ Sell'}</span>
              <span className="muted small">{stageWord(s.stage, s.strategy)}</span>
              {price !== null && (
                <strong className="levels-card__away">
                  {s.stage === 'READY' ? `${gap(price, s.entry)} to entry` : `${gap(price, s.stop)} to stop`}
                </strong>
              )}
            </div>
            <dl className="levels-card__rows">
              {rows.map(([label, level, tone]) => (
                <div key={label} className={`levels-card__row levels-card__row--${tone}`}>
                  <dt>{label}</dt>
                  <dd>{level === null ? 'None' : fmtPrice(level)}</dd>
                  <dd className="muted">{level === null || price === null ? '' : `${level >= price ? '+' : '−'}${gap(level, price)}`}</dd>
                </div>
              ))}
            </dl>
          </div>
        );
      })}
    </section>
  );
}
