import { ledgerTables } from "./ledgerSchema";
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export default defineSchema({
  ...ledgerTables,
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
