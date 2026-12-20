import { convexToJson, getDocumentSize } from "convex/values";
import {
  systemAccountName,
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
import { accountBalance } from "./ledgerRead";
import { aggregate, stored } from "./amounts";
import { initialVersion, nextVersion } from "./versions";

const MAX_REVISION_BYTES = 1024 * 1024 - 128;

type Writer = Pick<MutationCtx, "db"> & { user: Doc<"users"> };
type Transaction = Id<"ledgerTransactions">;
export type EditTarget = { id: Transaction; expectedVersion: number };
async function resolve({ db, user }: Writer, ref: AccountRef) {
  const { currency, kind, key } = ref;
  const asset = getCurrency(currency).crypto
    ? await db
        .query("cryptoAssets")
        .withIndex("by_code", (q) => q.eq("code", currency))
        .unique()
    : null;
  scaleResolver(asset ? [asset] : [])(currency);
  let name = systemAccountName(ref);
  if (kind === "asset") {
    const id = db.normalizeId("accounts", key);
    const owner = id ? await db.get("accounts", id) : null;
    if (!owner || owner.userId !== user._id) throw new Error("Unknown account");
    if (owner.currencies.length && !owner.currencies.includes(currency))
      throw new Error("Currency not allowed");
    name = currency;
  }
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

  if (!name) throw new Error("Unknown account or currency");
  return db.insert("ledgerAccounts", {
    ...ref,
    userId: user._id,
    name,
    createdAt: Date.now(),
  });
}

async function validateDraft(
  { db, user }: Writer,
  draft: LedgerDraft,
  id?: Transaction,
) {
  const error = postingError(draft);
  if (error) throw new Error(error);
  if (draft.recurringId !== null)
    throw new Error("Recurring payments are not available");
  if (
    !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(
      draft.occurredAt,
    ) ||
    !validDay(draft.occurredAt.slice(0, 10)) ||
    !Number.isFinite(Date.parse(draft.occurredAt)) ||
    (draft.budgetMonth != null && !validDay(draft.budgetMonth + "-01"))
  )
    throw new Error("Invalid date");
  if (draft.transitDestination != null) {
    const target = db.normalizeId("accounts", draft.transitDestination);
    const owner = target ? await db.get("accounts", target) : null;
    if (!owner || owner.userId !== user._id) throw new Error("Unknown account");
  }
  const seen = new Set<string>();
  let unmatched = false;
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
    if (!match) {
      unmatched = true;
      continue;
    }
    if (
      (id && match.transactionId !== id) ||
      (existing && existing !== match.transactionId)
    )
      throw new Error("Conflicting external references");
    existing = match.transactionId;
  }
  if (existing && unmatched && !id)
    throw new Error("Partial external reference match");
  return existing;
}
type Entry = Pick<
  Doc<"ledgerEntries">,
  "occurredOn" | "accountId" | "currency" | "amount"
