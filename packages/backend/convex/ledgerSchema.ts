import { defineTable } from "convex/server";
import { v } from "convex/values";
import {
  LEDGER_ACCOUNT_KINDS,
  LEDGER_ENTRY_ROLES,
} from "@money-tracker/shared/ledger/constants";
const kind = v.union(...LEDGER_ACCOUNT_KINDS.map((k) => v.literal(k)));
const role = v.union(...LEDGER_ENTRY_ROLES.map((k) => v.literal(k)));
const text = v.string(),
  nullable = v.union(text, v.null()),
  optional = v.optional(text);
const userId = v.id("users"),
  accountId = v.id("ledgerAccounts"),
  transactionId = v.id("ledgerTransactions");
const account = { kind, key: text, currency: text };
const external = {
  origin: text,
  externalId: text,
  side: v.optional(v.union(v.literal("sent"), v.literal("received"))),
};
const header = {
  occurredOn: text,
  occurredAt: text,
  note: nullable,
  comment: nullable,
  tags: v.array(text),
  recurringId: nullable,
  isFixed: v.union(v.boolean(), v.null()),
  budgetMonth: nullable,
  transitDestination: v.optional(nullable),
};
const line = {
  role,
  occurredOn: text,
  legacyTxId: nullable,
  amount: v.int64(),
};
export const draft = v.object({
  ...header,
  lines: v.array(v.object({ ...line, account: v.object(account) })),
  externalRefs: v.array(v.object(external)),
});
const scale = v.union(...[0, 1, 2, 3, 4, 5, 6, 7, 8].map((s) => v.literal(s)));
export const accountFields = {
  name: text,
  currencies: v.array(text),
  hold: v.optional(
    v.union(
      v.null(),
      v.object({
        purpose: v.union(v.literal("deposit"), v.literal("loan")),
        expectedOn: nullable,
      }),
    ),
  ),
};
export const money = v.object({ currency: text, amount: v.int64() });
const source = { accountId: v.id("accounts"), money };
const fee = v.optional(v.union(money, v.null()));
const metadata = {
  occurredOn: text,
  occurredAt: optional,
  note: optional,
  comment: optional,
  tags: v.optional(v.array(text)),
  budgetMonth: optional,
  isFixed: v.optional(v.boolean()),
};
export const flowOperation = v.object({
  ...metadata,
  ...source,
  kind: v.union(v.literal("expense"), v.literal("income")),
  countervalue: v.optional(money),
  fee,
});
export const operation = v.union(
  flowOperation,
  v.object({
    ...metadata,
    ...source,
    kind: v.literal("transfer"),
    destinationFee: v.optional(v.int64()),
    destinationId: v.id("accounts"),
    received: money,
    receivedOn: optional,
    fee,
  }),
  v.object({
    ...metadata,
    ...source,
    kind: v.literal("transfer"),
    destinationId: v.id("accounts"),
    receivedOn: v.null(),
    fee,
  }),
  v.object({
    ...metadata,
    ...source,
    kind: v.literal("withdrawal"),
    destinationId: v.id("accounts"),
    received: money,
    receivedOn: optional,
    fee,
  }),
  v.object({ ...metadata, ...source, kind: v.literal("opening") }),
);
export const edit = v.union(
  operation,
  v.object({
    kind: v.literal("details"),
    note: v.optional(nullable),
    comment: v.optional(nullable),
    tags: metadata.tags,
  }),
);
export const debtFields = {
  creditor: text,
  type: v.union(v.literal("personal"), v.literal("bank"), v.literal("card")),
  nextDueOn: nullable,
};
export const ledgerTables = {
  accounts: defineTable({
    userId,
    version: v.optional(v.number()),
    ...accountFields,
    archived: v.optional(v.boolean()),
    createdAt: v.number(),
  }).index("by_user", ["userId"]),
  ledgerAccounts: defineTable({
    userId,
    ...account,
    debt: v.optional(v.object({ ...debtFields, openedOn: text })),
    institution: optional,
    name: text,
    purpose: optional,
    expectedOn: optional,
    createdAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_user_identity", ["userId", "kind", "key", "currency"]),
  ledgerTransactions: defineTable({
    userId,
    version: v.optional(v.number()),
    ...header,
    debtId: v.optional(accountId),
    createdAt: v.number(),
    legacyId: optional,
  })
    .index("by_user_day", ["userId", "occurredOn"])
    .index("by_user_debt_day", ["userId", "debtId", "occurredOn"])
    .index("by_user_legacy", ["userId", "legacyId"]),
  ledgerEntries: defineTable({
    userId,
    transactionId,
    accountId,
    currency: text,
    movementMonth: nullable,
    ...line,
  })
    .index("by_transaction", ["transactionId"])
    .index("by_transaction_remaining", [
      "transactionId",
      "movementMonth",
      "occurredOn",
    ])
    .index("by_user_movement_month", ["userId", "movementMonth", "occurredOn"])
    .index("by_user_account_role", ["userId", "accountId", "role"])
    .index("by_user_account_day", ["userId", "accountId", "occurredOn"])
    .index("by_user_day", ["userId", "occurredOn"]),
  ledgerExternalIds: defineTable({ userId, ...external, transactionId })
    .index("by_user_origin_external", ["userId", "origin", "externalId"])
    .index("by_transaction", ["transactionId"]),
  ledgerSubmissions: defineTable({
    userId,
    submissionId: text,
    fingerprint: text,
    transactionId,
  }).index("by_user_submission", ["userId", "submissionId"]),
  ledgerRevisions: defineTable({
    userId,
    transactionId,
    snapshot: text,
    createdAt: v.number(),
  }).index("by_transaction", ["transactionId"]),
  accountMonthTotals: defineTable({
    userId,
    accountId,
    currency: text,
    month: text,
    sum: v.int64(),
    count: v.number(),
  })
    .index("by_user_account_month", ["userId", "accountId", "month"])
    .index("by_user_month", ["userId", "month"]),
  reconcileMarks: defineTable({ userId, month: text, markedAt: v.number() })
    .index("by_user_month", ["userId", "month"])
    .index("by_marked", ["markedAt"]),
  reconcileFindings: defineTable({
    userId,
    month: optional,
    check: text,
    detail: text,
    foundAt: v.number(),
    resolvedAt: v.optional(v.number()),
    lastSeen: v.optional(v.number()),
  })
    .index("by_user", ["userId"])
    .index("by_open_issue", [
      "userId",
      "month",
      "resolvedAt",
      "check",
      "detail",
    ]),
  cryptoAssets: defineTable({ code: text, name: text, scale }).index(
    "by_code",
    ["code"],
  ),
};
