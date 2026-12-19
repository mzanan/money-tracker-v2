import { expect, it } from "vitest";
import {
  crossCurrencyFlowLines,
  flowLines,
  transferLines,
  feeLines,
} from "@money-tracker/shared/ledger/builders";
import { storageScale as scaleOf } from "@money-tracker/shared/ledger/currencies";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { setup } from "./testing/harness.fixture";
import { expense, data, day, seed } from "./testing/ledger.fixture";

it("posts income, transfer, exchange and withdrawal with fee in minor units", async () => {
  const h = await setup();
  await seed(h);
  await seed(h, "manual");
  await seed(h, "wise", "USDT");
  await seed(h, "wise", "VND");
  await h.t.run((ctx) =>
    ctx.db.insert("cryptoAssets", { code: "USDT", name: "Tether", scale: 6 }),
  );
  const money = { currency: "USD", amount: 5 },
    sent = { source: "wise", money, occurredOn: day },
    received = { ...sent, source: "manual" };
  for (const lines of [
    flowLines({ ...sent, kind: "income", scaleOf }),
    transferLines({ sent, received, scaleOf }),
    crossCurrencyFlowLines({
      ...sent,
      kind: "expense",
      charged: money,
      spent: { amount: 125000, currency: "VND" },
      scaleOf,
    }),
    [
      ...transferLines({ sent, received, role: "withdrawal", scaleOf }),
      ...feeLines("wise", { currency: "USD", amount: 0.5 }, day, scaleOf),
    ],
  ])
    await h.asBob.mutation(api.ledger.post, { draft: data(lines) });
  for (const currency of ["VND", "USDT"])
    await h.asBob.mutation(api.ledger.post, {
      draft: expense("wise", day, currency),
    });
  const rows = await h.asBob.query(api.ledger.balances, {});
  expect(rows.map((r) => r.balance).sort()).toEqual(
    [-1050n, 1000n, -1n, -1000000n].sort(),
  );
});
it("rejects malformed drafts atomically and accepts the largest safe amount", async () => {
  const h = await setup();
  await seed(h);
  await seed(h, "alice", "USD", h.aliceId);
  const draft = expense();
  const pair = (amount: bigint) => ({
    ...draft,
    lines: draft.lines.map((line, i) => ({
      ...line,
      amount: i ? amount : -amount,
    })),
  });
  for (const bad of [
    expense("alice"),
    expense("wise", day, "EUR"),
    expense("wise", "2026-02-30"),
    pair(0n),
    pair(2n ** 53n),
    { ...draft, lines: draft.lines.slice(1) },
    { ...draft, lines: [draft.lines[0], { ...draft.lines[1], amount: 99n }] },
  ]) {
    await expect(
      h.asBob.mutation(api.ledger.post, { draft: bad }),
    ).rejects.toThrow();
  }
  expect(
    await h.t.run((ctx) => ctx.db.query("ledgerTransactions").collect()),
  ).toHaveLength(0);
  await h.asBob.mutation(api.ledger.post, { draft: pair(2n ** 53n - 1n) });
});
it("deduplicates imports, revises and removes across accounts and months", async () => {
  const h = await setup();
  await seed(h);
  await seed(h, "manual");
  const draft = {
    ...expense(),
    externalRefs: [{ origin: "bank", externalId: "42" }],
  };
  const id = await h.asBob.mutation(api.ledger.post, { draft });
  expect(await h.asBob.mutation(api.ledger.post, { draft })).toBe(id);
  await h.asBob.mutation(api.ledger.replace, {
    id,
    draft: expense("manual", "2026-02-01"),
  });
  expect(await h.asBob.query(api.ledger.month, { month: "2026-01" })).toEqual({
    movements: [],
    totals: [],
  });
  expect(
    (await h.asBob.query(api.ledger.month, { month: "2026-02" })).totals,
  ).toHaveLength(2);
  await h.asBob.mutation(api.ledger.remove, { id });
  await h.t.run(async (ctx) => {
    expect(await ctx.db.query("ledgerRevisions").collect()).toHaveLength(2);
    expect(await ctx.db.query("accountMonthTotals").collect()).toEqual([]);
    expect(await ctx.db.query("ledgerExternalIds").collect()).toEqual([]);
  });
});
it("matches full recomputation after 500 seeded operations", async () => {
  const h = await setup();
  await seed(h);
  await seed(h, "manual");
  const ids: Id<"ledgerTransactions">[] = [];
  let state = 42;
  const random = (n: number) =>
    Math.floor(
      ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32) * n,
    );
  for (let i = 0; i < 500; i++) {
    const draft = expense(
      random(2) ? "wise" : "manual",
      "2026-0" + (1 + random(9)) + "-12",
      "USD",
      random(500) + 1,
    );
    const index = random(ids.length),
      action = random(5);
    if (!ids.length || action < 2)
      ids.push(await h.asBob.mutation(api.ledger.post, { draft }));
    else if (action === 2)
      await h.asBob.mutation(api.ledger.remove, {
        id: ids.splice(index, 1)[0],
      });
    else await h.asBob.mutation(api.ledger.replace, { id: ids[index], draft });
  }
  await h.t.run(async (ctx) => {
    const expected = new Map<string, { count: number; sum: bigint }>();
    for (const row of await ctx.db.query("ledgerEntries").collect()) {
      const key = row.accountId + row.occurredOn.slice(0, 7);
      const value = expected.get(key) ?? { count: 0, sum: 0n };
      value.sum += row.amount;
      value.count++;
      expected.set(key, value);
    }
    const totals = await ctx.db.query("accountMonthTotals").collect();
    expect(totals).toHaveLength(expected.size);
    for (const row of totals)
      expect(expected.get(row.accountId + row.month)).toEqual({
        sum: row.sum,
        count: row.count,
      });
  });
}, 60000);

it("rolls back failed replacements and scopes external references to the owner", async () => {
  const h = await setup();
  await seed(h);
  await seed(h, "wise", "USD", h.aliceId);
  const draft = {
    ...expense(),
    externalRefs: [{ origin: "import", externalId: "a" }],
  };
  const id = await h.asBob.mutation(api.ledger.post, { draft });
  expect(await h.asAlice.mutation(api.ledger.post, { draft })).not.toBe(id);
  const before = await h.asBob.query(api.ledger.month, { month: "2026-01" });
  await expect(
    h.asBob.mutation(api.ledger.replace, { id, draft: expense("missing") }),
  ).rejects.toThrow("Unknown account");
  expect(await h.asBob.query(api.ledger.month, { month: "2026-01" })).toEqual(
    before,
  );
  expect(
    await h.t.run((ctx) => ctx.db.query("ledgerRevisions").collect()),
  ).toEqual([]);
});
