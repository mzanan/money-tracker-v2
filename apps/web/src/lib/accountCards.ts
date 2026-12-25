import type { api } from "@money-tracker/backend/api";
import {
  currencyDisplayDecimals,
  isSupportedCurrency,
  storageScale,
} from "@money-tracker/shared/ledger/currencies";
import type { FunctionReturnType } from "convex/server";

import { accountCardTone } from "./accountCardTone";

type Account = Pick<
  FunctionReturnType<typeof api.ledger.accounts>[number],
  "id" | "name" | "hold"
>;
type Balance = Pick<
  FunctionReturnType<typeof api.ledger.balances>[number],
  "accountId" | "currency" | "balance"
>;

const integer = new Intl.NumberFormat("en-US");

function formatBalance({ currency, balance }: Balance) {
  const scale = storageScale(currency);
  const units = BigInt(10 ** scale);
  const negative = balance < BigInt(0);
  const magnitude = negative ? -balance : balance;
  const whole = integer.format(magnitude / units);
  const fraction = (magnitude % units)
    .toString()
    .padStart(scale, "0")
    .replace(/0+$/, "")
    .padEnd(currencyDisplayDecimals(currency), "0");
  return {
    currency,
    amount: (negative ? "-" : "") + whole + (fraction ? "." + fraction : ""),
  };
}

export function accountCards(
  accounts: Account[] | Error | undefined,
  balances: Balance[] | Error | undefined,
) {
  if (accounts instanceof Error || balances instanceof Error)
    return { status: "failed" } as const;
  if (!accounts || !balances) return { status: "loading" } as const;
  const cards: AccountCardData[] = accounts.map(
    ({ id, name, hold }, index) => ({
      id,
      name,
      held: Boolean(hold),
      tone: accountCardTone(index),
      amounts: [],
    }),
  );
  const byAccount = new Map(cards.map((card) => [card.id, card]));
  for (const row of balances) {
    const card = byAccount.get(row.accountId);
    if (!card) continue;
    if (!isSupportedCurrency(row.currency))
      return { status: "failed" } as const;
    card.amounts.push(formatBalance(row));
  }
  return { status: "ready", cards } as const;
}

export interface AccountCardData {
  id: Account["id"];
  name: string;
  held: boolean;
  tone: string;
  amounts: ReturnType<typeof formatBalance>[];
}
