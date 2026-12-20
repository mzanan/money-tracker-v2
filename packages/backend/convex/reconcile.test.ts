import { raw } from "./testing/ledger.fixture";
import { it, expect, vi, afterEach } from "vitest";
import { api, internal } from "./_generated/api";
import { setup } from "./testing/harness.fixture";
import { expense, seed } from "./testing/ledger.fixture";
afterEach(() => {
  vi.useRealTimers();
});
it("repairs totals, reports imbalance without changing entries, and sweeps unmarked months", async () => {
  vi.useFakeTimers();
  const h = await setup();
  await seed(h);
  await h.asBob.mutation(raw.post, { draft: expense() });
  async function run(weekly = false) {
    await h.t.mutation(
      weekly
        ? internal.model.reconcile.weekly
        : internal.model.reconcile.incremental,
      {},
    );
    await h.t.finishAllScheduledFunctions(vi.runAllTimers);
  }
  const total = await h.t.run((ctx) =>
    ctx.db.query("accountMonthTotals").first(),
  );
  if (!total) throw new Error("Missing total");
  await h.t.run((ctx) =>
    ctx.db.patch("accountMonthTotals", total._id, { sum: 42n }),
  );
  await run();
  expect(
    await h.t.run((ctx) => ctx.db.get("accountMonthTotals", total._id)),
  ).toEqual(total);
  await run();
  expect(
    await h.t.run((ctx) => ctx.db.query("reconcileMarks").collect()),
  ).toEqual([]);
  const id = await h.t.run(async (ctx) => {
    const entry = await ctx.db.query("ledgerEntries").first();
    if (!entry) throw new Error("Missing entry");
    await ctx.db.patch("ledgerEntries", entry._id, { amount: 77n });
    return entry._id;
  });
  await run(true);
  await h.t.run(async (ctx) => {
    expect((await ctx.db.get("ledgerEntries", id))?.amount).toBe(77n);
    expect(
      (await ctx.db.query("reconcileFindings").collect()).map(
        (row) => row.check,
      ),
    ).toContain("balance");
  });
});

it("keeps existing totals when a reference is broken and stops stale repairs", async () => {
  vi.useFakeTimers();
  const h = await setup();
  const accountId = await seed(h);
  for (let i = 0; i < 52; i++)
    await h.asBob.mutation(raw.post, { draft: expense() });
  await h.t.mutation(internal.model.reconcile.incremental, {});
  await h.asBob.mutation(raw.post, { draft: expense() });
  await h.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(
    await h.t.run((ctx) => ctx.db.query("reconcileMarks").collect()),
  ).toHaveLength(1);
  await h.t.run(async (ctx) => {
    const entry = await ctx.db
      .query("ledgerEntries")
      .withIndex("by_user_account_day", (q) =>
        q.eq("userId", h.bobId).eq("accountId", accountId),
      )
      .first();
    if (!entry) throw new Error("Missing entry");
    await ctx.db.patch("ledgerEntries", entry._id, { currency: "EUR" });
  });
  await h.t.mutation(internal.model.reconcile.incremental, {});
  await h.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect((await h.asBob.query(api.ledger.balances, {}))[0].balance).toBe(
    -5300n,
  );
  expect(
    (await h.t.run((ctx) => ctx.db.query("reconcileFindings").collect())).map(
      (row) => row.check,
    ),
  ).toContain("reference");
});

it("keeps one finding per imbalance and resolves it on recovery", async () => {
  vi.useFakeTimers();
  const h = await setup();
  await seed(h);
  await h.asBob.mutation(raw.post, { draft: expense() });
  const entry = await h.t.run((ctx) => ctx.db.query("ledgerEntries").first());
  if (!entry) throw new Error("Missing entry");
  async function run() {
    await h.t.mutation(internal.model.reconcile.incremental, {});
    await h.t.finishAllScheduledFunctions(vi.runAllTimers);
  }
  const findings = async () =>
    (
      await h.t.run((ctx) => ctx.db.query("reconcileFindings").collect())
    ).filter((row) => row.check === "balance");
  await h.t.run((ctx) =>
    ctx.db.patch("ledgerEntries", entry._id, { amount: 51n }),
  );
  for (let i = 0; i < 3; i++) await run();
  expect(await findings()).toHaveLength(1);
  expect((await findings())[0].resolvedAt).toBeUndefined();
  await h.t.run((ctx) =>
    ctx.db.patch("ledgerEntries", entry._id, { amount: entry.amount }),
  );
  await run();
  expect((await findings())[0].resolvedAt).toBeDefined();
});
