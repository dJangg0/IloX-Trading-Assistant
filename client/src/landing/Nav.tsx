import { SignInButton, SignUpButton } from '@clerk/react';
import './nav.css';

const LINKS = [
  ['#features', 'Features'],
  ['#strategies', 'Strategies'],
  ['#pricing', 'Pricing'],
  ['#faq', 'FAQ'],
];

export function Nav() {
  return (
    <header className="lp-nav">
      <div className="lp-container lp-nav__inner">
        <a className="lp-nav__brand" href="#top" aria-label="BandAlert home">
          <img src="/logo.png" alt="" width={36} height={36} />
          <span>BandAlert</span>
        </a>
        <nav className="lp-nav__links" aria-label="Sections">
          {LINKS.map(([href, label]) => (
            <a key={href} href={href}>{label}</a>
          ))}
        </nav>
        <div className="lp-nav__actions">
          <SignInButton mode="modal">
            <button className="lp-btn lp-btn--outline">Sign in</button>
          </SignInButton>
          <SignUpButton mode="modal">
            <button className="lp-btn lp-btn--gold">Start free</button>
          </SignUpButton>
        </div>
      </div>
    </header>
  );
}
