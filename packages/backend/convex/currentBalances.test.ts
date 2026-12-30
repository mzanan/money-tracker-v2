import { expect, it } from "vitest";
import { api } from "./_generated/api";
import { setup } from "./testing/harness.fixture";
import { day, postNew } from "./testing/ledger.fixture";
import { opening } from "./testing/debts.fixture";

const money = (amount: bigint, currency = "USD") => ({ currency, amount });
const tomorrow = "2026-01-13";
const empty = { status: "empty", total: null, byCurrency: [] };
const args = { today: day, currency: "USD" };

async function fixture() {
  const { asAlice: user, t } = await setup();
  const create = (name: string, held = false) =>
    user.mutation(api.ledger.createAccount, {
      name,
      currencies: [],
      hold: held ? { purpose: "deposit", expectedOn: null } : undefined,
    });
  const cash = await create("Cash");
  const current = (today = day, currency = "USD") =>
    user.query(api.ledger.currentBalances, { today, currency });
  const fund = (
    amount: bigint,
    currency = "USD",
    occurredOn = day,
    accountId = cash,
  ) =>
    postNew(user, {
      kind: "opening",
      accountId,
      money: money(amount, currency),
      occurredOn,
    });
  const quote = (date: string, quoteMinor = 25000n) =>
    t.run(({ db }) =>
      db.insert("fxQuotes", {
        day: date,
        base: "USD",
        quote: "VND",
        baseMinor: 100n,
        quoteMinor,
      }),
    );
  return { user, cash, current, create, fund, quote };
}

it("cuts posted funds at the local day independently of scheduled and all-month totals", async () => {
  const { user, cash, current, fund, quote } = await fixture();
  await fund(10000n, "USD", "2025-12-31");
  await fund(250000n, "VND");
  await quote(day);
  for (const [occurredOn, amount] of [
    [tomorrow, 4000n],
    ["2026-02-01", 5000n],
  ] as const)
    await postNew(user, {
      kind: "income",
      accountId: cash,
      money: money(amount),
      occurredOn,
    });
  const balance = {
    status: "estimated",
    total: 11000n,
    byCurrency: [money(10000n), money(250000n, "VND")],
    quoteDates: [{ from: "VND", to: "USD", day }],
  };
  expect(await current()).toMatchObject({
    ...args,
    available: balance,
    held: empty,
    debt: empty,
    netWorth: balance,
    accounts: [{ id: cash, ...balance }],
  });
  expect((await user.query(api.ledger.monthEndProjection, args)).total).toBe(
    15000n,
  );
  expect(await user.query(api.ledger.balanceSummary, {})).toContainEqual(
    expect.objectContaining({ currency: "USD", available: 19000n }),
  );
  expect((await current(tomorrow)).available.total).toBe(15000n);
  expect((await current("2026-02-01")).available.total).toBe(20000n);
});

it("distinguishes future-only balances from recorded zero without requiring a quote", async () => {
  const { current, cash, fund, user } = await fixture();
  await fund(300n, "EUR", tomorrow);
  expect(await current()).toMatchObject({
    available: empty,
    netWorth: empty,
    accounts: [{ id: cash, ...empty }],
  });
  await fund(200n, "EUR");
  const id = await postNew(user, {
    kind: "expense",
    accountId: cash,
    money: money(200n, "EUR"),
    occurredOn: day,
    budgetMonth: "2026-02",
  });
  const zero = { status: "exact", total: 0n, byCurrency: [money(0n, "EUR")] };
  expect(await current()).toMatchObject({ available: zero, accounts: [zero] });
  await user.mutation(api.ledger.remove, { id, expectedVersion: 1 });
  expect((await current()).available).toMatchObject({
    status: "missingRate",
    total: null,
    byCurrency: [money(200n, "EUR")],
  });
});

it("keeps original amounts with a missing rate and dates the last usable quote", async () => {
  const { current, fund, quote, create } = await fixture();
  await fund(10000n);
  await fund(250000n, "VND", day, await create("Wise"));
  await quote(tomorrow, 50000n);
  expect(await current()).toMatchObject({
    accounts: [{ total: 10000n }, { total: null, status: "missingRate" }],
    available: {
      status: "missingRate",
      total: null,
      byCurrency: [money(10000n), money(250000n, "VND")],
      missingRates: [{ currency: "VND", occurredOn: day }],
    },
  });
  await quote("2026-01-11");
  expect((await current()).available).toMatchObject({
    status: "stale",
    total: 11000n,
    quoteDates: [{ from: "VND", to: "USD", day: "2026-01-11" }],
  });
  expect((await current(day, "VND")).available.total).toBe(2750000n);
});

