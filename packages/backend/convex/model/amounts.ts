import type { Infer } from "convex/values";
import type { draft } from "../ledgerSchema";
import type { LedgerDraft } from "@money-tracker/shared/ledger/posting";
import { minor } from "@money-tracker/shared/ledger/amounts";
export { minor };
export function stored(value: number) {
  if (!Number.isSafeInteger(value)) throw new Error("Unsafe amount");
  return BigInt(value);
}
export function decode(data: Infer<typeof draft>): LedgerDraft {
  return {
    ...data,
    lines: data.lines.map((line) => ({ ...line, amount: minor(line.amount) })),
  };
}

export function aggregate(value: bigint) {
  if (BigInt.asIntN(64, value) !== value)
    throw new Error("Total exceeds int64");
  return value;
}
