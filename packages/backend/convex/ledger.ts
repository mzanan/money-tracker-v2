import { v } from "convex/values";
import { userMutation, userQuery } from "./functions";
import { draft } from "./ledgerSchema";
import { decode } from "./model/amounts";
import {
  deleteTransaction,
  postTransaction,
  replaceTransaction,
} from "./model/ledgerWrite";
import { readBalances, readMonth } from "./model/ledgerRead";
const id = v.id("ledgerTransactions");
export const post = userMutation({
  args: { draft },
  handler: (ctx, args) => postTransaction(ctx, decode(args.draft)),
});
export const replace = userMutation({
  args: { id, draft },
  handler: (ctx, args) => replaceTransaction(ctx, args.id, decode(args.draft)),
});
export const remove = userMutation({
  args: { id },
  handler: (ctx, args) => deleteTransaction(ctx, args.id),
});
export const month = userQuery({
  args: { month: v.string() },
  handler: (ctx, args) => readMonth(ctx.db, ctx.user._id, args.month),
});
export const balances = userQuery({
  args: {},
  handler: (ctx) => readBalances(ctx.db, ctx.user._id),
});
