import { expect, it } from "vitest";
import {
  buildMovements,
  simpleFlow,
} from "@money-tracker/shared/ledger/movements";
import {
  movementAmount,
  periodTotals,
} from "@money-tracker/shared/ledger/scope";
import { storageScale } from "@money-tracker/shared/ledger/currencies";
import { api } from "./_generated/api";
import { setup } from "./testing/harness.fixture";
import { opening, split } from "./testing/debts.fixture";
import { postNew, day } from "./testing/ledger.fixture";

async function fixture(input = opening.input) {
  const { asAlice: user, asBob } = await setup();
  const accountId = await user.mutation(api.ledger.createAccount, {
    name: "Cash",
    currencies: [input.currency],
  });
  const { debtId, transactionId } = await user.mutation(api.debts.open, {
    ...opening,
    input,
  });
  const payment = {
    submissionId: "pay",
    input: { ...split, currency: input.currency, accountId, debtId },
  };
  const balances = () => user.query(api.debts.balances, {});
  const month = async () =>
    buildMovements(
      await user.query(api.ledger.month, { month: "2026-02" }),
      storageScale,
    );
  return {
    user,
    asBob,
    accountId,
    debtId,
    transactionId,
    payment,
    balances,
    month,
  };
}

it("keeps opening debt out of cash, expenses and loans receivable", async () => {
  const { user, accountId, payment, balances, month } = await fixture();
  expect(await user.query(api.ledger.balances, {})).toEqual([]);
  expect((await balances()).netWorthByCurrency).toEqual([
    { currency: "USD", amount: -100000n },
  ]);
  const loan = await user.mutation(api.ledger.createAccount, {
    name: "Lent",
    currencies: [],
    hold: { purpose: "loan", expectedOn: null },
  });
  for (const [id, amount] of [
    [loan, 20000n],
    [accountId, 100000n],
  ] as const)
    await postNew(user, {
      kind: "opening",
      accountId: id,
      money: { currency: "USD", amount },
      occurredOn: day,
    });
  expect((await balances()).netWorthByCurrency[0].amount).toBe(20000n);
  await user.mutation(api.debts.pay, payment);
  const result = await balances();
  expect(result.debts).toMatchObject([
    {
      total: 88000n,
      principal: 88000n,
      creditor: "Bank",
      nextDueOn: "2026-02-01",
    },
  ]);
  expect(result.netWorthByCurrency).toEqual([
    { currency: "USD", amount: 17000n },
  ]);
  expect(
    (await user.query(api.ledger.balances, {})).find(
      (r) => r.accountId === accountId,
    )?.balance,
  ).toBe(85000n);
  const movements = await month();
  expect(periodTotals(movements, "all", "USD", {})).toEqual({
    expense: 30,
    net: -30,
    income: 0,
  });
  expect(movementAmount(movements[0], accountId, "USD", {}).amount).toBe(150);
  expect(movementAmount(movements[0], "all", "USD", {}).amount).toBe(30);
  expect(simpleFlow(movements[0])).toBeNull();
  expect(
    movements[0].lines
      .filter((l) => l.kind === "expense")
      .map((l) => l.amount)
      .sort((a, b) => a - b),
  ).toEqual([5, 25]);
});

it("clears charges already included in an opening statement once", async () => {
  const { user, payment, balances, month } = await fixture({
    ...opening.input,
    interest: 2500n,
    fees: 500n,
  });
  await expect(user.mutation(api.debts.pay, payment)).rejects.toThrow(
    "Specify previously booked",
  );
  const input = { ...payment.input, bookedInterest: 2500n, bookedFees: 500n };
  await user.mutation(api.debts.pay, { ...payment, input });
  expect((await balances()).debts[0]).toMatchObject({
    principal: 88000n,
    total: 88000n,
    interest: 0n,
    fees: 0n,
  });
  expect(periodTotals(await month(), "all", "USD", {}).expense).toBe(0);
  await expect(
    user.mutation(api.debts.pay, { submissionId: "again", input }),
  ).rejects.toThrow();
});

