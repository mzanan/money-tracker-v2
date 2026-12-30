import { expect, it } from "vitest";
import { api } from "./_generated/api";
import { setup } from "./testing/harness.fixture";
import { postNew } from "./testing/ledger.fixture";
import { rent } from "./testing/isolation/reminders.fixture";

const today = "2026-12-30";
const dueOn = "2026-12-31";
const usd = (n: number) => ({ currency: "USD", amount: BigInt(n) * 100n });

async function example() {
  const { asAlice: user, t } = await setup();
  const accountId = await user.mutation(api.ledger.createAccount, {
    name: "Wise",
    currencies: [],
  });
  const project = (day = today, currency = "USD") =>
    user.query(api.ledger.monthEndProjection, { today: day, currency });
  const post = (
    n: number,
    kind: "income" | "expense" | "opening" = "opening",
    occurredOn = today,
  ) => postNew(user, { accountId, kind, occurredOn, money: usd(n) });
  const reminder = { ...rent, accountId, dueOn, money: usd(50) };
  const schedule = (direction?: "income" | "expense") =>
    user.mutation(api.reminders.create, { ...reminder, direction });
  const reserve = async (n: number) => {
    const goalId = await user.mutation(api.goals.create, {
      target: { amount: 50000n, currency: "EUR" },
      name: "Trip",
      icon: "plane",
      submissionId: "trip",
    });
    await user.mutation(api.goals.setAllocation, {
      goalId,
      accountId,
      expectedVersion: 1,
      money: usd(n),
    });
  };
  return { project, user, post, reserve, schedule, t, accountId, reminder };
}

it.each(["income", "expense"] as const)(
  "counts scheduled %s once from a free balance of USD 200",
  async (direction) => {
    const { post, reserve, project, schedule, user } = await example();
    await post(300);
    await reserve(100);
    const id = await schedule(direction);
    const total = usd(direction === "income" ? 250 : 150).amount;
    expect(await project()).toMatchObject({
      today,
      through: dueOn,
      currency: "USD",
      basis: "scheduled",
      status: "exact",
      total,
      byCurrency: [
        {
          currency: "USD",
          posted: 30000n,
          reserved: 10000n,
          [direction]: 5000n,
          remaining: total,
        },
      ],
    });
    const transactionId = await post(50, direction, dueOn);
    await user.mutation(api.reminders.pay, {
      id,
      dueOn,
      expectedVersion: 1,
      movement: { id: transactionId, expectedVersion: 1 },
    });
    expect(await project()).toMatchObject({
      total,
      byCurrency: [{ income: 0n, expense: 0n }],
    });
    await user.mutation(api.ledger.remove, {
      id: transactionId,
      expectedVersion: 2,
      paymentChoice: "reopen",
    });
    expect(await project()).toMatchObject({
      total,
      byCurrency: [{ [direction]: 5000n }],
    });
  },
);

it("keeps a missing balance, a true zero and a negative forecast distinct", async () => {
  const { project, post, schedule } = await example();
  expect(await project()).toMatchObject({ status: "empty", total: null });
  await schedule("expense");
  expect(await project()).toMatchObject({
    status: "incomplete",
    total: null,
    byCurrency: [{ posted: null, expense: 5000n, remaining: null }],
    gaps: [{ reason: "missingBalance" }],
  });
  await post(50);
  expect((await project()).total).toBe(0n);
  await post(10, "expense");
  expect((await project()).total).toBe(-1000n);
});

it("excludes posted January cash, holds and the original currency of an unpriced jar only once", async () => {
  const { project, post, reserve, user } = await example();
  await post(300);
  await reserve(100);
  await post(40, "expense", dueOn);
  await post(90, "income", "2027-01-02");
  const hold = await user.mutation(api.ledger.createAccount, {
    name: "Deposit",
    currencies: [],
    hold: { purpose: "deposit", expectedOn: dueOn },
  });
  await postNew(user, {
    kind: "opening",
    accountId: hold,
    money: usd(500),
    occurredOn: today,
  });
  expect((await project()).total).toBe(16000n);
  expect((await project("2027-01-01")).total).toBe(25000n);
  expect((await user.query(api.ledger.balanceSummary, {}))[0].available).toBe(
    35000n,
  );
});

it("shows old rates with their dates and withholds an unpriced total", async () => {
  const { project, user, t, reminder, post } = await example();
  await post(100);
  await user.mutation(api.reminders.create, {
    ...reminder,
    direction: "expense",
    money: { currency: "EUR", amount: 4000n },
  });
  const rate = (day: string) =>
    t.run(({ db }) =>
      db.insert("fxQuotes", {
        day,
        base: "EUR",
        quote: "USD",
        baseMinor: 100n,
        quoteMinor: 125n,
      }),
    );
  await rate(dueOn);
  expect(await project()).toMatchObject({
    status: "missingRate",
    total: null,
    byCurrency: [
      { currency: "EUR", posted: null, expense: 4000n, remaining: -4000n },
      { currency: "USD", posted: 10000n },
    ],
  });
  await rate("2026-12-29");
  expect(await project()).toMatchObject({
    status: "stale",
    total: 5000n,
    quoteDates: [{ from: "EUR", to: "USD", day: "2026-12-29" }],
  });
  await rate(today);
  expect(await project()).toMatchObject({ status: "estimated", total: 5000n });
});

