import {
  importedFlow,
  matchesTransfer,
  pairedTransfer,
  transferWindow,
} from "@money-tracker/shared/ledger/transferPairs";
import type { FxRates } from "@money-tracker/shared/ledger/constants";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { readDraft } from "./ledgerRead";
import { mergeTransactions } from "./ledgerWrite";
import { requireOwned } from "./ownership";
import { checkVersion } from "./versions";
import { stored } from "./amounts";

type Owner = { user: Doc<"users"> };
type RecordDraft = Awaited<ReturnType<typeof readDraft>>;
function candidate(row: RecordDraft) {
  const flow = importedFlow(row.draft);
  return (
    flow && {
      flow,
      info: {
        id: row.id,
        entryId: row.entryId,
        version: row.expectedVersion,
        accountId: flow.source,
        occurredOn: flow.occurredOn,
        note: row.draft.note,
        money: {
          currency: flow.money.currency,
          amount: stored(flow.money.amount),
        },
      },
    }
  );
}

export async function transferSuggestions(
  ctx: QueryCtx & Owner,
  args: {
    id: Id<"ledgerTransactions">;
    rates?: FxRates;
    cursor?: string | null;
  },
) {
  const userId = ctx.user._id;
  const source = candidate(await readDraft(ctx.db, userId, args.id));
  if (!source) return { matches: [], nextCursor: null };
  const { start, end } = transferWindow(
    source.flow.occurredOn,
    source.flow.kind,
  );
  const page = await ctx.db
    .query("ledgerTransactions")
    .withIndex("by_user_day", (q) =>
      q.eq("userId", userId).gte("occurredOn", start).lte("occurredOn", end),
    )
    .paginate({ cursor: args.cursor ?? null, numItems: 8 });
  const rows = await Promise.all(
    page.page
      .filter((row) => row._id !== args.id)
      .map((row) => readDraft(ctx.db, userId, row)),
  );
  const matches = rows.flatMap((row) => {
    const other = candidate(row);
    if (!other) return [];
    const [sent, received] =
      source.flow.kind === "expense" ? [source, other] : [other, source];
    return matchesTransfer(sent.flow, received.flow, args.rates ?? null)
      ? [{ sent: sent.info, received: received.info }]
      : [];
  });
  return { matches, nextCursor: page.isDone ? null : page.continueCursor };
}

export async function confirmTransfer(
  ctx: MutationCtx & Owner,
  args: {
    sentEntryId: Id<"ledgerEntries">;
    sentVersion: number;
    receivedVersion: number;
    receivedEntryId: Id<"ledgerEntries">;
    rates?: FxRates;
  },
) {
  async function current(id: Id<"ledgerEntries">) {
    const entry = await requireOwned(ctx, "ledgerEntries", id);
    const row = await readDraft(ctx.db, ctx.user._id, entry.transactionId);
    if (row.entryId !== id) throw new Error("Invalid transfer selection");
    return row;
  }
  const [sent, received] = await Promise.all([
    current(args.sentEntryId),
    current(args.receivedEntryId),
  ]);
  checkVersion(sent.expectedVersion, args.sentVersion);
  checkVersion(received.expectedVersion, args.receivedVersion);
  const draft = pairedTransfer(sent.draft, received.draft, args.rates ?? null);
  return mergeTransactions(ctx, sent, received, draft);
}
