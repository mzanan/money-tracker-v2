# 01 Workspace

## Goal

An empty, verified monorepo that every later spec builds in: pnpm workspace, Turborepo, shared lint and TypeScript config, the three packages with nothing in them but a passing check, and pull request checks in GitHub Actions.

## Read first

- `specs/README.md` (fixed decisions, reference table).
- `~/Documents/projects/personal/CLAUDE.md` (code standard, project structure, first-touch setup).
- `~/Documents/projects/personal/fit-coach/pnpm-workspace.yaml`, `turbo.json`, `package.json`, `apps/v3/package.json`, `apps/v3/eslint.config.mjs`, `apps/v3/tsconfig.json`.
- `~/Documents/projects/personal/money-tracker/eslint.config.mjs`, `src/app/globals.css`, `components.json` (tokens and shadcn setup to carry over).

## Needs Matias (ask once, as one list, before starting)

- The GitHub repo already exists: `mzanan/money-tracker-v2`, public (Actions are free on public repos), empty, created 2026-12-17. Add it as `origin` (`git@github.com:mzanan/money-tracker-v2.git`). Check `gh auth status` shows the account `mzanan` before any GitHub command.
- OK for the first commit on `main` (the scaffold has more than 3 files; it is the initial commit of an empty repo). He runs the push.
- After the first green run of the checks workflow: a branch rule on `main` that requires the `checks` job to pass before merging, so every change goes through a pull request. He applies it; hand him the exact `gh api` command.
- The repo is public: no secret, no real user data and no production export may ever be committed. `.env*` stays ignored and fixtures are synthetic.

## Build

1. `git init` in the repo root, default branch `main`. `.gitignore` covers `node_modules`, `.next`, `.turbo`, `.env*` (except `.env.example`), `convex/_generated` is NOT ignored (Convex needs it committed).
2. Root: `package.json` (private, `packageManager` pnpm, scripts `dev`, `build`, `lint`, `test`, `typecheck` through turbo), `pnpm-workspace.yaml` (`apps/*`, `packages/*`, `catalog` for `zod`, `typescript`, `convex`, `react`, `react-dom` so every package shares one version), `turbo.json` (strict env mode), `.nvmrc` with Node 22, `.prettierrc` copied from the legacy repo.
3. `packages/shared`: `package.json` (name `@money-tracker/shared`), `tsconfig.json`, `src/index.ts` exporting nothing yet, Vitest configured. Rule enforced by ESLint: no import of `react`, `next`, `convex` or any `apps/*` path.
4. `packages/backend`: `package.json` (name `@money-tracker/backend`), `tsconfig.json`, `convex/` with only `schema.ts` (empty `defineSchema({})`) and `convex.config.ts`. Scripts: `dev` (`CONVEX_AGENT_MODE=anonymous convex dev --local-cloud-port 3250 --local-site-port 3251`), `test` (Vitest with `vitest.convex.config.ts` copied from fit-coach v3), `typecheck`.
5. `apps/web`: Next.js App Router app (same major and patch line as fit-coach v3, patched 16.5.x), TypeScript, Tailwind v4, `src/` layout from `personal/CLAUDE.md`, dev port 3021. One page that renders the app name. shadcn initialised; `globals.css @theme` tokens copied from the legacy repo unchanged. No Clerk and no Convex client yet (spec 02).
6. Root `eslint.config.mjs` shared by all packages, including the `no-restricted-syntax` rule for inline `rounded-full` + `bg-white` buttons from the legacy config.
7. `.github/workflows/checks.yml`: on pull request, `pnpm install --frozen-lockfile`, then `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`. Read `personal-brain/.claude-memory/reference_github_actions_billing.md` before writing it.
8. `README.md` at the root: what the repo is, the layout, the commands, the ports. `CLAUDE.md` at the root pointing to `specs/README.md` and the personal code standard.
9. `.infisical.json` for folder `/money-tracker-v2` only if Matias has created the folder; otherwise list it under what is left.

## Do not touch

- The legacy repo `~/Documents/projects/personal/money-tracker`.
- `apps/mobile`: not created in this spec.
- No Convex Cloud project, no Clerk app, no deploy: all of that is spec 02.

## Definition of done

- `pnpm install` from a clean clone succeeds with a committed lockfile.
- `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build` pass from the root.
- `pnpm --filter web dev` serves the page on `http://localhost:3021`; a screenshot of it is shown to Matias.
- An import of `react` inside `packages/shared` fails `pnpm lint` (prove it once, then remove the probe).
- The pull request check workflow is present; if the repo has a remote, one run is green.
- Dev ports 3021, 3250 and 3251 are recorded in `personal-brain/.claude-memory/reference_dev_ports.md` (already reserved on 2026-12-17; confirm the line is there).

## Verify

```
pnpm install --frozen-lockfile
pnpm lint && pnpm typecheck && pnpm test && pnpm build
```
