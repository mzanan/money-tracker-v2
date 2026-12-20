import { ActionError } from "./actionError";
import { currencyScaleOrDefault, currencyDisplayDecimals } from "./currencies";
import type { FxRates } from "./constants";

export function convert(
  amount: number,
  from: string,
  to: string,
  rates: FxRates,
): number {
  if (from === to) return amount;
  const fromRate = rates[from];
  const toRate = rates[to];
  if (!fromRate || !toRate) {
    throw new ActionError(`Missing rate for ${!fromRate ? from : to}`);
  }
  return (amount / fromRate) * toRate;
}

function roundToDecimals(amount: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round((amount + Number.EPSILON) * factor) / factor;
}

export function roundToScale(amount: number, code: string): number {
  return roundToDecimals(amount, currencyScaleOrDefault(code));
}

export function roundForDisplay(amount: number, code: string): number {
  return roundToDecimals(amount, currencyDisplayDecimals(code));
}

export function toUsdPair(
  a: { amount: number; currency: string },
  b: { amount: number; currency: string },
  rates: FxRates | null,
): { usdA: number; usdB: number } | null {
  if (a.currency === b.currency) return { usdA: a.amount, usdB: b.amount };
  const rateA = rates?.[a.currency];
  const rateB = rates?.[b.currency];
  if (!rateA || !rateB) return null;
  return { usdA: a.amount / rateA, usdB: b.amount / rateB };
}

export function relativeUsdDiff(usdA: number, usdB: number): number | null {
  const reference = Math.max(usdA, usdB);
  if (reference <= 0) return null;
  return Math.abs(usdA - usdB) / reference;
}

export function isNegligible(amount: number): boolean {
  return Math.abs(amount) < 0.005;
}
