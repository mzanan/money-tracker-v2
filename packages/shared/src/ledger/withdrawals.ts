import { MANUAL_SOURCE } from "./sources";
import {
  EXTERNAL_ID_PREFIX,
  LEG_IN_SUFFIX,
  LEG_OUT_SUFFIX,
  withdrawalGroupFrom,
} from "./externalIds";
import { uncategorizedRef } from "./accounts";
import {
  AmountPrecisionError,
  minorOf,
  transferPosting,
  type Money,
} from "./builders";
import {
  validDay,
  type ExternalRef,
  type LedgerDraft,
  type PostingLine,
} from "./posting";
import type { ScaleOf } from "./scale";

export function withdrawalRef(
  origin: string,
  group: string,
  side?: "out" | "in",
): ExternalRef {
  const suffix =
    side === "out" ? LEG_OUT_SUFFIX : side === "in" ? LEG_IN_SUFFIX : "";
  return {
    origin,
    externalId: `${EXTERNAL_ID_PREFIX.withdrawal}${group}${suffix}`,
  };
}

export function exchangeRefs(group: string): ExternalRef[] {
  return [LEG_OUT_SUFFIX, LEG_IN_SUFFIX].map((suffix) => ({
    origin: MANUAL_SOURCE,
    externalId: `${EXTERNAL_ID_PREFIX.exchange}${group}${suffix}`,
  }));
}

export function withdrawalGroupOf(draft: LedgerDraft): string | null {
  for (const ref of draft.externalRefs) {
    const group = withdrawalGroupFrom(ref.externalId);
    if (group) return group;
  }
  return null;
}

function isWithdrawalAsset(line: PostingLine): boolean {
  return line.account.kind === "asset" && line.role === "withdrawal";
}

export function bankWithdrawalLine(draft: LedgerDraft): PostingLine | null {
  return (
    draft.lines.find((line) => isWithdrawalAsset(line) && line.amount < 0) ??
    null
  );
}

function isCashLine(line: PostingLine) {
  return isWithdrawalAsset(line) && line.amount > 0;
}

export function cashWithdrawalLine(draft: LedgerDraft) {
  return draft.lines.find(isCashLine);
}

export function hasCashLeg(draft: LedgerDraft): boolean {
  return !!cashWithdrawalLine(draft);
}

function checkCashLeg(
  bank: PostingLine,
  cashAccountId: string,
  receivedOn: string,
) {
  if (!cashAccountId || bank.account.key === cashAccountId)
    throw new Error("Invalid cash account");
  if (!validDay(receivedOn) || receivedOn < bank.occurredOn)
    throw new Error("Invalid cash receipt date");
}

export function validateWithdrawal(draft: LedgerDraft) {
  const bank = bankWithdrawalLine(draft);
  if (!bank) return;
  for (const line of draft.lines) {
    if (isCashLine(line)) checkCashLeg(bank, line.account.key, line.occurredOn);
  }
}

export function withoutCashLeg(
  draft: LedgerDraft,
  group: string | null,
): LedgerDraft {
  const bank = bankWithdrawalLine(draft);
  if (!bank) return draft;
  const fees = draft.lines.filter((line) => line.role === "fee");
  return {
    ...draft,
    lines: [
      bank,
      {
        ...bank,
        account: uncategorizedRef("expense", bank.account.currency),
        amount: -bank.amount,
      },
      ...fees,
    ],
    externalRefs: [
      ...draft.externalRefs.filter(
        (ref) => withdrawalGroupFrom(ref.externalId) === null,
      ),
      ...(group ? [withdrawalRef(bank.account.key, group)] : []),
    ],
  };
}

export function withdrawalGap(charged: number, cash: number): number {
  if (cash > charged)
    throw new AmountPrecisionError(
      "The cash amount can't be more than the withdrawal charge",
    );
  return charged - cash;
}

export function withCashLeg(
  draft: LedgerDraft,
  group: string | null,
  cash: Money & { receivedOn: string },
  scaleOf: ScaleOf,
  cashAccountId: string,
): LedgerDraft {
  const bank = bankWithdrawalLine(draft);
  if (!bank) return draft;
  checkCashLeg(bank, cashAccountId, cash.receivedOn);
  const cashMinor = minorOf(cash, scaleOf);
  const sameCurrency = cash.currency === bank.account.currency;
  const gap = sameCurrency ? withdrawalGap(-bank.amount, cashMinor) : 0;
  const lines = transferPosting({
    origin: bank.account.key,
    destination: cashAccountId,
    sent: { amount: -bank.amount - gap, currency: bank.account.currency },
    received: { amount: cashMinor, currency: cash.currency },
    originFee: gap,
    destinationFee: 0,
    sentOn: bank.occurredOn,
    receivedOn: cash.receivedOn,
    role: "withdrawal",
    scaleOf: () => 0,
  });
  lines[0]!.legacyTxId = bank.legacyTxId;
  const fees = draft.lines.filter((line) => line.role === "fee");
  return {
    ...draft,
    lines: [...lines, ...fees],
    externalRefs: [
      ...draft.externalRefs.filter(
        (ref) => withdrawalGroupFrom(ref.externalId) === null,
      ),
      ...(group
        ? [
            withdrawalRef(bank.account.key, group, "out"),
            withdrawalRef(cashAccountId, group, "in"),
          ]
        : []),
    ],
  };
}
