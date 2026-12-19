import {
  periodTotals,
  scopedYearMonth,
  type MovementScope,
  type TotalsBreakdown,
  type ValuationContext,
} from "./scope";
import type { Movement } from "./ledger";

export interface CarriedOverGroup extends TotalsBreakdown {
  month: string;
  movements: Movement[];
}

export function hasBudgetMonthOverride(
  movement: Pick<Movement, "budgetMonth">,
): boolean {
  return movement.budgetMonth !== null;
}

export function partitionCarriedOver(movements: ReadonlyArray<Movement>): {
  native: Movement[];
  carriedOver: Movement[];
} {
  const native: Movement[] = [];
  const carriedOver: Movement[] = [];
  for (const movement of movements) {
    (hasBudgetMonthOverride(movement) ? carriedOver : native).push(movement);
  }
  return { native, carriedOver };
}

export function groupCarriedOverByMonth(
  movements: ReadonlyArray<Movement>,
  ctx: ValuationContext,
): CarriedOverGroup[] {
  const byMonth = new Map<string, Movement[]>();
  for (const movement of movements) {
    const month = scopedYearMonth(movement, ctx.scope);
    const existing = byMonth.get(month);
    if (existing) existing.push(movement);
    else byMonth.set(month, [movement]);
  }
  return [...byMonth.entries()]
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .map(([month, group]) => ({
      month,
      movements: group,
      ...periodTotals(group, ctx.scope, ctx.currency, ctx.ratesByDate),
    }));
}

export function movedOutMovements(
  movements: ReadonlyArray<Movement>,
  scope: MovementScope,
  yearMonth: string,
): Movement[] {
  return movements.filter(
    (movement) =>
      hasBudgetMonthOverride(movement) &&
      scopedYearMonth(movement, scope) === yearMonth,
  );
}
