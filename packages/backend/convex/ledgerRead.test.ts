import { it, expect } from "vitest";
import { api } from "./_generated/api";
import { setup } from "./testing/harness.fixture";
import { day, postNew } from "./testing/ledger.fixture";
import type { Id } from "./_generated/dataModel";
import {
  readBalances,
  readMonth,
  readMonthlySavings,
  totalsIn,
} from "./model/ledgerRead";
import { debtBalances, debtHistory, readBalanceSummary } from "./model/debts";
import { opening } from "./testing/debts.fixture";
import type { QueryCtx } from "./_generated/server";
const create = (h: Awaited<ReturnType<typeof setup>>, name = "wise") =>
  h.asBob.mutation(api.ledger.createAccount, { name, currencies: [] });
const expense = (accountId: Id<"accounts">, occurredOn = day) => ({
  kind: "expense" as const,
  accountId,
  occurredOn,
  money: { amount: 100n, currency: "USD" },
});

function metered(db: QueryCtx["db"]) {
  let reads = 0;
  function wrap<T extends object>(value: T): T {
    return new Proxy(value, {
      get(target, key) {
        const fn = Reflect.get(target, key);
        if (typeof fn !== "function") return fn;
        return (...args: unknown[]) => {
          const result = fn.apply(target, args);
          if (key === "next")
            return result.then((step: IteratorResult<unknown>) => {
              if (!step.done) reads++;
              return step;
            });
          if (key === "paginate")
            return result.then((value: { page: unknown[] }) => {
              reads += value.page.length;
              return value;
            });
          if (key === "collect")
            return result.then((rows: unknown[]) => {
              reads += rows.length;
              return rows;
            });
          if (key === "get" || key === "first" || key === "unique")
            return result.then((row: unknown) => {
              if (row) reads++;
              return row;
            });
          return typeof result === "object" && result !== null
            ? wrap(result)
            : result;
        };
      },
    });
  }
  return { db: wrap(db), count: () => reads };
}

