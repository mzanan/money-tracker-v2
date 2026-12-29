import {
  assetRef,
  feesRef,
  LEDGER_KEYS,
  openingRef,
  type AccountRef,
} from "./accounts";
import { minor } from "./amounts";
import { line } from "./builders";
import type { PostingLine } from "./posting";

export type DebtParts = { principal: bigint; interest: bigint; fees: bigint };
type Payment = DebtParts & {
  accountId: string;
  occurredOn: string;
  currency: string;
  bookedInterest?: bigint;
  bookedFees?: bigint;
};

export function outstandingTotal(balance: bigint) {
  return -balance;
}

export function outstandingDebt(
  balance: bigint,
  interestBalance: bigint,
  feeBalance: bigint,
) {
  const total = outstandingTotal(balance);
  return {
    principal: total + interestBalance + feeBalance,
    interest: -interestBalance,
    fees: -feeBalance,
    total,
  };
}

export function debtPaymentLines(
  debt: { key: string; currency: string; openedOn: string },
  payment: Payment,
  remaining: DebtParts,
) {
  const { accountId, currency, occurredOn, bookedInterest, bookedFees } =
    payment;
  if (currency !== debt.currency || occurredOn < debt.openedOn)
    throw new Error("Invalid debt currency or date");
  if (
    (payment.interest > BigInt(0) &&
      remaining.interest > BigInt(0) &&
      bookedInterest === undefined) ||
    (payment.fees > BigInt(0) &&
      remaining.fees > BigInt(0) &&
      bookedFees === undefined)
  )
    throw new Error("Specify previously booked charges");
  const interest = bookedInterest ?? BigInt(0);
  const fees = bookedFees ?? BigInt(0);
  if (
    payment.principal > remaining.principal ||
    interest > remaining.interest ||
    fees > remaining.fees
  )
    throw new Error("Payment exceeds outstanding debt");
  return debtLines(
    { kind: "liability", key: debt.key, currency },
    occurredOn,
    payment,
    { accountId, bookedInterest: interest, bookedFees: fees },
  );
}

export function debtOpeningLines(
  liability: AccountRef,
  day: string,
  parts: DebtParts,
) {
  return debtLines(liability, day, parts);
}

function debtLines(
  liability: AccountRef,
  day: string,
  parts: DebtParts,
  payment?: { accountId: string; bookedInterest: bigint; bookedFees: bigint },
) {
  const { currency } = liability;
  const { principal, interest, fees } = parts;
  const { bookedInterest = interest, bookedFees = fees } = payment ?? {};
  if (
    [principal, interest, fees, bookedInterest, bookedFees].some(
      (n) => n < BigInt(0),
    ) ||
    bookedInterest > interest ||
    bookedFees > fees ||
    principal + interest + fees === BigInt(0)
  )
    throw new Error("Invalid debt amounts");
  const total = minor(principal + interest + fees);
  const counter = payment
    ? assetRef(payment.accountId, currency)
    : openingRef(currency);
  const sign = payment ? 1 : -1;
  return [
    line(counter, -sign * total, "amount", day),
    line(liability, sign * minor(principal), "amount", day),
    line(liability, sign * minor(bookedInterest), "interest", day),
    line(liability, sign * minor(bookedFees), "fee", day),
    line(
      { kind: "expense", key: LEDGER_KEYS.interest, currency },
      minor(interest - bookedInterest),
      "interest",
      day,
    ),
    line(feesRef(currency), minor(fees - bookedFees), "fee", day),
  ].filter((entry) => entry.amount !== 0);
}

export function debtMovement(lines: readonly PostingLine[]) {
  const parts = {
    principal: BigInt(0),
    interest: BigInt(0),
    fees: BigInt(0),
    bookedInterest: BigInt(0),
    bookedFees: BigInt(0),
    change: BigInt(0),
    expense: BigInt(0),
  };
  for (const { account, amount, role } of lines) {
    const value = BigInt(amount);
    if (account.kind === "liability") {
      parts.change -= value;
      if (amount > 0 && role === "interest") parts.bookedInterest += value;
      if (amount > 0 && role === "fee") parts.bookedFees += value;
    } else if (account.kind === "expense") parts.expense += value;
    else continue;
    const field =
      role === "interest" ? "interest" : role === "fee" ? "fees" : "principal";
    parts[field] += BigInt(Math.abs(amount));
  }
  return parts;
}

export function netWorthByCurrency(
  assets: readonly { currency: string; balance: bigint }[],
  debts: readonly { currency: string; total: bigint }[],
) {
  const totals = new Map<string, bigint>();
  function add(currency: string, value: bigint) {
    totals.set(currency, (totals.get(currency) ?? BigInt(0)) + value);
  }
  for (const asset of assets) add(asset.currency, asset.balance);
  for (const debt of debts) add(debt.currency, -debt.total);
  return totals;
}
