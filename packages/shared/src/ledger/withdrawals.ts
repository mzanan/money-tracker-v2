import { MANUAL_SOURCE } from "./sources";
import {
  EXTERNAL_ID_PREFIX,
  LEG_IN_SUFFIX,
  LEG_OUT_SUFFIX,
  withdrawalGroupFrom,
} from "./externalIds";
import { assetRef, bridgeRef, feesRef, uncategorizedRef } from "./accounts";
import { AmountPrecisionError, minorOf, type Money } from "./builders";
import type { ExternalRef, LedgerDraft, PostingLine } from "./posting";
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

export function hasCashLeg(draft: LedgerDraft): boolean {
  return draft.lines.some((line) => isWithdrawalAsset(line) && line.amount > 0);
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
  cash: Money,
  scaleOf: ScaleOf,
  cashAccountId: string,
): LedgerDraft {
  const bank = bankWithdrawalLine(draft);
  if (!bank) return draft;
  if (!cashAccountId || bank.account.key === cashAccountId)
    throw new Error("Invalid cash account");
  const cashMinor = minorOf(cash, scaleOf);
  const sameCurrency = cash.currency === bank.account.currency;
  const gap = sameCurrency ? withdrawalGap(-bank.amount, cashMinor) : 0;
  const bankLine: PostingLine = sameCurrency
    ? { ...bank, amount: -cashMinor }
    : bank;
  const bankMinor = -bankLine.amount;
  const gapFees: PostingLine[] =
    gap > 0
      ? [
          { ...bank, amount: -gap, role: "fee", legacyTxId: null },
          {
            ...bank,
            account: feesRef(bank.account.currency),
            amount: gap,
            role: "fee",
            legacyTxId: null,
          },
        ]
      : [];
  const cashLine: PostingLine = {
    ...bank,
    account: assetRef(cashAccountId, cash.currency),
    amount: cashMinor,
    legacyTxId: null,
  };
  const bridges: PostingLine[] = sameCurrency
    ? []
    : [
        {
          ...cashLine,
          account: bridgeRef(bank.account.currency),
          amount: bankMinor,
        },
        { ...cashLine, account: bridgeRef(cash.currency), amount: -cashMinor },
      ];
  const fees = draft.lines.filter((line) => line.role === "fee");
  return {
    ...draft,
    lines: [bankLine, cashLine, ...bridges, ...fees, ...gapFees],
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
