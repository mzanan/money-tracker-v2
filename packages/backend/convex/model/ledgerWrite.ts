import {
  ConvexError,
  convexToJson,
  getDocumentSize,
  type Value,
} from "convex/values";
import type { transferCredit } from "@money-tracker/shared/ledger/builders";
import { validateWithdrawal } from "@money-tracker/shared/ledger/withdrawals";
import {
  systemAccountName,
  type AccountRef,
} from "@money-tracker/shared/ledger/accounts";
import {
  postingError,
  validDay,
  type LedgerDraft,
} from "@money-tracker/shared/ledger/posting";
import { verifyCurrency } from "./accounts";
import {
  linkedPayment,
  removePaymentLink,
  paymentDetails,
  syncReminderLabel,
} from "./paymentLinks";
import { getOwned, requireOwned } from "./ownership";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import {
  accountBalance,
  firstByMonth,
  readDraft,
  type StoredDraft,
} from "./ledgerRead";
import { aggregate, stored } from "./amounts";
import { initialVersion, nextVersion } from "./versions";

const MAX_REVISION_BYTES = 1024 * 1024 - 128;

export type Writer = MutationCtx & { user: Doc<"users"> };
type Transaction = Id<"ledgerTransactions">;
export type EditTarget = { id: Transaction; expectedVersion: number };
async function visibleAccount(ctx: Writer, key: string) {
  const id = ctx.db.normalizeId("accounts", key);
  const account = id ? await getOwned(ctx, "accounts", id) : null;
  if (!account) throw new Error("Unknown account");
  return account;
}

export async function createLiability(
  ctx: Writer,
  currency: string,
  debt: NonNullable<Doc<"ledgerAccounts">["debt"]>,
) {
  const ref = {
    kind: "liability" as const,
    key: crypto.randomUUID(),
    currency,
  };
  const debtId = await ctx.db.insert("ledgerAccounts", {
    ...ref,
    userId: ctx.user._id,
    name: debt.creditor,
    debt,
    createdAt: Date.now(),
  });
  return { ref, debtId };
}

