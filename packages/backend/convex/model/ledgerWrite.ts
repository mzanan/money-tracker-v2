import { convexToJson } from "convex/values";
import {
  accountName,
  LEDGER_KEYS,
  type AccountRef,
} from "@money-tracker/shared/ledger/accounts";
import {
  postingError,
  validDay,
  type LedgerDraft,
} from "@money-tracker/shared/ledger/posting";
import { scaleResolver } from "@money-tracker/shared/ledger/scale";
import { getCurrency } from "@money-tracker/shared/ledger/currencies";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { minor, stored } from "./amounts";

type Writer = Pick<MutationCtx, "db"> & { user: Doc<"users"> };
type Transaction = Id<"ledgerTransactions">;
const systemKeys: Record<AccountRef["kind"], string[]> = {
  asset: [],
  expense: [LEDGER_KEYS.uncategorized, LEDGER_KEYS.fees],
  income: [LEDGER_KEYS.uncategorized],
  bridge: [LEDGER_KEYS.fx],
  pending: [LEDGER_KEYS.pendingOrigin],
  transit: [LEDGER_KEYS.transit],
  equity: [LEDGER_KEYS.opening],
};
async function resolve({ db, user }: Writer, ref: AccountRef) {
  const { currency, kind, key } = ref;
  const asset = getCurrency(currency).crypto
    ? await db
        .query("cryptoAssets")
        .withIndex("by_code", (q) => q.eq("code", currency))
        .unique()
    : null;
  scaleResolver(asset ? [asset] : [])(currency);
  const found = await db
    .query("ledgerAccounts")
    .withIndex("by_user_identity", (q) =>
      q
        .eq("userId", user._id)
        .eq("kind", kind)
        .eq("key", key)
        .eq("currency", currency),
    )
    .unique();
  if (found) return found._id;
  if (!systemKeys[kind].includes(key))
    throw new Error("Unknown account or currency");
  return db.insert("ledgerAccounts", {
    ...ref,
    userId: user._id,
    name: accountName(ref, {}),
    createdAt: Date.now(),
  });
}

async function duplicate(
  { db, user }: Writer,
  draft: LedgerDraft,
  id?: Transaction,
) {
  const error = postingError(draft);
  if (error) throw new Error(error);
  if (
    !Number.isFinite(Date.parse(draft.occurredAt)) ||
    (draft.budgetMonth != null && !validDay(draft.budgetMonth + "-01"))
  )
    throw new Error("Invalid date");
  const seen = new Set<string>();
  let existing: Transaction | undefined;
  for (const { origin, externalId } of draft.externalRefs) {
    const key = JSON.stringify([origin, externalId]);
    if (!origin || !externalId || seen.has(key))
      throw new Error("Invalid external reference");
    seen.add(key);
    const match = await db
      .query("ledgerExternalIds")
      .withIndex("by_user_origin_external", (q) =>
        q
          .eq("userId", user._id)
          .eq("origin", origin)
          .eq("externalId", externalId),
      )
      .unique();
    if (!match) continue;
    if (
      (id && match.transactionId !== id) ||
      (existing && existing !== match.transactionId)
    )
      throw new Error("Conflicting external references");
    existing = match.transactionId;
  }
  return existing;
}
type Entry = Pick<
  Doc<"ledgerEntries">,
  "occurredOn" | "accountId" | "currency" | "amount"
>;
async function adjust({ db, user }: Writer, entry: Entry, direction: 1 | -1) {
  const { accountId, currency } = entry,
    userId = user._id,
    month = entry.occurredOn.slice(0, 7);
  const row = await db
    .query("accountMonthTotals")
    .withIndex("by_user_account_month", (q) =>
      q.eq("userId", userId).eq("accountId", accountId).eq("month", month),
    )
    .unique();
  const sum =
    (row?.sum ?? BigInt(0)) + (direction === 1 ? entry.amount : -entry.amount);
  minor(sum);
  const count = (row?.count ?? 0) + direction;
  if (count < 0 || (!count && sum !== BigInt(0)))
    throw new Error("Inconsistent monthly total");
  if (!row)
    await db.insert("accountMonthTotals", {
      userId,
      month,
      accountId,
      currency,
      sum,
      count,
    });
  else if (!count) await db.delete("accountMonthTotals", row._id);
  else await db.patch("accountMonthTotals", row._id, { sum, count });
}
async function mark({ db, user }: Writer, days: string[]) {
  for (const month of new Set(days.map((day) => day.slice(0, 7)))) {
    const userId = user._id,
      markedAt = Date.now();
    const row = await db
      .query("reconcileMarks")
      .withIndex("by_user_month", (q) =>
        q.eq("userId", userId).eq("month", month),
      )
      .unique();
    if (row)
      await db.patch("reconcileMarks", row._id, {
        markedAt: Math.max(markedAt, row.markedAt + 1),
      });
    else await db.insert("reconcileMarks", { userId, month, markedAt });
  }
}
async function write(
  ctx: Writer,
  { lines, externalRefs, ...header }: LedgerDraft,
  id?: Transaction,
) {
  const db = ctx.db,
    userId = ctx.user._id;
  const transactionId =
    id ??
    (await db.insert("ledgerTransactions", {
      ...header,
      userId,
      createdAt: Date.now(),
    }));
  if (id)
    await db.patch("ledgerTransactions", id, {
      ...header,
      transitDestination: header.transitDestination ?? null,
    });
  for (const { account, amount, ...rest } of lines) {
    const accountId = await resolve(ctx, account);
    const entry = {
      ...rest,
      userId,
      transactionId,
      accountId,
      currency: account.currency,
      amount: stored(amount),
    };
    await db.insert("ledgerEntries", entry);
    await adjust(ctx, entry, 1);
  }
  for (const ref of externalRefs)
    await db.insert("ledgerExternalIds", { userId, transactionId, ...ref });
  await mark(ctx, [header.occurredOn, ...lines.map((l) => l.occurredOn)]);
  return transactionId;
}
async function archive(ctx: Writer, transactionId: Transaction) {
  const db = ctx.db,
    userId = ctx.user._id;
  const transaction = await db.get("ledgerTransactions", transactionId);
  if (!transaction || transaction.userId !== userId)
    throw new Error("Unknown transaction");
  const entries = await db
    .query("ledgerEntries")
    .withIndex("by_transaction", (q) => q.eq("transactionId", transactionId))
    .collect();
  const refs = await db
    .query("ledgerExternalIds")
    .withIndex("by_transaction", (q) => q.eq("transactionId", transactionId))
    .collect();
  const snapshot = JSON.stringify(convexToJson({ transaction, entries, refs }));
  await db.insert("ledgerRevisions", {
    transactionId,
    userId,
    snapshot,
    createdAt: Date.now(),
  });
  for (const entry of entries) {
    await adjust(ctx, entry, -1);
    await db.delete("ledgerEntries", entry._id);
  }
  for (const ref of refs) await db.delete("ledgerExternalIds", ref._id);
  await mark(ctx, [
    transaction.occurredOn,
    ...entries.map((e) => e.occurredOn),
  ]);
}
export async function postTransaction(ctx: Writer, draft: LedgerDraft) {
  return (await duplicate(ctx, draft)) ?? write(ctx, draft);
}
export async function replaceTransaction(
  ctx: Writer,
  id: Transaction,
  draft: LedgerDraft,
) {
  await duplicate(ctx, draft, id);
  await archive(ctx, id);
  return write(ctx, draft, id);
}
export async function deleteTransaction(ctx: Writer, id: Transaction) {
  await archive(ctx, id);
  await ctx.db.delete("ledgerTransactions", id);
}
