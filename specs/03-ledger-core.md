# 03 Ledger core

## Goal

The double-entry ledger on Convex: its tables, the single function that writes to it, the totals every screen reads, and the reconciler that checks the books. After this spec a movement can be posted, edited and deleted from a test, with every invariant enforced, and balances can be read without scanning the ledger.

Postgres enforced part of this with constraints and foreign keys. Convex only validates field types, so every rule below lives in one model function and is re-checked by the reconciler.

## Read first

- `specs/README.md`, `specs/02-auth-isolation.md` (builders).
- Legacy repo, the source to port:
  - `src/lib/ledger/` (all files and tests, about 2,700 lines): `posting.ts` (draft shape, `postingError`, zero-sum per currency), `builders.ts` (flows, cross-currency flows with bridge accounts, transfers), `accounts.ts` (account refs and kinds), `amounts.ts`, `scale.ts`, `edits.ts`, `withdrawals.ts`, `valuation.ts`, `movements.ts`.
  - `src/lib/db/schema.ts`: `ledger_accounts`, `ledger_transactions`, `ledger_entries`, `ledger_revisions`, `ledger_external_ids`, `crypto_assets`, and every `check`, `unique` and composite `foreignKey` on them. Each one is an invariant this spec must enforce in code.
  - `src/lib/data/ledgerMovements.ts` and `src/lib/db/scope.ts`: how writes are done today.
  - `scripts/reconcile-user.ts`: the checks the reconciler must reproduce.
