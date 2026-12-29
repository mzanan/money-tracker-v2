import { ConvexError } from "convex/values";
import { storageScale } from "@money-tracker/shared/ledger/currencies";
import { validDay } from "@money-tracker/shared/ledger/posting";
import {
  goalFunds,
  prepareGoal,
} from "@money-tracker/shared/ledger/savingsGoals";
import { valueSavings } from "@money-tracker/shared/ledger/monthlySavings";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { listAccounts } from "./accounts";
import { aggregate } from "./amounts";
import { goalRateReader, readBalances } from "./ledgerRead";
import { validateSubmissionId, type Writer } from "./ledgerWrite";
import { requireOwned } from "./ownership";
import { initialVersion, nextVersion } from "./versions";

type Reader = QueryCtx & { user: Doc<"users"> };
type Goal = Doc<"savingsGoals">;
type Allocation = Goal["allocations"][number];
type NewGoal = Pick<Goal, "name" | "icon" | "submissionId" | "target"> & {
  dueOn?: string | null;
};
const zero = BigInt(0);
const goalLabel = /^[\s\S]{1,80}$/u;

function userGoals({ db, user }: Reader) {
  return db
    .query("savingsGoals")
    .withIndex("by_user_submission", (q) => q.eq("userId", user._id))
    .collect();
}

export async function createGoal(ctx: Writer, input: NewGoal) {
  const { target, submissionId, dueOn = null } = input;
  const name = input.name.trim();
  const icon = input.icon.trim();
  if (!goalLabel.test(name) || !goalLabel.test(icon) || target.amount <= zero)
    throw new Error("Invalid goal");
  if (dueOn !== null && !validDay(dueOn)) throw new Error("Invalid due date");
  storageScale(target.currency);
  validateSubmissionId(submissionId);
  const userId = ctx.user._id;
  const existing = await ctx.db
    .query("savingsGoals")
    .withIndex("by_user_submission", (q) =>
      q.eq("userId", userId).eq("submissionId", submissionId),
    )
    .unique();
  if (existing) {
    if (
      existing.name !== name ||
      existing.icon !== icon ||
      existing.dueOn !== dueOn ||
      existing.target.currency !== target.currency ||
      existing.target.amount !== target.amount
    )
      throw new ConvexError({ code: "SUBMISSION_CONFLICT" });
    return existing._id;
  }
  return ctx.db.insert("savingsGoals", {
    userId,
    submissionId,
    name,
    icon,
    target,
    dueOn,
    allocations: [],
    version: initialVersion,
  });
}

function key(accountId: Id<"accounts">, currency: string) {
  return accountId + ":" + currency;
}

function sourceOf({ accountId, money }: Allocation) {
  return key(accountId, money.currency);
}

function reservations(goals: Goal[]) {
  const amounts = new Map<
    string,
    { accountId: Id<"accounts">; currency: string; reserved: bigint }
  >();
  for (const { allocations } of goals) {
    for (const allocation of allocations) {
      const { accountId, money } = allocation;
      const id = sourceOf(allocation);
      const reserved = aggregate(
        (amounts.get(id)?.reserved ?? zero) + money.amount,
      );
      amounts.set(id, { accountId, currency: money.currency, reserved });
    }
  }
  return amounts;
}

async function fundsBySource(ctx: Reader, goals: Goal[]) {
  const accounts = await listAccounts(ctx, true);
  const balances = await readBalances(ctx.db, ctx.user._id, { meta: ctx.meta });
  const owners = new Map(accounts.map((account) => [account.id, account]));
  const sources = reservations(goals);
  const recorded = new Map<string, bigint>();
  for (const { accountId, currency, balance } of balances) {
    const id = key(accountId, currency);
    recorded.set(id, balance);
    if (!sources.has(id))
      sources.set(id, { accountId, currency, reserved: zero });
  }
  return new Map(
    Array.from(sources, ([id, { accountId, currency, reserved }]) => {
      const account = owners.get(accountId);
      if (!account) throw new Error("Unknown goal source");
      const source = goalFunds(
        account,
        currency,
        recorded.get(id) ?? null,
        reserved,
      );
      return [id, { accountId, ...source }] as const;
    }),
  );
}

