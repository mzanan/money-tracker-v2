import { expect, it } from "vitest";
import { api } from "./_generated/api";
import { setup } from "./testing/harness.fixture";
import { rent } from "./testing/isolation/reminders.fixture";

async function example(installmentsTotal: number | null = null) {
  const { asBob: user, asAlice } = await setup();
  const accountId = await user.mutation(api.ledger.createAccount, {
    name: "Wise",
    currencies: [],
  });
  const id = await user.mutation(api.reminders.create, {
    ...rent,
    installmentsTotal,
  });
  const current = async () =>
    (await user.query(api.reminders.list, {})).page[0];
  const history = async () =>
    (await user.query(api.reminders.history, { id })).page;
  const balance = async () =>
    (await user.query(api.ledger.balances, {}))[0]?.balance ?? 0n;
  const pay = async () => {
    const { dueOn, version } = await current();
    const paymentId = await user.mutation(api.reminders.pay, {
      id,
      dueOn,
      expectedVersion: version,
      movement: {
        operation: {
          kind: "expense",
          accountId,
          occurredOn: dueOn,
          money: rent.money,
        },
      },
    });
    const payment = (await history()).find((p) => p._id === paymentId);
    if (!payment?.transactionId) throw new Error("Missing link");
    return { id: payment.transactionId, expectedVersion: 1 };
  };
  const reopen = (target: Awaited<ReturnType<typeof pay>>) =>
    user.mutation(api.ledger.remove, { ...target, paymentChoice: "reopen" });
  return { user, asAlice, pay, reopen, current, history, balance };
}

it("requires a choice, ownership and a fresh version before deleting a linked expense", async () => {
  const { user, asAlice, pay, history, current, balance } = await example();
  const target = await pay();
  const before = await history();
  await expect(user.mutation(api.ledger.remove, target)).rejects.toMatchObject({
    data: { code: "PAYMENT_CHOICE_REQUIRED" },
  });
  await expect(
    asAlice.mutation(api.ledger.remove, { ...target, paymentChoice: "reopen" }),
  ).rejects.toThrow("Unknown transaction");
  await expect(
    user.mutation(api.ledger.remove, {
      ...target,
      expectedVersion: 2,
      paymentChoice: "keepPaid",
    }),
  ).rejects.toThrow("STALE_VERSION");
  expect(await balance()).toBe(-rent.money.amount);
  expect(await history()).toEqual(before);
  expect(await current()).toMatchObject({
    installmentsPaid: 1,
    dueOn: "2027-02-05",
  });
});

it("keeps a completed payment without keeping the deleted debit", async () => {
  const { user, pay, history, current, balance } = await example(1);
  const target = await pay();
  await user.mutation(api.ledger.remove, {
    ...target,
    paymentChoice: "keepPaid",
  });
  expect(await balance()).toBe(0n);
  expect(await history()).toMatchObject([
    {
      transactionId: null,
      paidOn: rent.dueOn,
      installment: 1,
      money: rent.money,
    },
  ]);
  expect(await current()).toMatchObject({ active: false, installmentsPaid: 1 });
});

it("resumes in March after repaying January when February was already paid", async () => {
  const { pay, reopen, history, current, balance } = await example();
  const jan = await pay();
  const feb = await pay();
  await reopen(jan);
  expect(await current()).toMatchObject({
    dueOn: rent.dueOn,
    installmentsPaid: 1,
  });
  expect(await history()).toMatchObject([
    { transactionId: feb.id, installment: 2 },
  ]);
  expect(await balance()).toBe(-rent.money.amount);
  await pay();
  expect(await current()).toMatchObject({
    dueOn: "2027-03-05",
    installmentsPaid: 2,
  });
  expect(await history()).toMatchObject([
    { installment: 2 },
    { installment: 1 },
  ]);
  expect(await balance()).toBe(-2n * rent.money.amount);
});

it("reopens multiple nonconsecutive installments and completes again in order", async () => {
  const { pay, reopen, current, history } = await example(3);
  const jan = await pay();
  await pay();
  const march = await pay();
  await reopen(march);
  await reopen(jan);
  expect(await current()).toMatchObject({
    active: true,
    dueOn: rent.dueOn,
    installmentsPaid: 1,
  });
  await pay();
  expect(await current()).toMatchObject({
    active: true,
    dueOn: "2027-03-05",
    installmentsPaid: 2,
  });
  await pay();
  expect(await current()).toMatchObject({ active: false, installmentsPaid: 3 });
  expect(await history()).toMatchObject([
    { installment: 3 },
    { installment: 2 },
    { installment: 1 },
  ]);
});

it("allows deletion only before the first payment and rejects stale deletion", async () => {
  const { user, current } = await example();
  const { _id: id } = await current();
  await user.mutation(api.reminders.stop, { id, expectedVersion: 1 });
  await expect(
    user.mutation(api.reminders.remove, { id, expectedVersion: 1 }),
  ).rejects.toThrow("STALE_VERSION");
  await user.mutation(api.reminders.remove, { id, expectedVersion: 2 });
  expect(await current()).toBeUndefined();
});

it("stops future payments without removing the movement or its link", async () => {
  const { user, history, balance, current, pay } = await example();
  const target = await pay();
  const { _id: id, version } = await current();
  await expect(
    user.mutation(api.reminders.stop, { id, expectedVersion: 1 }),
  ).rejects.toThrow("STALE_VERSION");
  await user.mutation(api.reminders.stop, { id, expectedVersion: version });
  expect(await current()).toMatchObject({ active: false, version: 3 });
  await expect(pay()).rejects.toThrow("Not the current installment");
  await expect(
    user.mutation(api.reminders.remove, { id, expectedVersion: 3 }),
  ).rejects.toThrow("REMINDER_HAS_HISTORY");
  expect(await history()).toMatchObject([{ transactionId: target.id }]);
  expect(await balance()).toBe(-rent.money.amount);
});

it("protects reopened history and does not restart a stopped series after correcting a payment", async () => {
  const { user, current, reopen, pay, history } = await example();
  const target = await pay();
  const { _id: id, version } = await current();
  await user.mutation(api.reminders.stop, { id, expectedVersion: version });
  await reopen(target);
  expect(await history()).toEqual([]);
  const reopened = await current();
  expect(reopened.installmentsPaid).toBe(0);
  await expect(
    user.mutation(api.reminders.remove, {
      id,
      expectedVersion: reopened.version,
    }),
  ).rejects.toThrow("REMINDER_HAS_HISTORY");
  await pay();
  expect(await current()).toMatchObject({ active: false, installmentsPaid: 1 });
});

it("keeps completed reminders with payments made without a ledger movement", async () => {
  const { user, current } = await example(1);
  const { _id: id, dueOn } = await current();
  await user.mutation(api.reminders.markPaidOnly, {
    id,
    dueOn,
    paidOn: dueOn,
    expectedVersion: 1,
  });
  await expect(
    user.mutation(api.reminders.remove, { id, expectedVersion: 2 }),
  ).rejects.toThrow("REMINDER_HAS_HISTORY");
  expect(await current()).toMatchObject({ active: false, installmentsPaid: 1 });
});
