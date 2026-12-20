import { expect, it } from "vitest";
import { feeLines, flowLines } from "@money-tracker/shared/ledger/builders";
import { storageScale as scaleOf } from "@money-tracker/shared/ledger/currencies";
import { api } from "./_generated/api";
import { setup } from "./testing/harness.fixture";
import { data, raw, seed } from "./testing/ledger.fixture";

const rates = { USD: 1, EUR: 0.93 };
const sentOn = "2026-01-31",
  receivedOn = "2026-02-01";
async function imported() {
  const h = await setup(),
    user = h.asBob;
  await seed(h, "Wise", "USD");
  await seed(h, "Banco", "EUR");
  await seed(h, "Banco", "USD");
  async function add(
    source: string,
    kind: "income" | "expense",
    currency: string,
    amount: number,
    occurredOn: string,
    ref: string,
    fee = 0,
  ) {
    const lines = flowLines({
      source,
      kind,
      money: { currency, amount },
      occurredOn,
      scaleOf,
    });
    if (fee)
      lines.push(
        ...feeLines(source, { currency, amount: fee }, occurredOn, scaleOf),
      );
    const draft = {
      ...data(lines, occurredOn),
      note: ref,
      externalRefs: [{ origin: source, externalId: ref }],
    };
    const post = () => user.mutation(raw.post, { draft });
    return { id: await post(), post };
  }
  const out = await add("Wise", "expense", "USD", 100, sentOn, "debit", 2);
  const incoming = await add(
    "Banco",
    "income",
    "EUR",
    93,
    receivedOn,
    "credit",
  );
  const matches = async () =>
    (await user.query(api.ledger.transferSuggestions, { id: out.id, rates }))
      .matches;
  const select = async () => {
    const [pair] = await matches();
    return {
      sentEntryId: pair.sent.entryId,
      receivedEntryId: pair.received.entryId,
      rates,
    };
  };
  const balances = () => user.query(api.ledger.balances, {});
  return { ...h, user, out, incoming, add, matches, select, balances };
}

it("suggests from either bank and links only after confirmation, preserving fees and import identities", async () => {
  const { user, t, out, incoming, matches, select, balances } =
    await imported();
  const before = await balances();
  expect(
    (await user.query(api.ledger.transferSuggestions, { id: out.id })).matches,
  ).toEqual([]);
  expect(
    (
      await user.query(api.ledger.transferSuggestions, {
        id: out.id,
        rates: { USD: 1, EUR: 1.3 },
      })
    ).matches,
  ).toEqual([]);
  const pairs = await matches();
  expect(pairs).toHaveLength(1);
  expect(pairs[0].sent.id).toBe(out.id);
  expect(pairs[0].received.id).toBe(incoming.id);
  expect(
    (
      await user.query(api.ledger.transferSuggestions, {
        id: incoming.id,
        rates,
      })
    ).matches,
  ).toEqual(pairs);
  const selection = await select();
  const records = () =>
    t.run(({ db }) => db.query("ledgerTransactions").collect());
  expect(await records()).toHaveLength(2);
  expect(await user.mutation(api.ledger.confirmTransfer, selection)).toBe(
    out.id,
  );
  expect(await records()).toHaveLength(1);
  await expect(
    user.mutation(api.ledger.remove, { id: out.id, expectedVersion: 1 }),
  ).rejects.toThrow("STALE_VERSION");
  expect(await balances()).toEqual(before);
  expect(await out.post()).toBe(out.id);
  expect(await incoming.post()).toBe(out.id);
  await expect(
    user.mutation(api.ledger.confirmTransfer, selection),
  ).rejects.toThrow();
  expect(await matches()).toEqual([]);
  for (const month of ["2026-01", "2026-02"]) {
    const page = await user.query(api.ledger.month, { month });
    expect(page.movements).toHaveLength(1);
    const [row] = page.movements;
    expect(row.transaction.version).toBe(2);
    expect(row.transaction.leg?.type).toBe("transfer");
    expect(row.externalRefs).toHaveLength(2);
    expect(row.entries.filter((e) => e.role === "fee")).toHaveLength(
      month === "2026-01" ? 2 : 0,
    );
  }
  expect(
    await t.run(({ db }) => db.query("ledgerRevisions").collect()),
  ).toHaveLength(2);
});

