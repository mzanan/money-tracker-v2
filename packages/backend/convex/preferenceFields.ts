import { v } from "convex/values";

export const preferenceFields = {
  baseCurrency: v.string(),
  currencies: v.array(v.string()),
  timezone: v.union(v.string(), v.null()),
  defaultAccountId: v.union(v.id("accounts"), v.null()),
};
