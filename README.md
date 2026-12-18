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
- `pnpm --filter @money-tracker/backend dev`: local Convex deployment.
- `pnpm --filter web test:e2e`: Playwright against the web app on 3021 (reuses a running dev server, else starts one).
- `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`: the same checks the pull request workflow runs.

## Ports

- Web: 3021.
- Local Convex: 3250 (cloud) and 3251 (site).
