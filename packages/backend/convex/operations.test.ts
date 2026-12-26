import { it, expect } from "vitest";
import { api } from "./_generated/api";
import { setup } from "./testing/harness.fixture";
import { day, expense, raw, seed, postNew } from "./testing/ledger.fixture";
import type { Id } from "./_generated/dataModel";
import {
  buildRawMovements,
  spentFlow,
  crossCurrencyFlow,
} from "@money-tracker/shared/ledger/movements";
import { storageScale } from "@money-tracker/shared/ledger/currencies";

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
    postNew(asBob, payment(accountId, currency));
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
    {
      id: accountId,
      archived: false,
      hold: null,
      version: 2,
      name: "Travel",
      currencies: ["USD"],
    },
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
    postNew(asBob, {
      ...operation,
      kind: "transfer",
      destinationId,
      received: operation.money,
    }),
  ).rejects.toThrow();
  for (const amount of [0n, -1n, 2n ** 53n])
    await expect(
      postNew(asBob, payment(accountId, "USD", amount)),
    ).rejects.toThrow();
  const injected = { ...operation, lines: expense().lines };
  await expect(postNew(asBob, injected)).rejects.toThrow();
  await expect(
    postNew(asBob, {
      ...operation,
      kind: "transfer",
      destinationId: accountId,
      received: operation.money,
    }),
  ).rejects.toThrow();
  expect(await asBob.query(api.ledger.balances, {})).toEqual([]);
  const id = await postNew(asBob, {
    ...operation,
    countervalue: { currency: "VND", amount: 25000n },
    fee: { currency: "USD", amount: 5n },
  });
  expect((await asBob.query(api.ledger.balances, {}))[0].balance).toBe(-105n);
  const month = await asBob.query(api.ledger.month, { month: "2026-01" });
  expect(month.movements[0].entries).toHaveLength(6);
  await asBob.mutation(api.ledger.replace, {
    id,
    expectedVersion: month.movements[0].transaction.version,
    operation: { ...operation, kind: "income", fee: null },
  });
  expect((await asBob.query(api.ledger.balances, {}))[0].balance).toBe(100n);
  await asBob.mutation(api.ledger.remove, { id, expectedVersion: 2 });
  expect(await asBob.query(api.ledger.balances, {})).toEqual([]);
});

