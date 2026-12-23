import { describe, expect, it } from "vitest";

import { LEDGER_KEYS } from "./accounts";
import type { Movement, MovementLine } from "./ledger";

import { accountCardBalances, unratedNote } from "./accountCards";

let id = 0;

function line(overrides: Partial<MovementLine>): MovementLine {
  id += 1;
  return {
    id: String(id),
    accountId: "a",
    kind: "asset",
    key: "wise",
    currency: "USD",
    amount: 0,
    role: "main",
    occurredOn: "2026-12-01",
    legacyTxId: null,
    ...overrides,
  } as MovementLine;
}

function movement(lines: MovementLine[]): Movement {
  id += 1;
  return {
    id: String(id),
    version: 1,
    occurredOn: "2026-12-01",
    occurredAt: "2026-12-01T00:00:00Z",
    budgetMonth: null,
    note: null,
    comment: null,
    tags: [],
    recurringId: null,
    isFixed: null,
    transitDestination: null,
    externalRefs: [],
    lines,
    leg: null,
  };
}

const openingEur = movement([
  line({ key: "wise", currency: "EUR", amount: 1000 }),
  line({
    kind: "equity",
    key: LEDGER_KEYS.opening,
    currency: "EUR",
    amount: -1000,
  }),
]);

function balances(
  movements: Movement[],
  ratesByDate: Record<string, Record<string, number>> = {
    "2026-12-01": { USD: 1, EUR: 0.9 },
  },
) {
  return accountCardBalances({
    sources: ["wise"],
    movements,
    accountCurrencies: {},
    baseCurrency: "USD",
    ratesByDate,
    asOf: "2026-12-10",
    heldSources: new Set(),
  });
}

describe("accountCardBalances", () => {
  it("shows an account holding only an opening balance in its own currency", () => {
    const wise = balances([openingEur]).find((row) => row.source === "wise");
    expect(wise?.currency).toBe("EUR");
    expect(wise?.total).toBeCloseTo(1000);
    expect(wise?.totalInBase).not.toBeNull();
  });

  it("falls back to the base currency once the account mixes currencies", () => {
    const usdIncome = movement([
      line({ key: "wise", currency: "USD", amount: 50 }),
      line({ kind: "income", key: "salary", currency: "USD", amount: -50 }),
    ]);
    const wise = balances([openingEur, usdIncome]).find(
      (row) => row.source === "wise",
    );
    expect(wise?.currency).toBe("USD");
    expect(wise?.totalInBase).toBeNull();
  });

  it("flags a currency it cannot convert instead of counting it as zero", () => {
    const usdIncome = movement([
      line({ key: "wise", currency: "USD", amount: 50 }),
      line({ kind: "income", key: "salary", currency: "USD", amount: -50 }),
    ]);
    const wise = balances([openingEur, usdIncome], {
      "2026-12-01": { USD: 1 },
    }).find((row) => row.source === "wise");
    expect(wise?.total).toBeCloseTo(50);
    expect(wise?.unrated).toEqual(["EUR"]);
    expect(unratedNote(wise?.unrated ?? [])).toBe("No rate for EUR");
  });

  it("has no note when every currency converts", () => {
    const wise = balances([openingEur]).find((row) => row.source === "wise");
    expect(wise?.unrated).toEqual([]);
    expect(unratedNote([])).toBeNull();
  });

  it("flags the missing rate behind the base estimate", () => {
    const openingVnd = movement([
      line({ key: "wise", currency: "VND", amount: 1_000_000 }),
      line({
        kind: "equity",
        key: LEDGER_KEYS.opening,
        currency: "VND",
        amount: -1_000_000,
      }),
    ]);
    const wise = balances([openingVnd], { "2026-12-01": { USD: 1 } }).find(
      (row) => row.source === "wise",
    );
    expect(wise?.currency).toBe("VND");
    expect(wise?.unrated).toEqual(["VND"]);
  });

  it("flags a small unrated crypto balance", () => {
    const btc = movement([
      line({ key: "wise", currency: "BTC", amount: 0.004 }),
      line({ kind: "income", key: "salary", currency: "BTC", amount: -0.004 }),
    ]);
    const usd = movement([
      line({ key: "wise", currency: "USD", amount: 100 }),
      line({ kind: "income", key: "salary", currency: "USD", amount: -100 }),
    ]);
    const wise = balances([btc, usd], { "2026-12-01": { USD: 1 } }).find(
      (row) => row.source === "wise",
    );
    expect(wise?.unrated).toEqual(["BTC"]);
  });
});
