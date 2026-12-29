import { expect, it } from "vitest";
import { prepareSavings, savingsTotal } from "./monthlySavings";

const entry = {
  transactionId: "one",
  currency: "EUR",
  occurredOn: "2026-12-20",
  role: "amount" as const,
};
const income = [
  { ...entry, kind: "asset" as const, amount: 1n },
  { ...entry, kind: "income" as const, amount: -1n },
];

it("shares the quote lookup but rounds each operation independently without losing precision", () => {
  const savings = prepareSavings(
    [...income, ...income.map((l) => ({ ...l, transactionId: "two" }))],
    "USD",
  );
  expect(savings.conversions).toHaveLength(1);
  expect(savingsTotal(savings, [{ fromMinor: 2n, toMinor: 1n }]).total).toBe(
    2n,
  );
  const units = 9007199254740993n;
  expect(savingsTotal(savings, [{ fromMinor: 1n, toMinor: units }]).total).toBe(
    2n * units,
  );
});

it("keeps bad quotes out of the combined total", () => {
  const savings = prepareSavings(income, "USD");
  for (const quote of [
    null,
    { fromMinor: 0n, toMinor: 1n },
    { fromMinor: 1n, toMinor: -1n },
  ]) {
    expect(savingsTotal(savings, [quote])).toEqual({
      status: "missingRate",
      total: null,
      missingRates: [
        { currency: entry.currency, occurredOn: entry.occurredOn },
      ],
    });
  }
});

it("distinguishes borrowing from a repayment, without treating borrowed cash as income", () => {
  const debit = { ...entry, kind: "asset" as const, amount: -100n };
  const credit = { ...entry, kind: "liability" as const, amount: 100n };
  expect(prepareSavings([debit, credit], "EUR").exact).toBe(-100n);
  expect(
    prepareSavings(
      [
        { ...debit, amount: 100n },
        { ...credit, amount: -100n },
      ],
      "EUR",
    ).byCurrency,
  ).toEqual([]);
});
