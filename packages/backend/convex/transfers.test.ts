import { expect, it } from "vitest";
import { transferLines } from "@money-tracker/shared/ledger/builders";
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
import { data, postNew, raw } from "./testing/ledger.fixture";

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
    const id = await postNew(user, {
      ...transfer,
      received: money,
      receivedOn,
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
  const request = {
    submissionId: crypto.randomUUID(),
    operation: { ...transfer, receivedOn: null },
  };
  const id = await user.mutation(api.ledger.post, request);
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
  expect(await user.mutation(api.ledger.post, request)).toBe(id);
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

it.each([sentOn, receivedOn])(
  "keeps the send month when the transit entry held its marker before credit on %s",
  async (date) => {
    const { user, transfer, month } = await example();
    const money = { currency: "USD", amount: 100 };
    const lines = transferLines({
      sent: { source: "Wise", money, occurredOn: sentOn },
      received: { source: "Banco", money, occurredOn: null },
      scaleOf: storageScale,
    });
    const id = await user.mutation(raw.post, {
      draft: {
        ...data(lines.reverse(), sentOn),
        transitDestination: transfer.destinationId,
      },
    });
    const [pending] = await month("2026-01");
    const debit = pending.lines.find((line) => line.kind === "asset");
    expect(pendingTransfer(pending)?.id).toBe(id);
    await user.mutation(api.ledger.creditTransfer, {
      id,
      expectedVersion: 1,
      received,
      receivedOn: date,
    });
    const january = await month("2026-01");
    expect(january.map(ledgerTransactionId)).toEqual([id]);
    expect(january[0].lines).toContainEqual(debit);
    expect((await month("2026-02")).map(ledgerTransactionId)).toEqual(
      date === sentOn ? [] : [id],
    );
  },
);

it.each([
  { currency: "EUR", amount: 9300n, date: receivedOn },
  { currency: "USD", amount: 9900n, date: sentOn },
])(
  "credits $currency without reopening the restricted debit or its fee",
  async ({ currency, amount, date }) => {
    const { user, transfer, balances, month } = await example();
    const operation = { ...transfer, receivedOn: null };
    const id = await postNew(user, operation);
    const [pending] = await month("2026-01");
    const sent = pending.lines.filter((line) => line.kind !== "transit");
    await user.mutation(api.ledger.updateAccount, {
      id: transfer.accountId,
      name: "Wise",
      currencies: ["EUR"],
      expectedVersion: 1,
    });
    await expect(postNew(user, operation)).rejects.toThrow(
      "Currency not allowed",
    );
    await expect(
      user.mutation(api.ledger.replace, {
        id,
        expectedVersion: 1,
        operation: { ...operation, money: usd(12000n) },
      }),
    ).rejects.toThrow("Currency not allowed");
    const args = {
      id,
      expectedVersion: 1,
      received: { currency, amount },
      receivedOn: date,
      destinationFee: 100n,
    };
    expect(await user.mutation(api.ledger.creditTransfer, args)).toBe(id);
    const [debited] = await month("2026-01");
    expect(debited.lines).toEqual(expect.arrayContaining(sent));
    expect(debited.version).toBe(2);
    expect(pendingTransfer(debited)).toBeNull();
    const credited = await month(date.slice(0, 7));
    expect(credited.map(ledgerTransactionId)).toEqual([id]);
    expect(await balances()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          accountId: transfer.accountId,
          currency: "USD",
          balance: -10200n,
        }),
        expect.objectContaining({
          accountId: transfer.destinationId,
          currency,
          balance: amount,
        }),
      ]),
    );
  },
);

