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
import { minor } from "./model/amounts";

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
    return buildMovements(
      {
        transactions: page.movements.map((m) => m.transaction),
        entries: page.movements.flatMap((m) =>
          m.entries.map((e) => ({ ...e, amount: minor(e.amount) })),
        ),
        externalIds: page.movements.flatMap((m) => m.externalRefs),
        accounts: page.accounts,
      },
      storageScale,
    );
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
