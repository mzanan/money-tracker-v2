import { v, type Infer } from "convex/values";
import { userMutation } from "../functions";
import { draft } from "../ledgerSchema";
import { decode } from "../model/amounts";
import { postTransaction, replaceTransaction } from "../model/ledgerWrite";
import type { MutationCtx } from "../_generated/server";
import type { Doc } from "../_generated/dataModel";

async function resolveFixtureKeys(
  ctx: MutationCtx & { user: Doc<"users"> },
  value: Infer<typeof draft>,
) {
  const accounts = await ctx.db
    .query("accounts")
    .withIndex("by_user", (q) => q.eq("userId", ctx.user._id))
    .collect();
  const result = decode(value);
  for (const { account } of result.lines) {
    if (account.kind !== "asset") continue;
    const owner = accounts.find((row) => row.name === account.key);
    if (!owner) throw new Error("Unknown account");
    account.key = owner._id;
  }
  return result;
}
export const post = userMutation({
  args: { draft },
  handler: async (ctx, args) =>
    postTransaction(ctx, await resolveFixtureKeys(ctx, args.draft)),
});
export const replace = userMutation({
  args: { id: v.id("ledgerTransactions"), expectedVersion: v.number(), draft },
  handler: async (ctx, args) =>
    replaceTransaction(ctx, args, await resolveFixtureKeys(ctx, args.draft)),
});
