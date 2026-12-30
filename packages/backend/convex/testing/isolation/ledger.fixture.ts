import { expect } from "vitest";
import { api } from "../../_generated/api";
import { day } from "../ledger.fixture";
import type { IsolationCases } from "../isolation.fixture";
import type { Harness } from "../harness.fixture";
import { rent } from "./reminders.fixture";
const fields = { name: "Wise", currencies: [] };
const submissionId = "same-key";
async function foreign(h: Harness) {
  const accountId = await h.asBob.mutation(api.ledger.createAccount, fields);
  const operation = {
    kind: "expense" as const,
    accountId,
    occurredOn: day,
    money: { currency: "USD", amount: 100n },
  };
  const id = await h.asBob.mutation(api.ledger.post, {
    submissionId,
    operation,
  });
  return { id, operation };
}
export const isolationCases: IsolationCases = {
  "ledger:createAccount": async (h) => {
    await h.asBob.mutation(api.ledger.createAccount, fields);
    expect(await h.asAlice.query(api.ledger.accounts, {})).toEqual([]);
  },
  "ledger:updateAccount": async (h) => {
    const id = await h.asBob.mutation(api.ledger.createAccount, fields);
    await expect(
      h.asAlice.mutation(api.ledger.updateAccount, {
        ...fields,
        name: "changed",
        expectedVersion: 1,
        id,
      }),
    ).rejects.toThrow();
  },
  "ledger:setAccountArchived": async (h) => {
    const id = await h.asBob.mutation(api.ledger.createAccount, fields);
    const target = { id, expectedVersion: 1, archived: true };
    await expect(
      h.asAlice.mutation(api.ledger.setAccountArchived, target),
    ).rejects.toThrow();
    await h.asBob.mutation(api.ledger.setAccountArchived, target);
    await expect(
      h.asAlice.mutation(api.ledger.setAccountArchived, {
        id,
        expectedVersion: 2,
        archived: false,
      }),
    ).rejects.toThrow();
    expect(
      await h.asAlice.query(api.ledger.accounts, { includeArchived: true }),
    ).toEqual([]);
  },
  "ledger:accounts": async (h) => {
    await foreign(h);
    expect(await h.asAlice.query(api.ledger.accounts, {})).toEqual([]);
  },
  "ledger:post": async (h) => {
    const { operation } = await foreign(h);
    await expect(
      h.asAlice.mutation(api.ledger.post, { submissionId, operation }),
    ).rejects.toThrow("Unknown account");
  },
  "ledger:balances": async (h) => {
    await foreign(h);
    expect(await h.asAlice.query(api.ledger.balances, {})).toEqual([]);
  },
  "ledger:balanceSummary": async (h) => {
    await foreign(h);
    expect(await h.asAlice.query(api.ledger.balanceSummary, {})).toEqual([]);
  },
  "ledger:currentBalances": async (h) => {
    await foreign(h);
    const args = { today: day, currency: "USD" };
    expect(
      await h.asAlice.query(api.ledger.currentBalances, args),
    ).toMatchObject({
      accounts: [],
      available: { status: "empty", total: null },
    });
    expect(
      (await h.asBob.query(api.ledger.currentBalances, args)).available.total,
    ).toBe(-100n);
  },
  "ledger:monthEndProjection": async (h) => {
    const { operation } = await foreign(h);
    await h.asBob.mutation(api.reminders.create, {
      ...rent,
      accountId: operation.accountId,
      direction: "income",
      dueOn: day,
    });
    const args = { today: day, currency: "USD" };
    expect(
      await h.asAlice.query(api.ledger.monthEndProjection, args),
    ).toMatchObject({
      status: "empty",
      byCurrency: [],
      total: null,
      gaps: [],
    });
    expect(
      (await h.asBob.query(api.ledger.monthEndProjection, args)).total,
    ).toBe(rent.money.amount - operation.money.amount);
  },
  "ledger:monthlySavings": async (h) => {
    await foreign(h);
    const args = { month: "2026-01", currency: "USD" };
    expect(await h.asAlice.query(api.ledger.monthlySavings, args)).toEqual({
      ...args,
      status: "empty",
      byCurrency: [],
      total: null,
      missingRates: [],
    });
    expect((await h.asBob.query(api.ledger.monthlySavings, args)).total).toBe(
      -100n,
    );
  },
  "ledger:month": async (h) => {
    await foreign(h);
    expect(
      await h.asAlice.query(api.ledger.month, { month: "2026-01" }),
    ).toEqual({ accounts: [], movements: [], nextCursor: null });
  },
  "ledger:monthTotals": async (h) => {
    await foreign(h);
    expect(
      await h.asAlice.query(api.ledger.monthTotals, { month: "2026-01" }),
    ).toEqual([]);
  },
  "ledger:transferSuggestions": async (h) => {
    const { id } = await foreign(h);
    await expect(
      h.asAlice.query(api.ledger.transferSuggestions, { id }),
    ).rejects.toThrow("Unknown transaction");
  },
  "ledger:confirmTransfer": async (h) => {
    await foreign(h);
    const { movements } = await h.asBob.query(api.ledger.month, {
      month: "2026-01",
    });
    const [sent, received] = movements[0].entries;
    await expect(
      h.asAlice.mutation(api.ledger.confirmTransfer, {
        sentEntryId: sent.id,
        receivedEntryId: received.id,
        sentVersion: 1,
        receivedVersion: 1,
      }),
    ).rejects.toThrow("Not found");
  },
  "ledger:creditTransfer": async (h) => {
    const { operation } = await foreign(h);
    const destinationId = await h.asBob.mutation(
      api.ledger.createAccount,
      fields,
    );
    const id = await h.asBob.mutation(api.ledger.post, {
      submissionId: "pending-transfer",
      operation: {
        ...operation,
        kind: "transfer",
        destinationId,
        receivedOn: null,
      },
    });
    await expect(
      h.asAlice.mutation(api.ledger.creditTransfer, {
        id,
        expectedVersion: 1,
        received: operation.money,
        receivedOn: day,
      }),
    ).rejects.toThrow("Unknown transaction");
  },
  "ledger:replace": async (h) => {
    const { id, operation } = await foreign(h);
    await expect(
      h.asAlice.mutation(api.ledger.replace, {
        id,
        expectedVersion: 1,
        operation: { kind: "details", note: "Private" },
      }),
    ).rejects.toThrow("Unknown transaction");
    await expect(
      h.asAlice.mutation(api.ledger.replace, {
        id,
        expectedVersion: 1,
        operation,
      }),
    ).rejects.toThrow("Unknown transaction");
  },
  "ledger:remove": async (h) => {
    const { id } = await foreign(h);
    await expect(
      h.asAlice.mutation(api.ledger.remove, { id, expectedVersion: 1 }),
    ).rejects.toThrow("Unknown transaction");
  },
};
