import { v } from "convex/values";
import { userMutation, userQuery } from "./functions";
import { readPreferences, savePreferences } from "./model/preferences";
import { preferenceFields } from "./preferenceFields";

export const get = userQuery({
  args: {},
  handler: (ctx) => readPreferences(ctx),
});

export const save = userMutation({
  args: { ...preferenceFields, expectedVersion: v.number() },
  handler: savePreferences,
});
