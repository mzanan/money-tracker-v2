import { v } from "convex/values";
import { userQuery, userMutation } from "./functions";
import { confirmStay, currentStay, monthStays } from "./model/stays";

export const current = userQuery({
  args: {},
  handler: (ctx) => currentStay(ctx),
});
export const confirm = userMutation({
  args: {
    day: v.string(),
    city: v.string(),
    countryCode: v.string(),
    expectedVersion: v.number(),
  },
  handler: confirmStay,
});
export const month = userQuery({
  args: { month: v.string() },
  handler: (ctx, { month }) => monthStays(ctx, month),
});
