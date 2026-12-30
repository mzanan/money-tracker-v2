# 05. Month-end projection

`ledger.monthEndProjection({ today, currency })` estimates the owner's spendable cash on the last day of the month containing the local ISO day `today`. Clients refresh that day at local midnight. The backend calculates the result on each read using current reservations and the current calendar. The response includes `today`, the inclusive cutoff `through`, the display currency and `basis: "scheduled"`. Ordinary spending outside the calendar still needs a product decision.

With USD 300 recorded and USD 100 in a [jar](05-savings-goals.md), USD 200 is free. A scheduled receipt of USD 50 raises the estimate to USD 250. A scheduled payment of USD 50 leaves USD 150. Confirming the same amount in the same month replaces the scheduled amount with the recorded one.

## Calendar

- A reminder can declare `direction` as `income` or `expense`. Older records can omit it. Editing without a direction preserves a previous choice. The list exposes `dueDirection` and `dueMoney` for the current installment.
- A new or linked movement must match the declared direction. The payment stores that choice. Editing a linked movement checks the original installment, even if the series has since changed. Reopening a payment restores its own details.
- Read only the owner's active reminders due through month end, including overdue items. Closed reminders remain in the calendar without consuming projection reads.
- Count installments from today through month end, including weekly repeats up to the installment limit. Reopened payments count once. A stopped series only contributes explicitly reopened installments. Marking an installment paid without a movement closes it without changing the ledger.
- An overdue installment needs resolution before projecting the rest of that series. An outstanding debt with a due date through month end has no known installment size. Report the gap and leave the principal out of scheduled spending.

## Calculation and missing information

1. Sum asset totals by payment month through the cutoff, including future entries already posted within the month. Exclude held accounts. Subtract reservations once in their source account and currency, even when the jar target cannot be priced.
2. Return `byCurrency` with `posted`, `reserved`, pending `income` and `expense`, and `remaining` in minor units. A schedule in a currency without recorded assets has `posted: null`. Its signed change contributes to the estimate when other recorded funds exist. A recorded zero and a negative result are both valid.
3. With no balance or schedule return `empty`. Return `incomplete` with `gaps` if the schedule lacks a starting balance, a reminder is overdue, unclassified, unpriced or tied to a hold, a debt installment is unknown, or a reservation lacks coverage. Keep known components visible and withhold remaining amounts and the total.
4. Convert each nonzero net amount into the display currency with the [goal valuation rules](05-savings-goals.md#market-estimates) as of today. Use `exact` for a result without conversions, `estimated` for current quotes and `stale` for earlier quotes. Include quote dates. A missing rate leaves native amounts visible with `missingRate` and a null total. Use `outOfRange` for a result outside signed 64-bit storage.
