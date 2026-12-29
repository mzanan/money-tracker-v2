import { netWorthByCurrency } from "./debts";
import { heldAccountIds } from "./sources";

type Asset = { accountId: string; currency: string; balance: bigint };
type Debt = { currency: string; total: bigint };
type Accounts = Parameters<typeof heldAccountIds>[0];

export function balanceSummaryByCurrency(
  accounts: Accounts,
  assets: readonly Asset[],
  debts: readonly Debt[],
) {
  const known = new Set(accounts.map(({ id }) => id));
  const held = heldAccountIds(accounts);
  const rows = Array.from(
    netWorthByCurrency(assets, debts),
    ([currency, netWorth]) => ({
      currency,
      available: BigInt(0),
      held: BigInt(0),
      debt: BigInt(0),
      debtCount: 0,
      netWorth,
    }),
  );
  const byCurrency = new Map(rows.map((row) => [row.currency, row]));
  for (const { accountId, currency, balance } of assets) {
    if (!known.has(accountId))
      throw new Error("Asset without a visible account");
    const row = byCurrency.get(currency)!;
    if (held.has(accountId)) row.held += balance;
    else row.available += balance;
  }
  for (const { currency, total } of debts) {
    const row = byCurrency.get(currency)!;
    row.debt += total;
    row.debtCount++;
  }
  return rows;
}
