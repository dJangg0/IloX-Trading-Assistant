# Opening Range Breakout (ORB) strategy — design

## Intent
A second strategy beside Bollinger Reversion that a beginner can set up in seconds. BandAlert is an
**indicator only**: ORB sends alerts, it never places or suggests automatic entries.

## What the user gets
- **Add monitor**: a strategy switch `Bollinger Reversion | Opening Range Breakout`. ORB shows:
  - Sessions: colored toggle chips, all on by default — Asia (violet `#a78bfa`), London (sky `#38bdf8`), New York (amber `#f59e0b`).
  - Range: `15m | 30m | 60m`, default 30m.
  - Timeframe (the candle that must close beyond the range): `1m | 5m | 15m`, default 5m. Must be ≤ range.
- **Monitor card**: one colored row per enabled session: `Asia · Long fired 01:12` / `London · Building 08:00–08:30 · H 2651.3 L 2638.9` / `New York · starts 09:30 ET`.
- **Chart**: each session's range drawn as a box (high/low lines + shading) in its color, from session open to cutoff. Breakout alerts as markers.
- **Alert** (push, toast, history): "▲ London ORB breakout · XAUUSD 5m — closed above the 30-min range high 2651.30 at 2652.10 (range 2638.90–2651.30)".
- **Guide**: a "How ORB works" card next to the Bollinger one. Landing page lists ORB as strategy #2, live (Freemium).

## Rules
| Session | Open (local) | Time zone |
|---|---|---|
| ASIA | 09:00 | Asia/Tokyo |
| LONDON | 08:00 | Europe/London |
| NY | 09:30 | America/New_York |

- Range = highest high / lowest low of closed candles whose open time is in `[open, open + rangeMin)`. DST is handled by the time zone.
- The range is complete once the candle ending at `open + rangeMin` has closed.
- Between range end and **cutoff (open + 180 min)**, a closed candle with `close > high` fires `ORB_LONG`, `close < low` fires `ORB_SHORT`.
- At most one alert per direction per session per day. Both directions may fire in one session (failed breakout).
- Skip the session (status `SKIPPED`) when `(high − low) / ((high + low) / 2) < 0.0005` (dead market).
- No sessions on Saturdays and Sundays in the session's local time zone (market closed).
- Only the newest closed candle is evaluated (on candle close and after warm-up). After a restart, the range is rebuilt
  from history; a breakout still in effect fires late, one that reversed while the server slept is missed. No double alerts
  because fired flags are persisted.

## Approaches considered
- **A. One monitor watches the enabled sessions (chosen)** — one chart with three colored boxes; more state per monitor.
- B. One monitor per session — simpler engine but three monitors/cards for one symbol; against "easy to use".
- C. Stateless recompute from history every tick — fired flags still need storing; saves little over A.

## Data model
- `monitor_rules` gains `strategy` (`BOLLINGER` default | `ORB`), `orb_sessions` (CSV, e.g. `ASIA,LONDON,NY`),
  `orb_range_min` (15|30|60), `orb_fired` (JSON). Uniqueness becomes `(user_id, symbol, timeframe, strategy)` so a user
  can run both strategies on one chart. Table rebuild migration with foreign keys off (same pattern as the multi-user one).
- `alert_history.direction` also allows `ORB_LONG`, `ORB_SHORT`; new nullable `session` column. ORB alerts store range
  high/mid/low in `upper_band/middle_band/lower_band` and `reversion_pct = 0`. Table rebuild migration.
- Bollinger behaviour and existing data are unchanged.

## Free tier
State is a few numbers per session; work per tick is a few comparisons. One extra history fetch per ORB monitor at
warm-up (up to `(rangeMin + 180) / tf` candles, max 240 at 1m).

## Left to the builder
Chart box drawing technique, exact copy, CSS.
