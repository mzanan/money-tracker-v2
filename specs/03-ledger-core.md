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

1. Port the pure ledger library and its tests from the legacy repo unchanged in behaviour: same draft shape, same builders, same `postingError`. It keeps using `number` for amounts (safe integers in minor units). It imports nothing from Convex, React or Next. Replace `@/lib/db/schema` imports with constants in `packages/shared/src/ledger/constants.ts`. Every ported test passes.

Backend (`packages/backend/convex`):

2. `schema.ts`:
   - `ledgerAccounts`: `userId`, `kind` (asset, expense, income, bridge, pending, transit, equity), `key`, `institution` optional, `name`, `currency`, `purpose` optional, `expectedOn` optional, `createdAt`. Indexes `by_user`, `by_user_identity` (`userId`, `kind`, `key`, `currency`).
   - `ledgerTransactions`: `userId`, `occurredOn` (ISO day), `occurredAt`, `note`, `comment`, `tags`, `recurringId` optional, `isFixed` optional, `budgetMonth` optional, `transitDestination` optional, `createdAt`, `legacyId` optional. Indexes `by_user_day` (`userId`, `occurredOn`), `by_user_legacy`.
   - `ledgerEntries`: `userId`, `transactionId`, `accountId`, `currency`, `role` (amount, fee, spread, withdrawal), `amount` as `v.int64()`, `occurredOn`. Indexes `by_transaction`, `by_user_account_day` (`userId`, `accountId`, `occurredOn`).
   - `ledgerExternalIds`: `userId`, `origin`, `externalId`, `transactionId`. Indexes `by_user_origin_external` (`userId`, `origin`, `externalId`), `by_transaction`.
   - `ledgerRevisions`: `userId`, `transactionId`, `snapshot`, `createdAt`. Index `by_transaction`.
   - `accountMonthTotals`: `userId`, `accountId`, `currency`, `month` (`YYYY-MM`), `sum` as `v.int64()`, `count`. Index `by_user_account_month` (`userId`, `accountId`, `month`), `by_user_month` (`userId`, `month`).
   - `reconcileMarks`: `userId`, `month`, `markedAt`. Index `by_user_month`, `by_marked`.
   - `reconcileFindings`: `userId`, `month` optional, `check`, `detail`, `foundAt`, `resolvedAt` optional. Index `by_user`.
   - `cryptoAssets`: `code`, `name`, `scale` (0 to 8). No owner; system builders only.
   - Amounts cross the Convex boundary as `bigint` and are converted to and from `number` in one module, `model/amounts.ts`, which throws when a value is outside the safe integer range.
3. `model/ledgerWrite.ts`, the only code that inserts, patches or deletes ledger rows. Three functions taking the user and a `LedgerDraft` from the shared library: `postTransaction`, `replaceTransaction`, `deleteTransaction`. In one mutation each one:
   - runs `postingError` (at least two entries, valid days, non-zero whole amounts, valid roles, zero sum per currency);
   - resolves every account ref to an account owned by the user whose currency equals the entry currency, creating system accounts (bridge, uncategorized, transit) on demand exactly as the legacy `scope.ts` does; a ref to another user's account or a currency mismatch throws;
   - rejects a duplicate `(origin, externalId)` for the user with an index lookup, and returns the existing transaction id so callers can be idempotent;
   - on replace and delete, writes a `ledgerRevisions` snapshot of the previous state first;
   - updates `accountMonthTotals` by the delta of each entry (decrement the old month and account, increment the new);
   - upserts a `reconcileMarks` row for the user and each month touched.
4. ESLint rule: `ctx.db.insert`, `patch`, `replace` and `delete` on the ledger tables and on `accountMonthTotals` are allowed only in `model/ledgerWrite.ts` and `model/reconcile.ts` (a `no-restricted-syntax` selector on the table name literal; if a selector cannot express it, enforce it with a test that greps the `convex/` sources and fails on any other writer).
5. `ledger.ts`: public `userMutation`s `post`, `replace`, `remove` that validate their arguments with Convex validators and call the model. Public `userQuery`s: `balances` (all asset accounts, from `accountMonthTotals` only) and `month` (movements of one month through `by_user_day`, plus that month's totals). No query reads the whole ledger.
6. `model/reconcile.ts` and `crons.ts`:
   - Incremental run every hour: take up to 50 `reconcileMarks` ordered by `markedAt`, and for each user and month check that (a) every transaction of the month sums to zero per currency, (b) every entry references an existing transaction and an account of the same user and currency, (c) `accountMonthTotals` for that month equals the sum and count of the entries. A mismatch writes a `reconcileFindings` row and, for (c) only, repairs the total from the entries. The mark is deleted when its month is clean.
   - Full sweep weekly: every user, month by month, paginated with `ctx.scheduler.runAfter` so no single mutation crosses the limits above.
   - The reconciler never edits transactions or entries. It reports.
7. Isolation cases for every public function in `ledger.ts` (the suite from spec 02 fails without them).
8. Tests in `ledgerWrite.test.ts` and `reconcile.test.ts` (convex-test), on realistic and edge data, not only one happy row:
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
