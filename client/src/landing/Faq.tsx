import { SignUpButton } from '@clerk/react';
import './faq.css';

const FAQS: [string, string][] = [
  [
    'Is BandAlert a prop firm? Do you fund accounts?',
    'No. BandAlert is an alert tool, not a broker or prop firm. We never hold your funds, never connect to your trading account, and never place trades. You decide what to do with every alert.',
  ],
  [
    'Which markets do you cover?',
    'Gold (XAUUSD) for every strategy. Bollinger Reversion can also watch silver, copper, oil and natural gas. More commodity feeds are planned.',
  ],
  [
    'How fast are alerts?',
    'Strategies are checked on every live price tick, and the push goes out within seconds of the signal.',
  ],
  [
    'Do I need to install anything?',
    'No. BandAlert runs in your browser. On your phone you can add it to your home screen to install it like an app and receive push alerts.',
  ],
  [
    'What does "watch the setup form" mean?',
    'Each strategy waits for a pattern that builds over several candles, such as a range that forms at the London open. The chart draws each stage as it happens, so you can see a trade coming before the alert fires.',
  ],
  [
    'Is this financial advice?',
    'No. Alerts are informational signals from technical indicators. They are not recommendations to buy or sell, and you are responsible for your own trading decisions.',
  ],
];

export function Faq() {
  return (
    <>
      <section id="faq" className="lp-section">
        <div className="lp-container lp-faq">
          <div className="lp-faq__intro">
            <span className="lp-eyebrow">FAQ</span>
            <h2 className="lp-title">
              Questions, <span className="lp-gold-text">answered.</span>
            </h2>
            <p className="lp-lead">Everything you need to know before you set your first alert.</p>
            <div className="lp-card lp-faq__help">
              <h3>Still have questions?</h3>
              <p>Create a free account and explore the app. No card required.</p>
              <SignUpButton mode="modal">
                <button className="lp-btn lp-btn--outline">Try it free</button>
              </SignUpButton>
            </div>
          </div>
          <div className="lp-faq__list">
            {FAQS.map(([q, a]) => (
              <details key={q} className="lp-card lp-faq__item">
                <summary>
                  <span>{q}</span>
                  <span className="lp-faq__icon" aria-hidden="true" />
                </summary>
                <p>{a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      <section className="lp-cta" aria-labelledby="lp-cta-title">
        <div className="lp-container">
          <div className="lp-cta__card">
            <h2 id="lp-cta-title" className="lp-title">
              Your edge, <span className="lp-gold-text">on alert.</span>
            </h2>
            <p className="lp-lead">Pick a strategy, watch the setup form, and get a push the moment it is time to act.</p>
            <SignUpButton mode="modal">
              <button className="lp-btn lp-btn--gold">Create free account</button>
            </SignUpButton>
          </div>
        </div>
      </section>
    </>
  );
}
