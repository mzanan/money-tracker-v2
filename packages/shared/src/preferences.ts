import {
  DEFAULT_BASE_CURRENCY,
  isSupportedCurrency,
} from "./ledger/currencies";

export const defaultPreferences = {
  baseCurrency: DEFAULT_BASE_CURRENCY,
  currencies: [DEFAULT_BASE_CURRENCY],
  timezone: null,
  defaultAccountId: null,
};

export function validatePreferences(input: {
  baseCurrency: string;
  currencies: string[];
  timezone: string | null;
}) {
  const { currencies, baseCurrency, timezone } = input;
  if (!currencies.includes(baseCurrency))
    throw new Error("Base currency must be selected");
  if (!currencies.every(isSupportedCurrency))
    throw new Error("Unsupported currency");
  if (new Set(currencies).size !== currencies.length)
    throw new Error("Duplicate currencies");
  if (timezone !== null) {
    if (!/^[a-z]/i.test(timezone)) throw new Error("Invalid time zone");
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    } catch {
      throw new Error("Invalid time zone");
    }
  }
}
