import type { AccountCurrencies } from "./constants";
import { ALL_SOURCES } from "./sources";
import { effectiveYearMonth } from "./constants";
import {
  assetLines,
  crossCurrencyFlow,
  isOpeningMovement,
  isOwnMovement,
  movementType,
  pendingTransfer,
  primaryAssetLine,
  touchesSource,
} from "./movements";
import { isNegligible } from "./currencyMath";
import { convertAsOf, lineValue, missingRates } from "./valuation";
import type {
  FlowKind,
  Money,
  Movement,
  MovementAmount,
  MovementLine,
  RatesByDate,
} from "./ledger";

export type MovementScope = string;

export interface ValuationContext {
  scope: MovementScope;
  currency: string;
  ratesByDate: RatesByDate;
}

export interface TotalsBreakdown {
  income: number;
  expense: number;
  net: number;
}

export function isAllScope(scope: MovementScope): boolean {
  return scope === ALL_SOURCES;
}

export function scopedMovements(
  movements: ReadonlyArray<Movement>,
  scope: MovementScope,
): Movement[] {
  return isAllScope(scope)
    ? [...movements]
    : movements.filter((movement) => touchesSource(movement, scope));
}

export function countedLines(
  movement: Movement,
  scope: MovementScope,
): MovementLine[] {
  if (isOpeningMovement(movement)) return [];
  if (!isAllScope(scope)) return assetLines(movement, scope);
  return movement.lines.filter(
    (line) => line.kind === "expense" || line.kind === "income",
  );
}

export function scopedDate(movement: Movement, scope: MovementScope): string {
  if (isAllScope(scope)) return movement.occurredOn;
  const dates = assetLines(movement, scope).map((line) => line.occurredOn);
  return dates.length === 0 ? movement.occurredOn : dates.sort()[0]!;
}

function flowValue(
  line: MovementLine,
  scope: MovementScope,
): { kind: "income" | "expense"; amount: number } {
  if (!isAllScope(scope)) {
    return line.amount >= 0
      ? { kind: "income", amount: line.amount }
      : { kind: "expense", amount: -line.amount };
  }
  return line.kind === "income"
    ? { kind: "income", amount: -line.amount }
    : { kind: "expense", amount: line.amount };
}

export function periodTotals(
  movements: ReadonlyArray<Movement>,
  scope: MovementScope,
  displayCurrency: string,
  ratesByDate: RatesByDate,
): TotalsBreakdown {
  let income = 0;
  let expense = 0;
  for (const movement of movements) {
    for (const line of countedLines(movement, scope)) {
      const flow = flowValue(line, scope);
      const value = lineValue(
        { ...line, amount: flow.amount },
        displayCurrency,
        ratesByDate,
      );
      if (value === null) continue;
      if (flow.kind === "income") income += value;
      else expense += value;
    }
  }
  return { income, expense, net: income - expense };
}

const UNRATED_MIN_AMOUNT = 1e-9;

export interface ScopeBalance {
  total: number;
  unrated: string[];
}

function balanceWhere(
  movements: ReadonlyArray<Movement>,
  counts: (line: MovementLine) => boolean,
  displayCurrency: string,
  ratesByDate: RatesByDate,
  asOf: string,
): ScopeBalance {
  const native = new Map<string, number>();
  for (const movement of movements) {
    for (const line of assetLines(movement)) {
      if (!counts(line)) continue;
      native.set(line.currency, (native.get(line.currency) ?? 0) + line.amount);
    }
  }
  let total = 0;
  const unrated = new Set<string>();
  for (const [currency, amount] of native) {
    const converted = convertAsOf(
      amount,
      currency,
      displayCurrency,
      asOf,
      ratesByDate,
    );
    if (converted !== null) total += converted;
    else if (Math.abs(amount) > UNRATED_MIN_AMOUNT) {
      for (const code of missingRates(
        currency,
        displayCurrency,
        asOf,
        ratesByDate,
      )) {
        unrated.add(code);
      }
    }
  }
  return { total, unrated: [...unrated] };
}

