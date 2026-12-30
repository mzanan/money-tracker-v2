import { expect, it } from "vitest";
import { api } from "./_generated/api";
import { setup } from "./testing/harness.fixture";
import { postNew } from "./testing/ledger.fixture";
import { rent } from "./testing/isolation/reminders.fixture";

async function example() {
  const { asBob: user, asAlice } = await setup();
  const accountId = await user.mutation(api.ledger.createAccount, {
    name: "Wise",
    currencies: ["USD"],
  });
  const id = await user.mutation(api.reminders.create, rent);
  const args = { id, dueOn: rent.dueOn, expectedVersion: 1 };
  const operation = {
    kind: "expense" as const,
    accountId,
    occurredOn: "2027-01-10",
    money: { currency: "USD", amount: 99000n },
    note: "Apartment",
  };
  const history = async () =>
    (await user.query(api.reminders.history, { id })).page;
  const balance = async () =>
    (await user.query(api.ledger.balances, {}))[0]?.balance;
  const month = async () =>
    (await user.query(api.ledger.month, { month: "2027-01" })).movements;
  return { user, asAlice, args, operation, history, balance, month };
}

it("posts the actual debit once across simultaneous confirmations", async () => {
  const { user, args, operation, history, balance, month } = await example();
  const pay = () =>
    user.mutation(api.reminders.pay, { ...args, movement: { operation } });
  const results = await Promise.allSettled([pay(), pay()]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  const rows = await month();
  expect(rows).toHaveLength(1);
  expect(rows[0].transaction.recurringId).toBe(args.id);
  expect(await history()).toMatchObject([
    {
      transactionId: rows[0].transaction.id,
      paidOn: operation.occurredOn,
      dueOn: args.dueOn,
      money: operation.money,
      accountId: operation.accountId,
    },
  ]);
  expect(await balance()).toBe(-99000n);
});

it("links an existing debit without reposting and keeps a correction attached", async () => {
  const { user, args, operation, history, balance, month } = await example();
  const id = await postNew(user, operation);
  const link = (expectedVersion: number) =>
    user.mutation(api.reminders.pay, {
      ...args,
      movement: { id, expectedVersion },
    });
  await expect(link(2)).rejects.toThrow("STALE_VERSION");
  expect(await history()).toEqual([]);
  await link(1);
  expect(await balance()).toBe(-99000n);
  expect((await month())[0].transaction).toMatchObject({
    id,
    version: 2,
    note: operation.note,
    recurringId: args.id,
  });
  await expect(
    user.mutation(api.reminders.pay, {
      ...args,
      dueOn: "2027-02-05",
      expectedVersion: 2,
      movement: { id, expectedVersion: 2 },
    }),
  ).rejects.toThrow("already linked");
  const corrected = {
    ...operation,
    occurredOn: "2027-01-11",
    money: { currency: "USD", amount: 89000n },
  };
  await user.mutation(api.ledger.replace, {
    id,
    expectedVersion: 2,
    operation: corrected,
  });
  expect(await history()).toMatchObject([
    {
      transactionId: id,
      money: corrected.money,
      paidOn: corrected.occurredOn,
      dueOn: args.dueOn,
    },
  ]);
  expect((await month())[0].transaction.recurringId).toBe(args.id);
  expect(await balance()).toBe(-89000n);
});

it("leaves the installment open on foreign movement, opening balance or rejected posting", async () => {
  const { user, asAlice, args, operation, history, balance } = await example();
  const other = await asAlice.mutation(api.ledger.createAccount, {
    name: "Wise",
    currencies: [],
  });
  const foreign = await postNew(asAlice, { ...operation, accountId: other });
  const opening = await postNew(user, { ...operation, kind: "opening" });
  for (const id of [foreign, opening])
    await expect(
      user.mutation(api.reminders.pay, {
        ...args,
        movement: { id, expectedVersion: 1 },
      }),
    ).rejects.toThrow();
  for (const bad of [
    { ...operation, accountId: other },
    { ...operation, money: { currency: "EUR", amount: 5n } },
  ])
    await expect(
      user.mutation(api.reminders.pay, {
        ...args,
        movement: { operation: bad },
      }),
    ).rejects.toThrow();
  expect(await history()).toEqual([]);
  expect(await balance()).toBe(99000n);
  expect((await user.query(api.reminders.list, {})).page[0]).toMatchObject({
    version: 1,
    dueOn: args.dueOn,
  });
});

it("keeps the purchase currency distinct from the debit and fee and syncs explicit renames", async () => {
  const { user, args, operation, balance, history } = await example();
  const countervalue = { amount: 25000000n, currency: "VND" };
  await user.mutation(api.reminders.pay, {
    ...args,
    movement: {
      operation: {
        ...operation,
        countervalue,
        fee: { amount: 25n, currency: "USD" },
      },
    },
  });
  const [payment] = await history();
  expect(payment.money).toEqual(countervalue);
  expect(await balance()).toBe(-99025n);
  if (!payment.transactionId) throw new Error("Missing payment");
  const id = payment.transactionId;
  await user.mutation(api.ledger.replace, {
    id,
    expectedVersion: 1,
    operation: { kind: "details", note: "New apartment" },
  });
  expect((await user.query(api.reminders.list, {})).page[0]).toMatchObject({
    label: "New apartment",
    version: 3,
  });
  expect(await balance()).toBe(-99025n);
});

it("does not count linked income twice or turn it into an opening balance", async () => {
  const { user, args, operation, history, balance } = await example();
  const id = await postNew(user, { ...operation, kind: "income" });
  await user.mutation(api.reminders.pay, {
    ...args,
    movement: { id, expectedVersion: 1 },
  });
  await expect(
    user.mutation(api.ledger.replace, {
      id,
      expectedVersion: 2,
      operation: { ...operation, kind: "opening" },
    }),
  ).rejects.toThrow();
  expect(await balance()).toBe(99000n);
  expect(await history()).toMatchObject([{ transactionId: id }]);
});

it("keeps a scheduled receipt distinct from an expense through linking, edits and reopening", async () => {
  const { asBob: user } = await setup();
  const accountId = await user.mutation(api.ledger.createAccount, {
    name: "Wise",
    currencies: [],
  });
  const fields = { ...rent, accountId, label: "Monthly" };
  const id = await user.mutation(api.reminders.create, {
    ...fields,
    direction: "income",
  });
  const list = async () => (await user.query(api.reminders.list, {})).page[0];
  const history = async () =>
    (await user.query(api.reminders.history, { id })).page;
  const expense = {
    kind: "expense" as const,
    accountId,
    occurredOn: rent.dueOn,
    money: rent.money,
  };
  const args = { id, expectedVersion: 1, dueOn: rent.dueOn };
  const debit = await postNew(user, expense);
  for (const movement of [
    { operation: expense },
    { id: debit, expectedVersion: 1 },
  ]) {
    await expect(
      user.mutation(api.reminders.pay, { ...args, movement }),
    ).rejects.toThrow("DIRECTION_MISMATCH");
  }
  expect(await list()).toMatchObject({ dueDirection: "income", version: 1 });
  expect(await history()).toEqual([]);
  const income = { ...expense, kind: "income" as const };
  await user.mutation(api.reminders.pay, {
    ...args,
    movement: { operation: income },
  });
  const [payment] = await history();
  expect(payment.direction).toBe("income");
  if (!payment.transactionId) throw new Error("Missing credit");
  const target = { id: payment.transactionId, expectedVersion: 1 };
  const update = { ...fields, id, expectedVersion: 2, dueOn: "2027-02-05" };
  await user.mutation(api.reminders.update, {
    ...update,
    direction: "expense",
  });
  await expect(
    user.mutation(api.ledger.replace, { ...target, operation: expense }),
  ).rejects.toThrow("DIRECTION_MISMATCH");
  expect(await history()).toEqual([payment]);
  await user.mutation(api.ledger.remove, {
    ...target,
    paymentChoice: "reopen",
  });
  expect(await list()).toMatchObject({
    dueDirection: "income",
    direction: "expense",
  });
  await user.mutation(api.reminders.markPaidOnly, {
    ...args,
    expectedVersion: 4,
    paidOn: rent.dueOn,
  });
  expect(await list()).toMatchObject({
    dueDirection: "expense",
    dueOn: update.dueOn,
  });
  expect(await history()).toMatchObject([{ direction: "income" }]);
});

it("does not guess the direction of legacy reminders or erase it on an older client's edit", async () => {
  const { user, args } = await example();
  const current = async () =>
    (await user.query(api.reminders.list, {})).page[0];
  expect((await current()).dueDirection).toBeNull();
  await user.mutation(api.reminders.update, {
    ...rent,
    ...args,
    direction: "expense",
  });
  await user.mutation(api.reminders.update, {
    ...rent,
    ...args,
    label: "New",
    expectedVersion: 2,
  });
  expect(await current()).toMatchObject({
    label: "New",
    dueDirection: "expense",
  });
});
