import { asianBreakout, orb } from './rangeBreakout.js';
import { judas, pdSweep } from './sweepReclaim.js';
import { donchian } from './donchian.js';
import { turtleSoup } from './turtleSoup.js';
import type { Strategy, StrategyId } from './types.js';

/** Rule-based strategies. Bollinger Reversion keeps its own path in monitorService. Each module adds its line here. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const STRATEGIES: Partial<Record<StrategyId, Strategy<any, any>>> = {
  asian_breakout: asianBreakout,
  orb,
  donchian,
  turtle_soup: turtleSoup,
  judas,
  pd_sweep: pdSweep,
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function getStrategy(id: string): Strategy<any, any> | undefined {
  return Object.hasOwn(STRATEGIES, id) ? STRATEGIES[id as StrategyId] : undefined;
}
