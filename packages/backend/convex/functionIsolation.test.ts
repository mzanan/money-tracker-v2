import { describe, expect, it } from "vitest";
import type { IsolationCases } from "./testing/isolation.fixture";
import { setup, snapshotOf } from "./testing/harness.fixture";

interface RegisteredFunction {
  exportArgs?: () => string;
  isPublic?: boolean;
  isQuery?: boolean;
  isMutation?: boolean;
  isAction?: boolean;
}

const functionModules = import.meta.glob<Record<string, unknown>>(
  ["./**/*.{ts,js,mts,cts,mjs,cjs}", "!./**/*.*.*", "!./_generated/**"],
  { eager: true },
);

const caseModules = import.meta.glob<{ isolationCases: IsolationCases }>(
  "./testing/isolation/*.fixture.ts",
  { eager: true },
);

function isPublicFunction(value: unknown): boolean {
  const fn = value as RegisteredFunction | null;
  return Boolean(fn?.isPublic && (fn.isQuery || fn.isMutation || fn.isAction));
}

const publicEntries = Object.entries(functionModules).flatMap(
  ([path, exports]) => {
    const moduleName = path.replace(/^\.\//, "").replace(/\.[^.]+$/, "");
    return Object.entries(exports)
      .filter(([, value]) => isPublicFunction(value))
      .map(([name, value]) => ({
        name: `${moduleName}:${name}`,
        fn: value as RegisteredFunction,
      }));
  },
);

const publicFunctions = publicEntries.map(({ name }) => name).sort();

function takesUserId(fn: RegisteredFunction): boolean {
  const args = fn.exportArgs?.() ?? "";
  return /"userId"|"tableName":"users"/.test(args);
}

const cases: IsolationCases = Object.assign(
  {},
  ...Object.values(caseModules).map((module) => module.isolationCases),
);

describe("every public function keeps two users apart", () => {
  it("has one isolation case per public function and no stale case", () => {
    expect(Object.keys(cases).sort()).toEqual(publicFunctions);
  });

  it("no public function takes a user id argument", () => {
    const offenders = publicEntries
      .filter(({ fn }) => takesUserId(fn))
      .map(({ name }) => name);
    expect(offenders).toEqual([]);
  });

  it.each(Object.keys(cases).sort())("%s", async (name) => {
    const harness = await setup();
    const before = await snapshotOf(harness.t, harness.aliceId);
    await cases[name](harness);
    expect(await snapshotOf(harness.t, harness.aliceId)).toBe(before);
  });
});
