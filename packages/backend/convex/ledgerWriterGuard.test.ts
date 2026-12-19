import { it, expect } from "vitest";
const modules = import.meta.glob<string>(
  [
    "./**/*.{ts,js,mts,mjs,tsx,jsx,cts,cjs}",
    "!./**/*.*.*",
    "!./_generated/**",
    "!./model/ledgerWrite.ts",
    "!./model/reconcile.ts",
  ],
  { query: "?raw", import: "default", eager: true },
);
const forbidden =
  /\.\s*(?:insert|patch|delete|replace)\s*\(\s*["'`](?:ledger(?:Accounts|Transactions|Entries|ExternalIds|Revisions)|accountMonthTotals)["'`]/;
it("keeps ledger writes inside the model", () => {
  expect(Object.keys(modules)).toContain("./ledger.ts");
  expect(
    Object.keys(modules).filter((path) => forbidden.test(modules[path])),
  ).toEqual([]);
});
