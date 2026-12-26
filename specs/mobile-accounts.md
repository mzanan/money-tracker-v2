# ITS-33 · React Native account balances

The v1 beta (ITS-34) takes priority. Limit current work to the authorized account corrections and review. Follow the [coordination rules](coordination.md#one-mobile-flow-at-a-time) and record the comparison under ITS-39.

## Scope

The user signs in, sees their accounts, swipes between cards and can hide amounts. Keep the existing Expo, Clerk and Convex work on `feat/expo-foundation`. The current account list is a partial implementation. Home as a whole has not been accepted.

Work in `apps/mobile`. Inspect `src/Session.tsx`, `src/useAccounts.ts`, `src/Accounts.tsx`, `src/AccountCard.tsx` and `src/lib/accountStyles.ts` there. Reuse the existing reads and tests. A screenshot of Home does not authorize building the rest of Home, new navigation, expense entry, subscriptions or a redesign. Leave mask persistence to ITS-40.

## 1. Match the web reference

Use signed-in v1 Home at `/` at phone width as the only visual reference. In the v1 repo, inspect `src/components/transactions/accountCards.tsx`, `accountCard.tsx`, `amountsToggle.tsx`, `useAccountCards.ts` and `src/lib/constants/accountCards.ts`. Record the revision and local changes. Follow the [shared visual review](coordination.md#compare-every-ui-change-with-the-web) for the Cash breakdown, test rates and review handoff.

Render the same selected account with fictional data in the actual RN components. Use controlled inputs or the existing isolated test setup. Do not remove working connections, add a production demo mode or invent placeholders for missing actions.

- Compare Cash with Cash, never All accounts with Cash. Use USD 100 and VND 250,000 in Cash with a separate USD 30 held deposit. At VND 25,000 per USD, available Cash is USD 110. If the client only has original amounts, record the conversion gap. Do not invent a rate, combine currencies silently or display a fake total.
- Match the first visible area, card position and size, spacing, type, color, selection, visible next card and eye control. Test the eye at rest and pressed. Compare sections outside the assigned scope as gaps, not new tasks.
- Use matching language, theme, logical width, text size and scroll position. Check narrow and regular phone widths, long labels, large balances and enlarged text. Verify swipe from rest, hide and reveal, screen reader labels and masked values. Record simulated widths separately from devices.
- Capture and inspect both renders [after each UI change](coordination.md#compare-every-ui-change-with-the-web). Fix unexplained differences within scope before connecting more logic. Ask Matias about changes to design or meaning.

## 2. Verify the connected flow

Use the same components with the existing application logic and synthetic users in an isolated environment. Check both first-time and returning Google users. After Convex authenticates, await `api.users.signIn` before reading `api.ledger.accounts` and `api.ledger.balances`. The first sign-in creates one profile and a return reuses it.

- Change Cash from USD 100 to 75 in the test backend and restore it. VND and held funds stay unchanged. Check missing balance versus confirmed zero, loading, empty, offline, reconnect and failure.
- Cancel sign-in, sign out, switch users and simulate delayed responses. No prior user's amounts should appear. Keep financial data out of persistent device storage.
- Recheck the same captures and gestures after integration. Separate layout differences, missing functionality and approved exceptions. Never mark missing evidence as a pass.

## 3. Review before the next flow

From the mobile worktree run `pnpm --filter @money-tracker/mobile lint`, `pnpm --filter @money-tracker/mobile typecheck`, `pnpm --filter @money-tracker/mobile test` and `pnpm --filter @money-tracker/mobile build`. An export does not test a native redirect. Record Google sign-in, gestures and accessibility on iOS and Android separately, including which checks used mocks, simulators or devices.

Keep a short record of the reference, paired local captures, checks, differences and open decisions. Mark technical results, visual comparison and Matias's review separately. Show Matias one working flow in the simulator. Keep the work pending if a required check or approval is missing. Do not advance to a new screen or infer commit, publication or session permissions from review.
