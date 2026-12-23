import { ConvexError, convexToJson, type Infer } from "convex/values";
import {
  crossCurrencyFlowLines,
  feeLines,
  openingLines,
  transferCredit,
  transferPosting,
} from "@money-tracker/shared/ledger/builders";
import {
  emptyDraft,
  type LedgerDraft,
  type PostingLine,
} from "@money-tracker/shared/ledger/posting";
import { hasSyncedRef } from "@money-tracker/shared/ledger/edits";
import { withdrawalGap } from "@money-tracker/shared/ledger/withdrawals";
import type { edit, operation } from "../ledgerSchema";
import { minor } from "./amounts";
import {
  postSubmission,
  replaceTransaction,
  settleTransfer,
  updateDetails,
  type EditTarget,
  type Writer,
} from "./ledgerWrite";
import { readDraft } from "./ledgerRead";
import { checkVersion } from "./versions";

const minorUnitScale = () => 0;
type Operation = Infer<typeof operation>;
function positive({ amount, currency }: Operation["money"]) {
  if (amount <= BigInt(0)) throw new Error("Amount must be positive");
  return { amount: minor(amount), currency };
}

function checkedFee(value = BigInt(0)) {
  if (value < BigInt(0)) throw new Error("Invalid destination fee");
  return minor(value);
}

function transfer(
  input: Extract<Operation, { destinationId: unknown }>,
  sent: ReturnType<typeof positive>,
) {
  const {
    accountId: origin,
    destinationId: destination,
    occurredOn: sentOn,
  } = input;
  const receivedOn = input.receivedOn === undefined ? sentOn : input.receivedOn;
  if (receivedOn !== null && receivedOn < sentOn)
    throw new Error("Credit before transfer");
  const net = input.receivedOn === null ? sent : positive(input.received);
  const same = sent.currency === net.currency;
  if (input.kind === "transfer" && origin === destination && same)
    throw new Error("Identical transfer accounts");
  const withdrawal = input.kind === "withdrawal";
  const gap = withdrawal && same ? withdrawalGap(sent.amount, net.amount) : 0;
  if (gap && input.fee) throw new Error("Withdrawal fee already included");
  const destinationFee =
    "destinationFee" in input ? checkedFee(input.destinationFee) : 0;
  const gross = { ...net, amount: net.amount + destinationFee };
  const lines = transferPosting({
    origin,
    destination,
    sent: { ...sent, amount: sent.amount - gap },
    received: gross,
    originFee: gap,
    destinationFee,
    sentOn,
    receivedOn,
    role: withdrawal ? "withdrawal" : "amount",
    scaleOf: minorUnitScale,
  });
  return {
    lines,
    transitDestination: receivedOn === null ? destination : null,
  };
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
    const { lines, transitDestination } = transfer(input, money);
    return { ...header, transitDestination, lines: [...lines, ...fees] };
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

async function operationFingerprint(operation: Operation) {
  const content = new TextEncoder().encode(
    JSON.stringify(convexToJson(operation)),
  );
  const digest = await crypto.subtle.digest("SHA-256", content);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export async function postOperation(
  ctx: Writer,
  { submissionId, operation }: { submissionId: string; operation: Operation },
) {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(submissionId))
    throw new ConvexError({ code: "INVALID_SUBMISSION_ID" });
  const fingerprint = await operationFingerprint(operation);
  return postSubmission(ctx, { submissionId, fingerprint }, () =>
    buildDraft(operation),
  );
}

function keepsWithdrawalFee(input: Operation, fee: PostingLine) {
  return (
    input.kind === "withdrawal" &&
    input.accountId === fee.account.key &&
    input.money.currency === fee.account.currency &&
    input.received.currency === fee.account.currency &&
    input.money.amount - input.received.amount === BigInt(-fee.amount)
  );
}

function checkFeeEdit(original: LedgerDraft, input: Operation) {
  const assets = original.lines.filter((line) => line.account.kind === "asset");
  const fees = assets.filter((line) => line.role === "fee");
  if (!fees.length) return;
  const principal = assets.filter(
    (line) => line.role === "amount" || line.role === "withdrawal",
  );
  const debit = principal.find((line) => line.amount < 0);
  const origin = debit ?? principal[0];
  const destination =
    debit?.role === "amount"
      ? principal.find((line) => line.role === "amount" && line.amount > 0)
      : undefined;
  const required = new Set<"origin" | "destination">();
  for (const fee of fees) {
    const onOrigin =
      origin?.account.key === fee.account.key &&
      origin.occurredOn === fee.occurredOn;
    const onDestination =
      destination?.account.key === fee.account.key &&
      destination.occurredOn === fee.occurredOn &&
      destination.account.currency === fee.account.currency;
    if (!onOrigin && !onDestination)
      throw new Error("Cannot represent the existing fee");
    if (onOrigin) required.add("origin");
    if (onDestination) required.add("destination");
  }
  if (fees.length > required.size)
    throw new Error("Cannot represent all existing fees");
  if (
    required.has("origin") &&
    (!("fee" in input) || input.fee === undefined) &&
    !(debit?.role === "withdrawal" && keepsWithdrawalFee(input, fees[0]!))
  )
    throw new Error("Specify the origin fee or null");
  if (
    required.has("destination") &&
    (!("destinationFee" in input) || input.destinationFee === undefined)
  )
    throw new Error("Specify the destination fee or zero");
}

export async function editOperation(
  ctx: Writer,
  target: EditTarget & { operation: Infer<typeof edit> },
) {
  const { id, operation: input } = target;
  if (input.kind === "details") return updateDetails(ctx, target, input);
  const { draft: original, expectedVersion } = await readDraft(
    ctx.db,
    ctx.user._id,
    id,
  );
  checkVersion(expectedVersion, target.expectedVersion);
  if (
    original.externalRefs.some((r) => r.side) &&
    (input.kind !== "transfer" || input.receivedOn === null)
  )
    throw new Error("Separate the imported transfer before changing its kind");
  if (
    input.occurredAt !== undefined &&
    input.occurredAt !== original.occurredAt &&
    hasSyncedRef(original)
  )
    throw new Error("Synced time is locked");
  checkFeeEdit(original, input);
  const draft = buildDraft({
    ...input,
    occurredAt: input.occurredAt ?? original.occurredAt,
  });
  draft.externalRefs = original.externalRefs;
  return replaceTransaction(ctx, target, draft);
}

export async function creditTransfer(
  ctx: Writer,
  args: EditTarget & {
    received: Operation["money"];
    receivedOn: string;
    destinationFee?: bigint;
  },
) {
  const original = await readDraft(ctx.db, ctx.user._id, args.id);
  checkVersion(original.expectedVersion, args.expectedVersion);
  const { draft } = original;
  const destination = draft.transitDestination;
  if (!destination) throw new Error("Transfer is not pending");
  if (args.receivedOn < draft.occurredOn)
    throw new Error("Credit before transfer");
  const destinationFee = checkedFee(args.destinationFee);
  const credit = transferCredit({
    lines: draft.lines,
    destination,
    received: positive(args.received),
    destinationFee,
    creditedOn: args.receivedOn,
    scaleOf: minorUnitScale,
  });
  return settleTransfer(ctx, original, credit);
}
