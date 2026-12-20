import { LEDGER_KEYS } from "./accounts";
import { fromMinor } from "./amounts";
import type { ScaleOf } from "./scale";
import type {
  CrossCurrencyFlow,
  Money,
  Movement,
  MovementExternalRef,
  MovementLine,
  MovementLeg,
  MovementType,
  SimpleFlow,
} from "./ledger";
import type {
  LedgerAccount,
  LedgerEntry,
  LedgerTransaction,
} from "./constants";

export interface MovementSourceRows {
  transactions: ReadonlyArray<LedgerTransaction & { leg?: MovementLeg | null }>;
  entries: ReadonlyArray<LedgerEntry>;
  accounts: ReadonlyArray<LedgerAccount>;
  externalIds: ReadonlyArray<{
    transactionId: string;
    origin: string;
    externalId: string;
  }>;
}

function newestFirst(a: Movement, b: Movement): number {
  return (
    b.occurredOn.localeCompare(a.occurredOn) ||
    b.occurredAt.localeCompare(a.occurredAt) ||
    b.id.localeCompare(a.id)
  );
}

export function buildMovements(
  rows: MovementSourceRows,
  scaleOf: ScaleOf,
): Movement[] {
  return buildRawMovements(rows, scaleOf)
    .flatMap(splitLegsByDate)
    .sort(newestFirst);
}

export function buildRawMovements(
  rows: MovementSourceRows,
  scaleOf: ScaleOf,
): Movement[] {
  const accountsById = new Map(rows.accounts.map((a) => [a.id, a]));
  const linesByTx = new Map<string, MovementLine[]>();
  for (const entry of rows.entries) {
    const account = accountsById.get(entry.accountId);
    if (!account) continue;
    const lines = linesByTx.get(entry.transactionId) ?? [];
    lines.push({
      id: entry.id,
      accountId: account.id,
      kind: account.kind,
      key: account.key,
      currency: account.currency,
      amount: fromMinor(entry.amount, scaleOf(account.currency)),
      role: entry.role,
      occurredOn: entry.occurredOn,
      legacyTxId: entry.legacyTxId,
    });
    linesByTx.set(entry.transactionId, lines);
  }
  const refsByTx = new Map<string, MovementExternalRef[]>();
  for (const ref of rows.externalIds) {
    const refs = refsByTx.get(ref.transactionId) ?? [];
    refs.push({ origin: ref.origin, externalId: ref.externalId });
    refsByTx.set(ref.transactionId, refs);
  }
  return rows.transactions.map((tx) => ({
    id: tx.leg ? legId(tx.id, tx.occurredOn) : tx.id,
    version: tx.version,
    occurredOn: tx.occurredOn,
    occurredAt: tx.occurredAt,
    budgetMonth: tx.budgetMonth,
    note: tx.note,
    comment: tx.comment,
    tags: tx.tags,
    recurringId: tx.recurringId,
    isFixed: tx.isFixed,
    transitDestination: tx.transitDestination,
    externalRefs: refsByTx.get(tx.id) ?? [],
    lines: linesByTx.get(tx.id) ?? [],
    leg: tx.leg ?? null,
  }));
}

function legId(id: string, day: string) {
  return `${id}:${day}`;
}

export function splitLegsByDate(movement: Movement): Movement[] {
  const principal = assetLines(movement).filter(isPrincipalLine);
  const dates = [...new Set(principal.map((line) => line.occurredOn))].sort();
  if (dates.length < 2 || !isOwnMovement(movement)) return [movement];
  const type = movementType(movement);
  const ends = transferEnds(movement);
  const partDate = (day: string) =>
    dates.includes(day)
      ? day
      : (dates.filter((date) => date <= day).pop() ?? dates[0]);
  return dates.map((date) => {
    const lines = movement.lines.filter(
      (line) => partDate(line.occurredOn) === date,
    );
    const sent = lines.some(
      (line) =>
        line.kind === "asset" && isPrincipalLine(line) && line.amount < 0,
    );
    return {
      ...movement,
      id: legId(movement.id, date),
      occurredOn: date,
      budgetMonth:
        movement.budgetMonth === date.slice(0, 7) ? null : movement.budgetMonth,
      lines,
      leg: {
        movementId: movement.id,
        type,
        ends,
        direction: sent ? "sent" : "received",
      },
    };
  });
}

export function ledgerTransactionId(movement: Movement): string {
  return movement.leg?.movementId ?? movement.id;
}

export function expenseMovements(
  movements: ReadonlyArray<Movement>,
): Movement[] {
  return movements.filter((movement) =>
    movement.lines.some((line) => line.kind === "expense"),
  );
}

export function isFeeLine(line: MovementLine): boolean {
  return line.kind === "expense" && line.key === LEDGER_KEYS.fees;
}

export function assetLines(
  movement: Movement,
  source?: string,
): MovementLine[] {
  return movement.lines.filter(
    (line) =>
      line.kind === "asset" && (source === undefined || line.key === source),
  );
}

export function sourcesOf(movement: Movement): string[] {
  return [...new Set(assetLines(movement).map((line) => line.key))];
}

export function touchesSource(movement: Movement, source: string): boolean {
  return movement.lines.some(
    (line) => line.kind === "asset" && line.key === source,
  );
}

export function isOpeningMovement(movement: Movement): boolean {
  return movement.lines.some(
    (line) => line.kind === "equity" && line.key === LEDGER_KEYS.opening,
  );
}

