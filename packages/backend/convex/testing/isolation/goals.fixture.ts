import { expect } from "vitest";
import { api } from "../../_generated/api";
import type { IsolationCases } from "../isolation.fixture";
import { day, postNew } from "../ledger.fixture";

const money = { amount: 5000n, currency: "USD" };
const trip = {
  name: "Trip",
  icon: "plane",
  target: money,
  submissionId: "trip",
};
const wise = { name: "Wise", currencies: ["USD"] };

export const isolationCases: IsolationCases = {
  "goals:create": async ({ asBob, asAlice }) => {
    const id = await asBob.mutation(api.goals.create, trip);
    expect((await asAlice.query(api.goals.list, { today: day })).goals).toEqual(
      [],
    );
    expect(await asBob.mutation(api.goals.create, trip)).toBe(id);
  },
  "goals:setAllocation": async ({ asBob, asAlice }) => {
    const goalId = await asBob.mutation(api.goals.create, trip);
    const accountId = await asBob.mutation(api.ledger.createAccount, wise);
    const args = { goalId, accountId, money, expectedVersion: 1 };
    await expect(
      asAlice.mutation(api.goals.setAllocation, args),
    ).rejects.toThrow("Not found");
    await postNew(asBob, {
      kind: "opening",
      accountId,
      money,
      occurredOn: day,
    });
    await asBob.mutation(api.goals.setAllocation, args);
  },
  "goals:list": async ({ asBob, asAlice }) => {
    const goalId = await asBob.mutation(api.goals.create, trip);
    const accountId = await asBob.mutation(api.ledger.createAccount, wise);
    await postNew(asBob, {
      kind: "opening",
      accountId,
      money,
      occurredOn: day,
    });
    await asBob.mutation(api.goals.setAllocation, {
      goalId,
      accountId,
      money,
      expectedVersion: 1,
    });
    expect(await asAlice.query(api.goals.list, { today: day })).toEqual({
      today: day,
      goals: [],
      sources: [],
    });
  },
};
