import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CandlestickSeries,
  LineSeries,
  LineStyle,
  createChart,
  createSeriesMarkers,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import { api } from '../lib/api';
import { fmtPrice } from '../lib/format';
import { donchianChannel, priorDaysLevels, type Levels } from '../lib/overlays';
import type { Screen } from '../lib/screens';
import { SESSIONS, gmtLabel, sessionBoxes } from '../lib/sessions';
import { activeSignals } from '../lib/strategy';
import { SessionBoxesPrimitive } from './sessionBoxesPrimitive';
import type { ChartResponse, MonitorView, SignalDto, Timeframe } from '../lib/types';

const POLL_MS = 3_000;
const CANDLES = 200;
/** Daily levels change once a day; the 1h history behind them is cached server-side until the next hourly close. */
const LEVELS_POLL_MS = 5 * 60_000;
const TF_MS: Record<Timeframe, number> = { '1m': 60_000, '5m': 300_000, '15m': 900_000, '1h': 3_600_000, '4h': 14_400_000 };

const COLORS = {
  up: '#34d399',
  down: '#f87171',
  band: '#f59e0b',
  mid: '#94a3b8',
  channel: '#38bdf8',
  level: '#c084fc',
  text: '#8b96a8',
  grid: '#162033',
  border: '#1f2a3d',
  panel: '#0c1322',
};

interface Props {
  screen: Screen;
  symbols: string[];
  /** The screen's own monitors and signals only. */
  monitors: MonitorView[];
  signals: SignalDto[];
  symbol: string;
  /** Rule strategies run on gold only, so their screens lock the symbol. */
  symbolLocked: boolean;
  timeframe: Timeframe;
  timeframes: readonly Timeframe[];
  onSymbolChange: (s: string) => void;
  onTimeframeChange: (tf: Timeframe) => void;
}

interface SeriesSet {
  candles: ISeriesApi<'Candlestick'>;
  /** Bollinger upper/middle/lower or Donchian upper/lower, depending on the screen. */
  lines: ISeriesApi<'Line'>[];
  markers: ISeriesMarkersPluginApi<Time>;
  sessions: SessionBoxesPrimitive;
  triggerLines: IPriceLine[];
}

