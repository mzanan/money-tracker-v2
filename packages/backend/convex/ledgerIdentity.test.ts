import { expect, it } from "vitest";
import { buildMovements } from "@money-tracker/shared/ledger/movements";
import { storageScale } from "@money-tracker/shared/ledger/currencies";
import {
  candidateMatchOf,
  flowCandidateOf,
} from "@money-tracker/shared/ledger/candidates";
import { reorderItems } from "@money-tracker/shared/ledger/reorder";
import { draftsWithoutSource } from "@money-tracker/shared/ledger/sourceRemoval";
import {
  cashWithdrawalLine,
  hasCashLeg,
  withCashLeg,
} from "@money-tracker/shared/ledger/withdrawals";
import { splitTransfer } from "@money-tracker/shared/ledger/edits";
import { postingError } from "@money-tracker/shared/ledger/posting";
import { api } from "./_generated/api";
import { setup } from "./testing/harness.fixture";
import { flowLines } from "@money-tracker/shared/ledger/builders";
import {
  data,
  day,
  expense,
  raw,
  seed,
  postNew,
} from "./testing/ledger.fixture";
import { readDraft } from "./model/ledgerRead";

it.each([
  { currency: "USD", amount: 100, receivedOn: "2026-01-31" },
  { currency: "USD", amount: 100, receivedOn: "2026-02-01" },
  { currency: "EUR", amount: 93, receivedOn: "2026-02-01" },
])(
  "restores $currency cash on $receivedOn without moving the bank debit or fee",
  async ({ currency, amount, receivedOn }) => {
    const { t, bobId, asBob: user } = await setup();
    const open = (name: string) =>
      user.mutation(api.ledger.createAccount, { name, currencies: [] });
    const accountId = await open("Bank"),
      destinationId = await open("Efectivo");
    const id = await postNew(user, {
      accountId,
      destinationId,
      kind: "withdrawal",
      occurredOn: "2026-01-31",
      receivedOn,
      money: { amount: currency === "USD" ? 10100n : 10000n, currency: "USD" },
      fee: currency === "USD" ? null : { amount: 100n, currency: "USD" },
      received: { amount: BigInt(amount * 100), currency },
    });
    const { draft } = await t.run(({ db }) => readDraft(db, bobId, id));
    const page = await user.query(api.ledger.month, {
      month: receivedOn.slice(0, 7),
    });
    const [movement] = buildMovements(page, storageScale);
    const cash = cashWithdrawalLine(draft)!;
    expect(cash.account.key).toBe(destinationId);
    expect(cash.occurredOn).toBe(receivedOn);
    const [kept] = draftsWithoutSource({ draft, movement }, destinationId);
    expect(hasCashLeg(kept)).toBe(false);
    expect(
      kept.lines
        .filter((l) => l.account.key === accountId)
        .map((l) => l.amount),
    ).toEqual([-10000, -100]);
    expect(postingError(kept)).toBeNull();
    const restored = withCashLeg(
      kept,
      null,
      { amount, currency, receivedOn: cash.occurredOn },
      storageScale,
      cash.account.key,
    );
    expect(restored).toEqual(draft);
  },
);

it("keeps synced time locked and restores each imported reference even for two accounts at one provider", async () => {
  const h = await setup();
  const { t, bobId, asBob: user } = h;
  await seed(h, "First");
  await seed(h, "Second");
  const sentRef = { origin: "bybit", externalId: "t:123" };
  const creditRef = { origin: "bybit", externalId: "t:124" };
  const sent = await user.mutation(raw.post, {
    draft: { ...expense("First"), externalRefs: [sentRef] },
  });
  const firstPage = await user.query(api.ledger.month, { month: "2026-01" });
  const [first] = buildMovements(firstPage, storageScale);
  expect(reorderItems([first], [first.id])[0].locked).toBe(true);
  expect(candidateMatchOf(flowCandidateOf(first)!).synced).toBe(true);
  const accounts = await user.query(api.ledger.accounts, {});
  const accountId = accounts.find((a) => a.name === "First")!.id;
  const destinationId = accounts.find((a) => a.name === "Second")!.id;
  await expect(
    user.mutation(api.ledger.replace, {
      id: sent,
      expectedVersion: 1,
      operation: {
        kind: "expense",
        accountId,
        occurredOn: day,
        money: { amount: 100n, currency: "USD" },
        occurredAt: day + "T12:00:00Z",
      },
    }),
  ).rejects.toThrow("Synced time");
  const incoming = data(
    flowLines({
      source: "Second",
      kind: "income",
      money: { amount: 1, currency: "USD" },
      occurredOn: day,
      scaleOf: storageScale,
    }),
  );
  await user.mutation(raw.post, {
    draft: { ...incoming, externalRefs: [creditRef] },
  });
  const [pair] = (
    await user.query(api.ledger.transferSuggestions, { id: sent })
  ).matches;
  await user.mutation(api.ledger.confirmTransfer, {
    sentEntryId: pair.sent.entryId,
    receivedEntryId: pair.received.entryId,
    sentVersion: pair.sent.version,
    receivedVersion: pair.received.version,
  });
  await user.mutation(api.ledger.replace, {
    id: sent,
    expectedVersion: 2,
    operation: { kind: "details", note: "Payment" },
  });
  const { draft } = await t.run(({ db }) => readDraft(db, bobId, sent));
  const [movement] = buildMovements(
    await user.query(api.ledger.month, { month: "2026-01" }),
    storageScale,
  );
  expect(splitTransfer(draft).map((p) => p.externalRefs)).toEqual([
    [sentRef],
    [creditRef],
  ]);
  expect(
    draftsWithoutSource({ draft, movement }, accountId).map(
      (p) => p.externalRefs,
    ),
  ).toEqual([[creditRef]]);
  expect(
    draftsWithoutSource({ draft, movement }, destinationId).map(
      (p) => p.externalRefs,
    ),
  ).toEqual([[sentRef]]);
});
