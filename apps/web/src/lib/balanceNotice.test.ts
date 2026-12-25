import { expect, it } from "vitest";
import { balanceNotice } from "./balanceNotice";

it("omits unknown or future confirmations", () => {
  expect(balanceNotice(false, null, 500)).toBe("Offline.");
  expect(balanceNotice(false, 501, 500)).toBe("Offline.");
});

it.each([
  [0, "less than a minute"],
  [1, "1 minute"],
  [59, "59 minutes"],
  [60, "1 hour"],
  [1439, "23 hours"],
  [1440, "1 day"],
  [2880, "2 days"],
] as const)("shows elapsed time after %i minutes", (minutes, age) => {
  expect(balanceNotice(false, 100, 100 + minutes * 60000)).toBe(
    `Offline. Last updated ${age} ago.`,
  );
  expect(balanceNotice(true, 100, 100 + minutes * 60000)).toBe(
    `Checking for updates. Last updated ${age} ago.`,
  );
});
