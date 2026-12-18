import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

async function requireIdentity(ctx: QueryCtx) {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) throw new ConvexError("Sign in required");
  return identity;
}

async function findUserByToken(ctx: QueryCtx, tokenIdentifier: string) {
  return await ctx.db
    .query("users")
    .withIndex("by_token", (q) => q.eq("tokenIdentifier", tokenIdentifier))
    .unique();
}

export async function getCurrentUser(ctx: QueryCtx): Promise<Doc<"users">> {
  const identity = await requireIdentity(ctx);
  const user = await findUserByToken(ctx, identity.tokenIdentifier);
  if (!user) throw new ConvexError("Account not set up yet");
  return user;
}

export async function requireUserById(
  ctx: QueryCtx,
  userId: Id<"users">,
): Promise<Doc<"users">> {
  const user = await ctx.db.get("users", userId);
  if (!user) throw new ConvexError("Account not set up yet");
  return user;
}

export async function upsertCurrentUser(
  ctx: MutationCtx,
): Promise<Doc<"users">> {
  const identity = await requireIdentity(ctx);
  const email = identity.email;
  if (!email) throw new ConvexError("Sign-in token has no email");
  const name = identity.name ?? email;
  const existing = await findUserByToken(ctx, identity.tokenIdentifier);
  if (!existing) {
    const userId = await ctx.db.insert("users", {
      tokenIdentifier: identity.tokenIdentifier,
      clerkId: identity.subject,
      email,
      name,
      createdAt: Date.now(),
    });
    const created = await ctx.db.get("users", userId);
    if (!created) throw new ConvexError("User insert failed");
    return created;
  }
  if (existing.email === email && existing.name === name) return existing;
  await ctx.db.patch("users", existing._id, { email, name });
  return { ...existing, email, name };
}

export function toOwnUser(user: Doc<"users">) {
  return {
    _id: user._id,
    email: user.email,
    name: user.name,
    createdAt: user.createdAt,
  };
}