it("removes only unused currencies and preserves a zero backed by real entries", async () => {
  const { asBob, asAlice } = await setup();
  const accountId = await asBob.mutation(api.ledger.createAccount, {
    name: "Cash",
    currencies: [],
  });
  await postNew(asBob, { ...payment(accountId), kind: "opening" });
  await postNew(asBob, payment(accountId));
  const before = await asBob.query(api.ledger.balances, {});
  expect(before).toMatchObject([{ accountId, currency: "USD", balance: 0n }]);
  for (const currency of ["USD", "EUR"]) {
    const args = {
      submissionId: currency,
      operation: { ...payment(accountId, currency), occurredOn: "2026-02-03" },
    };
    const id = await asBob.mutation(api.ledger.post, args);
    expect(await asBob.mutation(api.ledger.post, args)).toBe(id);
    const target = { id, expectedVersion: 1 };
    await expect(asAlice.mutation(api.ledger.remove, target)).rejects.toThrow(
      "Unknown transaction",
    );
    await asBob.mutation(api.ledger.remove, target);
    await expect(asBob.mutation(api.ledger.post, args)).rejects.toThrow(
      "SUBMISSION_REMOVED",
    );
    expect(await asBob.query(api.ledger.balances, {})).toEqual(before);
    expect(
      (await asBob.query(api.ledger.month, { month: "2026-02" })).movements,
    ).toEqual([]);
    expect(
      (await asBob.query(api.debts.balances, {})).netWorthByCurrency,
    ).toEqual([{ currency: "USD", amount: 0n }]);
  }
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
  const page = await h.asBob.query(api.ledger.month, { month: "2026-01" });
  const [movement] = buildRawMovements(page, storageScale);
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
  await postNew(asBob, { ...base, kind: "opening" });
  await postNew(asBob, {
    ...payment(accountId, "USD", 2000n),
    kind: "withdrawal",
    destinationId,
    received: { amount: 500000n, currency: "VND" },
    fee: { currency: "USD", amount: 25n },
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

it.each(["EUR", "USD"])(
  "separates a %s fee from both sides of a cross-currency purchase",
  async (currency) => {
    const { asBob } = await setup();
    const accountId = await asBob.mutation(api.ledger.createAccount, {
      name: "Card",
      currencies: [],
    });
    await postNew(asBob, {
      ...payment(accountId, "USD", 10000n),
      countervalue: { currency: "EUR", amount: 9300n },
      fee: { currency, amount: 200n },
    });
    const page = await asBob.query(api.ledger.month, { month: "2026-01" });
    const [item] = buildRawMovements(page, storageScale);
    expect(spentFlow(item)).toMatchObject({ amount: 93, currency: "EUR" });
    expect(crossCurrencyFlow(item)?.charged).toEqual({
      amount: 100,
      currency: "USD",
    });
  },
);

it.each(["USDT", "USDC"])(
  "initializes %s from the catalog exactly once and refuses scale drift",
  async (currency) => {
    const { t, asBob } = await setup();
    const accountId = await asBob.mutation(api.ledger.createAccount, {
      name: "Wallet",
      currencies: [currency],
    });
    const pay = () => postNew(asBob, payment(accountId, currency, 1234567n));
    await Promise.all([pay(), pay()]);
    const rows = () => t.run(({ db }) => db.query("cryptoAssets").collect());
    const assets = await rows();
    expect(assets).toEqual([
      expect.objectContaining({ code: currency, scale: 6 }),
    ]);
    await t.run(({ db }) =>
      db.patch("cryptoAssets", assets[0]._id, { scale: 4 }),
    );
    await expect(pay()).rejects.toThrow("Scale drift");
    expect((await rows())[0].scale).toBe(4);
    expect((await asBob.query(api.ledger.balances, {}))[0].balance).toBe(
      -2469134n,
    );
  },
);

it("archives and restores a renamed multi-currency account without changing the ledger", async () => {
  const { asBob, t, bobId } = await setup();
  const id = await t.run((ctx) =>
    ctx.db.insert("accounts", {
      userId: bobId,
      name: "Wise",
      currencies: [],
      createdAt: Date.now(),
    }),
  );
  const active = () => asBob.query(api.ledger.accounts, {});
  const archive = (archived: boolean, expectedVersion: number) =>
    asBob.mutation(api.ledger.setAccountArchived, {
      id,
      archived,
      expectedVersion,
    });
  const month = { month: "2026-01" };
  const snapshot = () =>
    Promise.all([
      asBob.query(api.ledger.balances, {}),
      asBob.query(api.ledger.monthTotals, month),
      asBob.query(api.ledger.month, month),
    ]);
  expect(await active()).toMatchObject([{ id, archived: false }]);
  await postNew(asBob, payment(id));
  await postNew(asBob, payment(id, "EUR"));
  const before = await snapshot();
  expect(before[0]).toHaveLength(2);
  expect(before[2].movements).toHaveLength(2);
  await archive(true, 1);
  expect(await active()).toEqual([]);
  await asBob.mutation(api.ledger.updateAccount, {
    id,
    expectedVersion: 2,
    name: "Travel",
    currencies: [],
  });
  await expect(archive(false, 2)).rejects.toThrow("STALE_VERSION");
  expect(
    await asBob.query(api.ledger.accounts, { includeArchived: true }),
  ).toMatchObject([{ id, name: "Travel", archived: true, version: 3 }]);
  expect(await snapshot()).toEqual(before);
  await archive(false, 3);
  expect(await active()).toMatchObject([
    { id, name: "Travel", archived: false, version: 4 },
  ]);
  expect(await snapshot()).toEqual(before);
});
