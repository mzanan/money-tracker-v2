import { expect, it } from "vitest";
import {
  buildMovements,
  fullMovement,
  ledgerTransactionId,
  movementType,
  pendingTransfer,
  transferEnds,
} from "@money-tracker/shared/ledger/movements";
import { storageScale } from "@money-tracker/shared/ledger/currencies";
import { api } from "./_generated/api";
import { setup } from "./testing/harness.fixture";

const sentOn = "2026-01-31",
  receivedOn = "2026-02-01";
const usd = (amount: bigint) => ({ currency: "USD", amount });
const received = { currency: "EUR", amount: 9300n };

async function example() {
  const h = await setup();
  const user = h.asBob;
  const open = (name: string) =>
    user.mutation(api.ledger.createAccount, { name, currencies: [] });
  const accountId = await open("Wise"),
    destinationId = await open("Banco");
  const transfer = {
    kind: "transfer" as const,
    accountId,
    destinationId,
    occurredOn: sentOn,
    money: usd(10000n),
    fee: usd(200n),
  };
  async function month(month: string) {
    const page = await user.query(api.ledger.month, { month });
    return buildMovements(page, storageScale);
  }
  const balances = () => user.query(api.ledger.balances, {});
  return { ...h, user, transfer, month, balances };
}

it.each([usd(10000n), received])(
  "projects both dates of a USD to $currency transfer with a fee independently",
  async (money) => {
    const { user, transfer, month } = await example();
    const id = await user.mutation(api.ledger.post, {
      operation: { ...transfer, received: money, receivedOn },
    });
    for (const [date, direction] of [
      [receivedOn, "received"],
      [sentOn, "sent"],
    ] as const) {
      const items = await month(date.slice(0, 7));
      expect(items).toHaveLength(1);
      const [item] = items;
      expect(item.occurredOn).toBe(date);
      expect(ledgerTransactionId(item)).toBe(id);
      expect(movementType(item)).toBe("transfer");
      expect(item.leg?.direction).toBe(direction);
      expect(transferEnds(item)).toEqual({
        from: transfer.accountId,
        to: transfer.destinationId,
      });
      expect(item.lines.every((line) => line.occurredOn === date)).toBe(true);
      expect(item.lines.filter((line) => line.role === "fee")).toHaveLength(
        direction === "sent" ? 2 : 0,
      );
    }
  },
);

it("keeps a pending transfer out of the destination until explicitly credited", async () => {
  const { user, transfer, balances, month } = await example();
  const id = await user.mutation(api.ledger.post, {
    operation: { ...transfer, receivedOn: null },
  });
  expect(await balances()).toEqual([
    expect.objectContaining({
      accountId: transfer.accountId,
      balance: -10200n,
    }),
  ]);
  expect(pendingTransfer((await month("2026-01"))[0])).toEqual({
    id,
    version: 1,
    from: transfer.accountId,
    to: transfer.destinationId,
    amount: 100,
    currency: "USD",
    sentOn,
  });
  expect(await month("2026-02")).toEqual([]);
  const args = { id, expectedVersion: 1, received, receivedOn };
  await expect(
    user.mutation(api.ledger.creditTransfer, {
      ...args,
      receivedOn: "2026-01-30",
    }),
  ).rejects.toThrow();
  await expect(
    user.mutation(api.ledger.creditTransfer, { ...args, received: usd(9900n) }),
  ).rejects.toThrow();
  expect(await user.mutation(api.ledger.creditTransfer, args)).toBe(id);
  await expect(user.mutation(api.ledger.creditTransfer, args)).rejects.toThrow(
    "STALE_VERSION",
  );
  expect(await balances()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        accountId: transfer.accountId,
        balance: -10200n,
      }),
      expect.objectContaining({
        accountId: transfer.destinationId,
        balance: 9300n,
      }),
    ]),
  );
  expect(pendingTransfer((await month("2026-01"))[0])).toBeNull();
  expect((await month("2026-02"))[0].leg?.direction).toBe("received");
  await user.mutation(api.ledger.remove, { id, expectedVersion: 2 });
  expect((await balances()).every((row) => row.balance === 0n)).toBe(true);
});

