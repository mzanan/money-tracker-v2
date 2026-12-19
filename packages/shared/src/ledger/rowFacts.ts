import { DEFAULT_BASE_CURRENCY } from "./currencies";
import { MANUAL_SOURCE } from "./sources";
import { isFeeExternalId, isWithdrawalExternalId } from "./externalIds";
import {
  assetLines,
  isOpeningMovement,
  isOwnMovement,
  isPrincipalLine,
  ledgerTransactionId,
  primaryAssetLine,
} from "./movements";
import { isAllScope, scopedDate, type MovementScope } from "./scope";
import type { Movement, MovementLine, RowFacts } from "./ledger";

function scopeLine(
  movement: Movement,
  scope: MovementScope,
): MovementLine | null {
  if (isAllScope(scope)) return primaryAssetLine(movement);
  const lines = assetLines(movement, scope);
  return lines.find(isPrincipalLine) ?? lines[0] ?? null;
}

export function rowFacts(movement: Movement, scope: MovementScope): RowFacts {
  const line = scopeLine(movement, scope);
  const source = line?.key ?? MANUAL_SOURCE;
  const refs = movement.externalRefs.filter(
    (candidate) =>
      candidate.origin === source && !isFeeExternalId(candidate.externalId),
  );
  const ref =
    refs.find((candidate) => isWithdrawalExternalId(candidate.externalId)) ??
    refs[0];
  const isTransfer = isOwnMovement(movement);
  return {
    id: ledgerTransactionId(movement),
    movementId: movement.id,
    kind: (line?.amount ?? 0) >= 0 ? "income" : "expense",
    source,
    amount: Math.abs(line?.amount ?? 0),
    currency: line?.currency ?? DEFAULT_BASE_CURRENCY,
    note: movement.note,
    tags: movement.tags,
    occurredOn: scopedDate(movement, scope),
    budgetMonth: movement.budgetMonth,
    externalId: ref?.externalId ?? null,
    isTransfer,
    isOpening: isOpeningMovement(movement),
    transferGroup: isTransfer
      ? (movement.leg?.movementId ?? movement.id)
      : null,
  };
}
