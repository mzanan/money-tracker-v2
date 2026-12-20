import { it, expect } from "vitest";
import { api } from "./_generated/api";
import { setup } from "./testing/harness.fixture";
import { day, expense, raw, seed } from "./testing/ledger.fixture";
import type { Id } from "./_generated/dataModel";
import { buildRawMovements } from "@money-tracker/shared/ledger/movements";
import { storageScale } from "@money-tracker/shared/ledger/currencies";
import { minor } from "./model/amounts";

const payment = (
  accountId: Id<"accounts">,
  currency = "USD",
  amount = 100n,
) => ({
  accountId,
  kind: "expense" as const,
  occurredOn: day,
  money: { currency, amount },
});

it("opens each currency once and retains history after a rename and currency restriction", async () => {
  const { asBob, asAlice } = await setup();
  const fields = { name: "Wise", currencies: [] };
  const accountId = await asBob.mutation(api.ledger.createAccount, fields);
  const other = await asAlice.mutation(api.ledger.createAccount, fields);
  expect(other).not.toBe(accountId);
  const post = (currency: string) =>
    asBob.mutation(api.ledger.post, {
      operation: payment(accountId, currency),
    });
  expect(await asBob.query(api.ledger.balances, {})).toEqual([]);
  await Promise.all([post("EUR"), post("EUR")]);
  for (const code of ["USD", "GBP", "VND"]) await post(code);
  const rows = await asBob.query(api.ledger.balances, {});
  expect(rows).toHaveLength(4);
  expect(rows.every((row) => row.accountId === accountId)).toBe(true);
  expect(rows.find((row) => row.currency === "EUR")?.balance).toBe(-200n);
  await asBob.mutation(api.ledger.updateAccount, {
    id: accountId,
    expectedVersion: 1,
    name: "Travel",
    currencies: ["USD", "USD"],
  });
  expect(await asBob.query(api.ledger.accounts, {})).toEqual([
    { id: accountId, version: 2, name: "Travel", currencies: ["USD"] },
  ]);
  await expect(post("EUR")).rejects.toThrow("Currency not allowed");
  await expect(post("CAD")).rejects.toThrow("Currency not allowed");
  expect(await asBob.query(api.ledger.balances, {})).toEqual(rows);
  expect(
    (await asBob.query(api.ledger.month, { month: "2026-01" })).movements,
  ).toHaveLength(5);
  expect(await asAlice.query(api.ledger.balances, {})).toEqual([]);
  await asBob.mutation(api.ledger.updateAccount, {
    id: accountId,
    expectedVersion: 2,
    ...fields,
  });
  await post("EUR");
  expect(await asBob.query(api.ledger.balances, {})).toHaveLength(4);
});
it("builds postings on the server and rejects invalid requests atomically", async () => {
  const { asBob, asAlice } = await setup();
  const fields = { name: "Wise", currencies: [] };
  const accountId = await asBob.mutation(api.ledger.createAccount, fields);
  const destinationId = await asAlice.mutation(
    api.ledger.createAccount,
    fields,
  );
  const operation = payment(accountId);
  await expect(
    asBob.mutation(api.ledger.post, {
      operation: {
        ...operation,
        kind: "transfer",
        destinationId,
        received: operation.money,
      },
    }),
  ).rejects.toThrow();
  for (const amount of [0n, -1n, 2n ** 53n])
    await expect(
      asBob.mutation(api.ledger.post, {
        operation: payment(accountId, "USD", amount),
      }),
    ).rejects.toThrow();
  const injected = { ...operation, lines: expense().lines };
  await expect(
    asBob.mutation(api.ledger.post, { operation: injected }),
  ).rejects.toThrow();
  await expect(
    asBob.mutation(api.ledger.post, {
      operation: {
        ...operation,
        kind: "transfer",
        destinationId: accountId,
        received: operation.money,
      },
    }),
  ).rejects.toThrow();
  expect(await asBob.query(api.ledger.balances, {})).toEqual([]);
  const id = await asBob.mutation(api.ledger.post, {
    operation: {
      ...operation,
      countervalue: { currency: "VND", amount: 25000n },
      fee: { currency: "USD", amount: 5n },
    },
  });
  expect((await asBob.query(api.ledger.balances, {}))[0].balance).toBe(-105n);
  const month = await asBob.query(api.ledger.month, { month: "2026-01" });
  expect(month.movements[0].entries).toHaveLength(6);
  await asBob.mutation(api.ledger.replace, {
    id,
    expectedVersion: month.movements[0].transaction.version,
    operation: { ...operation, kind: "income" },
  });
  expect((await asBob.query(api.ledger.balances, {}))[0].balance).toBe(100n);
  await asBob.mutation(api.ledger.remove, { id, expectedVersion: 2 });
  expect((await asBob.query(api.ledger.balances, {}))[0].balance).toBe(0n);
});
it("keeps import identity across public edits and supplies storage-independent movement fields", async () => {
  const h = await setup();
  await seed(h);
  const [account] = await h.asBob.query(api.ledger.accounts, {});
  const draft = {
    ...expense(),
    externalRefs: [{ origin: "bank", externalId: "123" }],
  };
  const id = await h.asBob.mutation(raw.post, { draft });
  await h.asBob.mutation(api.ledger.replace, {
    id,
    expectedVersion: 1,
    operation: payment(account.id, "USD", 275n),
  });
  expect(await h.asBob.mutation(raw.post, { draft })).toBe(id);
  const {
    movements: [row],
    accounts,
  } = await h.asBob.query(api.ledger.month, { month: "2026-01" });
  const [movement] = buildRawMovements(
    {
      transactions: [row.transaction],
      accounts,
      entries: row.entries.map((e) => ({ ...e, amount: minor(e.amount) })),
      externalIds: row.externalRefs,
    },
    storageScale,
  );
  expect(movement.version).toBe(2);
  expect(movement.externalRefs).toEqual(draft.externalRefs);
  expect(movement.lines.map((line) => line.amount)).toEqual([-2.75, 2.75]);
});

it("records opening and withdrawal amounts in minor units without rounding", async () => {
  const { asBob } = await setup();
  const open = (name: string) =>
    asBob.mutation(api.ledger.createAccount, { name, currencies: [] });
  const accountId = await open("Bank"),
    destinationId = await open("Cash");
  const base = payment(accountId, "USD", 10000n);
  await asBob.mutation(api.ledger.post, {
    operation: { ...base, kind: "opening" },
  });
  await asBob.mutation(api.ledger.post, {
    operation: {
      ...payment(accountId, "USD", 2000n),
      kind: "withdrawal",
      destinationId,
      received: { amount: 500000n, currency: "VND" },
      fee: { currency: "USD", amount: 25n },
    },
  });
  const balances = await asBob.query(api.ledger.balances, {});
  expect(balances).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ accountId, balance: 7975n, currency: "USD" }),
      expect.objectContaining({
        accountId: destinationId,
        balance: 500000n,
        currency: "VND",
      }),
    ]),
  );
});
