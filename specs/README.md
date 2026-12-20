# Money Tracker v2: specs

Rebuild of Money Tracker on Convex, for a web client now and a React Native client later. This folder is the work queue. One spec is one branch and one review.

## Who runs a spec and how

- Executor: Claude Opus in a Claude Code session opened in this repo (`~/Documents/projects/personal/money-tracker-v2`). One spec per session, `/clear` between specs.
- Opening prompt: `Execute specs/NN-name.md. Read specs/README.md first and restate the fixed decisions before touching code.`
- Before coding, the executor reads: this file, the spec, `~/Documents/projects/personal/CLAUDE.md` (code standard), the vault project folder `personal-brain/01-Projects/02-money-tracker/` (`context.md` Decisions, `tasks.md` Open).
- Each spec lists: goal, inputs to read, files to create, what not to touch, steps that need Matias, definition of done, verify commands.
- Branch: `feat/<spec-name>` off `main`. Commits in English, no Co-Authored-By. Commit, push, PR and merge need Matias: the executor stops and asks for the commit OK, and hands him the push, PR and merge commands only after the `/ship-pr` gates pass on the full branch diff.
- When a spec merges: set its row below to `merged <hash>`, add one line to the vault `tasks.md` Log tagged `[backend]`, `[web]` or `[mobile]`, and delete nothing here until the whole queue is merged.
- A spec that hits a product or scope question, a cost, or anything it cannot undo: stop and ask Matias. Never re-open a fixed decision below.

## Fixed decisions (Matias, 2026-12-17; source: vault `context.md` Decisions)

- Backend: Convex Cloud, free plan, production deployment in Sydney (`aws-ap-southeast-2`). It is the only backend for web and mobile and replaces Neon.
- Auth: Clerk with `ConvexProviderWithClerk`. Google sign-in.
- User isolation lives in code: every function goes through the builders in `packages/backend/convex/functions.ts`, raw builders are banned by ESLint, and a two-user suite covers every public function.
- One repo, pnpm workspace + Turborepo: `apps/web` (Next.js), `apps/mobile` (Expo, postponed, not scaffolded yet), `packages/backend` (Convex), `packages/shared` (pure TypeScript, no React, no Convex imports).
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

| Spec | Verified in the implementation | Reuse in later specs |
| --- | --- | --- |
| 01 Workspace | Web and backend share pure TypeScript through the workspace. Ledger types are independent of PostgreSQL row names. | Keep storage adapters at the boundary. Extract client hooks when multiple clients need them. |
| 02 Identity | Clerk identifies the user. Convex checks ownership, including both sides of transfers. Two-user tests cover public functions. | Reuse the user-scoped builders and isolation suite. |
| 03 Ledger | Convex builds entries from operations. The writer creates each asset on first use using the visible account ID and currency. | Extend account metadata in 04. Group balances by account ID and currency in 05. Use the writer for imports so monthly indexes stay correct. Web and mobile must submit the version read when an edit began and reload on conflict. |

Renaming an account preserves its ID. Restricting future currencies keeps existing balances and movements readable. Before loading older data, map asset keys to visible account IDs and check the movement month markers. Keep actual debits separate from market rates. Capturing a missing debit remains open.

For each later spec record the data owner, read and write operations, server checks, reuse across web and mobile, and tests. Name the shared module to reuse or build, or explain why the logic belongs only in the backend.

## Queue

| #   | Spec                                     | Scope                                                                                    | Depends on | Status           |
| --- | ---------------------------------------- | ---------------------------------------------------------------------------------------- | ---------- | ---------------- |
| 01  | `01-workspace.md`                        | Repo, pnpm workspace, Turborepo, lint, empty packages, CI checks                         | none       | done (`a6cd5ad`) |
| 02  | `02-auth-isolation.md`                   | Convex project, Clerk, `users` table, function builders, ESLint ban, two-user suite      | 01         | done (`f724a41`) |
| 03  | `03-ledger-core.md`                      | Ledger schema, single write function, totals, revisions, incremental reconciler          | 02         | local, changed   |
| 04  | account details, settings, reminders, locations | Schema and functions for the non-ledger tables                                           | 03         | not written      |
| 05  | screen queries                           | One query per screen (home, month, dashboard, account), built on the totals table        | 03, 04     | not written      |
| 06  | legacy import                            | Read-only reader on Neon, upserts by `legacyId`, balance parity per account and currency | 03, 04     | not written      |
| 07  | backups                                  | Daily encrypted `npx convex export` from GitHub Actions, restore rehearsal               | 02         | not written      |
| 08  | scheduled jobs                           | FX rates cron, Bybit sync per user, iCal feed as an HTTP action                          | 03, 04     | not written      |
| 09  | imports                                  | CSV and sheet import, screenshot extraction through file storage                         | 03         | not written      |
| 10  | web client                               | Port the screens to `apps/web` on `useQuery` hooks                                       | 05         | not written      |
| 11  | AI agent                                 | `@convex-dev/agent` chat with typed tools over the same model functions                  | 05         | not written      |
| 12  | cutover                                  | Final import, parity, DNS switch, Neon read-only                                         | all        | not written      |

Specs 04 to 12 are written one at a time, when the spec they depend on has merged, because each one builds on the shapes the previous one produced.

## Open product questions (not in any spec until Matias decides)

- Per-operation exchange rate: store the amount the bank debited next to the amount spent, mark estimated debits, and add a "close against the bank balance" flow that corrects the estimated ones. Blocked on checking what the Wise, Belo, Digimi and ARQ notifications show on his S23.
- Whether the AI may record movements on its own with undo.
- Mobile app: postponed since 2026-12-14.
