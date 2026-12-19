import { expect } from "vitest";
import { api } from "../../_generated/api";
import { seed, expense } from "../ledger.fixture";
import type { IsolationCases } from "../isolation.fixture";
import type { Harness } from "../harness.fixture";
async function foreign(h: Harness) {
  await seed(h);
  return h.asBob.mutation(api.ledger.post, { draft: expense() });
}
export const isolationCases: IsolationCases = {
  "ledger:post": async (h) => {
    await foreign(h);
    expect(await h.asAlice.query(api.ledger.balances, {})).toEqual([]);
  },
  "ledger:balances": async (h) => {
    await seed(h);
    expect(await h.asAlice.query(api.ledger.balances, {})).toEqual([]);
  },
  "ledger:month": async (h) => {
    await foreign(h);
    expect(
      await h.asAlice.query(api.ledger.month, { month: "2026-01" }),
    ).toEqual({ movements: [], nextCursor: null });
  },
  "ledger:monthTotals": async (h) => {
    await foreign(h);
    expect(
      await h.asAlice.query(api.ledger.monthTotals, { month: "2026-01" }),
    ).toEqual([]);
  },
  "ledger:replace": async (h) => {
    const id = await foreign(h);
    await expect(
      h.asAlice.mutation(api.ledger.replace, { id, draft: expense() }),
    ).rejects.toThrow("Unknown transaction");
  },
  "ledger:remove": async (h) => {
    const id = await foreign(h);
    await expect(h.asAlice.mutation(api.ledger.remove, { id })).rejects.toThrow(
      "Unknown transaction",
    );
  },
};
