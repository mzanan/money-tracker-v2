import { raw } from "./testing/ledger.fixture";
import { expect, it } from "vitest";
import {
  crossCurrencyFlowLines,
  flowLines,
  transferLines,
  feeLines,
} from "@money-tracker/shared/ledger/builders";
import { storageScale as scaleOf } from "@money-tracker/shared/ledger/currencies";
import { api } from "./_generated/api";
import type { EditTarget } from "./model/ledgerWrite";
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
    await h.asBob.mutation(raw.post, { draft: data(lines) });
  for (const currency of ["VND", "USDT"])
    await h.asBob.mutation(raw.post, {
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
    await expect(h.asBob.mutation(raw.post, { draft: bad })).rejects.toThrow();
  }
  expect(
    await h.t.run((ctx) => ctx.db.query("ledgerTransactions").collect()),
  ).toHaveLength(0);
  await h.asBob.mutation(raw.post, { draft: pair(2n ** 53n - 1n) });
});
it("deduplicates imports, revises and removes across accounts and months", async () => {
  const h = await setup();
  await seed(h);
  await seed(h, "manual");
  const draft = {
    ...expense(),
    externalRefs: [{ origin: "bank", externalId: "42" }],
  };
  const id = await h.asBob.mutation(raw.post, { draft });
  expect(await h.asBob.mutation(raw.post, { draft })).toBe(id);
  await h.asBob.mutation(raw.replace, {
    id,
    expectedVersion: 1,
    draft: expense("manual", "2026-02-01"),
  });
  expect(await h.asBob.query(api.ledger.month, { month: "2026-01" })).toEqual({
    accounts: [],
    movements: [],
    nextCursor: null,
  });
  expect(
    await h.asBob.query(api.ledger.monthTotals, { month: "2026-02" }),
  ).toHaveLength(2);
  await h.asBob.mutation(api.ledger.remove, { id, expectedVersion: 2 });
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
  const targets: EditTarget[] = [];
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
    const index = random(targets.length),
      action = random(5);
    if (!targets.length || action < 2)
      targets.push({
        id: await h.asBob.mutation(raw.post, { draft }),
        expectedVersion: 1,
      });
    else if (action === 2)
      await h.asBob.mutation(api.ledger.remove, targets.splice(index, 1)[0]);
    else {
      const target = targets[index];
      await h.asBob.mutation(raw.replace, { ...target, draft });
      target.expectedVersion++;
    }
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
  const id = await h.asBob.mutation(raw.post, { draft });
  expect(await h.asAlice.mutation(raw.post, { draft })).not.toBe(id);
  const before = await h.asBob.query(api.ledger.month, { month: "2026-01" });
  await expect(
    h.asBob.mutation(raw.replace, {
      id,
      expectedVersion: 1,
      draft: expense("missing"),
    }),
  ).rejects.toThrow("Unknown account");
  expect(await h.asBob.query(api.ledger.month, { month: "2026-01" })).toEqual(
    before,
  );
  expect(
    await h.t.run((ctx) => ctx.db.query("ledgerRevisions").collect()),
  ).toEqual([]);
});

