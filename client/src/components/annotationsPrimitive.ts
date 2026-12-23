import type {
  AutoscaleInfo,
  IPrimitivePaneView,
  ISeriesPrimitive,
  ISeriesPrimitiveAxisView,
  Logical,
  SeriesAttachedParameter,
  Time,
} from 'lightweight-charts';
import { CHART } from '../lib/chartColors';
import type { Drawing } from '../lib/formation';
import { fmtPrice } from '../lib/format';

type Shape = Exclude<Drawing, { kind: 'marker' }>;
type Ctx = CanvasRenderingContext2D;

const DASH = { solid: [], dashed: [6, 4], dotted: [1, 3] } as const;
const FONT = '600 11px system-ui, -apple-system, sans-serif';
/** Past setups (earlier sessions, exited or cancelled ideas) stay visible but step back. */
export const FADED_ALPHA = 0.35;

/**
 * Logical bar index of the bar holding UTC second `t` in `times` (sorted bar open times).
 * Snaps inside the data, so a 5m time lands on its 1h bar; extrapolates by the last bar step past either end.
 */
export function logicalAt(times: readonly number[], t: number): number {
  const n = times.length;
  const step = n > 1 ? times[n - 1] - times[n - 2] : 60;
  if (t >= times[n - 1]) return n - 1 + Math.floor((t - times[n - 1]) / step);
  if (t < times[0]) return Math.floor((t - times[0]) / step);
  let lo = 0;
  let hi = n - 1; // times[lo] <= t < times[hi]
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t) lo = mid;
    else hi = mid;
  }
  return lo;
}

const PILL_H = 16;
const PILL_GAP = 2;

export interface Label {
  text: string;
  color: string;
  faded: boolean;
  /** Ray labels may move vertically to clear others; box labels stay on their box. */
  nudge: boolean;
  left: number;
  top: number;
  w: number;
}

const hits = (a: Label, b: Label) =>
  a.left < b.left + b.w && b.left < a.left + a.w && Math.abs(a.top - b.top) < PILL_H + PILL_GAP;

/**
 * Which labels to draw and where: box labels stay put, ray labels are pushed down past ones they would cover,
 * and faded (history) labels never move: dropped if they overlap. Mutates `top` of the labels it returns.
 */
export function layoutLabels(labels: readonly Label[]): Label[] {
  const placed: Label[] = [];
  const order = [...labels].sort(
    (a, b) => Number(a.faded) - Number(b.faded) || Number(a.nudge) - Number(b.nudge) || a.top - b.top,
  );
  for (const l of order) {
    for (let i = 0, p; l.nudge && !l.faded && i <= placed.length && (p = placed.find((q) => hits(l, q))); i++) {
      l.top = p.top + PILL_H + PILL_GAP;
    }
    if (l.faded && placed.some((q) => hits(l, q))) continue;
    placed.push(l);
  }
  return placed;
}

/** Small dark pill with coloured text, so a label reads over candles. */
function pill(ctx: Ctx, l: Label): void {
  ctx.globalAlpha = l.faded ? FADED_ALPHA : 1;
  ctx.fillStyle = `${CHART.panel}e6`;
  ctx.beginPath();
  ctx.roundRect(l.left, l.top, l.w, PILL_H, 4);
  ctx.fill();
  ctx.fillStyle = l.color;
  ctx.textBaseline = 'middle';
  ctx.fillText(l.text, l.left + 5, l.top + PILL_H / 2);
}

/** Draws formation boxes, rays and zones (markers go through the series markers plugin). */
export class AnnotationsPrimitive implements ISeriesPrimitive<Time> {
  private shapes: Shape[] = [];
  private times: number[] = [];
  private p: SeriesAttachedParameter<Time> | null = null;

  /** Media-space helpers, or null before attach or without candles. */
  private geo() {
    const p = this.p;
    if (!p || this.times.length === 0) return null;
    const ts = p.chart.timeScale();
    return {
      half: ts.options().barSpacing / 2,
      x: (t: number) => ts.logicalToCoordinate(logicalAt(this.times, t) as Logical),
      y: (price: number) => p.series.priceToCoordinate(price),
    };
  }

  /** Media-space rectangle of a box or zone, or null when off the price scale. */
  private rect(g: NonNullable<ReturnType<AnnotationsPrimitive['geo']>>, d: Exclude<Shape, { kind: 'ray' }>, width: number) {
    const x1 = g.x(d.from);
    const x2 = d.kind === 'zone' && d.to === null ? width + g.half : g.x(d.to ?? 0);
    const yTop = g.y(d.kind === 'zone' ? d.top : d.high);
    const yBot = g.y(d.kind === 'zone' ? d.bottom : d.low);
    if (x1 === null || x2 === null || yTop === null || yBot === null) return null;
    const left = x1 - g.half;
    // from === to still gets one bar width
    return { left, top: Math.min(yTop, yBot), w: Math.max(2, x2 + g.half - left), h: Math.abs(yBot - yTop) };
  }

