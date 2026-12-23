import { v, type Infer } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { systemMutation } from "../functions";
import { firstByMonth, transactionsIn, totalsIn } from "./ledgerRead";
import { aggregate } from "./amounts";

const MiB = 1024 * 1024;
const entryReadReserve = 3 * MiB;
const total = v.object({
  accountId: v.id("ledgerAccounts"),
  currency: v.string(),
  sum: v.string(),
  count: v.number(),
});
const progress = v.object({
  phase: v.union(
    v.literal("transactions"),
    v.literal("entries"),
    v.literal("totals"),
    v.literal("resolve"),
  ),
  cursor: v.union(v.string(), v.null()),
  entryOffset: v.optional(v.number()),
  sums: v.array(total),
  dirty: v.boolean(),
  invalidAccounts: v.array(v.id("ledgerAccounts")),
});
type Progress = Infer<typeof progress>;
type Mark = Doc<"reconcileMarks">;
const start: Progress = {
  phase: "transactions",
  cursor: null,
  sums: [],
  dirty: false,
  invalidAccounts: [],
};

function validMarkers(rows: Doc<"ledgerEntries">[]) {
  const expected = firstByMonth(rows);
  for (const row of rows) {
    const month = row.movementMonth;
    if (month === null) continue;
    const index = expected.get(month);
    if (index === undefined || rows[index].occurredOn !== row.occurredOn)
      return false;
    expected.delete(month);
  }
  return !expected.size;
}

