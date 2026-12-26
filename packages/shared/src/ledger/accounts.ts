import { resolveSourceLabel, type AccountLabels } from "./sources";
import type { LedgerAccountKind, TransactionKind } from "./constants";

export const LEDGER_KEYS = {
  uncategorized: "uncategorized",
  fees: "fees",
  interest: "interest",
  fx: "fx",
  pendingOrigin: "pending-origin",
  transit: "in-transit",
  opening: "opening-balance",
} as const;

export interface AccountRef {
  kind: LedgerAccountKind;
  key: string;
  currency: string;
}

export function accountRefId(ref: AccountRef): string {
  return `${ref.kind}|${ref.key}|${ref.currency}`;
}

export function assetRef(source: string, currency: string): AccountRef {
  return { kind: "asset", key: source, currency };
}

export function uncategorizedRef(
  kind: TransactionKind,
  currency: string,
): AccountRef {
  return { kind, key: LEDGER_KEYS.uncategorized, currency };
}

export function feesRef(currency: string): AccountRef {
  return { kind: "expense", key: LEDGER_KEYS.fees, currency };
}

export function bridgeRef(currency: string): AccountRef {
  return { kind: "bridge", key: LEDGER_KEYS.fx, currency };
}

export function pendingRef(currency: string): AccountRef {
  return { kind: "pending", key: LEDGER_KEYS.pendingOrigin, currency };
}

export function transitRef(currency: string): AccountRef {
  return { kind: "transit", key: LEDGER_KEYS.transit, currency };
}

export function openingRef(currency: string): AccountRef {
  return { kind: "equity", key: LEDGER_KEYS.opening, currency };
}

const SYSTEM_ACCOUNT_NAMES: Record<string, string> = {
  [`expense|${LEDGER_KEYS.uncategorized}`]: "Uncategorized",
  [`income|${LEDGER_KEYS.uncategorized}`]: "Uncategorized income",
  [`expense|${LEDGER_KEYS.interest}`]: "Interest",
  [`expense|${LEDGER_KEYS.fees}`]: "Fees",
  [`bridge|${LEDGER_KEYS.fx}`]: "Currency exchange",
  [`pending|${LEDGER_KEYS.pendingOrigin}`]: "Pending origin",
  [`transit|${LEDGER_KEYS.transit}`]: "In transit",
  [`equity|${LEDGER_KEYS.opening}`]: "Opening balance",
};

export function systemAccountName(ref: AccountRef): string | undefined {
  return SYSTEM_ACCOUNT_NAMES[`${ref.kind}|${ref.key}`];
}

export function accountInstitution(ref: AccountRef): string | null {
  return ref.kind === "asset" ? ref.key : null;
}

export function accountName(ref: AccountRef, labels: AccountLabels): string {
  if (ref.kind === "asset") return resolveSourceLabel(ref.key, labels);
  return systemAccountName(ref) ?? ref.key;
}
