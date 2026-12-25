import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { useConvexConnectionState, useQueries } from "convex/react";
import { getFunctionName } from "convex/server";

import { AccountCards } from "./AccountCards";

vi.mock("convex/react", () => ({
  useQueries: vi.fn(),
  useConvexConnectionState: vi.fn(() => ({
    isWebSocketConnected: true,
    connectionRetries: 0,
    hasEverConnected: true,
  })),
}));

const account = { id: "a", name: "Cash", hold: null };
const usd = { accountId: "a", currency: "USD", balance: BigInt(-5) };

function render(accounts: unknown, balances: unknown) {
  vi.mocked(useQueries).mockReturnValue({ accounts, balances });
  return renderToStaticMarkup(createElement(AccountCards));
}

describe("AccountCards", () => {
  it("requests active accounts and balances together", () => {
    expect(render([], [])).toContain("No accounts yet");
    const [queries] = vi.mocked(useQueries).mock.lastCall!;
    expect(Object.keys(queries).sort()).toEqual(["accounts", "balances"]);
    expect(getFunctionName(queries.accounts.query)).toBe("ledger:accounts");
    expect(queries.accounts.args).toEqual({});
    expect(getFunctionName(queries.balances.query)).toBe("ledger:balances");
  });

  it("shows the cash debit separately from held funds and other currencies", () => {
    const deposit = {
      id: "b",
      name: "Deposit",
      hold: { purpose: "deposit", expectedOn: null },
    };
    const html = render(
      [account, deposit],
      [
        { ...usd, accountId: "b", balance: BigInt(3000) },
        { ...usd, balance: BigInt(7500) },
        { ...usd, currency: "VND", balance: BigInt(250000) },
      ],
    );
    const [, cash, held] = html.split("<li ");
    expect(cash).toMatch(/Cash.*75\.00.*USD.*250,000.*VND/);
    expect(cash).not.toMatch(/Held|30\.00/);
    expect(held).toMatch(/Deposit.*Held.*30\.00.*USD/);
    expect(held).not.toMatch(/75\.00|VND/);
  });

  it("never assigns an earlier user's balance to a matching account name", () => {
    const next = { ...account, id: "other" };
    expect(render([next], [usd])).toContain("No balances yet");
    const html = render(
      [next],
      [{ ...usd, accountId: next.id, balance: BigInt(0) }],
    );
    expect(html).toContain("0.00");
    expect(html).not.toContain("-0.05");
  });

  it("does not invent an update time while offline without data", () => {
    vi.mocked(useConvexConnectionState, { partial: true }).mockReturnValueOnce({
      isWebSocketConnected: false,
      connectionRetries: 1,
    });
    const html = render(undefined, undefined);
    expect(html).toContain("Offline.");
    expect(html).not.toContain("Last updated");
  });

  it("keeps the notice until Convex confirms even an unchanged result", () => {
    vi.mocked(useConvexConnectionState, { partial: true }).mockReturnValueOnce({
      isWebSocketConnected: true,
      hasEverConnected: true,
      connectionRetries: 1,
    });
    const pending = render([account], [usd]);
    expect(pending).toContain("Checking for updates.");
    expect(pending).toContain("-0.05");
    const confirmed = render([account], [usd]);
    expect(confirmed).not.toContain("Checking for updates.");
    expect(confirmed).toContain("-0.05");
  });

  it("waits for both subscriptions before showing any data", () => {
    expect(render(undefined, [usd])).toContain("Loading accounts");
    expect(render([account], undefined)).toContain("Loading accounts");
  });

  it("handles either failure without leaking details or showing partial results", () => {
    const error = new Error("private");
    for (const html of [render(error, undefined), render([account], error)]) {
      expect(html).toContain("Reload to try again");
      expect(html).not.toMatch(/private|Cash/);
    }
    expect(render([account], [usd])).toContain("-0.05");
  });

  it("joins by ID even for identical names and ignores archived balances", () => {
    const html = render(
      [
        account,
        { ...account, id: "b", hold: { purpose: "loan", expectedOn: null } },
      ],
      [
        { ...usd, accountId: "archived", balance: BigInt(999) },
        { ...usd, accountId: "b", balance: BigInt(0) },
      ],
    );
    expect(html).toMatch(/No balances yet.*Held.*0\.00/);
    expect(html).not.toContain("9.99");
  });

  it("keeps native scales, tiny amounts and both int64 limits exact", () => {
    const html = render(
      [account],
      [
        usd,
        { ...usd, currency: "VND", balance: BigInt("9223372036854775807") },
        { ...usd, currency: "USDT", balance: BigInt(1) },
        { ...usd, currency: "EUR", balance: BigInt("-9223372036854775808") },
      ],
    );
    expect(html).toMatch(
      /-0\.05.*USD.*9,223,372,036,854,775,807.*VND.*0\.000001.*USDT.*-92,233,720,368,547,758\.08.*EUR/,
    );
  });

  it("never assumes a scale for an unknown currency", () => {
    expect(render([account], [{ ...usd, currency: "XYZ" }])).toContain(
      "Could not load",
    );
  });
});
