import {
  customAction,
  customCtx,
  customMutation,
  customQuery,
} from "convex-helpers/server/customFunctions";
import {
  wrapDatabaseReader,
  wrapDatabaseWriter,
} from "convex-helpers/server/rowLevelSecurity";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  action as rawAction,
  internalAction as rawInternalAction,
  internalMutation as rawInternalMutation,
  internalQuery as rawInternalQuery,
  mutation as rawMutation,
  query as rawQuery,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { rowRules, rowRulesConfig } from "./model/rowRules";
import {
  getCurrentUser,
  requireUserById,
  upsertCurrentUser,
} from "./model/users";

function readerFor(ctx: QueryCtx, user: Doc<"users">) {
  return {
    user,
    db: wrapDatabaseReader(ctx, ctx.db, rowRules(user), rowRulesConfig),
  };
}

function writerFor(ctx: MutationCtx, user: Doc<"users">) {
  return {
    user,
    db: wrapDatabaseWriter(ctx, ctx.db, rowRules(user), rowRulesConfig),
  };
}

const userIdArgs = { userId: v.id("users") };

export const userQuery = customQuery(
  rawQuery,
  customCtx(async (ctx) => readerFor(ctx, await getCurrentUser(ctx))),
);

export const userMutation = customMutation(
  rawMutation,
  customCtx(async (ctx) => writerFor(ctx, await getCurrentUser(ctx))),
);

export const signInMutation = customMutation(
  rawMutation,
  customCtx(async (ctx) => writerFor(ctx, await upsertCurrentUser(ctx))),
);

export const viewerQuery = customQuery(
  rawInternalQuery,
  customCtx(async (ctx) => readerFor(ctx, await getCurrentUser(ctx))),
);

export const userAction = customAction(
  rawAction,
  customCtx(async (ctx) => {
    const userId: Id<"users"> = await ctx.runQuery(internal.users.viewerId, {});
    return { userId };
  }),
);

export const internalUserQuery = customQuery(rawInternalQuery, {
  args: userIdArgs,
  input: async (ctx, { userId }) => ({
    ctx: readerFor(ctx, await requireUserById(ctx, userId)),
    args: {},
  }),
});

export const internalUserMutation = customMutation(rawInternalMutation, {
  args: userIdArgs,
  input: async (ctx, { userId }) => ({
    ctx: writerFor(ctx, await requireUserById(ctx, userId)),
    args: {},
  }),
});

export const systemQuery = rawInternalQuery;

export const systemMutation = rawInternalMutation;

export const systemAction = rawInternalAction;