- Vault `context.md` Decisions on the ledger: 2026-10-08 18:04 (double entry, bridge accounts per currency), 2026-10-09 11:12 (single accounts table with `kind`), 2026-10-12 16:24 (scale rule), 2026-10-12 21:36 (in-transit accounts), 2026-11-08 14:10 (deposit and loan purpose), 2026-12-16 17:48 (every movement valued at its own operation's rate).
- Convex limits (`https://docs.convex.dev/production/state/limits`): a mutation reads at most 16 MiB and 32,000 documents, writes at most 16,000 documents, and has 1 second of user code.

## Build

Shared (`packages/shared/src/ledger/`):

1. Port the pure ledger library and its tests from the legacy repo, preserving the financial rules and adapting account identity and reading to v2: same draft shape, same builders, same `postingError`. It keeps using `number` for amounts (safe integers in minor units). It imports nothing from Convex, React or Next. Replace `@/lib/db/schema` imports with constants in `packages/shared/src/ledger/constants.ts`. Every ported test passes.

Backend (`packages/backend/convex`):

2. `schema.ts`:
   - `accounts`: visible account with stable ID, owner, editable name, allowed currencies, `version` and creation time. An empty list allows every supported currency. No count limit. Index by owner.
   - `ledgerAccounts`: `userId`, `kind` (asset, expense, income, bridge, pending, transit, equity), `key`, `institution` optional, `name`, `currency`, `purpose` optional, `expectedOn` optional, `createdAt`. Indexes `by_user`, `by_user_identity` (`userId`, `kind`, `key`, `currency`).
   - `ledgerTransactions`: `userId`, `version`, `occurredOn` (ISO day), `occurredAt`, `note`, `comment`, `tags`, `recurringId` optional, `isFixed` optional, `budgetMonth` optional, `transitDestination` optional, `createdAt`, `legacyId` optional. Indexes `by_user_day` (`userId`, `occurredOn`), `by_user_legacy`.
   - `ledgerEntries`: `userId`, `transactionId`, `accountId`, `currency`, `role` (amount, fee, spread, withdrawal), `amount` as `v.int64()`, `occurredOn`. Nullable `movementMonth` marks one entry per transaction per month. Indexes include `by_user_movement_month`, `by_transaction`, `by_user_account_day` (`userId`, `accountId`, `occurredOn`).
   - `ledgerExternalIds`: `userId`, `origin`, `externalId`, `transactionId`, optional `side` (sent or received) on paired imports. Indexes `by_user_origin_external` (`userId`, `origin`, `externalId`), `by_transaction`.
   - `ledgerSubmissions`: one receipt per successful manual submission. Index `by_user_submission` on `userId` and `submissionId`. Store the original `transactionId` and a SHA-256 fingerprint of the submitted operation encoded with `convexToJson` before server defaults. Keep the receipt through edits and deletion. Manual submissions stay separate from import references.
   - `ledgerRevisions`: `userId`, `transactionId`, `snapshot`, `createdAt`. Index `by_transaction`.
   - `accountMonthTotals`: `userId`, `accountId`, `currency`, `month` (`YYYY-MM`), `sum` as `v.int64()`, `count`. Index `by_user_account_month` (`userId`, `accountId`, `month`), `by_user_month` (`userId`, `month`).
   - `reconcileMarks`: `userId`, `month`, `markedAt`. Index `by_user_month`, `by_marked`.
   - `reconcileFindings`: `userId`, `month` optional, `check`, `detail`, `foundAt`, `resolvedAt` optional. Index `by_user`.
   - `cryptoAssets`: `code`, `name`, `scale` (0 to 8). Only a system mutation can register a supported crypto asset, on first use, using the shared catalog. Reject a stored precision mismatch and never overwrite an existing scale.
   - Amounts cross the Convex boundary as `bigint`. Web, mobile and the backend use `shared/ledger/amounts.minor` to read individual entries. `model/amounts.ts` checks writes. Both reject unsafe integers.
3. `model/ledgerWrite.ts` owns the transaction write path. `postSubmission`, `postTransaction`, `replaceTransaction`, `settleTransfer`, `updateDetails`, `mergeTransactions` and `deleteTransaction` apply the relevant checks and updates in one mutation:
   - looks up the authenticated user's submission ID before building a manual posting. Writes the receipt and ledger atomically. A failed write leaves the ID available for retry.
   - runs `postingError` (at least two entries, valid days, non-zero whole amounts, valid roles, zero sum per currency);
   - verifies ownership of each visible account. Apply explicit currency restrictions to new and replaced entries. Use the visible account ID as the asset key. Find or create the asset by owner, kind, key and currency in the same mutation. Reuse it across retries and concurrent writes. Create system accounts on demand.
   - rejects a duplicate `(origin, externalId)` for the user with an index lookup, and returns the existing transaction id so callers can be idempotent;
   - archives the original state before replacing or deleting a transaction, including both originals when merging a pair,
   - updates `accountMonthTotals` by the delta of each entry (decrement the old month and account, increment the new);
   - upserts a `reconcileMarks` row for the user and each month touched.
4. ESLint rule: `ctx.db.insert`, `patch`, `replace` and `delete` on the ledger tables and on `accountMonthTotals` are allowed only in `model/ledgerWrite.ts` and `model/reconcile.ts` (a `no-restricted-syntax` selector on the table name literal; if a selector cannot express it, enforce it with a test that greps the `convex/` sources and fails on any other writer).
5. `ledger.ts` exposes user-scoped functions:
   - `createAccount`, `updateAccount` and `accounts` manage visible accounts. Test renaming, a fourth currency, concurrent first use, and readable history after restricting currencies.
   - `post` and `replace` accept an expense, income, opening balance, transfer or withdrawal with positive integer minor units. Convex builds the draft with shared functions. Edits preserve external references. Clients cannot supply entries.
   - `post({ submissionId, operation })` requires a case-sensitive ID of 1 to 128 ASCII letters, digits, underscores or hyphens. Repeating a successful request returns its original transaction ID without writing. Changed input under the same ID raises `SUBMISSION_CONFLICT`. An exact retry after deletion raises `SUBMISSION_REMOVED`. Neither error changes the ledger.
   - Spec 10 client contract for web and future mobile clients. Generate a fresh UUID per new submission before sending. Keep the ID and original data together in memory. Disable Save for that submission and show “Guardando…” while pending. Retry with the same ID and data, even if confirmation was lost. Never auto-resubmit a conflict or a removed movement under a new ID. Identical purchases started separately get distinct IDs. Reuse the typed backend API.
   - For text and tag edits use `replace` with `operation.kind = "details"`. Patch only supplied note, comment or tags after archiving the current version. Leave entries, fees, references and totals untouched. A full monetary replacement must account for existing fees. Use `fee: null` or `destinationFee: 0` for explicit removal.
   - Match original charges by account and date. If a same-account charge could belong to either side, require both fee fields. Reject a monetary replacement that cannot represent all charges, including an imported destination fee outside the received currency. Details edits remain available. A withdrawal difference can carry forward an omitted fee only if the account, currency and fee amount are unchanged.
   - Completed transfers take net `received` and a separate `destinationFee` in minor units of the received currency. Build the gross credit once, then debit its fee. For same-currency withdrawals a positive difference between the total charged and the cash received is the bank fee. Reject a short charge or a second fee on that difference. Identify cash by the positive withdrawal entry and its actual account ID.
   - Withdrawals require a separate cash account even across currencies. Same-account currency exchanges use `transfer`. Before removing cash, read its account and date with `cashWithdrawalLine`. Pass that date as `receivedOn` to `withCashLeg` when restoring it. Keep the debit and bank fee on the original bank date.
   - Account and movement reads always return a `version`. New rows start at 1. Read a missing version as 1 for existing rows. Both sides of a transfer share the transaction version. Combine them only when the ID and version match and both sides are present.
   - `replace`, `remove`, `creditTransfer` and `updateAccount` require the ID and `expectedVersion`. Compare after ownership checks and increment on every successful update. A mismatch returns `STALE_VERSION` without changing balances, entries or history. Clients must retain the version read when opening the form and reload the record on conflict before accepting another edit. Never retry a stale payload with a newer version automatically.
   - `balances` returns asset balances by visible account ID and currency from assets and monthly totals. `month` pages eight transactions via `by_user_movement_month`. It loads both sides by transaction ID before projecting the requested month. A cross-month leg carries the original ID, endpoints, direction, type and its own date. Read `monthTotals` separately. Pass monthly records with nested entries and references to `shared/ledger/movements.buildMovements`. Preserve each leg’s version and keep fees separate from the principal in both currencies.
   - An explicit `receivedOn: null` with no received amount posts a transfer in transit. The destination must belong to the user. Use `creditTransfer` to confirm receipt with the actual date, net amount and optional destination fee. The credit replaces the transit line under the same ID. A completed transfer with an amount and no date defaults to same-day receipt.
   - On confirmation, `shared/ledger/builders.transferCredit` separates the existing debit and fees from new entries. Keep the originals even if the source now excludes their currency. Verify ownership on both sides and apply the destination's current currency restrictions to the receipt and its fee. A rejected confirmation leaves the transfer pending at the same version.
   - `transferSuggestions` compares simple imported expenses and income on different accounts. Use `shared/ledger/transferPairs` for the two-day window and amount comparison. Same-currency principal amounts must match exactly. For different currencies use supplied reference rates with up to 5% relative difference. Missing rates produce no FX suggestion. Reference rates only screen candidates. They never set a posted amount.
   - `confirmTransfer` requires explicit selection of both current entry IDs and the corresponding `sentVersion` and `receivedVersion`. Recheck ownership and compatibility, archive both originals and combine them atomically under the debit transaction ID. Increment its version. Any edit invalidates the selection, even when entry IDs stay unchanged. Preserve fees and record the side of each import reference so separation restores the correct provider IDs. Synced timestamps stay locked based on the import reference. The import pipeline and confirmation UI belong to specs 09 and 10.
6. `model/reconcile.ts` and `crons.ts`:
   - Incremental run every hour: take up to 50 `reconcileMarks` ordered by `markedAt`, and for each user and month check that (a) every transaction of the month sums to zero per currency, (b) every entry references an existing transaction and an account of the same user and currency, (c) `accountMonthTotals` for that month equals the sum and count of the entries. A mismatch writes a `reconcileFindings` row and, for (c) only, repairs the total from the entries. The mark is deleted when its month is clean.
   - Full sweep weekly: every user, month by month, paginated with `ctx.scheduler.runAfter` so no single mutation crosses the limits above.
   - Both runs include linked accounts and transactions in their read budget. If a page of entries cannot finish, resume at the first unchecked entry with the same monthly sums. Discard that progress if the month changed.
   - Report any missing, duplicate or incorrect `movementMonth` marker. Each month represented in a transaction needs exactly one marker on its earliest entry date. The reconciler never edits transactions or entries.
7. Isolation cases for every public function in `ledger.ts` (the suite from spec 02 fails without them).
8. Tests in `submissions.test.ts`, `ledgerIdentity.test.ts`, `operations.test.ts`, `versioning.test.ts`, `ledgerWrite.test.ts`, `ledgerRead.test.ts`, `transfers.test.ts`, `transferPairs.test.ts` and `reconcile.test.ts` (convex-test) cover realistic and edge data:
   - ten simultaneous submissions and ten retries of one USD 10 expense produce one debit. A new ID for an identical purchase produces a second debit. Test per-user isolation, conflicting payloads, rollback and late retries after edits, transfer credit and deletion.
   - concurrent edits from the same version, stale deletes and account updates, changed pending destinations, mixed monthly versions, and older rows without a stored version,
   - cross-month classification and fee dates, pending transfers, duplicate credit, ambiguous import candidates, stale confirmation, rollback and reimport after linking,
   - an expense, an income, a same-currency transfer, a cross-currency expense with bridge accounts, a withdrawal with a fee;
   - USDT at scale 6, VND at scale 0, an amount at the safe integer limit, an amount beyond it (rejected);
   - an unbalanced draft, a one-entry draft, a zero amount, an invalid day (all rejected, nothing written);
   - an account of another user, a currency mismatch (rejected);
   - the same external id twice (second call writes nothing and returns the first id);
   - replace across months and across accounts (totals move, revision written);
   - delete (totals return to the previous value, revision written);
   - after 500 random valid posts, replaces and deletes, `accountMonthTotals` equals a full recomputation from the entries;
   - a total corrupted on purpose is detected and repaired by the incremental run, and a finding is recorded; an entry made unbalanced on purpose (direct test write) is reported and left untouched.

## Do not touch

- The legacy repo.
- No UI in this spec.
- No per-operation exchange-rate change, no "close against the bank balance" flow: open product questions in `specs/README.md`.
- No import of legacy data (spec 06).
- Do not use the Aggregate component for the totals: its sums over `int64` are not verified.

## Definition of done

- Every ported shared test and every new backend test passes.
- The isolation suite passes with the new public functions covered.
- `balances` and `month` read a bounded number of documents: state in the PR how many documents each reads for a user with 1,200 transactions (measure it in a test with that volume), and show that the number does not grow with total ledger size for `balances` beyond the count of account-month rows.
- The write-path lint or test fails when a second writer is added (prove once, remove).
- Root `pnpm lint && pnpm typecheck && pnpm test && pnpm build` pass.
- One vault line in `tasks.md` Log tagged `[backend]`, and any small decision taken (page sizes, cron times, names) as one line in `context.md` Decisions.

## Verify

```
pnpm --filter @money-tracker/shared test
pnpm --filter @money-tracker/backend test
pnpm lint && pnpm typecheck && pnpm test && pnpm build
```

## Follow-up for 05 (outside the merged scope)

Keep amounts owed to others separate from money lent out. The merged account kinds have no explicit liability kind. Decide the representation before implementing the affected queries. Preserve ownership, balancing per currency, retries and revision checks.

Test borrowing 100 in one currency. Cash and debt both increase by 100, with no income or net worth change. Repaying 20 of principal plus 2 interest leaves 80 owed and reduces cash by 22. Only 2 counts as spending. Moving 10 into savings changes neither income nor total assets. Reversing each operation must restore the prior balances.
