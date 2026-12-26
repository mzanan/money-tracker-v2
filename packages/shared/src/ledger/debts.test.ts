import { expect, it } from "vitest";
import {
  debtMovement,
  debtOpeningLines,
  debtPaymentLines,
  netWorthByCurrency,
  outstandingDebt,
} from "./debts";
import { unbalancedCurrencies } from "./posting";

const debt = { key: "bank", currency: "USD", openedOn: "2026-01-01" };
const payment = {
  accountId: "cash",
  currency: "USD",
  occurredOn: "2026-01-02",
  principal: 2000n,
  interest: 400n,
  fees: 100n,
};
const remaining = outstandingDebt(-10250n, -200n, -50n);

it("derives principal, charges and net worth from signed balances", () => {
  expect(remaining).toEqual({
    principal: 10000n,
    interest: 200n,
    fees: 50n,
    total: 10250n,
  });
  const opening = debtOpeningLines(
    { kind: "liability", key: debt.key, currency: debt.currency },
    debt.openedOn,
    remaining,
  );
  expect(unbalancedCurrencies(opening)).toEqual([]);
  expect(debtMovement(opening)).toMatchObject({ change: 10250n, expense: 0n });
  const assets = [
    { currency: "USD", balance: 7250n },
    { currency: "USD", balance: 3000n },
    { currency: "VND", balance: 1n },
  ];
  const totals = netWorthByCurrency(assets, [
    { currency: "USD", total: remaining.total },
  ]);
  expect([...totals]).toEqual([
    ["USD", 0n],
    ["VND", 1n],
  ]);
});

it("accounts for the cash debit once across existing and new charges", () => {
  const booked = { bookedInterest: 200n, bookedFees: 50n };
  const lines = debtPaymentLines(debt, { ...payment, ...booked }, remaining);
  expect(unbalancedCurrencies(lines)).toEqual([]);
  expect(lines.filter((l) => l.account.kind === "asset")).toMatchObject([
    { amount: -2500 },
  ]);
  expect(debtMovement(lines)).toEqual({
    ...booked,
    principal: 2000n,
    interest: 400n,
    fees: 100n,
    change: -2250n,
    expense: 250n,
  });
});

it("requires an explicit allocation and rejects excess payments without a database", () => {
  expect(() => debtPaymentLines(debt, payment, remaining)).toThrow(
    "Specify previously booked charges",
  );
  const input = { ...payment, bookedInterest: 0n, bookedFees: 0n };
  for (const excess of [
    { principal: 10001n },
    { bookedInterest: 201n },
    { bookedFees: 51n },
  ])
    expect(() =>
      debtPaymentLines(debt, { ...input, ...excess }, remaining),
    ).toThrow("Payment exceeds outstanding debt");
  expect(debtMovement(debtPaymentLines(debt, input, remaining)).expense).toBe(
    500n,
  );
});
