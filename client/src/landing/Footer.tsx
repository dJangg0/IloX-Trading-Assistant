import './footer.css';

const COLUMNS: [string, [string, string][]][] = [
  ['Product', [['#features', 'Features'], ['#strategies', 'Strategies'], ['#pricing', 'Pricing']]],
  ['Help', [['#faq', 'FAQ']]],
];

export function Footer() {
  return (
    <footer className="lp-foot">
      <div className="lp-container">
        <div className="lp-foot__top">
          <div className="lp-foot__brand">
            <a href="#top" className="lp-foot__logo">
              <img src="/logo.png" alt="" width={32} height={32} />
              <span>BandAlert</span>
            </a>
            <p>Strategy-driven commodity alerts, pushed to your phone the moment the setup fires.</p>
          </div>
          {COLUMNS.map(([title, links]) => (
            <nav key={title} className="lp-foot__col" aria-label={title}>
              <h2>{title}</h2>
              <ul>
                {links.map(([href, label]) => (
                  <li key={href}><a href={href}>{label}</a></li>
                ))}
              </ul>
            </nav>
          ))}
        </div>
        <p className="lp-foot__risk">
          <strong>Risk disclaimer:</strong> Trading commodities, futures and other leveraged instruments carries a
          substantial risk of loss and is not suitable for every investor. You could lose more than your initial
          investment. BandAlert provides automated alerts for informational and educational purposes only; nothing on
          this site or in the app is investment, financial or trading advice, or a recommendation to buy or sell any
          instrument. BandAlert is not a broker, dealer or proprietary trading firm, does not hold client funds and
          does not execute trades. Past performance, back-tested or hypothetical results are not indicative of future
          results. Market data may be delayed or inaccurate. Always do your own research and consider seeking advice
          from a licensed professional.
        </p>
        <p className="lp-foot__copy">© {new Date().getFullYear()} BandAlert. All rights reserved.</p>
      </div>
    </footer>
  );
}
