import { expect, it } from "vitest";
import { storageScale } from "@money-tracker/shared/ledger/currencies";
import {
  assetLines,
  buildMovements,
} from "@money-tracker/shared/ledger/movements";
import { periodTotals } from "@money-tracker/shared/ledger/scope";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { setup, type Harness } from "./testing/harness.fixture";
import { opening, split } from "./testing/isolation/debts.fixture";
import { day, postNew } from "./testing/ledger.fixture";

async function fund(
  user: Harness["asAlice"],
  occurredOn: string,
  amounts: [Id<"accounts">, string, bigint][],
) {
  for (const [accountId, currency, amount] of amounts)
    await postNew(user, {
      accountId,
      kind: "opening",
      money: { currency, amount },
      occurredOn,
    });
}

async function snapshot(user: Harness["asAlice"]) {
  const accounts = await user.query(api.ledger.accounts, {});
  const balances = await user.query(api.ledger.balances, {});
  const { debts, netWorthByCurrency } = await user.query(
    api.debts.balances,
    {},
  );
  return { accounts, balances, debts, netWorthByCurrency };
}

it("keeps both client account reads asset-only through payment and reversal", async () => {
  const { asAlice, asBob } = await setup();
  const accountId = await asAlice.mutation(api.ledger.createAccount, {
    name: "Wallet",
    currencies: ["USD", "USDT"],
  });
  const loan = await asAlice.mutation(api.ledger.createAccount, {
    name: "Receivable",
    currencies: ["USD"],
    hold: { purpose: "loan", expectedOn: null },
  });
  const empty = await asAlice.mutation(api.ledger.createAccount, {
    name: "Unused",
    currencies: [],
  });
  const zero = await asAlice.mutation(api.ledger.createAccount, {
    name: "Exact",
    currencies: ["USD"],
  });
  await fund(asAlice, day, [
    [accountId, "USD", 10001n],
    [accountId, "USDT", 1234567n],
    [loan, "USD", 2000n],
    [zero, "USD", 1n],
  ]);
  await postNew(asAlice, {
    kind: "expense",
    accountId: zero,
    money: { currency: "USD", amount: 1n },
    occurredOn: day,
  });
  const before = await snapshot(asAlice);
  const { debtId } = await asAlice.mutation(api.debts.open, {
    ...opening,
    input: { ...opening.input, principal: 10000n },
  });
  const opened = await snapshot(asAlice);
  expect(opened.accounts).toEqual(before.accounts);
  expect(opened.balances).toEqual(before.balances);
  expect(opened.balances.some((b) => b.accountId === empty)).toBe(false);
  expect(opened.balances.find((b) => b.accountId === zero)?.balance).toBe(0n);
  expect(opened.accounts.find((a) => a.id === loan)?.hold?.purpose).toBe(
    "loan",
  );
  expect(opened.netWorthByCurrency).toContainEqual({
    currency: "USD",
    amount: 2001n,
  });
  const args = {
    submissionId: "partial",
    input: {
      ...split,
      accountId,
      debtId,
      principal: 2000n,
      interest: 400n,
      fees: 100n,
    },
  };
  const id = await asAlice.mutation(api.debts.pay, args);
  expect(await asAlice.mutation(api.debts.pay, args)).toBe(id);
  const paid = await snapshot(asAlice);
  expect(paid.accounts).toEqual(before.accounts);
  expect(paid.balances).toEqual(
    before.balances.map((b) =>
      b.accountId === accountId && b.currency === "USD"
        ? { ...b, balance: 7501n }
        : b,
    ),
  );
  expect(paid.debts).toMatchObject([{ principal: 8000n, total: 8000n }]);
  expect(paid.netWorthByCurrency).toEqual(
    expect.arrayContaining([
      { currency: "USD", amount: 1501n },
      { currency: "USDT", amount: 1234567n },
    ]),
  );
  const other = await snapshot(asBob);
  expect(other).toEqual({
    accounts: [],
    balances: [],
    debts: [],
    netWorthByCurrency: [],
  });
  await expect(
    asBob.mutation(api.ledger.remove, { id, expectedVersion: 1 }),
  ).rejects.toThrow();
  expect(await snapshot(asAlice)).toEqual(paid);
  await asAlice.mutation(api.ledger.remove, { id, expectedVersion: 1 });
  const reversed = await snapshot(asAlice);
  expect(reversed).toEqual(opened);
  expect(
    (await asAlice.query(api.debts.history, { debtId })).movements,
  ).toMatchObject([{ change: 10000n }]);
});

