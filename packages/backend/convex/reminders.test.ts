import { expect, it } from "vitest";
import { api } from "./_generated/api";
import { setup } from "./testing/harness.fixture";
import { rent } from "./testing/isolation/reminders.fixture";

it.each([
  { label: " " },
  { dueOn: "2027-02-29" },
  { installmentsTotal: 0 },
  { intervalMonths: 2 },
  { frequency: "CUSTOM_MONTHS" as const },
  { money: { amount: 0n, currency: "USD" } },
  { money: { amount: 100n, currency: "BAD" } },
])("rejects invalid reminders %#", async (fields) => {
  const { asBob } = await setup();
  await expect(
    asBob.mutation(api.reminders.create, { ...rent, ...fields }),
  ).rejects.toThrow();
  expect((await asBob.query(api.reminders.list, {})).page).toEqual([]);
});

it("pages reminders by due date without creating payments", async () => {
  const { asBob } = await setup();
  for (let day = 31; day > 0; day--)
    await asBob.mutation(api.reminders.create, {
      ...rent,
      dueOn: "2027-01-" + String(day).padStart(2, "0"),
    });
  const first = await asBob.query(api.reminders.list, {});
  const second = await asBob.query(api.reminders.list, {
    cursor: first.continueCursor,
  });
  expect(first.page).toHaveLength(30);
  expect(second.page).toMatchObject([{ dueOn: "2027-01-31" }]);
  expect(
    (await asBob.query(api.reminders.history, { id: first.page[0]._id })).page,
  ).toEqual([]);
});

it("stores late payments once and completes the last installment without posting a movement", async () => {
  const { asBob } = await setup();
  const id = await asBob.mutation(api.reminders.create, {
    ...rent,
    installmentsTotal: 2,
  });
  const pay = (expectedVersion: number, dueOn: string, paidOn: string) =>
    asBob.mutation(api.reminders.markPaidOnly, {
      id,
      expectedVersion,
      dueOn,
      paidOn,
    });
  const first = () => pay(1, rent.dueOn, "2027-01-10");
  await expect(pay(1, rent.dueOn, "2027-02-29")).rejects.toThrow(
    "Invalid payment date",
  );
  const results = await Promise.allSettled([first(), first()]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  await expect(pay(2, rent.dueOn, "2027-01-10")).rejects.toThrow(
    "Not the current installment",
  );
  await pay(2, "2027-02-05", "2027-02-04");
  await expect(pay(3, "2027-02-05", "2027-02-04")).rejects.toThrow(
    "Not the current installment",
  );
  expect((await asBob.query(api.reminders.history, { id })).page).toMatchObject(
    [
      { installment: 2, dueOn: "2027-02-05", paidOn: "2027-02-04" },
      {
        installment: 1,
        dueOn: rent.dueOn,
        paidOn: "2027-01-10",
        money: rent.money,
      },
    ],
  );
  expect((await asBob.query(api.reminders.list, {})).page).toMatchObject([
    { active: false, installmentsPaid: 2 },
  ]);
  expect(await asBob.query(api.ledger.balances, {})).toEqual([]);
});

it.each([
  ["MONTHLY", "2028-01-31", null, "2028-02-29", "2028-03-31"],
  ["YEARLY", "2028-02-29", null, "2029-02-28", "2030-02-28"],
  ["CUSTOM_MONTHS", "2027-12-31", 2, "2028-02-29", "2028-04-30"],
  ["WEEKLY", "2027-12-31", null, "2028-01-07", "2028-01-14"],
] as const)(
  "keeps the %s calendar independent of payment dates",
  async (frequency, dueOn, intervalMonths, next, last) => {
    const { asBob } = await setup();
    const id = await asBob.mutation(api.reminders.create, {
      ...rent,
      frequency,
      dueOn,
      intervalMonths,
    });
    await asBob.mutation(api.reminders.markPaidOnly, {
      id,
      expectedVersion: 1,
      dueOn,
      paidOn: "2030-01-01",
    });
    await asBob.mutation(api.reminders.markPaidOnly, {
      id,
      expectedVersion: 2,
      dueOn: next,
      paidOn: "2030-01-01",
    });
    expect((await asBob.query(api.reminders.list, {})).page).toMatchObject([
      { dueOn: last, installmentsPaid: 2 },
    ]);
  },
);