it.each([
  ["VND", 4],
  ["KWD", 0.004],
  ["USDT", 0.000004],
] as const)(
  "preserves the smallest %s unit across charges and reversal",
  async (currency, expense) => {
    const { user, accountId, debtId, payment, balances, month } = await fixture(
      {
        ...opening.input,
        currency,
        principal: 1000000n,
        interest: 10n,
        fees: 4n,
      },
    );
    await postNew(user, {
      kind: "opening",
      accountId,
      occurredOn: day,
      money: { currency, amount: 1234567n },
    });
    const before = await balances();
    const input = {
      ...payment.input,
      principal: 100001n,
      interest: 10n,
      fees: 5n,
      bookedInterest: 8n,
      bookedFees: 3n,
    };
    const id = await user.mutation(api.debts.pay, { ...payment, input });
    expect(await balances()).toMatchObject({
      debts: [
        {
          currency,
          principal: 899999n,
          interest: 2n,
          fees: 1n,
          total: 900002n,
        },
      ],
      netWorthByCurrency: [{ currency, amount: 234549n }],
    });
    expect(await user.query(api.ledger.balances, {})).toMatchObject([
      { accountId, currency, balance: 1134551n },
    ]);
    expect(
      (await user.query(api.debts.history, { debtId })).movements,
    ).toMatchObject([
      { change: 1000014n, expense: 0n },
      {
        transactionId: id,
        principal: 100001n,
        interest: 10n,
        fees: 5n,
        change: -100012n,
        expense: 4n,
      },
    ]);
    expect(
      periodTotals(await month(), "all", currency, {}).expense,
    ).toBeCloseTo(expense, 10);
    await user.mutation(api.ledger.remove, { id, expectedVersion: 1 });
    expect(await balances()).toEqual(before);
    expect(await month()).toEqual([]);
  },
);

it("replays receipts, rejects changed requests, and reverses a payment without orphaning history", async () => {
  const { user, payment, debtId, transactionId, balances, month } =
    await fixture();
  const before = await balances();
  expect(await user.mutation(api.debts.open, opening)).toEqual({
    debtId,
    transactionId,
  });
  const id = await user.mutation(api.debts.pay, payment);
  expect(await user.mutation(api.debts.pay, payment)).toBe(id);
  await expect(
    user.mutation(api.debts.pay, {
      ...payment,
      input: { ...payment.input, fees: 0n },
    }),
  ).rejects.toThrow("SUBMISSION_CONFLICT");
  expect(
    (await user.query(api.debts.history, { debtId })).movements.map(
      (m) => m.transactionId,
    ),
  ).toEqual([transactionId, id]);
  await expect(
    user.mutation(api.ledger.remove, { id: transactionId, expectedVersion: 1 }),
  ).rejects.toThrow("payments first");
  await expect(
    user.mutation(api.ledger.replace, {
      id,
      expectedVersion: 1,
      operation: {
        kind: "expense",
        accountId: payment.input.accountId,
        money: { amount: 1n, currency: "USD" },
        occurredOn: day,
      },
    }),
  ).rejects.toThrow();
  await user.mutation(api.ledger.remove, { id, expectedVersion: 1 });
  await expect(user.mutation(api.debts.pay, payment)).rejects.toThrow(
    "SUBMISSION_REMOVED",
  );
  expect(await user.query(api.ledger.balances, {})).toEqual([]);
  expect(await balances()).toEqual(before);
  expect(await month()).toEqual([]);
  expect(
    (await user.query(api.debts.history, { debtId })).movements,
  ).toMatchObject([{ transactionId, version: 1 }]);
  await user.mutation(api.ledger.remove, {
    id: transactionId,
    expectedVersion: 1,
  });
  expect(await balances()).toEqual({ debts: [], netWorthByCurrency: [] });
});

