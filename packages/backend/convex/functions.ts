import {
  customAction,
  customCtx,
  customMutation,
  customQuery,
} from "convex-helpers/server/customFunctions";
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
import { scopedReader, scopedWriter } from "./model/scopedDb";
import {
  getCurrentUser,
  requireUserById,
  upsertCurrentUser,
} from "./model/users";

function readerFor(ctx: QueryCtx, user: Doc<"users">) {
  return {
    user,
    db: scopedReader(ctx, ctx.db, user),
  };
}

function writerFor(ctx: MutationCtx, user: Doc<"users">) {
  return {
    user,
    db: scopedWriter(ctx, ctx.db, user),
  };
}

const userIdArgs = { userId: v.id("users") };

const trustedFunctions = new WeakSet<object>();

function tracked<Builder>(builder: Builder): Builder {
  return ((definition: unknown) => {
    const registered = (builder as (definition: unknown) => object)(definition);
    trustedFunctions.add(registered);
    return registered;
  }) as Builder;
}

export function isTrustedFunction(value: unknown): boolean {
  return (
    (typeof value === "function" || typeof value === "object") &&
    value !== null &&
    trustedFunctions.has(value)
  );
}

export const userQuery = tracked(
  customQuery(
    rawQuery,
    customCtx(async (ctx) => readerFor(ctx, await getCurrentUser(ctx))),
  ),
);

export const userMutation = tracked(
  customMutation(
    rawMutation,
    customCtx(async (ctx) => writerFor(ctx, await getCurrentUser(ctx))),
  ),
);

export const signInMutation = tracked(
  customMutation(
    rawMutation,
    customCtx(async (ctx) => writerFor(ctx, await upsertCurrentUser(ctx))),
  ),
);

export const viewerQuery = tracked(
  customQuery(
    rawInternalQuery,
    customCtx(async (ctx) => readerFor(ctx, await getCurrentUser(ctx))),
  ),
);

export const userAction = tracked(
  customAction(
    rawAction,
    customCtx(async (ctx) => {
      const userId: Id<"users"> = await ctx.runQuery(
        internal.users.viewerId,
        {},
      );
      return { userId };
    }),
  ),
);

export const internalUserQuery = tracked(
  customQuery(rawInternalQuery, {
    args: userIdArgs,
    input: async (ctx, { userId }) => ({
      ctx: readerFor(ctx, await requireUserById(ctx, userId)),
      args: {},
    }),
  }),
);

export const internalUserMutation = tracked(
  customMutation(rawInternalMutation, {
    args: userIdArgs,
    input: async (ctx, { userId }) => ({
      ctx: writerFor(ctx, await requireUserById(ctx, userId)),
      args: {},
    }),
  }),
);

export const systemQuery = tracked(rawInternalQuery);

export const systemMutation = tracked(rawInternalMutation);

export const systemAction = tracked(rawInternalAction);
