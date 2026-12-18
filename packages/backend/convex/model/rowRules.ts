import type { Rules } from "convex-helpers/server/rowLevelSecurity";
import type { GenericValidator } from "convex/values";
import type { DataModel, Doc } from "../_generated/dataModel";
import schema from "../schema";

type TableName = keyof typeof schema.tables;
type TableAccess = "self" | "owned" | "shared";

function hasUserId(validator: GenericValidator): boolean {
  if (validator.kind === "object") return "userId" in validator.fields;
  if (validator.kind === "union") {
    const owned = validator.members.map(hasUserId);
    if (owned.every(Boolean)) return true;
    if (!owned.some(Boolean)) return false;
    throw new Error("A union table must carry userId in every member or none");
  }
  return false;
}

function accessOf(table: TableName): TableAccess {
  if (table === "users") return "self";
  return hasUserId(schema.tables[table].validator) ? "owned" : "shared";
}

const tableAccess = Object.keys(schema.tables).map((table) => [
  table as TableName,
  accessOf(table as TableName),
]) as [TableName, TableAccess][];

const allow = async () => true;
const deny = async () => false;

export function rowRules(user: Doc<"users">): Rules<unknown, DataModel> {
  const isSelf = async (_: unknown, doc: { _id: unknown }) =>
    doc._id === user._id;
  const isOwner = async (_: unknown, doc: { userId?: unknown }) =>
    doc.userId === user._id;
  const byAccess = {
    self: { read: isSelf, modify: isSelf, insert: deny },
    owned: { read: isOwner, modify: isOwner, insert: isOwner },
    shared: { read: allow, modify: deny, insert: deny },
  };
  return Object.fromEntries(
    tableAccess.map(([table, access]) => [table, byAccess[access]]),
  ) as Rules<unknown, DataModel>;
}

export const rowRulesConfig = { defaultPolicy: "deny" } as const;
