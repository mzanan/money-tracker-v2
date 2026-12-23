import type { AccountRef } from "./accounts";
import { LEDGER_ENTRY_ROLES } from "./constants";
import type { LedgerEntryRole } from "./constants";

export interface PostingLine {
  account: AccountRef;
  amount: number;
  role: LedgerEntryRole;
  occurredOn: string;
  legacyTxId: string | null;
}

export interface ExternalRef {
  origin: string;
  externalId: string;
  side?: "sent" | "received";
}

export interface LedgerDraft {
  occurredOn: string;
  occurredAt: string;
  note: string | null;
  comment: string | null;
  tags: string[];
  recurringId: string | null;
  isFixed: boolean | null;
  budgetMonth: string | null;
  transitDestination?: string | null;
  lines: PostingLine[];
  externalRefs: ExternalRef[];
}

export function occurredAtOrNow(occurredAt?: string): string {
  return occurredAt ?? new Date().toISOString();
}

export function emptyDraft(
  occurredOn: string,
  occurredAt?: string,
): Omit<LedgerDraft, "lines"> {
  return {
    occurredOn,
    occurredAt: occurredAtOrNow(occurredAt),
    note: null,
    comment: null,
    tags: [],
    recurringId: null,
    isFixed: null,
    budgetMonth: null,
    externalRefs: [],
  };
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

export function validDay(day: string) {
  return (
    ISO_DAY.test(day) &&
    Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day
  );
}

export function postingError(draft: LedgerDraft): string | null {
  if (draft.lines.length < 2) return "A movement needs at least two entries";
  if (!validDay(draft.occurredOn)) return "Invalid date";
  for (const line of draft.lines) {
    if (!Number.isSafeInteger(line.amount) || line.amount === 0) {
      return "Entry amounts must be non-zero whole minor units";
    }
    if (!LEDGER_ENTRY_ROLES.includes(line.role)) return "Invalid entry role";
    if (!validDay(line.occurredOn)) return "Invalid entry date";
  }
  const unbalanced = unbalancedCurrencies(draft.lines);
  if (unbalanced.length > 0) {
    return `Entries do not balance in ${unbalanced.join(", ")}`;
  }
  return null;
}

export function unbalancedCurrencies(
  lines: ReadonlyArray<PostingLine>,
): string[] {
  const sums = new Map<string, bigint>();
  for (const line of lines) {
    const currency = line.account.currency;
    sums.set(currency, (sums.get(currency) ?? BigInt(0)) + BigInt(line.amount));
  }
  return [...sums]
    .filter(([, sum]) => sum !== BigInt(0))
    .map(([currency]) => currency);
}
