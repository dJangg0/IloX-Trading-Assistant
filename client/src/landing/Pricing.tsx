import { useState } from 'react';
import { SignUpButton } from '@clerk/react';
import { PLANS, STRATEGIES, type PlanId } from './plans';
import './pricing.css';

type Billing = 'monthly' | 'yearly';

const CTA: Record<PlanId, string> = { free: 'Start free', standard: 'Start free, upgrade later', elite: 'Start free, upgrade later' };

function Check() {
  return (
    <svg className="lp-price-ico lp-price-ico--ok" viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
      <path d="M5 10.5l3.2 3.2L15 7" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function Lock() {
  return (
    <svg className="lp-price-ico lp-price-ico--lock" viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
      <rect x="4.5" y="9" width="11" height="8" rx="2" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path d="M7 9V6.8a3 3 0 016 0V9" fill="none" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}

export function Pricing() {
  const [billing, setBilling] = useState<Billing>('monthly');
  const total = STRATEGIES.length;

  return (
    <section id="pricing" className="lp-section">
      <div className="lp-container">
        <header className="lp-price-head">
          <span className="lp-eyebrow">Pricing</span>
          <h2 className="lp-title">
            Pick your plan. <span className="lp-gold-text">Unlock your edge.</span>
          </h2>
          <p className="lp-lead">
            Pricing is based on how many strategies you unlock. Start free, upgrade when you want more of the playbook.
          </p>

          {/* Native radios: arrow-key navigation and screen-reader semantics come for free. */}
          <fieldset className="lp-price-toggle">
            <legend className="lp-price-sr">Billing period</legend>
            {(['monthly', 'yearly'] as const).map((b) => (
              <label key={b} className="lp-price-toggle-opt">
                <input
                  type="radio"
                  name="lp-price-billing"
                  value={b}
                  checked={billing === b}
                  onChange={() => setBilling(b)}
                />
                <span>
                  {b === 'monthly' ? 'Monthly' : 'Yearly'}
                  {b === 'yearly' && <span className="lp-price-save">Save 20%</span>}
                </span>
              </label>
            ))}
          </fieldset>
        </header>

        <div className="lp-price-grid">
          {PLANS.map((plan) => {
            const price = billing === 'yearly' ? plan.yearly : plan.monthly;
            const cls = [
              'lp-card',
              'lp-price-card',
              plan.highlight && 'lp-price-card--hot',
              plan.id === 'elite' && 'lp-price-card--elite',
            ]
              .filter(Boolean)
              .join(' ');
            return (
              <article key={plan.id} className={cls} aria-labelledby={`lp-price-${plan.id}`}>
                {plan.highlight && <span className="lp-price-ribbon">Most popular</span>}
                <h3 id={`lp-price-${plan.id}`} className="lp-price-name">{plan.name}</h3>
                <p className="lp-price-tagline">{plan.tagline}</p>

                <div className="lp-price-amount">
                  <span className="lp-price-num">${price}</span>
                  <span className="lp-price-per">/mo</span>
                </div>
                <p className="lp-price-billed">
                  {price === 0 ? 'Free forever' : billing === 'yearly' ? `billed yearly ($${price * 12}/yr)` : 'billed monthly'}
                </p>

                <p className="lp-price-unlocks">
                  {plan.strategies >= total ? `All ${total} strategies` : `Unlocks ${plan.strategies} strategies`}
                </p>
                <div
                  className="lp-price-meter"
                  role="img"
                  aria-label={`${plan.strategies} of ${total} strategies unlocked`}
                >
                  {STRATEGIES.map((s, i) => (
                    <span key={s.name} className={i < plan.strategies ? 'is-on' : undefined} />
                  ))}
                </div>

                <ul className="lp-price-features">
                  {plan.features.map((f) => (
                    <li key={f}>
                      <Check />
                      {f}
                    </li>
                  ))}
                </ul>

                <SignUpButton mode="modal">
                  <button
                    type="button"
                    className={`lp-btn ${plan.highlight ? 'lp-btn--gold' : 'lp-btn--outline'} lp-price-cta`}
                  >
                    {CTA[plan.id]}
                  </button>
                </SignUpButton>
              </article>
            );
          })}
        </div>

        <div className="lp-price-compare">
          <h3 className="lp-price-compare-title" id="lp-price-compare-title">What each plan unlocks</h3>
          <div className="lp-price-scroll" role="region" aria-labelledby="lp-price-compare-title" tabIndex={0}>
            <table className="lp-price-table">
              <thead>
                <tr>
                  <th scope="col">Strategy</th>
                  {PLANS.map((p) => (
                    <th key={p.id} scope="col" className={p.highlight ? 'is-hot' : undefined}>
                      {p.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {STRATEGIES.map((s, i) => (
                  <tr key={s.name}>
                    <th scope="row">
                      {s.name}
                      <span className="lp-price-ind">{s.indicators}</span>
                    </th>
                    {PLANS.map((p) => {
                      const on = i < p.strategies;
                      return (
                        <td key={p.id} className={p.highlight ? 'is-hot' : undefined}>
                          {on ? <Check /> : <Lock />}
                          <span className="lp-price-sr">{on ? 'Included' : 'Locked'}</span>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <p className="lp-price-fine">Paid plans are coming soon. Every account is free during launch, and prices shown are planned, in USD, and subject to change.</p>
      </div>
    </section>
  );
}