async function checkPage(
  ctx: MutationCtx,
  mark: Mark,
  state: Progress,
): Promise<void> {
  const { db } = ctx;
  const { userId, month } = mark;
  const sums = new Map(
    state.sums.map((row) => [row.accountId, { ...row, sum: BigInt(row.sum) }]),
  );
  const invalidAccounts = new Set(state.invalidAccounts);
  let dirty = state.dirty;
  async function report(check: string, detail: string) {
    dirty = true;
    const open = await db
      .query("reconcileFindings")
      .withIndex("by_open_issue", (q) =>
        q
          .eq("userId", userId)
          .eq("month", month)
          .eq("resolvedAt", undefined)
          .eq("check", check)
          .eq("detail", detail),
      )
      .first();
    if (open) {
      await db.patch("reconcileFindings", open._id, {
        lastSeen: mark.markedAt,
      });
      return;
    }
    await db.insert("reconcileFindings", {
      lastSeen: mark.markedAt,
      userId,
      month,
      check,
      detail,
      foundAt: Date.now(),
    });
  }
  async function next(
    phase: Progress["phase"],
    cursor: string | null,
    entryOffset = 0,
  ) {
    await ctx.scheduler.runAfter(0, internal.model.reconcile.resume, {
      id: mark._id,
      markedAt: mark.markedAt,
      state: {
        phase,
        cursor,
        entryOffset,
        sums: [...sums.values()].map((row) => ({
          ...row,
          sum: String(row.sum),
        })),
        dirty,
        invalidAccounts: [...invalidAccounts],
      },
    });
  }
  const options = {
    cursor: state.cursor,
    numItems: state.phase === "transactions" ? 10 : 100,
    maximumBytesRead: 2 * MiB,
  };
  if (state.phase === "transactions") {
    const page = await transactionsIn(db, userId, month).paginate(options);
    for (const tx of page.page) {
      const rows = await db
        .query("ledgerEntries")
        .withIndex("by_transaction", (q) => q.eq("transactionId", tx._id))
        .collect();
      if (!validMarkers(rows)) await report("movementMonth", tx._id);
      const net = new Map<string, bigint>();
      for (const row of rows) {
        if (row.userId !== userId || !row.amount)
          await report("entry", row._id);
        net.set(
          row.currency,
          (net.get(row.currency) ?? BigInt(0)) + row.amount,
        );
      }
      if (
        rows.length < 2 ||
        [...net.values()].some((value) => value !== BigInt(0))
      )
        await report("balance", tx._id);
    }
    return page.isDone
      ? next("entries", null)
      : next("transactions", page.continueCursor);
  }
  if (state.phase === "entries") {
    const page = await db
      .query("ledgerEntries")
      .withIndex("by_user_day", (q) =>
        q
          .eq("userId", userId)
          .gte("occurredOn", month + "-01")
          .lte("occurredOn", month + "-31"),
      )
      .paginate(options);
    const verified = new Set<Id<"ledgerTransactions">>();
    for (let i = state.entryOffset ?? 0; i < page.page.length; i++) {
      const { bytesRead } = await ctx.meta.getTransactionMetrics();
      if (bytesRead.remaining < entryReadReserve)
        return next("entries", state.cursor, i);
      const row = page.page[i]!;
      const account = await db.get("ledgerAccounts", row.accountId);
      if (!verified.has(row.transactionId)) {
        const tx = await db.get("ledgerTransactions", row.transactionId);
        if (tx?.userId === userId) verified.add(row.transactionId);
      }
      if (
        account?.userId !== userId ||
        !verified.has(row.transactionId) ||
        account.currency !== row.currency
      ) {
        invalidAccounts.add(row.accountId);
        sums.delete(row.accountId);
        await report("reference", row._id);
        continue;
      }
      if (invalidAccounts.has(row.accountId)) continue;
      const current = sums.get(row.accountId) ?? {
        accountId: row.accountId,
        currency: row.currency,
        sum: BigInt(0),
        count: 0,
      };
      current.sum += row.amount;
      current.count++;
      sums.set(row.accountId, current);
    }
    return page.isDone
      ? next("totals", null)
      : next("entries", page.continueCursor);
  }
  if (state.phase === "resolve") {
    const page = await db
      .query("reconcileFindings")
      .withIndex("by_open_issue", (q) =>
        q.eq("userId", userId).eq("month", month).eq("resolvedAt", undefined),
      )
      .paginate(options);
    for (const row of page.page) {
      if (row.lastSeen !== mark.markedAt)
        await db.patch("reconcileFindings", row._id, {
          resolvedAt: Date.now(),
        });
    }
    if (!page.isDone) return next("resolve", page.continueCursor);
    if (dirty)
      await db.patch("reconcileMarks", mark._id, {
        markedAt: Math.max(Date.now(), mark.markedAt + 1),
      });
    else await db.delete("reconcileMarks", mark._id);
    return;
  }
  const page = await totalsIn(db, userId, month).paginate(options);
  for (const row of page.page) {
    if (invalidAccounts.has(row.accountId)) continue;
    const expected = sums.get(row.accountId);
    sums.delete(row.accountId);
    if (
      expected?.sum === row.sum &&
      expected.count === row.count &&
      expected.currency === row.currency
    )
      continue;
    await report("total", row._id);
    if (expected) {
      aggregate(expected.sum);
      await db.patch("accountMonthTotals", row._id, expected);
    } else await db.delete("accountMonthTotals", row._id);
  }
  if (!page.isDone) return next("totals", page.continueCursor);
  for (const expected of sums.values()) {
    aggregate(expected.sum);
    await report("total", expected.accountId);
    await db.insert("accountMonthTotals", { userId, month, ...expected });
  }
  sums.clear();
  return next("resolve", null);
}
export const resume = systemMutation({
  args: { id: v.id("reconcileMarks"), markedAt: v.number(), state: progress },
  handler: async (ctx, { id, markedAt, state }): Promise<void> => {
    const mark = await ctx.db.get("reconcileMarks", id);
    if (mark?.markedAt === markedAt) await checkPage(ctx, mark, state);
  },
});
export const incremental = systemMutation({
  args: {},
  handler: async (ctx): Promise<void> => {
    const marks = await ctx.db
      .query("reconcileMarks")
      .withIndex("by_marked")
      .take(50);
    for (const mark of marks)
      await ctx.scheduler.runAfter(0, internal.model.reconcile.resume, {
        id: mark._id,
        markedAt: mark.markedAt,
        state: start,
      });
  },
});
export const weekly = systemMutation({
  args: { cursor: v.optional(v.string()) },
  handler: async (ctx, { cursor }): Promise<void> => {
    const users = await ctx.db
      .query("users")
      .paginate({ cursor: cursor ?? null, numItems: 50 });
    for (const user of users.page)
      await ctx.scheduler.runAfter(0, internal.model.reconcile.sweep, {
        userId: user._id,
      });
    if (!users.isDone)
      await ctx.scheduler.runAfter(0, internal.model.reconcile.weekly, {
        cursor: users.continueCursor,
      });
  },
});
export const sweep = systemMutation({
  args: { userId: v.id("users"), after: v.optional(v.string()) },
  handler: async (ctx, { userId, after = "" }): Promise<void> => {
    const db = ctx.db;
    const latest = after + "-31";
    const tx = await db
      .query("ledgerTransactions")
      .withIndex("by_user_day", (q) =>
        q.eq("userId", userId).gt("occurredOn", latest),
      )
      .first();
    const entry = await db
      .query("ledgerEntries")
      .withIndex("by_user_day", (q) =>
        q.eq("userId", userId).gt("occurredOn", latest),
      )
      .first();
    const totals = await db
      .query("accountMonthTotals")
      .withIndex("by_user_month", (q) =>
        q.eq("userId", userId).gt("month", after),
      )
      .first();
    const month = [
      tx?.occurredOn.slice(0, 7),
      entry?.occurredOn.slice(0, 7),
      totals?.month,
    ].sort()[0];
    if (!month) return;
    let mark = await db
      .query("reconcileMarks")
      .withIndex("by_user_month", (q) =>
        q.eq("userId", userId).eq("month", month),
      )
      .unique();
    if (!mark) {
      const id = await db.insert("reconcileMarks", {
        userId,
        month,
        markedAt: Date.now(),
      });
      mark = await db.get("reconcileMarks", id);
    }
    if (mark) await checkPage(ctx, mark, start);
    await ctx.scheduler.runAfter(0, internal.model.reconcile.sweep, {
      userId,
      after: month,
    });
  },
});
