import { MANUAL_SOURCE } from "./sources";
import { EXTERNAL_ID_PREFIX } from "./externalIds";
import { flowLines } from "./builders";
import type { LedgerDraft } from "./posting";
import { hasStorageScale, type ScaleOf } from "./scale";
import type { RecurringPayment } from "./constants";

export function reminderExpenseDraft(
  reminder: RecurringPayment,
  day: string,
  scaleOf: ScaleOf,
): LedgerDraft | null {
  if (reminder.amount == null || !reminder.currency) return null;
  if (!hasStorageScale(reminder.currency, scaleOf)) return null;
  return {
    occurredOn: day,
    occurredAt: new Date().toISOString(),
    note: reminder.label.trim() || null,
    comment: null,
    tags: [],
    recurringId: reminder.id,
    isFixed: null,
    budgetMonth: null,
    lines: flowLines({
      kind: "expense",
      source: MANUAL_SOURCE,
      money: { amount: reminder.amount, currency: reminder.currency },
      occurredOn: day,
      scaleOf,
    }),
    externalRefs: [
      {
        origin: MANUAL_SOURCE,
        externalId: `${EXTERNAL_ID_PREFIX.reminder}${reminder.id}:${day}`,
      },
    ],
  };
}
