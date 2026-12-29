import { CURRENCY_CODES } from "@money-tracker/shared/ledger/currencies";
import { expect, it } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { setup, type Harness } from "./testing/harness.fixture";
import { day, postNew } from "./testing/ledger.fixture";

const money = (amount: bigint, currency = "USD") => ({ amount, currency });
const trip = {
  name: "Trip",
  icon: "plane",
  target: money(10000n),
  submissionId: "trip",
  dueOn: day,
};
const wise = { name: "Wise", currencies: [] };
const nextDay = "2026-01-13";

async function fixture() {
  const { asAlice: user, asBob, t, aliceId } = await setup();
  const accountId = await user.mutation(api.ledger.createAccount, wise);
  const goalId = await user.mutation(api.goals.create, trip);
  const create = (name: string, currency = "USD") =>
    user.mutation(api.goals.create, {
      ...trip,
      name,
      submissionId: name,
      target: money(10000n, currency),
    });
  const post = (
    amount: bigint,
    kind: "opening" | "expense" | "income" = "opening",
    currency = "USD",
    source = accountId,
  ) =>
    postNew(user, {
      kind,
      accountId: source,
      occurredOn: day,
      money: money(amount, currency),
    });
  const reserve = (
    amount: bigint,
    expectedVersion = 1,
    id = goalId,
    currency = "USD",
    source = accountId,
  ) =>
    user.mutation(api.goals.setAllocation, {
      goalId: id,
      accountId: source,
      expectedVersion,
      money: money(amount, currency),
    });
  const list = (today = day) => user.query(api.goals.list, { today });
  const goal = async (id: Id<"savingsGoals"> = goalId, today = day) =>
    (await list(today)).goals.find((g) => g.id === id)!;
  const rate = (date: string, quoteMinor: bigint, baseMinor = 100n) =>
    t.run(({ db }) =>
      db.insert("fxQuotes", {
        base: "EUR",
        quote: "USD",
        day: date,
        baseMinor,
        quoteMinor,
      }),
    );
  return {
    t,
    aliceId,
    user,
    asBob,
    goalId,
    accountId,
    create,
    post,
    reserve,
    list,
    goal,
    rate,
  };
}

it("values a trip across accounts and currencies without losing progress when today's quote is missing or ambiguous", async () => {
  const { user, accountId, goalId, post, reserve, rate, goal, list } =
    await fixture();
  const cash = await user.mutation(api.ledger.createAccount, {
    ...wise,
    name: "Cash",
  });
  await post(5000n);
  await post(4000n, "opening", "EUR", cash);
  await reserve(5000n);
  await reserve(4000n, 2, goalId, "EUR", cash);
  await rate(nextDay, 110n);
  const allocations = [
    { accountId, money: money(5000n) },
    { accountId: cash, money: money(4000n, "EUR") },
  ];
  expect(await goal()).toMatchObject({
    status: "missingRate",
    hasContributions: true,
    quoteDates: [],
    total: null,
    reached: null,
    allocations,
    byCurrency: [money(4000n, "EUR"), money(5000n)],
    missingRates: [{ currency: "EUR", occurredOn: day }],
  });
  await rate("2026-01-11", 130n);
  expect(await goal()).toMatchObject({
    status: "stale",
    total: 10200n,
    quoteDates: [{ from: "EUR", to: "USD", day: "2026-01-11" }],
    reached: true,
    allocations,
  });
  await rate(day, 125n);
  expect(await goal()).toMatchObject({
    status: "estimated",
    quoteDates: [{ from: "EUR", to: "USD", day }],
    total: 10000n,
    reached: true,
    overdue: false,
    allocations,
  });
  expect(await goal(goalId, nextDay)).toMatchObject({
    total: 9400n,
    reached: false,
    overdue: true,
    allocations,
  });
  expect((await list()).sources).toHaveLength(2);
  await rate(day, 125n);
  expect(await goal()).toMatchObject({
    status: "stale",
    total: 10200n,
    quoteDates: [{ from: "EUR", to: "USD", day: "2026-01-11" }],
    allocations,
  });
});

