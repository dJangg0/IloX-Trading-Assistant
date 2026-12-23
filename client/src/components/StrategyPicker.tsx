import { useEffect, useRef } from 'react';
import { strategyStatus } from '../lib/screens';
import { STRATEGY_INFO } from '../lib/strategyInfo';
import { TIMEFRAMES, type MonitorView, type SignalDto, type StrategyId, type StrategyMeta } from '../lib/types';

/** The family tells a beginner how a strategy works in one word. */
const GROUPS: readonly { title: string; ids: readonly StrategyId[] }[] = [
  { title: 'Breakouts', ids: ['orb', 'asian_breakout', 'donchian'] },
  { title: 'Sweeps & fakeouts', ids: ['judas', 'pd_sweep', 'turtle_soup'] },
  { title: 'Mean reversion', ids: ['bollinger_reversion'] },
];

interface Props {
  /** Strategies to offer (Bollinger plus whatever /api/strategies listed). */
  available: readonly StrategyId[];
  strategies: readonly StrategyMeta[];
  selected: StrategyId;
  onSelect: (id: StrategyId) => void;
  signals: readonly SignalDto[];
  monitors: readonly MonitorView[];
  now: number;
}

/** "5m · Breakout · London 08:00–08:30": candles, style and window (parenthetical asides dropped). */
function detailLine(id: StrategyId): string {
  const info = STRATEGY_INFO[id];
  const tfs = info.signalTimeframes.length === TIMEFRAMES.length ? 'Any TF' : info.signalTimeframes.join('/');
  return `${tfs} · ${info.style} · ${info.when.replace(/\s*\(.*\)$/, '')}`;
}

/** Grouped strategy list. A listbox: arrow keys / Home / End move the selection, one row in the tab order. */
export function StrategyPicker({ available, strategies, selected, onSelect, signals, monitors, now }: Props) {
  const listRef = useRef<HTMLDivElement>(null);
  const groups = GROUPS.map((g) => ({ ...g, ids: g.ids.filter((id) => available.includes(id)) })).filter((g) => g.ids.length > 0);
  const order = groups.flatMap((g) => g.ids);

  // Below 1024px the list is a sideways-scrolling pill row: keep the selected pill centred.
  useEffect(() => {
    const row = listRef.current;
    const opt = document.getElementById(`pick-${selected}`);
    if (!row || !opt || row.scrollWidth <= row.clientWidth) return;
    const r = row.getBoundingClientRect();
    const o = opt.getBoundingClientRect();
    row.scrollTo({ left: row.scrollLeft + o.left + o.width / 2 - (r.left + r.width / 2) });
  }, [selected, order.length]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const i = order.indexOf(selected);
    const next =
      e.key === 'ArrowDown' || e.key === 'ArrowRight'
        ? order[(i + 1) % order.length]
        : e.key === 'ArrowUp' || e.key === 'ArrowLeft'
          ? order[(i - 1 + order.length) % order.length]
          : e.key === 'Home'
            ? order[0]
            : e.key === 'End'
              ? order[order.length - 1]
              : null;
    if (!next) return;
    e.preventDefault();
    onSelect(next);
    document.getElementById(`pick-${next}`)?.focus();
  };

  return (
    <nav className="picker" aria-label="Strategies">
      <div ref={listRef} className="picker__list" role="listbox" aria-label="Choose a strategy" onKeyDown={onKeyDown}>
        {groups.map((g, gi) => (
          <div key={g.title} className="picker__group" role="group" aria-labelledby={`pick-group-${gi}`}>
            <div id={`pick-group-${gi}`} className="picker__group-title">
              {g.title}
            </div>
            {g.ids.map((id) => {
              const info = STRATEGY_INFO[id];
              const on = id === selected;
              const experimental = strategies.find((s) => s.id === id)?.experimental ?? info.experimental;
              const status = strategyStatus(
                signals.filter((s) => s.strategy === id),
                monitors.filter((m) => m.strategy === id),
                now,
              );
              const detail = detailLine(id);
              return (
                <button
                  key={id}
                  id={`pick-${id}`}
                  type="button"
                  role="option"
                  aria-selected={on}
                  tabIndex={on ? 0 : -1}
                  className={`picker__item${on ? ' is-on' : ''}`}
                  onClick={() => onSelect(id)}
                  title={`${info.name}: ${info.when}`}
                >
                  <span className="picker__text">
                    <span className="picker__name">
                      {info.name}
                      {experimental && <span className="tag tag--exp">Exp</span>}
                    </span>
                    <span className="picker__detail">{detail}</span>
                  </span>
                  <span className={`pill pill--${status.tone}`}>{status.label}</span>
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </nav>
  );
}