it("bounds a debt history page and measures balance reads across 60 months", async () => {
  const h = await setup();
  const accountId = await create(h);
  const { debtId } = await h.asBob.mutation(api.debts.open, {
    ...opening,
    input: { ...opening.input, interest: 2400n, fees: 480n },
  });
  for (let i = 0; i < 240; i++) {
    const occurredOn = new Date(Date.UTC(2026, Math.floor(i / 4), 15))
      .toISOString()
      .slice(0, 10);
    await h.asBob.mutation(api.debts.pay, {
      submissionId: "payment-" + i,
      input: {
        accountId,
        debtId,
        occurredOn,
        currency: "USD",
        principal: 100n,
        interest: 10n,
        fees: 2n,
        bookedInterest: 10n,
        bookedFees: 2n,
      },
    });
  }
  await h.t.run(async (ctx) => {
    const user = await ctx.db.get("users", h.bobId);
    if (!user) throw new Error("Missing test user");
    const balances = metered(ctx.db);
    const result = await debtBalances({ ...ctx, user, db: balances.db });
    expect(result.debts).toMatchObject([{ principal: 76000n, total: 76000n }]);
    expect(result.netWorthByCurrency).toEqual([
      { currency: "USD", amount: -102880n },
    ]);
    expect(balances.count()).toBe(2 + 2 * 60 + 2 * 241);
    const summary = metered(ctx.db);
    expect(await readBalanceSummary({ ...ctx, user, db: summary.db })).toEqual([
      {
        currency: "USD",
        available: -26880n,
        held: 0n,
        debt: 76000n,
        debtCount: 1,
        netWorth: -102880n,
      },
    ]);
    expect(summary.count()).toBe(1 + 2 + 2 * 60);
    const history = metered(ctx.db);
    const page = await debtHistory(
      { ...ctx, user, db: history.db },
      { debtId },
    );
    expect(page.movements).toHaveLength(24);
    expect(page.nextCursor).toBeTruthy();
    expect(history.count()).toBeLessThanOrEqual(1 + 24 * (1 + 4 + 2));
  });
}, 30000);
it("reads only asset months and the requested movement month at 1200 posts", async () => {
  const h = await setup();
  const accountId = await create(h);
  for (let i = 0; i < 1200; i++) {
    const date = "2026-" + String((i % 12) + 1).padStart(2, "0") + "-01";
    await postNew(h.asBob, expense(accountId, date));
    if (i !== 119 && i !== 1199) continue;
    await h.t.run(async (ctx) => {
      const balance = metered(ctx.db),
        month = metered(ctx.db);
      expect((await readBalances(balance.db, h.bobId))[0].balance).toBe(
        -100n * BigInt(i + 1),
      );
      expect(balance.count()).toBe(13);
      const user = await ctx.db.get("users", h.bobId);
      if (!user) throw new Error("Missing test user");
      const summary = metered(ctx.db);
      const rows = await readBalanceSummary({ ...ctx, user, db: summary.db });
      expect(rows).toMatchObject([{ available: -100n * BigInt(i + 1) }]);
      expect(summary.count()).toBe(14);
      const size = (i + 1) / 12;
      const savings = metered(ctx.db);
      const result = await readMonthlySavings(savings.db, h.bobId, {
        month: "2026-01",
        currency: "USD",
      });
      expect(result.total).toBe(-100n * BigInt(size));
      expect(savings.count()).toBe(size * 2 + 4);
      let cursor: string | null = null;
      let count = 0;
      do {
        const page = await readMonth(month.db, h.bobId, "2026-01", cursor);
        count += page.movements.length;
        cursor = page.nextCursor;
      } while (cursor);
      expect(count).toBe(size);
      const pageReads = 3 * size + 2 * Math.ceil(size / 8);
      expect(month.count()).toBe(pageReads);
      expect(
        await totalsIn(month.db, h.bobId, "2026-01").collect(),
      ).toHaveLength(2);
      expect(month.count()).toBe(pageReads + 2);
    });
  }
}, 60000);

it("shows each transfer leg in its own month", async () => {
  const h = await setup();
  const accountId = await create(h);
  const destinationId = await create(h, "manual");
  const money = { currency: "USD", amount: 500n };
  const sent = { occurredOn: "2026-01-31" },
    received = { occurredOn: "2026-02-01" };
  const id = await postNew(h.asBob, {
    kind: "transfer",
    accountId,
    destinationId,
    money,
    received: money,
    occurredOn: sent.occurredOn,
    receivedOn: received.occurredOn,
  });
  for (const leg of [received, sent]) {
    const month = leg.occurredOn.slice(0, 7);
    const page = await h.asBob.query(api.ledger.month, { month });
    expect(page.movements).toHaveLength(1);
    expect(page.movements[0].transaction.id).toBe(id);
    expect(page.movements[0].entries.map((e) => e.occurredOn)).toEqual([
      leg.occurredOn,
    ]);
  }
});
it("pages 2048 movements without duplicates under Convex limits", async () => {
  const h = await setup();
  const accountId = await create(h);
  for (let i = 0; i < 2048; i++) await postNew(h.asBob, expense(accountId));
  const ids = new Set<string>();
  let cursor: string | null = null;
  do {
    const result: Awaited<ReturnType<typeof readMonth>> = await h.asBob.query(
      api.ledger.month,
      { month: "2026-01", cursor },
    );
    for (const movement of result.movements) {
      expect(ids.has(movement.transaction.id)).toBe(false);
      ids.add(movement.transaction.id);
    }
    cursor = result.nextCursor;
  } while (cursor);
  expect(ids.size).toBe(2048);
  const savings = await h.asBob.query(api.ledger.monthlySavings, {
    month: "2026-01",
    currency: "USD",
  });
  expect(savings.total).toBe(-204800n);
}, 60000);
