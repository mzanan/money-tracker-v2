import { expect, it } from "vitest";
import { makeFunctionReference } from "convex/server";
import { api } from "./_generated/api";
import { setup } from "./testing/harness.fixture";
import { day } from "./testing/ledger.fixture";

const account = { name: "Wise", currencies: [] };

async function example() {
  const h = await setup();
  const user = h.asBob;
  const accountId = await user.mutation(api.ledger.createAccount, account);
  const operation = {
    kind: "expense" as const,
    accountId,
    occurredOn: day,
    money: { currency: "USD", amount: 1000n },
  };
  const request = { submissionId: crypto.randomUUID(), operation };
  const send = () => user.mutation(api.ledger.post, request);
  const balance = async () =>
    (await user.query(api.ledger.balances, {}))[0].balance;
  const snapshot = () =>
    h.t.run(async ({ db }) => ({
      transactions: await db.query("ledgerTransactions").collect(),
      entries: await db.query("ledgerEntries").collect(),
      totals: await db.query("accountMonthTotals").collect(),
      marks: await db.query("reconcileMarks").collect(),
      revisions: await db.query("ledgerRevisions").collect(),
      receipts: await db.query("ledgerSubmissions").collect(),
      refs: await db.query("ledgerExternalIds").collect(),
    }));
  return { user, other: h.asAlice, request, send, balance, snapshot };
}

it("posts USD 10 once across racing and repeated submissions, but accepts a second identical purchase", async () => {
  const { user, request, send, balance, snapshot } = await example();
  const ids = await Promise.all(Array.from({ length: 10 }, send));
  expect(new Set(ids).size).toBe(1);
  expect(await balance()).toBe(-1000n);
  const before = await snapshot();
  expect(before.transactions).toHaveLength(1);
  expect(before.entries).toHaveLength(2);
  expect(before.receipts).toHaveLength(1);
  expect(before.refs).toEqual([]);
  for (let i = 0; i < 10; i++) expect(await send()).toBe(ids[0]);
  expect(await snapshot()).toEqual(before);
  const next = await user.mutation(api.ledger.post, {
    ...request,
    submissionId: crypto.randomUUID(),
  });
  expect(next).not.toBe(ids[0]);
  expect(await balance()).toBe(-2000n);
  expect((await snapshot()).receipts).toHaveLength(2);
});

it("never undoes an edit or recreates a deleted expense on a late retry", async () => {
  const { user, request, send, balance, snapshot } = await example();
  const id = await send();
  const corrected = {
    ...request.operation,
    money: { currency: "USD", amount: 1200n },
  };
  await user.mutation(api.ledger.replace, {
    id,
    expectedVersion: 1,
    operation: corrected,
  });
  const edited = await snapshot();
  expect(await send()).toBe(id);
  expect(await balance()).toBe(-1200n);
  expect(await snapshot()).toEqual(edited);
  await user.mutation(api.ledger.remove, { id, expectedVersion: 2 });
  const deleted = await snapshot();
  expect(deleted.receipts).toEqual(edited.receipts);
  expect(deleted.transactions).toHaveLength(0);
  await expect(send()).rejects.toThrow("SUBMISSION_REMOVED");
  expect(await user.query(api.ledger.balances, {})).toEqual([]);
  expect(await snapshot()).toEqual(deleted);
});

it("matches the original request independent of field order and rejects different content", async () => {
  const { user, request, send, snapshot } = await example();
  const { operation, submissionId } = request;
  const id = await send();
  const before = await snapshot();
  const replay = await user.mutation(api.ledger.post, {
    submissionId,
    operation: {
      money: { amount: 1000n, currency: "USD" },
      occurredOn: day,
      accountId: operation.accountId,
      kind: "expense",
    },
  });
  expect(replay).toBe(id);
  for (const change of [
    { money: { amount: 1001n, currency: "USD" } },
    { money: { amount: 1000n, currency: "EUR" } },
    { note: "Lunch" },
    { occurredAt: "2026-01-12T01:00:00Z" },
  ]) {
    await expect(
      user.mutation(api.ledger.post, {
        submissionId,
        operation: { ...operation, ...change },
      }),
    ).rejects.toThrow("SUBMISSION_CONFLICT");
  }
  expect(await snapshot()).toEqual(before);
});

it("scopes identical submission IDs to the signed-in user", async () => {
  const { other, request, send, balance } = await example();
  const id = await send();
  await expect(other.mutation(api.ledger.post, request)).rejects.toThrow(
    "Unknown account",
  );
  const accountId = await other.mutation(api.ledger.createAccount, account);
  const own = {
    ...request,
    operation: { ...request.operation, accountId },
  };
  const otherId = await other.mutation(api.ledger.post, own);
  expect(otherId).not.toBe(id);
  expect(await other.mutation(api.ledger.post, own)).toBe(otherId);
  expect(await send()).toBe(id);
  expect(await balance()).toBe(-1000n);
  expect((await other.query(api.ledger.balances, {}))[0].balance).toBe(-1000n);
});

it("accepts only one amount when different requests race for the same ID", async () => {
  const { user, request, balance, snapshot } = await example();
  const amounts = [1000n, 1200n];
  const results = await Promise.allSettled(
    amounts.map((amount) =>
      user.mutation(api.ledger.post, {
        ...request,
        operation: { ...request.operation, money: { amount, currency: "USD" } },
      }),
    ),
  );
  const winner = results.findIndex((r) => r.status === "fulfilled");
  expect(winner).toBeGreaterThanOrEqual(0);
  const failure = results[1 - winner];
  expect(failure.status).toBe("rejected");
  if (failure.status === "rejected")
    expect(failure.reason.message).toContain("SUBMISSION_CONFLICT");
  expect(await balance()).toBe(-amounts[winner]);
  expect((await snapshot()).receipts).toHaveLength(1);
});

it("does not reserve an ID when the ledger write rolls back", async () => {
  const { user, request, send, snapshot } = await example();
  const before = await snapshot();
  await expect(
    user.mutation(api.ledger.post, {
      ...request,
      operation: {
        ...request.operation,
        money: { currency: "UNKNOWN", amount: 1000n },
      },
    }),
  ).rejects.toThrow();
  expect(await snapshot()).toEqual(before);
  expect(await send()).toBeDefined();
  expect((await snapshot()).receipts).toHaveLength(1);
});

it("requires a valid submission ID before posting", async () => {
  const { user, request, snapshot } = await example();
  const before = await snapshot();
  const post = makeFunctionReference<"mutation">("ledger:post");
  await expect(
    user.mutation(post, { operation: request.operation }),
  ).rejects.toThrow();
  for (const submissionId of ["", "  ", " a", "a ", "a".repeat(129)]) {
    await expect(
      user.mutation(api.ledger.post, {
        ...request,
        submissionId,
      }),
    ).rejects.toThrow("INVALID_SUBMISSION_ID");
  }
  expect(await snapshot()).toEqual(before);
});
