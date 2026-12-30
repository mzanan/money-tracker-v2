# Money Tracker v2: specs

Money Tracker uses Convex for web and React Native. The private v1 beta (ITS-34) takes priority. Finish only authorized work before pausing v2. An assignment alone does not start work or change the state of any chat.

For ITS-31, ITS-32, ITS-33 and ITS-39, consult `specs/coordination.md`. For mobile also read `specs/mobile-accounts.md`. If these files are missing from an older worktree, use the docs branch or the main checkout at `~/Documents/projects/personal/money-tracker-v2/specs/`.

## Who runs a spec and how

- Treat web v1 as the only design reference. Keep Expo work on `feat/expo-foundation`. For ITS-33 and ITS-39, verify one approved flow at a time with fictional data in the actual components. Compare running screens before and after integration, fix deviations, then offer Matias a working example. Record suggestions separately without applying them.
- Before coding, read this index, the assigned spec, the personal code standard and the project decisions and open tasks in the vault.
- Each spec lists its goal, required inputs, file ownership, scope limits, decisions for Matias, acceptance criteria and verification commands.
- Preserve existing changes. Each commit needs explicit authorization. A specific publication request covers the steps to its stated destination. A commit alone grants no push, PR or merge. Use the assigned branch and applicable checks. Write commits in English without coauthors.
- When a spec merges: set its row below to `merged <hash>`, add one line to the vault `tasks.md` Log tagged `[backend]`, `[web]` or `[mobile]`, and delete nothing here until the whole queue is merged.
- A spec that hits a product or scope question, a cost, or anything it cannot undo: stop and ask Matias. Never re-open a fixed decision below.

## Fixed decisions (Matias, 2026-12-17; source: vault `context.md` Decisions)

- Backend: Convex Cloud, free plan, production deployment in Sydney (`aws-ap-southeast-2`). It is the only backend for web and mobile and replaces Neon.
- Auth: Clerk with `ConvexProviderWithClerk`. Google sign-in.
- User isolation lives in code: every function goes through the builders in `packages/backend/convex/functions.ts`, raw builders are banned by ESLint, and a two-user suite covers every public function.
- One repo, pnpm workspace + Turborepo: `apps/web` (Next.js), `apps/mobile` (Expo, ITS-33), `packages/backend` (Convex), `packages/shared` (pure TypeScript, no React, no Convex imports).
- No Redis. No TanStack Query for server data: the Convex client holds server data in memory. Zustand only for UI state. Nothing financial is persisted on the device.
- Ledger: double entry. One model function is the only write path. Amounts are integer minor units stored as `v.int64()`.
- Scheduled jobs (FX rates, Bybit sync) and the AI agent run on Convex.
- Legacy app: `~/Documents/projects/personal/money-tracker` (Next.js + Neon, live at `money.itsmatias.com`). It keeps serving production until the cutover spec. Never edit it from a v2 spec; read it as the source to port from.

## Reference implementation: fit-coach v3

`~/Documents/projects/personal/fit-coach/apps/v3` runs in production on the same stack (Convex in Sydney, Clerk, `@convex-dev/agent`, per-user AI keys). Reuse its patterns instead of inventing new ones; copy the shape, not the fitness domain.

| Need                                                | File in `fit-coach/apps/v3`                                                       |
| --------------------------------------------------- | --------------------------------------------------------------------------------- |
| Function builders that resolve the user             | `convex/functions.ts`, `convex/model/users.ts`, `convex/model/ownership.ts`       |
| ESLint ban on raw builders                          | `eslint.config.mjs` (`no-restricted-imports` block for `convex/**`)               |
| Two-user isolation suite over every public function | `convex/functionIsolation.test.ts`, `convex/isolation.test.ts`, `convex/testing/` |
| Convex test setup                                   | `vitest.convex.config.ts`, `convex/testing/harness.fixture.ts`                    |
| Change history written with every mutation          | `convex/model/history.ts`                                                         |
| Import from Neon with parity checks                 | `scripts/legacyImport/`, `convex/legacyImport.ts`                                 |
| Encrypted per-user API keys                         | `convex/aiKeys.ts`, `convex/aiCredentials.ts`                                     |
| Crons                                               | `convex/crons.ts`                                                                 |
| Workspace files                                     | `../../pnpm-workspace.yaml`, `../../turbo.json`, `package.json` scripts           |

