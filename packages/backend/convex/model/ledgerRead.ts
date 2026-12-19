import { validDay } from "@money-tracker/shared/ledger/posting";
import type { Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { minor } from "./amounts";
type Db = QueryCtx["db"];
export function transactionsIn(db: Db, userId: Id<"users">, month: string) {
  if (!validDay(month + "-01")) throw new Error("Invalid month");
  return db.query("ledgerTransactions").withIndex("by_user_day", (q) =>
    q
      .eq("userId", userId)
      .gte("occurredOn", month + "-01")
      .lte("occurredOn", month + "-31"),
  );
}
export function totalsIn(db: Db, userId: Id<"users">, month: string) {
  return db
    .query("accountMonthTotals")
    .withIndex("by_user_month", (q) =>
      q.eq("userId", userId).eq("month", month),
    );
}
export async function readBalances(db: Db, userId: Id<"users">) {
  const accounts = await db
    .query("ledgerAccounts")
    .withIndex("by_user_identity", (q) =>
      q.eq("userId", userId).eq("kind", "asset"),
    )
    .collect();
  return Promise.all(
    accounts.map(async (account) => {
      const rows = await db
        .query("accountMonthTotals")
        .withIndex("by_user_account_month", (q) =>
          q.eq("userId", userId).eq("accountId", account._id),
        )
        .collect();
      const balance = rows.reduce((sum, row) => sum + row.sum, BigInt(0));
      minor(balance);
      return { account, balance };
    }),
  );
}
export async function readMonth(db: Db, userId: Id<"users">, month: string) {
  const transactions = await transactionsIn(db, userId, month).collect();
  const totals = await totalsIn(db, userId, month).collect();
  const movements = await Promise.all(
    transactions.map(async (transaction) => ({
      transaction,
      entries: await db
        .query("ledgerEntries")
        .withIndex("by_transaction", (q) =>
          q.eq("transactionId", transaction._id),
        )
        .collect(),
      externalRefs: await db
        .query("ledgerExternalIds")
        .withIndex("by_transaction", (q) =>
          q.eq("transactionId", transaction._id),
        )
        .collect(),
    })),
  );
  return { movements, totals };
}
