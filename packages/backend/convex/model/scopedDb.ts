import type { Rules } from "convex-helpers/server/rowLevelSecurity";
import {
  wrapDatabaseReader,
  wrapDatabaseWriter,
} from "convex-helpers/server/rowLevelSecurity";
import type {
  GenericDatabaseReader,
  GenericDatabaseWriter,
} from "convex/server";
import type { GenericId } from "convex/values";
import type { DataModel, Doc } from "../_generated/dataModel";
import { rowRules, rowRulesConfig } from "./rowRules";

type Reader = GenericDatabaseReader<DataModel>;
type Writer = GenericDatabaseWriter<DataModel>;
type TableName = keyof DataModel & string;
type Row = Record<string, unknown>;
type WriteArgs =
  [TableName, GenericId<TableName>, Row] | [GenericId<TableName>, Row];

function splitArgs(
  db: Writer,
  rules: Rules<unknown, DataModel>,
  args: WriteArgs,
) {
  if (args.length === 3) return { table: args[0], id: args[1], value: args[2] };
  const [id, value] = args;
  const table = (Object.keys(rules) as TableName[]).find(
    (name) => db.normalizeId(name, id) !== null,
  );
  return { table, id, value };
}

function withoutUndefined(row: Row): Row {
  return Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );
}

const sealedSystem = new Proxy(
  {},
  {
    get() {
      throw new Error(
        "System tables are not available through the user-scoped db",
      );
    },
  },
);

export function scopedReader(
  ctx: unknown,
  db: Reader,
  user: Doc<"users">,
): Reader {
  const wrapped = wrapDatabaseReader(ctx, db, rowRules(user), rowRulesConfig);
  return {
    system: sealedSystem,
    get: wrapped.get.bind(wrapped),
    query: wrapped.query.bind(wrapped),
    normalizeId: wrapped.normalizeId.bind(wrapped),
  } as unknown as Reader;
}

export function scopedWriter(
  ctx: unknown,
  db: Writer,
  user: Doc<"users">,
): Writer {
  const rules = rowRules(user);
  const wrapped = wrapDatabaseWriter(ctx, db, rules, rowRulesConfig);

  async function nextRowAllowed(
    args: WriteArgs,
    merge: (current: Row, value: Row) => Row,
  ) {
    const { table, id, value } = splitArgs(db, rules, args);
    const current = table ? await wrapped.get(table, id) : null;
    const insertRule = table ? rules[table]?.insert : undefined;
    if (!current || !insertRule) throw new Error("write access not allowed");
    const next = merge(current as Row, value);
    if (!(await insertRule(ctx, next as never))) {
      throw new Error("write access not allowed");
    }
  }

  return {
    system: sealedSystem,
    vars: wrapped.vars,
    get: wrapped.get.bind(wrapped),
    query: wrapped.query.bind(wrapped),
    normalizeId: wrapped.normalizeId.bind(wrapped),
    insert: wrapped.insert.bind(wrapped),
    delete: wrapped.delete.bind(wrapped),
    patch: async (...args: WriteArgs) => {
      await nextRowAllowed(args, (current, value) =>
        withoutUndefined({ ...current, ...value }),
      );
      return (wrapped.patch as (...a: WriteArgs) => Promise<void>)(...args);
    },
    replace: async (...args: WriteArgs) => {
      await nextRowAllowed(args, (current, value) => ({
        ...value,
        _id: current._id,
        _creationTime: current._creationTime,
      }));
      return (wrapped.replace as (...a: WriteArgs) => Promise<void>)(...args);
    },
  } as unknown as Writer;
}
