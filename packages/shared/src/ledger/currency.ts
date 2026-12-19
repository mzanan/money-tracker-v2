import { ActionError } from "./actionError";
import {
  currencyScaleOrDefault,
  currencyDisplayDecimals,
  isSupportedCurrency,
} from "./currencies";
import type { AmountPrecision } from "./amount";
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

export function isValidAmountForCurrency(
  amount: number,
  code: string,
): boolean {
  return currencyScaleOrDefault(code) > 0 || Number.isInteger(amount);
}

export function amountValidationError(
  amount: number,
  code: string,
): string | null {
  return isValidAmountForCurrency(amount, code)
    ? null
    : `${code} has no decimals. Enter a whole number.`;
}

export function feeAmountError(
  fee: number,
  code: string,
  legAmount?: number,
): string | null {
  const amountError = amountValidationError(fee, code);
  if (amountError) return amountError;
  if (legAmount !== undefined && fee >= legAmount) {
    return "Fee must be less than the amount";
  }
  return null;
}

export function parseAmountInput(value: string): number | null {
  const num = Number(value.replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(num) && num > 0 ? num : null;
}

export function parseAndRoundAmount(
  raw: string,
  code: string,
): { ok: true; amount: number } | { ok: false; error: string } {
  const numericAmount = parseAmountInput(raw);
  if (numericAmount === null) {
    return { ok: false, error: "Enter an amount" };
  }
  const error = amountValidationError(numericAmount, code);
  if (error) {
    return { ok: false, error };
  }
  return { ok: true, amount: roundToScale(numericAmount, code) };
}

function stripLeadingZeros(digits: string): string {
  return digits.replace(/^0+(?=\d)/, "");
}

export function sanitizeAmountDigits(raw: string, decimals: number): string {
  const cleaned = raw.replace(/[^\d.]/g, "");
  if (decimals === 0) {
    const firstDot = cleaned.indexOf(".");
    const integerOnly = firstDot === -1 ? cleaned : cleaned.slice(0, firstDot);
    return stripLeadingZeros(integerOnly);
  }

  const firstDot = cleaned.indexOf(".");
  if (firstDot === -1) return stripLeadingZeros(cleaned);

  const integerPart = stripLeadingZeros(cleaned.slice(0, firstDot));
  const decimalPart = cleaned
    .slice(firstDot + 1)
    .replace(/\./g, "")
    .slice(0, decimals);
  return `${integerPart}.${decimalPart}`;
}

export function formatAmountDisplay(raw: string): string {
  if (!raw) return "";
  const [integerPart, decimalPart] = raw.split(".");
  const formattedInteger = integerPart
    ? Number(integerPart).toLocaleString("en-US")
    : "";
  return decimalPart !== undefined
    ? `${formattedInteger}.${decimalPart}`
    : formattedInteger;
}

export function countSignificantAmountChars(
  text: string,
  upTo: number,
): number {
  let count = 0;
  for (let i = 0; i < upTo && i < text.length; i++) {
    if (/[\d.]/.test(text[i]!)) count++;
  }
  return count;
}

export function positionAfterSignificantAmountChars(
  text: string,
  target: number,
): number {
  if (target <= 0) return 0;
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if (/[\d.]/.test(text[i]!)) {
      count++;
      if (count === target) return i + 1;
    }
  }
  return text.length;
}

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

const CODE_SUFFIX = /([\d,]+(?:\.\d+)?)\s+([A-Z]{3,4})\s*$/;

export function parseMoneySuffix(
  text: string | null | undefined,
): { amount: number; currency: string } | null {
  const match = text?.match(CODE_SUFFIX);
  if (!match) return null;
  const [, digits, currency] = match;
  if (!digits || !currency) return null;
  if (!isSupportedCurrency(currency)) return null;
  const amount = Number(digits.replace(/,/g, ""));
  if (!Number.isFinite(amount) || amount <= 0) return null;
  return { amount, currency };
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

export function toPlainDigits(amount: number): string {
  return amount.toLocaleString("en-US", {
    useGrouping: false,
    maximumFractionDigits: 20,
  });
}

export function amountInputScale(precision: AmountPrecision): number {
  return precision.currency !== undefined
    ? currencyScaleOrDefault(precision.currency)
    : precision.decimals;
}

export function toInputDigits(amount: number, code: string): string {
  const scale = currencyScaleOrDefault(code);
  const fixed = amount.toFixed(scale);
  const digits = scale > 0 ? fixed.replace(/\.?0+$/, "") : fixed;
  return parseAmountInput(digits) === null ? "" : digits;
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

export function isNegligible(amount: number): boolean {
  return Math.abs(amount) < 0.005;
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
