interface Props {
  defaultOpen?: boolean;
}

/** Plain-language explanation of the reversion strategy the engine runs, shown before and after sign-in. */
export function StrategyGuide({ defaultOpen = false }: Props) {
  return (
    <details className="card guide" open={defaultOpen}>
      <summary>
        <strong>How the reversion strategy works</strong>
      </summary>

      <svg className="guide__chart" viewBox="0 0 320 120" role="img" aria-label="Price touching the lower band, then recovering toward the middle band">
        <line x1="0" y1="25" x2="320" y2="25" className="g-band" />
        <line x1="0" y1="60" x2="320" y2="60" className="g-mid" />
        <line x1="0" y1="95" x2="320" y2="95" className="g-band" />
        <line x1="0" y1="68" x2="320" y2="68" className="g-trigger" />
        <polyline className="g-price" points="10,62 50,72 90,88 125,100 150,92 185,80 215,66 260,58 310,52" />
        <circle cx="125" cy="100" r="4" className="g-armed" />
        <circle cx="215" cy="66" r="4" className="g-fire" />
        <text x="6" y="20">Upper band</text>
        <text x="6" y="55">Middle (average)</text>
        <text x="6" y="112">Lower band</text>
        <text x="86" y="117">① armed</text>
        <text x="196" y="86">② alert</text>
      </svg>

      <ol className="guide__steps">
        <li>
          <strong>Bands.</strong> The middle line is the average of the last <em>period</em> prices (the live price counts as the newest).
          The upper and lower bands sit <em>σ</em> standard deviations above and below it.
        </li>
        <li>
          <strong>Armed.</strong> When price touches or breaks a band, the monitor arms. No alert yet: price is stretched and may snap back.
        </li>
        <li>
          <strong>Alert on recovery.</strong> The alert fires once price has travelled the chosen <em>reversion %</em> of the way back from the
          band to the middle. At 85%, a rule armed at the lower band fires bullish when price is 85% of the way up to the middle line.
        </li>
        <li>
          <strong>Spike through.</strong> If an armed monitor sees price slam through the opposite band, it fires immediately and arms the other side.
        </li>
        <li>
          <strong>Flat markets.</strong> When prices barely move (σ near zero) the monitor stays quiet instead of firing on noise.
        </li>
      </ol>

      <h3 className="guide__h">Choosing your settings</h3>
      <ul className="guide__list">
        <li>
          <strong>Period (5–100, default 20):</strong> shorter reacts faster and arms more often; longer is smoother and rarer.
        </li>
        <li>
          <strong>Width σ (0.5–4, default 2):</strong> wider bands mean only more extreme moves arm the monitor.
        </li>
        <li>
          <strong>Reversion % (10–100, default 85):</strong> lower alerts earlier on the way back; higher waits for stronger confirmation.
        </li>
      </ul>
      <p className="muted small">
        Changing the reversion % applies on the next price update. Changing the period or width restarts the monitor from Neutral, since
        the old armed state no longer matches the new bands. Alerts are signals for your own review, not financial advice.
      </p>
    </details>
  );
}
