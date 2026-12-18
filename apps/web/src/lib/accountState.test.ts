import { describe, expect, it } from "vitest";

import { accountState } from "./accountState";

const me = { name: "Alice", email: "alice@example.com" };
const base = { isLoading: false, isAuthenticated: true, failed: false, me };

describe("accountState", () => {
  it("is loading while auth is loading, even with a user", () => {
    expect(accountState({ ...base, isLoading: true })).toEqual({
      status: "loading",
    });
  });

  it("is signed out when not authenticated", () => {
    expect(accountState({ ...base, isAuthenticated: false })).toEqual({
      status: "signedOut",
    });
  });

  it("is failed when sign-in failed, before looking at the user", () => {
    expect(accountState({ ...base, failed: true })).toEqual({
      status: "failed",
    });
  });

  it("is loading while the user query has no result yet", () => {
    expect(accountState({ ...base, me: undefined })).toEqual({
      status: "loading",
    });
  });

  it("is ready with the user once it arrives", () => {
    expect(accountState(base)).toEqual({ status: "ready", me });
  });
});
