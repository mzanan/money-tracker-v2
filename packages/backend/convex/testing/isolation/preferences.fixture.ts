import { expect } from "vitest";
import { api } from "../../_generated/api";
import type { IsolationCases } from "../isolation.fixture";
import { defaultPreferences } from "@money-tracker/shared";

const values = {
  ...defaultPreferences,
  expectedVersion: 0,
  timezone: "Asia/Ho_Chi_Minh",
};

export const isolationCases: IsolationCases = {
  "preferences:get": async ({ asBob, asAlice }) => {
    await asBob.mutation(api.preferences.save, values);
    expect(await asAlice.query(api.preferences.get, {})).toEqual({
      ...defaultPreferences,
      version: 0,
    });
  },
  "preferences:save": async ({ asBob, asAlice }) => {
    const defaultAccountId = await asBob.mutation(api.ledger.createAccount, {
      name: "Wise",
      currencies: [],
    });
    await expect(
      asAlice.mutation(api.preferences.save, { ...values, defaultAccountId }),
    ).rejects.toThrow("Not found");
    await asBob.mutation(api.preferences.save, { ...values, defaultAccountId });
    expect((await asBob.query(api.preferences.get, {})).defaultAccountId).toBe(
      defaultAccountId,
    );
  },
};
