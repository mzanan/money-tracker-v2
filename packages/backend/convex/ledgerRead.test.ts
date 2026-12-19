import { it, expect } from "vitest";
import { api } from "./_generated/api";
import { setup } from "./testing/harness.fixture";
import { seed, expense } from "./testing/ledger.fixture";
import { readBalances, readMonth } from "./model/ledgerRead";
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
      expect(
        (await readMonth(month.db, h.bobId, "2026-01")).movements,
      ).toHaveLength(size);
      expect(month.count()).toBe(3 * size + 2);
    });
  }
}, 60000);
