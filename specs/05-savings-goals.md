# 05. Savings goals

The third block of ITS-11 uses [recorded balances](05-balance-summary.md) and [account details](04-account-details.md). Matias chose manual contributions from multiple accounts and currencies. Each goal is a virtual jar. Only the owner decides how much to set aside or release. The backend never moves money or changes a ledger entry for a reservation.

## Contract

- `goals.create` takes a submission ID, name, purpose icon, positive target in one supported currency and an optional ISO due day. The name and icon each accept up to 80 Unicode code points after trimming. Retrying the same creation returns the same ID. A new jar has exactly zero assigned.
- `goals.setAllocation` takes a goal ID, expected version, visible account ID and the desired amount in the original currency. Zero releases that source. An increase must fit the recorded positive balance left after all other reservations in that account and currency. Check and write in one mutation. A hold, archive or currency restriction prevents increases. Archiving preserves existing amounts. Reductions remain possible even during a shortfall.
- `goals.list` takes today's local ISO day. Clients refresh the day at local midnight. The backend returns the valuation day, original allocations, progress in the target currency and the amounts reserved, still assignable or short per source. Unknown balances stay distinct from recorded zero. Resolve prices first. Read only asset months when the remaining query budget allows one lookup per asset. Otherwise group the owner's monthly totals in a single scan for this list. A goal past its due day is overdue only when the known total is below target. A missing valuation leaves completion unknown.

## Market estimates

Matias chose the V1 sources provisionally. The stage 08 provider review remains in ITS-67. An internal Convex action runs daily at 01:00 UTC. It requests the public USD rates from ExchangeRate-API and the USDCUSDT spot price from Bybit independently. V1 uses one USDC per USD and the ticker gives USDT per USD. Store valid prices in the [existing quote format](05-monthly-savings.md) with their UTC source dates. Keep earlier quotes on network or data failures. A failed Bybit call must never replace USDT's last market price with a new parity quote.

Sum allocations in each original currency. Use the latest valid quote on or before the requested day. Skip invalid or ambiguous days for goal estimates. Compare a direct quote with a USD conversion by the older of its two dates, preferring a direct quote on ties. Multiply ratios before rounding once per currency. Keep monthly savings on its existing payment-date rules.

- Return each conversion pair once in `quoteDates`. Mark an estimate `stale` if any rate predates the requested day. Show the date and say today's quote is unavailable. Do not infer a specific outage from the date. Revalue current contributions, even while a rate is stale.
- Only `hasContributions: false` represents an empty jar. Without any usable quote for a required conversion, keep `byCurrency` and the allocations visible. Report `missingRate` with an unknown total and progress. A funded jar awaiting its first price must never render as zero.
- A total outside the signed 64-bit range leaves progress unknown for that jar alone. Return `outOfRange` when balances are known and covered. Keep all original allocations visible.

If spending leaves less than reserved, the expense stands. Set `hasShortfall` for every affected jar even if another source has an unknown balance and report the shortfall once at its source. Never allocate the loss automatically. The owner can reduce any affected reservation. A new receipt changes available coverage but never increases a reservation.

## Verification

Run `pnpm exec turbo run lint typecheck test --filter=@money-tracker/backend --filter=@money-tracker/shared`. Exercise public functions with fictional balances, two users, stale writes and shortfalls. Simulate independent provider outages, first valuation, duplicates, inverse conversions, missing or future prices and recovery. Confirm that assigning or releasing funds leaves balances, net worth and monthly savings unchanged. Client screens, bank controls, provider comparisons and projections are out of scope.
