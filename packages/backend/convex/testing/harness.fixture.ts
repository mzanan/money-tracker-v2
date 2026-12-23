import { convexTest } from "convex-test";
import type { Id } from "../_generated/dataModel";
import { api } from "../_generated/api";
import schema from "../schema";
import { modules } from "../test.setup";

export const alice = {
  subject: "user_alice",
  issuer: "https://clerk.test",
  email: "alice@example.com",
  name: "Alice",
};

export const bob = {
  subject: "user_bob",
  issuer: "https://clerk.test",
  email: "bob@example.com",
  name: "Bob",
};

type ModuleLoaders = Record<string, () => Promise<unknown>>;

export async function setup(extraModules: ModuleLoaders = {}) {
  const t = convexTest({
    schema,
    modules: {
      ...modules,
      "./testing/rawLedger.fixture.ts": () => import("./rawLedger.fixture"),
      ...extraModules,
    },
    transactionLimits: true,
  });
  const asAlice = t.withIdentity(alice);
  const asBob = t.withIdentity(bob);
  const aliceId = (await asAlice.mutation(api.users.signIn, {}))._id;
  const bobId = (await asBob.mutation(api.users.signIn, {}))._id;
  const seed = (userId: Id<"users">, label: string) =>
    t.run((ctx) => ctx.db.insert("probe", { userId, label }));
  const aliceProbeId = await seed(aliceId, "alice-secret");
  const bobProbeId = await seed(bobId, "bob-secret");
  return { t, asAlice, asBob, aliceId, bobId, aliceProbeId, bobProbeId };
}

export type Harness = Awaited<ReturnType<typeof setup>>;

export async function snapshotOf(t: Harness["t"], userId: Id<"users">) {
  return await t.run(async (ctx) => {
    const tables = Object.keys(schema.tables) as (keyof typeof schema.tables)[];
    const rows = await Promise.all(
      tables.map(async (table) =>
        (await ctx.db.query(table).collect()).filter(
          (doc) =>
            doc._id === userId || ("userId" in doc && doc.userId === userId),
        ),
      ),
    );
    return JSON.stringify(rows);
  });
}
