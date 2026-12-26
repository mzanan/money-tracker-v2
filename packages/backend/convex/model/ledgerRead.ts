import {
  buildRawMovements,
  splitLegsByDate,
} from "@money-tracker/shared/ledger/movements";
import { storageScale } from "@money-tracker/shared/ledger/currencies";
import type { MovementLeg } from "@money-tracker/shared/ledger/ledger";
import type { LedgerDraft } from "@money-tracker/shared/ledger/posting";
import { validDay } from "@money-tracker/shared/ledger/posting";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { aggregate, minor } from "./amounts";
import { currentVersion } from "./versions";
export type StoredDraft = LedgerDraft & { debtId?: Id<"ledgerAccounts"> };
type Db = QueryCtx["db"];
function checkMonth(month: string) {
  if (!validDay(month + "-01")) throw new Error("Invalid month");
}
export function transactionsIn(db: Db, userId: Id<"users">, month: string) {
  checkMonth(month);
  return db.query("ledgerTransactions").withIndex("by_user_day", (q) =>
    q
      .eq("userId", userId)
      .gte("occurredOn", month + "-01")
      .lte("occurredOn", month + "-31"),
  );
}
export function totalsIn(db: Db, userId: Id<"users">, month: string) {
  checkMonth(month);
  return db
    .query("accountMonthTotals")
    .withIndex("by_user_month", (q) =>
      q.eq("userId", userId).eq("month", month),
    );
}
export async function accountBalance(
  db: Db,
  userId: Id<"users">,
  accountId: Id<"ledgerAccounts">,
) {
  const rows = await db
    .query("accountMonthTotals")
    .withIndex("by_user_account_month", (q) =>
      q.eq("userId", userId).eq("accountId", accountId),
    )
    .collect();
  if (!rows.length) return null;
  return aggregate(rows.reduce((sum, row) => sum + row.sum, BigInt(0)));
}
export async function readBalances(db: Db, userId: Id<"users">) {
  const accounts = await db
    .query("ledgerAccounts")
    .withIndex("by_user_identity", (q) =>
      q.eq("userId", userId).eq("kind", "asset"),
    )
    .collect();
  const balances = await Promise.all(
    accounts.map(async (account) => {
      const balance = await accountBalance(db, userId, account._id);
      if (balance === null) return null;
      const accountId = db.normalizeId("accounts", account.key);
      if (!accountId) throw new Error("Asset without a visible account");
      return {
        accountId,
        ledgerAccountId: account._id,
        currency: account.currency,
        balance,
      };
    }),
  );
  return balances.filter((row) => row !== null);
}
type Tx = Id<"ledgerTransactions">;
type TransactionSource = Tx | Doc<"ledgerTransactions">;
async function loadEntries(db: Db, id: Tx, first?: Doc<"ledgerEntries">) {
  if (!first?.movementMonth)
    return db
      .query("ledgerEntries")
      .withIndex("by_transaction", (q) => q.eq("transactionId", id))
      .collect();
  const month = first.movementMonth;
  const [earlier, later] = await Promise.all([
    db
      .query("ledgerEntries")
      .withIndex("by_transaction_remaining", (q) =>
        q.eq("transactionId", id).lt("movementMonth", month),
      )
      .collect(),
    db
      .query("ledgerEntries")
      .withIndex("by_transaction_remaining", (q) =>
        q.eq("transactionId", id).gt("movementMonth", month),
      )
      .collect(),
  ]);
  return [first, ...earlier, ...later];
}

