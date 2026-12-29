import { expect, it } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { setup, type Harness } from "./testing/harness.fixture";
import { opening } from "./testing/debts.fixture";
import { day, postNew } from "./testing/ledger.fixture";

type User = Harness["asBob"];

function account(user: User, name: string, purpose?: "deposit" | "loan") {
  return user.mutation(api.ledger.createAccount, {
    name,
    currencies: [],
    hold: purpose && { purpose, expectedOn: null },
  });
}

function fund(
  user: User,
  accountId: Id<"accounts">,
  amount: bigint,
  currency = "USD",
) {
  return postNew(user, {
    kind: "opening",
    accountId,
    occurredOn: day,
    money: { currency, amount },
  });
}

const summary = (user: User) => user.query(api.ledger.balanceSummary, {});

async function totalId(
  db: QueryCtx["db"],
  userId: Id<"users">,
  accountId: Id<"ledgerAccounts">,
) {
  const total = await db
    .query("accountMonthTotals")
    .withIndex("by_user_account_month", (q) =>
      q.eq("userId", userId).eq("accountId", accountId),
    )
    .unique();
  if (!total) throw new Error("Missing test total");
  return total._id;
}

async function checkBalances(user: User) {
  const result = await summary(user);
  const assets = await user.query(api.ledger.balances, {});
  const { debts, netWorthByCurrency } = await user.query(
    api.debts.balances,
    {},
  );
  expect(
    result.map(({ currency, netWorth }) => ({ currency, amount: netWorth })),
  ).toEqual(netWorthByCurrency);
  for (const row of result) {
    const balances = assets.filter((a) => a.currency === row.currency);
    const owed = debts.filter((d) => d.currency === row.currency);
    expect(row.available + row.held).toBe(
      balances.reduce((total, a) => total + a.balance, 0n),
    );
    expect(row.debt).toBe(owed.reduce((total, d) => total + d.total, 0n));
    expect(row.debtCount).toBe(owed.length);
  }
  return result;
}

it("counts archived deposits once and keeps original currencies separate through payment, retry and reversal", async () => {
  const { asBob: user } = await setup();
  const cash = await account(user, "Cash");
  const deposit = await account(user, "Deposit", "deposit");
  await fund(user, cash, 13000n);
  await fund(user, cash, 250000n, "VND");
  const money = { currency: "USD", amount: 3000n };
  await postNew(user, {
    kind: "transfer",
    accountId: cash,
    destinationId: deposit,
    occurredOn: day,
    money,
    received: money,
  });
  await user.mutation(api.ledger.setAccountArchived, {
    id: deposit,
    expectedVersion: 1,
    archived: true,
  });
  const { debtId } = await user.mutation(api.debts.open, {
    ...opening,
    input: { ...opening.input, principal: 4000n },
  });
  const usd = {
    currency: "USD",
    available: 10000n,
    held: 3000n,
    debt: 4000n,
    debtCount: 1,
    netWorth: 9000n,
  };
  const vnd = {
    currency: "VND",
    available: 250000n,
    held: 0n,
    debt: 0n,
    debtCount: 0,
    netWorth: 250000n,
  };
  const before = await checkBalances(user);
  expect(before).toHaveLength(2);
  expect(before).toEqual(expect.arrayContaining([usd, vnd]));
  const payment = {
    submissionId: "payment",
    input: {
      accountId: cash,
      debtId,
      currency: "USD",
      occurredOn: "2026-02-01",
      principal: 1000n,
      interest: 200n,
      fees: 1n,
    },
  };
  const id = await user.mutation(api.debts.pay, payment);
  expect(await user.mutation(api.debts.pay, payment)).toBe(id);
  expect(await checkBalances(user)).toEqual(
    expect.arrayContaining([
      { ...usd, available: 8799n, debt: 3000n, netWorth: 8799n },
      vnd,
    ]),
  );
  await user.mutation(api.ledger.remove, { id, expectedVersion: 1 });
  expect(await checkBalances(user)).toEqual(before);
});

it("separates a loan receivable from debts owed and does not expense booked charges twice", async () => {
  const { asBob: user } = await setup();
  const cash = await account(user, "Cash");
  const lent = await account(user, "Loan", "loan");
  await fund(user, cash, 10000n);
  await fund(user, lent, 3000n);
  const { debtId } = await user.mutation(api.debts.open, {
    ...opening,
    input: { ...opening.input, principal: 10000n, interest: 500n, fees: 100n },
  });
  await user.mutation(api.debts.open, {
    submissionId: "other",
    input: { ...opening.input, principal: 4000n },
  });
  const before = {
    currency: "USD",
    available: 10000n,
    held: 3000n,
    debt: 14600n,
    debtCount: 2,
    netWorth: -1600n,
  };
  expect(await checkBalances(user)).toEqual([before]);
  await user.mutation(api.debts.pay, {
    submissionId: "pay-booked",
    input: {
      accountId: cash,
      debtId,
      currency: "USD",
      occurredOn: day,
      principal: 1000n,
      interest: 500n,
      fees: 100n,
      bookedInterest: 500n,
      bookedFees: 100n,
    },
  });
  expect(await checkBalances(user)).toEqual([
    { ...before, available: 8400n, debt: 13000n },
  ]);
  await user.mutation(api.ledger.updateAccount, {
    id: lent,
    name: "Loan",
    currencies: [],
    hold: null,
    expectedVersion: 1,
  });
  expect(await checkBalances(user)).toEqual([
    { ...before, available: 11400n, held: 0n, debt: 13000n },
  ]);
});