Versions it runs (verified 2026-12-17): `convex` ~1.52.0 (upgraded 2026-12-18), `convex-helpers` ^0.1.138, `@clerk/nextjs` ^7.12.0, `next` 16.5.0, `react` 19.2.4, `ai` 7.1.1, `@convex-dev/agent` 0.7.12-beta.0, pnpm 10.33.0, turbo ^2.11.10, Node 22. Start from these and take the latest patch of each; `next` must be the patched 16.5.x security release.

## Local development

- Web dev port: 3021 (`next dev -p 3021`).
- Convex dev deployment: the personal cloud dev deployment `dev/matias` of project `money-tracker` (Sydney), selected in `packages/backend/.env.local`; it carries `CLERK_JWT_ISSUER_DOMAIN`. The anonymous local deployment (ports 3250 and 3251, since 3210 belongs to fit-coach) was dropped in spec 02: the CLI ignores anonymous mode once `.env.local` selects a cloud deployment, and a second deployment would need its own Clerk issuer. Bring it back only with its own env file when a spec needs throwaway data.
- Secrets: Infisical project `personal`, folder `/money-tracker-v2`, envs `dev` and `prod`. Commit `.infisical.json` only. Server secrets are set on the Convex deployment (`npx convex env set`), Next.js public values in `.env.local`.
- Test data: never import production data into a dev deployment. The e2e suite signs in as the Clerk dev test user `e2e+clerk_test@example.com`, which owns one `users` row on `dev/matias`.

## Data architecture review of specs 01–03

One visible account can hold any number of supported currencies. Each currency has its own internal asset account and balance. A user who adds EUR to Wise keeps the same Wise account and USD history. Currency restrictions apply only when the user explicitly sets them. Past transactions can suggest currencies but never restrict them.

| Spec         | Verified in the implementation                                                                                                | Reuse in later specs                                                                                                                                                                                                               |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 01 Workspace | Web and backend share pure TypeScript through the workspace. Ledger types are independent of PostgreSQL row names.            | Keep storage adapters at the boundary. Extract client hooks when multiple clients need them.                                                                                                                                       |
| 02 Identity  | Clerk identifies the user. Convex checks ownership, including both sides of transfers. Two-user tests cover public functions. | Reuse the user-scoped builders and isolation suite.                                                                                                                                                                                |
| 03 Ledger    | Convex builds entries from operations. The writer creates each asset on first use using the visible account ID and currency.  | Extend account metadata in 04. Group balances by account ID and currency in 05. Use the writer for imports so monthly indexes stay correct. Web and mobile must submit the version read when an edit began and reload on conflict. |

Renaming an account preserves its ID. Restricting future currencies keeps existing balances and movements readable. Before loading older data, map asset keys to visible account IDs and check the movement month markers. Keep actual debits separate from market rates. Capturing a missing debit remains open.

For each later spec record the data owner, read and write operations, server checks, reuse across web and mobile, and tests. Name the shared module to reuse or build, or explain why the logic belongs only in the backend.

## Personal finance scope

Support people managing multiple accounts and currencies at home or abroad. Before writing 05, resolve the financial model below with the product owner. The requirements here guide the upcoming specs. They do not describe shipped behavior or fix the first release scope.

### 05 Screen queries

- Use the [ledger](03-ledger-core.md) and [account](04-account-details.md) extension requirements as inputs. Decide how liabilities, savings goals and repayment schedules are represented before exposing affected metrics. Keep the existing home, month, dashboard and account queries scoped to one user.
- Distinguish available funds, held assets and outstanding debt. Net worth is assets less liabilities. Count held assets once. A savings goal earmarks funds without adding an asset. Separate savings over a period from the balance of a savings account.
- Define the date, reporting currency, valuation basis and completeness of each figure. Preserve original amounts and distinguish historical debits from current valuations. If an exchange rate or debt balance is missing, identify the gap instead of presenting a complete total. Keep skipped answers distinct from confirmed zero.
- Specify goal progress against a target and dated projections with explicit assumptions. Test missing history, a zero target, overdue goals and insufficient data for a forecast. Check two users with overlapping account names and currencies.

### 09 Import history

Keep external migration separate from the internal cutover in 06. Investigate Monefy and Wallet exports using synthetic or anonymized CSV and spreadsheet samples. Document supported formats and export restrictions before promising compatibility. Keep screenshot extraction in scope.

