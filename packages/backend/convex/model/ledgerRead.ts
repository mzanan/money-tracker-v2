import { validDay } from "@money-tracker/shared/ledger/posting";
import type { Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { aggregate } from "./amounts";
type Db = QueryCtx["db"];
function checkMonth(month: string) {
  if (!validDay(month + "-01")) throw new Error("Invalid month");
}
export function transactionsIn(db: Db, userId: Id<"users">, month: string) {
  checkMonth(month);
  return db.query("ledgerTransactions").withIndex("by_user_day", (q) =>
    q
      .eq("userId", userId)
      .gte("occurredOn", month + "-01")
      .lte("occurredOn", month + "-31"),
  );
}
export function totalsIn(db: Db, userId: Id<"users">, month: string) {
  checkMonth(month);
  return db
    .query("accountMonthTotals")
    .withIndex("by_user_month", (q) =>
      q.eq("userId", userId).eq("month", month),
    );
}
export async function accountBalance(
  db: Db,
  userId: Id<"users">,
  accountId: Id<"ledgerAccounts">,
) {
  const rows = await db
    .query("accountMonthTotals")
    .withIndex("by_user_account_month", (q) =>
      q.eq("userId", userId).eq("accountId", accountId),
    )
    .collect();
  return aggregate(rows.reduce((sum, row) => sum + row.sum, BigInt(0)));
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
      const balance = await accountBalance(db, userId, account._id);
      return { account, balance };
    }),
  );
}
export async function readMonth(
  db: Db,
  userId: Id<"users">,
  month: string,
  cursor: string | null = null,
) {
  checkMonth(month);
  const page = await db
    .query("ledgerEntries")
    .withIndex("by_user_movement_month", (q) =>
      q.eq("userId", userId).eq("movementMonth", month),
    )
    .paginate({ cursor, numItems: 8 });
  const movements = await Promise.all(
    page.page.map(async (first) => {
      const transaction = await db.get(
        "ledgerTransactions",
        first.transactionId,
      );
      if (!transaction || transaction.userId !== userId)
        throw new Error("Missing transaction");
      const remaining = await db
        .query("ledgerEntries")
        .withIndex("by_transaction_remaining", (q) =>
          q
            .eq("transactionId", transaction._id)
            .eq("movementMonth", null)
            .gte("occurredOn", month + "-01")
            .lte("occurredOn", month + "-31"),
        )
        .collect();
      const externalRefs = await db
        .query("ledgerExternalIds")
        .withIndex("by_transaction", (q) =>
          q.eq("transactionId", transaction._id),
        )
        .collect();
      return {
        transaction,
        occurredOn: first.occurredOn,
        entries: [first, ...remaining],
        externalRefs,
      };
    }),
  );
  return { movements, nextCursor: page.isDone ? null : page.continueCursor };
}