export async function setGoalAllocation(
  ctx: Writer,
  input: Allocation & { goalId: Goal["_id"]; expectedVersion: number },
) {
  const { goalId, expectedVersion, accountId, money } = input;
  if (money.amount < zero) throw new Error("Invalid allocation");
  storageScale(money.currency);
  const goal = await requireOwned(ctx, "savingsGoals", goalId);
  const version = nextVersion(goal, expectedVersion);
  const account = await requireOwned(ctx, "accounts", accountId);
  const id = sourceOf(input);
  const previous =
    goal.allocations.find((a) => sourceOf(a) === id)?.money.amount ?? zero;
  if (money.amount === previous) return goal.version;
  if (money.amount > previous) {
    const { currency } = money;
    const [goals, [asset]] = await Promise.all([
      userGoals(ctx),
      readBalances(ctx.db, ctx.user._id, { accountId, currency }),
    ]);
    const reserved = reservations(goals).get(id)?.reserved ?? zero;
    const { assignable: free } = goalFunds(
      account,
      currency,
      asset?.balance ?? null,
      reserved,
    );
    if (free === null) throw new ConvexError({ code: "UNKNOWN_BALANCE" });
    if (money.amount - previous > free)
      throw new ConvexError({ code: "INSUFFICIENT_FUNDS", assignable: free });
  }
  const allocations = goal.allocations.filter((a) => sourceOf(a) !== id);
  if (money.amount > zero) allocations.push({ accountId, money });
  await ctx.db.patch("savingsGoals", goalId, { allocations, version });
  return version;
}

function goalAmount(value: bigint | null) {
  return value === null || BigInt.asIntN(64, value) !== value ? null : value;
}

function goalStatus(
  unknown: boolean,
  short: boolean,
  stale: boolean,
  overflow: boolean,
  status: ReturnType<typeof valueSavings>["status"],
) {
  if (unknown) return "unknownBalance";
  if (short) return "shortfall";
  if (overflow) return "outOfRange";
  if (stale && status === "estimated") return "stale";
  return status;
}

export async function listGoals(ctx: Reader, { today }: { today: string }) {
  if (!validDay(today)) throw new Error("Invalid valuation date");
  const goals = await userGoals(ctx);
  const rate = goalRateReader(ctx.db, today);
  const estimates = await Promise.all(
    goals.map(async (goal) => {
      const { allocations, target } = goal;
      const { exact, conversions, byCurrency } = prepareGoal(
        allocations,
        target.currency,
        today,
      );
      const quotes = await Promise.all(
        conversions.map(({ currency }) => rate(currency, target.currency)),
      );
      const valuation = valueSavings(exact, conversions, quotes);
      const dates = quotes.flatMap((quote) => quote?.dates ?? []);
      const quoteDates = [
        ...new Map(dates.map((d) => [d.from + ":" + d.to, d])).values(),
      ];
      return { goal, valuation, quoteDates, byCurrency };
    }),
  );
  const funds = await fundsBySource(ctx, goals);
  const rows = estimates.map(({ goal, valuation, quoteDates, byCurrency }) => {
    const { _id: id, name, icon, target, dueOn, version, allocations } = goal;
    const gaps = allocations.map((a) => funds.get(sourceOf(a))?.shortfall);
    const unknown = gaps.some((gap) => gap == null);
    const short = gaps.some((gap) => gap != null && gap > zero);
    const stale = quoteDates.some(({ day }) => day < today);
    const native = byCurrency.map(({ currency, amount }) => ({
      currency,
      amount: goalAmount(amount),
    }));
    const converted = goalAmount(valuation.total);
    const overflow =
      (valuation.total !== null && converted === null) ||
      native.some((row) => row.amount === null);
    const status = goalStatus(
      unknown,
      short,
      stale,
      overflow,
      valuation.status,
    );
    const total = unknown || short || overflow ? null : converted;
    const reached = total === null ? null : total >= target.amount;
    const overdue =
      dueOn && dueOn < today ? (reached === null ? null : !reached) : false;
    return {
      id,
      name,
      icon,
      target,
      dueOn,
      version,
      allocations,
      hasContributions: allocations.length > 0,
      quoteDates,
      hasShortfall: short,
      byCurrency: native,
      status,
      total,
      reached,
      overdue,
      missingRates: valuation.missingRates,
    };
  });
  return { today, goals: rows, sources: [...funds.values()] };
}
