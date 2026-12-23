import { expect, it } from "vitest";
import { api } from "./_generated/api";
import { setup } from "./testing/harness.fixture";

const settings = {
  currencies: ["VND", "USD"],
  baseCurrency: "VND",
  timezone: "Asia/Ho_Chi_Minh",
  defaultAccountId: null,
};

it("keeps one record and rejects concurrent and stale saves", async () => {
  const { asBob, t } = await setup();
  const save = () =>
    asBob.mutation(api.preferences.save, { ...settings, expectedVersion: 0 });
  const results = await Promise.allSettled([save(), save()]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(
    await t.run((ctx) => ctx.db.query("preferences").collect()),
  ).toHaveLength(1);
  expect(await asBob.query(api.preferences.get, {})).toEqual({
    ...settings,
    version: 1,
  });
  await expect(save()).rejects.toThrow("STALE_VERSION");
  await asBob.mutation(api.preferences.save, {
    ...settings,
    expectedVersion: 1,
    timezone: null,
  });
  expect(await asBob.query(api.preferences.get, {})).toEqual({
    ...settings,
    timezone: null,
    version: 2,
  });
});

it("clears only the archived default and prevents an old tab from restoring it", async () => {
  const { asBob } = await setup();
  const create = (name: string) =>
    asBob.mutation(api.ledger.createAccount, { name, currencies: [] });
  const id = await create("Wise");
  const other = await create("Cash");
  const read = () => asBob.query(api.preferences.get, {});
  const save = (expectedVersion: number) =>
    asBob.mutation(api.preferences.save, {
      ...settings,
      expectedVersion,
      defaultAccountId: id,
    });
  await save(0);
  await asBob.mutation(api.ledger.setAccountArchived, {
    id: other,
    expectedVersion: 1,
    archived: true,
  });
  await asBob.mutation(api.ledger.updateAccount, {
    id,
    expectedVersion: 1,
    name: "Travel",
    currencies: [],
  });
  expect(await read()).toEqual({
    ...settings,
    defaultAccountId: id,
    version: 1,
  });
  await asBob.mutation(api.ledger.setAccountArchived, {
    id,
    expectedVersion: 2,
    archived: true,
  });
  await expect(save(1)).rejects.toThrow("STALE_VERSION");
  await expect(save(2)).rejects.toThrow("Account archived");
  await asBob.mutation(api.ledger.setAccountArchived, {
    id,
    expectedVersion: 3,
    archived: false,
  });
  expect(await read()).toEqual({ ...settings, version: 2 });
});

it.each([
  { currencies: [] },
  { currencies: ["VND", "VND"] },
  { currencies: ["VND", "BAD"] },
  { baseCurrency: "EUR" },
  { timezone: "Mars/Red" },
  { timezone: "+07:00" },
])("rejects invalid preferences %j", async (invalid) => {
  const { asBob } = await setup();
  await expect(
    asBob.mutation(api.preferences.save, {
      ...settings,
      expectedVersion: 0,
      ...invalid,
    }),
  ).rejects.toThrow();
  expect((await asBob.query(api.preferences.get, {})).version).toBe(0);
});
