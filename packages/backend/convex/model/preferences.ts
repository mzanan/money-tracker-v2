import { defaultPreferences, validatePreferences } from "@money-tracker/shared";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { requireOwned } from "./ownership";
import { nextVersion } from "./versions";

type Reader = QueryCtx & { user: Doc<"users"> };
type Writer = MutationCtx & { user: Doc<"users"> };
type Values = Omit<
  Doc<"preferences">,
  "_id" | "_creationTime" | "userId" | "version"
>;

function find(ctx: Reader) {
  return ctx.db
    .query("preferences")
    .withIndex("by_user", (q) => q.eq("userId", ctx.user._id))
    .unique();
}

export async function readPreferences(ctx: Reader) {
  const row = await find(ctx);
  if (!row) return { ...defaultPreferences, version: 0 };
  const { baseCurrency, currencies, timezone, defaultAccountId, version } = row;
  return { baseCurrency, currencies, timezone, defaultAccountId, version };
}

export async function savePreferences(
  ctx: Writer,
  input: Values & { expectedVersion: number },
) {
  const { expectedVersion, ...values } = input;
  const row = await find(ctx);
  const version = nextVersion(row ?? { version: 0 }, expectedVersion);
  validatePreferences(values);
  if (values.defaultAccountId !== null) {
    const account = await requireOwned(
      ctx,
      "accounts",
      values.defaultAccountId,
    );
    if (account.archived) throw new Error("Account archived");
  }
  const changes = { ...values, version };
  if (row) await ctx.db.patch("preferences", row._id, changes);
  else await ctx.db.insert("preferences", { ...changes, userId: ctx.user._id });
  return version;
}

export async function clearDefaultAccount(ctx: Writer, id: Id<"accounts">) {
  const row = await find(ctx);
  if (row?.defaultAccountId !== id) return;
  await ctx.db.patch("preferences", row._id, {
    defaultAccountId: null,
    version: nextVersion(row, row.version),
  });
}
