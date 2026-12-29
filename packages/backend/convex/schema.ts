import { reminderTables } from "./reminderSchema";
import { preferenceFields } from "./preferenceFields";
import { ledgerTables, money } from "./ledgerSchema";
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export default defineSchema({
  ...ledgerTables,
  ...reminderTables,
  savingsGoals: defineTable({
    userId: v.id("users"),
    submissionId: v.string(),
    version: v.number(),
    name: v.string(),
    icon: v.string(),
    target: money,
    dueOn: v.union(v.string(), v.null()),
    allocations: v.array(v.object({ accountId: v.id("accounts"), money })),
  }).index("by_user_submission", ["userId", "submissionId"]),
  fxQuotes: defineTable({
    base: v.string(),
    quote: v.string(),
    day: v.string(),
    baseMinor: v.int64(),
    quoteMinor: v.int64(),
  }).index("by_pair_day", ["base", "quote", "day"]),
  stays: defineTable({
    userId: v.id("users"),
    city: v.string(),
    countryCode: v.string(),
    startDay: v.string(),
    lastSeenDay: v.string(),
    travelDay: v.boolean(),
    version: v.number(),
  }).index("by_user_start", ["userId", "startDay"]),
  preferences: defineTable({
    userId: v.id("users"),
    version: v.number(),
    ...preferenceFields,
  }).index("by_user", ["userId"]),
  users: defineTable({
    tokenIdentifier: v.string(),
    clerkId: v.string(),
    email: v.string(),
    name: v.string(),
    createdAt: v.number(),
    legacyUserId: v.optional(v.string()),
  })
    .index("by_token", ["tokenIdentifier"])
    .index("by_clerk_id", ["clerkId"])
    .index("by_email", ["email"]),

  probe: defineTable({
    userId: v.id("users"),
    label: v.string(),
  }).index("by_user", ["userId"]),
});
