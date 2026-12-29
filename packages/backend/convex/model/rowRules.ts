import type { Rules } from "convex-helpers/server/rowLevelSecurity";
import type { GenericValidator } from "convex/values";
import type { DataModel, Doc } from "../_generated/dataModel";
import schema from "../schema";

type TableName = keyof typeof schema.tables;
type TableAccess = "self" | "owned" | "shared";
type OwnerField = "owner" | "none";

const SELF_TABLE = "users";
export const SHARED_TABLES: readonly string[] = ["cryptoAssets", "fxQuotes"];

function ownerFieldOf(validator: GenericValidator): OwnerField {
  if (validator.kind === "union") {
    const kinds = new Set(validator.members.map(ownerFieldOf));
    if (kinds.size > 1) {
      throw new Error(
        "A union table must carry userId in every member or none",
      );
    }
    return kinds.has("owner") ? "owner" : "none";
  }
  if (validator.kind !== "object") return "none";
  const field = validator.fields.userId as GenericValidator | undefined;
  if (!field) return "none";
  if (field.kind === "id" && field.tableName === SELF_TABLE) return "owner";
  throw new Error('userId must be v.id("users")');
}

export function classifyTables(
  tables: Record<string, { validator: GenericValidator }>,
  shared: readonly string[],
): Record<string, TableAccess> {
  return Object.fromEntries(
    Object.entries(tables).map(([table, { validator }]) => {
      if (table === SELF_TABLE) return [table, "self"];
      if (ownerFieldOf(validator) === "owner") return [table, "owned"];
      if (shared.includes(table)) return [table, "shared"];
      throw new Error(
        `Table ${table} has no userId and is not listed in SHARED_TABLES`,
      );
    }),
  );
}

const tableAccess = Object.entries(
  classifyTables(schema.tables, SHARED_TABLES),
) as [TableName, TableAccess][];

const allow = async () => true;
const deny = async () => false;

export function rowRules(user: Doc<"users">): Rules<unknown, DataModel> {
  const isSelf = async (_: unknown, doc: { _id: unknown }) =>
    doc._id === user._id;
  const isOwner = async (_: unknown, doc: { userId?: unknown }) =>
    doc.userId === user._id;
  const byAccess = {
    self: { read: isSelf, modify: deny, insert: deny },
    owned: { read: isOwner, modify: isOwner, insert: isOwner },
    shared: { read: allow, modify: deny, insert: deny },
  };
  return Object.fromEntries(
    tableAccess.map(([table, access]) => [table, byAccess[access]]),
  ) as Rules<unknown, DataModel>;
}

export const rowRulesConfig = { defaultPolicy: "deny" } as const;
