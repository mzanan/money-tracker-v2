# 04. Account details, preferences, reminders and stays

## Goal and inputs

Build the user-owned models required by screen queries and the later legacy import. Read the fixed decisions in README.md and the ledger contracts in 03-ledger-core.md. Use the legacy account, reminder, settings and location actions as behavior references only. Work on feat/account-archive.

## Contracts

All public functions use the authenticated builders in packages/backend/convex/functions.ts. The server derives the owner and checks linked records. Mutable state carries a version. An editor submits the version it read and reloads after a conflict. Clients share the Convex API and pure TypeScript in packages/shared/src.

### Accounts

Use ledger.ts, ledgerSchema.ts and model/accounts.ts. The visible account owns the name, optional currency restrictions, archive flag and optional hold. Account IDs survive renames. An omitted hold preserves the current value. Null clears it. Deposits and loans have an optional expected return date. The asset remains in the ledger. Use ledger/sources.ts heldAccountIds with all accounts including archived ones, then ledger/scope.ts to separate available and held balances. A deposit and its refund are transfers. A withheld portion is an expense.

Create, update, archive and restore through the ledger API. Active accounts are the default list. Archiving clears a matching default account atomically and preserves all balances and history.

### Preferences

Use preferences.ts, preferenceFields.ts and model/preferences.ts. Read and save one indexed preferences row per user. Before first save return version zero, USD, device time zone and no default account. Shared preferences.ts validates the selected currencies, base currency and time zone. Only active accounts owned by the user can become the default.

### Reminders and payments

Use reminders.ts, reminderSchema.ts, model/reminders.ts, model/paymentLinks.ts and model/ledgerWrite.ts. List reminders and payment history in pages. Each installment has a scheduled date distinct from its payment date. Shared reminders.ts advances weekly, monthly, yearly or by a custom month interval, preserving the original day after short months.

Confirm once per due date. Mark paid alone, create an income or expense, or link an existing movement. The ledger writer and payment history change in one mutation. Reject stale versions, foreign records and duplicate links. Editing a reminder preserves past payments. Show dueMoney for the current installment and money for the future schedule. Send deviceTimezone with edits. The saved time zone takes priority, then the device zone, then UTC. An increase applies after the local edit date, including when several installments are overdue. Corrections to the movement update its linked payment. Schedule changes are locked while the reminder is inactive or installments are reopened.

Only reminders without history can be deleted. Stopping preserves payments. Deleting a linked movement requires an explicit choice to keep the installment paid or reopen it. Reopened installments resume in date order without repeating later paid installments.

### Stays

Use stays.ts and model/stays.ts for the current stay, confirmation and month lookup. Store city, country code and local dates. A repeated confirmation in the same city on the same day is idempotent. Two cities on one day make it a travel day. Shared stays.ts resolves spending dates against the most recent stay, including the one preceding the month. Dates before the first stay have no assigned city.

## Boundaries and decisions

Keep legacy, production data and migration out of this branch. Screen queries belong to 05, legacy mapping to 06 and web interactions to 10. The web client must ask before deleting linked movements and confirm city changes. GPS runs on open with permission. Do not store coordinates. Decide how to resolve coordinates to a city before connecting a provider. Keep AI settings for 11.

## Acceptance and verification

Run pnpm exec turbo run lint typecheck test build --force. Check the following with convex-test and the isolation fixtures.

- Two users with identical account names cannot read or mutate each other's accounts, preferences, reminders, movements or stays.
- After a USD 300 deposit from USD 1,000, USD 700 remains available. Returning USD 250 and withholding USD 50 leaves USD 950 available and zero held.
- A concurrent save cannot overwrite a newer default or recreate an archived selection.
- A January payment made late keeps the February due date. Concurrent confirmations debit once. Reopening January preserves a paid February. Editing the future amount leaves the original debit intact.
- A month-end city change separates travel spending and carries the destination into the next month. The API rejects coordinate fields.

Verify the full branch before integration. The GPS device flow needs separate web verification in 10.

## Follow-up for 05 (outside the merged scope)

A loan hold identifies money lent out. It remains an asset even when unavailable. Model debts owed separately. Reuse the [ledger cases](03-ledger-core.md) and verify that lending 100 reduces available cash by 100 without reducing net worth. Returning principal releases the hold without creating income.

Define how savings goals reference accounts and currencies, including partial funding and archived accounts. Preserve historical balances. Test that earmarking an existing balance cannot inflate net worth and that an unanswered debt question stays unknown.