it("counts reserved money once, keeps archived holds and applies debts only as of the cutoff", async () => {
  const { current, fund, user, create, cash } = await fixture();
  await fund(10000n);
  const id = await create("Deposit", true);
  await fund(3000n, "USD", day, id);
  await user.mutation(api.ledger.setAccountArchived, {
    id,
    expectedVersion: 1,
    archived: true,
  });
  const goalId = await user.mutation(api.goals.create, {
    name: "Trip",
    icon: "plane",
    target: money(7000n),
    submissionId: "trip",
  });
  await user.mutation(api.goals.setAllocation, {
    accountId: cash,
    goalId,
    expectedVersion: 1,
    money: money(5000n),
  });
  const { debtId } = await user.mutation(api.debts.open, {
    ...opening,
    input: { ...opening.input, principal: 4000n },
  });
  await user.mutation(api.debts.open, {
    submissionId: "future",
    input: { ...opening.input, occurredOn: "2026-02-01" },
  });
  await user.mutation(api.debts.pay, {
    submissionId: "pay",
    input: {
      debtId,
      accountId: cash,
      occurredOn: tomorrow,
      currency: "USD",
      principal: 1000n,
      interest: 200n,
      fees: 0n,
    },
  });
  expect(await current("2026-01-11")).toMatchObject({
    debt: empty,
    debtCount: 0,
  });
  expect(await current()).toMatchObject({
    accounts: [
      { id: cash, total: 10000n },
      { id, archived: true, total: 3000n },
    ],
    available: { total: 10000n },
    held: { total: 3000n },
    debt: { total: 4000n },
    debtCount: 1,
    netWorth: { total: 9000n },
  });
  expect(await current(tomorrow)).toMatchObject({
    available: { total: 8800n },
    debt: { total: 3000n },
    netWorth: { total: 8800n },
  });
});

it("rejects invalid local dates and unknown currencies even without entries", async () => {
  const { current } = await fixture();
  await expect(current("2026-02-29")).rejects.toThrow("Invalid");
  await expect(current(day, "unknown")).rejects.toThrow("currency");
});

it("isolates matching names, currencies and future payments by owner", async () => {
  const { asAlice, asBob } = await setup();
  for (const [user, amount] of [
    [asAlice, 100n],
    [asBob, 400n],
  ] as const) {
    const accountId = await user.mutation(api.ledger.createAccount, {
      name: "Wise",
      currencies: ["USD"],
    });
    await postNew(user, {
      kind: "opening",
      money: money(amount),
      accountId,
      occurredOn: day,
    });
    await postNew(user, {
      kind: "expense",
      money: money(amount),
      accountId,
      occurredOn: tomorrow,
    });
  }
  await asBob.mutation(api.debts.open, opening);
  expect(await asAlice.query(api.ledger.currentBalances, args)).toMatchObject({
    accounts: [{ name: "Wise", total: 100n }],
    debt: empty,
    netWorth: { total: 100n },
  });
  expect(await asBob.query(api.ledger.currentBalances, args)).toMatchObject({
    accounts: [{ name: "Wise", total: 400n }],
    debt: { total: 100000n },
    netWorth: { total: -99600n },
  });
});

it("uses each side of a transfer on its own date and leaves earlier balances intact", async () => {
  const { user, cash, current, fund, create } = await fixture();
  const destinationId = await create("Bank");
  await fund(10000n, "USD", "2025-12-30");
  await fund(500n, "USD", "2025-12-31", destinationId);
  await postNew(user, {
    kind: "transfer",
    accountId: cash,
    destinationId,
    money: money(4000n),
    received: money(4000n),
    occurredOn: day,
    receivedOn: tomorrow,
  });
  expect(await current()).toMatchObject({
    accounts: [
      { id: cash, total: 6000n },
      { id: destinationId, total: 500n },
    ],
    available: { total: 6500n },
  });
  expect(await current(tomorrow)).toMatchObject({
    accounts: [{ total: 6000n }, { total: 4500n }],
    available: { total: 10500n },
  });
});

it("rounds after consolidating accounts and reports overflow without discarding native money", async () => {
  const { current, fund, quote, create } = await fixture();
  await fund(125n, "VND");
  await fund(125n, "VND", day, await create("Wallet"));
  await quote(day);
  expect(await current()).toMatchObject({
    accounts: [{ total: 1n }, { total: 1n }],
    available: { total: 1n },
    netWorth: { total: 1n },
  });
  await fund(10000n);
  await quote(tomorrow, 10n ** 17n);
  expect((await current(tomorrow, "VND")).available).toMatchObject({
    status: "outOfRange",
    total: null,
    byCurrency: [money(10000n), money(250n, "VND")],
  });
});

