import { describe, expect, it } from "vitest";

import { dayEntryCount, dayTotalLabels, type DayTotals } from "./days";

function day(income: number, expense: number): DayTotals {
  return {
    date: "2026-12-10",
    movements: [],
    income,
    expense,
  } as unknown as DayTotals;
}

describe("dayTotalLabels", () => {
  it("hides totals that are zero, negligible, negative or not a number", () => {
    for (const value of [0, 0.004, -1, Number.NaN]) {
      expect(dayTotalLabels(day(value, value), "USD")).toEqual({
        income: null,
        expense: null,
      });
    }
  });

  it("signs visible totals", () => {
    const labels = dayTotalLabels(day(12.5, 3), "USD");
    expect(labels.income?.startsWith("+")).toBe(true);
    expect(labels.expense?.startsWith("-")).toBe(true);
  });
});

describe("dayEntryCount", () => {
  it("counts each movement as one entry", () => {
    const value = { ...day(0, 0), movements: [{}, {}] };
    expect(dayEntryCount(value as unknown as DayTotals)).toBe(2);
  });
});
