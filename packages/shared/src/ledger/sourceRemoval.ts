import { isWithdrawalMovement, splitTransfer } from "./edits";
import type { LedgerDraft } from "./posting";
import {
  bankWithdrawalLine,
  withdrawalGroupOf,
  withoutCashLeg,
} from "./withdrawals";
import type { Movement } from "./ledger";

function touches(draft: LedgerDraft, source: string): boolean {
  return draft.lines.some(
    (line) => line.account.kind === "asset" && line.account.key === source,
  );
}

export function draftsWithoutSource(
  record: { movement: Movement; draft: LedgerDraft },
  source: string,
): LedgerDraft[] {
  const { movement, draft } = record;
  if (!touches(draft, source)) return [draft];
  if (
    !draft.lines.some(
      (l) => l.account.kind === "asset" && l.account.key !== source,
    )
  )
    return [];
  if (isWithdrawalMovement(movement)) {
    const bank = bankWithdrawalLine(draft);
    const group = withdrawalGroupOf(draft);
    if (!bank || bank.account.key === source) return [];
    const kept = withoutCashLeg(draft, group);
    return touches(kept, source) ? [] : [kept];
  }
  return splitTransfer(draft)
    .filter((part) => !touches(part, source))
    .map((part) => ({
      ...part,
      externalRefs: part.externalRefs.filter((ref) => ref.origin !== source),
    }));
}
