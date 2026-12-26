import { v } from "convex/values";
import { userMutation, userQuery } from "./functions";
import {
  opening,
  payment,
  openDebt,
  payDebt,
  debtBalances,
  debtHistory,
} from "./model/debts";

export const open = userMutation({
  args: { submissionId: v.string(), input: opening },
  handler: openDebt,
});
export const pay = userMutation({
  args: { submissionId: v.string(), input: payment },
  handler: payDebt,
});
export const balances = userQuery({ args: {}, handler: debtBalances });
export const history = userQuery({
  args: {
    debtId: v.id("ledgerAccounts"),
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  handler: debtHistory,
});
