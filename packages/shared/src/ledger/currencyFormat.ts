import { currencyDisplayDecimals, currencyScaleOrDefault } from "./currencies";
import { roundForDisplay, convert } from "./currencyMath";
import type { FxRates } from "./constants";

export interface FormatOptions {
  signed?: boolean;
  compact?: boolean;
  precise?: boolean;
}

export function formatAmount(
  amount: number,
  code: string,
  options: FormatOptions = {},
): string {
  const decimals = currencyDisplayDecimals(code);
  const maxDecimals = options.precise ? currencyScaleOrDefault(code) : decimals;
  const abs = Math.abs(amount);
  const plain = new Intl.NumberFormat("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: maxDecimals,
  }).format(abs);
  if (!/[1-9]/.test(plain)) return options.compact ? "0" : plain;
  const num = options.compact
    ? new Intl.NumberFormat(
        "en-US",
        abs < 1
          ? { maximumSignificantDigits: 2 }
          : { notation: "compact", maximumFractionDigits: abs >= 1000 ? 1 : 0 },
      ).format(abs)
    : plain;
  const sign = amount < 0 ? "-" : options.signed ? "+" : "";
  return `${sign}${num}`;
}

export function displaysAsZero(amount: number, code: string): boolean {
  return !/[1-9]/.test(formatAmount(amount, code));
}

export function formatMoney(
  amount: number,
  code: string,
  options: FormatOptions = {},
): string {
  return `${formatAmount(amount, code, options)} ${code}`;
}

export function kindSign(kind: string): "+" | "-" | "" {
  if (kind === "income") return "+";
  return kind === "transfer" ? "" : "-";
}

export function legSign(
  kind: string,
  direction: "sent" | "received" | undefined,
): "+" | "-" | "" {
  if (direction === "sent") return "-";
  if (direction === "received") return "+";
  return kindSign(kind);
}

export function signedBalance(
  value: number,
  currency: string,
): { signed: string; positive: boolean } {
  return {
    signed: formatMoney(value, currency, { signed: true }),
    positive: value >= 0,
  };
}

export function formatConverted(
  amount: number,
  from: string,
  to: string,
  rates: FxRates | null | undefined,
  options: FormatOptions = {},
): string | null {
  if (from === to || !rates) return null;
  try {
    const rounded = roundForDisplay(convert(amount, from, to, rates), to);
    return formatMoney(rounded === 0 ? 0 : rounded, to, options);
  } catch {
    return null;
  }
}

const STAT_COMPACT_FROM = 1_000;

export function formatStat(
  amount: number,
  code: string,
  options: Pick<FormatOptions, "signed"> = {},
): string {
  const compact = Math.abs(amount) >= STAT_COMPACT_FROM;
  return formatMoney(amount, code, { ...options, compact });
}

export function formatSignedStat(
  amount: number,
  code: string,
  direction: "in" | "out",
): { full: string; compact: string } {
  const value = direction === "out" ? -amount : amount;
  return {
    full: formatMoney(value, code, { signed: true }),
    compact: formatStat(value, code, { signed: true }),
  };
}

export function formatSignedOrNull(
  amount: number,
  code: string,
): string | null {
  return displaysAsZero(amount, code)
    ? null
    : formatMoney(amount, code, { signed: true });
}

export function formatSignedStatOrNull(
  amount: number,
  code: string,
  direction: "in" | "out",
): string | null {
  return displaysAsZero(amount, code)
    ? null
    : formatSignedStat(amount, code, direction).compact;
}
