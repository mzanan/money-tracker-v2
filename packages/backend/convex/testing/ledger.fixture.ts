import {
  emptyDraft,
  type PostingLine,
} from "@money-tracker/shared/ledger/posting";
import { flowLines } from "@money-tracker/shared/ledger/builders";
import { storageScale } from "@money-tracker/shared/ledger/currencies";
import type { Harness } from "./harness.fixture";
import { stored } from "../model/amounts";
export const day = "2026-01-12";
export function data(lines: PostingLine[], date = day) {
  return {
    ...emptyDraft(date),
    lines: lines.map((line) => ({ ...line, amount: stored(line.amount) })),
  };
}
export function expense(
  source = "wise",
  occurredOn = day,
  currency = "USD",
  amount = 1,
) {
  return data(
    flowLines({
      kind: "expense",
      source,
      occurredOn,
      money: { amount, currency },
      scaleOf: storageScale,
    }),
    occurredOn,
  );
}
export async function seed(
  h: Harness,
  key = "wise",
  currency = "USD",
  userId = h.bobId,
) {
  return h.t.run((ctx) =>
    ctx.db.insert("ledgerAccounts", {
      userId,
      key,
      kind: "asset",
      currency,
      name: key,
      createdAt: Date.now(),
    }),
  );
}
