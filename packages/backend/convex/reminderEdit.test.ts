import { expect, it, beforeEach, afterEach, vi } from "vitest";
import { api } from "./_generated/api";
import { setup } from "./testing/harness.fixture";
import { rent } from "./testing/isolation/reminders.fixture";

beforeEach(() => {
  vi.setSystemTime(new Date("2026-12-23T18:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

const increase = { amount: 120000n, currency: "USD" };
const feb = "2027-02-05";

async function example(dueOn = rent.dueOn) {
  const { asBob: user, asAlice } = await setup();
  const accountId = await user.mutation(api.ledger.createAccount, {
    name: "Wise",
    currencies: [],
  });
  const fields = { ...rent, accountId, dueOn };
  const id = await user.mutation(api.reminders.create, fields);
  const current = async () =>
    (await user.query(api.reminders.list, {})).page[0];
  const history = async () =>
    (await user.query(api.reminders.history, { id })).page;
  const pay = async () => {
    const row = await current();
    return user.mutation(api.reminders.markPaidOnly, {
      id,
      expectedVersion: row.version,
      dueOn: row.dueOn,
      paidOn: row.dueOn,
    });
  };
  return { user, asAlice, id, fields, current, history, pay };
}

it("applies a rent increase to future installments without rewriting the linked debit", async () => {
  const { user, id, fields, history, pay } = await example();
  await user.mutation(api.reminders.pay, {
    id,
    expectedVersion: 1,
    dueOn: fields.dueOn,
    movement: {
      operation: {
        kind: "expense",
        money: fields.money,
        accountId: fields.accountId,
        occurredOn: "2027-01-10",
      },
    },
  });
  const before = await history();
  const month = () => user.query(api.ledger.month, { month: "2027-01" });
  const ledger = await month();
  await user.mutation(api.reminders.update, {
    ...fields,
    id,
    expectedVersion: 2,
    dueOn: feb,
    money: increase,
  });
  expect(await history()).toEqual(before);
  await pay();
  expect(await history()).toMatchObject([
    { money: increase, installment: 2 },
    before[0],
  ]);
  expect(await month()).toEqual(ledger);
});

it("keeps reopened installments at their historical amount and account", async () => {
  const { user, id, fields, history, pay, current } = await example();
  await user.mutation(api.reminders.pay, {
    id,
    expectedVersion: 1,
    dueOn: fields.dueOn,
    movement: {
      operation: {
        kind: "expense",
        money: fields.money,
        accountId: fields.accountId,
        occurredOn: fields.dueOn,
      },
    },
  });
  const transactionId = (await history())[0].transactionId;
  if (!transactionId) throw new Error("Missing debit");
  await user.mutation(api.ledger.remove, {
    id: transactionId,
    expectedVersion: 1,
    paymentChoice: "reopen",
  });
  const edit = {
    ...fields,
    id,
    expectedVersion: 3,
    money: increase,
    accountId: null,
  };
  await expect(
    user.mutation(api.reminders.update, { ...edit, dueOn: feb }),
  ).rejects.toThrow("SCHEDULE_LOCKED");
  await user.mutation(api.reminders.update, edit);
  await pay();
  expect((await current()).dueOn).toBe(feb);
  await pay();
  expect(await history()).toMatchObject([
    { money: increase, accountId: null },
    { money: rent.money, accountId: fields.accountId },
  ]);
});

it("rejects stale edits, duplicate due dates, foreign accounts and invalid amounts atomically", async () => {
  const { user, asAlice, id, fields, current, pay } = await example();
  const accountId = await asAlice.mutation(api.ledger.createAccount, {
    name: "Other",
    currencies: [],
  });
  await pay();
  const before = await current();
  const edit = { ...fields, id, expectedVersion: 2, dueOn: feb };
  for (const changes of [
    { expectedVersion: 1 },
    { dueOn: rent.dueOn },
    { accountId },
    { money: { currency: "USD", amount: -1n } },
    { installmentsTotal: 1 },
  ]) {
    await expect(
      user.mutation(api.reminders.update, { ...edit, ...changes }),
    ).rejects.toThrow();
  }
  expect(await current()).toEqual(before);
});

it("preserves month-end anchors and resets them only on explicit rescheduling", async () => {
  const { user, id, fields, current, pay } = await example("2027-01-31");
  await pay();
  await user.mutation(api.reminders.update, {
    ...fields,
    id,
    expectedVersion: 2,
    dueOn: "2027-02-28",
    money: increase,
  });
  await pay();
  expect((await current()).dueOn).toBe("2027-03-31");
  await user.mutation(api.reminders.update, {
    ...fields,
    id,
    expectedVersion: 4,
    dueOn: "2027-03-20",
    frequency: "CUSTOM_MONTHS",
    intervalMonths: 2,
  });
  await pay();
  expect((await current()).dueOn).toBe("2027-05-20");
});

it("uses the amount in effect for each overdue installment across increases", async () => {
  const { user, id, fields, pay, current, history } =
    await example("2026-10-05");
  const latest = { amount: 140000n, currency: "USD" };
  await user.mutation(api.reminders.update, {
    ...fields,
    id,
    expectedVersion: 1,
    money: increase,
  });
  vi.setSystemTime(new Date("2027-01-15T12:00:00Z"));
  await user.mutation(api.reminders.update, {
    ...fields,
    id,
    expectedVersion: 2,
    money: latest,
  });
  for (const expected of [
    rent.money,
    rent.money,
    rent.money,
    increase,
    latest,
  ]) {
    expect((await current()).dueMoney).toEqual(expected);
    await pay();
    expect((await history())[0].money).toEqual(expected);
  }
});

it("keeps today's amount using the saved time zone even when the device is abroad", async () => {
  const { user, id, fields, pay, history } = await example("2026-12-24");
  await user.mutation(api.preferences.save, {
    expectedVersion: 0,
    baseCurrency: "USD",
    currencies: ["USD"],
    timezone: "Asia/Ho_Chi_Minh",
    defaultAccountId: null,
  });
  await user.mutation(api.reminders.update, {
    ...fields,
    id,
    expectedVersion: 1,
    money: increase,
    deviceTimezone: "America/New_York",
  });
  await pay();
  expect((await history())[0].money).toEqual(rent.money);
});
