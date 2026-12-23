import { nextReminderDue } from "@money-tracker/shared";
import { ConvexError, type Infer } from "convex/values";
import { validDay } from "@money-tracker/shared/ledger/posting";
import { storageScale } from "@money-tracker/shared/ledger/currencies";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import type { reminderFields } from "../reminderSchema";
import type { flowOperation } from "../ledgerSchema";
import { buildDraft } from "./operations";
import {
  postReminderMovement,
  type EditTarget,
  type Writer,
} from "./ledgerWrite";
import { minor } from "./amounts";
import { requireOwned } from "./ownership";
import { checkVersion, initialVersion, nextVersion } from "./versions";

type Reader = QueryCtx & { user: Doc<"users"> };
type Fields = {
  [K in keyof typeof reminderFields]: Infer<(typeof reminderFields)[K]>;
};

function positiveInteger(n: number | null, max: number) {
  return n !== null && Number.isInteger(n) && n >= 1 && n <= max;
}

async function validatedFields(
  ctx: Writer,
  input: Fields,
  previous?: Doc<"reminders">,
) {
  const label = input.label.trim();
  const note = input.note?.trim() || null;
  if (!label || label.length > 80 || (note && note.length > 280))
    throw new Error("Invalid reminder text");
  if (!validDay(input.dueOn)) throw new Error("Invalid due date");
  if (
    input.frequency === "CUSTOM_MONTHS"
      ? !positiveInteger(input.intervalMonths, 120)
      : input.intervalMonths !== null
  )
    throw new Error("Invalid interval");
  if (
    input.installmentsTotal !== null &&
    !positiveInteger(input.installmentsTotal, 600)
  )
    throw new Error("Invalid installments");
  if (input.money) {
    storageScale(input.money.currency);
    if (minor(input.money.amount) <= 0) throw new Error("Invalid amount");
  }
  if (input.accountId !== null && input.accountId !== previous?.accountId) {
    const account = await requireOwned(ctx, "accounts", input.accountId);
    if (account.archived) throw new Error("Account archived");
  }
  return { ...input, label, note };
}

export async function createReminder(ctx: Writer, input: Fields) {
  const fields = await validatedFields(ctx, input);
  return ctx.db.insert("reminders", {
    ...fields,
    userId: ctx.user._id,
    version: initialVersion,
    anchorDay: Number(input.dueOn.slice(-2)),
    installmentsPaid: 0,
    active: true,
  });
}

export function listReminders(ctx: Reader, cursor: string | null) {
  return ctx.db
    .query("reminders")
    .withIndex("by_user_due", (q) => q.eq("userId", ctx.user._id))
    .paginate({ cursor, numItems: 30 });
}

export async function paymentHistory(
  ctx: Reader,
  id: Id<"reminders">,
  cursor: string | null,
) {
  await requireOwned(ctx, "reminders", id);
  return ctx.db
    .query("reminderPayments")
    .withIndex("by_user_reminder_status_due", (q) =>
      q
        .eq("userId", ctx.user._id)
        .eq("reminderId", id)
        .eq("reopened", undefined),
    )
    .order("desc")
    .paginate({ cursor, numItems: 30 });
}

type Target = { id: Id<"reminders">; expectedVersion: number };

export async function updateReminder(
  ctx: Writer,
  { id, expectedVersion, ...input }: Target & Fields,
) {
  const reminder = await requireOwned(ctx, "reminders", id);
  const version = nextVersion(reminder, expectedVersion);
  const fields = await validatedFields(ctx, input, reminder);
  const moved = fields.dueOn !== reminder.dueOn;
  const changedSchedule =
    moved ||
    fields.frequency !== reminder.frequency ||
    fields.intervalMonths !== reminder.intervalMonths ||
    fields.installmentsTotal !== reminder.installmentsTotal;
  if (changedSchedule) {
    if (reminder.resumeDueOn || !reminder.active)
      throw new ConvexError({ code: "SCHEDULE_LOCKED" });
    if (
      fields.installmentsTotal !== null &&
      fields.installmentsTotal <= reminder.installmentsPaid
    )
      throw new ConvexError({ code: "INVALID_INSTALLMENT_TOTAL" });
    if (moved) {
      const latest = await ctx.db
        .query("reminderPayments")
        .withIndex("by_user_reminder_due", (q) =>
          q.eq("userId", ctx.user._id).eq("reminderId", id),
        )
        .order("desc")
        .first();
      if (latest && fields.dueOn <= latest.dueOn)
        throw new ConvexError({ code: "DUE_DATE_CONFLICT" });
    }
  }
  await ctx.db.patch("reminders", id, {
    ...fields,
    version,
    anchorDay: moved ? Number(fields.dueOn.slice(-2)) : reminder.anchorDay,
  });
}