export function scopeBalanceDetail(
  movements: ReadonlyArray<Movement>,
  scope: MovementScope,
  displayCurrency: string,
  ratesByDate: RatesByDate,
  asOf: string,
  heldSources: ReadonlySet<string>,
): ScopeBalance {
  const counts = isAllScope(scope)
    ? (line: MovementLine) => !heldSources.has(line.key)
    : (line: MovementLine) => line.key === scope;
  return balanceWhere(movements, counts, displayCurrency, ratesByDate, asOf);
}

export function scopeBalance(
  movements: ReadonlyArray<Movement>,
  scope: MovementScope,
  displayCurrency: string,
  ratesByDate: RatesByDate,
  asOf: string,
  heldSources: ReadonlySet<string>,
): number {
  return scopeBalanceDetail(
    movements,
    scope,
    displayCurrency,
    ratesByDate,
    asOf,
    heldSources,
  ).total;
}

export interface HeldItem {
  source: string;
  balances: Money[];
}

export function heldItems(
  movements: ReadonlyArray<Movement>,
  heldSources: ReadonlySet<string>,
): HeldItem[] {
  const bySource = new Map<string, Map<string, number>>();
  for (const movement of movements) {
    for (const line of assetLines(movement)) {
      if (!heldSources.has(line.key)) continue;
      const native = bySource.get(line.key) ?? new Map<string, number>();
      native.set(line.currency, (native.get(line.currency) ?? 0) + line.amount);
      bySource.set(line.key, native);
    }
  }
  return [...bySource]
    .map(([source, native]) => ({
      source,
      balances: [...native]
        .filter(([, amount]) => !isNegligible(amount))
        .map(([currency, amount]) => ({ amount, currency })),
    }))
    .filter((item) => item.balances.length > 0);
}

export function heldItemsInScope(
  movements: ReadonlyArray<Movement>,
  scope: MovementScope,
  heldSources: ReadonlySet<string>,
): HeldItem[] {
  return isAllScope(scope) ? heldItems(movements, heldSources) : [];
}

export function heldBalance(
  movements: ReadonlyArray<Movement>,
  scope: MovementScope,
  displayCurrency: string,
  ratesByDate: RatesByDate,
  asOf: string,
  heldSources: ReadonlySet<string>,
): number {
  if (!isAllScope(scope)) return 0;
  return balanceWhere(
    movements,
    (line) => heldSources.has(line.key),
    displayCurrency,
    ratesByDate,
    asOf,
  ).total;
}

export function soleScopeCurrency(
  movements: ReadonlyArray<Movement>,
  scope: MovementScope,
): string | null {
  let found: string | null = null;
  for (const movement of movements) {
    for (const line of countedLines(movement, scope)) {
      if (found === null) found = line.currency;
      else if (found !== line.currency) return null;
    }
  }
  return found;
}

function singleCurrency(lines: ReadonlyArray<MovementLine>): string | null {
  const currencies = new Set(lines.map((line) => line.currency));
  return currencies.size === 1 ? [...currencies][0]! : null;
}

function amountOf(
  kind: FlowKind,
  lines: MovementLine[],
  sign: 1 | -1,
  fallbackCurrency: string,
  ratesByDate: RatesByDate,
): MovementAmount {
  const currency = singleCurrency(lines);
  if (currency !== null) {
    const total = lines.reduce((sum, line) => sum + line.amount, 0);
    return { kind, amount: Math.abs(total * sign), currency, lines };
  }
  const total = lines.reduce(
    (sum, line) => sum + (lineValue(line, fallbackCurrency, ratesByDate) ?? 0),
    0,
  );
  return {
    kind,
    amount: Math.abs(total * sign),
    currency: fallbackCurrency,
    lines,
  };
}

function soleAssetCurrency(
  movements: ReadonlyArray<Movement>,
  scope: MovementScope,
): string | null {
  if (isAllScope(scope)) return soleScopeCurrency(movements, scope);
  const currencies = new Set(
    movements.flatMap((movement) =>
      assetLines(movement, scope).map((line) => line.currency),
    ),
  );
  return currencies.size === 1 ? [...currencies][0]! : null;
}

export function balanceDisplayCurrency(
  movements: ReadonlyArray<Movement>,
  scope: MovementScope,
  accountCurrencies: AccountCurrencies,
  baseCurrency: string,
): string {
  const declared = isAllScope(scope) ? undefined : accountCurrencies[scope];
  if (declared?.length === 1) return declared[0]!;
  return soleAssetCurrency(movements, scope) ?? baseCurrency;
}

