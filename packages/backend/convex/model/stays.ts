import { normalizeCity, sameCity, type City } from "@money-tracker/shared";
import { validDay } from "@money-tracker/shared/ledger/posting";
import { ConvexError } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import type { QueryCtx, MutationCtx } from "../_generated/server";
import { nextVersion } from "./versions";

type Reader = QueryCtx & { user: Doc<"users"> };
type Writer = MutationCtx & { user: Doc<"users"> };

function latest(ctx: Reader) {
  return ctx.db
    .query("stays")
    .withIndex("by_user_start", (q) => q.eq("userId", ctx.user._id))
    .order("desc")
    .first();
}

function place(row: Doc<"stays">) {
  const { city, countryCode, startDay, travelDay } = row;
  return { city, countryCode, startDay, travelDay };
}

export async function currentStay(ctx: Reader) {
  const row = await latest(ctx);
  return row
    ? { ...place(row), version: row.version, lastSeenDay: row.lastSeenDay }
    : null;
}

export async function confirmStay(
  ctx: Writer,
  input: City & { day: string; expectedVersion: number },
) {
  const { day, expectedVersion } = input;
  const latestLocalDay = new Date(Date.now() + 14 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
  if (!validDay(day) || day > latestLocalDay) throw new Error("Invalid date");
  const city = normalizeCity(input);
  const last = await latest(ctx);
  if (last && day < last.lastSeenDay)
    throw new ConvexError({ code: "OUTDATED_LOCATION" });
  if (last && day === last.lastSeenDay && sameCity(last, city))
    return last.version;
  const version = nextVersion(last ?? { version: 0 }, expectedVersion);
  if (last && sameCity(last, city)) {
    await ctx.db.patch("stays", last._id, { lastSeenDay: day, version });
  } else if (last && last.startDay === day) {
    await ctx.db.patch("stays", last._id, {
      ...city,
      travelDay: true,
      version,
    });
  } else {
    await ctx.db.insert("stays", {
      userId: ctx.user._id,
      ...city,
      startDay: day,
      lastSeenDay: day,
      travelDay: last?.lastSeenDay === day,
      version,
    });
  }
  return version;
}

export async function monthStays(ctx: Reader, month: string) {
  const start = month + "-01";
  if (!validDay(start)) throw new Error("Invalid month");
  const [prior, rows] = await Promise.all([
    ctx.db
      .query("stays")
      .withIndex("by_user_start", (q) =>
        q.eq("userId", ctx.user._id).lt("startDay", start),
      )
      .order("desc")
      .first(),
    ctx.db
      .query("stays")
      .withIndex("by_user_start", (q) =>
        q
          .eq("userId", ctx.user._id)
          .gte("startDay", start)
          .lte("startDay", month + "-31"),
      )
      .take(31),
  ]);
  return (prior ? [prior, ...rows] : rows).map(place);
}
