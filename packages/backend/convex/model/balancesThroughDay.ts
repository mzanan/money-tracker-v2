import { CURRENCY_CODES } from "@money-tracker/shared/ledger/currencies";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { accountMonths } from "./ledgerRead";

type Reader = QueryCtx & { user: Doc<"users"> };
type Account = Id<"ledgerAccounts">;
type Totals = Map<Account, { sum: bigint; count: number }>;

function add(totals: Totals, { accountId, amount }: Doc<"ledgerEntries">) {
  const row = totals.get(accountId) ?? { sum: BigInt(0), count: 0 };
  row.sum += amount;
  row.count++;
  totals.set(accountId, row);
}

async function partialMonth(
  { db, user }: Reader,
  today: string,
  postedProbeLimit: number,
  accountId?: Account,
) {
  const month = today.slice(0, 7);
  async function* entries(future: boolean) {
    const rows = db.query("ledgerEntries");
    if (accountId) {
      yield* rows.withIndex("by_user_account_day", (q) => {
        const account = q.eq("userId", user._id).eq("accountId", accountId);
        return future
          ? account.gt("occurredOn", today).lte("occurredOn", month + "-31")
          : account.gte("occurredOn", month + "-01").lte("occurredOn", today);
      });
    } else {
      yield* rows.withIndex("by_user_day", (q) => {
        const owner = q.eq("userId", user._id);
        return future
          ? owner.gt("occurredOn", today).lte("occurredOn", month + "-31")
          : owner.gte("occurredOn", month + "-01").lte("occurredOn", today);
      });
    }
  }

  const posted: Totals = new Map();
  const future: Totals = new Map();
  const throughToday = entries(false);
  let probes = 0;
  try {
    for await (const later of entries(true)) {
      if (probes < postedProbeLimit) {
        const earlier = await throughToday.next();
        if (earlier.done) return { totals: posted, subtract: false };
        add(posted, earlier.value);
        probes++;
      }
      add(future, later);
    }
    return { totals: future, subtract: true };
  } finally {
    await throughToday.return(undefined);
  }
}

export async function balancesThroughDay(
  ctx: Reader,
  ids: Set<Account>,
  today: string,
) {
  const month = today.slice(0, 7);
  const sums = new Map<Account, bigint>();
  const current: Totals = new Map();
  function include(id: Account, amount: bigint) {
    sums.set(id, (sums.get(id) ?? BigInt(0)) + amount);
  }
  async function history(rows: AsyncIterable<Doc<"accountMonthTotals">>) {
    for await (const row of rows) {
      if (!ids.has(row.accountId)) continue;
      if (row.month === month) current.set(row.accountId, row);
      else include(row.accountId, row.sum);
    }
  }

  const quoteRanges = CURRENCY_CODES.length * 2;
  const { databaseQueries } = await ctx.meta.getTransactionMetrics();
  if (ids.size + 2 + quoteRanges <= databaseQueries.remaining) {
    await Promise.all(
      Array.from(ids, (id) =>
        history(accountMonths(ctx.db, ctx.user._id, id, month)),
      ),
    );
  } else {
    await history(
      ctx.db
        .query("accountMonthTotals")
        .withIndex("by_user_month", (q) =>
          q.eq("userId", ctx.user._id).lte("month", month),
        ),
    );
  }
  if (!current.size) return sums;
  const budget = await ctx.meta.getTransactionMetrics();
  const byAccount =
    current.size * 2 + quoteRanges <= budget.databaseQueries.remaining;
  const scans = byAccount ? current.size : 1;
  const comparisonBudget = Math.floor(budget.documentsRead.remaining / 2);
  const postedProbeLimit = Math.ceil(comparisonBudget / (2 * scans));
  const grouped = byAccount
    ? null
    : await partialMonth(ctx, today, postedProbeLimit);
  for (const [id, row] of current) {
    const side =
      grouped ?? (await partialMonth(ctx, today, postedProbeLimit, id));
    const part = side.totals.get(id);
    if (!side.subtract) {
      if (part) include(id, part.sum);
    } else if (part?.count !== row.count) {
      include(id, row.sum - (part?.sum ?? BigInt(0)));
    }
  }
  return sums;
}
