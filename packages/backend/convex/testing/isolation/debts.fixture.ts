import { expect } from "vitest";
import { api } from "../../_generated/api";
import type { IsolationCases } from "../isolation.fixture";
import { day } from "../ledger.fixture";

export const opening = {
  submissionId: "open",
  input: {
    creditor: "Bank",
    type: "bank" as const,
    currency: "USD",
    occurredOn: day,
    nextDueOn: "2026-02-01",
    principal: 100000n,
    interest: 0n,
    fees: 0n,
  },
};
export const split = {
  currency: "USD",
  occurredOn: "2026-02-01",
  principal: 12000n,
  interest: 2500n,
  fees: 500n,
};
export const isolationCases: IsolationCases = {
  "debts:open": async ({ asBob, asAlice }) => {
    await asBob.mutation(api.debts.open, opening);
    expect((await asAlice.query(api.debts.balances, {})).debts).toEqual([]);
  },
  "debts:pay": async ({ asAlice, asBob }) => {
    const { debtId } = await asBob.mutation(api.debts.open, opening);
    const accountId = await asBob.mutation(api.ledger.createAccount, {
      name: "Cash",
      currencies: [],
    });
    await expect(
      asAlice.mutation(api.debts.pay, {
        submissionId: "pay",
        input: { ...split, debtId, accountId },
      }),
    ).rejects.toThrow("Not found");
  },
  "debts:balances": async ({ asAlice, asBob }) => {
    await asBob.mutation(api.debts.open, opening);
    expect(await asAlice.query(api.debts.balances, {})).toEqual({
      debts: [],
      netWorthByCurrency: [],
    });
  },
  "debts:history": async ({ asAlice, asBob }) => {
    const { debtId } = await asBob.mutation(api.debts.open, opening);
    await expect(asAlice.query(api.debts.history, { debtId })).rejects.toThrow(
      "Not found",
    );
  },
};
