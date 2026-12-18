import type { Harness } from "./harness.fixture";

export type IsolationCase = (h: Harness) => Promise<void>;

export type IsolationCases = Record<string, IsolationCase>;