it("distinguishes how equal payments settle booked interest and fees", async () => {
  const { user, debtId, payment, balances } = await fixture({
    ...opening.input,
    interest: 500n,
    fees: 100n,
  });
  const input = {
    ...payment.input,
    principal: 2000n,
    interest: 400n,
    fees: 100n,
  };
  const splits = [
    { bookedInterest: 300n, bookedFees: 0n },
    { bookedInterest: 200n, bookedFees: 100n },
  ];
  for (const [index, booked] of splits.entries())
    await user.mutation(api.debts.pay, {
      submissionId: "allocation-" + index,
      input: { ...input, ...booked },
    });
  const { movements } = await user.query(api.debts.history, { debtId });
  expect(movements).toMatchObject([
    { change: 100600n, bookedInterest: 0n, bookedFees: 0n },
    ...splits.map((booked) => ({ ...booked, change: -2300n, expense: 200n })),
  ]);
  expect((await balances()).debts).toMatchObject([
    { principal: 96000n, interest: 0n, fees: 0n },
  ]);
});

it("rejects invalid splits, dates, currency and foreign cash without consuming the receipt", async () => {
  const { user, asBob, payment, balances } = await fixture();
  const foreign = await asBob.mutation(api.ledger.createAccount, {
    name: "Bob",
    currencies: [],
  });
  for (const change of [
    { principal: -1n },
    { fees: -1n },
    { interest: -1n },
    { principal: 100001n },
    { principal: 0n, interest: 0n, fees: 0n },
    { occurredOn: "2025-12-31" },
    { currency: "EUR" },
    { accountId: foreign },
    { interest: 9007199254740992n },
    { interest: 9007199254740991n },
  ]) {
    await expect(
      user.mutation(api.debts.pay, {
        ...payment,
        input: { ...payment.input, ...change },
      }),
    ).rejects.toThrow();
  }
  expect(await user.query(api.ledger.balances, {})).toEqual([]);
  await user.mutation(api.debts.pay, {
    ...payment,
    input: { ...payment.input, principal: 100000n },
  });
  expect((await balances()).debts[0].total).toBe(0n);
});

it("settles the largest safe VND amount once across ledger and debt submission IDs", async () => {
  const max = BigInt(Number.MAX_SAFE_INTEGER);
  const { user, accountId, payment, balances, month } = await fixture({
    ...opening.input,
    currency: "VND",
    principal: max - 3n,
    interest: 2n,
    fees: 1n,
  });
  const money = { currency: "VND", amount: max };
  await user.mutation(api.ledger.post, {
    submissionId: "cash",
    operation: { kind: "opening", accountId, money, occurredOn: day },
  });
  const input = {
    ...payment.input,
    principal: max - 3n,
    interest: 2n,
    fees: 1n,
    bookedInterest: 2n,
    bookedFees: 1n,
  };
  await expect(
    user.mutation(api.debts.pay, { submissionId: "cash", input }),
  ).rejects.toThrow("SUBMISSION_CONFLICT");
  const id = await user.mutation(api.debts.pay, { ...payment, input });
  await expect(
    user.mutation(api.ledger.post, {
      submissionId: payment.submissionId,
      operation: {
        kind: "expense",
        accountId,
        money,
        occurredOn: input.occurredOn,
      },
    }),
  ).rejects.toThrow("SUBMISSION_CONFLICT");
  await expect(
    user.mutation(api.ledger.remove, {
      id,
      expectedVersion: 1,
      paymentChoice: "reopen",
    }),
  ).rejects.toThrow("NO_LINKED_PAYMENT");
  expect(await balances()).toMatchObject({
    debts: [{ total: 0n }],
    netWorthByCurrency: [{ currency: "VND", amount: 0n }],
  });
  expect(periodTotals(await month(), "all", "VND", {}).expense).toBe(0);
  await user.mutation(api.ledger.remove, { id, expectedVersion: 1 });
  expect((await balances()).debts[0].total).toBe(max);
  expect((await user.query(api.ledger.balances, {}))[0].balance).toBe(max);
});