async function resolve(ctx: Writer, ref: AccountRef) {
  const { db, user } = ctx;
  const { currency, kind, key } = ref;
  let name = systemAccountName(ref);
  if (kind === "asset") {
    const owner = await visibleAccount(ctx, key);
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
  ctx: Writer,
  draft: LedgerDraft,
  id?: Transaction,
) {
  const { db, user } = ctx;
  const error = postingError(draft);
  if (error) throw new Error(error);
  validateWithdrawal(draft);
  if (draft.recurringId !== null)
    throw new Error("Use the reminder payment operation");
  if (
    !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(
      draft.occurredAt,
    ) ||
    !validDay(draft.occurredAt.slice(0, 10)) ||
    !Number.isFinite(Date.parse(draft.occurredAt)) ||
    (draft.budgetMonth != null && !validDay(draft.budgetMonth + "-01"))
  )
    throw new Error("Invalid date");
  if (draft.transitDestination != null)
    await visibleAccount(ctx, draft.transitDestination);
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
  { lines, externalRefs, ...header }: StoredDraft,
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
  for (const ref of externalRefs)
    await db.insert("ledgerExternalIds", { userId, transactionId, ...ref });
  return postEntries(ctx, transactionId, header.occurredOn, deltas, {
    kept: [],
    added: lines,
  });
}

type EntryChanges = {
  kept: Doc<"ledgerEntries">[];
  added: LedgerDraft["lines"];
};

async function postEntries(
  ctx: Writer,
  transactionId: Transaction,
  occurredOn: string,
  deltas: Map<string, Delta>,
  { kept, added }: EntryChanges,
) {
  const { db, user } = ctx;
  const lines = [...kept, ...added];
  const markers = firstByMonth(lines);
  function markerAt(index: number) {
    const month = lines[index].occurredOn.slice(0, 7);
    return markers.get(month) === index ? month : null;
  }
  for (const code of new Set(added.map((line) => line.account.currency)))
    await verifyCurrency(ctx, code);
  for (const [index, entry] of kept.entries()) {
    const movementMonth = markerAt(index);
    if (entry.movementMonth !== movementMonth)
      await db.patch("ledgerEntries", entry._id, { movementMonth });
  }
  for (const [index, line] of added.entries()) {
    const { account, amount, ...rest } = line;
    const accountId = await resolve(ctx, account);
    const entry = {
      ...rest,
      movementMonth: markerAt(kept.length + index),
      userId: user._id,
      transactionId,
      accountId,
      currency: account.currency,
      amount: stored(amount),
    };
    await db.insert("ledgerEntries", entry);
    accumulate(deltas, entry, 1);
  }
  await checkRevisionSize(ctx, transactionId);
  await applyDeltas(ctx, deltas);
  await mark(ctx, [occurredOn, ...lines.map((l) => l.occurredOn)]);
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
async function checkRevisionSize(ctx: Writer, id: Transaction) {
  const { revision } = await revisionOf(ctx, id);
  if (getDocumentSize(revision) > MAX_REVISION_BYTES)
    throw new Error("Movement is too large to archive");
}

async function saveRevision(ctx: Writer, { id, expectedVersion }: EditTarget) {
  const { revision, transaction, entries, refs } = await revisionOf(ctx, id);
  const version = nextVersion(transaction, expectedVersion);
  await ctx.db.insert("ledgerRevisions", revision);
  return { transaction, entries, refs, version };
}

export async function updateDetails(
  ctx: Writer,
  target: EditTarget,
  input: Partial<Pick<LedgerDraft, "note" | "comment" | "tags">>,
) {
  const changes: typeof input = {};
  if (input.note !== undefined) changes.note = input.note;
  if (input.comment !== undefined) changes.comment = input.comment;
  if (input.tags !== undefined) changes.tags = input.tags;
  if (!Object.keys(changes).length) throw new Error("Missing details");
  const { version, transaction } = await saveRevision(ctx, target);
  await syncReminderLabel(ctx, transaction, changes.note);
  await ctx.db.patch("ledgerTransactions", target.id, { ...changes, version });
  await checkRevisionSize(ctx, target.id);
  return target.id;
}

async function archive(
  ctx: Writer,
  target: EditTarget,
  {
    deltas = new Map<string, Delta>(),
    removing = false,
  }: { deltas?: Map<string, Delta>; removing?: boolean } = {},
) {
  const { db } = ctx;
  const { transaction, entries, refs, version } = await saveRevision(
    ctx,
    target,
  );
  if (transaction.debtId && !removing)
    throw new Error("Cannot replace a debt movement");
  if (
    transaction.debtId &&
    entries.some(
      (e) => e.accountId === transaction.debtId && e.amount < BigInt(0),
    )
  ) {
    const related = await db
      .query("ledgerTransactions")
      .withIndex("by_user_debt_day", (q) =>
        q.eq("userId", ctx.user._id).eq("debtId", transaction.debtId),
      )
      .take(2);
    if (related.length > 1) throw new Error("Remove debt payments first");
    await db.delete("ledgerAccounts", transaction.debtId);
  }
  for (const entry of entries) {
    accumulate(deltas, entry, -1);
    await db.delete("ledgerEntries", entry._id);
  }
  for (const ref of refs) await db.delete("ledgerExternalIds", ref._id);
  await mark(ctx, [
    transaction.occurredOn,
    ...entries.map((e) => e.occurredOn),
  ]);
  return { deltas, transaction, replacement: { id: target.id, version } };
}
export async function postTransaction(ctx: Writer, draft: StoredDraft) {
  return (await validateDraft(ctx, draft)) ?? write(ctx, draft, new Map());
}

export async function postReminderMovement(
  ctx: Writer,
  reminderId: Id<"reminders">,
  source: LedgerDraft | EditTarget,
  direction: Doc<"reminders">["direction"],
) {
  await requireOwned(ctx, "reminders", reminderId);
  if ("lines" in source) {
    if (source.externalRefs.length) throw new Error("Link an existing import");
    await validateDraft(ctx, source);
    const details = await paymentDetails(ctx, source, direction);
    const transactionId = await write(
      ctx,
      { ...source, recurringId: reminderId },
      new Map(),
    );
    return { ...details, transactionId };
  }
  const { draft } = await readDraft(ctx.db, ctx.user._id, source.id);
  if (draft.debtId) throw new Error("Cannot link a debt movement");
  if (draft.recurringId !== null) throw new Error("Movement already linked");
  const details = await paymentDetails(ctx, draft, direction);
  const { version } = await saveRevision(ctx, source);
  await ctx.db.patch("ledgerTransactions", source.id, {
    recurringId: reminderId,
    version,
  });
  await checkRevisionSize(ctx, source.id);
  return { ...details, transactionId: source.id };
}

async function operationFingerprint(operation: Value) {
  const content = new TextEncoder().encode(
    JSON.stringify(convexToJson(operation)),
  );
  const digest = await crypto.subtle.digest("SHA-256", content);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export function validateSubmissionId(submissionId: string) {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(submissionId))
    throw new ConvexError({ code: "INVALID_SUBMISSION_ID" });
}

export async function postSubmission(
  ctx: Writer,
  submissionId: string,
  operation: Value,
  build: () => StoredDraft | Promise<StoredDraft>,
) {
  validateSubmissionId(submissionId);
  const fingerprint = await operationFingerprint(operation);
  const userId = ctx.user._id;
  const receipt = await ctx.db
    .query("ledgerSubmissions")
    .withIndex("by_user_submission", (q) =>
      q.eq("userId", userId).eq("submissionId", submissionId),
    )
    .unique();
  if (receipt) {
    if (receipt.fingerprint !== fingerprint)
      throw new ConvexError({ code: "SUBMISSION_CONFLICT" });
    if (!(await getOwned(ctx, "ledgerTransactions", receipt.transactionId)))
      throw new ConvexError({ code: "SUBMISSION_REMOVED" });
    return receipt.transactionId;
  }
  const transactionId = await postTransaction(ctx, await build());
  await ctx.db.insert("ledgerSubmissions", {
    userId,
    submissionId,
    fingerprint,
    transactionId,
  });
  return transactionId;
}

export async function replaceTransaction(
  ctx: Writer,
  target: EditTarget,
  draft: LedgerDraft,
) {
  await validateDraft(ctx, draft, target.id);
  const { deltas, replacement, transaction } = await archive(ctx, target);
  const { recurringId } = transaction;
  if (recurringId) {
    const payment = await linkedPayment(ctx, target.id, recurringId);
    await syncReminderLabel(ctx, transaction, draft.note);
    await ctx.db.patch(
      "reminderPayments",
      payment._id,
      await paymentDetails(ctx, draft, payment.direction),
    );
    return write(ctx, { ...draft, recurringId }, deltas, replacement);
  }
  return write(ctx, draft, deltas, replacement);
}

export async function settleTransfer(
  ctx: Writer,
  original: Awaited<ReturnType<typeof readDraft>>,
  credit: ReturnType<typeof transferCredit>,
) {
  const { id, draft, transitEntryId } = original;
  const { kept, added } = credit;
  await validateDraft(
    ctx,
    {
      ...draft,
      transitDestination: null,
      lines: [...kept, ...added],
    },
    id,
  );
  for (const { account } of kept)
    if (account.kind === "asset") await visibleAccount(ctx, account.key);
  const { entries, version } = await saveRevision(ctx, original);
  const transit = entries.find((entry) => entry._id === transitEntryId);
  if (!transit) throw new Error("Missing transit entry");
  const deltas = new Map<string, Delta>();
  accumulate(deltas, transit, -1);
  await ctx.db.delete("ledgerEntries", transit._id);
  await ctx.db.patch("ledgerTransactions", id, {
    transitDestination: null,
    version,
  });
  return postEntries(ctx, id, draft.occurredOn, deltas, {
    kept: entries.filter((entry) => entry._id !== transit._id),
    added,
  });
}

export async function deleteTransaction(
  ctx: Writer,
  target: EditTarget & { paymentChoice?: "keepPaid" | "reopen" },
) {
  const { deltas, transaction } = await archive(ctx, target, {
    removing: true,
  });
  if (transaction.recurringId) {
    if (!target.paymentChoice)
      throw new ConvexError({ code: "PAYMENT_CHOICE_REQUIRED" });
    await removePaymentLink(
      ctx,
      transaction._id,
      transaction.recurringId,
      target.paymentChoice,
    );
  } else if (target.paymentChoice)
    throw new ConvexError({ code: "NO_LINKED_PAYMENT" });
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
  const { replacement } = await archive(ctx, keep, { deltas });
  return write(ctx, draft, deltas, replacement);
}
