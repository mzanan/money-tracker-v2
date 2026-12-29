# 05. Monthly savings by currency

Call `api.ledger.monthlySavings` with `{ month: "2026-12", currency: "USD" }` from either client. Convex resolves the signed-in user and calculates the result in one read. Clients supply neither entries nor prices. The query writes nothing.

## Result

The response echoes the month and reporting currency. Each `byCurrency` row holds a currency and a signed amount in its own minor units. The optional value of `total` is in reporting currency minor units. All amounts are signed 64-bit integers.

| Status        | Meaning                                                                                                                   |
| ------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `empty`       | No eligible entries. The breakdown is empty and the total is null.                                                        |
| `exact`       | Recorded amounts cover every payment and receipt. A zero total remains zero.                                              |
| `estimated`   | At least one amount required a market quote. Every conversion succeeded.                                                  |
| `missingRate` | The total is null. Keep the original breakdown. Each unresolved currency and payment date appears once in `missingRates`. |

## Cash flows

`model/ledgerRead.ts` uses monthly account counts to plan reads. It computes all amounts from the user's dated entries. Up to 16,000 entries it reads the month by day. Larger months use the account and day index for active accounts only, skipping currency bridge entries and retaining both recorded sides and every fee. Above 1,024 active accounts it reads the user's account list in one range. These thresholds reserve room for account and rate lookups within a single Convex query. The query fails if it exceeds the database limits. It never reports a truncated month.

`shared/src/ledger/monthlySavings.ts` groups those entries by transaction. A receipt increases savings and a payment reduces it on the date cash moves, even when the budget month differs. A purchase refund is a separate receipt. The debit for a debt payment already includes principal, interest and fees, including previously booked charges. For example, receiving USD 380 and repaying USD 100 of principal leaves USD 280.

Opening balances and movements between owned assets have no effect. This includes a currency exchange, a withdrawal, a pending transfer and the return of a deposit. Count explicit bank fees on their own dates and the withheld part of a deposit when posted as an expense.

## Valuation

Use the cash account currency for the breakdown. For a EUR 20 purchase charged as USD 22 the USD result uses the actual debit and the EUR result uses the recorded EUR amount. A separate fee has its own currency. For any other currency, convert the cash amount at the latest quote on or before the entry date. Round each estimate to the nearest target minor unit, with ties away from zero.

`fxQuotes` holds shared market quotes. Store the two currency codes in ascending order as `base` and `quote`. One row per pair and ISO day equates positive `baseMinor` and `quoteMinor` amounts. For example, 100 EUR cents equal 125 USD cents. Read either direction using integer arithmetic. A duplicate latest date or an invalid quote leaves the conversion unresolved. User functions have read-only access. The [daily job for goals](05-savings-goals.md) supplies USD pairs. Stage 08 retains the provider review. An empty quote table still allows totals from recorded amounts.

## Verification

Run `pnpm exec turbo run lint typecheck test --force --filter=@money-tracker/backend --filter=@money-tracker/shared`. Exercise edits and deletions, overlapping users, cross-month transfers, debt retries, recorded zero, missing rates, precision and overflow. Use synthetic Convex tests for 4,000 exchanges with two fees each and 4,160 inactive account currencies, plus 2,048 expenses across 32 accounts and 65 currencies.
