import { ConvexError } from "convex/values";
import { nextVersion } from "./versions";
import type { Doc } from "../_generated/dataModel";
import type { LedgerDraft } from "@money-tracker/shared/ledger/posting";
import type { Id } from "../_generated/dataModel";
import type { Writer } from "./ledgerWrite";
import { stored } from "./amounts";
import { requireOwned } from "./ownership";

export async function paymentDetails(
  ctx: Writer,
  draft: LedgerDraft,
  direction: Doc<"reminders">["direction"],
) {
  const principal = draft.lines.filter((line) => line.role !== "fee");
  const assets = principal.filter((line) => line.account.kind === "asset");
  const categories = principal.filter(
    (line) => line.account.kind === "expense" || line.account.kind === "income",
  );
  const [asset] = assets;
  const [category] = categories;
  if (
    assets.length !== 1 ||
    categories.length !== 1 ||
    !asset ||
    !category ||
    principal.some(
      (line) =>
        line.role !== "amount" ||
        line.occurredOn !== draft.occurredOn ||
        (line !== asset && line !== category && line.account.kind !== "bridge"),
    ) ||
    (asset.amount < 0 ? "expense" : "income") !== category.account.kind
  )
    throw new Error("Expected a payment or income");
  if (direction && category.account.kind !== direction)
    throw new ConvexError({ code: "DIRECTION_MISMATCH" });
  const accountId = ctx.db.normalizeId("accounts", asset.account.key);
  if (!accountId) throw new Error("Unknown account");
  await requireOwned(ctx, "accounts", accountId);
  return {
    accountId,
    money: {
      currency: category.account.currency,
      amount: stored(Math.abs(category.amount)),
    },
    paidOn: draft.occurredOn,
  };
}

export async function linkedPayment(
  ctx: Writer,
  transactionId: Id<"ledgerTransactions">,
  recurringId: string,
) {
  const payment = await ctx.db
    .query("reminderPayments")
    .withIndex("by_user_transaction", (q) =>
      q.eq("userId", ctx.user._id).eq("transactionId", transactionId),
    )
    .unique();
  if (!payment || payment.reminderId !== recurringId)
    throw new Error("Invalid payment link");
  return payment;
}

export async function syncReminderLabel(
  ctx: Writer,
  transaction: Doc<"ledgerTransactions">,
  note: string | null | undefined,
) {
  const label = note?.trim();
  if (!transaction.recurringId || !label || label === transaction.note?.trim())
    return;
  const reminderId = ctx.db.normalizeId("reminders", transaction.recurringId);
  if (!reminderId) throw new Error("Invalid reminder");
  const reminder = await requireOwned(ctx, "reminders", reminderId);
  const name = label.slice(0, 80);
  if (name !== reminder.label)
    await ctx.db.patch("reminders", reminderId, {
      label: name,
      version: nextVersion(reminder, reminder.version),
    });
}

export async function removePaymentLink(
  ctx: Writer,
  transactionId: Id<"ledgerTransactions">,
  recurringId: string,
  choice: "keepPaid" | "reopen",
) {
  const payment = await linkedPayment(ctx, transactionId, recurringId);
  if (choice === "keepPaid") {
    await ctx.db.patch("reminderPayments", payment._id, {
      transactionId: null,
    });
    return;
  }
  const reminder = await requireOwned(ctx, "reminders", payment.reminderId);
  if (reminder.installmentsPaid < 1 || payment.reopened)
    throw new Error("Invalid payment count");
  await ctx.db.patch("reminderPayments", payment._id, {
    transactionId: null,
    paidOn: null,
    reopened: true,
  });
  await ctx.db.patch("reminders", reminder._id, {
    version: nextVersion(reminder, reminder.version),
    active: true,
    installmentsPaid: reminder.installmentsPaid - 1,
    resumeDueOn: reminder.resumeDueOn ?? reminder.dueOn,
    dueOn: payment.dueOn < reminder.dueOn ? payment.dueOn : reminder.dueOn,
  });
}
