import { sessionTime } from '../lib/sessions';
import { LONDON, NEW_YORK, TOKYO } from '../lib/strategy';
import type { StrategyId } from '../lib/types';

interface Props {
  defaultOpen?: boolean;
  /** Show only this strategy's section (a strategy screen); all of them when unset (landing page). */
  only?: StrategyId;
}

/** "08:00 London (GMT+0) · 16:00 your time", converted for today so daylight saving is handled. */
function at(hhmm: string, zone: string): string {
  return sessionTime(hhmm, zone, Date.now());
}

/** Plain-language explanation of every strategy the engine runs, shown before and after sign-in. */
export function StrategyGuide({ defaultOpen = false, only }: Props) {
  const show = (id: StrategyId) => only === undefined || only === id;
  return (
    <details className="card guide" open={defaultOpen}>
      <summary>
        <strong>{only ? 'How this strategy works' : 'How the strategies work'}</strong>
      </summary>

      <p className="small">
        ILOX only sends ideas: direction, entry, stop, target and how long the idea is valid. You decide whether to act, choose the size
        and place every order with your broker. ILOX never sees your account, so it does not know whether you took a trade.
      </p>
      <p className="muted small">
        Experimental strategies were close to a coin flip in published tests. The numbers below are other people&apos;s tests, mostly
        from sellers of trading tools, not ILOX results and not financial advice. Prices come from a mid-price feed, so check your
        broker&apos;s price.
      </p>
      <p className="muted small">Times follow each market&apos;s own clock; your local time is shown for convenience.</p>

      <h3 className="guide__h">Alert stages</h3>
      <ul className="guide__list">
        <li>
          <strong>Ready:</strong> the levels are set and price has not reached them. You can place pending orders, or skip.
        </li>
        <li>
          <strong>Triggered:</strong> the entry rule was just met. Only consider it while price is within the stated limit.
        </li>
        <li>
          <strong>Cancelled:</strong> the setup expired or became invalid. Remove any pending orders.
        </li>
        <li>
          <strong>Exit:</strong> the idea hit its target, stop, trailing stop or time limit. Close it if you took it.
        </li>
      </ul>
      <p className="muted small">
        Each idea also carries a trend tag (With trend, Against trend or Mixed trend) from comparing today&apos;s daily close with the
        closes 20, 60, 120 and 250 days ago. It is information only and does not block alerts. R is the distance from entry to stop.
      </p>

      {show('bollinger_reversion') && (
        <details open={only !== undefined}>
          <summary>
            <strong>Bollinger Reversion</strong>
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
      )}

      {show('asian_breakout') && (
        <details open={only !== undefined}>
          <summary>
            <strong>Asian Breakout</strong> · gold
          </summary>
          <ol className="guide__steps">
            <li>ILOX records gold&apos;s high and low from {at('00:00', LONDON)} to {at('08:00', LONDON)}, the usually quiet Asian hours.</li>
            <li>The day is skipped if that range is under 0.30% or over 1.60% of price.</li>
            <li>
              At 08:00 London it sends Ready for both sides: buy above the range high plus a small buffer, sell below the range low minus the
              buffer. The stop is the other side of the range, never more than 0.6% from entry. The target is 2.5R, and at 1.5R the tracked
              stop moves to entry.
            </li>
            <li>The first side price reaches triggers; the other side is cancelled. One idea per day.</li>
            <li>
              No break by {at('12:00', LONDON)} cancels the day. An open idea ends at {at('16:00', NEW_YORK)}.
            </li>
          </ol>
          <p className="muted small">Evidence: stayed positive on unseen data in one published gold test.</p>
        </details>
      )}

      {show('orb') && (
        <details open={only !== undefined}>
          <summary>
            <strong>Opening Range Breakout</strong> · gold · Asia, London and New York opens
          </summary>
          <p className="small">
            One monitor watches up to three opening ranges, each on its own: a break or a loss in one session does not change the others.
            Switch off any you don&apos;t want; at least one stays on.
          </p>
          <p className="small">
            <strong>Asia open (not tested on gold yet):</strong> the range is {at('09:00', TOKYO)} to {at('09:30', TOKYO)}. Same rules as
            London: Ready for both sides at the range edge plus a buffer, stop at the opposite edge, target 2R.
          </p>
          <p className="small">
            <strong>London open:</strong> the range is {at('08:00', LONDON)} to {at('08:30', LONDON)}. Ready for both sides at the range
            edge plus a buffer, stop at the opposite edge, target 2R. No break by {at('12:00', LONDON)} cancels; an open idea ends at{' '}
            {at('16:00', NEW_YORK)}.
          </p>
          <p className="small">
            <strong>New York open:</strong> the range is {at('08:45', NEW_YORK)} to {at('09:05', NEW_YORK)}. One side only: long if the
            08:45 price is above the previous daily close, otherwise short. Entry at the range edge, stop at the opposite edge, no fixed
            target, and the idea ends at {at('17:00', NEW_YORK)}. It is cancelled if price breaks the opposite edge first.
          </p>
          <p className="muted small">
            Each session skips days when its range is tiny next to trading costs. Evidence: the London version held up in one test; the New
            York version failed on unseen data in another; the Asia version has not been tested on gold yet.
          </p>
        </details>
      )}

      {show('donchian') && (
        <details open={only !== undefined}>
          <summary>
            <strong>Donchian Breakout</strong> · gold · 15m or 1h
          </summary>
          <ol className="guide__steps">
            <li>
              Triggered when a candle closes above the highest high of the previous 20 candles (or below the lowest low for a short). Entry
              is that close. There is no Ready stage because the channel moves every candle.
            </li>
            <li>The stop is the lowest low of the last 10 candles and only ever moves up as price rises. There is no target.</li>
            <li>Exit when price touches the trailing stop. No new idea on the same side until the current one has ended.</li>
          </ol>
          <p className="muted small">
            Expect many small losses. In one hourly gold test only about 39% of trades won, and the best 2% of trades made all the profit.
            Skipping a few ideas can mean missing the ones that matter.
          </p>
        </details>
      )}

      {show('judas') && (
        <details open={only !== undefined}>
          <summary>
            <strong>Judas Swing</strong> · gold · Experimental
          </summary>
          <ol className="guide__steps">
            <li>
              ILOX records the range from {at('20:00', NEW_YORK)} to {at('00:00', NEW_YORK)} and the midnight opening price.
            </li>
            <li>
              Between {at('02:00', NEW_YORK)} and {at('05:00', NEW_YORK)}, if price dips below the range low and a 5-minute candle closes
              back above it within an hour, ILOX sends Triggered for a long at that close. Shorts mirror this at the range high.
            </li>
            <li>
              By default a long also needs entry below the midnight open (you can switch this filter off). The stop is just below the lowest
              point; the target is the other side of the range. Ideas with a target closer than 1.5R are skipped.
            </li>
            <li>The day is cancelled if both sides are swept or nothing triggers by 05:00. An open idea ends at 16:00 New York.</li>
          </ol>
          <p className="muted small">Evidence: won 50.0% of 4,841 days in one test without filters, a coin flip.</p>
        </details>
      )}

      {show('pd_sweep') && (
        <details open={only !== undefined}>
          <summary>
            <strong>Previous-Day Sweep</strong> · gold · Experimental
          </summary>
          <ol className="guide__steps">
            <li>The levels are yesterday&apos;s high and low, for the trading day that ends at {at('17:00', NEW_YORK)}.</li>
            <li>
              When price pokes below yesterday&apos;s low from inside, then two 5-minute candles in a row close back above it (within 5
              candles), ILOX sends &quot;Level swept&quot; for a long. Shorts mirror this at yesterday&apos;s high. Only the first touch
              counts.
            </li>
            <li>The stop is just below the lowest point reached; the target is 2R.</li>
            <li>The setup is dropped after two closes in a row beyond the level, or if price runs far past it.</li>
          </ol>
          <p className="muted small">Evidence: in a 22-month gold study, 47% of sweeps reversed and 49% continued, a coin flip.</p>
        </details>
      )}

      {show('turtle_soup') && (
        <details open={only !== undefined}>
          <summary>
            <strong>Turtle Soup</strong> · gold · Experimental
          </summary>
          <ol className="guide__steps">
            <li>
              Uses daily candles that end at {at('17:00', NEW_YORK)}. The reference is the lowest low of the previous 20 days, set at least 4
              days ago.
            </li>
            <li>
              When today&apos;s price trades below it, ILOX sends Ready with a buy level just above the old low. The stop shown is provisional
              because today&apos;s low can still move.
            </li>
            <li>Triggered if price comes back up through the buy level the same day. The stop is today&apos;s low minus $0.10.</li>
            <li>No fixed target: from the next day the stop trails the previous day&apos;s low, and the idea ends after 6 trading days.</li>
            <li>No trigger by 17:00 New York cancels it. Shorts mirror this at a 20-day high.</li>
          </ol>
          <p className="muted small">Evidence: no solid test on gold found.</p>
        </details>
      )}
    </details>
  );
}
