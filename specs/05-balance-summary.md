# 05. Recorded balances by currency

This first block of ITS-11 covers a single read for the signed-in user. It depends on [the ledger](03-ledger-core.md), [account holds](04-account-details.md) and the debt accounts from ITS-31.

## Contract

Web and mobile can call `client.query(api.ledger.balanceSummary, {})`. The backend resolves the owner and reads all posted months in one snapshot using the same totals as `ledger.balances` and `debts.balances`. The query takes no user ID, date or rate. It writes nothing.

Each row reports one original `currency` and four signed 64-bit amounts in minor units.

| Field       | Meaning                                                                                      |
| ----------- | -------------------------------------------------------------------------------------------- |
| `available` | Asset balances on accounts without a hold                                                    |
| `held`      | Balances on deposit and loan receivable accounts, including archived accounts                |
| `debt`      | Outstanding amounts owed, including previously booked charges, expressed as positive amounts |
| `netWorth`  | Available plus held minus debt, matching `debts.balances`                                    |

`debtCount` counts recorded liability accounts in that currency, including paid ones. A sum of zero with no such accounts says nothing about unreported debts. There is no onboarding answer in this model. An unused currency has no row. A recorded balance of zero remains visible. An unreadable liability or unknown asset owner fails the read. Each liability must have a zero or negative ledger balance before aggregation. This prevents a payment with a missing opening month from offsetting another debt.

`model/debts.ts` reads monthly asset and liability totals and all visible account IDs. The existing reconciler checks monthly totals against entries. The summary skips individual payments and charge entries. In `packages/shared/src/ledger/balanceSummary.ts`, an account hold changes the split without changing net worth. A principal repayment reduces cash and debt together. Only newly incurred charges reduce net worth on payment.

## Verification

Run `pnpm exec turbo run lint typecheck test --force --filter=@money-tracker/backend --filter=@money-tracker/shared`. Check two users with overlapping names and currencies, archived holds, a partial payment, reversal, zero, a currency with debt alone and an empty ledger. USD 100 available, 30 held and 40 owed must give USD 90 net worth independently of other currencies.

This block makes no cross-currency valuation, forecast or claim about unrecorded data. Other screen queries, savings, goals, imports and client changes remain outside its scope.
