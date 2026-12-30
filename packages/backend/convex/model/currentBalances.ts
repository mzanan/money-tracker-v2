import { storageScale } from "@money-tracker/shared/ledger/currencies";
import {
  netWorthByCurrency,
  outstandingTotal,
} from "@money-tracker/shared/ledger/debts";
import { validDay } from "@money-tracker/shared/ledger/posting";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { listAccounts } from "./accounts";
import { balancesThroughDay } from "./balancesThroughDay";
import { checkedLiability, liabilities } from "./debts";
import { assetAccounts, assetBalance, valuationReader } from "./ledgerRead";

type Money = { currency: string; amount: bigint };

export async function readCurrentBalances(
  ctx: QueryCtx & { user: Doc<"users"> },
  { today, currency }: { today: string; currency: string },
) {
  if (!validDay(today)) throw new Error("Invalid balance date");
  storageScale(currency);
  const [accounts, sources] = await Promise.all([
    listAccounts(ctx, true),
    assetAccounts(ctx.db, ctx.user._id),
  ]);
  const ids = new Set(sources.map((source) => source._id));
  const opened = [];
  for await (const { debtId, currency, openedOn } of liabilities(ctx)) {
    if (openedOn > today) continue;
    ids.add(debtId);
    opened.push({ debtId, currency });
  }
  const sums = await balancesThroughDay(ctx, ids, today);
  const assets = [];
  const byAccount = new Map<Id<"accounts">, Money[]>(
    accounts.map(({ id }) => [id, []]),
  );
  for (const source of sources) {
    const balance = sums.get(source._id);
    if (balance === undefined) continue;
    const asset = assetBalance(ctx.db, source, balance);
    assets.push(asset);
    const amounts = byAccount.get(asset.accountId);
    if (!amounts) throw new Error("Asset without a visible account");
    amounts.push({ currency: asset.currency, amount: asset.balance });
  }
  const debts = opened.map(({ debtId, currency }) => {
    const balance = checkedLiability(sums.get(debtId) ?? null);
    return { currency, total: outstandingTotal(balance) };
  });

  const value = valuationReader(ctx.db, today);
  async function summarize(amounts: Money[]) {
    if (!amounts.length)
      return {
        status: "empty" as const,
        total: null,
        byCurrency: [],
        missingRates: [],
        quoteDates: [],
      };
    const { byCurrency, valuation } = await value(
      currency,
      amounts.map((money) => ({ money })),
    );
    return { byCurrency, ...valuation };
  }

  const available: Money[] = [];
  const held: Money[] = [];
  const rows = await Promise.all(
    accounts.map(async (account) => {
      const amounts = byAccount.get(account.id)!;
      const group = account.hold ? held : available;
      group.push(...amounts);
      return { ...account, ...(await summarize(amounts)) };
    }),
  );
  return {
    today,
    currency,
    accounts: rows,
    available: await summarize(available),
    held: await summarize(held),
    debtCount: debts.length,
    debt: await summarize(
      debts.map(({ currency, total }) => ({ currency, amount: total })),
    ),
    netWorth: await summarize(
      Array.from(netWorthByCurrency(assets, debts), ([currency, amount]) => ({
        currency,
        amount,
      })),
    ),
  };
}
