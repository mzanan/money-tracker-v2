import { currencyScaleOrDefault, isSupportedCurrency } from "./currencies";
import type { AmountPrecision } from "./amount";
import { roundToScale } from "./currencyMath";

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
