import { defineTable, makeFunctionReference } from "convex/server";
import { v } from "convex/values";
import { describe, expect, it } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { classifyTables } from "./model/rowRules";
import { setup } from "./testing/harness.fixture";

const path = "testing/probe.fixture";
type None = Record<string, never>;
const probe = {
  listUnfiltered: makeFunctionReference<"query", None, Doc<"probe">[]>(
    `${path}:listUnfiltered`,
  ),
  listUsersUnfiltered: makeFunctionReference<"query", None, Doc<"users">[]>(
    `${path}:listUsersUnfiltered`,
  ),
  listUnfilteredInternal: makeFunctionReference<
    "query",
    { userId: Id<"users"> },
    Doc<"probe">[]
  >(`${path}:listUnfilteredInternal`),
  getUnchecked: makeFunctionReference<
    "query",
    { probeId: Id<"probe"> },
    Doc<"probe"> | null
  >(`${path}:getUnchecked`),
  insertFor: makeFunctionReference<
    "mutation",
    { userId: Id<"users">; label: string },
    Id<"probe">
  >(`${path}:insertFor`),
  patchUnchecked: makeFunctionReference<
    "mutation",
    { probeId: Id<"probe">; label: string },
    null
  >(`${path}:patchUnchecked`),
  deleteUnchecked: makeFunctionReference<
    "mutation",
    { probeId: Id<"probe"> },
    null
  >(`${path}:deleteUnchecked`),
  reassign: makeFunctionReference<
    "mutation",
    { probeId: Id<"probe">; userId: Id<"users"> },
    null
  >(`${path}:reassign`),
  replaceFor: makeFunctionReference<
    "mutation",
    { probeId: Id<"probe">; userId: Id<"users"> },
    null
  >(`${path}:replaceFor`),
  patchOwnLabel: makeFunctionReference<
    "mutation",
    { probeId: Id<"probe">; label: string },
    null
  >(`${path}:patchOwnLabel`),
  retoken: makeFunctionReference<"mutation", { tokenIdentifier: string }, null>(
    `${path}:retoken`,
  ),
  readScheduled: makeFunctionReference<"query", None, unknown[]>(
    `${path}:readScheduled`,
  ),
  readScheduledInMutation: makeFunctionReference<"mutation", None, unknown[]>(
    `${path}:readScheduledInMutation`,
  ),
  exposedKeys: makeFunctionReference<"query", None, string[]>(
    `${path}:exposedKeys`,
  ),
  requireProbe: makeFunctionReference<
    "query",
    { probeId: Id<"probe"> },
    Doc<"probe">
  >(`${path}:requireProbe`),
};

const withProbe = () =>
  setup({
    "./testing/probe.fixture.ts": () => import("./testing/probe.fixture"),
  });

