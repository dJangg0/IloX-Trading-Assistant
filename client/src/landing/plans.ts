/** Marketing data shared by the landing sections. Paid plans are not purchasable yet (no billing); every CTA creates a free account. */

export interface Strategy {
  name: string;
  /** Indicators the strategy combines. */
  indicators: string;
  /** True for strategies the alert engine actually runs today; the rest are on the roadmap. */
  live?: boolean;
  /** Live but close to a coin flip in published tests. */
  experimental?: boolean;
}

export const STRATEGIES: Strategy[] = [
  { name: 'Bollinger Reversion', indicators: 'Bollinger Bands', live: true },
  { name: 'Asian Breakout', indicators: 'Gold · Asian session range', live: true },
  { name: 'Opening Range Breakout', indicators: 'Gold · Asia, London and New York opens', live: true },
  { name: 'Donchian Breakout', indicators: 'Gold · 20-candle channel', live: true },
  { name: 'Judas Swing', indicators: 'Gold · false break of the Asian range', live: true, experimental: true },
  { name: 'Previous-Day Sweep', indicators: "Gold · yesterday's high and low", live: true, experimental: true },
  { name: 'Turtle Soup', indicators: 'Gold · failed 20-day break', live: true, experimental: true },
  { name: 'RSI Exhaustion', indicators: 'RSI' },
  { name: 'MACD Momentum Cross', indicators: 'MACD + Signal' },
  { name: 'EMA Ribbon Trend', indicators: 'EMA 8/21/55' },
  { name: 'Stochastic Snapback', indicators: 'Stochastic + BB' },
  { name: 'Keltner Breakout', indicators: 'Keltner + ATR' },
  { name: 'Supertrend Flip', indicators: 'Supertrend + ATR' },
  { name: 'Ichimoku Cloud Edge', indicators: 'Ichimoku' },
  { name: 'Fibonacci Confluence', indicators: 'Fib + RSI + EMA' },
  { name: 'Custom Strategy Builder', indicators: 'Any combination' },
];

export type PlanId = 'free' | 'standard' | 'elite';

export interface Plan {
  id: PlanId;
  name: string;
  tagline: string;
  /** USD per month; 0 means free. */
  monthly: number;
  /** USD per month when billed yearly. */
  yearly: number;
  /** How many entries of STRATEGIES this plan unlocks, in order. */
  strategies: number;
  features: string[];
  highlight?: boolean;
}

export const PLANS: Plan[] = [
  {
    id: 'free',
    name: 'Freemium',
    tagline: 'Learn the edge',
    monthly: 0,
    yearly: 0,
    strategies: 2,
    features: ['Bollinger Reversion + Asian Breakout', 'Push alerts', 'Gold & silver feeds'],
  },
  {
    id: 'standard',
    name: 'Standard',
    tagline: 'Trade the full playbook',
    monthly: 29,
    yearly: 23,
    strategies: 7,
    features: ['Up to 7 strategies', 'All commodity feeds', 'Multi-timeframe alerts'],
    highlight: true,
  },
  {
    id: 'elite',
    name: 'Elite',
    tagline: 'Every edge, no limits',
    monthly: 79,
    yearly: 63,
    strategies: STRATEGIES.length,
    features: ['All strategies + custom builder', 'All commodity feeds', 'Early access to new strategies'],
  },
];