it("lets the owner resolve a shortfall in steps without a second expense or a change to net worth", async () => {
  const { user, goalId, create, post, reserve, list, goal } = await fixture();
  const laptop = await create("Laptop");
  await post(10000n);
  const totals = () =>
    Promise.all([
      user.query(api.ledger.balanceSummary, {}),
      user.query(api.ledger.monthlySavings, {
        month: "2026-01",
        currency: "USD",
      }),
      user.query(api.ledger.balances, {}),
    ]);
  const before = await totals();
  await reserve(5000n);
  await reserve(5000n, 1, laptop);
  expect(await totals()).toEqual(before);
  await post(2000n, "expense");
  const after = await totals();
  expect(after[0]).toMatchObject([{ netWorth: 8000n }]);
  expect(after[1].total).toBe(-2000n);
  const { goals, sources } = await list();
  expect(sources).toMatchObject([
    { balance: 8000n, reserved: 10000n, assignable: 0n, shortfall: 2000n },
  ]);
  for (const row of goals)
    expect(row).toMatchObject({
      status: "shortfall",
      total: null,
      allocations: [{ money: money(5000n) }],
    });
  await reserve(4000n, 2);
  expect((await list()).sources[0].shortfall).toBe(1000n);
  await reserve(3000n, 3, goalId);
  expect((await goal()).total).toBe(3000n);
  expect((await goal(laptop)).total).toBe(5000n);
  expect(await totals()).toEqual(after);
  await post(10000n, "income");
  expect((await goal()).total).toBe(3000n);
  expect((await list()).sources[0].assignable).toBe(10000n);
});