/** One strategy's chart. Mounted per screen (keyed by strategy), so its series match the screen's overlay. */
export function ChartPanel({
  screen,
  symbols,
  monitors,
  signals,
  symbol,
  symbolLocked,
  timeframe,
  timeframes,
  onSymbolChange,
  onTimeframeChange,
}: Props) {
  const { overlay } = screen;
  const hostRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<SeriesSet | null>(null);
  const fittedKey = useRef<string | null>(null);
  const [data, setData] = useState<ChartResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [symbolDraft, setSymbolDraft] = useState(symbol);
  // undefined while loading, null when the history is too short.
  const [levels, setLevels] = useState<Levels | null | undefined>(undefined);

  useEffect(() => setSymbolDraft(symbol), [symbol]);

  // Create the chart once per screen. autoSize keeps it responsive to the container.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const chart = createChart(host, {
      autoSize: true,
      layout: { background: { color: COLORS.panel }, textColor: COLORS.text, fontSize: 12 },
      grid: { vertLines: { color: COLORS.grid }, horzLines: { color: COLORS.grid } },
      rightPriceScale: { borderColor: COLORS.border },
      timeScale: { borderColor: COLORS.border, timeVisible: true, secondsVisible: false },
      crosshair: { mode: 1 },
    });

    const candles = chart.addSeries(CandlestickSeries, {
      upColor: COLORS.up,
      downColor: COLORS.down,
      wickUpColor: COLORS.up,
      wickDownColor: COLORS.down,
      borderVisible: false,
    });
    const line = (color: string, style: LineStyle) =>
      chart.addSeries(LineSeries, {
        color,
        lineWidth: 1,
        lineStyle: style,
        lastValueVisible: false,
        priceLineVisible: false,
        crosshairMarkerVisible: false,
      });

    const lines =
      overlay.kind === 'bands'
        ? [line(COLORS.band, LineStyle.Solid), line(COLORS.mid, LineStyle.Dotted), line(COLORS.band, LineStyle.Solid)]
        : overlay.kind === 'donchian'
          ? [line(COLORS.channel, LineStyle.Solid), line(COLORS.channel, LineStyle.Solid)]
          : [];
    const sessions = new SessionBoxesPrimitive();
    candles.attachPrimitive(sessions);
    seriesRef.current = { candles, lines, sessions, markers: createSeriesMarkers(candles, []), triggerLines: [] };
    chartRef.current = chart;

    return () => {
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
    // overlay is fixed for a mounted screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Poll the chart for the current symbol and timeframe. Every screen reads the same candle feed.
  useEffect(() => {
    let cancelled = false;
    setData(null);
    setError(null);

    const load = async () => {
      try {
        const d = await api.chart(symbol, timeframe, CANDLES);
        if (cancelled) return;
        setData(d);
        setError(null);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Chart unavailable');
      }
    };
    void load();
    // Hidden tabs don't poll; refresh as soon as the tab is shown again.
    const timer = setInterval(() => document.visibilityState === 'visible' && void load(), POLL_MS);
    const onVisible = () => document.visibilityState === 'visible' && void load();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [symbol, timeframe]);

  // Previous-day and 20-day levels come from hourly candles, whatever timeframe is on screen.
  const priorDays = overlay.kind === 'priorDays' ? overlay.days : 0;
  useEffect(() => {
    if (!priorDays) return;
    let cancelled = false;
    // ~23 hourly bars per trading day, plus the cut-off first day and today.
    const limit = Math.min(500, (priorDays + 2) * 24);
    const load = () =>
      api
        .chart(symbol, '1h', limit)
        .then((d) => !cancelled && setLevels(priorDaysLevels(d.candles, Date.now(), priorDays)))
        .catch(() => !cancelled && setLevels(null));
    void load();
    const timer = setInterval(load, LEVELS_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [symbol, priorDays]);

  useEffect(() => {
    const s = seriesRef.current;
    if (!s || !levels || overlay.kind !== 'priorDays') return;
    const made = [
      s.candles.createPriceLine({
        price: levels.high,
        color: COLORS.level,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: `${overlay.label} high`,
      }),
      s.candles.createPriceLine({
        price: levels.low,
        color: COLORS.level,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: `${overlay.label} low`,
      }),
    ];
    return () => {
      if (seriesRef.current === s) for (const l of made) s.candles.removePriceLine(l);
    };
  }, [levels, overlay]);

  // Push the response into the chart.
  useEffect(() => {
    const s = seriesRef.current;
    const chart = chartRef.current;
    if (!s || !chart || !data) return;

    s.candles.setData(
      data.candles.map((c) => ({
        time: c.time as UTCTimestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      })),
    );

    if (overlay.kind === 'bands') {
      const [upper, middle, lower] = s.lines;
      upper.setData(data.bands.map((b) => ({ time: b.time as UTCTimestamp, value: b.upper })));
      middle.setData(data.bands.map((b) => ({ time: b.time as UTCTimestamp, value: b.middle })));
      lower.setData(data.bands.map((b) => ({ time: b.time as UTCTimestamp, value: b.lower })));

      s.markers.setMarkers(
        data.alerts.map(
          (a): SeriesMarker<Time> => ({
            time: a.time as UTCTimestamp,
            position: a.direction === 'BULL_REVERSION' ? 'belowBar' : 'aboveBar',
            shape: a.direction === 'BULL_REVERSION' ? 'arrowUp' : 'arrowDown',
            color: a.direction === 'BULL_REVERSION' ? COLORS.up : COLORS.down,
            text: `${a.direction === 'BULL_REVERSION' ? 'Bull' : 'Bear'} ${fmtPrice(a.price)}`,
          }),
        ),
      );

      for (const l of s.triggerLines) s.candles.removePriceLine(l);
      s.triggerLines = [];
      const trigger = (price: number, color: string, word: string) =>
        s.candles.createPriceLine({
          price,
          color,
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: `${word} ${Math.round(data.triggers!.reversionPct * 100)}%`,
        });
      if (data.triggers?.tBull != null) s.triggerLines.push(trigger(data.triggers.tBull, COLORS.up, 'Bull'));
      if (data.triggers?.tBear != null) s.triggerLines.push(trigger(data.triggers.tBear, COLORS.down, 'Bear'));
    } else if (overlay.kind === 'donchian') {
      const ch = donchianChannel(data.candles, 20);
      s.lines[0].setData(ch.upper.map((p) => ({ time: p.time as UTCTimestamp, value: p.value })));
      s.lines[1].setData(ch.lower.map((p) => ({ time: p.time as UTCTimestamp, value: p.value })));
    }

    // Fit once per symbol and timeframe so polling does not reset the user's zoom.
    const key = `${data.symbol}|${data.timeframe}`;
    if (fittedKey.current !== key) {
      chart.timeScale().fitContent();
      fittedKey.current = key;
    }
  }, [data, overlay]);

  // Session boxes for this screen only (Asian range, the opening ranges, or the Judas range).
  const sessionNames = overlay.kind === 'sessions' ? overlay.names : null;
  const boxes = useMemo(
    () => (data && sessionNames ? sessionBoxes(data.candles, TF_MS[data.timeframe], sessionNames) : []),
    [data, sessionNames],
  );
  useEffect(() => seriesRef.current?.sessions.setBoxes(boxes), [boxes]);

  // Rule strategies: a marker where each idea triggered or ended, on the candle that holds it.
  const firstTime = data?.candles[0]?.time ?? Infinity;
  const markerKey =
    overlay.kind === 'bands' || !data
      ? ''
      : signals
          .filter((x) => x.symbol === symbol && (x.stage === 'TRIGGERED' || x.stage === 'EXIT') && x.atMs / 1000 >= firstTime)
          .map((x) => x.id)
          .join();
  useEffect(() => {
    const s = seriesRef.current;
    if (!s || overlay.kind === 'bands' || !data) return;
    const tfMs = TF_MS[data.timeframe];
    // Phones: arrows only, the labels would overlap on a narrow chart.
    const labels = window.matchMedia('(min-width: 640px)').matches;
    const ids = new Set(markerKey.split(','));
    const markers = signals
      .filter((x) => ids.has(x.id))
      .sort((a, b) => a.atMs - b.atMs)
      .map((x): SeriesMarker<Time> => {
        const long = x.side === 'LONG';
        const time = (Math.floor(x.atMs / tfMs) * tfMs) / 1000;
        return x.stage === 'TRIGGERED'
          ? {
              time: time as UTCTimestamp,
              position: long ? 'belowBar' : 'aboveBar',
              shape: long ? 'arrowUp' : 'arrowDown',
              color: long ? COLORS.up : COLORS.down,
              text: labels ? `${long ? 'Long' : 'Short'} ${fmtPrice(x.entry)}` : '',
            }
          : {
              time: time as UTCTimestamp,
              position: long ? 'aboveBar' : 'belowBar',
              shape: 'circle',
              color: (x.outcomeR ?? 0) >= 0 ? COLORS.up : COLORS.down,
              text: labels && x.outcomeR !== null ? `${x.outcomeR >= 0 ? '+' : ''}${x.outcomeR.toFixed(1)}R` : '',
            };
      });
    s.markers.setMarkers(markers);
    // Keyed on ids and the candle range: a signal's levels and time never change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markerKey, data?.timeframe]);

  // Entry, stop and target of this screen's ideas still in play (READY or TRIGGERED).
  const ideas = activeSignals(
    signals.filter((x) => x.symbol === symbol),
    Date.now(),
  );
  const ideasKey = ideas.map((x) => x.id).join();
  useEffect(() => {
    const s = seriesRef.current;
    if (!s) return;
    const line = (price: number, color: string, title: string) =>
      s.candles.createPriceLine({ price, color, lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: true, title });
    const lines = ideas.flatMap((x) => [
      line(x.entry, COLORS.band, `${x.side === 'LONG' ? 'Long' : 'Short'} entry`),
      line(x.stop, COLORS.down, 'Stop'),
      ...(x.target === null ? [] : [line(x.target, COLORS.up, 'Target')]),
    ]);
    return () => {
      // The chart may already be gone on unmount.
      if (seriesRef.current === s) for (const l of lines) s.candles.removePriceLine(l);
    };
    // Keyed on signal ids: a signal's levels never change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ideasKey]);

  const bollinger = overlay.kind === 'bands' ? (monitors.find((m) => m.symbol === symbol && m.timeframe === timeframe) ?? null) : null;
  const last = data?.candles.at(-1);
  const price = data?.live.price ?? last?.close ?? null;
  const feed = data?.live.feedStatus ?? 'STALE';

  return (
    <section className="card chart" aria-label={`${screen.tab} chart`}>
      <div className="chart__toolbar">
        {symbolLocked ? (
          <span className="chart__symbol-locked" title="This strategy runs on gold (XAUUSD) only">
            {symbol}
          </span>
        ) : (
          <form
            className="chart__symbol"
            onSubmit={(e) => {
              e.preventDefault();
              const next = symbolDraft.trim().toUpperCase();
              if (next) onSymbolChange(next);
            }}
          >
            <input
              list="chart-symbols"
              value={symbolDraft}
              onChange={(e) => setSymbolDraft(e.target.value)}
              onBlur={() => setSymbolDraft(symbol)}
              aria-label="Symbol"
              maxLength={20}
              autoCapitalize="characters"
            />
            <datalist id="chart-symbols">
              {symbols.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          </form>
        )}
        <div className="seg" role="group" aria-label="Timeframe">
          {timeframes.map((tf) => (
            <button
              key={tf}
              type="button"
              className={tf === timeframe ? 'is-on' : ''}
              aria-pressed={tf === timeframe}
              onClick={() => onTimeframeChange(tf)}
            >
              {tf}
            </button>
          ))}
        </div>
      </div>

      <div className="chart__head">
        <div>
          <strong className="chart__price">{fmtPrice(price)}</strong>
          <span className={`badge ${feed === 'LIVE' ? 'badge--live' : 'badge--paused'}`}>
            {feed === 'LIVE' ? '● Live' : 'Feed Paused / Market Closed'}
          </span>
          {data?.historyStale && <span className="badge badge--paused">History cached</span>}
        </div>
        <div className="legend small">
          {overlay.kind === 'bands' && (
            <>
              <span className="sw sw--band" /> Bollinger 20, 2σ
              <span className="sw sw--mid" /> Middle
              {bollinger ? (
                <span className="muted">
                  ·{' '}
                  {bollinger.fsmState === 'NEUTRAL' ? 'Neutral' : bollinger.fsmState === 'ARMED_LOWER' ? 'Armed below' : 'Armed above'}
                </span>
              ) : (
                <span className="muted">· no monitor for this timeframe (add one for triggers and alerts)</span>
              )}
            </>
          )}
          {overlay.kind === 'sessions' &&
            SESSIONS.filter((x) => overlay.names.includes(x.name)).map((x) => (
              <span key={x.name}>
                <span className="sw sw--box" style={{ background: x.color }} /> {x.name} {x.start}–{x.end} (
                {gmtLabel(x.zone, Date.now())})
              </span>
            ))}
          {overlay.kind === 'donchian' && (
            <span>
              <span className="sw" style={{ background: COLORS.channel }} /> 20-candle high / low
            </span>
          )}
          {overlay.kind === 'priorDays' && (
            <span>
              <span className="sw" style={{ background: COLORS.level }} /> {overlay.label} high / low{' '}
              {levels ? `${fmtPrice(levels.low)} – ${fmtPrice(levels.high)}` : levels === null ? '(not enough history yet)' : '(loading)'}
            </span>
          )}
          {overlay.kind !== 'bands' && ideas.length > 0 && (
            <span>
              <span className="sw sw--band" /> {ideas.length} idea{ideas.length > 1 ? 's' : ''} in play
            </span>
          )}
        </div>
      </div>

      <div className="chart__canvas" ref={hostRef} />

      {error && <p className="error small">{error}</p>}
      {!data && !error && (
        <p className="muted small">
          Loading {symbol} {timeframe}…
        </p>
      )}
    </section>
  );
}
