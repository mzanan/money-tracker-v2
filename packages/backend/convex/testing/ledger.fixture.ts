import {
  emptyDraft,
  type PostingLine,
} from "@money-tracker/shared/ledger/posting";
import { makeFunctionReference } from "convex/server";
import type { Infer } from "convex/values";
import type { draft, operation } from "../ledgerSchema";
import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { flowLines } from "@money-tracker/shared/ledger/builders";
import { storageScale } from "@money-tracker/shared/ledger/currencies";
import type { Harness } from "./harness.fixture";
import type { EditTarget } from "../model/ledgerWrite";
import { stored } from "../model/amounts";
type Args = { draft: Infer<typeof draft> };
type Tx = Id<"ledgerTransactions">;
export const raw = {
  post: makeFunctionReference<"mutation", Args, Tx>(
    "testing/rawLedger.fixture:post",
  ),
  replace: makeFunctionReference<"mutation", Args & EditTarget, Tx>(
    "testing/rawLedger.fixture:replace",
  ),
};
export const day = "2026-01-12";
export function postNew(
  user: Harness["asBob"],
  input: Infer<typeof operation>,
) {
  return user.mutation(api.ledger.post, {
    submissionId: crypto.randomUUID(),
    operation: input,
  });
}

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
  return h.t.run(async ({ db }) => {
    const existing = await db
      .query("accounts")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .filter((q) => q.eq(q.field("name"), key))
      .unique();
    const id = existing
      ? existing._id
      : await db.insert("accounts", {
          userId,
          name: key,
          currencies: [currency],
          createdAt: 0,
        });
    if (existing)
      await db.patch("accounts", id, {
        currencies: [...existing.currencies, currency],
      });
    return db.insert("ledgerAccounts", {
      userId,
      key: id,
      kind: "asset",
      currency,
      name: key,
      createdAt: 0,
    });
  });
}