it("counts every weekly installment through the last day with the correct remaining count", async () => {
  const { project, post, user, reminder } = await example();
  const start = "2028-02-01";
  await post(300);
  const id = await user.mutation(api.reminders.create, {
    ...reminder,
    dueOn: start,
    frequency: "WEEKLY",
    direction: "expense",
    installmentsTotal: 5,
  });
  expect(await project(start)).toMatchObject({
    through: "2028-02-29",
    total: 5000n,
  });
  await user.mutation(api.reminders.markPaidOnly, {
    id,
    dueOn: start,
    paidOn: start,
    expectedVersion: 1,
  });
  expect((await project(start)).total).toBe(10000n);
  await user.mutation(api.reminders.update, {
    ...reminder,
    id,
    dueOn: "2028-02-08",
    frequency: "WEEKLY",
    direction: "expense",
    installmentsTotal: 3,
    expectedVersion: 2,
  });
  expect((await project(start)).total).toBe(20000n);
  await user.mutation(api.reminders.stop, { id, expectedVersion: 3 });
  expect((await project(start)).total).toBe(30000n);
});

it("does not guess unknown amounts, directions, overdue installments or the size of a debt payment", async () => {
  const { project, post, user, schedule, reminder } = await example();
  await post(300);
  await schedule();
  await user.mutation(api.reminders.create, {
    ...reminder,
    direction: "expense",
    money: null,
  });
  await user.mutation(api.reminders.create, {
    ...reminder,
    direction: "income",
    dueOn: "2026-12-29",
  });
  await user.mutation(api.debts.open, {
    submissionId: "loan",
    input: {
      creditor: "Bank",
      type: "bank",
      currency: "USD",
      occurredOn: today,
      nextDueOn: dueOn,
      principal: 400000n,
      fees: 0n,
      interest: 0n,
    },
  });
  const result = await project();
  expect(result.status).toBe("incomplete");
  expect(result.total).toBeNull();
  expect(result.byCurrency[0].remaining).toBeNull();
  expect(result.gaps.map((g) => g.reason).sort()).toEqual([
    "missingAmount",
    "missingDirection",
    "overdue",
    "unknownInstallment",
  ]);
});

it("keeps enough query capacity to value balances after reading dormant currencies", async () => {
  const { user, post, t, accountId } = await example();
  await post(100);
  await t.run(async ({ db }) => {
    const { userId } = (await db.get("accounts", accountId))!;
    for (const currency of [
      "GBP",
      "EUR",
      "CHF",
      "JPY",
      "ARS",
      "CAD",
      "NZD",
      "AUD",
      "VND",
      "BRL",
    ]) {
      await db.insert("ledgerAccounts", {
        userId,
        kind: "asset",
        currency,
        key: accountId,
        name: currency,
        createdAt: 0,
      });
    }
    await db.insert("fxQuotes", {
      day: today,
      base: "EUR",
      quote: "USD",
      baseMinor: 100n,
      quoteMinor: 125n,
    });
  });
  const result = await user.query((ctx) =>
    ctx.runQuery(
      api.ledger.monthEndProjection,
      { today, currency: "EUR" },
      { transactionLimits: { databaseQueries: 17 } },
    ),
  );
  expect(result).toMatchObject({ status: "estimated", total: 8000n });
});

it("flags a shortfall on the source even if a second account could cover it", async () => {
  const { project, post, user, reserve } = await example();
  await post(300);
  await reserve(100);
  await post(250, "expense");
  const second = await user.mutation(api.ledger.createAccount, {
    name: "Cash",
    currencies: [],
  });
  await postNew(user, {
    kind: "opening",
    accountId: second,
    money: usd(400),
    occurredOn: today,
  });
  expect(await project()).toMatchObject({
    status: "incomplete",
    total: null,
    gaps: [{ reason: "shortfall" }],
  });
});

it("counts all pages of reminders and ignores the next month", async () => {
  const { project, post, user, schedule, reminder } = await example();
  await post(100);
  for (let i = 0; i < 32; i++) await schedule("income");
  await user.mutation(api.reminders.create, {
    ...reminder,
    direction: "expense",
    dueOn: "2027-01-01",
  });
  expect((await project()).total).toBe(170000n);
  await expect(project("2026-02-29")).rejects.toThrow(
    "Invalid projection date",
  );
  await expect(project(today, "XXX")).rejects.toThrow();
});