it("keeps a fully paid debt distinct from an unreported debt", async () => {
  const { current, cash, user, fund } = await fixture();
  await fund(4000n);
  const { debtId } = await user.mutation(api.debts.open, {
    ...opening,
    input: { ...opening.input, principal: 4000n },
  });
  await user.mutation(api.debts.pay, {
    submissionId: "pay",
    input: {
      debtId,
      accountId: cash,
      occurredOn: tomorrow,
      currency: "USD",
      principal: 4000n,
      interest: 0n,
      fees: 0n,
    },
  });
  expect(await current(tomorrow)).toMatchObject({
    debtCount: 1,
    debt: { status: "exact", total: 0n },
    available: { total: 0n },
    netWorth: { total: 0n },
  });
});

it("reads only asset and debt histories when income and expense totals exceed the document budget", async () => {
  const { current, cash, user } = await fixture();
  for (let month = 1; month <= 12; month++) {
    const occurredOn = "2025-" + String(month).padStart(2, "0") + "-01";
    for (const kind of ["income", "expense"] as const)
      await postNew(user, {
        kind,
        accountId: cash,
        occurredOn,
        money: money(kind === "income" ? 300n : 100n),
      });
  }
  await user.mutation(api.debts.open, {
    ...opening,
    input: { ...opening.input, principal: 1000n },
  });
  const result = await user.query((ctx) =>
    ctx.runQuery(api.ledger.currentBalances, args, {
      transactionLimits: { documentsRead: 20 },
    }),
  );
  expect(result).toMatchObject({
    available: { total: 2400n },
    debt: { total: 1000n },
    netWorth: { total: 1400n },
  });
  expect(result).toEqual(await current());
});

it("uses the shorter side of the cutoff separately for each account", async () => {
  const { create, cash, user, fund } = await fixture();
  const bank = await create("Bank");
  await fund(200n, "USD", "2025-12-31", bank);
  for (let i = 0; i < 24; i++) {
    await fund(100n);
    await fund(500n, "USD", tomorrow, bank);
  }
  await fund(200n, "USD", tomorrow);
  await fund(50n, "USD", day, bank);
  const read = (today: string) =>
    user.query((ctx) =>
      ctx.runQuery(
        api.ledger.currentBalances,
        { ...args, today },
        {
          transactionLimits: { documentsRead: 18 },
        },
      ),
    );
  expect(await read("2026-01-11")).toMatchObject({
    accounts: [
      { id: cash, ...empty },
      { id: bank, total: 200n },
    ],
  });
  expect(await read(day)).toMatchObject({
    accounts: [
      { id: cash, total: 2400n },
      { id: bank, total: 250n },
    ],
    available: { total: 2650n },
  });
  expect((await read(tomorrow)).available.total).toBe(14850n);
});

it("keeps both cutoff paths equivalent with limited index ranges and a dated rate", async () => {
  const { cash, user, fund, create, quote, current } = await fixture();
  const wallet = await create("Wallet");
  await fund(100n, "USD", "2025-12-31");
  await fund(100n, "USD", day, cash);
  await fund(25000n, "VND", day, wallet);
  await quote(day);
  await user.mutation(api.debts.open, opening);
  for (let i = 0; i < 6; i++) {
    await fund(300n, "USD", tomorrow, await create("Bank " + i));
  }
  for (const today of ["2026-01-11", day, tomorrow]) {
    const grouped = await user.query((ctx) =>
      ctx.runQuery(
        api.ledger.currentBalances,
        { ...args, today },
        {
          transactionLimits: { databaseQueries: 8 },
        },
      ),
    );
    expect(grouped).toEqual(await current(today));
  }
});

it("limits speculative reads when the month is dense on both sides", async () => {
  const { user, cash, create, fund } = await fixture();
  const destinationId = await create("Bank");
  await fund(10000n, "USD", "2025-12-31");
  for (const occurredOn of [day, tomorrow]) {
    for (let i = 0; i < 10; i++) {
      await postNew(user, {
        kind: "transfer",
        accountId: cash,
        destinationId,
        occurredOn,
        money: money(100n),
        received: money(100n),
      });
    }
  }
  const result = await user.query((ctx) =>
    ctx.runQuery(api.ledger.currentBalances, args, {
      transactionLimits: { documentsRead: 40 },
    }),
  );
  expect(result).toMatchObject({
    accounts: [
      { id: cash, total: 9000n },
      { id: destinationId, total: 1000n },
    ],
    available: { total: 10000n },
  });
});
