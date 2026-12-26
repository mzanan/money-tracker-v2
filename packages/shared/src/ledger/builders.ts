import { ActionError } from "./actionError";
import {
  assetRef,
  bridgeRef,
  feesRef,
  openingRef,
  transitRef,
  uncategorizedRef,
  type AccountRef,
} from "./accounts";
import { isExactInMinor, toMinor } from "./amounts";
import type { ScaleOf } from "./scale";
import type { PostingLine } from "./posting";
import type { LedgerEntryRole, TransactionKind } from "./constants";
import type { Money } from "./ledger";

export type { Money };

export class AmountPrecisionError extends ActionError {}

export function minorOf(money: Money, scaleOf: ScaleOf): number {
  const scale = scaleOf(money.currency);
  if (!isExactInMinor(money.amount, scale)) {
    throw new AmountPrecisionError(
      `${money.amount} ${money.currency} has more than ${scale} decimals`,
    );
  }
  return toMinor(money.amount, scale);
}

export function line(
  account: AccountRef,
  amount: number,
  role: LedgerEntryRole,
  occurredOn: string,
): PostingLine {
  return { account, amount, role, occurredOn, legacyTxId: null };
}

function pair(
  from: AccountRef,
  to: AccountRef,
  minor: number,
  role: LedgerEntryRole,
  occurredOn: string,
): PostingLine[] {
  return [
    line(from, -minor, role, occurredOn),
    line(to, minor, role, occurredOn),
  ];
}

export function feeLines(
  source: string,
  fee: Money,
  occurredOn: string,
  scaleOf: ScaleOf,
): PostingLine[] {
  return pair(
    assetRef(source, fee.currency),
    feesRef(fee.currency),
    minorOf(fee, scaleOf),
    "fee",
    occurredOn,
  );
}

export function openingLines(
  source: string,
  money: Money,
  occurredOn: string,
  scaleOf: ScaleOf,
): PostingLine[] {
  return pair(
    openingRef(money.currency),
    assetRef(source, money.currency),
    minorOf(money, scaleOf),
    "amount",
    occurredOn,
  );
}

export function flowLines({
  kind,
  source,
  money,
  occurredOn,
  role = "amount",
  scaleOf,
}: {
  kind: TransactionKind;
  source: string;
  money: Money;
  occurredOn: string;
  role?: LedgerEntryRole;
  scaleOf: ScaleOf;
}): PostingLine[] {
  const asset = assetRef(source, money.currency);
  const category = uncategorizedRef(kind, money.currency);
  const minor = minorOf(money, scaleOf);
  return kind === "expense"
    ? pair(asset, category, minor, role, occurredOn)
    : pair(category, asset, minor, role, occurredOn);
}

export function crossCurrencyFlowLines({
  kind,
  source,
  charged,
  spent,
  occurredOn,
  scaleOf,
}: {
  kind: TransactionKind;
  source: string;
  charged: Money;
  spent: Money;
  occurredOn: string;
  scaleOf: ScaleOf;
}): PostingLine[] {
  if (charged.currency === spent.currency) {
    return flowLines({ kind, source, money: charged, occurredOn, scaleOf });
  }
  const chargedMinor = minorOf(charged, scaleOf);
  const spentMinor = minorOf(spent, scaleOf);
  const sign = kind === "expense" ? 1 : -1;
  return [
    line(
      assetRef(source, charged.currency),
      -sign * chargedMinor,
      "amount",
      occurredOn,
    ),
    line(
      bridgeRef(charged.currency),
      sign * chargedMinor,
      "amount",
      occurredOn,
    ),
    line(bridgeRef(spent.currency), -sign * spentMinor, "amount", occurredOn),
    line(
      uncategorizedRef(kind, spent.currency),
      sign * spentMinor,
      "amount",
      occurredOn,
    ),
  ];
}

export interface TransferLeg {
  source: string;
  money: Money;
  occurredOn: string | null;
}

