export const LEDGER_ACCOUNT_KINDS = [
  "asset",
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
  account_id: string;
  transaction_id: string;
  amount: number;
  role: LedgerEntryRole;
  occurred_on: string;
  legacy_tx_id: string | null;
}
export interface LedgerTransaction {
  id: string;
  occurred_on: string;
  occurred_at: string;
  budget_month: string | null;
  note: string | null;
  comment: string | null;
  tags: string[];
  recurring_id: string | null;
  is_fixed: boolean | null;
  transit_destination: string | null;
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
