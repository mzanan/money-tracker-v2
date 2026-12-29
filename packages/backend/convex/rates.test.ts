import { afterEach, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { setup } from "./testing/harness.fixture";
import { day, postNew } from "./testing/ledger.fixture";

const tomorrow = "2026-01-13";
const fiatUrl = "https://open.er-api.com/v6/latest/USD";
const spotUrl = "https://api.bybit.com/v5/market/tickers?category=spot";
const fiat = (date: string, rates: Record<string, number>) => ({
  result: "success",
  base_code: "USD",
  time_last_update_unix: Date.parse(date) / 1000,
  rates,
});
const spot = (date: string, lastPrice: string) => ({
  time: Date.parse(date),
  retCode: 0,
  result: { list: [{ symbol: "USDCUSDT", lastPrice }] },
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function fixture(target = "USD") {
  const { t, asAlice: user } = await setup();
  const accountId = await user.mutation(api.ledger.createAccount, {
    name: "Wise",
    currencies: [],
  });
  const goalId = await user.mutation(api.goals.create, {
    name: "Trip",
    icon: "plane",
    target: { amount: 10000n, currency: target },
    submissionId: "trip",
  });
  let expectedVersion = 1;
  const reserve = async (amount: bigint, currency: string, opening = true) => {
    const money = { amount, currency };
    if (opening)
      await postNew(user, {
        kind: "opening",
        occurredOn: day,
        accountId,
        money,
      });
    expectedVersion = await user.mutation(api.goals.setAllocation, {
      goalId,
      accountId,
      money,
      expectedVersion,
    });
  };
  const goal = async (today: string) =>
    (await user.query(api.goals.list, { today })).goals[0];
  const refresh = async (fiatResponse: unknown, spotResponse: unknown) => {
    const fetch = vi.fn(async (url: string) => {
      const result = url === fiatUrl ? fiatResponse : spotResponse;
      if (result instanceof Error) throw result;
      if (result === null) return new Response(null, { status: 503 });
      return Response.json(result);
    });
    vi.stubGlobal("fetch", fetch);
    await t.action(internal.model.rates.refresh, {});
    expect(fetch.mock.calls.map(([url]) => url).sort()).toEqual(
      [fiatUrl, spotUrl].sort(),
    );
  };
  const quotes = () => t.run(({ db }) => db.query("fxQuotes").collect());
  return { reserve, goal, refresh, quotes };
}

it("keeps the dated estimate on failures, values the latest allocation and recovers on a new quote", async () => {
  vi.setSystemTime(new Date(day + "T01:00:00Z"));
  const { reserve, goal, refresh, quotes } = await fixture();
  await reserve(5000n, "USD");
  await reserve(4000n, "EUR");
  await refresh(fiat(day, { EUR: 0.8 }), spot(day, "1.001"));
  await refresh(fiat(day, { EUR: 0.8 }), spot(day, "1.001"));
  expect(await quotes()).toHaveLength(3);
  expect(await goal(day)).toMatchObject({
    status: "estimated",
    total: 10000n,
    reached: true,
  });
  vi.setSystemTime(new Date(tomorrow + "T01:00:00Z"));
  await refresh(new Error("timeout"), null);
  expect(await goal(tomorrow)).toMatchObject({
    status: "stale",
    total: 10000n,
    hasContributions: true,
    quoteDates: [{ from: "EUR", to: "USD", day }],
  });
  await refresh(fiat(day, { EUR: 0.8 }), null);
  expect((await goal(tomorrow)).status).toBe("stale");
  await reserve(2000n, "EUR", false);
  expect(await goal(tomorrow)).toMatchObject({
    status: "stale",
    total: 7500n,
    reached: false,
  });
  await refresh(fiat(tomorrow, { EUR: 1 }), null);
  expect(await goal(tomorrow)).toMatchObject({
    status: "estimated",
    total: 7000n,
    reached: false,
    quoteDates: [{ day: tomorrow }],
  });
});

it("uses the V1 USDC reference and Bybit ticker across currencies without rounding intermediate USD", async () => {
  vi.setSystemTime(new Date(tomorrow + "T01:00:00Z"));
  const { reserve, goal, refresh } = await fixture("VND");
  await reserve(1001000n, "USDT");
  await reserve(1000000n, "USDC");
  await refresh(
    fiat(day, { VND: 25000, USDT: 10, USDC: 20 }),
    spot(day, "1.001"),
  );
  expect(await goal(day)).toMatchObject({ status: "estimated", total: 50000n });
  await refresh(fiat(tomorrow, { VND: 26000 }), new Error("offline"));
  const row = await goal(tomorrow);
  expect(row).toMatchObject({ status: "stale", total: 52000n });
  expect(row.quoteDates).toContainEqual({ from: "USDT", to: "USD", day });
  expect(row.quoteDates).toContainEqual({
    from: "USD",
    to: "VND",
    day: tomorrow,
  });
  await refresh(null, spot(tomorrow, "1"));
  expect(await goal(tomorrow)).toMatchObject({
    status: "estimated",
    total: 52026n,
  });
});

it("keeps native contributions without a total before the first usable price and rejects invalid feeds", async () => {
  vi.setSystemTime(new Date(day + "T01:00:00Z"));
  const { reserve, goal, refresh, quotes } = await fixture();
  await reserve(4000n, "EUR");
  await refresh(null, null);
  await refresh(fiat(tomorrow, { EUR: 0.8 }), spot(tomorrow, "1"));
  await refresh(fiat(day, { EUR: 0, ARS: -1, FAKE: 123 }), spot(day, "0"));
  const ambiguous = spot(day, "1");
  ambiguous.result.list.push({ symbol: "USDCUSDT", lastPrice: "1.01" });
  await refresh(null, ambiguous);
  await refresh(
    { ...fiat(day, { EUR: 0.8 }), base_code: "ARS" },
    { ...spot(day, "1"), retCode: 1 },
  );
  expect(await goal(day)).toMatchObject({
    hasContributions: true,
    status: "missingRate",
    total: null,
    reached: null,
    quoteDates: [],
    byCurrency: [{ amount: 4000n, currency: "EUR" }],
  });
  expect(await quotes()).toMatchObject([{ base: "USD", quote: "USDC" }]);
});

it("combines two USD quotes before rounding and never assigns an older day to a future price", async () => {
  vi.setSystemTime(new Date(tomorrow + "T01:00:00Z"));
  const { reserve, goal, refresh } = await fixture("VND");
  await reserve(1n, "EUR");
  await refresh(fiat(day, { EUR: 0.8, VND: 25000 }), null);
  expect(await goal(day)).toMatchObject({ status: "estimated", total: 313n });
  await refresh(fiat(tomorrow, { EUR: 1, VND: 26000 }), null);
  expect((await goal(day)).total).toBe(313n);
  expect((await goal(tomorrow)).total).toBe(260n);
});

it("isolates a malformed fiat timestamp from a valid spot price", async () => {
  vi.setSystemTime(new Date(day + "T01:00:00Z"));
  const { reserve, goal, refresh, quotes } = await fixture();
  await reserve(1001000n, "USDT");
  await refresh(
    { ...fiat(day, { EUR: 0.8 }), time_last_update_unix: Date.parse(day) },
    spot(day, "1.001"),
  );
  expect((await goal(day)).total).toBe(100n);
  expect((await quotes()).some((row) => row.base === "EUR")).toBe(false);
});

it("returns shared quote dates once across all contributions", async () => {
  vi.setSystemTime(new Date(day + "T01:00:00Z"));
  const { reserve, goal, refresh } = await fixture("VND");
  await reserve(2000n, "EUR");
  await reserve(1000n, "USD");
  await refresh(fiat(day, { EUR: 0.8, VND: 25000 }), null);
  const row = await goal(day);
  expect(row.total).toBe(875000n);
  expect(row.quoteDates).toHaveLength(2);
});