  // Zones and boxes sit behind the candles; level lines and their labels on top.
  private readonly back: IPrimitivePaneView = {
    zOrder: () => 'bottom',
    renderer: () => ({
      draw: (target) =>
        target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
          const g = this.geo();
          if (!g) return;
          for (const d of this.shapes) {
            if (d.kind === 'ray') continue;
            const color = CHART[d.color];
            ctx.globalAlpha = d.faded ? FADED_ALPHA : 1;
            const r = this.rect(g, d, mediaSize.width);
            if (!r) continue;
            const { left, top, w, h } = r;
            ctx.fillStyle = `${color}1f`; // ~12%, like TradingView's position tool
            ctx.fillRect(left, top, w, h);
            if (d.kind === 'box') {
              ctx.strokeStyle = color;
              ctx.lineWidth = 1;
              ctx.setLineDash(d.live ? [4, 3] : []);
              ctx.strokeRect(Math.round(left) + 0.5, Math.round(top) + 0.5, Math.round(w), Math.round(h));
              ctx.setLineDash([]);
            }
          }
          ctx.globalAlpha = 1;
        }),
    }),
  };

  private readonly front: IPrimitivePaneView = {
    zOrder: () => 'top',
    renderer: () => ({
      draw: (target) =>
        target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
          const g = this.geo();
          if (!g) return;
          ctx.font = FONT;
          const labels: Label[] = [];
          const label = (text: string, color: string, faded: boolean | undefined, nudge: boolean, left: number, top: number) => {
            const w = ctx.measureText(text).width + 10;
            // Keep every pill inside the pane: ends past the right edge (extrapolated times) would be cut.
            labels.push({ text, color, faded: !!faded, nudge, left: Math.max(2, Math.min(mediaSize.width - w - 2, nudge ? left - w : left)), top, w });
          };
          for (const d of this.shapes) {
            if (d.kind !== 'box' || !d.label) continue;
            const r = this.rect(g, d, mediaSize.width);
            // Above the box's top-left, full text, kept inside the pane on the left.
            if (r) label(d.live ? `● ${d.label}` : d.label, CHART[d.color], d.faded, false, Math.max(2, r.left), r.top - PILL_H - 3);
          }
          for (const d of this.shapes) {
            if (d.kind !== 'ray') continue;
            const color = CHART[d.color];
            ctx.globalAlpha = d.faded ? FADED_ALPHA : 1;
            const x1 = g.x(d.from);
            const x2 = d.to === null ? mediaSize.width : g.x(d.to);
            const y = g.y(d.price);
            if (x1 === null || x2 === null || y === null) continue;
            const yy = Math.round(y) + 0.5;
            ctx.strokeStyle = color;
            ctx.lineWidth = d.style === 'solid' ? 2 : 1; // a triggered entry reads heavier than pending levels
            ctx.setLineDash(DASH[d.style]);
            ctx.beginPath();
            ctx.moveTo(x1, yy);
            ctx.lineTo(x2, yy);
            ctx.stroke();
            ctx.setLineDash([]);
            // Right end, above the line (`left` here is the right edge; label() subtracts the width).
            // A short ended ray (e.g. range line cut at the trigger bar) keeps its line but not its label.
            const pw = ctx.measureText(d.label).width + 10;
            if (d.label && (d.to === null || x2 - x1 >= pw)) label(d.label, color, d.faded, true, Math.max(x1 + pw, x2 - 4), yy - 3 - PILL_H);
          }
          for (const l of layoutLabels(labels)) pill(ctx, l);
          ctx.globalAlpha = 1;
        }),
    }),
  };

  attached(p: SeriesAttachedParameter<Time>): void {
    this.p = p;
  }

  detached(): void {
    this.p = null;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return [this.back, this.front];
  }

  /** Price-scale tag for each level still running to the right edge, like a TradingView horizontal ray. */
  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    const p = this.p;
    if (!p) return [];
    return this.shapes.flatMap((d) =>
      d.kind === 'ray' && d.to === null && !d.faded
        ? [
            {
              coordinate: () => p.series.priceToCoordinate(d.price) ?? -100,
              text: () => fmtPrice(d.price),
              textColor: () => CHART.panel,
              backColor: () => CHART[d.color],
            },
          ]
        : [],
    );
  }

  /** Keep the live setup's levels on screen; faded history must not stretch the price scale. */
  autoscaleInfo(start: number, end: number): AutoscaleInfo | null {
    if (this.times.length === 0) return null;
    let min = Infinity;
    let max = -Infinity;
    for (const d of this.shapes) {
      if (d.faded || logicalAt(this.times, d.from) > end) continue;
      if (d.to !== null && logicalAt(this.times, d.to) < start) continue;
      const [lo, hi] = d.kind === 'ray' ? [d.price, d.price] : d.kind === 'zone' ? [d.bottom, d.top] : [d.low, d.high];
      min = Math.min(min, lo, hi);
      max = Math.max(max, lo, hi);
    }
    return min <= max ? { priceRange: { minValue: min, maxValue: max } } : null;
  }

  /** `times`: the on-screen candles' open times (UTC seconds, oldest first), used to place off-bar times. */
  set(drawings: readonly Drawing[], times: number[]): void {
    this.shapes = drawings.filter((d): d is Shape => d.kind !== 'marker');
    this.times = times;
    this.p?.requestUpdate();
  }
}
