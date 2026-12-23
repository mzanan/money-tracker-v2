import { describe, expect, it } from "vitest";

import { feeLines, flowLines, transferPosting } from "./builders";
import { mirrorRef, priorFeeLines, splitTransfer } from "./edits";
import { emptyDraft, type LedgerDraft } from "./posting";
import { withCashLeg } from "./withdrawals";

const DAY = "2026-12-01";
const scaleOf = () => 2;
const usd = (amount: number) => ({ amount, currency: "USD" });

function expenseWithFee(source: string, feeSource: string): LedgerDraft {
  return {
    ...emptyDraft(DAY),
    lines: [
      ...flowLines({
        kind: "expense",
        source,
        money: usd(100),
        occurredOn: DAY,
        scaleOf,
      }),
      ...feeLines(feeSource, usd(2), DAY, scaleOf),
    ],
  };
}

function markedAsTransfer(
  draft: LedgerDraft,
  origin: string,
  destination: string,
  originFee = 0,
): LedgerDraft {
  const lines = transferPosting({
    origin,
    destination,
    sent: usd(100 - originFee),
    received: usd(100 - originFee),
    originFee,
    destinationFee: 0,
    sentOn: DAY,
    receivedOn: DAY,
    scaleOf,
  });
  return {
    ...draft,
    lines: [...lines, ...priorFeeLines(draft)],
    externalRefs: [mirrorRef(destination, "t1")],
  };
}

function assetTotal(drafts: LedgerDraft[], key: string): number {
  return drafts
    .flatMap((draft) => draft.lines)
    .filter((line) => line.account.kind === "asset" && line.account.key === key)
    .reduce((sum, line) => sum + line.amount, 0);
}

function linesSum(draft: LedgerDraft): number {
  return draft.lines.reduce((sum, line) => sum + line.amount, 0);
}

it("keeps the original debit and inferred fee on the bank date when adding cash", () => {
  const lines = flowLines({
    kind: "expense",
    source: "wise",
    money: usd(101),
    role: "withdrawal",
    occurredOn: DAY,
    scaleOf,
  });
  lines[0]!.legacyTxId = "original";
  const draft = { ...emptyDraft(DAY), lines };
  const attach = (receivedOn: string, account = "cash") =>
    withCashLeg(draft, null, { ...usd(100), receivedOn }, scaleOf, account);
  expect(() => attach(DAY, "wise")).toThrow("Invalid cash account");
  expect(() => attach("2026-11-30")).toThrow("Invalid cash receipt date");
  expect(() => attach("2026-12-32")).toThrow("Invalid cash receipt date");
  const restored = attach("2026-12-02");
  expect(
    restored.lines.map(({ amount, occurredOn, legacyTxId }) => [
      amount,
      occurredOn,
      legacyTxId,
    ]),
  ).toEqual([
    [-10000, DAY, "original"],
    [10000, "2026-12-02", null],
    [-100, DAY, null],
    [100, DAY, null],
  ]);
});

describe("splitTransfer", () => {
  it("gives back the original expense with its fee kept as a fee", () => {
    const original = expenseWithFee("wise", "wise");
    const [expense, ...rest] = splitTransfer(
      markedAsTransfer(original, "wise", "bank"),
    );
    if (!expense) throw new Error("Missing expense");
    expect(rest).toHaveLength(0);
    const principal = expense.lines.find(
      (line) => line.role === "amount" && line.account.kind === "asset",
    );
    expect(principal?.amount).toBe(-10000);
    expect(priorFeeLines(expense).map((line) => line.amount)).toEqual([
      -200, 200,
    ]);
    expect(linesSum(expense)).toBe(0);
  });

  it("keeps a fee that sits on the mirror account", () => {
    const original = expenseWithFee("bank", "cash");
    const parts = splitTransfer(markedAsTransfer(original, "bank", "cash"));
    expect(assetTotal(parts, "cash")).toBe(-200);
    expect(parts.every((part) => linesSum(part) === 0)).toBe(true);
  });

  it("keeps a fee entered when marking as a fee on the expense", () => {
    const original: LedgerDraft = {
      ...emptyDraft(DAY),
      lines: flowLines({
        kind: "expense",
        source: "wise",
        money: usd(100),
        occurredOn: DAY,
        scaleOf,
      }),
    };
    const [expense] = splitTransfer(
      markedAsTransfer(original, "wise", "bank", 2),
    );
    if (!expense) throw new Error("Missing expense");
    expect(assetTotal([expense], "wise")).toBe(-10000);
    expect(priorFeeLines(expense)).toHaveLength(2);
  });
});
