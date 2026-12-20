import { ConvexError } from "convex/values";

export const initialVersion = 1;

export function currentVersion(row: { version?: number }) {
  return row.version ?? initialVersion;
}

export function checkVersion(current: number, expected: number) {
  if (expected !== current) throw new ConvexError({ code: "STALE_VERSION" });
}

export function nextVersion(row: { version?: number }, expected: number) {
  const current = currentVersion(row);
  checkVersion(current, expected);
  if (!Number.isSafeInteger(current + 1)) throw new Error("Invalid version");
  return current + 1;
}
