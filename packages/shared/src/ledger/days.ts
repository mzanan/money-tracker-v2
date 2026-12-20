import { formatMoney } from "./currencyFormat";
import { isNegligible } from "./currencyMath";
import {
  byScopedDateDesc,
  periodTotals,
  scopedDate,
  type MovementScope,
  type TotalsBreakdown,
  type ValuationContext,
} from "./scope";
import type { Movement } from "./ledger";

export interface DayTotals extends TotalsBreakdown {
  date: string;
  movements: Movement[];
}

export function dayTotalsList(
  movements: ReadonlyArray<Movement>,
  ctx: ValuationContext,
): DayTotals[] {
  const byDay = new Map<string, Movement[]>();
  for (const movement of movements) {
    const date = scopedDate(movement, ctx.scope);
    const list = byDay.get(date);
    if (list) list.push(movement);
    else byDay.set(date, [movement]);
  }
  return [...byDay.keys()]
    .sort((a, b) => (a > b ? -1 : 1))
    .map((date) => {
      const dayMovements = byDay.get(date)!;
      return {
        date,
        movements: dayMovements,
        ...periodTotals(dayMovements, ctx.scope, ctx.currency, ctx.ratesByDate),
      };
    });
}

function emptyDay(date: string): DayTotals {
  return { date, movements: [], income: 0, expense: 0, net: 0 };
}

export function mergeMovedOutIntoDays(
  days: DayTotals[],
  displayOnly: ReadonlyArray<Movement>,
  scope: MovementScope,
): DayTotals[] {
  if (displayOnly.length === 0) return days;
  const byDate = new Map(
    days.map((day) => [day.date, { ...day, movements: [...day.movements] }]),
  );
  for (const movement of displayOnly) {
    const date = scopedDate(movement, scope);
    const existing = byDate.get(date);
    if (existing) existing.movements.push(movement);
    else byDate.set(date, { ...emptyDay(date), movements: [movement] });
  }
  const newestFirst = byScopedDateDesc(scope);
  return [...byDate.values()]
    .map((day) => ({ ...day, movements: day.movements.sort(newestFirst) }))
    .sort((a, b) => (a.date > b.date ? -1 : 1));
}

export function dayEntryCount(day: DayTotals): number {
  return day.movements.length;
}

function visibleTotal(amount: number): boolean {
  return amount > 0 && !isNegligible(amount);
}

export function dayTotalLabels(
  day: DayTotals,
  currency: string,
): { income: string | null; expense: string | null } {
  return {
    income: visibleTotal(day.income)
      ? `+${formatMoney(day.income, currency)}`
      : null,
    expense: visibleTotal(day.expense)
      ? `-${formatMoney(day.expense, currency)}`
      : null,
  };
}
