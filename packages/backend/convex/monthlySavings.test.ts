import { expect, it } from "vitest";
import { api } from "./_generated/api";
import { setup } from "./testing/harness.fixture";
import { opening, split } from "./testing/debts.fixture";
import { postNew } from "./testing/ledger.fixture";

const money = (amount: bigint, currency = "USD") => ({ amount, currency });
const december = "2026-12";
const january = "2027-01";
const occurredOn = "2026-12-31";
const receivedOn = "2027-01-01";

async function fixture() {
  const { asAlice: user, asBob, t } = await setup();
  const fields = { name: "Card", currencies: [] };
  const accountId = await user.mutation(api.ledger.createAccount, fields);
  const savings = (month = december, currency = "USD") =>
    user.query(api.ledger.monthlySavings, { month, currency });
  const expense = {
    kind: "expense" as const,
    accountId,
    occurredOn,
    money: money(1000n),
  };
  const quote = (
    day: string,
    baseMinor: bigint,
    quoteMinor: bigint,
    base = "EUR",
    target = "USD",
  ) =>
    t.run(({ db }) =>
      db.insert("fxQuotes", {
        base,
        quote: target,
        day,
        baseMinor,
        quoteMinor,
      }),
    );
  return { user, asBob, fields, t, accountId, savings, expense, quote };
}

it("distinguishes no activity from zero across pages and users with the same account name", async () => {
  const { user, asBob, fields, expense, savings } = await fixture();
  const other = await asBob.mutation(api.ledger.createAccount, fields);
  await postNew(asBob, { ...expense, accountId: other });
  await postNew(user, { ...expense, kind: "opening" });
  expect(await savings()).toMatchObject({
    status: "empty",
    total: null,
    byCurrency: [],
  });
  for (let i = 0; i < 8; i++)
    await postNew(user, {
      ...expense,
      kind: "income",
      occurredOn: "2026-12-01",
    });
  await postNew(user, { ...expense, money: money(8000n) });
  expect(await savings()).toEqual({
    month: december,
    currency: "USD",
    status: "exact",
    total: 0n,
    byCurrency: [money(0n)],
    missingRates: [],
  });
});

it("keeps payment, budget month and refund independent across an edit and deletion", async () => {
  const { user, expense, savings } = await fixture();
  await postNew(user, { ...expense, budgetMonth: january });
  const refund = {
    ...expense,
    kind: "income" as const,
    occurredOn: receivedOn,
  };
  const id = await postNew(user, refund);
  expect((await savings()).total).toBe(-1000n);
  expect((await savings(january)).total).toBe(1000n);
  await user.mutation(api.ledger.replace, {
    id,
    expectedVersion: 1,
    operation: { ...refund, occurredOn },
  });
  expect((await savings()).total).toBe(0n);
  expect((await savings(january)).status).toBe("empty");
  await user.mutation(api.ledger.remove, { id, expectedVersion: 2 });
  expect((await savings()).total).toBe(-1000n);
});

it("excludes the principal of an exchange, transfer in transit and withdrawal, charging each fee on its own date", async () => {
  const { user, accountId, expense, savings } = await fixture();
  const destinationId = await user.mutation(api.ledger.createAccount, {
    name: "Cash",
    currencies: [],
  });
  const transfer = { ...expense, kind: "transfer" as const, destinationId };
  await postNew(user, {
    ...transfer,
    destinationId: accountId,
    received: money(900n, "EUR"),
  });
  await postNew(user, { ...transfer, received: expense.money, receivedOn });
  expect((await savings()).status).toBe("empty");
  expect((await savings(january)).status).toBe("empty");
  const id = await postNew(user, {
    ...transfer,
    receivedOn: null,
    fee: money(20n),
  });
  expect((await savings()).total).toBe(-20n);
  await user.mutation(api.ledger.creditTransfer, {
    id,
    expectedVersion: 1,
    received: money(880n, "EUR"),
    receivedOn,
    destinationFee: 10n,
  });
  await postNew(user, {
    ...transfer,
    kind: "withdrawal",
    received: money(950n),
  });
  expect((await savings()).byCurrency).toEqual([money(-70n)]);
  expect((await savings(january, "EUR")).total).toBe(-10n);
});

