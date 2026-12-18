import { ConvexError } from "convex/values";
import type { Doc, Id, TableNames } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";

export type OwnedTable = {
  [T in TableNames]: Doc<T> extends { userId: Id<"users"> } ? T : never;
}[TableNames];

type OwnerCtx = QueryCtx & { user: Doc<"users"> };

export async function getOwned<T extends OwnedTable>(
  ctx: OwnerCtx,
  table: T,
  id: Id<T>,
): Promise<Doc<T> | null> {
  const doc = (await ctx.db.get(table, id)) as
    (Doc<T> & { userId: Id<"users"> }) | null;
  return doc && doc.userId === ctx.user._id ? doc : null;
}

export async function requireOwned<T extends OwnedTable>(
  ctx: OwnerCtx,
  table: T,
  id: Id<T>,
): Promise<Doc<T>> {
  const doc = await getOwned(ctx, table, id);
  if (!doc) throw new ConvexError("Not found");
  return doc;
}
