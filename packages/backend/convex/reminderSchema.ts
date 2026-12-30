import { defineTable } from "convex/server";
import { v } from "convex/values";
import { flowOperation, money } from "./ledgerSchema";

const userId = v.id("users");
const dueOn = v.string();
const reminderId = v.id("reminders");
const nullableMoney = v.union(money, v.null());
const direction = v.optional(flowOperation.fields.kind);

export const reminderFields = {
  label: v.string(),
  direction,
  dueOn,
  frequency: v.union(
    v.literal("WEEKLY"),
    v.literal("MONTHLY"),
    v.literal("YEARLY"),
    v.literal("CUSTOM_MONTHS"),
  ),
  intervalMonths: v.union(v.number(), v.null()),
  installmentsTotal: v.union(v.number(), v.null()),
  money: nullableMoney,
  accountId: v.union(v.id("accounts"), v.null()),
  note: v.union(v.string(), v.null()),
};

export const reminderTables = {
  reminders: defineTable({
    userId,
    ...reminderFields,
    pastAmounts: v.optional(
      v.array(v.object({ through: v.string(), money: nullableMoney })),
    ),
    resumeDueOn: v.optional(v.string()),
    anchorDay: v.number(),
    version: v.number(),
    installmentsPaid: v.number(),
    active: v.boolean(),
    stopped: v.optional(v.boolean()),
  })
    .index("by_user_due", ["userId", "dueOn"])
    .index("by_user_active_due", ["userId", "active", "dueOn"]),
  reminderPayments: defineTable({
    userId,
    reminderId,
    direction,
    transactionId: v.optional(v.union(v.id("ledgerTransactions"), v.null())),
    dueOn,
    paidOn: v.union(v.string(), v.null()),
    reopened: v.optional(v.literal(true)),
    installment: v.number(),
    money: nullableMoney,
    accountId: reminderFields.accountId,
  })
    .index("by_user_reminder_status_due", [
      "userId",
      "reminderId",
      "reopened",
      "dueOn",
    ])
    .index("by_user_transaction", ["userId", "transactionId"])
    .index("by_user_reminder_due", ["userId", "reminderId", "dueOn"]),
};