it("keeps one reservation per source and rejects concurrent overspending and stale edits", async () => {
  const { goalId, post, reserve, create, list } = await fixture();
  const laptop = await create("Laptop");
  await post(10000n);
  const results = await Promise.allSettled([
    reserve(8000n),
    reserve(5000n, 1, laptop),
  ]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  const id = results[0].status === "fulfilled" ? goalId : laptop;
  await expect(reserve(3000n, 1, id)).rejects.toThrow("STALE_VERSION");
  await reserve(8000n, 2, id);
  const other = id === goalId ? laptop : goalId;
  await expect(reserve(5000n, 1, other)).rejects.toThrow("INSUFFICIENT_FUNDS");
  await reserve(2000n, 1, other);
  expect((await list()).sources).toMatchObject([
    { reserved: 10000n, assignable: 0n, shortfall: 0n },
  ]);
});

it("treats a missing source differently from zero, supports releasing it and never reports a negative balance as reserved", async () => {
  const { user, goalId, post, reserve, goal, list } = await fixture();
  expect(await goal()).toMatchObject({
    status: "exact",
    hasContributions: false,
    total: 0n,
    reached: false,
    overdue: false,
    allocations: [],
  });
  expect((await goal(goalId, nextDay)).overdue).toBe(true);
  await expect(reserve(1n)).rejects.toThrow("UNKNOWN_BALANCE");
  const id = await post(5000n);
  await reserve(5000n);
  await user.mutation(api.ledger.remove, { id, expectedVersion: 1 });
  expect(await goal(goalId, nextDay)).toMatchObject({
    status: "unknownBalance",
    total: null,
    reached: null,
    overdue: null,
  });
  expect((await list()).sources).toMatchObject([
    { balance: null, assignable: null, shortfall: null },
  ]);
  await post(1000n, "income");
  await post(1000n, "expense");
  expect((await list()).sources).toMatchObject([
    { balance: 0n, assignable: 0n, shortfall: 5000n },
  ]);
  await post(2000n, "expense");
  expect((await list()).sources).toMatchObject([
    { balance: -2000n, assignable: 0n, shortfall: 5000n },
  ]);
  await reserve(0n, 2);
  expect(await goal()).toMatchObject({ total: 0n, allocations: [] });
});

it("does not borrow coverage across currencies and rounds only once per currency including inverse quotes", async () => {
  const { user, goalId, post, create, reserve, rate, goal } = await fixture();
  const cash = await user.mutation(api.ledger.createAccount, {
    ...wise,
    name: "Cash",
  });
  await post(10000n);
  await post(1n, "opening", "EUR");
  await post(1n, "opening", "EUR", cash);
  await expect(reserve(2n, 1, goalId, "EUR")).rejects.toThrow(
    "INSUFFICIENT_FUNDS",
  );
  await reserve(1n, 1, goalId, "EUR");
  await reserve(1n, 2, goalId, "EUR", cash);
  const other = await create("Laptop", "EUR");
  await reserve(1n, 1, other);
  await rate(day, 50n);
  expect(await goal()).toMatchObject({
    total: 1n,
    byCurrency: [money(2n, "EUR")],
  });
  expect((await goal(other)).total).toBe(2n);
  await rate(nextDay, 0n);
  expect(await goal(goalId, nextDay)).toMatchObject({
    status: "stale",
    total: 1n,
    quoteDates: [{ from: "EUR", to: "USD", day }],
  });
});

it("preserves prior allocations on archive, excludes held funds and permits manual release", async () => {
  const { user, accountId, post, reserve, goal, list } = await fixture();
  await post(10000n);
  await reserve(5000n);
  await user.mutation(api.ledger.setAccountArchived, {
    id: accountId,
    expectedVersion: 1,
    archived: true,
  });
  expect((await goal()).total).toBe(5000n);
  expect((await list()).sources[0]).toMatchObject({
    archived: true,
    assignable: 0n,
    shortfall: 0n,
  });
  await expect(reserve(5001n, 2)).rejects.toThrow("INSUFFICIENT_FUNDS");
  await reserve(4000n, 2);
  await user.mutation(api.ledger.setAccountArchived, {
    id: accountId,
    expectedVersion: 2,
    archived: false,
  });
  await user.mutation(api.ledger.updateAccount, {
    ...wise,
    id: accountId,
    expectedVersion: 3,
    hold: { purpose: "deposit", expectedOn: null },
  });
  expect((await list()).sources[0]).toMatchObject({
    held: true,
    assignable: 0n,
    shortfall: 4000n,
  });
  await expect(reserve(5000n, 3)).rejects.toThrow("INSUFFICIENT_FUNDS");
  await reserve(0n, 3);
  expect((await goal()).total).toBe(0n);
});

it("isolates same-name goals, submission keys and balances even when the other account ID is known", async () => {
  const { user, asBob, goalId, reserve, goal, list } = await fixture();
  const bobGoal = await asBob.mutation(api.goals.create, trip);
  expect(bobGoal).not.toBe(goalId);
  const accountId = await asBob.mutation(api.ledger.createAccount, wise);
  await postNew(asBob, {
    kind: "opening",
    accountId,
    money: money(10000n),
    occurredOn: day,
  });
  await expect(reserve(1n, 1, goalId, "USD", accountId)).rejects.toThrow(
    "Not found",
  );
  await expect(reserve(1n, 1, bobGoal)).rejects.toThrow("Not found");
  expect((await list()).sources).toEqual([]);
  expect((await goal()).total).toBe(0n);
  expect(await user.mutation(api.goals.create, trip)).toBe(goalId);
});

it("rejects conflicts, invalid targets, dates and allocations without modifying the jar", async () => {
  const { user, goalId, goal, reserve, list } = await fixture();
  const create = (changes: Partial<typeof trip>) =>
    user.mutation(api.goals.create, { ...trip, ...changes });
  await expect(create({ name: "Changed" })).rejects.toThrow(
    "SUBMISSION_CONFLICT",
  );
  await expect(create({ submissionId: "" })).rejects.toThrow(
    "INVALID_SUBMISSION_ID",
  );
  await expect(create({ target: money(0n) })).rejects.toThrow("Invalid goal");
  await expect(create({ target: money(-1n) })).rejects.toThrow("Invalid goal");
  await expect(create({ target: money(10n, "X") })).rejects.toThrow(
    "storage scale",
  );
  await expect(create({ dueOn: "2026-02-29" })).rejects.toThrow(
    "Invalid due date",
  );
  await expect(list("2026-02-29")).rejects.toThrow("Invalid valuation date");
  await expect(reserve(-1n)).rejects.toThrow("Invalid allocation");
  await expect(reserve(1n, 1, goalId, "XX")).rejects.toThrow("storage scale");
  expect(await goal()).toMatchObject({ version: 1, allocations: [] });
});

it("keeps unaffected jars usable after a correction and honors later currency restrictions", async () => {
  const { user, accountId, create, post, reserve, goal } = await fixture();
  const cash = await user.mutation(api.ledger.createAccount, {
    ...wise,
    name: "Cash",
  });
  const other = await create("Laptop");
  await post(10000n);
  await post(5000n, "opening", "USD", cash);
  await reserve(8000n);
  await reserve(5000n, 1, other, "USD", cash);
  const expense = await post(2000n, "expense");
  expect((await goal()).total).toBe(8000n);
  await user.mutation(api.ledger.replace, {
    id: expense,
    expectedVersion: 1,
    operation: {
      accountId,
      occurredOn: day,
      kind: "expense",
      money: money(3000n),
    },
  });
  expect(await goal()).toMatchObject({ status: "shortfall", total: null });
  expect((await goal(other)).total).toBe(5000n);
  await user.mutation(api.ledger.remove, { id: expense, expectedVersion: 2 });
  expect((await goal()).total).toBe(8000n);
  await user.mutation(api.ledger.updateAccount, {
    id: accountId,
    expectedVersion: 1,
    name: "Renamed",
    currencies: ["EUR"],
  });
  await expect(reserve(9000n, 2)).rejects.toThrow("INSUFFICIENT_FUNDS");
  await reserve(4000n, 2);
  expect((await goal()).total).toBe(4000n);
});

it("preserves large integer values and allows an estimate to rise beyond the target", async () => {
  const { goalId, post, reserve, goal, rate } = await fixture();
  const amount = 9007199254740991n;
  await post(amount, "opening", "EUR");
  await reserve(amount, 1, goalId, "EUR");
  await rate(day, 150n);
  expect(await goal()).toMatchObject({
    total: 13510798882111487n,
    reached: true,
    byCurrency: [money(amount, "EUR")],
  });
});

it("preserves a known shortfall even if a different source has no recorded balance", async () => {
  const { user, goalId, post, reserve, goal } = await fixture();
  const cash = await user.mutation(api.ledger.createAccount, {
    ...wise,
    name: "Cash",
  });
  const opening = await post(10000n);
  await post(10000n, "opening", "USD", cash);
  await reserve(8000n);
  await reserve(8000n, 2, goalId, "USD", cash);
  await post(5000n, "expense", "USD", cash);
  await user.mutation(api.ledger.remove, { id: opening, expectedVersion: 1 });
  expect(await goal()).toMatchObject({
    status: "unknownBalance",
    hasShortfall: true,
    total: null,
  });
});

it("counts supplementary Unicode characters once at the goal label limit", async () => {
  const { user } = await fixture();
  const name = "a".repeat(79) + String.fromCodePoint(0x1f30e);
  const goal = { ...trip, submissionId: "boundary", name, icon: name };
  await user.mutation(api.goals.create, goal);
  await expect(
    user.mutation(api.goals.create, {
      ...goal,
      name: name + "a",
      submissionId: "over",
    }),
  ).rejects.toThrow("Invalid goal");
});

it("rejects unbounded goal metadata before it can prevent reading or funding existing jars", async () => {
  const { user, goal } = await fixture();
  for (const field of ["name", "icon"]) {
    await expect(
      user.mutation(api.goals.create, {
        ...trip,
        submissionId: field,
        [field]: "x".repeat(1000000),
      }),
    ).rejects.toThrow("Invalid goal");
  }
  expect((await goal()).total).toBe(0n);
});

it("isolates an out-of-range valuation and restores the estimate after a release", async () => {
  const { t, create, post, reserve, goal } = await fixture();
  const other = await create("Large", "USDC");
  await post(600n);
  await reserve(600n);
  await post(3000000000000000n, "opening", "KWD");
  await reserve(3000000000000000n, 1, other, "KWD");
  await t.run(async ({ db }) => {
    await db.insert("fxQuotes", {
      day,
      base: "KWD",
      quote: "USD",
      baseMinor: 300n,
      quoteMinor: 100n,
    });
    await db.insert("fxQuotes", {
      day,
      base: "USD",
      quote: "USDC",
      baseMinor: 100n,
      quoteMinor: 1000000n,
    });
  });
  expect((await goal()).total).toBe(600n);
  expect(await goal(other)).toMatchObject({
    status: "outOfRange",
    total: null,
    hasContributions: true,
    byCurrency: [money(3000000000000000n, "KWD")],
  });
  await reserve(300n, 2, other, "KWD");
  expect((await goal(other)).total).toBe(1000000n);
});

async function inactiveAssets(
  t: Harness["t"],
  userId: Id<"users">,
  size: number,
) {
  return t.run(async ({ db }) => {
    for (let i = 0; i < size; i++) {
      const key = await db.insert("accounts", {
        ...wise,
        userId,
        createdAt: 0,
      });
      for (const currency of CURRENCY_CODES.slice(0, 65)) {
        await db.insert("ledgerAccounts", {
          key,
          currency,
          userId,
          kind: "asset",
          name: key,
          createdAt: 0,
        });
      }
    }
  });
}

it("reads one recorded balance among 4160 inactive account currencies", async () => {
  const { t, aliceId, post, reserve, list } = await fixture();
  await inactiveAssets(t, aliceId, 64);
  await post(1000n);
  await reserve(900n);
  expect(await list()).toMatchObject({
    goals: [{ total: 900n }],
    sources: [{ balance: 1000n, assignable: 100n }],
  });
}, 30000);

it("skips income totals when the remaining query budget covers every asset", async () => {
  const { t, aliceId, user, post, reserve } = await fixture();
  const accounts = 16;
  await inactiveAssets(t, aliceId, accounts);
  await post(1000n, "income");
  await reserve(900n);
  const assetRows = accounts * 65 + 1;
  const balanceReads = 1 + assetRows + 1;
  const goalReads = balanceReads + (accounts + 1) + 1;
  const balances = await user.query((ctx) =>
    ctx.runQuery(
      api.ledger.balances,
      {},
      {
        transactionLimits: { documentsRead: balanceReads },
      },
    ),
  );
  expect(balances).toMatchObject([{ balance: 1000n }]);
  const result = await user.query((ctx) =>
    ctx.runQuery(
      api.goals.list,
      { today: day },
      {
        transactionLimits: { documentsRead: goalReads },
      },
    ),
  );
  expect(result).toMatchObject({
    goals: [{ total: 900n }],
    sources: [{ balance: 1000n, assignable: 100n }],
  });
});