describe("the wrapped ctx.db enforces row rules without help from the handler", () => {
  it("an unfiltered query returns only the caller's rows", async () => {
    const { asAlice, asBob } = await withProbe();
    expect(
      (await asAlice.query(probe.listUnfiltered, {})).map((d) => d.label),
    ).toEqual(["alice-secret"]);
    expect(
      (await asBob.query(probe.listUnfiltered, {})).map((d) => d.label),
    ).toEqual(["bob-secret"]);
  });

  it("the users table shows only the caller's own row", async () => {
    const { asBob, bobId } = await withProbe();
    expect(
      (await asBob.query(probe.listUsersUnfiltered, {})).map((d) => d._id),
    ).toEqual([bobId]);
  });

  it("an internal builder scopes rows to the userId set by server code", async () => {
    const { t, aliceId } = await withProbe();
    const rows = await t.query(probe.listUnfilteredInternal, {
      userId: aliceId,
    });
    expect(rows.map((d) => d.label)).toEqual(["alice-secret"]);
  });

  it("reading another user's row by id returns null", async () => {
    const { asBob, aliceProbeId } = await withProbe();
    expect(
      await asBob.query(probe.getUnchecked, { probeId: aliceProbeId }),
    ).toBeNull();
  });

  it("requireOwned throws the same error for a foreign id and a missing id", async () => {
    const { t, asBob, aliceProbeId, bobProbeId } = await withProbe();
    await t.run((ctx) => ctx.db.delete("probe", bobProbeId));
    const foreign = asBob.query(probe.requireProbe, { probeId: aliceProbeId });
    const missing = asBob.query(probe.requireProbe, { probeId: bobProbeId });
    await expect(foreign).rejects.toThrow(/Not found/);
    await expect(missing).rejects.toThrow(/Not found/);
  });

  it("inserting a row for another user throws", async () => {
    const { asBob, aliceId } = await withProbe();
    await expect(
      asBob.mutation(probe.insertFor, { userId: aliceId, label: "planted" }),
    ).rejects.toThrow();
  });

  it("patching or deleting another user's row throws and leaves it intact", async () => {
    const { t, asBob, aliceProbeId } = await withProbe();
    await expect(
      asBob.mutation(probe.patchUnchecked, {
        probeId: aliceProbeId,
        label: "x",
      }),
    ).rejects.toThrow();
    await expect(
      asBob.mutation(probe.deleteUnchecked, { probeId: aliceProbeId }),
    ).rejects.toThrow();
    const row = await t.run((ctx) => ctx.db.get("probe", aliceProbeId));
    expect(row?.label).toBe("alice-secret");
  });

  it("an owner cannot patch or replace their row into another user's account", async () => {
    const { t, asAlice, aliceId, aliceProbeId, bobId } = await withProbe();
    await expect(
      asAlice.mutation(probe.reassign, {
        probeId: aliceProbeId,
        userId: bobId,
      }),
    ).rejects.toThrow(/write access not allowed/);
    await expect(
      asAlice.mutation(probe.replaceFor, {
        probeId: aliceProbeId,
        userId: bobId,
      }),
    ).rejects.toThrow(/write access not allowed/);
    const row = await t.run((ctx) => ctx.db.get("probe", aliceProbeId));
    expect(row).toMatchObject({ userId: aliceId, label: "alice-secret" });
  });

  it("an owner can still patch their own row, with or without the table name", async () => {
    const { t, asAlice, aliceProbeId } = await withProbe();
    await asAlice.mutation(probe.patchOwnLabel, {
      probeId: aliceProbeId,
      label: "renamed",
    });
    const row = await t.run((ctx) => ctx.db.get("probe", aliceProbeId));
    expect(row?.label).toBe("renamed");
  });

  it("a user cannot rewrite their own users row", async () => {
    const { t, asAlice, aliceId } = await withProbe();
    await expect(
      asAlice.mutation(probe.retoken, {
        tokenIdentifier: "https://clerk.test|user_carol",
      }),
    ).rejects.toThrow(/write access not allowed/);
    const alice = await t.run((ctx) => ctx.db.get("users", aliceId));
    expect(alice?.tokenIdentifier).toBe("https://clerk.test|user_alice");
  });

  it("system tables are sealed in user functions", async () => {
    const { asAlice } = await withProbe();
    await expect(asAlice.query(probe.readScheduled, {})).rejects.toThrow(
      /System tables are not available/,
    );
    await expect(
      asAlice.mutation(probe.readScheduledInMutation, {}),
    ).rejects.toThrow(/System tables are not available/);
  });

  it("the scoped reader exposes only its public methods", async () => {
    const { asAlice } = await withProbe();
    expect(await asAlice.query(probe.exposedKeys, {})).toEqual([
      "get",
      "normalizeId",
      "query",
      "system",
    ]);
  });

  it("signIn rejects a token without an email", async () => {
    const { t } = await withProbe();
    const noEmail = t.withIdentity({
      subject: "user_dave",
      issuer: "https://clerk.test",
    });
    await expect(noEmail.mutation(api.users.signIn, {})).rejects.toThrow(
      /no email/,
    );
  });

  it("rejects calls without a signed-in identity", async () => {
    const { t } = await withProbe();
    await expect(t.query(api.users.me, {})).rejects.toThrow(/Sign in required/);
    await expect(t.mutation(api.users.signIn, {})).rejects.toThrow(
      /Sign in required/,
    );
    await expect(t.query(probe.listUnfiltered, {})).rejects.toThrow(
      /Sign in required/,
    );
  });

  it("rejects a signed-in identity with no users row on queries", async () => {
    const { t } = await withProbe();
    const stranger = t.withIdentity({
      subject: "user_carol",
      issuer: "https://clerk.test",
    });
    await expect(stranger.query(probe.listUnfiltered, {})).rejects.toThrow(
      /Account not set up yet/,
    );
  });

  it("signIn creates one users row per identity and keeps it on repeat", async () => {
    const { t, asAlice } = await withProbe();
    await asAlice.mutation(api.users.signIn, {});
    const users = await t.run((ctx) => ctx.db.query("users").collect());
    expect(users).toHaveLength(2);
    expect(await asAlice.query(api.users.me, {})).toMatchObject({
      email: "alice@example.com",
      name: "Alice",
    });
  });
});

describe("table classification fails closed", () => {
  const users = defineTable({ name: v.string() });

  it("classifies users as self and a userId table as owned", () => {
    expect(
      classifyTables(
        {
          users,
          notes: defineTable({ userId: v.id("users"), body: v.string() }),
        },
        [],
      ),
    ).toEqual({ users: "self", notes: "owned" });
  });

  it("throws for a table with no userId that is not listed as shared", () => {
    expect(() =>
      classifyTables(
        { users, splits: defineTable({ transactionId: v.string() }) },
        [],
      ),
    ).toThrow(/splits has no userId/);
  });

  it("accepts a table with no userId only when listed as shared", () => {
    expect(
      classifyTables({ users, currencies: defineTable({ code: v.string() }) }, [
        "currencies",
      ]),
    ).toEqual({ users: "self", currencies: "shared" });
  });

  it("throws when userId is not an id of users", () => {
    expect(() =>
      classifyTables({ users, notes: defineTable({ userId: v.string() }) }, []),
    ).toThrow(/userId must be/);
  });

  it("throws for a union table that mixes owned and unowned members", () => {
    expect(() =>
      classifyTables(
        {
          users,
          mixed: defineTable(
            v.union(
              v.object({ userId: v.id("users") }),
              v.object({ code: v.string() }),
            ),
          ),
        },
        [],
      ),
    ).toThrow(/every member or none/);
  });
});
