import { v, type Infer } from "convex/values";
import { debtLines } from "@money-tracker/shared/ledger/debts";
import { emptyDraft, validDay } from "@money-tracker/shared/ledger/posting";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { debtFields } from "../ledgerSchema";
import { createLiability, postSubmission, type Writer } from "./ledgerWrite";
import { accountBalance, readBalances, readDraft } from "./ledgerRead";
import { requireOwned } from "./ownership";
import { aggregate } from "./amounts";

type Reader = QueryCtx & { user: Doc<"users"> };
const amounts = {
  principal: v.int64(),
  interest: v.int64(),
  fees: v.int64(),
  occurredOn: v.string(),
  currency: v.string(),
};
export const opening = v.object({ ...amounts, ...debtFields });
export const payment = v.object({
  ...amounts,
  debtId: v.id("ledgerAccounts"),
  accountId: v.id("accounts"),
  bookedInterest: v.optional(v.int64()),
  bookedFees: v.optional(v.int64()),
});

async function ownedDebt(ctx: Reader, id: Id<"ledgerAccounts">) {
  const account = await requireOwned(ctx, "ledgerAccounts", id);
  if (account.kind !== "liability" || !account.debt)
    throw new Error("Unknown debt");
  return { key: account.key, currency: account.currency, debt: account.debt };
}

export async function openDebt(
  ctx: Writer,
  {
    submissionId,
    input,
  }: { submissionId: string; input: Infer<typeof opening> },
) {
  const transactionId = await postSubmission(
    ctx,
    submissionId,
    { kind: "debtOpening", input },
    async () => {
      const { currency, occurredOn, type, nextDueOn } = input;
      const creditor = input.creditor.trim();
      if (!creditor || (nextDueOn !== null && !validDay(nextDueOn)))
        throw new Error("Invalid debt details");
      const { ref, debtId } = await createLiability(ctx, currency, {
        creditor,
        type,
        nextDueOn,
        openedOn: occurredOn,
      });
      return {
        ...emptyDraft(occurredOn),
        debtId,
        lines: debtLines(ref, occurredOn, input),
      };
    },
  );
  const { debtId } = await requireOwned(
    ctx,
    "ledgerTransactions",
    transactionId,
  );
  if (!debtId) throw new Error("Missing debt");
  return { transactionId, debtId };
}

async function outstanding(ctx: Reader, id: Id<"ledgerAccounts">) {
  const userId = ctx.user._id;
  async function charges(role: "fee" | "interest") {
    let amount = BigInt(0);
    for await (const entry of ctx.db
      .query("ledgerEntries")
      .withIndex("by_user_account_role", (q) =>
        q.eq("userId", userId).eq("accountId", id).eq("role", role),
      ))
      amount -= entry.amount;
    return amount;
  }
  const [balance, interest, fees] = await Promise.all([
    accountBalance(ctx.db, userId, id),
    charges("interest"),
    charges("fee"),
  ]);
  return {
    principal: -balance - interest - fees,
    interest,
    fees,
    total: -balance,
  };
}

export function payDebt(
  ctx: Writer,
  {
    submissionId,
    input,
  }: { submissionId: string; input: Infer<typeof payment> },
) {
  return postSubmission(
    ctx,
    submissionId,
    { kind: "debtPayment", input },
    async () => {
      const {
        debtId,
        accountId,
        occurredOn,
        currency,
        bookedInterest = BigInt(0),
        bookedFees = BigInt(0),
      } = input;
      const account = await ownedDebt(ctx, debtId);
      if (account.currency !== currency || occurredOn < account.debt.openedOn)
        throw new Error("Invalid debt currency or date");
      const remaining = await outstanding(ctx, debtId);
      if (
        (input.interest > BigInt(0) &&
          remaining.interest > BigInt(0) &&
          input.bookedInterest === undefined) ||
        (input.fees > BigInt(0) &&
          remaining.fees > BigInt(0) &&
          input.bookedFees === undefined)
      )
        throw new Error("Specify previously booked charges");
      if (
        input.principal > remaining.principal ||
        bookedInterest > remaining.interest ||
        bookedFees > remaining.fees
      )
        throw new Error("Payment exceeds outstanding debt");
      const lines = debtLines(
        { kind: "liability", key: account.key, currency },
        occurredOn,
        input,
        { accountId, bookedInterest, bookedFees },
      );
      return { ...emptyDraft(occurredOn), debtId, lines };
    },
  );
}

export async function debtBalances(ctx: Reader) {
  const debts = [];
  const totals = new Map<string, bigint>();
  function add(currency: string, value: bigint) {
    totals.set(currency, (totals.get(currency) ?? BigInt(0)) + value);
  }
  for (const asset of await readBalances(ctx.db, ctx.user._id))
    add(asset.currency, asset.balance);
  for await (const row of ctx.db
    .query("ledgerAccounts")
    .withIndex("by_user_identity", (q) =>
      q.eq("userId", ctx.user._id).eq("kind", "liability"),
    )) {
    if (!row.debt) throw new Error("Missing debt details");
    const balance = await outstanding(ctx, row._id);
    debts.push({
      debtId: row._id,
      currency: row.currency,
      ...row.debt,
      ...balance,
    });
    add(row.currency, -balance.total);
  }
  return {
    debts,
    netWorthByCurrency: Array.from(totals, ([currency, value]) => ({
      currency,
      amount: aggregate(value),
    })),
  };
}

export async function debtHistory(
  ctx: Reader,
  { debtId, cursor }: { debtId: Id<"ledgerAccounts">; cursor?: string | null },
) {
  await ownedDebt(ctx, debtId);
  const userId = ctx.user._id;
  const page = await ctx.db
    .query("ledgerTransactions")
    .withIndex("by_user_debt_day", (q) =>
      q.eq("userId", userId).eq("debtId", debtId),
    )
    .paginate({ cursor: cursor ?? null, numItems: 24 });
  const movements = await Promise.all(
    page.page.map(async (row) => {
      const { draft } = await readDraft(ctx.db, userId, row);
      const parts = {
        principal: BigInt(0),
        interest: BigInt(0),
        fees: BigInt(0),
        change: BigInt(0),
        expense: BigInt(0),
      };
      for (const { account, amount, role } of draft.lines) {
        if (account.kind === "liability") parts.change -= BigInt(amount);
        else if (account.kind === "expense") parts.expense += BigInt(amount);
        else continue;
        const field =
          role === "interest"
            ? "interest"
            : role === "fee"
              ? "fees"
              : "principal";
        parts[field] += BigInt(Math.abs(amount));
      }
      return { transactionId: row._id, occurredOn: row.occurredOn, ...parts };
    }),
  );
  return { movements, nextCursor: page.isDone ? null : page.continueCursor };
}
