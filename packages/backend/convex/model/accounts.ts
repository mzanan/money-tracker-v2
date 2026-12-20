import { storageScale } from "@money-tracker/shared/ledger/currencies";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { requireOwned } from "./ownership";
import { currentVersion, initialVersion, nextVersion } from "./versions";

type Reader = QueryCtx & { user: Doc<"users"> };
type Writer = MutationCtx & { user: Doc<"users"> };
type Fields = Pick<Doc<"accounts">, "name" | "currencies">;

function fields(input: Fields) {
  const name = input.name.trim();
  if (!name) throw new Error("Account name required");
  const currencies = [...new Set(input.currencies)];
  for (const code of currencies) storageScale(code);
  return { name, currencies };
}
export function createAccount(ctx: Writer, input: Fields) {
  return ctx.db.insert("accounts", {
    ...fields(input),
    version: initialVersion,
    userId: ctx.user._id,
    createdAt: Date.now(),
  });
}
export async function updateAccount(
  ctx: Writer,
  input: Fields & { id: Id<"accounts">; expectedVersion: number },
) {
  const account = await requireOwned(ctx, "accounts", input.id);
  const version = nextVersion(account, input.expectedVersion);
  await ctx.db.patch("accounts", input.id, { ...fields(input), version });
}
export async function listAccounts(ctx: Reader) {
  const rows = await ctx.db
    .query("accounts")
    .withIndex("by_user", (q) => q.eq("userId", ctx.user._id))
    .collect();
  return rows.map((account) => ({
    id: account._id,
    version: currentVersion(account),
    name: account.name,
    currencies: account.currencies,
  }));
}