export function transferLines({
  sent,
  received,
  role = "amount",
  scaleOf,
}: {
  sent: TransferLeg & { occurredOn: string };
  received: TransferLeg;
  role?: LedgerEntryRole;
  scaleOf: ScaleOf;
}): PostingLine[] {
  const sentMinor = minorOf(sent.money, scaleOf);
  const receivedMinor = minorOf(received.money, scaleOf);
  const sameCurrency = sent.money.currency === received.money.currency;
  if (sameCurrency && sentMinor !== receivedMinor) {
    throw new AmountPrecisionError(
      "Sent and received amounts differ; record the difference as a fee",
    );
  }
  const lines = [
    line(
      assetRef(sent.source, sent.money.currency),
      -sentMinor,
      role,
      sent.occurredOn,
    ),
  ];
  if (received.occurredOn === null) {
    lines.push(
      line(transitRef(sent.money.currency), sentMinor, role, sent.occurredOn),
    );
    return lines;
  }
  lines.push(
    line(
      assetRef(received.source, received.money.currency),
      receivedMinor,
      role,
      received.occurredOn,
    ),
  );
  if (!sameCurrency) {
    lines.push(
      line(bridgeRef(sent.money.currency), sentMinor, role, sent.occurredOn),
      line(
        bridgeRef(received.money.currency),
        -receivedMinor,
        role,
        received.occurredOn,
      ),
    );
  }
  return lines;
}

export function minorFlowLines({
  kind,
  source,
  currency,
  minor,
  occurredOn,
}: {
  kind: TransactionKind;
  source: string;
  currency: string;
  minor: number;
  occurredOn: string;
}): PostingLine[] {
  const asset = assetRef(source, currency);
  const category = uncategorizedRef(kind, currency);
  return kind === "expense"
    ? pair(asset, category, minor, "amount", occurredOn)
    : pair(category, asset, minor, "amount", occurredOn);
}

export function transferPosting({
  origin,
  destination,
  sent,
  received,
  originFee,
  destinationFee,
  sentOn,
  receivedOn,
  role = "amount",
  scaleOf,
}: {
  origin: string;
  destination: string;
  sent: Money;
  received: Money;
  originFee: number;
  destinationFee: number;
  sentOn: string;
  receivedOn: string | null;
  role?: LedgerEntryRole;
  scaleOf: ScaleOf;
}): PostingLine[] {
  if (receivedOn === null && destinationFee > 0) {
    throw new AmountPrecisionError(
      "Add the destination fee when you mark the transfer as credited",
    );
  }
  return [
    ...transferLines({
      sent: { source: origin, money: sent, occurredOn: sentOn },
      received: {
        source: destination,
        money: received,
        occurredOn: receivedOn,
      },
      role,
      scaleOf,
    }),
    ...(originFee > 0
      ? feeLines(
          origin,
          { amount: originFee, currency: sent.currency },
          sentOn,
          scaleOf,
        )
      : []),
    ...(destinationFee > 0 && receivedOn !== null
      ? feeLines(
          destination,
          { amount: destinationFee, currency: received.currency },
          receivedOn,
          scaleOf,
        )
      : []),
  ];
}

export function transferCredit({
  lines,
  destination,
  received,
  destinationFee,
  creditedOn,
  scaleOf,
}: {
  lines: ReadonlyArray<PostingLine>;
  destination: string;
  received: Money;
  destinationFee: number;
  creditedOn: string;
  scaleOf: ScaleOf;
}) {
  const transit = lines.filter((entry) => entry.account.kind === "transit");
  if (transit.length !== 1) {
    throw new AmountPrecisionError("This transfer isn't in transit");
  }
  const [pending] = transit;
  if (!pending) throw new Error("Missing transit line");
  const sentCurrency = pending.account.currency;
  const sentMinor = pending.amount;
  const receivedMinor = minorOf(received, scaleOf);
  const feeMinor =
    destinationFee > 0
      ? minorOf(
          { amount: destinationFee, currency: received.currency },
          scaleOf,
        )
      : 0;
  const grossMinor = receivedMinor + feeMinor;
  const sameCurrency = received.currency === sentCurrency;
  if (sameCurrency && grossMinor !== sentMinor) {
    throw new AmountPrecisionError(
      "Received amount plus destination fee must equal the amount sent",
    );
  }
  const kept = lines.filter((entry) => entry !== pending);
  const credited: PostingLine[] = [
    line(
      assetRef(destination, received.currency),
      grossMinor,
      pending.role,
      creditedOn,
    ),
  ];
  if (!sameCurrency) {
    credited.push(
      line(
        bridgeRef(sentCurrency),
        sentMinor,
        pending.role,
        pending.occurredOn,
      ),
      line(bridgeRef(received.currency), -grossMinor, pending.role, creditedOn),
    );
  }
  const fees =
    feeMinor > 0
      ? pair(
          assetRef(destination, received.currency),
          feesRef(received.currency),
          feeMinor,
          "fee",
          creditedOn,
        )
      : [];
  return { kept, added: [...credited, ...fees] };
}
