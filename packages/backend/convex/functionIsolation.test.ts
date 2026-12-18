import { describe, expect, it } from "vitest";
import { isTrustedFunction } from "./functions";
import type { IsolationCases } from "./testing/isolation.fixture";
import { setup, snapshotOf } from "./testing/harness.fixture";

interface RegisteredFunction {
  exportArgs?: () => string;
  isPublic?: boolean;
  isQuery?: boolean;
  isMutation?: boolean;
  isAction?: boolean;
  isHttp?: boolean;
}

const importedModules = import.meta.glob<Record<string, unknown>>(
  ["./**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}", "!./**/*.*.*", "!./_generated/**"],
  { eager: true, exhaustive: true },
);

const caseModules = import.meta.glob<{ isolationCases: IsolationCases }>(
  "./testing/isolation/*.fixture.ts",
  { eager: true },
);

function isDeployedModule(path: string): boolean {
  const base = path.split("/").pop() ?? "";
  return (
    !base.startsWith(".") &&
    !base.startsWith("#") &&
    base !== "schema.ts" &&
    base !== "schema.js" &&
    !path.includes(" ")
  );
}

function isRegistered(value: unknown): value is RegisteredFunction {
  const fn = value as RegisteredFunction | null;
  return Boolean(fn?.isQuery || fn?.isMutation || fn?.isAction || fn?.isHttp);
}

const registeredEntries = Object.entries(importedModules)
  .filter(([path]) => isDeployedModule(path))
  .flatMap(([path, exports]) => {
    const moduleName = path.replace(/^\.\//, "").replace(/\.[^.]+$/, "");
    return Object.entries(exports)
      .filter(([, value]) => isRegistered(value))
      .map(([name, value]) => ({
        name: `${moduleName}:${name}`,
        fn: value as RegisteredFunction,
      }));
  });

const publicEntries = registeredEntries.filter(
  ({ fn }) => fn.isPublic && !fn.isHttp,
);

const publicFunctions = publicEntries.map(({ name }) => name).sort();

function argsOf(fn: RegisteredFunction): { type?: string } {
  return JSON.parse(fn.exportArgs?.() ?? "{}");
}

function takesUserId(fn: RegisteredFunction): boolean {
  return /"userId"|"tableName":"users"/.test(fn.exportArgs?.() ?? "");
}

const cases: IsolationCases = Object.assign(
  {},
  ...Object.values(caseModules).map((module) => module.isolationCases),
);

describe("every public function keeps two users apart", () => {
  it("has one isolation case per public function and no stale case", () => {
    expect(Object.keys(cases).sort()).toEqual(publicFunctions);
  });

  it("every registered function comes from the builders in functions.ts", () => {
    const untrusted = registeredEntries
      .filter(({ fn }) => !isTrustedFunction(fn))
      .map(({ name }) => name);
    expect(untrusted).toEqual([]);
  });

  it("every public function validates its arguments as an object", () => {
    const unvalidated = publicEntries
      .filter(({ fn }) => argsOf(fn).type !== "object")
      .map(({ name }) => name);
    expect(unvalidated).toEqual([]);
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
