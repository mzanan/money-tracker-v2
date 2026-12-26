import {
  assetRef,
  feesRef,
  LEDGER_KEYS,
  openingRef,
  type AccountRef,
} from "./accounts";
import { minor } from "./amounts";
import { line } from "./builders";

export type DebtParts = { principal: bigint; interest: bigint; fees: bigint };

export function debtLines(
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
