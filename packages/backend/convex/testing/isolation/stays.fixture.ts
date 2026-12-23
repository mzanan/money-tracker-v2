import { expect } from "vitest";
import { api } from "../../_generated/api";
import type { IsolationCases } from "../isolation.fixture";

export const hanoi = { city: "Hà Nội", countryCode: "VN" };
const input = { ...hanoi, day: "2024-01-31", expectedVersion: 0 };
export const isolationCases: IsolationCases = {
  "stays:current": async ({ asBob, asAlice }) => {
    await asBob.mutation(api.stays.confirm, input);
    expect(await asAlice.query(api.stays.current, {})).toBeNull();
  },
  "stays:month": async ({ asBob, asAlice }) => {
    await asBob.mutation(api.stays.confirm, input);
    for (const month of ["2024-01", "2024-02"])
      expect(await asAlice.query(api.stays.month, { month })).toEqual([]);
  },
  "stays:confirm": async ({ asBob, asAlice }) => {
    await asBob.mutation(api.stays.confirm, input);
    await expect(
      asAlice.mutation(api.stays.confirm, { ...input, expectedVersion: 1 }),
    ).rejects.toThrow("STALE_VERSION");
    expect(await asAlice.query(api.stays.current, {})).toBeNull();
  },
};