it("distinguishes unused currencies, zero balances and a fully repaid liability", async () => {
  const { asBob: user } = await setup();
  const cash = await user.mutation(api.ledger.createAccount, {
    name: "Cash",
    currencies: ["USD", "EUR"],
  });
  expect(await summary(user)).toEqual([]);
  const { debtId } = await user.mutation(api.debts.open, {
    ...opening,
    input: { ...opening.input, principal: 1n },
  });
  const empty = {
    currency: "USD",
    available: 0n,
    held: 0n,
    debt: 0n,
    debtCount: 1,
    netWorth: 0n,
  };
  expect(await checkBalances(user)).toEqual([
    { ...empty, debt: 1n, netWorth: -1n },
  ]);
  await fund(user, cash, 1n);
  await user.mutation(api.debts.pay, {
    submissionId: "pay",
    input: {
      accountId: cash,
      debtId,
      currency: "USD",
      occurredOn: day,
      principal: 1n,
      interest: 0n,
      fees: 0n,
    },
  });
  expect(await checkBalances(user)).toEqual([empty]);
});

it("uses only the authenticated owner's balances even for the same account names and submission IDs", async () => {
  const { asAlice, asBob, t } = await setup();
  await expect(t.query(api.ledger.balanceSummary, {})).rejects.toThrow(
    "Sign in required",
  );
  await fund(asAlice, await account(asAlice, "Wallet"), 101n);
  await fund(asBob, await account(asBob, "Wallet", "loan"), 52n);
  for (const user of [asAlice, asBob]) {
    await user.mutation(api.debts.open, {
      ...opening,
      input: { ...opening.input, principal: user === asAlice ? 1n : 2n },
    });
  }
  expect(await checkBalances(asAlice)).toEqual([
    {
      currency: "USD",
      available: 101n,
      held: 0n,
      debt: 1n,
      debtCount: 1,
      netWorth: 100n,
    },
  ]);
  expect(await checkBalances(asBob)).toEqual([
    {
      currency: "USD",
      available: 0n,
      held: 52n,
      debt: 2n,
      debtCount: 1,
      netWorth: 50n,
    },
  ]);
});

it("reports a missing liability total instead of returning a partial net worth", async () => {
  const { asBob: user, bobId, t } = await setup();
  await fund(user, await account(user, "Cash"), 1000n);
  const { debtId } = await user.mutation(api.debts.open, opening);
  await t.run(async ({ db }) => {
    await db.delete("accountMonthTotals", await totalId(db, bobId, debtId));
  });
  await expect(summary(user)).rejects.toMatchObject({
    data: "Missing debt balance",
  });
});

it("rejects a payment without its opening month before another debt can mask it", async () => {
  const { asBob: user, bobId, t } = await setup();
  const cash = await account(user, "Cash");
  await fund(user, cash, 10000n);
  const { debtId } = await user.mutation(api.debts.open, {
    ...opening,
    input: { ...opening.input, principal: 4000n },
  });
  const january = await t.run(({ db }) => totalId(db, bobId, debtId));
  await user.mutation(api.debts.pay, {
    submissionId: "february",
    input: {
      accountId: cash,
      debtId,
      currency: "USD",
      occurredOn: "2026-02-01",
      principal: 1000n,
      interest: 0n,
      fees: 0n,
    },
  });
  await user.mutation(api.debts.open, {
    submissionId: "other",
    input: { ...opening.input, principal: 2000n },
  });
  expect(await checkBalances(user)).toMatchObject([
    { available: 9000n, debt: 5000n, netWorth: 4000n },
  ]);
  await t.run(({ db }) => db.delete("accountMonthTotals", january));
  const error = { data: "Invalid debt balance" };
  await expect(summary(user)).rejects.toMatchObject(error);
  await expect(user.query(api.debts.balances, {})).rejects.toMatchObject(error);
});

it("keeps exact minor units above the safe integer range and rejects signed 64-bit overflow", async () => {
  const { asBob: user, bobId, t } = await setup();
  const first = await account(user, "First");
  await fund(user, first, 9007199254740991n);
  await fund(user, await account(user, "Second"), 2n);
  expect(await checkBalances(user)).toMatchObject([
    { available: 9007199254740993n, netWorth: 9007199254740993n },
  ]);
  const balances = await user.query(api.ledger.balances, {});
  const asset = balances.find((row) => row.accountId === first)!;
  await t.run(async ({ db }) => {
    const id = await totalId(db, bobId, asset.ledgerAccountId);
    await db.patch("accountMonthTotals", id, { sum: (1n << 63n) - 1n });
  });
  await expect(summary(user)).rejects.toThrow("Total exceeds int64");
});

it("never treats an asset with a missing account as available", async () => {
  const { asBob: user, t } = await setup();
  const id = await account(user, "Deposit", "deposit");
  await fund(user, id, 2000n);
  await t.run(({ db }) => db.delete("accounts", id));
  await expect(summary(user)).rejects.toThrow(
    "Asset without a visible account",
  );
});