it("does not mistake a returned deposit for income or omit a withheld expense after archiving", async () => {
  const { user, accountId, expense, savings } = await fixture();
  const held = await user.mutation(api.ledger.createAccount, {
    name: "Deposit",
    currencies: [],
    hold: { purpose: "deposit", expectedOn: null },
  });
  const transfer = {
    ...expense,
    kind: "transfer" as const,
    destinationId: held,
    received: expense.money,
  };
  await postNew(user, transfer);
  await postNew(user, {
    ...transfer,
    accountId: held,
    destinationId: accountId,
    occurredOn: receivedOn,
    money: money(800n),
    received: money(800n),
  });
  expect((await savings(january)).status).toBe("empty");
  await postNew(user, {
    ...expense,
    accountId: held,
    occurredOn: receivedOn,
    money: money(200n),
  });
  await user.mutation(api.ledger.setAccountArchived, {
    id: held,
    expectedVersion: 1,
    archived: true,
  });
  expect((await savings()).status).toBe("empty");
  expect((await savings(january)).total).toBe(-200n);
});

it.each([true, false])(
  "counts the debt debit once through retry and reversal, booked charges: %s",
  async (booked) => {
    const { user, accountId, savings } = await fixture();
    const charges = { interest: split.interest, fees: split.fees };
    const { debtId } = await user.mutation(api.debts.open, {
      ...opening,
      input: { ...opening.input, ...(booked && charges) },
    });
    const payment = {
      submissionId: "repay",
      input: {
        ...split,
        accountId,
        debtId,
        ...(booked && {
          bookedInterest: split.interest,
          bookedFees: split.fees,
        }),
      },
    };
    expect((await savings("2026-01")).status).toBe("empty");
    const id = await user.mutation(api.debts.pay, payment);
    expect(await user.mutation(api.debts.pay, payment)).toBe(id);
    expect((await savings("2026-02")).total).toBe(-15000n);
    await user.mutation(api.ledger.remove, { id, expectedVersion: 1 });
    expect((await savings("2026-02")).status).toBe("empty");
  },
);

it("distinguishes paid principal and a fee-only debt payment from a transfer", async () => {
  const { user, accountId, savings, expense } = await fixture();
  const { debtId } = await user.mutation(api.debts.open, opening);
  await postNew(user, { ...expense, kind: "income", money: money(38000n) });
  expect((await savings()).total).toBe(38000n);
  const input = {
    ...split,
    occurredOn,
    accountId,
    debtId,
    principal: 10000n,
    interest: 0n,
    fees: 0n,
  };
  await user.mutation(api.debts.pay, { submissionId: "principal", input });
  expect((await savings()).total).toBe(28000n);
  await user.mutation(api.debts.pay, {
    submissionId: "fee",
    input: { ...input, principal: 0n, fees: 50n },
  });
  expect((await savings()).total).toBe(27950n);
});

it("uses either recorded side before any market estimate and keeps the fee separate", async () => {
  const { user, expense, savings, quote } = await fixture();
  const purchase = {
    ...expense,
    money: money(2200n),
    countervalue: money(2000n, "EUR"),
  };
  await postNew(user, purchase);
  expect(await savings(december, "EUR")).toMatchObject({
    total: -2000n,
    status: "exact",
    byCurrency: [money(-2200n)],
  });
  await quote(occurredOn, 80n, 100n);
  expect(await savings()).toMatchObject({ status: "exact", total: -2200n });
  expect(await savings(december, "EUR")).toMatchObject({
    status: "exact",
    total: -2000n,
  });
  await postNew(user, { ...purchase, kind: "income", fee: money(100n) });
  expect(await savings()).toMatchObject({ status: "exact", total: -100n });
  expect(await savings(december, "EUR")).toMatchObject({
    status: "estimated",
    total: -80n,
  });
});

