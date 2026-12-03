/** Limits for the per-monitor strategy settings. Mirrors the server, which validates them again. */
export const BB_PERIOD = { min: 5, max: 100, default: 20 } as const;
export const BB_STD_DEV = { min: 0.5, max: 4, step: 0.1, default: 2 } as const;
export const REVERSION_PCT = { min: 10, max: 100, default: 85 } as const;

export function validPeriod(n: number): boolean {
  return Number.isInteger(n) && n >= BB_PERIOD.min && n <= BB_PERIOD.max;
}

export function validStdDev(n: number): boolean {
  return Number.isFinite(n) && n >= BB_STD_DEV.min && n <= BB_STD_DEV.max;
}
