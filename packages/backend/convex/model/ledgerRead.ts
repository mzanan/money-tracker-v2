import {
  buildRawMovements,
  splitLegsByDate,
} from "@money-tracker/shared/ledger/movements";
import {
  CURRENCY_CODES,
  storageScale,
  isSupportedCurrency,
} from "@money-tracker/shared/ledger/currencies";
import {
  prepareSavings,
  savingsTotal,
  valueSavings,
} from "@money-tracker/shared/ledger/monthlySavings";
import { prepareGoal } from "@money-tracker/shared/ledger/savingsGoals";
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
export function entriesIn(db: Db, userId: Id<"users">, month: string) {
  checkMonth(month);
  return db.query("ledgerEntries").withIndex("by_user_day", (q) =>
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
export function accountMonths(
  db: Db,
  userId: Id<"users">,
  accountId: Id<"ledgerAccounts">,
  throughMonth?: string,
) {
  return db
    .query("accountMonthTotals")
    .withIndex("by_user_account_month", (q) => {
      const range = q.eq("userId", userId).eq("accountId", accountId);
      return throughMonth ? range.lte("month", throughMonth) : range;
    });
}

export async function accountSum(
  db: Db,
  userId: Id<"users">,
  accountId: Id<"ledgerAccounts">,
  throughMonth?: string,
) {
  const rows = await accountMonths(
    db,
    userId,
    accountId,
    throughMonth,
  ).collect();
  if (!rows.length) return null;
  return rows.reduce((sum, row) => sum + row.sum, BigInt(0));
}

export async function accountBalance(
  db: Db,
  userId: Id<"users">,
  accountId: Id<"ledgerAccounts">,
) {
  const sum = await accountSum(db, userId, accountId);
  return sum === null ? null : aggregate(sum);
}

async function balancesByAccount(
  db: Db,
  userId: Id<"users">,
  throughMonth?: string,
) {
  const sums = new Map<Id<"ledgerAccounts">, bigint>();
  const totals = db.query("accountMonthTotals");
  const rows = throughMonth
    ? totals.withIndex("by_user_month", (q) =>
        q.eq("userId", userId).lte("month", throughMonth),
      )
    : totals.withIndex("by_user_account_month", (q) => q.eq("userId", userId));
  for await (const { accountId, sum } of rows)
    sums.set(accountId, (sums.get(accountId) ?? BigInt(0)) + sum);
  return sums;
}

type Source = { accountId: Id<"accounts">; currency: string };
export function assetAccounts(db: Db, userId: Id<"users">, source?: Source) {
  return db
    .query("ledgerAccounts")
    .withIndex("by_user_identity", (q) => {
      const assets = q.eq("userId", userId).eq("kind", "asset");
      return source
        ? assets.eq("key", source.accountId).eq("currency", source.currency)
        : assets;
    })
    .collect();
}

export function assetBalance(
  db: Db,
  account: Doc<"ledgerAccounts">,
  balance: bigint,
) {
  const accountId = db.normalizeId("accounts", account.key);
  if (!accountId) throw new Error("Asset without a visible account");
  return {
    accountId,
    ledgerAccountId: account._id,
    currency: account.currency,
    balance,
  };
}

export async function readBalances(
  db: Db,
  userId: Id<"users">,
  selection?: Source | { meta: QueryCtx["meta"]; throughMonth?: string },
) {
  const source = selection && "accountId" in selection ? selection : undefined;
  const throughMonth =
    selection && "throughMonth" in selection
      ? selection.throughMonth
      : undefined;
  const accounts = await assetAccounts(db, userId, source);
  const quoteReads = throughMonth ? CURRENCY_CODES.length * 2 : 0;
  const grouped =
    selection &&
    "meta" in selection &&
    accounts.length + quoteReads >
      (await selection.meta.getTransactionMetrics()).databaseQueries.remaining
      ? await balancesByAccount(db, userId, throughMonth)
      : null;
  const balances = await Promise.all(
    accounts.map(async (account) => {
      const balance = grouped
        ? (grouped.get(account._id) ?? null)
        : await accountSum(db, userId, account._id, throughMonth);
      if (balance === null) return null;
      return assetBalance(
        db,
        account,
        throughMonth ? balance : aggregate(balance),
      );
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
type AccountEntry = Pick<Doc<"ledgerEntries">, "accountId" | "currency">;

function ledgerAccount({
  _id: id,
  kind,
  key,
  currency,
}: Doc<"ledgerAccounts">) {
  return { id, kind, key, currency };
}

async function accountsFor(
  db: Db,
  userId: Id<"users">,
  entries: AccountEntry[],
) {
  const ids = new Set(entries.map((e) => e.accountId));
  return Promise.all(
    [...ids].map(async (id) => {
      const account = await db.get("ledgerAccounts", id);
      if (!account || account.userId !== userId)
        throw new Error("Missing account");
      return ledgerAccount(account);
    }),
  );
}

function accountResolver(accounts: Awaited<ReturnType<typeof accountsFor>>) {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  return ({ accountId, currency }: AccountEntry) => {
    const account = byId.get(accountId);
    if (!account) throw new Error("Missing account");
    if (account.currency !== currency)
      throw new Error("Invalid ledger account");
    return account;
  };
}

const monthlyScanBudget = 16_000;
const accountLookupBudget = 1_024;

async function savingsSource(db: Db, userId: Id<"users">, month: string) {
  const totals = await totalsIn(db, userId, month).collect();
  const entryCount = totals.reduce((sum, row) => sum + row.count, 0);
  async function catalog() {
    const rows = await db
      .query("ledgerAccounts")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    return rows.map(ledgerAccount);
  }
  const entries =
    entryCount <= monthlyScanBudget
      ? await entriesIn(db, userId, month).collect()
      : null;
  const accounts =
    totals.length > accountLookupBudget
      ? await catalog()
      : await accountsFor(db, userId, entries ?? totals);
  if (entries) return { entries, accounts };
  const resolve = accountResolver(accounts);
  const counts = new Map(totals.map((row) => [resolve(row).id, row.count]));
  const relevant = accounts.filter(
    (account) => counts.has(account.id) && account.kind !== "bridge",
  );
  const groups = await Promise.all(
    relevant.map(async ({ id: accountId }) => {
      const rows = await db
        .query("ledgerEntries")
        .withIndex("by_user_account_day", (q) =>
          q
            .eq("userId", userId)
            .eq("accountId", accountId)
            .gte("occurredOn", month + "-01")
            .lte("occurredOn", month + "-31"),
        )
        .collect();
      if (rows.length !== counts.get(accountId))
        throw new Error("Inconsistent monthly entries");
      return rows;
    }),
  );
  return { entries: groups.flat(), accounts };
}

async function savingsQuote(
  db: Db,
  from: string,
  to: string,
  day: string,
  purpose: "month" | "goal" = "month",
) {
  const [base, quote] = from < to ? [from, to] : [to, from];
  let before: string | undefined;
  while (true) {
    const [rate, previous] = await db
      .query("fxQuotes")
      .withIndex("by_pair_day", (q) => {
        const pair = q.eq("base", base).eq("quote", quote);
        return before === undefined
          ? pair.lte("day", day)
          : pair.lt("day", before);
      })
      .order("desc")
      .take(2);
    if (!rate) return null;
    if (
      validDay(rate.day) &&
      rate.day !== previous?.day &&
      rate.baseMinor > BigInt(0) &&
      rate.quoteMinor > BigInt(0)
    ) {
      const [fromMinor, toMinor] =
        from === base
          ? [rate.baseMinor, rate.quoteMinor]
          : [rate.quoteMinor, rate.baseMinor];
      return { fromMinor, toMinor, dates: [{ from, to, day: rate.day }] };
    }
    if (purpose === "month") return null;
    before = rate.day;
  }
}

function goalRateReader(db: Db, today: string) {
  const rates = new Map<string, ReturnType<typeof savingsQuote>>();
  function pair(from: string, to: string) {
    const key = from + ":" + to;
    const cached = rates.get(key);
    if (cached) return cached;
    const pending = savingsQuote(db, from, to, today, "goal");
    rates.set(key, pending);
    return pending;
  }
  return async (from: string, to: string) => {
    const direct = await pair(from, to);
    if (from === "USD" || to === "USD" || direct?.dates[0].day === today)
      return direct;
    const [left, right] = await Promise.all([
      pair(from, "USD"),
      pair("USD", to),
    ]);
    if (!left || !right) return direct;
    const dates = [...left.dates, ...right.dates];
    if (direct && dates.some(({ day }) => day <= direct.dates[0].day))
      return direct;
    return {
      fromMinor: left.fromMinor * right.fromMinor,
      toMinor: left.toMinor * right.toMinor,
      dates,
    };
  };
}

export function nullableAmount(value: bigint | null) {
  return value === null || BigInt.asIntN(64, value) !== value ? null : value;
}

export function valuationReader(db: Db, today: string) {
  const rate = goalRateReader(db, today);
  return async (target: string, amounts: Parameters<typeof prepareGoal>[0]) => {
    const prepared = prepareGoal(amounts, target, today);
    const { exact, conversions } = prepared;
    const quotes = await Promise.all(
      conversions.map(({ currency }) => rate(currency, target)),
    );
    const result = valueSavings(exact, conversions, quotes);
    const dates = quotes.flatMap((quote) => quote?.dates ?? []);
    const quoteDates = [
      ...new Map(dates.map((d) => [d.from + ":" + d.to, d])).values(),
    ];
    const byCurrency = prepared.byCurrency.map(({ currency, amount }) => ({
      currency,
      amount: nullableAmount(amount),
    }));
    const converted = nullableAmount(result.total);
    const overflow =
      (result.total !== null && converted === null) ||
      byCurrency.some((row) => row.amount === null);
    const stale =
      result.status === "estimated" &&
      quoteDates.some(({ day }) => day < today);
    const status = overflow
      ? ("outOfRange" as const)
      : stale
        ? ("stale" as const)
        : result.status;
    return {
      byCurrency,
      valuation: {
        status,
        total: overflow ? null : converted,
        quoteDates,
        missingRates: result.missingRates,
      },
    };
  };
}

export async function readMonthlySavings(
  db: Db,
  userId: Id<"users">,
  { month, currency }: { month: string; currency: string },
) {
  if (!isSupportedCurrency(currency)) throw new Error("Invalid currency");
  const { entries, accounts } = await savingsSource(db, userId, month);
  const resolve = accountResolver(accounts);
  const savings = prepareSavings(
    entries.map((entry) => ({ ...entry, kind: resolve(entry).kind })),
    currency,
  );
  const quotes = await Promise.all(
    savings.conversions.map((c) =>
      savingsQuote(db, c.currency, currency, c.occurredOn),
    ),
  );
  const result = savingsTotal(savings, quotes);
  return {
    month,
    currency,
    ...result,
    total: result.total === null ? null : aggregate(result.total),
    byCurrency: savings.byCurrency.map(({ currency, amount }) => ({
      currency,
      amount: aggregate(amount),
    })),
  };
}

export async function readDraft(
  db: Db,
  userId: Id<"users">,
  source: TransactionSource,
) {
  const row = await readRecord(db, userId, source);
  const resolve = accountResolver(await accountsFor(db, userId, row.entries));
  const { id: transactionId, version, ...header } = row.transaction;
  const draft: StoredDraft = {
    ...header,
    externalRefs: row.externalRefs,
    lines: row.entries.map((entry) => {
      const { currency, amount, role, occurredOn, legacyTxId } = entry;
      const account = resolve(entry);
      return {
        account: { kind: account.kind, key: account.key, currency },
        amount: minor(amount),
        role,
        occurredOn,
        legacyTxId,
      };
    }),
  };
  return {
    id: transactionId,
    expectedVersion: version,
    draft,
    entryId: row.entries[0].id,
    transitEntryId: row.entries.find(
      (entry) => resolve(entry).kind === "transit",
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
  const accounts = await accountsFor(
    db,
    userId,
    records.flatMap((r) => r.entries),
  );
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
