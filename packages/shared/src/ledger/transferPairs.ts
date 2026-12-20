import { fromMinor } from "./amounts";
import { transferLines } from "./builders";
import type { FxRates } from "./constants";
import { storageScale } from "./currencies";
import { relativeUsdDiff, toUsdPair } from "./currencyMath";
import { priorFeeLines } from "./edits";
import type { LedgerDraft } from "./posting";

const WINDOW_DAYS = 2;
const FX_TOLERANCE = 0.05;

export function transferWindow(day: string, kind: "income" | "expense") {
  const other = new Date(day);
  other.setUTCDate(
    other.getUTCDate() + (kind === "expense" ? WINDOW_DAYS : -WINDOW_DAYS),
  );
  const bound =
    other.getUTCFullYear() < 0
      ? "0000-01-01"
      : other.getUTCFullYear() > 9999
        ? "9999-12-31"
        : other.toISOString().slice(0, 10);
  return kind === "expense"
    ? { start: day, end: bound }
    : { start: bound, end: day };
}

export function importedFlow(draft: LedgerDraft) {
  if (
    !draft.externalRefs.length ||
    draft.budgetMonth ||
    draft.recurringId ||
    draft.transitDestination
  )
    return null;
  const principal = draft.lines.filter((l) => l.role !== "fee");
  if (
    principal.length !== 2 ||
    principal.some(
      (l) => l.role !== "amount" || l.occurredOn !== draft.occurredOn,
    )
  )
    return null;
  const asset = principal.find((l) => l.account.kind === "asset");
  if (!asset) return null;
  const kind = asset.amount < 0 ? ("expense" as const) : ("income" as const);
  const category = principal.find((l) => l.account.kind === kind);
  if (
    !category ||
    category.amount !== -asset.amount ||
    category.account.currency !== asset.account.currency
  )
    return null;
  return {
    source: asset.account.key,
    occurredOn: asset.occurredOn,
    kind,
    money: { amount: Math.abs(asset.amount), currency: asset.account.currency },
  };
}

type Flow = NonNullable<ReturnType<typeof importedFlow>>;
function inMajorUnits({ money }: Flow) {
  return {
    currency: money.currency,
    amount: fromMinor(money.amount, storageScale(money.currency)),
  };
}

export function matchesTransfer(
  sent: Flow,
  received: Flow,
  rates: FxRates | null,
) {
  if (
    sent.kind !== "expense" ||
    received.kind !== "income" ||
    sent.source === received.source
  )
    return false;
  const { start, end } = transferWindow(sent.occurredOn, sent.kind);
  if (received.occurredOn < start || received.occurredOn > end) return false;
  if (sent.money.currency === received.money.currency)
    return sent.money.amount === received.money.amount;
  const amounts = toUsdPair(inMajorUnits(sent), inMajorUnits(received), rates);
  if (
    !amounts ||
    ![amounts.usdA, amounts.usdB].every((n) => Number.isFinite(n) && n > 0)
  )
    return false;
  const diff = relativeUsdDiff(amounts.usdA, amounts.usdB);
  return diff !== null && diff <= FX_TOLERANCE;
}

export function pairedTransfer(
  out: LedgerDraft,
  incoming: LedgerDraft,
  rates: FxRates | null,
): LedgerDraft {
  const sent = importedFlow(out),
    received = importedFlow(incoming);
  if (!sent || !received || !matchesTransfer(sent, received, rates))
    throw new Error("Incompatible transfer");
  return {
    ...out,
    note: out.note ?? incoming.note,
    comment: out.comment ?? incoming.comment,
    tags: [...new Set([...out.tags, ...incoming.tags])],
    isFixed: out.isFixed ?? incoming.isFixed,
    lines: [
      ...transferLines({ sent, received, scaleOf: () => 0 }),
      ...priorFeeLines(out),
      ...priorFeeLines(incoming),
    ],
    externalRefs: [
      ...out.externalRefs.map((ref) => ({ ...ref, side: "sent" as const })),
      ...incoming.externalRefs.map((ref) => ({
        ...ref,
        side: "received" as const,
      })),
    ],
  };
}
