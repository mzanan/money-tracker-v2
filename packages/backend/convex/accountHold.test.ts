import { expect, it } from "vitest";
import { api } from "./_generated/api";
import { setup } from "./testing/harness.fixture";
import { postNew, day } from "./testing/ledger.fixture";
import {
  heldAccountIds,
  ALL_SOURCES,
} from "@money-tracker/shared/ledger/sources";
import { heldBalance, scopeBalance } from "@money-tracker/shared/ledger/scope";
import { buildMovements } from "@money-tracker/shared/ledger/movements";
import { storageScale } from "@money-tracker/shared/ledger/currencies";

const fields = { name: "Apartment", currencies: ["USD"] };
const hold = { purpose: "deposit" as const, expectedOn: "2028-02-29" };
const usd = (amount: bigint) => ({ currency: "USD", amount });
it("separates a refundable deposit, partial return and withheld expense without changing the original balance", async () => {
  const { asBob: user, asAlice } = await setup();
  const cash = await user.mutation(api.ledger.createAccount, {
    ...fields,
    name: "Cash",
  });
  const deposit = await user.mutation(api.ledger.createAccount, {
    ...fields,
    hold,
  });
  const transfer = (
    accountId: typeof cash,
    destinationId: typeof cash,
    amount: bigint,
  ) =>
    postNew(user, {
      kind: "transfer",
      accountId,
      destinationId,
      occurredOn: day,
      money: usd(amount),
      received: usd(amount),
    });
  const balances = async () => {
    const page = await user.query(api.ledger.month, { month: day.slice(0, 7) });
    const movements = buildMovements(page, storageScale);
    const held = heldAccountIds(
      await user.query(api.ledger.accounts, { includeArchived: true }),
    );
    const args = [movements, ALL_SOURCES, "USD", {}, day, held] as const;
    return [scopeBalance(...args), heldBalance(...args)];
  };
  await postNew(user, {
    kind: "opening",
    accountId: cash,
    occurredOn: day,
    money: usd(100000n),
  });
  await transfer(cash, deposit, 30000n);
  expect(await balances()).toEqual([700, 300]);
  await transfer(deposit, cash, 25000n);
  expect(await balances()).toEqual([950, 50]);
  await postNew(user, {
    kind: "expense",
    accountId: deposit,
    occurredOn: day,
    money: usd(5000n),
  });
  expect(await balances()).toEqual([950, 0]);
  expect(await asAlice.query(api.ledger.accounts, {})).toEqual([]);
});
it("preserves purpose on rename and archive, validates dates, and supports explicit clearing", async () => {
  const { asBob: user, asAlice } = await setup();
  const id = await user.mutation(api.ledger.createAccount, { ...fields, hold });
  const read = async () =>
    (await user.query(api.ledger.accounts, { includeArchived: true }))[0];
  const edit = { id, ...fields, expectedVersion: 1 };
  await expect(
    asAlice.mutation(api.ledger.updateAccount, { ...edit, hold: null }),
  ).rejects.toThrow();
  await expect(
    user.mutation(api.ledger.updateAccount, {
      ...edit,
      hold: { ...hold, expectedOn: "2027-02-29" },
    }),
  ).rejects.toThrow("Invalid return date");
  await user.mutation(api.ledger.updateAccount, { ...edit, name: "Home" });
  await user.mutation(api.ledger.setAccountArchived, {
    id,
    expectedVersion: 2,
    archived: true,
  });
  expect(await read()).toMatchObject({ name: "Home", archived: true, hold });
  await expect(
    user.mutation(api.ledger.updateAccount, { ...edit, hold: null }),
  ).rejects.toThrow("STALE_VERSION");
  const loan = { purpose: "loan" as const, expectedOn: null };
  await user.mutation(api.ledger.updateAccount, {
    ...edit,
    expectedVersion: 3,
    hold: loan,
  });
  expect((await read()).hold).toEqual(loan);
  await user.mutation(api.ledger.updateAccount, {
    ...edit,
    expectedVersion: 4,
    hold: null,
  });
  expect((await read()).hold).toBeNull();
});