it("reads only active reminders through month end while keeping the full calendar", async () => {
  const { user, post, schedule, reminder } = await example();
  await post(300);
  for (let i = 0; i < 12; i++) {
    const id = await user.mutation(api.reminders.create, {
      ...reminder,
      dueOn: today,
      direction: "expense",
      installmentsTotal: 1,
    });
    const target = { id, expectedVersion: 1 };
    if (i % 2) await user.mutation(api.reminders.stop, target);
    else
      await user.mutation(api.reminders.markPaidOnly, {
        ...target,
        dueOn: today,
        paidOn: today,
      });
  }
  await schedule("expense");
  const { page } = await user.query(api.reminders.list, {});
  expect(page.filter((r) => !r.active)).toHaveLength(12);
  const result = await user.query((ctx) =>
    ctx.runQuery(
      api.ledger.monthEndProjection,
      { today, currency: "USD" },
      { transactionLimits: { documentsRead: 8 } },
    ),
  );
  expect(result).toMatchObject({ status: "exact", total: 25000n });
});

it("blocks the rest of a weekly series when a reopened installment is overdue", async () => {
  const { project, post, user, reminder } = await example();
  await post(300);
  const first = "2027-01-01";
  const second = "2027-01-02";
  const id = await user.mutation(api.reminders.create, {
    ...reminder,
    frequency: "WEEKLY",
    dueOn: first,
    direction: "expense",
  });
  const unpaid = await project(second);
  expect(unpaid).toMatchObject({
    status: "incomplete",
    gaps: [{ reminderId: id, dueOn: first, reason: "overdue" }],
    byCurrency: [{ expense: 0n }],
  });
  const transaction = await post(50, "expense", first);
  await user.mutation(api.reminders.pay, {
    id,
    expectedVersion: 1,
    dueOn: first,
    movement: { id: transaction, expectedVersion: 1 },
  });
  expect((await project(second)).total).toBe(5000n);
  await user.mutation(api.ledger.remove, {
    id: transaction,
    expectedVersion: 2,
    paymentChoice: "reopen",
  });
  expect(await project(second)).toEqual(unpaid);
});

it("reopens exactly the original installments of a stopped series", async () => {
  const { project, post, user, reminder } = await example();
  await post(300);
  const first = "2027-01-01";
  const id = await user.mutation(api.reminders.create, {
    ...reminder,
    frequency: "WEEKLY",
    dueOn: first,
    direction: "expense",
  });
  const payments = [];
  for (const day of [first, "2027-01-08"]) {
    const transaction = await post(50, "expense", day);
    await user.mutation(api.reminders.pay, {
      id,
      dueOn: day,
      expectedVersion: payments.length + 1,
      movement: { id: transaction, expectedVersion: 1 },
    });
    payments.push(transaction);
  }
  await user.mutation(api.reminders.stop, { id, expectedVersion: 3 });
  for (const transaction of payments.reverse()) {
    await user.mutation(api.ledger.remove, {
      id: transaction,
      paymentChoice: "reopen",
      expectedVersion: 2,
    });
    expect((await project(first)).total).toBe(20000n);
  }
  expect((await project(first)).byCurrency).toMatchObject([
    { posted: 30000n, expense: 10000n },
  ]);
});

it("reports an unrepresentable monthly balance even if a later debit offsets it", async () => {
  const { t, user, post, project } = await example();
  await post(100);
  const [asset] = await user.query(api.ledger.balances, {});
  const max = (1n << 63n) - 1n;
  await t.run(async ({ db }) => {
    const accountId = asset.ledgerAccountId;
    const { userId, currency } = (await db.get("ledgerAccounts", accountId))!;
    for (const [month, sum, count] of [
      ["2027-01", max - 9999n, 1024],
      ["2027-02", -1n, 1],
    ] as const)
      await db.insert("accountMonthTotals", {
        userId,
        accountId,
        currency,
        month,
        sum,
        count,
      });
  });
  expect(await project("2027-01-01")).toMatchObject({
    status: "outOfRange",
    total: null,
    byCurrency: [{ currency: "USD", posted: null, remaining: null }],
  });
  expect((await project("2027-02-01")).total).toBe(max);
});

it("keeps native values when the converted total exceeds the storage range", async () => {
  const { project, post, t } = await example();
  await post(100);
  await t.run(({ db }) =>
    db.insert("fxQuotes", {
      day: today,
      base: "EUR",
      quote: "USD",
      baseMinor: 10n ** 16n,
      quoteMinor: 1n,
    }),
  );
  expect(await project(today, "EUR")).toMatchObject({
    status: "outOfRange",
    total: null,
    byCurrency: [{ remaining: 10000n }],
  });
});
