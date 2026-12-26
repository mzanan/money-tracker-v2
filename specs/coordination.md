# Parallel work on Money Tracker

Approved on 2026-12-25. These three assignments start from `2244957` (specs 01–04). Each has its own branch and worktree. A branch implementation is only available to peers after integration. The [queue](README.md#queue) still governs later work.

## Opening prompt for each session

> Read specs/README.md, this guide, the assigned issue and the latest project decisions. State your issue, branch, base, approved behavior and source, files you own, test permissions and observable acceptance checks. Identify any mismatch with the checkout. Work only within the assignment. If a decision is missing, pause the affected part, recommend one option to Matias and continue independent work.

A testing restriction limits the operator. For example, use simulated identities when real account creation is off limits. The product still supports first-time Google users. Record small implementation choices. Matias decides scope, new UX, costs and irreversible actions. Never write to production or migrate data. A test pass grants no publication permission.

## Assignments and acceptance checks

| Issue and branch                 | Owner and scope                                                                                                                                           | Evidence before claiming completion                                                                                                                                                                                                                                                          |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ITS-31 · `feat/basic-debts`      | Backend owns `packages/backend` and pure logic in `packages/shared`. One liability account per debt. Users enter principal, interest and fees separately. | Open a debt of 100 and pay 25 split 20/4/1. Outstanding principal becomes 80, cash falls by 25. Reverse and verify both balances. Check history, isolation and net worth per currency. Keep asset queries asset-only.                                                                        |
| ITS-32 · `feat/web-account-port` | Web owns `apps/web`. Reuse v1 account behavior with the existing Convex reads. Dashboard redesign remains separate.                                       | Compare active accounts, held funds and precision against the same fixture. Distinguish unknown from zero. Verify disconnect and recovery. Leave the stale balance warning design to Matias.                                                                                                 |
| ITS-33 · `feat/expo-foundation`  | Mobile owns `apps/mobile` and minimal workspace and lockfile changes. Expo, Clerk Google first access and return, Convex account read.                    | After Convex authentication, await `users.signIn` before reading `api.ledger.accounts`. First access creates one profile. Return reuses it. Check cancel, sign-out and switching users without showing prior data. Report native redirect and session checks separately for iOS and Android. |

## Compare every UI change with the web

Matias wants the app to follow the web as closely as possible. Before implementing a screen, identify its approved web counterpart, route and revision. For an existing Home feature, start with v1 at phone width. An unfinished v2 page is only evidence for the parts it implements. Use a newer design when Matias has approved it. A reference screenshot does not expand the task's scope.

1. Capture the web reference first. Use fictional accounts and amounts. Match the logical viewport width, theme, language, text size, selected account, scroll position and state on the web and in the simulator. Keep native safe areas visible.
2. After each UI change, capture both running clients. Put the screenshots side by side and inspect them. Check the first screenful, order, spacing, typography, colors, icons and controls. Exercise the matching interaction, including swiping cards and masking amounts when relevant. Repeat for affected states such as empty, loading, offline and error.
3. Record the pair, revisions, platform, fixture, interactions and differences. Distinguish missing features from visual discrepancies. Use native controls and accessibility where needed. Explain visible differences and bring intentional design changes to Matias before implementing them.
4. Recheck the same pair after corrections. If a reference, capture or platform is missing, mark that comparison pending. Keep functional tests, visual comparison and Matias's approval separate. Never mark a screen visually complete while an unexplained mismatch remains.

## Handoff and integration

1. For a shared change, send affected sessions a direct T3 message with issue, old and new contract, example, affected callers, requested action and where the change exists. Ask for acknowledgement. Messages do not transfer code. Request changes from the file owner.
2. Keep clients on merged reads until the new contract is available. On a combined checkout, verify both clients against the same isolated backend with two test users. Compare currency precision, holds, missing balances and asset totals after debt payments. Verify the second user cannot read the first user's data.
3. Report branch and revision, uncommitted changes, commands and pass/fail counts, real vs simulated checks, pending checks, deviations and decisions needed. Verify the actual test target before writes. A bundle build alone cannot establish device sign-in. Mark integration pending until exercised together.