export function scopeDisplayCurrency(
  movements: ReadonlyArray<Movement>,
  scope: MovementScope,
  accountCurrencies: AccountCurrencies,
  baseCurrency: string,
): string {
  const declared = isAllScope(scope) ? undefined : accountCurrencies[scope];
  if (declared?.length === 1) return declared[0]!;
  return soleScopeCurrency(movements, scope) ?? baseCurrency;
}

export function movementAmount(
  movement: Movement,
  scope: MovementScope,
  baseCurrency: string,
  ratesByDate: RatesByDate,
): MovementAmount {
  if (!isAllScope(scope)) {
    const amount = amountOf(
      "income",
      assetLines(movement, scope),
      1,
      baseCurrency,
      ratesByDate,
    );
    const net = amount.lines.reduce(
      (sum, line) =>
        sum +
        (amount.currency === line.currency
          ? line.amount
          : (lineValue(line, baseCurrency, ratesByDate) ?? 0)),
      0,
    );
    return { ...amount, kind: net >= 0 ? "income" : "expense" };
  }
  const type = movementType(movement);
  const cross = crossCurrencyFlow(movement);
  if (type === "expense") {
    const lines = movement.lines.filter((line) => line.kind === "expense");
    return amountOf(
      "expense",
      lines,
      1,
      cross?.spent.currency ?? baseCurrency,
      ratesByDate,
    );
  }
  if (type === "income") {
    const lines = movement.lines.filter((line) => line.kind === "income");
    return amountOf("income", lines, -1, baseCurrency, ratesByDate);
  }
  const primary = primaryAssetLine(movement);
  const lines = primary ? [primary] : [];
  return amountOf(
    isOwnMovement(movement) || type === "opening" ? "transfer" : "expense",
    lines,
    1,
    baseCurrency,
    ratesByDate,
  );
}

export function linesInMonth(
  movements: ReadonlyArray<Movement>,
  yearMonth: string,
): Movement[] {
  return movements.flatMap((movement) => {
    const lines = movement.lines.filter(
      (line) => line.occurredOn.slice(0, 7) === yearMonth,
    );
    return lines.length === 0 ? [] : [{ ...movement, lines }];
  });
}

export function scopedYearMonth(
  movement: Movement,
  scope: MovementScope,
): string {
  return scopedDate(movement, scope).slice(0, 7);
}

export function scopedMonth(movement: Movement, scope: MovementScope): string {
  return effectiveYearMonth({
    occurredOn: scopedDate(movement, scope),
    budgetMonth: movement.budgetMonth,
  });
}

export function onScopedDate(scope: MovementScope, date: string) {
  return (movement: Movement): boolean => scopedDate(movement, scope) === date;
}

export function monthMovements(
  movements: ReadonlyArray<Movement>,
  scope: MovementScope,
  yearMonth: string,
): Movement[] {
  return movements
    .filter((movement) => scopedMonth(movement, scope) === yearMonth)
    .sort(byScopedDateDesc(scope));
}

export function byScopedDateDesc(scope: MovementScope) {
  return (a: Movement, b: Movement): number =>
    scopedDate(b, scope).localeCompare(scopedDate(a, scope)) ||
    b.occurredAt.localeCompare(a.occurredAt) ||
    b.id.localeCompare(a.id);
}

export function pendingIncoming(
  movements: ReadonlyArray<Movement>,
  scope: MovementScope,
  displayCurrency: string,
  ratesByDate: RatesByDate,
  asOf: string,
): number {
  const native = new Map<string, number>();
  for (const movement of movements) {
    const pending = pendingTransfer(movement);
    if (!pending || (!isAllScope(scope) && pending.to !== scope)) continue;
    native.set(
      pending.currency,
      (native.get(pending.currency) ?? 0) + pending.amount,
    );
  }
  let total = 0;
  for (const [currency, amount] of native) {
    total +=
      convertAsOf(amount, currency, displayCurrency, asOf, ratesByDate) ?? 0;
  }
  return total;
}
