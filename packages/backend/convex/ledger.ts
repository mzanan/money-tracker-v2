import { v } from "convex/values";
import { userMutation, userQuery } from "./functions";
import { edit, operation, accountFields, money } from "./ledgerSchema";
import {
  buildDraft,
  editOperation,
  creditTransfer as credit,
} from "./model/operations";
import {
  createAccount as create,
  updateAccount as update,
  listAccounts,
} from "./model/accounts";
import { deleteTransaction, postTransaction } from "./model/ledgerWrite";
import { readBalances, readMonth, totalsIn } from "./model/ledgerRead";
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
  args: { operation },
  handler: (ctx, args) => postTransaction(ctx, buildDraft(args.operation)),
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
  args: target,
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
export const balances = userQuery({
  args: {},
  handler: (ctx) => readBalances(ctx.db, ctx.user._id),
});

export const createAccount = userMutation({
  args: accountFields,
  handler: create,
});
export const updateAccount = userMutation({
  args: { id: v.id("accounts"), expectedVersion: v.number(), ...accountFields },
  handler: update,
});
export const accounts = userQuery({
  args: {},
  handler: (ctx) => listAccounts(ctx),
});
