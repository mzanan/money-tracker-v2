import { expect } from "vitest";
import { api } from "../../_generated/api";
import type { IsolationCases } from "../isolation.fixture";
import { opening, split } from "../debts.fixture";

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
