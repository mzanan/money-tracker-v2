import { v } from "convex/values";
import { userMutation, userQuery } from "./functions";
import { flowOperation } from "./ledgerSchema";
import { reminderFields } from "./reminderSchema";
import {
  createReminder,
  updateReminder,
  listReminders,
  paymentHistory,
  recordPayment,
  stopReminder,
  deleteReminder,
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

const target = { id, expectedVersion: v.number() };
export const update = userMutation({
  args: {
    ...target,
    ...reminderFields,
    deviceTimezone: v.optional(v.string()),
  },
  handler: updateReminder,
});
export const stop = userMutation({ args: target, handler: stopReminder });
export const remove = userMutation({ args: target, handler: deleteReminder });

const installment = { ...target, dueOn: v.string() };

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
