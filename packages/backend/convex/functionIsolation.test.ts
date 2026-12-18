import { describe, expect, it } from "vitest";
import type { IsolationCases } from "./testing/isolation.fixture";
import { setup, snapshotOf } from "./testing/harness.fixture";

interface RegisteredFunction {
  isPublic?: boolean;
  isQuery?: boolean;
  isMutation?: boolean;
  isAction?: boolean;
}

const functionModules = import.meta.glob<Record<string, unknown>>(
  [
    "./**/*.ts",
    "!./**/*.*.ts",
    "!./_generated/**",
    "!./model/**",
    "!./testing/**",
    "!./schema.ts",
    "!./functions.ts",
    "!./auth.config.ts",
    "!./convex.config.ts",
    "!./test.setup.ts",
  ],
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

const publicFunctions = Object.entries(functionModules)
  .flatMap(([path, exports]) => {
    const moduleName = path.replace(/^\.\//, "").replace(/\.ts$/, "");
    return Object.entries(exports)
      .filter(([, value]) => isPublicFunction(value))
      .map(([name]) => `${moduleName}:${name}`);
  })
  .sort();

const cases: IsolationCases = Object.assign(
  {},
  ...Object.values(caseModules).map((module) => module.isolationCases),
);

describe("every public function keeps two users apart", () => {
  it("has one isolation case per public function and no stale case", () => {
    expect(Object.keys(cases).sort()).toEqual(publicFunctions);
  });

  it.each(Object.keys(cases).sort())("%s", async (name) => {
    const harness = await setup();
    const before = await snapshotOf(harness.t, harness.aliceId);
    await cases[name](harness);
    expect(await snapshotOf(harness.t, harness.aliceId)).toBe(before);
  });
});
