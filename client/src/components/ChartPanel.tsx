import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CandlestickSeries,
  LineSeries,
  LineStyle,
  createChart,
  createSeriesMarkers,
  type CandlestickData,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import { api } from '../lib/api';
import { CHART } from '../lib/chartColors';
import { fmtPrice } from '../lib/format';
import { formation, type Formation } from '../lib/formation';
import { donchianChannel, priorDaysLevels, type Levels } from '../lib/overlays';
import type { Screen } from '../lib/screens';
import { STRATEGY_INFO } from '../lib/strategyInfo';
import type { ChartCandle, ChartResponse, MonitorView, SignalDto, StrategyId, Timeframe } from '../lib/types';
import { AnnotationsPrimitive, logicalAt } from './annotationsPrimitive';
import { SetupTracker } from './SetupTracker';
import './chart.css';

/** Polls our own server, not Sifting: live candles come from the free tick stream, history is cached server-side. */
const POLL_MS = 1_000;
const CANDLES = 200;
/** Daily levels change once a day; the 1h history behind them is cached server-side until the next hourly close. */
const LEVELS_POLL_MS = 5 * 60_000;
/** The 5m feed behind session ranges and sweeps, when another timeframe is on screen. */
const FIVE_MIN_POLL_MS = 30_000;
const FIVE_MIN_CANDLES = 300;
const NEEDS_5M: ReadonlySet<StrategyId> = new Set(['asian_breakout', 'orb', 'judas', 'pd_sweep', 'turtle_soup']);
const NO_FORMATION: Formation = { steps: [], headline: '', focus: null, drawings: [] };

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
  /** Every timeframe the chart can show. */
  timeframes: readonly Timeframe[];
  /** Candles the rules run on. */
  signalTimeframes: readonly Timeframe[];
  onSymbolChange: (s: string) => void;
  onTimeframeChange: (tf: Timeframe) => void;
}

interface SeriesSet {
  candles: ISeriesApi<'Candlestick'>;
  /** Bollinger upper/middle/lower or Donchian upper/lower, depending on the screen. */
  lines: ISeriesApi<'Line'>[];
  markers: ISeriesMarkersPluginApi<Time>;
  annotations: AnnotationsPrimitive;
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
  signalTimeframes,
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
  const [candles5m, setCandles5m] = useState<ChartCandle[] | null>(null);
  const [hover, setHover] = useState<CandlestickData<Time> | null>(null);

  useEffect(() => setSymbolDraft(symbol), [symbol]);