>;
type Delta = Pick<Entry, "accountId" | "currency"> & {
  month: string;
  sum: bigint;
  count: number;
};
function accumulate(
  deltas: Map<string, Delta>,
  entry: Entry,
  direction: 1 | -1,
) {
  const { accountId, currency } = entry;
  const month = entry.occurredOn.slice(0, 7);
  const key = accountId + "|" + month;
  const delta = deltas.get(key) ?? {
    accountId,
    currency,
    month,
    sum: BigInt(0),
    count: 0,
  };
  delta.sum += direction === 1 ? entry.amount : -entry.amount;
  delta.count += direction;
  deltas.set(key, delta);
}
async function adjust({ db, user }: Writer, delta: Delta) {
  const { accountId, currency, month } = delta;
  const userId = user._id;
  const row = await db
    .query("accountMonthTotals")
    .withIndex("by_user_account_month", (q) =>
      q.eq("userId", userId).eq("accountId", accountId).eq("month", month),
    )
    .unique();
  const sum = (row?.sum ?? BigInt(0)) + delta.sum;
  aggregate(sum);
  const count = (row?.count ?? 0) + delta.count;
  if (count < 0 || (!count && sum !== BigInt(0)))
    throw new Error("Inconsistent monthly total");
  if (!row && !count) return;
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
async function applyDeltas(ctx: Writer, deltas: Map<string, Delta>) {
  const accounts = new Set<Id<"ledgerAccounts">>();
  for (const delta of deltas.values()) {
    await adjust(ctx, delta);
    if (delta.sum !== BigInt(0)) accounts.add(delta.accountId);
  }
  for (const accountId of accounts) {
    const account = await ctx.db.get("ledgerAccounts", accountId);
    if (account?.kind === "asset")
      await accountBalance(ctx.db, ctx.user._id, accountId);
  }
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
  deltas: Map<string, Delta>,
  replacement?: { id: Transaction; version: number },
) {
  const db = ctx.db,
    userId = ctx.user._id;
  const transactionId =
    replacement?.id ??
    (await db.insert("ledgerTransactions", {
      ...header,
      userId,
      version: initialVersion,
      createdAt: Date.now(),
    }));
  if (replacement)
    await db.patch("ledgerTransactions", transactionId, {
      ...header,
      version: replacement.version,
      transitDestination: header.transitDestination ?? null,
    });
  const firstByMonth = new Map<string, number>();
  for (const [index, line] of lines.entries()) {
    const month = line.occurredOn.slice(0, 7);
    const first = firstByMonth.get(month);
    if (first === undefined || line.occurredOn < lines[first].occurredOn)
      firstByMonth.set(month, index);
  }
  for (const [index, line] of lines.entries()) {
    const month = line.occurredOn.slice(0, 7);
    const { account, amount, ...rest } = line;
    const accountId = await resolve(ctx, account);
    const entry = {
      ...rest,
      movementMonth: firstByMonth.get(month) === index ? month : null,
      userId,
      transactionId,
      accountId,
      currency: account.currency,
      amount: stored(amount),
    };
    await db.insert("ledgerEntries", entry);
    accumulate(deltas, entry, 1);
  }
  for (const ref of externalRefs)
    await db.insert("ledgerExternalIds", { userId, transactionId, ...ref });
  const { revision } = await revisionOf(ctx, transactionId);
  if (getDocumentSize(revision) > MAX_REVISION_BYTES)
    throw new Error("Movement is too large to archive");
  await applyDeltas(ctx, deltas);
  await mark(ctx, [header.occurredOn, ...lines.map((l) => l.occurredOn)]);
  return transactionId;
}
async function revisionOf(ctx: Writer, transactionId: Transaction) {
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
  const revision = {
    transactionId,
    userId,
    snapshot,
    createdAt: Date.now(),
  };
  return { revision, transaction, entries, refs };
}
async function archive(
  ctx: Writer,
  { id: transactionId, expectedVersion }: EditTarget,
  deltas = new Map<string, Delta>(),
) {
  const { db } = ctx;
  const { revision, transaction, entries, refs } = await revisionOf(
    ctx,
    transactionId,
  );
  const version = nextVersion(transaction, expectedVersion);
  await db.insert("ledgerRevisions", revision);
  for (const entry of entries) {
    accumulate(deltas, entry, -1);
    await db.delete("ledgerEntries", entry._id);
  }
  for (const ref of refs) await db.delete("ledgerExternalIds", ref._id);
  await mark(ctx, [
    transaction.occurredOn,
    ...entries.map((e) => e.occurredOn),
  ]);
  return { deltas, replacement: { id: transactionId, version } };
}
export async function postTransaction(ctx: Writer, draft: LedgerDraft) {
  return (await validateDraft(ctx, draft)) ?? write(ctx, draft, new Map());
}
export async function replaceTransaction(
  ctx: Writer,
  target: EditTarget,
  draft: LedgerDraft,
) {
  await validateDraft(ctx, draft, target.id);
  const { deltas, replacement } = await archive(ctx, target);
  return write(ctx, draft, deltas, replacement);
}
export async function deleteTransaction(ctx: Writer, target: EditTarget) {
  const { deltas } = await archive(ctx, target);
  await applyDeltas(ctx, deltas);
  await ctx.db.delete("ledgerTransactions", target.id);
}

export async function mergeTransactions(
  ctx: Writer,
  keep: EditTarget,
  other: EditTarget,
  draft: LedgerDraft,
) {
  if (keep.id === other.id) throw new Error("Identical transactions");
  const { deltas } = await archive(ctx, other);
  await ctx.db.delete("ledgerTransactions", other.id);
  await validateDraft(ctx, draft, keep.id);
  const { replacement } = await archive(ctx, keep, deltas);
  return write(ctx, draft, deltas, replacement);
}
