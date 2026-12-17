# 02 Auth and isolation

## Goal

A signed-in user can reach the Convex backend and can never read or write another user's data. This spec builds the only doors into the backend (the function builders), bans every other door with ESLint, and proves the isolation with a two-user test that runs over every public function, present and future.

Convex has no row level security in the database. These three pieces together are the replacement, so none of them is optional.

## Read first

- `specs/README.md`.
- fit-coach v3, the pattern to copy: `convex/functions.ts`, `convex/model/users.ts`, `convex/model/ownership.ts`, `convex/schema.ts` (`users` table), `convex/auth.config.ts`, `eslint.config.mjs` (the `convex/**` block), `convex/functionIsolation.test.ts`, `convex/isolation.test.ts`, `convex/testing/harness.fixture.ts`, `convex/testing/isolation.fixture.ts`, `convex/testing/isolation/core.fixture.ts`, `vitest.convex.config.ts`, `src/proxy.ts`, and the provider that mounts `ConvexProviderWithClerk`.
- Vault: `personal-brain/01-Projects/18-coach-variants/context.md`, the 2026-12-05 lines on the Clerk-only login and the builders (decisions already made there apply here unless this spec says otherwise).
- Convex docs: `https://docs.convex.dev/auth/clerk`, `https://docs.convex.dev/auth/database-auth`, `https://docs.convex.dev/testing/convex-test`.

## Needs Matias (ask once, as one list, before starting)

- `npx convex login` and creating the Convex project `money-tracker` (interactive; he runs it with `!`). Production deployment region: Sydney. The region cannot be changed later without an export and import.
- A Clerk application for development (`money-tracker-v2`), Google enabled, first and last name enabled so the `name` claim fills, the Convex integration activated in the Clerk dashboard. He hands over the publishable key, the secret key and the Frontend API URL; they go to `.env.local` and to the Convex deployment (`CLERK_JWT_ISSUER_DOMAIN`), never into the repo.
- The production Clerk instance and production Convex deployment are NOT created here. They belong to the cutover spec.

## Build

Backend (`packages/backend/convex`):

1. `auth.config.ts`: Clerk provider, `domain: env.CLERK_JWT_ISSUER_DOMAIN`, `applicationID: "convex"`.
2. `schema.ts`: `users` table (`tokenIdentifier`, `clerkId`, `email`, `name`, `createdAt`, `legacyUserId` optional for the import spec), indexes `by_token`, `by_clerk_id`, `by_email`.
3. `model/users.ts`: `getCurrentUser(ctx)` (throws when there is no identity or no user row), `upsertCurrentUser(ctx)`, `requireUserById(ctx, userId)`.
4. `model/ownership.ts`: `requireOwned(ctx, table, id)` returns the document only when its `userId` equals `ctx.user._id`, and throws the same "not found" error for a missing id and for another user's id, so an attacker cannot tell them apart.
5. `functions.ts`, the only file allowed to import the raw builders:
   - `userQuery`, `userMutation`, `userAction`: resolve the user from `ctx.auth`. `userQuery` and `userMutation` expose a `ctx.db` wrapped with `wrapDatabaseReader` / `wrapDatabaseWriter` from `convex-helpers/server/rowLevelSecurity` (or its current replacement named in the convex-helpers README; check which is not deprecated). Rule for every table that has a `userId` field: read, modify and insert are allowed only when `doc.userId === user._id`. This is the second layer: a handler that forgets to filter still gets no foreign rows.
   - `internalUserQuery`, `internalUserMutation`: same, for functions called from actions and crons that pass a `userId` argument set by server code, never by a client.
   - `systemQuery`, `systemMutation`, `systemAction`: internal only, for tables with no owner (FX rates, crypto assets) and for crons that walk all users.
   - No public function may accept a `userId` argument.
6. `users.ts`: public `signIn` mutation (upsert the current user) and `me` query.
7. `testing/harness.fixture.ts`: creates two users (`alice`, `bob`) with `t.withIdentity`, each with their own seed data. `functionIsolation.test.ts`: discovers every public function with `import.meta.glob`, and fails when a public function has no isolation case. Each case, run as `bob` against `alice`'s ids and data, must end in "not found" or an empty result, and `alice`'s data must be byte-identical afterwards. Copy the mechanism from fit-coach v3.
8. A second suite, `rowRules.test.ts`: for a probe table with `userId`, a deliberately wrong handler (no filter, `ctx.db.query(table).collect()`) built with `userQuery` returns only the caller's rows, and an insert with another user's `userId` throws. This proves the wrapped `ctx.db`, independent of any handler.

Lint (root `eslint.config.mjs`):

9. `no-restricted-imports` for `packages/backend/convex/**` except `functions.ts` and `_generated/**`: importing `query`, `mutation`, `action`, `internalQuery`, `internalMutation`, `internalAction` from `_generated/server` is an error.

Web (`apps/web`):

10. `@clerk/nextjs`: `ClerkProvider`, `clerkMiddleware` in `src/proxy.ts` (follow fit-coach v3, including its note that `createRouteMatcher` is deprecated), sign-in through Clerk's modal with Google.
11. `ConvexProviderWithClerk` in a client provider under `src/components/Providers/`. `apps/web` depends on `@money-tracker/backend` and imports `api` from its `convex/_generated/api`.
12. One signed-in page that calls `users.signIn` once and shows the result of `users.me` (email and name). Signed-out visitors see the sign-in button.
13. Security headers and CSP: port `src/lib/securityHeaders.ts` from the legacy repo and add the Clerk and Convex origins. Nothing financial goes to `localStorage`, `sessionStorage`, IndexedDB or the service worker cache; add no persistence layer.

## Do not touch

- The legacy repo.
- No ledger tables, no business functions: spec 03.
- No Better Auth. No `userId` taken from a client argument anywhere.

## Definition of done

- Signing in with Google on `http://localhost:3021` creates one `users` row and shows the user's email; signing in again does not create a second row. Shown to Matias running, with a screenshot.
- `pnpm --filter @money-tracker/backend test` passes, including `functionIsolation.test.ts` and `rowRules.test.ts`.
- Adding a public function without an isolation case makes the suite fail (prove it once with a probe, show the failure output, remove the probe).
- Importing `query` from `_generated/server` in a new file under `convex/` fails `pnpm lint` (prove once, remove).
- A grep of the built web bundle and of the browser storage after a signed-in session shows no user data persisted (Application tab: Local Storage, Session Storage, IndexedDB, Cache Storage hold nothing but Clerk's own session entries; list what is there).
- Root `pnpm lint && pnpm typecheck && pnpm test && pnpm build` pass.

## Verify

```
pnpm --filter @money-tracker/backend test
pnpm lint && pnpm typecheck && pnpm test && pnpm build
```

UI check runs through the `ui-qa-reviewer` agent on port 3021 with a Clerk test user (fit-coach v3 uses a `+clerk_test` email with code 424242; create the equivalent for this Clerk app).