it("keeps ambiguous, unrelated and stale candidates separate", async () => {
  const { user, out, incoming, add, matches, select, balances } =
    await imported();
  const second = await add(
    "Banco",
    "income",
    "EUR",
    93,
    "2026-02-02",
    "credit2",
  );
  await add("Banco", "income", "EUR", 93, "2026-02-03", "late");
  await add("Banco", "income", "EUR", 93, "2026-01-30", "early");
  await add("Wise", "income", "USD", 100, receivedOn, "own");
  await add("Banco", "income", "USD", 101, receivedOn, "different");
  await add("Banco", "expense", "USD", 100, receivedOn, "expense");
  expect((await matches()).map((p) => p.received.id)).toEqual([
    incoming.id,
    second.id,
  ]);
  const selection = await select();
  const [account] = (await user.query(api.ledger.accounts, {})).filter(
    (a) => a.name === "Banco",
  );
  await user.mutation(api.ledger.replace, {
    id: incoming.id,
    expectedVersion: 1,
    operation: {
      accountId: account.id,
      kind: "income",
      occurredOn: receivedOn,
      money: { currency: "EUR", amount: 9200n },
    },
  });
  const current = await balances();
  await expect(
    user.mutation(api.ledger.confirmTransfer, selection),
  ).rejects.toThrow();
  expect(await balances()).toEqual(current);
  expect(await out.post()).toBe(out.id);
  expect(await incoming.post()).toBe(incoming.id);
});

it("rejects a changed destination restriction atomically, leaving both imports reusable", async () => {
  const { user, balances, out, incoming, select } = await imported();
  const selected = await select();
  const before = await balances();
  const target = (await user.query(api.ledger.accounts, {})).find(
    (a) => a.name === "Banco",
  )!;
  await user.mutation(api.ledger.updateAccount, {
    id: target.id,
    name: target.name,
    expectedVersion: target.version,
    currencies: ["USD"],
  });
  await expect(
    user.mutation(api.ledger.confirmTransfer, selected),
  ).rejects.toThrow("Currency not allowed");
  expect(await balances()).toEqual(before);
  expect(await out.post()).toBe(out.id);
  expect(await incoming.post()).toBe(incoming.id);
});

it("pages through unrelated transfers and suggests a same-currency match without FX data", async () => {
  const { user, out, add } = await imported();
  for (let i = 0; i < 10; i++)
    await add("Banco", "income", "USD", 10, sentOn, "unrelated" + i);
  const target = await add("Banco", "income", "USD", 100, receivedOn, "same");
  const first = await user.query(api.ledger.transferSuggestions, {
    id: out.id,
  });
  expect(first.matches).toEqual([]);
  expect(first.nextCursor).toBeTruthy();
  const second = await user.query(api.ledger.transferSuggestions, {
    id: out.id,
    cursor: first.nextCursor,
  });
  expect(second.matches).toHaveLength(1);
  const [pair] = second.matches;
  expect(pair.received.id).toBe(target.id);
  expect(
    await user.mutation(api.ledger.confirmTransfer, {
      sentEntryId: pair.sent.entryId,
      receivedEntryId: pair.received.entryId,
    }),
  ).toBe(out.id);
});

it("does not pair manual lookalikes or change stored amounts to fit a reference rate", async () => {
  const { user, add, out, matches, select, balances } = await imported();
  const incoming = (await user.query(api.ledger.accounts, {})).find(
    (a) => a.name === "Banco",
  )!;
  await user.mutation(api.ledger.post, {
    operation: {
      kind: "income",
      accountId: incoming.id,
      money: { amount: 9300n, currency: "EUR" },
      occurredOn: receivedOn,
    },
  });
  expect(await matches()).toHaveLength(1);
  const selection = await select();
  const before = await balances();
  await expect(
    user.mutation(api.ledger.confirmTransfer, {
      ...selection,
      rates: { USD: 1, EUR: 1.3 },
    }),
  ).rejects.toThrow("Incompatible transfer");
  await expect(
    user.mutation(api.ledger.confirmTransfer, {
      ...selection,
      sentEntryId: selection.receivedEntryId,
    }),
  ).rejects.toThrow();
  expect(await balances()).toEqual(before);
  await add("Banco", "income", "EUR", 92, receivedOn, "second");
  const options = (
    await user.query(api.ledger.transferSuggestions, {
      id: out.id,
      rates: { USD: 1, EUR: 0.94 },
    })
  ).matches;
  expect(options).toHaveLength(2);
  expect(options.map((m) => m.received.money.amount)).toEqual([9300n, 9200n]);
});