  // Create the chart once per screen. autoSize keeps it responsive to the container.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const chart = createChart(host, {
      autoSize: true,
      layout: { background: { color: CHART.panel }, textColor: CHART.text, fontSize: 11, attributionLogo: false },
      grid: { vertLines: { color: CHART.grid }, horzLines: { color: CHART.grid } },
      rightPriceScale: { borderColor: CHART.border },
      timeScale: { borderColor: CHART.border, timeVisible: true, secondsVisible: false, rightOffset: 8 },
      crosshair: { mode: 0 },
    });

    const candles = chart.addSeries(CandlestickSeries, {
      upColor: CHART.candleUp,
      downColor: CHART.candleDown,
      wickUpColor: CHART.candleUp,
      wickDownColor: CHART.candleDown,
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
        ? [line(CHART.band, LineStyle.Solid), line(CHART.mid, LineStyle.Dotted), line(CHART.band, LineStyle.Solid)]
        : overlay.kind === 'donchian'
          ? [line(CHART.locked, LineStyle.Solid), line(CHART.locked, LineStyle.Solid)]
          : [];
    const annotations = new AnnotationsPrimitive();
    candles.attachPrimitive(annotations);
    seriesRef.current = { candles, lines, annotations, markers: createSeriesMarkers(candles, []), triggerLines: [] };
    chartRef.current = chart;
    chart.subscribeCrosshairMove((param) => {
      const bar = param.seriesData.get(candles);
      setHover(bar && 'open' in bar ? bar : null);
    });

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

  // Session ranges and sweeps are built from 5m candles; fetch them when another timeframe is on screen.
  const needs5m = NEEDS_5M.has(screen.id) && timeframe !== '5m';
  useEffect(() => {
    setCandles5m(null);
    if (!needs5m) return;
    let cancelled = false;
    const load = () =>
      api
        .chart(symbol, '5m', FIVE_MIN_CANDLES)
        .then((d) => !cancelled && setCandles5m(d.candles))
        .catch(() => undefined); // keep the last 5m candles; the main feed shows errors
    void load();
    const timer = setInterval(() => document.visibilityState === 'visible' && void load(), FIVE_MIN_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [symbol, needs5m]);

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
      if (data.triggers?.tBull != null) s.triggerLines.push(trigger(data.triggers.tBull, CHART.up, 'Bull'));
      if (data.triggers?.tBear != null) s.triggerLines.push(trigger(data.triggers.tBear, CHART.down, 'Bear'));
    } else if (overlay.kind === 'donchian') {
      const ch = donchianChannel(data.candles, 20);
      s.lines[0].setData(ch.upper.map((p) => ({ time: p.time as UTCTimestamp, value: p.value })));
      s.lines[1].setData(ch.lower.map((p) => ({ time: p.time as UTCTimestamp, value: p.value })));
    }

    // Fit once per symbol and timeframe so polling does not reset the user's zoom.
    // liveOnly in the key: when a monitor brings in past candles, fit once more to show them.
    const key = `${data.symbol}|${data.timeframe}|${data.liveOnly}`;
    if (fittedKey.current !== key) {
      chart.timeScale().fitContent();
      fittedKey.current = key;
    }
  }, [data, overlay]);

  const bollinger = overlay.kind === 'bands' ? (monitors.find((m) => m.symbol === symbol && m.timeframe === timeframe) ?? null) : null;
  const last = data?.candles.at(-1);
  const price = data?.live.price ?? last?.close ?? null;
  const feed = data?.live.feedStatus ?? 'STALE';
  const symbolSignals = useMemo(() => signals.filter((x) => x.symbol === symbol), [signals, symbol]);

  // What has formed so far and what to draw for it.
  const form = useMemo(
    () =>
      data
        ? formation({
            strategy: screen.id,
            candles: data.candles,
            timeframe: data.timeframe,
            candles5m: data.timeframe === '5m' ? data.candles : candles5m,
            levels: levels ?? null,
            signals: symbolSignals,
            monitor: bollinger,
            price,
            nowMs: data.asOf,
          })
        : NO_FORMATION,
    [data, candles5m, levels, symbolSignals, bollinger, price, screen.id],
  );

  // Drawings to the primitive, markers (formation's plus Bollinger alerts) to the markers plugin.
  useEffect(() => {
    const s = seriesRef.current;
    if (!s || !data || data.candles.length === 0) return;
    const times = data.candles.map((c) => c.time);
    s.annotations.set(form.drawings, times);

    // Phones: one word per marker ("BUY", "+2R"), longer labels would overlap on a narrow chart.
    const short = !window.matchMedia('(min-width: 640px)').matches;
    const text = (t: string) => (short ? t.split(' ')[0] : t);
    const onBar = (t: number) => times[Math.min(times.length - 1, logicalAt(times, t))] as UTCTimestamp;
    const markers: SeriesMarker<Time>[] = [
      ...data.alerts.map((a): SeriesMarker<Time> => {
        const time = a.time as UTCTimestamp;
        // Band touches: a small dot on the band side, so the reversion arrows still stand out.
        if (a.direction === 'LOWER_TOUCH' || a.direction === 'UPPER_TOUCH') {
          const lower = a.direction === 'LOWER_TOUCH';
          return { time, position: lower ? 'belowBar' : 'aboveBar', shape: 'circle', size: 0.5, color: CHART.building, text: '' };
        }
        const bull = a.direction === 'BULL_REVERSION';
        return {
          time,
          position: bull ? 'belowBar' : 'aboveBar',
          shape: bull ? 'arrowUp' : 'arrowDown',
          color: bull ? CHART.up : CHART.down,
          text: text(`${bull ? 'Bull' : 'Bear'} ${fmtPrice(a.price)}`),
        };
      }),
      ...form.drawings.flatMap((d): SeriesMarker<Time>[] =>
        d.kind === 'marker' && d.time >= times[0]
          ? [
              {
                time: onBar(d.time),
                // Pinned to the broken or swept level when formation gives one, else above/below the bar.
                ...(d.price === undefined
                  ? { position: d.position === 'above' ? ('aboveBar' as const) : ('belowBar' as const) }
                  : { position: d.position === 'above' ? ('atPriceTop' as const) : ('atPriceBottom' as const), price: d.price }),
                shape: d.shape,
                color: d.faded ? `${CHART[d.color]}59` : CHART[d.color], // 59 hex = ~35%
                text: text(d.text),
                size: d.shape.startsWith('arrow') ? 2 : 1,
              },
            ]
          : [],
      ),
    ];
    s.markers.setMarkers(markers.sort((a, b) => (a.time as number) - (b.time as number)));
  }, [data, form]);

  const bar = hover ?? last;
  const offFeed = !signalTimeframes.includes(timeframe);
  const info = STRATEGY_INFO[screen.id];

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
              {signalTimeframes.includes(tf) && signalTimeframes.length < timeframes.length && (
                <span className="chart__tf-dot" title="Signals use this timeframe" />
              )}
            </button>
          ))}
        </div>
        <div className="chart__quote">
          <strong className="chart__price">{fmtPrice(price)}</strong>
          <span className={`badge ${feed === 'LIVE' ? 'badge--live' : 'badge--paused'}`}>
            {feed === 'LIVE' ? '● Live' : 'Feed paused / market closed'}
          </span>
          {data?.historyStale && <span className="badge badge--paused">History cached</span>}
          {data?.liveOnly && (
            <span className="badge badge--paused" title="Past candles load once you add a monitor on this symbol">
              Live only
            </span>
          )}
        </div>
      </div>

      {offFeed && (
        <p className="chart__note small">
          <span>
            Signals use {signalTimeframes.join(' / ')} candles · you're viewing {timeframe}
          </span>
          <button type="button" className="chart__note-btn" onClick={() => onTimeframeChange(signalTimeframes[0])}>
            View {signalTimeframes[0]}
          </button>
        </p>
      )}

      <div className="chart__stage">
        <div className="chart__ohlc" aria-hidden="true">
          <span className="chart__ohlc-sym">
            {symbol} · {timeframe}
          </span>
          {bar && (
            <span style={{ color: CHART[bar.close >= bar.open ? 'up' : 'down'] }}>
              O <b>{fmtPrice(bar.open)}</b> H <b>{fmtPrice(bar.high)}</b> L <b>{fmtPrice(bar.low)}</b> C{' '}
              <b>{fmtPrice(bar.close)}</b>
            </span>
          )}
        </div>
        <div className="chart__canvas" ref={hostRef} />
      </div>

      <ul className="chart__key small" aria-label="Chart key">
        {info.chartKey.map((k) => (
          <li key={k.label}>
            <span className="chart__sw" style={{ background: CHART[k.color] }} /> {k.label}
          </li>
        ))}
        {overlay.kind === 'bands' && !bollinger && <li className="muted">No monitor on {timeframe}: add one for triggers and alerts</li>}
        {data?.liveOnly && <li className="muted">Showing candles since the feed started. Add a monitor to load past candles.</li>}
        {overlay.kind === 'priorDays' && levels === null && !data?.liveOnly && <li className="muted">Not enough history for {overlay.label} levels yet</li>}
      </ul>

      {error && <p className="error small">{error}</p>}
      {!data && !error && (
        <p className="muted small">
          Loading {symbol} {timeframe}…
        </p>
      )}

      <SetupTracker strategy={screen.id} formation={form} />
    </section>
  );
}
