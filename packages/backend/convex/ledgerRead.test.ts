import { transferLines } from "@money-tracker/shared/ledger/builders";
import { storageScale } from "@money-tracker/shared/ledger/currencies";
import { data } from "./testing/ledger.fixture";
import { it, expect } from "vitest";
import { api } from "./_generated/api";
import { setup } from "./testing/harness.fixture";
import { seed, expense } from "./testing/ledger.fixture";
import { readBalances, readMonth, totalsIn } from "./model/ledgerRead";
import type { QueryCtx } from "./_generated/server";

function metered(db: QueryCtx["db"]) {
  let reads = 0;
  function wrap<T extends object>(value: T): T {
    return new Proxy(value, {
      get(target, key) {
        const fn = Reflect.get(target, key);
        if (typeof fn !== "function") return fn;
        return (...args: unknown[]) => {
          const result = fn.apply(target, args);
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
          return wrap(result);
        };
      },
    });
  }
  return { db: wrap(db), count: () => reads };
}
it("reads only asset months and the requested movement month at 1200 posts", async () => {
  const h = await setup();
  await seed(h);
  for (let i = 0; i < 1200; i++) {
    const date = "2026-" + String((i % 12) + 1).padStart(2, "0") + "-01";
    await h.asBob.mutation(api.ledger.post, { draft: expense("wise", date) });
    if (i !== 119 && i !== 1199) continue;
    await h.t.run(async (ctx) => {
      const balance = metered(ctx.db),
        month = metered(ctx.db);
      expect((await readBalances(balance.db, h.bobId))[0].balance).toBe(
        -100n * BigInt(i + 1),
      );
      expect(balance.count()).toBe(13);
      const size = (i + 1) / 12;
      let cursor: string | null = null;
      let count = 0;
      do {
        const page = await readMonth(month.db, h.bobId, "2026-01", cursor);
        count += page.movements.length;
        cursor = page.nextCursor;
      } while (cursor);
      expect(count).toBe(size);
      expect(month.count()).toBe(3 * size);
      expect(
        await totalsIn(month.db, h.bobId, "2026-01").collect(),
      ).toHaveLength(2);
      expect(month.count()).toBe(3 * size + 2);
    });
  }
}, 60000);

it("shows each transfer leg in its own month", async () => {
  const h = await setup();
  await seed(h);
  await seed(h, "manual");
  const money = { currency: "USD", amount: 5 };
  const sent = { source: "wise", money, occurredOn: "2026-01-31" };
  const received = { source: "manual", money, occurredOn: "2026-02-01" };
  const lines = transferLines({ sent, received, scaleOf: storageScale });
  const id = await h.asBob.mutation(api.ledger.post, {
    draft: data(lines, sent.occurredOn),
  });
  for (const leg of [received, sent]) {
    const month = leg.occurredOn.slice(0, 7);
    const page = await h.asBob.query(api.ledger.month, { month });
    expect(page.movements).toHaveLength(1);
    expect(page.movements[0].transaction._id).toBe(id);
    expect(page.movements[0].entries.map((e) => e.occurredOn)).toEqual([
      leg.occurredOn,
    ]);
  }
});
it("pages 2048 movements without duplicates under Convex limits", async () => {
  const h = await setup();
  await seed(h);
  for (let i = 0; i < 2048; i++)
    await h.asBob.mutation(api.ledger.post, { draft: expense() });
  const ids = new Set<string>();
  let cursor: string | null = null;
  do {
    const result: Awaited<ReturnType<typeof readMonth>> = await h.asBob.query(
      api.ledger.month,
      { month: "2026-01", cursor },
    );
    for (const movement of result.movements) {
      expect(ids.has(movement.transaction._id)).toBe(false);
      ids.add(movement.transaction._id);
    }
    cursor = result.nextCursor;
  } while (cursor);
  expect(ids.size).toBe(2048);
}, 60000);