async function yearEndAccounts() {
  const { asAlice: user } = await setup();
  const midnight = new Date("2026-12-31T17:00:00Z");
  const localDay = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Ho_Chi_Minh",
  });
  const dec = localDay.format(midnight.getTime() - 1);
  const jan = localDay.format(midnight);
  expect([dec, jan]).toEqual(["2026-12-31", "2027-01-01"]);
  const accountId = await user.mutation(api.ledger.createAccount, {
    name: "Cash",
    currencies: ["USD"],
  });
  const deposit = await user.mutation(api.ledger.createAccount, {
    name: "Deposit",
    currencies: ["USDT"],
    hold: { purpose: "deposit", expectedOn: null },
  });
  await fund(user, dec, [
    [accountId, "USD", 10100n],
    [deposit, "USDT", 1234567n],
  ]);
  const { debtId } = await user.mutation(api.debts.open, {
    ...opening,
    input: {
      ...opening.input,
      occurredOn: dec,
      nextDueOn: jan,
      principal: 10000n,
      interest: 200n,
      fees: 50n,
    },
  });
  async function report(month: string) {
    const rows = await user.query(api.ledger.month, { month });
    const totals = await user.query(api.ledger.monthTotals, { month });
    const movements = buildMovements(rows, storageScale);
    return {
      payments: movements.filter(
        (m) => m.debtId === debtId && assetLines(m).length,
      ),
      expense: periodTotals(movements, "all", "USD", {}).expense,
      liability: totals.find((row) => row.accountId === debtId)?.sum,
    };
  }
  return { user, accountId, deposit, debtId, dec, jan, report };
}

it("keeps the local reporting day when reversing a prior payment across New Year", async () => {
  const { user, accountId, deposit, debtId, dec, jan, report } =
    await yearEndAccounts();
  const earlier = {
    accountId,
    debtId,
    currency: "USD",
    occurredOn: dec,
    principal: 2000n,
    interest: 400n,
    fees: 100n,
    bookedInterest: 200n,
    bookedFees: 50n,
  };
  const original = await snapshot(user);
  await expect(
    user.mutation(api.debts.pay, {
      submissionId: "dec",
      input: { ...earlier, accountId: deposit },
    }),
  ).rejects.toThrow("Currency not allowed");
  expect(await snapshot(user)).toEqual(original);
  const id = await user.mutation(api.debts.pay, {
    submissionId: "dec",
    input: earlier,
  });
  const laterId = await user.mutation(api.debts.pay, {
    submissionId: "jan",
    input: {
      ...split,
      accountId,
      debtId,
      occurredOn: jan,
      principal: 1500n,
      interest: 301n,
      fees: 99n,
    },
  });
  expect(await report("2026-12")).toMatchObject({
    payments: [{ id, occurredOn: dec }],
    expense: 2.5,
    liability: -8000n,
  });
  const january = await report("2027-01");
  expect(january).toMatchObject({
    payments: [{ id: laterId, occurredOn: jan }],
    expense: 4,
    liability: 1500n,
  });
  const paid = await snapshot(user);
  expect(paid.debts).toMatchObject([{ principal: 6500n, total: 6500n }]);
  expect(paid.netWorthByCurrency).toContainEqual({
    currency: "USD",
    amount: -800n,
  });
  const target = { id, expectedVersion: 1 };
  await expect(
    user.mutation(api.ledger.replace, {
      ...target,
      operation: {
        kind: "expense",
        accountId,
        money: { amount: 2500n, currency: "USD" },
        occurredOn: dec,
      },
    }),
  ).rejects.toThrow("Cannot replace a debt movement");
  await user.mutation(api.ledger.replace, {
    ...target,
    operation: { kind: "details", note: "December" },
  });
  await expect(user.mutation(api.ledger.remove, target)).rejects.toThrow(
    "STALE_VERSION",
  );
  expect(await snapshot(user)).toEqual(paid);
  await user.mutation(api.ledger.remove, { id, expectedVersion: 2 });
  expect(await report("2026-12")).toEqual({
    payments: [],
    expense: 0,
    liability: -10250n,
  });
  expect(await report("2027-01")).toEqual(january);
  const reversed = await snapshot(user);
  expect(reversed.accounts).toEqual(original.accounts);
  expect(reversed.balances).toEqual(
    original.balances.map((row) =>
      row.accountId === accountId ? { ...row, balance: 8200n } : row,
    ),
  );
  expect(reversed.debts).toMatchObject([
    { principal: 8500n, interest: 200n, fees: 50n, total: 8750n },
  ]);
  expect(reversed.netWorthByCurrency).toHaveLength(2);
  expect(reversed.netWorthByCurrency).toEqual(
    expect.arrayContaining([
      { currency: "USD", amount: -550n },
      { currency: "USDT", amount: 1234567n },
    ]),
  );
  expect(
    (await user.query(api.debts.history, { debtId })).movements,
  ).toMatchObject([
    { occurredOn: dec, change: 10250n },
    { transactionId: laterId, occurredOn: jan, change: -1500n, expense: 400n },
  ]);
});
