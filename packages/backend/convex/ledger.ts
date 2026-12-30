import { v } from "convex/values";
import { userMutation, userQuery } from "./functions";
import { edit, operation, accountFields, money } from "./ledgerSchema";
import {
  postOperation,
  editOperation,
  creditTransfer as credit,
} from "./model/operations";
import {
  createAccount as create,
  updateAccount as update,
  listAccounts,
} from "./model/accounts";
import { deleteTransaction } from "./model/ledgerWrite";
import { readBalanceSummary } from "./model/debts";
import { readCurrentBalances } from "./model/currentBalances";
import { monthEndProjection as projectMonth } from "./model/projection";
import {
  readBalances,
  readMonth,
  readMonthlySavings,
  totalsIn,
} from "./model/ledgerRead";
import {
  transferSuggestions as suggestions,
  confirmTransfer as confirm,
} from "./model/transferPairs";
const id = v.id("ledgerTransactions");
const target = { id, expectedVersion: v.number() };
const rates = v.optional(v.record(v.string(), v.number()));
export const transferSuggestions = userQuery({
  args: { id, rates, cursor: v.optional(v.union(v.string(), v.null())) },
  handler: suggestions,
});
export const confirmTransfer = userMutation({
  args: {
    sentEntryId: v.id("ledgerEntries"),
    sentVersion: v.number(),
    receivedVersion: v.number(),
    receivedEntryId: v.id("ledgerEntries"),
    rates,
  },
  handler: confirm,
});
export const post = userMutation({
  args: { submissionId: v.string(), operation },
  handler: postOperation,
});
export const creditTransfer = userMutation({
  args: {
    ...target,
    received: money,
    receivedOn: v.string(),
    destinationFee: v.optional(v.int64()),
  },
  handler: credit,
});
export const replace = userMutation({
  args: { ...target, operation: edit },
  handler: editOperation,
});
export const remove = userMutation({
  args: {
    ...target,
    paymentChoice: v.optional(
      v.union(v.literal("keepPaid"), v.literal("reopen")),
    ),
  },
  handler: deleteTransaction,
});
export const month = userQuery({
  args: {
    month: v.string(),
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  handler: (ctx, args) =>
    readMonth(ctx.db, ctx.user._id, args.month, args.cursor),
});
export const monthTotals = userQuery({
  args: { month: v.string() },
  handler: (ctx, args) => totalsIn(ctx.db, ctx.user._id, args.month).collect(),
});
export const monthlySavings = userQuery({
  args: { month: v.string(), currency: v.string() },
  handler: (ctx, args) => readMonthlySavings(ctx.db, ctx.user._id, args),
});
export const monthEndProjection = userQuery({
  args: { today: v.string(), currency: v.string() },
  handler: projectMonth,
});
export const balances = userQuery({
  args: {},
  handler: (ctx) => readBalances(ctx.db, ctx.user._id),
});
export const balanceSummary = userQuery({
  args: {},
  handler: readBalanceSummary,
});
export const currentBalances = userQuery({
  args: { today: v.string(), currency: v.string() },
  handler: readCurrentBalances,
});

export const createAccount = userMutation({
  args: accountFields,
  handler: create,
});
const accountTarget = { id: v.id("accounts"), expectedVersion: v.number() };
export const updateAccount = userMutation({
  args: { ...accountTarget, ...accountFields },
  handler: (ctx, args) => update(ctx, args),
});
export const setAccountArchived = userMutation({
  args: { ...accountTarget, archived: v.boolean() },
  handler: (ctx, args) => update(ctx, args),
});
export const accounts = userQuery({
  args: { includeArchived: v.optional(v.boolean()) },
  handler: (ctx, args) => listAccounts(ctx, args.includeArchived ?? false),
});