it("rejects foreign pending destinations and credits before the send date", async () => {
  const { asAlice, user, transfer, balances } = await example();
  const destinationId = await asAlice.mutation(api.ledger.createAccount, {
    name: "Banco",
    currencies: [],
  });
  await expect(
    user.mutation(api.ledger.post, {
      operation: { ...transfer, destinationId, receivedOn: null },
    }),
  ).rejects.toThrow();
  await expect(
    user.mutation(api.ledger.post, {
      operation: { ...transfer, received, receivedOn: "2026-01-30" },
    }),
  ).rejects.toThrow();
  expect(await balances()).toEqual([]);
});

it("credits a net amount once with fees in each month and preserves the initial transaction", async () => {
  const { user, transfer, balances, month } = await example();
  const id = await user.mutation(api.ledger.post, {
    operation: { ...transfer, receivedOn: null },
  });
  const args = {
    id,
    expectedVersion: 1,
    received: usd(9900n),
    receivedOn,
    destinationFee: 100n,
  };
  const results = await Promise.allSettled([
    user.mutation(api.ledger.creditTransfer, args),
    user.mutation(api.ledger.creditTransfer, args),
  ]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect((await balances()).map((a) => a.balance)).toEqual(
    expect.arrayContaining([-10200n, 9900n]),
  );
  for (const [date, fee] of [
    [sentOn, 2],
    [receivedOn, 1],
  ] as const) {
    const [entry] = await month(date.slice(0, 7));
    expect(ledgerTransactionId(entry)).toBe(id);
    expect(entry.version).toBe(2);
    expect(entry.lines.find((l) => l.kind === "expense")?.amount).toBe(fee);
    expect(movementType(entry)).toBe("transfer");
  }
});

it("keeps same-day transfers whole and retains both dates within a single month", async () => {
  const { user, transfer, month } = await example();
  const id = await user.mutation(api.ledger.post, {
    operation: { ...transfer, received },
  });
  const same = await month("2026-01");
  expect(same).toHaveLength(1);
  expect(same[0].leg).toBeNull();
  expect(movementType(same[0])).toBe("transfer");
  await user.mutation(api.ledger.replace, {
    id,
    expectedVersion: same[0].version,
    operation: {
      ...transfer,
      received,
      occurredOn: "2026-01-30",
      receivedOn: sentOn,
    },
  });
  const split = await month("2026-01");
  expect(split.map((m) => m.leg?.direction)).toEqual(["received", "sent"]);
  expect(split.map((m) => ledgerTransactionId(m))).toEqual([id, id]);
});

it("requires a fresh confirmation when another edit changes a pending destination", async () => {
  const { user, transfer, balances, month } = await example();
  const operation = { ...transfer, receivedOn: null };
  const id = await user.mutation(api.ledger.post, { operation });
  const [original] = await month("2026-01");
  const destinationId = await user.mutation(api.ledger.createAccount, {
    name: "Travel",
    currencies: [],
  });
  const expectedVersion = pendingTransfer(original)!.version;
  await user.mutation(api.ledger.replace, {
    id,
    expectedVersion,
    operation: { ...operation, destinationId },
  });
  const args = { id, expectedVersion, received, receivedOn };
  await expect(user.mutation(api.ledger.creditTransfer, args)).rejects.toThrow(
    "STALE_VERSION",
  );
  expect(await balances()).toEqual([
    expect.objectContaining({
      accountId: transfer.accountId,
      balance: -10200n,
    }),
  ]);
  const [current] = await month("2026-01");
  expect(pendingTransfer(current)?.to).toBe(destinationId);
  await user.mutation(api.ledger.creditTransfer, {
    ...args,
    expectedVersion: current.version,
  });
  expect(await balances()).toContainEqual(
    expect.objectContaining({ accountId: destinationId, balance: 9300n }),
  );
  const [credit] = await month("2026-02");
  expect(fullMovement([original, credit], credit)).toEqual(credit);
  const [sent] = await month("2026-01");
  expect(fullMovement([sent, credit], credit).lines).toHaveLength(
    sent.lines.length + credit.lines.length,
  );
});

it("edits details without changing either fee and requires an explicit destination fee on replacement", async () => {
  const { user, transfer, balances, month, t } = await example();
  const id = await user.mutation(api.ledger.post, {
    operation: { ...transfer, receivedOn: null },
  });
  await user.mutation(api.ledger.creditTransfer, {
    id,
    expectedVersion: 1,
    receivedOn,
    received: usd(9900n),
    destinationFee: 100n,
  });
  const before = await balances();
  const rows = () =>
    t.run(async ({ db }) =>
      Promise.all([
        db.query("ledgerEntries").collect(),
        db.query("accountMonthTotals").collect(),
      ]),
    );
  const snapshot = await rows();
  const target = { id, expectedVersion: 2 };
  await expect(
    user.mutation(api.ledger.replace, {
      ...target,
      operation: {
        ...transfer,
        receivedOn,
        received: usd(10000n),
        note: "Note",
      },
    }),
  ).rejects.toThrow("destination fee");
  await user.mutation(api.ledger.replace, {
    ...target,
    operation: { kind: "details", note: "Dinner", tags: ["Trip"] },
  });
  const [sent] = await month("2026-01"),
    [credit] = await month("2026-02");
  expect(await rows()).toEqual(snapshot);
  expect(sent.note).toBe("Dinner");
  expect(credit.tags).toEqual(["Trip"]);
  expect(credit.version).toBe(3);
  expect(
    credit.lines.filter((l) => l.role === "fee").map((l) => l.amount),
  ).toEqual([-1, 1]);
  expect(await balances()).toEqual(before);
  await expect(
    user.mutation(api.ledger.replace, {
      ...target,
      operation: { kind: "details", note: "Stale" },
    }),
  ).rejects.toThrow("STALE_VERSION");
  const complete = {
    ...transfer,
    receivedOn,
    received: usd(9900n),
    destinationFee: 100n,
  };
  await user.mutation(api.ledger.replace, {
    id,
    expectedVersion: 3,
    operation: complete,
  });
  expect(await balances()).toEqual(before);
  await user.mutation(api.ledger.replace, {
    id,
    expectedVersion: 4,
    operation: { ...complete, received: usd(10000n), destinationFee: 0n },
  });
  expect((await balances()).map((row) => row.balance)).toEqual(
    expect.arrayContaining([-10200n, 10000n]),
  );
});
it("posts the actual net credit and both fees in their own currencies", async () => {
  const { user, transfer, balances } = await example();
  const operation = { ...transfer, received, receivedOn, destinationFee: 150n };
  for (const destinationFee of [-1n, 2n ** 53n - 1n])
    await expect(
      user.mutation(api.ledger.post, {
        operation: { ...operation, destinationFee },
      }),
    ).rejects.toThrow();
  const id = await user.mutation(api.ledger.post, { operation });
  expect((await balances()).map((r) => r.balance)).toEqual(
    expect.arrayContaining([-10200n, 9300n]),
  );
  const withoutFee = { ...operation, fee: undefined };
  await expect(
    user.mutation(api.ledger.replace, {
      id,
      expectedVersion: 1,
      operation: withoutFee,
    }),
  ).rejects.toThrow("origin fee");
  await user.mutation(api.ledger.replace, {
    id,
    expectedVersion: 1,
    operation: { ...operation, fee: null },
  });
  expect((await balances()).map((r) => r.balance)).toEqual(
    expect.arrayContaining([-10000n, 9300n]),
  );
});
it.each([sentOn, receivedOn])(
  "keeps both EUR fees in a single-account exchange credited on %s",
  async (creditDate) => {
    const { user, transfer, balances, month } = await example();
    const operation = {
      ...transfer,
      destinationId: transfer.accountId,
      receivedOn: creditDate,
      received,
      fee: { currency: "EUR", amount: 200n },
      destinationFee: 100n,
    };
    const id = await user.mutation(api.ledger.post, { operation });
    const before = await balances();
    expect(before).toContainEqual(
      expect.objectContaining({ currency: "EUR", balance: 9100n }),
    );
    const target = { id, expectedVersion: 1 };
    for (const missing of [{ fee: undefined }, { destinationFee: undefined }]) {
      await expect(
        user.mutation(api.ledger.replace, {
          ...target,
          operation: { ...operation, ...missing },
        }),
      ).rejects.toThrow("fee");
    }
    expect(await balances()).toEqual(before);
    expect((await month("2026-01"))[0].version).toBe(1);
    await user.mutation(api.ledger.replace, { ...target, operation });
    expect(await balances()).toEqual(before);
  },
);

it("never replaces a separate EUR fee with an implied USD withdrawal fee", async () => {
  const { user, transfer, balances, month } = await example();
  const operation = {
    ...transfer,
    kind: "withdrawal" as const,
    received: usd(10000n),
    fee: { currency: "EUR", amount: 200n },
  };
  const id = await user.mutation(api.ledger.post, { operation });
  const before = await balances();
  expect(before).toContainEqual(
    expect.objectContaining({ currency: "EUR", balance: -200n }),
  );
  const target = { id, expectedVersion: 1 };
  const adjusted = { ...operation, received: usd(9900n), fee: undefined };
  await expect(
    user.mutation(api.ledger.replace, {
      ...target,
      operation: adjusted,
    }),
  ).rejects.toThrow("origin fee");
  expect(await balances()).toEqual(before);
  expect((await month("2026-01"))[0].version).toBe(1);
  await user.mutation(api.ledger.replace, {
    ...target,
    operation: { ...adjusted, fee: null },
  });
  await user.mutation(api.ledger.replace, {
    id,
    expectedVersion: 2,
    operation: adjusted,
  });
  expect((await balances()).map((row) => row.balance)).toEqual(
    expect.arrayContaining([-10000n, 9900n, 0n]),
  );
});

it("assigns only a withdrawal's same-currency difference to its bank fee", async () => {
  const { user, transfer, balances, month } = await example();
  const operation = {
    ...transfer,
    kind: "withdrawal" as const,
    fee: undefined,
    money: usd(10200n),
    received: usd(10000n),
  };
  await expect(
    user.mutation(api.ledger.post, {
      operation: { ...operation, money: usd(9900n) },
    }),
  ).rejects.toThrow();
  await expect(
    user.mutation(api.ledger.post, {
      operation: { ...operation, fee: usd(200n) },
    }),
  ).rejects.toThrow();
  await expect(
    user.mutation(api.ledger.post, {
      operation: { ...operation, kind: "transfer" },
    }),
  ).rejects.toThrow();
  await user.mutation(api.ledger.post, { operation });
  expect((await balances()).map((r) => r.balance)).toEqual(
    expect.arrayContaining([-10200n, 10000n]),
  );
  const [withdrawal] = await month("2026-01");
  expect(
    withdrawal.lines.filter((l) => l.role === "fee").map((l) => l.amount),
  ).toEqual([-2, 2]);
});

it("keeps each month's entries with their own header across two pages and two versions", async () => {
  const { user, transfer } = await example();
  const operation = { ...transfer, received: usd(10000n), receivedOn };
  const id = await user.mutation(api.ledger.post, { operation });
  const january = await user.query(api.ledger.month, { month: "2026-01" });
  const combine = async () => {
    const february = await user.query(api.ledger.month, { month: "2026-02" });
    return buildMovements(
      {
        movements: [...january.movements, ...february.movements],
        accounts: [...january.accounts, ...february.accounts],
      },
      storageScale,
    );
  };
  const complete = await combine();
  expect(complete.map((m) => m.leg?.direction)).toEqual(["received", "sent"]);
  expect(fullMovement(complete, complete[0]).lines).toHaveLength(4);
  await user.mutation(api.ledger.replace, {
    id,
    expectedVersion: 1,
    operation: { ...operation, money: usd(12000n), received: usd(12000n) },
  });
  const mixed = await combine();
  expect(
    mixed.map((m) => [
      m.version,
      m.occurredOn,
      m.lines.find((l) => l.kind === "asset" && l.role === "amount")?.amount,
    ]),
  ).toEqual([
    [2, receivedOn, 120],
    [1, sentOn, -100],
  ]);
  expect(fullMovement(mixed, mixed[0])).toEqual(mixed[0]);
});