function pair(amount: bigint, date = day) {
  const draft = expense("wise", date);
  draft.lines[0].amount = -amount;
  draft.lines[1].amount = amount;
  return draft;
}
const max = BigInt(Number.MAX_SAFE_INTEGER);
it("returns exact balances beyond safe Number precision across months", async () => {
  const h = await setup();
  await seed(h);
  for (const draft of [pair(max), pair(2n, "2026-02-01")])
    await h.asBob.mutation(raw.post, { draft });
  expect((await h.asBob.query(api.ledger.balances, {}))[0].balance).toBe(
    -max - 2n,
  );
});
it("nets all reversals and additions before checking the final total", async () => {
  const h = await setup();
  await seed(h);
  const draft = pair(-1n);
  draft.lines.push(...pair(1n).lines);
  const id = await h.asBob.mutation(raw.post, { draft });
  await h.asBob.mutation(raw.post, { draft: pair(max) });
  await h.asBob.mutation(raw.replace, { id, expectedVersion: 1, draft });
  await h.asBob.mutation(api.ledger.remove, { id, expectedVersion: 2 });
  expect((await h.asBob.query(api.ledger.balances, {}))[0].balance).toBe(-max);
});
it("rejects partial replays regardless of reference order", async () => {
  const h = await setup();
  await seed(h);
  const post = (...ids: string[]) =>
    h.asBob.mutation(raw.post, {
      draft: {
        ...expense(),
        externalRefs: ids.map((externalId) => ({ origin: "bank", externalId })),
      },
    });
  const id = await post("a");
  await expect(post("a", "b")).rejects.toThrow(/partial/i);
  await expect(post("b", "a")).rejects.toThrow(/partial/i);
  expect(await post("a")).toBe(id);
  expect((await h.asBob.query(api.ledger.balances, {}))[0].balance).toBe(-100n);
});
it.each([
  ["timestamp", { occurredAt: "2026-02-30T10:00:00Z" }],
  ["reminder", { recurringId: "missing" }],
  ["oversized revision", { note: '"'.repeat(550000) }],
] as const)(
  "rejects an invalid %s on post and replace without affecting prior state",
  async (_, fields) => {
    const h = await setup();
    await seed(h);
    const draft = { ...expense(), ...fields };
    await expect(h.asBob.mutation(raw.post, { draft })).rejects.toThrow();
    const id = await h.asBob.mutation(raw.post, { draft: expense() });
    await expect(
      h.asBob.mutation(raw.replace, { id, expectedVersion: 1, draft }),
    ).rejects.toThrow();
    expect(
      await h.t.run((ctx) => ctx.db.query("ledgerRevisions").collect()),
    ).toEqual([]);
    await h.asBob.mutation(api.ledger.remove, { id, expectedVersion: 1 });
    expect(
      await h.t.run((ctx) => ctx.db.query("ledgerTransactions").collect()),
    ).toEqual([]);
  },
);
it("rejects inherited currency names even on system accounts", async () => {
  const h = await setup();
  const draft = expense();
  draft.lines.forEach(
    (line, i) =>
      (line.account = {
        kind: i ? "income" : "expense",
        key: "uncategorized",
        currency: "constructor",
      }),
  );
  await expect(h.asBob.mutation(raw.post, { draft })).rejects.toThrow(/scale/);
});

it("rolls back a write that exceeds the combined signed 64-bit balance", async () => {
  const h = await setup();
  const accountId = await seed(h);
  const limit = (1n << 63n) - 1n;
  await h.t.run((ctx) =>
    ctx.db.insert("accountMonthTotals", {
      accountId,
      userId: h.bobId,
      currency: "USD",
      month: "2025-12",
      sum: limit,
      count: 1025,
    }),
  );
  await expect(
    h.asBob.mutation(raw.post, { draft: pair(-1n) }),
  ).rejects.toThrow("Total exceeds int64");
  expect((await h.asBob.query(api.ledger.balances, {}))[0].balance).toBe(limit);
  expect(
    await h.t.run((ctx) => ctx.db.query("ledgerTransactions").collect()),
  ).toEqual([]);
});
it("creates only named system accounts from the shared catalog", async () => {
  const h = await setup();
  await seed(h);
  const draft = expense();
  draft.lines[1].account.key = "missing";
  await expect(h.asBob.mutation(raw.post, { draft })).rejects.toThrow(
    "Unknown account",
  );
  await h.asBob.mutation(raw.post, { draft: expense() });
  const accounts = await h.t.run((ctx) =>
    ctx.db.query("ledgerAccounts").collect(),
  );
  expect(accounts.map((row) => row.name)).toEqual(["wise", "Uncategorized"]);
});