it("rejects a newly restricted credit without consuming the pending transfer", async () => {
  const { t, user, transfer, balances, month } = await example();
  const id = await postNew(user, { ...transfer, fee: null, receivedOn: null });
  await user.mutation(api.ledger.updateAccount, {
    id: transfer.accountId,
    name: "Wise",
    currencies: ["EUR"],
    expectedVersion: 1,
  });
  const restrict = (currencies: string[], expectedVersion: number) =>
    user.mutation(api.ledger.updateAccount, {
      id: transfer.destinationId,
      name: "Banco",
      currencies,
      expectedVersion,
    });
  await restrict(["USD"], 1);
  const before = await balances();
  const credit = () =>
    user.mutation(api.ledger.creditTransfer, {
      id,
      expectedVersion: 1,
      received,
      receivedOn,
    });
  await expect(credit()).rejects.toThrow("Currency not allowed");
  expect(await balances()).toEqual(before);
  expect(pendingTransfer((await month("2026-01"))[0])?.version).toBe(1);
  expect(await month("2026-02")).toEqual([]);
  expect(
    await t.run(({ db }) => db.query("ledgerRevisions").collect()),
  ).toEqual([]);
  await restrict(["EUR"], 2);
  expect(await credit()).toBe(id);
  expect((await balances()).map((row) => row.balance)).toEqual(
    expect.arrayContaining([-10000n, 9300n]),
  );
  expect(
    await t.run(({ db }) => db.query("ledgerRevisions").collect()),
  ).toHaveLength(1);
});

it("still requires ownership of the original account when crediting a transfer", async () => {
  const { t, user, transfer, aliceId, month } = await example();
  const id = await postNew(user, { ...transfer, receivedOn: null });
  await t.run(({ db }) =>
    db.patch("accounts", transfer.accountId, { userId: aliceId }),
  );
  await expect(
    user.mutation(api.ledger.creditTransfer, {
      id,
      expectedVersion: 1,
      received,
      receivedOn,
    }),
  ).rejects.toThrow("Unknown account");
  expect(pendingTransfer((await month("2026-01"))[0])?.version).toBe(1);
});

it("rejects foreign pending destinations and credits before the send date", async () => {
  const { asAlice, user, transfer, balances } = await example();
  const destinationId = await asAlice.mutation(api.ledger.createAccount, {
    name: "Banco",
    currencies: [],
  });
  await expect(
    postNew(user, { ...transfer, destinationId, receivedOn: null }),
  ).rejects.toThrow();
  await expect(
    postNew(user, { ...transfer, received, receivedOn: "2026-01-30" }),
  ).rejects.toThrow();
  expect(await balances()).toEqual([]);
});

it("credits a net amount once with fees in each month and preserves the initial transaction", async () => {
  const { user, transfer, balances, month } = await example();
  const id = await postNew(user, { ...transfer, receivedOn: null });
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
  const id = await postNew(user, { ...transfer, received });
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
  const id = await postNew(user, operation);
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
  const id = await postNew(user, { ...transfer, receivedOn: null });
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
      postNew(user, { ...operation, destinationFee }),
    ).rejects.toThrow();
  const id = await postNew(user, operation);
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
    const id = await postNew(user, operation);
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

it.each([usd(10000n), received])(
  "rejects a withdrawal back into its source in $currency on create and edit",
  async (money) => {
    const { user, transfer, balances, month } = await example();
    const operation = {
      ...transfer,
      kind: "withdrawal" as const,
      received: money,
      receivedOn,
    };
    const invalid = { ...operation, destinationId: transfer.accountId };
    await expect(postNew(user, invalid)).rejects.toThrow(
      "Invalid cash account",
    );
    expect(await balances()).toEqual([]);
    const id = await postNew(user, operation);
    const before = await balances();
    await expect(
      user.mutation(api.ledger.replace, {
        id,
        expectedVersion: 1,
        operation: invalid,
      }),
    ).rejects.toThrow("Invalid cash account");
    expect(await balances()).toEqual(before);
    expect((await month("2026-02"))[0].version).toBe(1);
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
  const id = await postNew(user, operation);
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
  const after = await balances();
  expect(after).toHaveLength(2);
  expect(after).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        accountId: transfer.accountId,
        currency: "USD",
        balance: -10000n,
      }),
      expect.objectContaining({
        accountId: transfer.destinationId,
        currency: "USD",
        balance: 9900n,
      }),
    ]),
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
    postNew(user, { ...operation, money: usd(9900n) }),
  ).rejects.toThrow();
  await expect(
    postNew(user, { ...operation, fee: usd(200n) }),
  ).rejects.toThrow();
  await expect(
    postNew(user, { ...operation, kind: "transfer" }),
  ).rejects.toThrow();
  await postNew(user, operation);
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
  const id = await postNew(user, operation);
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