it("separates currencies and debts with identical creditors, including new and previously booked charges", async () => {
  const { user, payment, debtId, balances } = await fixture({
    ...opening.input,
    interest: 1000n,
    fees: 200n,
  });
  const other = await user.mutation(api.debts.open, {
    submissionId: "eur",
    input: { ...opening.input, type: "card", currency: "EUR" },
  });
  await user.mutation(api.debts.pay, {
    ...payment,
    input: { ...payment.input, bookedInterest: 1000n, bookedFees: 200n },
  });
  const { netWorthByCurrency, debts } = await balances();
  expect(netWorthByCurrency).toEqual(
    expect.arrayContaining([
      { currency: "EUR", amount: -100000n },
      { currency: "USD", amount: -103000n },
    ]),
  );
  expect(debts.find((d) => d.debtId === other.debtId)?.total).toBe(100000n);
  const { movements } = await user.query(api.debts.history, { debtId });
  expect(movements).toMatchObject([
    { change: 101200n, expense: 0n },
    {
      change: -13200n,
      expense: 1800n,
      principal: 12000n,
      interest: 2500n,
      fees: 500n,
    },
  ]);
});

it("keeps distinct equal payments and charge-only payments in the debt history", async () => {
  const { user, payment, balances, debtId } = await fixture();
  for (const submissionId of ["first", "second"])
    await user.mutation(api.debts.pay, { ...payment, submissionId });
  await user.mutation(api.debts.pay, {
    ...payment,
    input: { ...payment.input, principal: 0n },
  });
  expect((await balances()).debts[0].total).toBe(76000n);
  expect(
    (await user.query(api.debts.history, { debtId })).movements.map(
      (m) => m.change,
    ),
  ).toEqual([100000n, -12000n, -12000n, 0n]);
});

it("rolls back invalid openings without leaving a liability or blocking a retry", async () => {
  const { asAlice: user } = await setup();
  for (const change of [
    { creditor: " " },
    { nextDueOn: "2026-02-30" },
    { principal: 0n },
    { principal: -1n },
    { principal: 9007199254740991n, fees: 1n },
    { occurredOn: "2026-13-01" },
  ]) {
    await expect(
      user.mutation(api.debts.open, {
        ...opening,
        input: { ...opening.input, ...change },
      }),
    ).rejects.toThrow();
  }
  expect((await user.query(api.debts.balances, {})).debts).toEqual([]);
  await user.mutation(api.debts.open, opening);
  expect((await user.query(api.debts.balances, {})).debts).toHaveLength(1);
});

it("pages one debt chronologically and scopes identical submissions by owner", async () => {
  const { user, asBob, debtId, payment, balances } = await fixture();
  const other = await asBob.mutation(api.debts.open, opening);
  expect(other.debtId).not.toBe(debtId);
  for (let index = 0; index < 25; index++) {
    await user.mutation(api.debts.pay, {
      submissionId: "partial-" + index,
      input: { ...payment.input, principal: 1n, interest: 0n, fees: 0n },
    });
  }
  const first = await user.query(api.debts.history, { debtId });
  expect(first.nextCursor).toBeTruthy();
  const last = await user.query(api.debts.history, {
    debtId,
    cursor: first.nextCursor,
  });
  expect(last.nextCursor).toBeNull();
  const rows = [...first.movements, ...last.movements];
  expect(new Set(rows.map((r) => r.transactionId)).size).toBe(26);
  expect(rows.reduce((sum, row) => sum + row.change, 0n)).toBe(
    (await balances()).debts[0].total,
  );
  expect((await asBob.query(api.debts.balances, {})).debts[0].total).toBe(
    100000n,
  );
});
