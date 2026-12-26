import { makeFunctionReference } from "convex/server";
import { expect, it } from "vitest";
import { api } from "./_generated/api";
import { setup } from "./testing/harness.fixture";
import { day, postNew } from "./testing/ledger.fixture";

async function example() {
  const { t, asBob: user } = await setup();
  const accountId = await user.mutation(api.ledger.createAccount, {
    name: "Wise",
    currencies: [],
  });
  const operation = {
    kind: "expense" as const,
    accountId,
    occurredOn: day,
    money: { currency: "USD", amount: 1000n },
  };
  const id = await postNew(user, operation);
  async function read() {
    const page = await user.query(api.ledger.month, { month: "2026-01" });
    return page.movements[0].transaction;
  }
  const balance = async () =>
    (await user.query(api.ledger.balances, {}))[0].balance;
  const revisions = () =>
    t.run(({ db }) => db.query("ledgerRevisions").collect());
  return { t, user, id, operation, read, balance, revisions };
}

it("protects the corrected amount from a stale note or deletion and accepts a fresh edit", async () => {
  const { user, id, operation, read, balance, revisions } = await example();
  const original = await read();
  const corrected = { ...operation, money: { currency: "USD", amount: 1200n } };
  await user.mutation(api.ledger.replace, {
    id,
    expectedVersion: original.version,
    operation: corrected,
  });
  const before = await read();
  const stale = { id, expectedVersion: original.version };
  await expect(
    user.mutation(api.ledger.replace, {
      ...stale,
      operation: { ...operation, note: "Dinner" },
    }),
  ).rejects.toMatchObject({ data: { code: "STALE_VERSION" } });
  await expect(user.mutation(api.ledger.remove, stale)).rejects.toMatchObject({
    data: { code: "STALE_VERSION" },
  });
  expect(await read()).toEqual(before);
  expect(await balance()).toBe(-1200n);
  expect(await revisions()).toHaveLength(1);
  await user.mutation(api.ledger.replace, {
    id,
    expectedVersion: before.version,
    operation: { ...corrected, note: "Dinner" },
  });
  const saved = await read();
  expect(saved.note).toBe("Dinner");
  expect(saved.version).toBe(before.version + 1);
  expect(await balance()).toBe(-1200n);
  await expect(
    user.mutation(api.ledger.remove, { id, expectedVersion: before.version }),
  ).rejects.toThrow("STALE_VERSION");
  await user.mutation(api.ledger.remove, {
    id,
    expectedVersion: saved.version,
  });
  expect(await user.query(api.ledger.balances, {})).toEqual([]);
});

it("allows just one of two simultaneous edits to a movement, even with the same timestamp", async () => {
  const { user, id, operation, read, revisions } = await example();
  const { version: expectedVersion, occurredAt } = await read();
  const changes = ["one", "two"].map((note) =>
    user.mutation(api.ledger.replace, {
      id,
      expectedVersion,
      operation: { ...operation, occurredAt, note },
    }),
  );
  const results = await Promise.allSettled(changes);
  expect(results.filter((item) => item.status === "fulfilled")).toHaveLength(1);
  expect(results.find((item) => item.status === "rejected")).toMatchObject({
    reason: { data: { code: "STALE_VERSION" } },
  });
  expect((await read()).version).toBe(expectedVersion + 1);
  expect(await revisions()).toHaveLength(1);
});

it("rejects stale account updates without removing currency restrictions", async () => {
  const { user } = await example();
  const list = () => user.query(api.ledger.accounts, {});
  const [old] = await list();
  await user.mutation(api.ledger.updateAccount, {
    id: old.id,
    expectedVersion: old.version,
    name: old.name,
    currencies: ["USD"],
  });
  await expect(
    user.mutation(api.ledger.updateAccount, {
      id: old.id,
      expectedVersion: old.version,
      name: "Travel",
      currencies: old.currencies,
    }),
  ).rejects.toThrow("STALE_VERSION");
  const [current] = await list();
  expect(current).toEqual({
    ...old,
    version: old.version + 1,
    currencies: ["USD"],
  });
  await user.mutation(api.ledger.updateAccount, {
    id: old.id,
    expectedVersion: current.version,
    name: "Travel",
    currencies: current.currencies,
  });
  expect(await list()).toEqual([
    { ...current, version: current.version + 1, name: "Travel" },
  ]);
});

it("rejects a client that omits the version instead of silently overwriting a correction", async () => {
  const { user, id, operation, read, balance } = await example();
  const { version } = await read();
  await user.mutation(api.ledger.replace, {
    id,
    expectedVersion: version,
    operation: { ...operation, money: { currency: "USD", amount: 1200n } },
  });
  const obsolete = { id, operation: { ...operation, note: "Dinner" } };
  const replace = makeFunctionReference<"mutation", typeof obsolete>(
    "ledger:replace",
  );
  await expect(user.mutation(replace, obsolete)).rejects.toThrow(
    "expectedVersion",
  );
  expect(await balance()).toBe(-1200n);
});

it("reads existing rows as version one and increments them on the first change", async () => {
  const { t, user, id, operation, read } = await example();
  await t.run(async ({ db }) => {
    await db.patch("ledgerTransactions", id, { version: undefined });
    await db.patch("accounts", operation.accountId, { version: undefined });
  });
  const [account] = await user.query(api.ledger.accounts, {});
  const old = await read();
  expect([account.version, old.version]).toEqual([1, 1]);
  await user.mutation(api.ledger.updateAccount, {
    id: account.id,
    name: "Travel",
    currencies: [],
    expectedVersion: account.version,
  });
  await user.mutation(api.ledger.replace, {
    id,
    expectedVersion: old.version,
    operation: { ...operation, note: "Dinner" },
  });
  expect((await read()).version).toBe(2);
  expect((await user.query(api.ledger.accounts, {}))[0].version).toBe(2);
});
