import { v } from "convex/values";
import {
  CURRENCIES,
  storageScale,
} from "@money-tracker/shared/ledger/currencies";
import { validDay } from "@money-tracker/shared/ledger/posting";
import { internal } from "../_generated/api";
import { systemAction, systemMutation } from "../functions";

const fiatUrl = "https://open.er-api.com/v6/latest/USD";
const spotUrl = "https://api.bybit.com/v5/market/tickers?category=spot";

async function fetchPrices(url: string) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (response.ok) return await response.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
  return null;
}

function usdPair(currency: string, price: number) {
  if (!Number.isFinite(price) || price <= 0) return null;
  const decimal = String(price);
  if (!/^\d+(\.\d+)?$/.test(decimal)) return null;
  const digits = decimal.split(".")[1]?.length ?? 0;
  const usd = BigInt(10) ** BigInt(storageScale("USD") + digits);
  const units =
    BigInt(decimal.replace(".", "")) *
    BigInt(10) ** BigInt(storageScale(currency));
  if (BigInt.asIntN(64, usd) !== usd || BigInt.asIntN(64, units) !== units)
    return null;
  return currency < "USD"
    ? { base: currency, quote: "USD", baseMinor: units, quoteMinor: usd }
    : { base: "USD", quote: currency, baseMinor: usd, quoteMinor: units };
}

export const save = systemMutation({
  args: { day: v.string(), prices: v.record(v.string(), v.number()) },
  handler: async ({ db }, { day, prices }) => {
    if (!validDay(day) || day > new Date().toISOString().slice(0, 10))
      throw new Error("Invalid rate date");
    for (const [currency, price] of Object.entries(prices)) {
      if (currency === "USD") continue;
      const pair = usdPair(currency, price);
      if (!pair) continue;
      const [prior, duplicate] = await db
        .query("fxQuotes")
        .withIndex("by_pair_day", (q) =>
          q.eq("base", pair.base).eq("quote", pair.quote).eq("day", day),
        )
        .take(2);
      if (duplicate) continue;
      if (!prior) await db.insert("fxQuotes", { ...pair, day });
      else if (
        prior.baseMinor !== pair.baseMinor ||
        prior.quoteMinor !== pair.quoteMinor
      )
        await db.patch("fxQuotes", prior._id, pair);
    }
  },
});

function quoteDay(
  timestamp: unknown,
  today: string,
  unit: "seconds" | "milliseconds",
) {
  if (typeof timestamp !== "number" || timestamp <= 0) return null;
  const time = new Date(unit === "seconds" ? timestamp * 1000 : timestamp);
  if (!Number.isFinite(time.getTime())) return null;
  const day = time.toISOString().slice(0, 10);
  return validDay(day) && day <= today ? day : null;
}

function fiatPrices(
  fiat: {
    result?: string;
    base_code?: string;
    time_last_update_unix?: number;
    rates?: Record<string, number>;
  } | null,
  today: string,
) {
  const day = quoteDay(fiat?.time_last_update_unix, today, "seconds");
  if (!day || fiat?.result !== "success" || fiat.base_code !== "USD")
    return null;
  const prices: Record<string, number> = {};
  for (const { code, crypto } of CURRENCIES) {
    const price = fiat.rates?.[code];
    if (
      !crypto &&
      typeof price === "number" &&
      price > 0 &&
      Number.isFinite(price)
    )
      prices[code] = price;
  }
  return { day, prices };
}

function spotPrices(
  spot: {
    time?: number;
    retCode?: number;
    result?: { list?: { symbol: string; lastPrice: string }[] };
  } | null,
  today: string,
) {
  const prices: Record<string, number> = { USDC: 1 };
  const day = quoteDay(spot?.time, today, "milliseconds");
  if (day && spot?.retCode === 0 && Array.isArray(spot.result?.list)) {
    const [ticker, duplicate] = spot.result.list.filter(
      (row) => row?.symbol === "USDCUSDT",
    );
    const value = ticker?.lastPrice;
    if (
      !duplicate &&
      typeof value === "string" &&
      /^\d+(\.\d+)?$/.test(value)
    ) {
      const price = Number(value);
      if (Number.isFinite(price) && price > 0) prices.USDT = price;
    }
  }
  return { day: day ?? today, prices };
}

export const refresh = systemAction({
  args: {},
  handler: async (ctx): Promise<void> => {
    const today = new Date().toISOString().slice(0, 10);
    const save = internal.model.rates.save;
    await Promise.all([
      fetchPrices(fiatUrl).then((data) => {
        const snapshot = fiatPrices(data, today);
        if (snapshot) return ctx.runMutation(save, snapshot);
      }),
      fetchPrices(spotUrl).then((data) =>
        ctx.runMutation(save, spotPrices(data, today)),
      ),
    ]);
  },
});
