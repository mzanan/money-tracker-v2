export const LEDGER_ACCOUNT_KINDS = [
  "asset",
  "liability",
  "expense",
  "income",
  "bridge",
  "pending",
  "transit",
  "equity",
] as const;
export const LEDGER_ENTRY_ROLES = [
  "amount",
  "fee",
  "interest",
  "spread",
  "withdrawal",
] as const;
export type LedgerAccountKind = (typeof LEDGER_ACCOUNT_KINDS)[number];
export type LedgerEntryRole = (typeof LEDGER_ENTRY_ROLES)[number];
export type TransactionKind = "expense" | "income";
export type IntegrationProvider = "bybit";
export type FxRates = Record<string, number>;
export type AccountCurrencies = Record<string, string[]>;
export interface FlowFields {
  currency: string;
  amount: number;
  kind: TransactionKind;
}
export interface RecurringPayment {
  id: string;
  label: string;
  amount: number | null;
  currency: string | null;
}
export interface LedgerAccount {
  id: string;
  kind: LedgerAccountKind;
  key: string;
  currency: string;
}
export interface LedgerEntry {
  id: string;
  accountId: string;
  transactionId: string;
  amount: bigint;
  role: LedgerEntryRole;
  occurredOn: string;
  legacyTxId: string | null;
}
export interface LedgerTransaction {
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
}
export interface CandidateMatch {
  id: string;
  source: string;
  occurredOn: string;
  amount: number;
  currency: string;
  kind: "income" | "expense";
  note: string | null;
  synced: boolean;
}
export function effectiveYearMonth(row: {
  occurredOn: string;
  budgetMonth: string | null;
}): string {
  return row.budgetMonth ?? row.occurredOn.slice(0, 7);
}
