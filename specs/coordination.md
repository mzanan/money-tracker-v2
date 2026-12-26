# Money Tracker coordination

The original v2 worktrees started from `2244957` (specs 01–04). Their branches preserve separate work. The private v1 beta before January 1, 2027 (ITS-34) takes priority. Finish only the authorized v2 account corrections and review. Leave further v2 work pending if it competes with the beta. The [queue](README.md#queue) describes dependencies.

## Opening prompt for each session

> Read the current spec index, this guide, the assigned issue and the latest project decisions. For mobile, read the [account flow](mobile-accounts.md). State the one approved flow, branch, revision, existing changes, reference, files you own, test permissions and observable checks. If the checkout lacks the current guide, consult the project documentation checkout named in the ticket. Resolve conflicting instructions before editing. Show one concrete example and explain the proposed approach to Matias before a new architecture or product decision.

## Permissions

- A question, observation, status request or request for a closing plan authorizes an answer only. Keep thread state intact unless Matias explicitly requests a change. This includes settling, archiving, interrupting and restarting sessions. Coordinate concurrent heavy checks to avoid CPU overload.
- Separate technical verification, visual comparison, Matias's acceptance and publication. Do not infer one from another. Keep work awaiting review local and uncommitted. Each commit requires explicit authorization. A commit alone grants no push, PR or merge. A specific publication request covers only the steps needed for its stated destination.
- Preserve other worktrees and unsaved work. No production writes or data migration. A test restriction applies to the operator. For example, use simulated identities when real account creation is off limits while retaining both first-time and returning Google sign-in.

Matias decides product scope, new UX, costs and irreversible actions. Record small implementation choices in the project vault. If the reference, behavior or authorization is unclear, stop the affected step and ask about one decision. Do not fill a gap with a new design.

## Review boundaries

1. Before editing, name one objective for the branch and its PR, the affected behavior and how to test it. Reuse shared financial rules and keep platform-specific presentation separate.
2. Plan reversible commits with their tests. Check the actual changes, including new files and existing commits. Exclude unrelated edits. Keep interdependent changes together. Start a dependent branch from the updated base after its prerequisite lands.
3. Before proposing a commit or PR, compare the full change with its base. Aim for 5 to 15 files and 200 to 400 production lines per PR. Smaller changes are fine. Above either range, report the breakdown, evaluate a split and explain any necessary exception. Count tests, documentation and generated files separately. Check for duplicate logic, data isolation and regressions.
4. At handoff, verify the result and remaining work in the project vault and the existing Linear ticket. Use one writer per shared update. Keep dates, priority and status as agreed.

## Assignments and acceptance checks

| Issue and branch                 | Owner and scope                                                                                                                                           | Evidence before claiming completion                                                                                                                                                                                   |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ITS-31 · `feat/basic-debts`      | Backend owns `packages/backend` and pure logic in `packages/shared`. One liability account per debt. Users enter principal, interest and fees separately. | Open a debt of 100 and pay 25 split 20/4/1. Outstanding principal becomes 80, cash falls by 25. Reverse and verify both balances. Check history, isolation and net worth per currency. Keep asset queries asset-only. |
| ITS-32 · `feat/web-account-port` | Preserve the existing v2 reads and tests for review. Follow the [web transition](README.md#10-web-client) from stable v1 on resumption.                   | Reuse the v1 Home layout and card styling. Verify balances, held funds, missing amounts and precision. Show the last known balance with its age offline until fresh data arrives.                                     |
| ITS-33 · `feat/expo-foundation`  | Mobile owns `apps/mobile` and necessary workspace changes. Follow the [mobile accounts spec](mobile-accounts.md).                                         | Verify Google first access and return, account reads, user isolation and separate iOS and Android results. Complete ITS-39 for the account area.                                                                      |
| ITS-39 · visual review           | Each implementer checks against v1. The coordinator checks the evidence before Matias reviews the working flow, web first and then RN.                    | Record the matched views, interactions, unresolved differences, missing scope and approval for each platform.                                                                                                         |

## One mobile flow at a time

Keep the working Expo, Clerk and Convex foundation. For every approved RN feature, follow this order.

1. Identify the matching v1 phone view and capture its behavior. Specify the exact part being ported.
2. Reproduce that part in the actual RN components with fictional data. Inspect it against v1 before further integration. Do not build a disposable screen or a second implementation for the demo.
3. Use the same components with the real application logic and an isolated test backend. Preserve working integrations. If already connected, exercise the existing UI with controlled data first.
4. Recheck behavior and appearance after integration. Resolve discrepancies or bring necessary departures to Matias. Record untested states explicitly.
5. Show one working example for review. Do not start another screen until the current flow has been verified and Matias has reviewed it. Report an incomplete flow as pending.

## Compare every UI change with the web

Web v1 is the only visual reference for web v2 and React Native during the beta work. Identify the v1 route and revision before editing. Match its controls and styling, including card backgrounds. Keep improvement suggestions separate for a future decision across all three clients. Do not apply them to any client now. A reference screenshot does not expand the task's scope.

1. Capture the running v1 screen first. Use fictional accounts and amounts. Match the logical viewport width, theme, language, text size, selected account, scroll position and state on the web and in the simulator. Keep native safe areas visible. Label isolated component checks separately. They cannot establish that the whole screen matches.
2. After each UI change, capture both running clients. Put the screenshots side by side and inspect them. Check the first screenful, order, spacing, typography, colors, icons and controls. Exercise the matching interaction, including swiping cards and masking amounts when relevant. Repeat for affected states such as empty, loading, offline and error.
3. The implementer records the pair, revisions, platform, fixture and interactions. Separate missing functionality, rendering differences and platform constraints. Correct in-scope deviations and repeat the same checks, including after integration. Flag any unresolved difference or missing evidence.
4. The coordinator inspects the pairs and returns discrepancies to the implementer. Keep screenshots as internal evidence. Once verified, offer Matias a working flow for acceptance. Keep functional tests, visual checks and user approval separate. Never ask Matias to find differences for the team.

For the current Cash review, use test rates only in isolated tests. Check one base-currency equivalent on the card and the original balances on tap with USD, VND, JPY, IDR and THB. Check hidden balances, held funds and a missing quote. Without a required rate, identify the gap and never present a partial sum as the total. Live quotes and provider integration are deferred.

## Handoff and integration

1. Record shared changes in the vault with issue, old and new contract, example, affected callers, requested action and revision. Notify other sessions only when authorized. Keep paused sessions paused.
2. Keep clients on merged reads until the new contract is available. On a combined checkout, verify both clients against the same isolated backend with two test users. Compare currency precision, holds, missing balances and asset totals after debt payments. Verify the second user cannot read the first user's data.
3. Report branch and revision, uncommitted changes, commands and pass/fail counts, real vs simulated checks, pending checks, deviations and decisions needed. Verify the actual test target before writes. A bundle build alone cannot establish device sign-in. Mark integration pending until exercised together.
