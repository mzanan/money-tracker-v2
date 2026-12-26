import { it, expect, vi, afterEach } from "vitest";
import { storageScale } from "@money-tracker/shared/ledger/currencies";
import { buildMovements } from "@money-tracker/shared/ledger/movements";
import { periodTotals } from "@money-tracker/shared/ledger/scope";
import { api, internal } from "./_generated/api";
import { setup } from "./testing/harness.fixture";
import { opening, split } from "./testing/isolation/debts.fixture";
import { expense, postNew, raw, seed } from "./testing/ledger.fixture";
afterEach(() => {
  vi.useRealTimers();
});

it.each([
  { count: 50, bytes: 180_000 },
  { count: 51, bytes: 360_000 },
])(
  "finishes hourly and weekly checks for $count expenses with $bytes-byte notes",
  async ({ count, bytes }) => {
    vi.useFakeTimers();
    const { t, asBob } = await setup();
    const accountId = await asBob.mutation(api.ledger.createAccount, {
      name: "Wise",
      currencies: [],
    });
    const note = "x".repeat(bytes);
    for (let i = 0; i < count; i++)
      await postNew(asBob, {
        kind: "expense",
        accountId,
        money: { amount: 1000n, currency: "USD" },
        occurredOn: "2026-01-31",
        note,
      });
    const marks = () => t.run(({ db }) => db.query("reconcileMarks").collect());
    expect(await marks()).toHaveLength(1);
    for (const check of [
      internal.model.reconcile.incremental,
      internal.model.reconcile.weekly,
    ]) {
      await t.mutation(check, {});
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      expect(await marks()).toEqual([]);
      expect(
        await t.run(({ db }) => db.query("reconcileFindings").collect()),
      ).toEqual([]);
      const jobs = await t.run(({ db }) =>
        db.system.query("_scheduled_functions").collect(),
      );
      expect(jobs.filter((job) => job.state.kind !== "success")).toEqual([]);
      expect((await asBob.query(api.ledger.balances, {}))[0].balance).toBe(
        -1000n * BigInt(count),
      );
    }
  },
);

it("reconciles shared fees after correcting a purchase and reversing an earlier debt payment", async () => {
  vi.useFakeTimers();
  const { t, asAlice: user } = await setup();
  const accountId = await user.mutation(api.ledger.createAccount, {
    name: "Cash",
    currencies: ["USD"],
  });
  const usd = (amount: bigint) => ({ currency: "USD", amount });
  await postNew(user, {
    kind: "opening",
    accountId,
    occurredOn: opening.input.occurredOn,
    money: usd(100000n),
  });
  const { debtId } = await user.mutation(api.debts.open, {
    ...opening,
    input: { ...opening.input, interest: 1500n, fees: 300n },
  });
  const purchaseInput = {
    kind: "expense" as const,
    accountId,
    occurredOn: split.occurredOn,
    money: usd(1400n),
    fee: usd(100n),
  };
  const purchase = await postNew(user, purchaseInput);
  const pay = (
    submissionId: string,
    bookedInterest: bigint,
    bookedFees: bigint,
  ) =>
    user.mutation(api.debts.pay, {
      submissionId,
      input: { ...split, debtId, accountId, bookedInterest, bookedFees },
    });
  const first = await pay("first", 1000n, 200n);
  const second = await pay("second", 500n, 100n);
  async function check(kind: "incremental" | "weekly") {
    await t.mutation(internal.model.reconcile[kind], {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    await t.run(async ({ db }) => {
      expect(await db.query("reconcileFindings").collect()).toEqual([]);
      expect(await db.query("reconcileMarks").collect()).toEqual([]);
    });
    const { debts, netWorthByCurrency } = await user.query(
      api.debts.balances,
      {},
    );
    const [cash] = await user.query(api.ledger.balances, {});
    const month = await user.query(api.ledger.month, { month: "2026-02" });
    const rows = buildMovements(month, storageScale);
    return {
      cash: cash.balance,
      debt: debts[0],
      worth: netWorthByCurrency[0].amount,
      expenseUsd: periodTotals(rows, "all", "USD", {}).expense,
    };
  }
  expect(await check("incremental")).toMatchObject({
    cash: 68500n,
    debt: { principal: 76000n, total: 76000n },
    worth: -7500n,
    expenseUsd: 57,
  });
  await user.mutation(api.ledger.replace, {
    id: purchase,
    expectedVersion: 1,
    operation: { ...purchaseInput, money: usd(2200n), fee: usd(300n) },
  });
  await user.mutation(api.ledger.remove, { id: first, expectedVersion: 1 });
  expect(await pay("second", 500n, 100n)).toBe(second);
  expect(await check("weekly")).toMatchObject({
    cash: 82500n,
    debt: { principal: 88000n, interest: 1000n, fees: 200n, total: 89200n },
    worth: -6700n,
    expenseUsd: 49,
  });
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

it.each(["missing", "duplicate", "wrong month"])(
  "reports a %s movement marker without rewriting the entries",
  async (problem) => {
    vi.useFakeTimers();
    const h = await setup();
    await seed(h);
    const id = await h.asBob.mutation(raw.post, { draft: expense() });
    const entries = () =>
      h.t.run(({ db }) => db.query("ledgerEntries").collect());
    const originals = await entries();
    const row = originals.find((e) =>
      problem === "duplicate" ? !e.movementMonth : !!e.movementMonth,
    )!;
    const movementMonth =
      problem === "missing"
        ? null
        : problem === "duplicate"
          ? "2026-01"
          : "2026-02";
    await h.t.run(({ db }) =>
      db.patch("ledgerEntries", row._id, { movementMonth }),
    );
    const damaged = await entries();
    const run = async () => {
      await h.t.mutation(internal.model.reconcile.weekly, {});
      await h.t.finishAllScheduledFunctions(vi.runAllTimers);
    };
    const issues = () =>
      h.t.run(({ db }) => db.query("reconcileFindings").collect());
    await run();
    await run();
    expect(await issues()).toEqual([
      expect.objectContaining({ check: "movementMonth", detail: id }),
    ]);
    expect(await entries()).toEqual(damaged);
    await h.t.run(({ db }) =>
      db.patch("ledgerEntries", row._id, { movementMonth: row.movementMonth }),
    );
    await run();
    expect((await issues())[0].resolvedAt).toBeDefined();
  },
);
