import { storageScale } from "@money-tracker/shared/ledger/currencies";
import {
  assetLines,
  buildMovements,
} from "@money-tracker/shared/ledger/movements";
import { periodTotals } from "@money-tracker/shared/ledger/scope";
import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { Harness } from "./harness.fixture";
import { day } from "./ledger.fixture";

export const opening = {
  submissionId: "open",
  input: {
    creditor: "Bank",
    type: "bank" as const,
    currency: "USD",
    occurredOn: day,
    nextDueOn: "2026-02-01",
    principal: 100000n,
    interest: 0n,
    fees: 0n,
  },
};
export const split = {
  currency: "USD",
  occurredOn: "2026-02-01",
  principal: 12000n,
  interest: 2500n,
  fees: 500n,
};

export async function debtMonth(
  user: Harness["asAlice"],
  debtId: Id<"ledgerAccounts">,
  month: string,
) {
  const rows = await user.query(api.ledger.month, { month });
  const totals = await user.query(api.ledger.monthTotals, { month });
  const movements = buildMovements(rows, storageScale);
  return {
    payments: movements.filter(
      (m) => m.debtId === debtId && assetLines(m).length,
    ),
    expense: periodTotals(movements, "all", "USD", {}).expense,
    liability: totals.find((row) => row.accountId === debtId)?.sum,
  };
}
