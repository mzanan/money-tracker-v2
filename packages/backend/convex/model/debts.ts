import { ConvexError, v, type Infer } from "convex/values";
import { balanceSummaryByCurrency } from "@money-tracker/shared/ledger/balanceSummary";
import {
  debtMovement,
  debtOpeningLines,
  debtPaymentLines,
  netWorthByCurrency,
  outstandingDebt,
  outstandingTotal,
} from "@money-tracker/shared/ledger/debts";
import { emptyDraft, validDay } from "@money-tracker/shared/ledger/posting";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { debtFields } from "../ledgerSchema";
import { createLiability, postSubmission, type Writer } from "./ledgerWrite";
import { accountBalance, readBalances, readDraft } from "./ledgerRead";
import { requireOwned } from "./ownership";
import { aggregate } from "./amounts";
import { listAccounts } from "./accounts";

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
  return {
    key: account.key,
    currency: account.currency,
    openedOn: account.debt.openedOn,
  };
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
        lines: debtOpeningLines(ref, occurredOn, input),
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

async function liabilityBalance(ctx: Reader, id: Id<"ledgerAccounts">) {
  return checkedLiability(await accountBalance(ctx.db, ctx.user._id, id));
}

export function checkedLiability(balance: bigint | null) {
  if (balance === null) throw new ConvexError("Missing debt balance");
  if (balance > BigInt(0)) throw new ConvexError("Invalid debt balance");
  return balance;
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
      amount += entry.amount;
    return amount;
  }
  const [balance, interest, fees] = await Promise.all([
    liabilityBalance(ctx, id),
    charges("interest"),
    charges("fee"),
  ]);
  return outstandingDebt(balance, interest, fees);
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
      const { debtId, occurredOn } = input;
      const account = await ownedDebt(ctx, debtId);
      const remaining = await outstanding(ctx, debtId);
      const lines = debtPaymentLines(account, input, remaining);
      return { ...emptyDraft(occurredOn), debtId, lines };
    },
  );
}

export async function* liabilities(ctx: Reader) {
  for await (const row of ctx.db
    .query("ledgerAccounts")
    .withIndex("by_user_identity", (q) =>
      q.eq("userId", ctx.user._id).eq("kind", "liability"),
    )) {
    if (!row.debt) throw new ConvexError("Missing debt details");
    yield { debtId: row._id, currency: row.currency, ...row.debt };
  }
}

export async function readBalanceSummary(ctx: Reader) {
  const [accounts, assets] = await Promise.all([
    listAccounts(ctx, true),
    readBalances(ctx.db, ctx.user._id),
  ]);
  const debts = [];
  for await (const { debtId, currency } of liabilities(ctx)) {
    const total = outstandingTotal(await liabilityBalance(ctx, debtId));
    debts.push({ currency, total });
  }
  return balanceSummaryByCurrency(accounts, assets, debts).map((row) => ({
    ...row,
    available: aggregate(row.available),
    held: aggregate(row.held),
    debt: aggregate(row.debt),
    netWorth: aggregate(row.netWorth),
  }));
}

export async function debtBalances(ctx: Reader) {
  const debts = [];
  const assets = await readBalances(ctx.db, ctx.user._id);
  for await (const row of liabilities(ctx)) {
    debts.push({ ...row, ...(await outstanding(ctx, row.debtId)) });
  }
  const totals = netWorthByCurrency(assets, debts);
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
      const { draft, expectedVersion } = await readDraft(ctx.db, userId, row);
      return {
        transactionId: row._id,
        version: expectedVersion,
        occurredOn: row.occurredOn,
        ...debtMovement(draft.lines),
      };
    }),
  );
  return { movements, nextCursor: page.isDone ? null : page.continueCursor };
}