export async function stopReminder(
  ctx: Writer,
  { id, expectedVersion }: Target,
) {
  const reminder = await requireOwned(ctx, "reminders", id);
  const version = nextVersion(reminder, expectedVersion);
  if (!reminder.active) return;
  await ctx.db.patch("reminders", id, {
    active: false,
    stopped: true,
    version,
  });
}

export async function deleteReminder(
  ctx: Writer,
  { id, expectedVersion }: Target,
) {
  const reminder = await requireOwned(ctx, "reminders", id);
  checkVersion(reminder.version, expectedVersion);
  const payment = await ctx.db
    .query("reminderPayments")
    .withIndex("by_user_reminder_due", (q) =>
      q.eq("userId", ctx.user._id).eq("reminderId", id),
    )
    .first();
  if (payment || reminder.installmentsPaid > 0)
    throw new ConvexError({ code: "REMINDER_HAS_HISTORY" });
  await ctx.db.delete("reminders", id);
}

type Payment = Target & {
  dueOn: string;
} & (
    | { paidOn: string }
    | { movement: EditTarget | { operation: Infer<typeof flowOperation> } }
  );

export async function recordPayment(ctx: Writer, payment: Payment) {
  const { id, expectedVersion, dueOn } = payment;
  const reminder = await requireOwned(ctx, "reminders", id);
  const version = nextVersion(reminder, expectedVersion);
  if (!reminder.active || reminder.dueOn !== dueOn)
    throw new Error("Not the current installment");
  if ("paidOn" in payment && !validDay(payment.paidOn))
    throw new Error("Invalid payment date");
  const userId = ctx.user._id;
  const existing = await ctx.db
    .query("reminderPayments")
    .withIndex("by_user_reminder_due", (q) =>
      q.eq("userId", userId).eq("reminderId", id).eq("dueOn", dueOn),
    )
    .unique();
  if (existing && !existing.reopened)
    throw new Error("Installment already paid");
  const installmentsPaid = reminder.installmentsPaid + 1;
  const completed = installmentsPaid === reminder.installmentsTotal;
  const installment = existing?.installment ?? installmentsPaid;
  const pending = existing
    ? await ctx.db
        .query("reminderPayments")
        .withIndex("by_user_reminder_status_due", (q) =>
          q
            .eq("userId", userId)
            .eq("reminderId", id)
            .eq("reopened", true)
            .gt("dueOn", dueOn),
        )
        .first()
    : null;
  const nextDueOn =
    pending?.dueOn ??
    reminder.resumeDueOn ??
    (completed ? dueOn : nextReminderDue(reminder));
  const details =
    "paidOn" in payment
      ? {
          paidOn: payment.paidOn,
          transactionId: null,
          money: existing ? existing.money : reminder.money,
          accountId: existing ? existing.accountId : reminder.accountId,
        }
      : await postReminderMovement(
          ctx,
          id,
          "operation" in payment.movement
            ? buildDraft(payment.movement.operation)
            : payment.movement,
        );
  if (existing)
    await ctx.db.patch("reminderPayments", existing._id, {
      ...details,
      reopened: undefined,
    });
  const paymentId =
    existing?._id ??
    (await ctx.db.insert("reminderPayments", {
      userId,
      reminderId: id,
      dueOn,
      installment,
      ...details,
    }));
  await ctx.db.patch("reminders", id, {
    version,
    installmentsPaid,
    resumeDueOn: pending ? reminder.resumeDueOn : undefined,
    active: !completed && (!reminder.stopped || pending !== null),
    dueOn: nextDueOn,
  });
  return paymentId;
}
