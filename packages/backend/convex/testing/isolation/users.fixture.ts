import { expect } from "vitest";
import { api } from "../../_generated/api";
import type { IsolationCases } from "../isolation.fixture";

export const isolationCases: IsolationCases = {
  "users:signIn": async ({ asBob, bobId }) => {
    expect((await asBob.mutation(api.users.signIn, {}))._id).toBe(bobId);
  },
  "users:me": async ({ asBob, bobId }) => {
    expect((await asBob.query(api.users.me, {}))._id).toBe(bobId);
  },
};