Preview date and decimal formats, account and category mappings, currencies, transfers and rejected rows. Require confirmation before writing through the ledger. Compare balances per currency where supplied. Test duplicate files, overlapping exports, two identical legitimate purchases and transfers across accounts. Flag ambiguity for review.

A questionnaire PDF may describe a dated financial snapshot. Defer extraction until a redacted sample is available. Check for overlap with existing balances before considering any import.

### 10 Web client

For ITS-14 and ITS-32, start from a branch of stabilized v1 after the beta. Audit one flow, capture current behavior in tests, reuse working components and connect the existing v2 backend at the data boundary. Justify any replacement. Repeat the tests and [compare the result](coordination.md#compare-every-ui-change-with-the-web) before moving on. Keep Home separate from the Dashboard redesign. The provisional v2 account page is not a design reference.

Design first use for a fresh start and an imported history. Allow users to skip questions about debt and emergency savings. The manual path works independently of 09. Enable the history path once 09 supports the selected format.

Test an empty dashboard, a first expense, partial data and a full history. Explain what changed and show the underlying movements when evidence permits. Label forecasts and give a concrete next step when information is missing. Preserve the existing balance and currency checks. In an unguided trial with three people, including someone who does not travel, record whether each can explain one useful finding and a next action.

## Queue

ITS-31 extends the ledger with basic debt before 05. Only the principal portion of a payment reduces outstanding principal. ITS-32 covers account balances and preferences against 04 while the rest of 10 still depends on 05. [ITS-33](mobile-accounts.md) uses 02 and 04 for first-time and returning Google users, balances and preferences. [ITS-39](coordination.md#compare-every-ui-change-with-the-web) verifies the UI against v1, web first and then RN. ITS-16 covers future mobile scope and subscription decisions separately.

| #   | Spec                    | Scope                                                                                    | Depends on | Status           |
| --- | ----------------------- | ---------------------------------------------------------------------------------------- | ---------- | ---------------- |
| 01  | `01-workspace.md`       | Repo, pnpm workspace, Turborepo, lint, empty packages, CI checks                         | none       | done (`a6cd5ad`) |
| 02  | `02-auth-isolation.md`  | Convex project, Clerk, `users` table, function builders, ESLint ban, two-user suite      | 01         | done (`f724a41`) |
| 03  | `03-ledger-core.md`     | Ledger schema, single write function, totals, revisions, incremental reconciler          | 02         | merged `6b90229` |
| 04  | `04-account-details.md` | Account holds, preferences, reminder payments and city stays                             | 03         | merged `2244957` |
| 05  | screen queries          | [Recorded], [current balances], [monthly savings], [goals], [month-end projection]       | 03, 04     | current balances |
| 06  | legacy import           | Read-only reader on Neon, upserts by `legacyId`, balance parity per account and currency | 03, 04     | not written      |
| 07  | backups                 | Daily encrypted `npx convex export` from GitHub Actions, restore rehearsal               | 02         | not written      |
| 08  | scheduled jobs          | Review [goals] rate sources, Bybit sync per user, iCal feed as an HTTP action            | 03, 04     | not written      |
| 09  | imports                 | External history, CSV and sheets, reconciliation and screenshot extraction               | 03         | not written      |
| 10  | web client              | Adapt v1 by module, first use and separate Dashboard redesign                            | 05         | not written      |
| 11  | AI agent                | `@convex-dev/agent` chat with typed tools over the same model functions                  | 05         | not written      |
| 12  | cutover                 | Final import, parity, DNS switch, Neon read-only                                         | all        | not written      |

[recorded]: 05-balance-summary.md
[current balances]: 05-current-balances.md
[monthly savings]: 05-monthly-savings.md
[goals]: 05-savings-goals.md
[month-end projection]: 05-month-end-projection.md

Implementation specs 05 to 12 are written one at a time, when the spec they depend on has merged, because each one builds on the shapes the previous one produced.

## Open product questions (not in any spec until Matias decides)

- Per-operation exchange rate: store the amount the bank debited next to the amount spent, mark estimated debits, and add a "close against the bank balance" flow that corrects the estimated ones. Verify pending versus final debits and partial or duplicate payment alerts.
- Whether the AI may record movements on its own with undo.
