# 05. Current balances

Home, account cards and Dashboard can read `ledger.currentBalances({ today, currency })` for the signed-in user. The client supplies the local ISO day and display currency, refreshing the day at local midnight. The backend reads one snapshot and writes nothing. The day limits postings and exchange rates. Account names, archive flags and holds reflect the current settings.

## What each amount includes

- `accounts` includes every account with its identity, settings, original balances and total. A declared currency without postings has no balance row.
- `available` sums accounts without a hold, using the [recorded balance](05-balance-summary.md) definition. Money in a jar remains in its account. The [month-end projection](05-month-end-projection.md) subtracts reservations when calculating spendable cash.
- `held` counts deposits and loans receivable separately, including archived accounts.
- `debt` includes outstanding principal and booked charges for debts opened by today. `debtCount` includes fully paid debts. A missing or invalid balance on an opened debt fails the read.
- `netWorth` adds both asset groups and subtracts debt in each original currency before conversion.

The query reads monthly totals through the current month by asset and opened liability. Within that month it starts with future entries and checks whether the entries through today run out sooner. If they do, it adds those posted amounts directly. Otherwise it subtracts the future entries from the monthly total. Counts distinguish a future-only month from a recorded zero. Changing the budget month leaves cash unchanged. A transfer reduces the source on its debit day and increases the destination on its receipt day.

The backend reserves index ranges for quotes. When individual account lookups would exhaust the remaining ranges, it groups the history or the current month by owner and keeps only relevant accounts in the result. The comparison uses roughly half the remaining document budget, split between the two sides and across active accounts. If both sides still have entries, only the future scan continues. All reads share one snapshot. The transaction still needs to fit the document and byte limits. The query never truncates balances to fit.

## Conversion and gaps

Each account and each group returns `byCurrency`, `status`, `total`, `quoteDates` and `missingRates`. Amounts use integer minor units. Group totals convert once per original currency, so adding rounded account equivalents can differ. A recorded zero needs no quote. An empty group returns `empty` and a null total. The numbers cover recorded balances only.

The [goal valuation rules](05-savings-goals.md#market-estimates) apply to nonzero amounts. A previous quote returns `stale` with its date. A missing quote leaves the original amounts visible with `missingRate` and a null total for the affected group. An amount outside signed 64-bit storage returns `outOfRange` and a null total.

With USD 100 and VND 250,000 at VND 25,000 per USD, today's total is USD 110. A posted receipt of USD 40 tomorrow within the month raises the projected close to USD 150. A further USD 50 posted next month appears only in the all-month read until its date arrives.

## Verification

Run `pnpm --filter @money-tracker/backend test currentBalances.test.ts functionIsolation.test.ts`. The tests constrain document reads for long histories and opposite posting patterns on two accounts. They also compare grouped reads with indexed reads under a tight range limit. Run `pnpm exec turbo run lint typecheck test --force --filter=@money-tracker/backend --filter=@money-tracker/shared` to check existing flows.
