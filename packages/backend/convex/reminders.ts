import { v } from "convex/values";
import { userMutation, userQuery } from "./functions";
import { flowOperation } from "./ledgerSchema";
import { reminderFields } from "./reminderSchema";
import {
  createReminder,
  listReminders,
  paymentHistory,
  recordPayment,
} from "./model/reminders";

const id = v.id("reminders");
const cursor = v.optional(v.union(v.string(), v.null()));
export const create = userMutation({
  args: reminderFields,
  handler: createReminder,
});
export const list = userQuery({
  args: { cursor },
  handler: (ctx, args) => listReminders(ctx, args.cursor ?? null),
});
export const history = userQuery({
  args: { id, cursor },
  handler: (ctx, args) => paymentHistory(ctx, args.id, args.cursor ?? null),
});

const installment = { id, expectedVersion: v.number(), dueOn: v.string() };

export const markPaidOnly = userMutation({
  args: { ...installment, paidOn: v.string() },
  handler: (ctx, args) => recordPayment(ctx, args),
});

export const pay = userMutation({
  args: {
    ...installment,
    movement: v.union(
      v.object({ operation: flowOperation }),
      v.object({ id: v.id("ledgerTransactions"), expectedVersion: v.number() }),
    ),
  },
  handler: (ctx, args) => recordPayment(ctx, args),
});