it("values the original debit on each date even when a foreign currency nets to zero", async () => {
  const { user, expense, savings, quote } = await fixture();
  const first = "2026-12-02";
  const paid = { ...expense, money: money(400n, "EUR") };
  await postNew(user, { ...paid, kind: "income", occurredOn: first });
  await postNew(user, paid);
  await quote(first, 4n, 5n);
  await quote("2026-12-30", 2n, 3n);
  await quote(receivedOn, 1n, 3n);
  expect(await savings()).toMatchObject({
    status: "estimated",
    total: -100n,
    byCurrency: [money(0n, "EUR")],
  });
});

it("fails closed if a referenced ledger account belongs to someone else", async () => {
  const { user, asBob, t, fields, expense, savings } = await fixture();
  await postNew(user, expense);
  const other = await asBob.mutation(api.ledger.createAccount, fields);
  await postNew(asBob, { ...expense, accountId: other });
  await t.run(async ({ db }) => {
    const accounts = await db.query("ledgerAccounts").collect();
    const own = accounts.find((a) => a.key === expense.accountId)!;
    const foreign = accounts.find((a) => a.key === other)!;
    const debit = await db
      .query("ledgerEntries")
      .withIndex("by_user_account_day", (q) =>
        q.eq("userId", own.userId).eq("accountId", own._id),
      )
      .unique();
    await db.patch("ledgerEntries", debit!._id, { accountId: foreign._id });
  });
  await expect(savings()).rejects.toThrow("Missing account");
});

it("never returns a partial total or uses a future price, including a prior-month fallback and a date edit", async () => {
  const { user, expense, savings, quote } = await fixture();
  const first = "2026-12-01";
  await postNew(user, { ...expense, kind: "income" });
  const bought = { ...expense, occurredOn: first, money: money(300n, "EUR") };
  const id = await postNew(user, bought);
  await postNew(user, bought);
  await quote(occurredOn, 3n, 4n);
  expect(await savings()).toMatchObject({
    status: "missingRate",
    total: null,
    byCurrency: [money(-600n, "EUR"), money(1000n)],
    missingRates: [{ currency: "EUR", occurredOn: first }],
  });
  await quote("2026-11-30", 2n, 3n);
  expect(await savings()).toMatchObject({
    status: "estimated",
    total: 100n,
    missingRates: [],
  });
  await user.mutation(api.ledger.replace, {
    id,
    expectedVersion: 1,
    operation: { ...bought, occurredOn },
  });
  expect((await savings()).total).toBe(150n);
});

it("uses minor units for VND and USDT and rounds opposite estimates symmetrically", async () => {
  const { user, expense, savings, quote } = await fixture();
  const payment = { ...expense, money: money(250n, "VND") };
  await quote(occurredOn, 1000000n, 25000n, "USDT", "VND");
  await postNew(user, payment);
  expect((await savings(december, "USDT")).total).toBe(-10000n);
  await quote(occurredOn, 1n, 500n, "USD", "VND");
  expect((await savings()).total).toBe(-1n);
  await postNew(user, { ...payment, kind: "income" });
  expect((await savings()).total).toBe(0n);
});

it("rejects invalid arguments, ambiguous quotes and results outside int64", async () => {
  const { user, expense, savings, quote } = await fixture();
  await expect(savings("2026-13")).rejects.toThrow("Invalid month");
  await expect(savings(december, "constructor")).rejects.toThrow(
    "Invalid currency",
  );
  await postNew(user, { ...expense, money: money(2n, "EUR") });
  await quote(occurredOn, 1n, 2n ** 62n);
  expect((await savings()).total).toBe(-(2n ** 63n));
  await postNew(user, { ...expense, money: money(1n, "EUR") });
  await expect(savings()).rejects.toThrow("int64");
  await quote(occurredOn, 1n, 1n);
  expect(await savings()).toMatchObject({ status: "missingRate", total: null });
});