export function movementType(movement: Movement): MovementType {
  if (movement.leg) return movement.leg.type;
  const lines = movement.lines;
  if (isOpeningMovement(movement)) return "opening";
  if (lines.some((line) => line.kind === "pending")) return "unresolved";
  if (lines.some(isTransitLine)) return "transfer";
  if (lines.some((line) => line.kind === "expense" && !isFeeLine(line))) {
    return "expense";
  }
  if (lines.some((line) => line.kind === "income")) return "income";
  if (lines.some((line) => line.kind === "bridge")) {
    return sourcesOf(movement).length > 1 ? "transfer" : "exchange";
  }
  if (sourcesOf(movement).length > 1) return "transfer";
  return lines.some(isFeeLine) ? "expense" : "transfer";
}

export function isOwnMovement(movement: Movement): boolean {
  const type = movementType(movement);
  return type === "transfer" || type === "exchange";
}

export function primaryAssetLine(movement: Movement): MovementLine | null {
  const assets = assetLines(movement);
  return (
    assets.find((line) => line.amount < 0 && isPrincipalLine(line)) ??
    assets.find(isPrincipalLine) ??
    assets[0] ??
    null
  );
}

export function isPrincipalLine(line: MovementLine): boolean {
  return line.role === "amount" || line.role === "withdrawal";
}

export function principalAssetLines(movement: Movement): MovementLine[] {
  return assetLines(movement).filter(isPrincipalLine);
}

export function exchangeSides(
  movement: Movement,
): { sent: MovementLine; received: MovementLine } | null {
  if (movementType(movement) !== "exchange") return null;
  const lines = principalAssetLines(movement);
  const sent = lines.find((line) => line.amount < 0);
  const received = lines.find((line) => line.amount > 0);
  return sent && received ? { sent, received } : null;
}

export function simpleFlow(movement: Movement): SimpleFlow | null {
  const type = movementType(movement);
  if (type !== "income" && type !== "expense") return null;
  const assets = principalAssetLines(movement);
  if (assets.length !== 1) return null;
  const [line] = assets;
  if (!line) return null;
  return {
    kind: type,
    source: line.key,
    currency: line.currency,
    amount: Math.abs(line.amount),
  };
}

function soleCurrencyTotal(lines: ReadonlyArray<MovementLine>): Money | null {
  const currencies = new Set(lines.map((line) => line.currency));
  if (currencies.size !== 1) return null;
  const amount = lines.reduce((sum, line) => sum + line.amount, 0);
  return { amount: Math.abs(amount), currency: [...currencies][0]! };
}

export function crossCurrencyFlow(
  movement: Movement,
): CrossCurrencyFlow | null {
  const flow = simpleFlow(movement);
  if (!flow) return null;
  const spent = soleCurrencyTotal(
    movement.lines.filter(
      (line) => line.kind === flow.kind && !isFeeLine(line),
    ),
  );
  const charged = soleCurrencyTotal(assetLines(movement));
  if (!spent || !charged || spent.currency === charged.currency) return null;
  return { spent, charged };
}

export function spentFlow(movement: Movement): SimpleFlow | null {
  const flow = simpleFlow(movement);
  const cross = crossCurrencyFlow(movement);
  return flow && cross ? { ...flow, ...cross.spent } : flow;
}

export function transferEnds(
  movement: Movement,
): { from: string; to: string } | null {
  if (movement.leg) return movement.leg.ends;
  if (!isOwnMovement(movement)) return null;
  const assets = assetLines(movement).filter(isPrincipalLine);
  const from = assets.find((line) => line.amount < 0);
  const to =
    assets.find((line) => line.amount > 0 && line.key !== from?.key)?.key ??
    movement.transitDestination;
  if (!from || !to) return null;
  return { from: from.key, to };
}

export function isTransitLine(line: MovementLine): boolean {
  return line.kind === "transit";
}

export function isInTransit(movement: Movement): boolean {
  return movement.lines.some(isTransitLine);
}

export function transitLines(movement: Movement): MovementLine[] {
  return movement.lines.filter(isTransitLine);
}

export interface PendingTransfer {
  id: string;
  version: number;
  from: string;
  to: string;
  amount: number;
  currency: string;
  sentOn: string;
}

export function pendingTransfer(movement: Movement): PendingTransfer | null {
  const [line] = transitLines(movement);
  const from = assetLines(movement).find(
    (asset) => isPrincipalLine(asset) && asset.amount < 0,
  );
  if (!line || !from || !movement.transitDestination) return null;
  return {
    id: ledgerTransactionId(movement),
    version: movement.version,
    from: from.key,
    to: movement.transitDestination,
    amount: line.amount,
    currency: line.currency,
    sentOn: line.occurredOn,
  };
}

export function pendingTransfers(
  movements: ReadonlyArray<Movement>,
): Movement[] {
  return movements
    .filter((movement) => pendingTransfer(movement) !== null)
    .sort((a, b) => a.occurredOn.localeCompare(b.occurredOn));
}

export function fullMovement(
  movements: ReadonlyArray<Movement>,
  movement: Movement,
): Movement {
  const id = ledgerTransactionId(movement);
  const parts = movements.filter(
    (candidate) =>
      ledgerTransactionId(candidate) === id &&
      candidate.version === movement.version,
  );
  if (!movement.leg) return movement;
  const directions = new Set(parts.map((part) => part.leg?.direction));
  if (!directions.has("sent") || !directions.has("received")) return movement;
  const lines = new Map<string, MovementLine>();
  for (const part of parts) {
    for (const line of part.lines) lines.set(line.id, line);
  }
  const first = [...parts].sort((a, b) =>
    a.occurredOn.localeCompare(b.occurredOn),
  )[0]!;
  return {
    ...first,
    id,
    budgetMonth: parts.find((part) => part.budgetMonth)?.budgetMonth ?? null,
    lines: [...lines.values()],
    leg: null,
  };
}