async function readRecord(
  db: Db,
  userId: Id<"users">,
  source: TransactionSource,
  first?: Doc<"ledgerEntries">,
) {
  const transaction =
    typeof source === "string"
      ? await db.get("ledgerTransactions", source)
      : source;
  if (!transaction || transaction.userId !== userId)
    throw new Error("Unknown transaction");
  const id = transaction._id;
  const [entries, refs] = await Promise.all([
    loadEntries(db, id, first),
    db
      .query("ledgerExternalIds")
      .withIndex("by_transaction", (q) => q.eq("transactionId", id))
      .collect(),
  ]);
  if (!entries.length) throw new Error("Missing entries");
  if (
    entries.some((e) => e.userId !== userId) ||
    refs.some((r) => r.userId !== userId)
  )
    throw new Error("Invalid transaction ownership");
  return {
    transaction: {
      id,
      ...(transaction.debtId && { debtId: transaction.debtId }),
      version: currentVersion(transaction),
      occurredOn: transaction.occurredOn,
      occurredAt: transaction.occurredAt,
      note: transaction.note,
      comment: transaction.comment,
      tags: transaction.tags,
      recurringId: transaction.recurringId,
      isFixed: transaction.isFixed,
      budgetMonth: transaction.budgetMonth,
      transitDestination: transaction.transitDestination ?? null,
    },
    entries: entries.map(
      ({
        _id: id,
        accountId,
        transactionId,
        amount,
        currency,
        role,
        occurredOn,
        legacyTxId,
      }) => ({
        id,
        accountId,
        transactionId,
        amount,
        currency,
        role,
        occurredOn,
        legacyTxId,
      }),
    ),
    externalRefs: refs.map(({ origin, externalId, side }) => ({
      origin,
      externalId,
      ...(side && { side }),
    })),
  };
}
type RecordRows = Awaited<ReturnType<typeof readRecord>>;

async function accountsFor(db: Db, userId: Id<"users">, records: RecordRows[]) {
  const ids = new Set(
    records.flatMap((r) => r.entries.map((e) => e.accountId)),
  );
  return Promise.all(
    [...ids].map(async (id) => {
      const account = await db.get("ledgerAccounts", id);
      if (!account || account.userId !== userId)
        throw new Error("Missing account");
      return {
        id,
        kind: account.kind,
        key: account.key,
        currency: account.currency,
      };
    }),
  );
}

export async function readDraft(
  db: Db,
  userId: Id<"users">,
  source: TransactionSource,
) {
  const row = await readRecord(db, userId, source);
  const accounts = await accountsFor(db, userId, [row]);
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const { id: transactionId, version, ...header } = row.transaction;
  const draft: StoredDraft = {
    ...header,
    externalRefs: row.externalRefs,
    lines: row.entries.map(
      ({ accountId, currency, amount, role, occurredOn, legacyTxId }) => {
        const account = byId.get(accountId);
        if (!account || account.currency !== currency)
          throw new Error("Invalid ledger account");
        return {
          account: { kind: account.kind, key: account.key, currency },
          amount: minor(amount),
          role,
          occurredOn,
          legacyTxId,
        };
      },
    ),
  };
  return {
    id: transactionId,
    expectedVersion: version,
    draft,
    entryId: row.entries[0].id,
    transitEntryId: row.entries.find(
      (entry) => byId.get(entry.accountId)?.kind === "transit",
    )?.id,
  };
}

function monthPart(
  row: RecordRows,
  month: string,
  accounts: Awaited<ReturnType<typeof accountsFor>>,
) {
  const entries = row.entries.filter((e) => e.occurredOn.slice(0, 7) === month);
  let leg: MovementLeg | null = null;
  let { occurredOn, budgetMonth } = row.transaction;
  if (entries.length !== row.entries.length) {
    const [full] = buildRawMovements(
      { movements: [row], accounts },
      storageScale,
    );
    const part = splitLegsByDate(full).find(
      (m) => m.occurredOn.slice(0, 7) === month,
    );
    if (part?.leg) ({ leg, occurredOn, budgetMonth } = part);
  }
  return {
    ...row,
    entries,
    occurredOn: entries[0].occurredOn,
    transaction: { ...row.transaction, leg, occurredOn, budgetMonth },
  };
}

export async function readMonth(
  db: Db,
  userId: Id<"users">,
  month: string,
  cursor: string | null = null,
) {
  checkMonth(month);
  const page = await db
    .query("ledgerEntries")
    .withIndex("by_user_movement_month", (q) =>
      q.eq("userId", userId).eq("movementMonth", month),
    )
    .paginate({ cursor, numItems: 8 });
  const records = await Promise.all(
    page.page.map((first) =>
      readRecord(db, userId, first.transactionId, first),
    ),
  );
  const accounts = await accountsFor(db, userId, records);
  return {
    accounts,
    movements: records.map((r) => monthPart(r, month, accounts)),
    nextCursor: page.isDone ? null : page.continueCursor,
  };
}

export function firstByMonth(lines: ReadonlyArray<{ occurredOn: string }>) {
  const first = new Map<string, number>();
  for (const [index, line] of lines.entries()) {
    const month = line.occurredOn.slice(0, 7);
    const prior = first.get(month);
    if (prior === undefined || line.occurredOn < lines[prior].occurredOn)
      first.set(month, index);
  }
  return first;
}
