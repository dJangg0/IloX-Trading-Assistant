/**
 * One chart vocabulary for every strategy: the chart, the setup tracker and the "how it works" keys all use these.
 * Levels never share a hex with the candles, so they stand out (see .context/research/ui-research.md (d)).
 */
export const CHART = {
  up: '#10b981', // BUY marker, win
  down: '#f43f5e', // SELL marker, loss
  candleUp: '#4b9c8e',
  candleDown: '#b35a5a',
  building: '#f59e0b', // a range still forming (box grows live)
  locked: '#38bdf8', // a range or level that is fixed and watched
  entry: '#e2e8f0', // neutral white: differs from stop/target and from the amber of a building box
  stop: '#f43f5e',
  target: '#10b981',
  sweep: '#a855f7', // price poked beyond a level
  cancelled: '#64748b',
  band: '#a78bfa',
  mid: '#94a3b8',
  text: '#8a94a6',
  grid: '#1a2030',
  border: '#252d3d',
  panel: '#121722',
} as const;

export type ChartColor = keyof typeof CHART;
