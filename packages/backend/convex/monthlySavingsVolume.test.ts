import { expect, it } from "vitest";
import { accountRefId } from "@money-tracker/shared/ledger/accounts";
import { CURRENCY_CODES } from "@money-tracker/shared/ledger/currencies";
import { api } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { buildDraft } from "./model/operations";
import { setup } from "./testing/harness.fixture";

const month = "2026-12";
const day = month + "-01";
const currencies = CURRENCY_CODES.filter((c) => c !== "USD").slice(0, 65);
type Total = Omit<Doc<"accountMonthTotals">, "_id" | "_creationTime">;

async function largeMonth(kind: "transfer" | "expense", size: number) {
  const { t, asAlice, aliceId: userId } = await setup();
  const accounts = await t.run(({ db }) =>
    Promise.all(
      Array.from({ length: kind === "transfer" ? 66 : 32 }, (_, i) =>
        db.insert("accounts", {
          userId,
          name: "Bank " + i,
          currencies: [],
          createdAt: 0,
        }),
      ),
    ),
  );
  if (kind === "transfer") {
    await t.run(async ({ db }) => {
      for (const key of accounts.slice(2))
        for (const currency of currencies)
          await db.insert("ledgerAccounts", {
            userId,
            key,
            currency,
            kind: "asset",
            name: key,
            createdAt: 0,
          });
    });
  }
  const transfer = buildDraft({
    kind: "transfer",
    occurredOn: day,
    accountId: accounts[0],
    destinationId: accounts[1],
    money: { amount: 100n, currency: "EUR" },
    received: { amount: 105n, currency: "USD" },
    fee: { amount: 1n, currency: "EUR" },
    destinationFee: 1n,
  });
  function movement(i: number) {
    if (kind === "transfer") return transfer;
    const index = Math.floor(i / currencies.length);
    return buildDraft({
      kind: "expense",
      occurredOn: month + "-" + String(1 + (index % 31)).padStart(2, "0"),
      accountId: accounts[index],
      money: { amount: 1n, currency: currencies[i % currencies.length] },
    });
  }
  const totals = new Map<string, Total>();
  for (let start = 0; start < size; start += 500) {
    await t.run(async ({ db }) => {
      for (let i = start; i < Math.min(size, start + 500); i++) {
        const { lines, externalRefs, ...header } = movement(i);
        if (externalRefs.length)
          throw new Error("Expected a manual transaction");
        const transactionId = await db.insert("ledgerTransactions", {
          ...header,
          userId,
          version: 1,
          createdAt: 0,
        });
        for (const [index, { account, amount, ...line }] of lines.entries()) {
          const key = accountRefId(account);
          let total = totals.get(key);
          if (!total) {
            const accountId = await db.insert("ledgerAccounts", {
              ...account,
              userId,
              name: account.key,
              createdAt: 0,
            });
            total = {
              accountId,
              userId,
              currency: account.currency,
              month,
              sum: 0n,
              count: 0,
            };
            totals.set(key, total);
          }
          total.sum += BigInt(amount);
          total.count++;
          await db.insert("ledgerEntries", {
            ...line,
            userId,
            transactionId,
            accountId: total.accountId,
            currency: account.currency,
            amount: BigInt(amount),
            movementMonth: index === 0 ? month : null,
          });
        }
      }
    });
  }
  await t.run(async ({ db }) => {
    for (const total of totals.values())
      await db.insert("accountMonthTotals", total);
  });
  return asAlice.query(api.ledger.monthlySavings, { month, currency: "USD" });
}

it("counts both fees for 4,000 exchanges with 4,160 inactive account currencies", async () => {
  expect(await largeMonth("transfer", 4000)).toMatchObject({
    status: "missingRate",
    total: null,
    byCurrency: [
      { currency: "EUR", amount: -4000n },
      { currency: "USD", amount: -4000n },
    ],
    missingRates: [{ currency: "EUR", occurredOn: day }],
  });
}, 30000);

it("resolves 2,048 expenses across 32 accounts and 65 currencies within the query budget", async () => {
  const result = await largeMonth("expense", 2048);
  expect(result.status).toBe("missingRate");
  expect(result.total).toBeNull();
  const expected = currencies.map((currency, index) => ({
    currency,
    amount: -BigInt(Math.ceil((2048 - index) / currencies.length)),
  }));
  expect(result.byCurrency).toEqual(
    expected.sort((a, b) => a.currency.localeCompare(b.currency)),
  );
}, 30000);
