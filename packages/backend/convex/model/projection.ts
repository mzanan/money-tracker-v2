import { nextReminderDue } from "@money-tracker/shared";
import { storageScale } from "@money-tracker/shared/ledger/currencies";
import { validDay } from "@money-tracker/shared/ledger/posting";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { liabilities } from "./debts";
import { fundsBySource, userGoals } from "./goals";
import { accountBalance, nullableAmount, valuationReader } from "./ledgerRead";
import { dueMoney } from "./reminders";

type Reader = QueryCtx & { user: Doc<"users"> };
type Due = Pick<
  Doc<"reminders">,
  "dueOn" | "direction" | "money" | "accountId"
>;
type Gap =
  | {
      reminderId: Id<"reminders">;
      dueOn: string;
      reason: "overdue" | "missingDirection" | "missingAmount" | "heldAccount";
    }
  | {
      debtId: Id<"ledgerAccounts">;
      dueOn: string;
      reason: "unknownInstallment";
    }
  | {
      accountId: Id<"accounts">;
      currency: string;
      reason: "shortfall" | "unknownBalance";
    }
  | { reason: "missingBalance" };

const zero = BigInt(0);

async function* occurrences(
  ctx: Reader,
  reminder: Doc<"reminders">,
  today: string,
  through: string,
): AsyncGenerator<Due> {
  let remaining =
    (reminder.installmentsTotal ?? Infinity) - reminder.installmentsPaid;
  if (reminder.resumeDueOn) {
    const reopened = ctx.db
      .query("reminderPayments")
      .withIndex("by_user_reminder_status_due", (q) =>
        q
          .eq("userId", ctx.user._id)
          .eq("reminderId", reminder._id)
          .eq("reopened", true)
          .lte("dueOn", through),
      );
    for await (const payment of reopened) {
      yield payment;
      remaining--;
    }
  }
  if (reminder.stopped) return;
  let dueOn = reminder.resumeDueOn ?? reminder.dueOn;
  while (remaining > 0 && dueOn <= through) {
    yield {
      dueOn,
      direction: reminder.direction,
      money: dueMoney(reminder, dueOn),
      accountId: reminder.accountId,
    };
    if (
      dueOn < today ||
      reminder.frequency !== "WEEKLY" ||
      Number(through.slice(-2)) - Number(dueOn.slice(-2)) < 7
    )
      break;
    dueOn = nextReminderDue({ ...reminder, dueOn });
    remaining--;
  }
}

function amounts(currency: string) {
  return {
    currency,
    posted: null as bigint | null,
    reserved: zero,
    income: zero,
    expense: zero,
  };
}

type Row = ReturnType<typeof amounts>;

function projectedRow(row: Row, complete: boolean) {
  const { currency, posted, reserved, income, expense } = row;
  return {
    currency,
    posted: nullableAmount(posted),
    reserved: nullableAmount(reserved),
    income: nullableAmount(income),
    expense: nullableAmount(expense),
    remaining: complete
      ? nullableAmount((posted ?? zero) - reserved + income - expense)
      : null,
  };
}

async function readSchedule(ctx: Reader, today: string, through: string) {
  const month = today.slice(0, 7);
  const gaps: Gap[] = [];
  for await (const { debtId, nextDueOn } of liabilities(ctx)) {
    if (!nextDueOn || nextDueOn > through) continue;
    const balance = await accountBalance(ctx.db, ctx.user._id, debtId, month);
    if (balance !== null && balance !== zero)
      gaps.push({ reason: "unknownInstallment", debtId, dueOn: nextDueOn });
  }
  const reminders = ctx.db
    .query("reminders")
    .withIndex("by_user_active_due", (q) =>
      q.eq("userId", ctx.user._id).eq("active", true).lte("dueOn", through),
    );
  const pending = [];
  for await (const reminder of reminders) {
    for await (const due of occurrences(ctx, reminder, today, through))
      pending.push({ reminderId: reminder._id, ...due });
  }
  return { pending, gaps };
}

async function scheduledCash(ctx: Reader, today: string, through: string) {
  const { pending, gaps } = await readSchedule(ctx, today, through);
  const { funds, owners } = await fundsBySource(
    ctx,
    await userGoals(ctx),
    today.slice(0, 7),
  );
  const rows = new Map<string, Row>();
  function row(code: string) {
    const current = rows.get(code) ?? amounts(code);
    rows.set(code, current);
    return current;
  }
  for (const {
    accountId,
    currency,
    balance,
    reserved,
    shortfall,
    held,
  } of funds.values()) {
    if (balance === null)
      gaps.push({ reason: "unknownBalance", accountId, currency });
    if (shortfall && shortfall > zero)
      gaps.push({ reason: "shortfall", accountId, currency });
    if (held) continue;
    const source = row(currency);
    if (balance !== null) source.posted = (source.posted ?? zero) + balance;
    source.reserved += reserved;
  }
  const recorded = [...rows.values()].some(({ posted }) => posted !== null);
  for (const { reminderId, dueOn, money, direction, accountId } of pending) {
    const due = { reminderId, dueOn };
    if (dueOn < today) gaps.push({ ...due, reason: "overdue" });
    else if (!direction) gaps.push({ ...due, reason: "missingDirection" });
    else if (!money) gaps.push({ ...due, reason: "missingAmount" });
    else if (accountId && owners.get(accountId)?.hold)
      gaps.push({ ...due, reason: "heldAccount" });
    else row(money.currency)[direction] += money.amount;
  }
  if (!recorded && pending.length) gaps.push({ reason: "missingBalance" });
  const native = [...rows.values()].sort((a, b) =>
    a.currency.localeCompare(b.currency),
  );
  const byCurrency = native.map((r) => projectedRow(r, !gaps.length));
  const overflow = byCurrency.some(
    (r, i) =>
      (r.posted === null && native[i].posted !== null) ||
      r.reserved === null ||
      r.income === null ||
      r.expense === null ||
      r.remaining === null,
  );
  return { byCurrency, gaps, overflow };
}

export async function monthEndProjection(
  ctx: Reader,
  { today, currency }: { today: string; currency: string },
) {
  if (!validDay(today)) throw new Error("Invalid projection date");
  storageScale(currency);
  const end = new Date(today);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  const through = end.toISOString().slice(0, 10);
  const { byCurrency, gaps, overflow } = await scheduledCash(
    ctx,
    today,
    through,
  );
  const base = {
    today,
    through,
    currency,
    basis: "scheduled" as const,
    byCurrency,
    gaps,
  };
  const unavailable = {
    ...base,
    total: null,
    missingRates: [],
    quoteDates: [],
  };
  if (gaps.length) return { ...unavailable, status: "incomplete" as const };
  if (!byCurrency.length) return { ...unavailable, status: "empty" as const };
  if (overflow) return { ...unavailable, status: "outOfRange" as const };
  const values = byCurrency.flatMap(({ currency, remaining }) =>
    remaining ? [{ money: { currency, amount: remaining } }] : [],
  );
  const estimate = valuationReader(ctx.db, today);
  const { valuation } = await estimate(currency, values);
  return { ...base, ...valuation };
}
