import { PLANS, STRATEGIES } from './plans';
import './strategies.css';

/** First plan that includes the strategy at this index. */
const planFor = (index: number) => PLANS.find((p) => p.strategies > index) ?? PLANS[PLANS.length - 1];

/** Strategy catalog with the tier that unlocks each one. */
export function Strategies() {
  return (
    <section id="strategies" className="lp-section">
      <div className="lp-container">
        <header className="lp-strat__head">
          <span className="lp-eyebrow">Strategy library</span>
          <h2 className="lp-title">
            Unlock strategies as you <span className="lp-gold-text">level up</span>
          </h2>
          <p className="lp-lead">
            Bollinger Reversion and six gold strategies are live today. Three are experimental: close to a coin flip in published tests.
            ILOX sends the idea; you decide and place every order.
          </p>
          <ul className="lp-strat__legend" aria-label="Plan tiers">
            {PLANS.map((p) => (
              <li key={p.id}>
                <span className={`lp-strat__chip lp-strat__chip--${p.id}`}>{p.name}</span>
              </li>
            ))}
          </ul>
        </header>

        <ul className="lp-strat__grid">
          {STRATEGIES.map((s, i) => {
            const plan = planFor(i);
            return (
              <li key={s.name} className={`lp-card lp-strat__card lp-strat__card--${plan.id}`}>
                <div className="lp-strat__top">
                  <span className={`lp-strat__chip lp-strat__chip--${plan.id}`}>{plan.name}</span>
                  {s.experimental ? (
                    <span className="lp-strat__soon">Experimental</span>
                  ) : s.live ? (
                    <span className="lp-strat__live">Live</span>
                  ) : (
                    <span className="lp-strat__soon">Coming soon</span>
                  )}
                </div>
                <h3>{s.name}</h3>
                <p>{s.indicators}</p>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
