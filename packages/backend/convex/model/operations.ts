import type { Infer } from "convex/values";
import {
  creditedLines,
  crossCurrencyFlowLines,
  feeLines,
  openingLines,
  transferLines,
} from "@money-tracker/shared/ledger/builders";
import {
  emptyDraft,
  type LedgerDraft,
} from "@money-tracker/shared/ledger/posting";
import type { operation } from "../ledgerSchema";
import { minor } from "./amounts";
import type { MutationCtx } from "../_generated/server";
import type { Doc } from "../_generated/dataModel";
import { replaceTransaction, type EditTarget } from "./ledgerWrite";
import { readDraft } from "./ledgerRead";
import { getOwned } from "./ownership";
import { checkVersion, currentVersion } from "./versions";

const minorUnitScale = () => 0;
type Operation = Infer<typeof operation>;
function positive({ amount, currency }: Operation["money"]) {
  if (amount <= BigInt(0)) throw new Error("Amount must be positive");
  return { amount: minor(amount), currency };
}

export function buildDraft(input: Operation): LedgerDraft {
  const { accountId: source, occurredOn, occurredAt } = input;
  const money = positive(input.money);
  const header = {
    ...emptyDraft(occurredOn, occurredAt),
    note: input.note ?? null,
    comment: input.comment ?? null,
    tags: input.tags ?? [],
    isFixed: input.isFixed ?? null,
    budgetMonth: input.budgetMonth ?? null,
  };
  if (input.kind === "opening")
    return {
      ...header,
      lines: openingLines(source, money, occurredOn, minorUnitScale),
    };
  const fees = input.fee
    ? feeLines(source, positive(input.fee), occurredOn, minorUnitScale)
    : [];
  if ("destinationId" in input) {
    const pending = input.receivedOn === null;
    if (input.receivedOn && input.receivedOn < occurredOn)
      throw new Error("Credit before transfer");
    const received = pending ? money : positive(input.received);
    if (source === input.destinationId && money.currency === received.currency)
      throw new Error("Identical transfer accounts");
    const lines = transferLines({
      sent: { source, money, occurredOn },
      received: {
        source: input.destinationId,
        money: received,
        occurredOn: pending ? null : (input.receivedOn ?? occurredOn),
      },
      role: input.kind === "withdrawal" ? "withdrawal" : "amount",
      scaleOf: minorUnitScale,
    });
    return {
      ...header,
      transitDestination: pending ? input.destinationId : null,
      lines: [...lines, ...fees],
    };
  }
  const spent = input.countervalue ? positive(input.countervalue) : money;
  if (input.countervalue && spent.currency === money.currency)
    throw new Error("Countervalue requires another currency");
  const lines = crossCurrencyFlowLines({
    kind: input.kind,
    source,
    charged: money,
    spent,
    occurredOn,
    scaleOf: minorUnitScale,
  });
  return { ...header, lines: [...lines, ...fees] };
}

export async function editOperation(
  ctx: MutationCtx & { user: Doc<"users"> },
  target: EditTarget & { operation: Operation },
) {
  const { id, operation: input } = target;
  const original = await getOwned(ctx, "ledgerTransactions", id);
  if (!original) throw new Error("Unknown transaction");
  checkVersion(currentVersion(original), target.expectedVersion);
  const refs = await ctx.db
    .query("ledgerExternalIds")
    .withIndex("by_transaction", (q) => q.eq("transactionId", id))
    .collect();
  const draft = buildDraft({
    ...input,
    occurredAt: input.occurredAt ?? original.occurredAt,
  });
  draft.externalRefs = refs.map(({ origin, externalId }) => ({
    origin,
    externalId,
  }));
  return replaceTransaction(ctx, target, draft);
}

export async function creditTransfer(
  ctx: MutationCtx & { user: Doc<"users"> },
  args: EditTarget & {
    received: Operation["money"];
    receivedOn: string;
    destinationFee?: bigint;
  },
) {
  const { draft, expectedVersion: version } = await readDraft(
    ctx.db,
    ctx.user._id,
    args.id,
  );
  checkVersion(version, args.expectedVersion);
  const destination = draft.transitDestination;
  if (!destination) throw new Error("Transfer is not pending");
  if (args.receivedOn < draft.occurredOn)
    throw new Error("Credit before transfer");
  const destinationFee = minor(args.destinationFee ?? BigInt(0));
  if (destinationFee < 0) throw new Error("Invalid destination fee");
  const lines = creditedLines({
    lines: draft.lines,
    destination,
    received: positive(args.received),
    destinationFee,
    creditedOn: args.receivedOn,
    scaleOf: minorUnitScale,
  });
  return replaceTransaction(ctx, args, {
    ...draft,
    lines,
    transitDestination: null,
  });
}
