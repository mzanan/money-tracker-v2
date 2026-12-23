import { expect } from "vitest";
import { api } from "../../_generated/api";
import type { IsolationCases } from "../isolation.fixture";

export const rent = {
  label: "Rent",
  dueOn: "2027-01-05",
  frequency: "MONTHLY" as const,
  intervalMonths: null,
  installmentsTotal: null,
  money: { amount: 100000n, currency: "USD" },
  accountId: null,
  note: null,
};

export const isolationCases: IsolationCases = {
  "reminders:update": async ({ asBob, asAlice }) => {
    const id = await asBob.mutation(api.reminders.create, rent);
    await expect(
      asAlice.mutation(api.reminders.update, {
        ...rent,
        id,
        expectedVersion: 1,
        label: "Other",
      }),
    ).rejects.toThrow("Not found");
  },
  "reminders:stop": async ({ asBob, asAlice }) => {
    const id = await asBob.mutation(api.reminders.create, rent);
    await expect(
      asAlice.mutation(api.reminders.stop, { id, expectedVersion: 1 }),
    ).rejects.toThrow("Not found");
  },
  "reminders:remove": async ({ asBob, asAlice }) => {
    const id = await asBob.mutation(api.reminders.create, rent);
    await expect(
      asAlice.mutation(api.reminders.remove, { id, expectedVersion: 1 }),
    ).rejects.toThrow("Not found");
  },
  "reminders:pay": async ({ asBob, asAlice }) => {
    const id = await asBob.mutation(api.reminders.create, rent);
    const accountId = await asBob.mutation(api.ledger.createAccount, {
      name: "Wise",
      currencies: [],
    });
    const operation = {
      kind: "expense" as const,
      accountId,
      money: rent.money,
      occurredOn: rent.dueOn,
    };
    const transactionId = await asBob.mutation(api.ledger.post, {
      operation,
      submissionId: "rent",
    });
    const args = {
      id,
      expectedVersion: 1,
      dueOn: rent.dueOn,
      movement: { id: transactionId, expectedVersion: 1 },
    };
    await expect(asAlice.mutation(api.reminders.pay, args)).rejects.toThrow(
      "Not found",
    );
    await expect(
      asAlice.mutation(api.reminders.pay, { ...args, movement: { operation } }),
    ).rejects.toThrow();
  },
  "reminders:markPaidOnly": async ({ asBob, asAlice }) => {
    const id = await asBob.mutation(api.reminders.create, rent);
    const args = {
      id,
      expectedVersion: 1,
      dueOn: rent.dueOn,
      paidOn: rent.dueOn,
    };
    await expect(
      asAlice.mutation(api.reminders.markPaidOnly, args),
    ).rejects.toThrow("Not found");
    await asBob.mutation(api.reminders.markPaidOnly, args);
    await expect(asAlice.query(api.reminders.history, { id })).rejects.toThrow(
      "Not found",
    );
  },
  "reminders:create": async ({ asBob, asAlice }) => {
    const accountId = await asBob.mutation(api.ledger.createAccount, {
      name: "Wise",
      currencies: [],
    });
    await expect(
      asAlice.mutation(api.reminders.create, { ...rent, accountId }),
    ).rejects.toThrow("Not found");
  },
  "reminders:list": async ({ asBob, asAlice }) => {
    await asBob.mutation(api.reminders.create, rent);
    expect((await asAlice.query(api.reminders.list, {})).page).toEqual([]);
  },
  "reminders:history": async ({ asBob, asAlice }) => {
    const id = await asBob.mutation(api.reminders.create, rent);
    await expect(asAlice.query(api.reminders.history, { id })).rejects.toThrow(
      "Not found",
    );
  },
};
