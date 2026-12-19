import type { AccountCurrencies } from "./constants";
import { ALL_SOURCES } from "./sources";
import {
  balanceDisplayCurrency,
  scopeBalanceDetail,
  scopedMovements,
} from "./scope";
import type { Movement, RatesByDate } from "./ledger";

export interface AccountCardBalance {
  source: string;
  currency: string;
  total: number;
  totalInBase: number | null;
  unrated: string[];
}

export function accountCardBalances({
  sources,
  movements,
  accountCurrencies,
  baseCurrency,
  ratesByDate,
  asOf,
  heldSources,
}: {
  sources: ReadonlyArray<string>;
  movements: ReadonlyArray<Movement>;
  accountCurrencies: AccountCurrencies;
  baseCurrency: string;
  ratesByDate: RatesByDate;
  asOf: string;
  heldSources: ReadonlySet<string>;
}): AccountCardBalance[] {
  return [ALL_SOURCES, ...sources].map((source) => {
    const scoped = scopedMovements(movements, source);
    const currency = balanceDisplayCurrency(
      scoped,
      source,
      accountCurrencies,
      baseCurrency,
    );
    const detailIn = (code: string) =>
      scopeBalanceDetail(scoped, source, code, ratesByDate, asOf, heldSources);
    const own = detailIn(currency);
    const inBase = currency === baseCurrency ? null : detailIn(baseCurrency);
    return {
      source,
      currency,
      total: own.total,
      totalInBase: inBase?.total ?? null,
      unrated: [...new Set([...own.unrated, ...(inBase?.unrated ?? [])])],
    };
  });
}

export function unratedNote(codes: ReadonlyArray<string>): string | null {
  return codes.length === 0 ? null : `No rate for ${codes.join(", ")}`;
}
