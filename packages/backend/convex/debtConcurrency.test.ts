import { expect, it } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { setup, type Harness } from "./testing/harness.fixture";
import { debtMonth, opening, split } from "./testing/debts.fixture";
import { day, postNew } from "./testing/ledger.fixture";

async function wallet(user: Harness["asAlice"], details = opening.input) {
  const accountId = await user.mutation(api.ledger.createAccount, {
    name: "Cash",
    currencies: ["USD"],
  });
  await postNew(user, {
    kind: "opening",
    accountId,
    occurredOn: day,
    money: { currency: "USD", amount: details.principal },
  });
  const { debtId, transactionId } = await user.mutation(api.debts.open, {
    ...opening,
    input: details,
  });
  const input = { ...split, accountId, debtId };
  async function read() {
    const balances = await user.query(api.ledger.balances, {});
    const { debts, netWorthByCurrency } = await user.query(
      api.debts.balances,
      {},
    );
    const { movements } = await user.query(api.debts.history, { debtId });
    return { balances, debts, netWorthByCurrency, movements };
  }
  return { input, read, transactionId };
}

async function expectSingleReversal(
  user: Harness["asAlice"],
  id: Id<"ledgerTransactions">,
) {
  const reverse = () =>
    user.mutation(api.ledger.remove, { id, expectedVersion: 1 });
  const results = await Promise.allSettled([reverse(), reverse()]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(
    results.find((r) => r.status === "rejected")?.reason.message,
  ).toContain("Unknown transaction");
}

it("creates one liability and one debit when two devices submit the same requests", async () => {
  const { asAlice } = await setup();
  const open = () => asAlice.mutation(api.debts.open, opening);
  const [first, second] = await Promise.all([open(), open()]);
  expect(second).toEqual(first);
  const { input, read } = await wallet(asAlice);
  const before = await read();
  const pay = () =>
    asAlice.mutation(api.debts.pay, { submissionId: "pay", input });
  const [id, replay] = await Promise.all([pay(), pay()]);
  expect(replay).toBe(id);
  expect(await read()).toMatchObject({
    balances: [{ balance: 85000n }],
    debts: [{ principal: 88000n }],
    netWorthByCurrency: [{ amount: -3000n }],
    movements: [
      { transactionId: first.transactionId },
      { transactionId: id, change: -12000n, expense: 3000n },
    ],
  });
  await expectSingleReversal(asAlice, id);
  await expect(pay()).rejects.toThrow("SUBMISSION_REMOVED");
  expect(await read()).toEqual(before);
});

it("reverses the middle payment once and preserves a later retry after booked charges reopen", async () => {
  const { asAlice: user } = await setup();
  const { input, read, transactionId } = await wallet(user, {
    ...opening.input,
    principal: 10000n,
    interest: 500n,
    fees: 125n,
  });
  const payment = { ...input, principal: 2000n, interest: 400n, fees: 100n };
  const first = await user.mutation(api.debts.pay, {
    submissionId: "first",
    input: { ...payment, bookedInterest: 200n, bookedFees: 50n },
  });
  const second = {
    submissionId: "second",
    input: {
      ...payment,
      occurredOn: "2026-02-02",
      bookedInterest: 300n,
      bookedFees: 75n,
    },
  };
  const middle = await user.mutation(api.debts.pay, second);
  const third = {
    submissionId: "third",
    input: { ...payment, occurredOn: "2026-02-03" },
  };
  const last = await user.mutation(api.debts.pay, third);

  const report = async () => ({
    ...(await read()),
    ...(await debtMonth(user, input.debtId, "2026-02")),
  });
  const paid = await report();
  expect(paid).toMatchObject({
    balances: [{ balance: 2500n }],
    debts: [{ principal: 4000n, interest: 0n, fees: 0n, total: 4000n }],
    netWorthByCurrency: [{ currency: "USD", amount: -1500n }],
    movements: [
      { transactionId, change: 10625n, expense: 0n },
      { transactionId: first, change: -2250n, expense: 250n },
      { transactionId: middle, change: -2375n, expense: 125n },
      {
        transactionId: last,
        principal: 2000n,
        interest: 400n,
        fees: 100n,
        change: -2000n,
        expense: 500n,
      },
    ],
    expense: 8.75,
    liability: 6625n,
  });

  await expectSingleReversal(user, middle);
  const reversed = await report();
  expect(reversed).toMatchObject({
    balances: [{ balance: 5000n }],
    debts: [{ principal: 6000n, interest: 300n, fees: 75n, total: 6375n }],
    netWorthByCurrency: [{ currency: "USD", amount: -1375n }],
    movements: paid.movements.filter((m) => m.transactionId !== middle),
    expense: 7.5,
    liability: 4250n,
  });
  await expect(user.mutation(api.debts.pay, second)).rejects.toThrow(
    "SUBMISSION_REMOVED",
  );
  await expect(
    user.mutation(api.debts.pay, { ...third, submissionId: "new" }),
  ).rejects.toThrow("Specify previously booked charges");
  await expect(
    user.mutation(api.debts.pay, {
      ...third,
      input: { ...third.input, bookedInterest: 300n, bookedFees: 75n },
    }),
  ).rejects.toThrow("SUBMISSION_CONFLICT");
  expect(await user.mutation(api.debts.pay, third)).toBe(last);
  expect(await report()).toEqual(reversed);
});

it("rejects a racing change of split even when the total and request ID match", async () => {
  const { asAlice } = await setup();
  const { input, read } = await wallet(asAlice);
  const choices = [input, { ...input, principal: 12500n, interest: 2000n }];
  const send = (choice: typeof input) =>
    asAlice.mutation(api.debts.pay, { submissionId: "same", input: choice });
  const results = await Promise.allSettled(choices.map(send));
  const winner = results.findIndex((r) => r.status === "fulfilled");
  expect(winner).toBeGreaterThanOrEqual(0);
  const other = 1 - winner;
  expect(results[other]).toMatchObject({
    status: "rejected",
    reason: { data: { code: "SUBMISSION_CONFLICT" } },
  });
  const selected = choices[winner];
  const id = await send(selected);
  await expect(send(choices[other])).rejects.toThrow("SUBMISSION_CONFLICT");
  const expense = selected.interest + selected.fees;
  expect(await read()).toMatchObject({
    balances: [{ balance: 85000n }],
    debts: [{ principal: opening.input.principal - selected.principal }],
    netWorthByCurrency: [{ amount: -expense }],
    movements: [
      { change: opening.input.principal },
      { transactionId: id, principal: selected.principal, expense },
    ],
  });
});

it("rejects the excess concurrent payment and allows the unused ID after reversal", async () => {
  const { asAlice } = await setup();
  const { input, read } = await wallet(asAlice);
  const before = await read();
  const pay = (submissionId: string) =>
    asAlice.mutation(api.debts.pay, {
      submissionId,
      input: { ...input, principal: 60000n },
    });
  const results = await Promise.allSettled([pay("one"), pay("two")]);
  const ok = results.find((r) => r.status === "fulfilled");
  const error = results.find((r) => r.status === "rejected");
  expect(error?.reason.message).toContain("Payment exceeds outstanding debt");
  if (!ok) throw new Error("No accepted payment");
  const paid = await read();
  expect(paid).toMatchObject({
    balances: [{ balance: 37000n }],
    debts: [{ principal: 40000n }],
    netWorthByCurrency: [{ amount: -3000n }],
    movements: [
      { change: opening.input.principal },
      { transactionId: ok.value, change: -60000n },
    ],
  });
  await asAlice.mutation(api.ledger.remove, {
    id: ok.value,
    expectedVersion: 1,
  });
  expect(await read()).toEqual(before);
  const retry = await pay(results[0].status === "rejected" ? "one" : "two");
  expect(retry).not.toBe(ok.value);
  expect((await read()).debts).toEqual(paid.debts);
});

it.each(["interest", "fees"] as const)(
  "clears previously booked %s only once across distinct payments",
  async (field) => {
    const { asAlice } = await setup();
    const { input, read } = await wallet(asAlice, {
      ...opening.input,
      [field]: split[field],
    });
    const pay = (submissionId: string) =>
      asAlice.mutation(api.debts.pay, {
        submissionId,
        input: {
          ...input,
          bookedInterest: field === "interest" ? split.interest : 0n,
          bookedFees: field === "fees" ? split.fees : 0n,
        },
      });
    const results = await Promise.allSettled([pay("one"), pay("two")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(
      results.find((r) => r.status === "rejected")?.reason.message,
    ).toContain("Payment exceeds outstanding debt");
    expect(await read()).toMatchObject({
      balances: [{ balance: 85000n }],
      debts: [{ total: 88000n, interest: 0n, fees: 0n }],
      netWorthByCurrency: [{ amount: -3000n }],
      movements: [
        { change: opening.input.principal + split[field] },
        {
          change: -split.principal - split[field],
          expense: 3000n - split[field],
        },
      ],
    });
  },
);

it("cannot leave an orphaned payment when removing the opening concurrently", async () => {
  const { asAlice } = await setup();
  const { input, read, transactionId } = await wallet(asAlice);
  const [payment, removal] = await Promise.allSettled([
    asAlice.mutation(api.debts.pay, { submissionId: "pay", input }),
    asAlice.mutation(api.ledger.remove, {
      id: transactionId,
      expectedVersion: 1,
    }),
  ]);
  if (payment.status === "fulfilled") {
    expect(removal.status).toBe("rejected");
    if (removal.status === "rejected")
      expect(removal.reason.message).toContain("Remove debt payments first");
    expect(await read()).toMatchObject({
      balances: [{ balance: 85000n }],
      debts: [{ principal: 88000n }],
      movements: [
        { transactionId },
        { transactionId: payment.value, change: -12000n },
      ],
    });
  } else {
    expect(removal.status).toBe("fulfilled");
    expect(payment.reason.message).toContain("Not found");
    expect(await asAlice.query(api.debts.balances, {})).toEqual({
      debts: [],
      netWorthByCurrency: [{ currency: "USD", amount: 100000n }],
    });
    await expect(
      asAlice.query(api.debts.history, { debtId: input.debtId }),
    ).rejects.toThrow("Not found");
  }
});

it("commits both distinct payments when their principal exactly settles the debt", async () => {
  const { asAlice } = await setup();
  const { input, read } = await wallet(asAlice);
  const pay = (submissionId: string, principal: bigint) =>
    asAlice.mutation(api.debts.pay, {
      submissionId,
      input: { ...input, principal, interest: 0n, fees: 0n },
    });
  const ids = await Promise.all([pay("first", 40000n), pay("second", 60000n)]);
  const result = await read();
  expect(result.balances).toMatchObject([{ balance: 0n }]);
  expect(result.debts).toMatchObject([{ total: 0n, principal: 0n }]);
  expect(result.netWorthByCurrency).toEqual([{ currency: "USD", amount: 0n }]);
  expect(
    result.movements
      .slice(1)
      .map((m) => m.transactionId)
      .sort(),
  ).toEqual(ids.sort());
});

it("returns a complete state per query while a payment commits", async () => {
  const { asAlice: user } = await setup();
  const { input } = await wallet(user);
  const queries = () =>
    Promise.all([
      user.query(api.ledger.accounts, {}),
      user.query(api.ledger.balances, {}),
      user.query(api.ledger.month, { month: "2026-02" }),
      user.query(api.debts.balances, {}),
      user.query(api.debts.history, { debtId: input.debtId }),
    ]);
  const before = await queries();
  const [, during] = await Promise.all([
    user.mutation(api.debts.pay, { submissionId: "pay", input }),
    queries(),
  ]);
  const after = await queries();
  expect(after[1]).toMatchObject([{ balance: 85000n }]);
  expect(after[3]).toMatchObject({
    debts: [{ principal: 88000n }],
    netWorthByCurrency: [{ amount: -3000n }],
  });
  during.forEach((result, i) => {
    expect([before[i], after[i]]).toContainEqual(result);
  });
});

it("scopes matching receipt IDs and reversals to their owner across concurrent payments", async () => {
  const { asAlice, asBob } = await setup();
  const [a, b] = await Promise.all([wallet(asAlice), wallet(asBob)]);
  const [idA, idB] = await Promise.all([
    asAlice.mutation(api.debts.pay, { submissionId: "pay", input: a.input }),
    asBob.mutation(api.debts.pay, {
      submissionId: "pay",
      input: { ...b.input, principal: 20000n },
    }),
  ]);
  expect(idA).not.toBe(idB);
  const bob = await b.read();
  expect(bob.debts).toMatchObject([{ principal: 80000n }]);
  await expect(
    asAlice.query(api.debts.history, { debtId: b.input.debtId }),
  ).rejects.toThrow("Not found");
  await expect(
    asAlice.mutation(api.debts.pay, {
      submissionId: "foreign",
      input: { ...a.input, debtId: b.input.debtId },
    }),
  ).rejects.toThrow("Not found");
  await expect(
    asAlice.mutation(api.ledger.remove, { id: idB, expectedVersion: 1 }),
  ).rejects.toThrow("Unknown transaction");
  await asAlice.mutation(api.ledger.remove, { id: idA, expectedVersion: 1 });
  expect((await a.read()).debts).toMatchObject([{ principal: 100000n }]);
  expect(await b.read()).toEqual(bob);
});
