import type { ExternalRef } from "./posting";
import type { FxRates, LedgerAccountKind, LedgerEntryRole } from "./constants";

export interface MovementLine {
  id: string;
  accountId: string;
  kind: LedgerAccountKind;
  key: string;
  currency: string;
  amount: number;
  role: LedgerEntryRole;
  occurredOn: string;
  legacyTxId: string | null;
}

export type MovementExternalRef = ExternalRef;

export interface Movement {
  debtId?: string;
  id: string;
  version: number;
  occurredOn: string;
  occurredAt: string;
  budgetMonth: string | null;
  note: string | null;
  comment: string | null;
  tags: string[];
  recurringId: string | null;
  isFixed: boolean | null;
  transitDestination: string | null;
  externalRefs: MovementExternalRef[];
  lines: MovementLine[];
  leg: MovementLeg | null;
}

export interface MovementLeg {
  movementId: string;
  type: MovementType;
  ends: { from: string; to: string } | null;
  direction: "sent" | "received";
}

export type MovementType =
  "expense" | "income" | "transfer" | "exchange" | "opening" | "unresolved";

export type RatesByDate = Record<string, FxRates>;

export type FlowKind = "income" | "expense" | "transfer";

export interface MovementAmount {
  kind: FlowKind;
  amount: number;
  currency: string;
  lines: MovementLine[];
}

export interface Money {
  amount: number;
  currency: string;
}

export interface CrossCurrencyFlow {
  spent: Money;
  charged: Money;
}

export interface SimpleFlow {
  kind: "income" | "expense";
  source: string;
  currency: string;
  amount: number;
}

export interface LedgerData {
  movements: Movement[];
  ratesByDate: RatesByDate;
}

export interface RowFacts {
  id: string;
  movementId: string;
  kind: "income" | "expense";
  source: string;
  amount: number;
  currency: string;
  note: string | null;
  tags: string[];
  occurredOn: string;
  budgetMonth: string | null;
  externalId: string | null;
  isTransfer: boolean;
  isOpening: boolean;
  transferGroup: string | null;
}

export interface FlowCandidate {
  id: string;
  kind: "income" | "expense";
  source: string;
  amount: number;
  currency: string;
  occurredOn: string;
  occurredAt: string;
  note: string | null;
  recurringId: string | null;
  externalRefs: MovementExternalRef[];
}
