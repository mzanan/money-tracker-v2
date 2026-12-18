import { v } from "convex/values";
import { internalUserQuery, userMutation, userQuery } from "../functions";
import { requireOwned } from "../model/ownership";

export const listUnfiltered = userQuery({
  args: {},
  handler: async (ctx) => ctx.db.query("probe").collect(),
});

export const listUsersUnfiltered = userQuery({
  args: {},
  handler: async (ctx) => ctx.db.query("users").collect(),
});

export const listUnfilteredInternal = internalUserQuery({
  args: {},
  handler: async (ctx) => ctx.db.query("probe").collect(),
});

export const getUnchecked = userQuery({
  args: { probeId: v.id("probe") },
  handler: async (ctx, { probeId }) => ctx.db.get("probe", probeId),
});

export const insertFor = userMutation({
  args: { userId: v.id("users"), label: v.string() },
  handler: async (ctx, { userId, label }) =>
    ctx.db.insert("probe", { userId, label }),
});

export const patchUnchecked = userMutation({
  args: { probeId: v.id("probe"), label: v.string() },
  handler: async (ctx, { probeId, label }) =>
    ctx.db.patch("probe", probeId, { label }),
});

export const deleteUnchecked = userMutation({
  args: { probeId: v.id("probe") },
  handler: async (ctx, { probeId }) => ctx.db.delete("probe", probeId),
});

export const requireProbe = userQuery({
  args: { probeId: v.id("probe") },
  handler: async (ctx, { probeId }) => requireOwned(ctx, "probe", probeId),
});

export const reassign = userMutation({
  args: { probeId: v.id("probe"), userId: v.id("users") },
  handler: async (ctx, { probeId, userId }) =>
    ctx.db.patch("probe", probeId, { userId }),
});

export const replaceFor = userMutation({
  args: { probeId: v.id("probe"), userId: v.id("users") },
  handler: async (ctx, { probeId, userId }) =>
    ctx.db.replace("probe", probeId, { userId, label: "planted" }),
});

export const patchOwnLabel = userMutation({
  args: { probeId: v.id("probe"), label: v.string() },
  handler: async (ctx, { probeId, label }) => ctx.db.patch(probeId, { label }),
});

export const retoken = userMutation({
  args: { tokenIdentifier: v.string() },
  handler: async (ctx, { tokenIdentifier }) =>
    ctx.db.patch("users", ctx.user._id, { tokenIdentifier }),
});

export const readScheduled = userQuery({
  args: {},
  handler: async (ctx) => ctx.db.system.query("_scheduled_functions").collect(),
});

export const readScheduledInMutation = userMutation({
  args: {},
  handler: async (ctx) => ctx.db.system.query("_scheduled_functions").collect(),
});

export const exposedKeys = userQuery({
  args: {},
  handler: async (ctx) => Object.keys(ctx.db).sort(),
});
