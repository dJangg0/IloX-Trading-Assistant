import type { IPrimitivePaneView, ISeriesPrimitive, SeriesAttachedParameter, Time, UTCTimestamp } from 'lightweight-charts';
import type { SessionBox } from '../lib/sessions';

/** Draws each session as a shaded box from its first to its last candle, between its high and low, behind the candles. */
export class SessionBoxesPrimitive implements ISeriesPrimitive<Time> {
  private boxes: SessionBox[] = [];
  private p: SeriesAttachedParameter<Time> | null = null;

  private readonly view: IPrimitivePaneView = {
    zOrder: () => 'bottom',
    renderer: () => ({
      draw: (target) =>
        target.useMediaCoordinateSpace(({ context: ctx }) => {
          const p = this.p;
          if (!p) return;
          const ts = p.chart.timeScale();
          const half = ts.options().barSpacing / 2;
          ctx.font = '11px system-ui, sans-serif';
          for (const b of this.boxes) {
            const x1 = ts.timeToCoordinate(b.from as UTCTimestamp);
            const x2 = ts.timeToCoordinate(b.to as UTCTimestamp);
            const yHigh = p.series.priceToCoordinate(b.high);
            const yLow = p.series.priceToCoordinate(b.low);
            if (x1 === null || x2 === null || yHigh === null || yLow === null) continue;
            const left = x1 - half;
            const width = x2 - x1 + 2 * half;
            ctx.fillStyle = `${b.color}1f`; // ~12% opacity
            ctx.fillRect(left, yHigh, width, yLow - yHigh);
            ctx.strokeStyle = b.color;
            ctx.lineWidth = 1;
            ctx.strokeRect(left, yHigh, width, yLow - yHigh);
            ctx.fillStyle = b.color;
            ctx.fillText(b.name, left + 3, yHigh - 4);
          }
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
    return [this.view];
  }

  setBoxes(boxes: SessionBox[]): void {
    this.boxes = boxes;
    this.p?.requestUpdate();
  }
}
