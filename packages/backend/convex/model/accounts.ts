import { validDay } from "@money-tracker/shared/ledger/posting";
import { clearDefaultAccount } from "./preferences";
import { v } from "convex/values";
import { internal } from "../_generated/api";
import { systemMutation } from "../functions";
import { scaleResolver } from "@money-tracker/shared/ledger/scale";
import {
  getCurrency,
  storageScale,
} from "@money-tracker/shared/ledger/currencies";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { requireOwned } from "./ownership";
import { currentVersion, initialVersion, nextVersion } from "./versions";

type Reader = QueryCtx & { user: Doc<"users"> };
type Writer = MutationCtx & { user: Doc<"users"> };
type Fields = Pick<Doc<"accounts">, "name" | "currencies" | "hold">;

function fields(input: Fields) {
  const name = input.name.trim();
  if (!name) throw new Error("Account name required");
  const currencies = [...new Set(input.currencies)];
  for (const code of currencies) storageScale(code);
  const { hold } = input;
  if (hold === undefined) return { name, currencies };
  if (hold && hold.expectedOn !== null && !validDay(hold.expectedOn))
    throw new Error("Invalid return date");
  return { name, currencies, hold };
}
export function createAccount(ctx: Writer, input: Fields) {
  return ctx.db.insert("accounts", {
    ...fields(input),
    archived: false,
    version: initialVersion,
    userId: ctx.user._id,
    createdAt: Date.now(),
  });
}
export async function updateAccount(
  ctx: Writer,
  input: (Fields | { archived: boolean }) & {
    id: Id<"accounts">;
    expectedVersion: number;
  },
) {
  const account = await requireOwned(ctx, "accounts", input.id);
  const version = nextVersion(account, input.expectedVersion);
  if ("archived" in input && input.archived)
    await clearDefaultAccount(ctx, input.id);
  const changes =
    "archived" in input ? { archived: input.archived } : fields(input);
  await ctx.db.patch("accounts", input.id, { ...changes, version });
}
export async function listAccounts(ctx: Reader, includeArchived: boolean) {
  const rows = await ctx.db
    .query("accounts")
    .withIndex("by_user", (q) => q.eq("userId", ctx.user._id))
    .collect();
  return rows
    .filter((account) => includeArchived || !account.archived)
    .map((account) => ({
      id: account._id,
      version: currentVersion(account),
      name: account.name,
      hold: account.hold ?? null,
      archived: account.archived ?? false,
      currencies: account.currencies,
    }));
}

function findAsset(db: QueryCtx["db"], code: string) {
  return db
    .query("cryptoAssets")
    .withIndex("by_code", (q) => q.eq("code", code))
    .unique();
}

export const registerCrypto = systemMutation({
  args: { code: v.string() },
  handler: async ({ db }, { code }): Promise<void> => {
    const { name, crypto, scale } = getCurrency(code);
    if (!crypto) throw new Error("Unsupported crypto asset");
    const existing = await findAsset(db, code);
    if (existing) scaleResolver([existing])(code);
    else await db.insert("cryptoAssets", { code, name, scale });
  },
});

export async function verifyCurrency(
  ctx: MutationCtx,
  code: string,
): Promise<void> {
  if (!getCurrency(code).crypto) {
    storageScale(code);
    return;
  }
  const asset = await findAsset(ctx.db, code);
  if (asset) scaleResolver([asset])(code);
  else await ctx.runMutation(internal.model.accounts.registerCrypto, { code });
}
