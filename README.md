# Money Tracker v2

Rebuild of Money Tracker on Convex, for a web client now and a React Native client later. The work queue lives in `specs/` (index: `specs/README.md`).

## Layout

- `apps/web`: Next.js App Router client.
- `packages/backend`: Convex functions and schema (`convex/`).
- `packages/shared`: pure TypeScript shared by every client; no React, Next.js or Convex imports (enforced by ESLint).

## Commands

Run from the root (pnpm 10, Node 22):

- `pnpm install`
- `pnpm dev`: every dev task through Turborepo.
- `pnpm --filter web dev`: web only.
- `pnpm --filter @money-tracker/backend dev`: Convex dev deployment selected in `packages/backend/.env.local` (`dev/matias` in Sydney).
- `pnpm --filter @money-tracker/backend dev:local`: anonymous local Convex deployment.
- `pnpm --filter web test:e2e`: Playwright against the web app on 3021 (reuses a running dev server, else starts one).
- `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`: the same checks the pull request workflow runs.

## Environment

- Values live in Infisical, project `personal`, folder `/money-tracker-v2`, env `dev`. Write `apps/web/.env.local` with:
  `infisical export --env dev --path /money-tracker-v2 --format dotenv > apps/web/.env.local`
- The Clerk issuer is also set on the Convex deployment (`npx convex env set CLERK_JWT_ISSUER_DOMAIN ...`).
- CI builds with the public `NEXT_PUBLIC_CONVEX_URL` and `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` from GitHub Actions variables.

## Ports

- Web: 3021.
- Local Convex (`dev:local`): 3250 (cloud) and 3251 (site).
