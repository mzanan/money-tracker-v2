import { kindOfSource } from "./sources";
import {
  EXTERNAL_ID_PREFIX,
  isSyncedExternalId,
  LEG_IN_SUFFIX,
  LEG_OUT_SUFFIX,
} from "./externalIds";
import { flowLines, minorFlowLines, type Money } from "./builders";
import { sameMinorAmount } from "./amounts";
import { isOwnMovement, movementType, principalAssetLines } from "./movements";
import type { ExternalRef, LedgerDraft, PostingLine } from "./posting";
import type { ScaleOf } from "./scale";
import type { TransactionKind } from "./constants";
import type { FlowFields } from "./constants";
import type { Movement } from "./ledger";

export function isSyncedMovement(movement: Movement): boolean {
  return hasSyncedRef(movement);
}

export function timeEditLocked(movement: Movement): boolean {
  const days = new Set(movement.lines.map((line) => line.occurredOn));
  return movement.leg != null || isSyncedMovement(movement) || days.size > 1;
}

export function hasSyncedRef(
  movement: Pick<Movement, "externalRefs">,
): boolean {
  return movement.externalRefs.some(
    (ref) =>
      kindOfSource(ref.origin) === "api" && isSyncedExternalId(ref.externalId),
  );
}

export function isWithdrawalMovement(movement: Movement): boolean {
  return movement.lines.some((line) => line.role === "withdrawal");
}

export function isTransferMovement(movement: Movement): boolean {
  return isOwnMovement(movement);
}

export function singleDate(draft: LedgerDraft): string | null {
  const dates = new Set(draft.lines.map((line) => line.occurredOn));
  return dates.size === 1 ? [...dates][0]! : null;
}

export function withDate(draft: LedgerDraft, occurredOn: string): LedgerDraft {
  return {
    ...draft,
    occurredOn,
    lines: draft.lines.map((line) => ({ ...line, occurredOn })),
  };
}

function isPrincipalAsset(line: PostingLine): boolean {
  return (
    line.account.kind === "asset" &&
    (line.role === "amount" || line.role === "withdrawal")
  );
}

export function legDate(draft: LedgerDraft, source?: string): string {
  if (singleDate(draft) !== null || source === undefined) {
    return draft.occurredOn;
  }
  return (
    draft.lines.find(
      (line) => isPrincipalAsset(line) && line.account.key === source,
    )?.occurredOn ?? draft.occurredOn
  );
}

export function withLegDate(
  draft: LedgerDraft,
  source: string | undefined,
  occurredOn: string,
): LedgerDraft {
  if (singleDate(draft) !== null) return withDate(draft, occurredOn);
  const from = legDate(draft, source);
  const lines = draft.lines.map((line) =>
    line.occurredOn === from ? { ...line, occurredOn } : line,
  );
  const earliest = lines.reduce(
    (oldest, line) => (line.occurredOn < oldest ? line.occurredOn : oldest),
    lines[0]?.occurredOn ?? occurredOn,
  );
  return { ...draft, occurredOn: earliest, lines };
}

export function withSource(
  draft: LedgerDraft,
  from: string,
  to: string,
): LedgerDraft {
  return {
    ...draft,
    lines: draft.lines.map((line) =>
      line.account.kind === "asset" && line.account.key === from
        ? { ...line, account: { ...line.account, key: to } }
        : line,
    ),
  };
}

export function withFlow(
  draft: LedgerDraft,
  flow: {
    kind: TransactionKind;
    source: string;
    money: Money;
    occurredOn: string;
  },
  scaleOf: ScaleOf,
): LedgerDraft {
  const fees = priorFeeLines(draft).map((line) => ({
    ...line,
    occurredOn: flow.occurredOn,
  }));
  return {
    ...draft,
    occurredOn: flow.occurredOn,
    lines: [...flowLines({ ...flow, scaleOf }), ...fees],
  };
}

export function isBudgetShiftable(movement: Movement): boolean {
  return (
    isWithdrawalMovement(movement) ||
    (isOwnMovement(movement) && movementType(movement) !== "exchange")
  );
}

export function priorFeeLines(draft: LedgerDraft): PostingLine[] {
  return draft.lines.filter((line) => line.role === "fee");
}

export function feeOnlyDraft(
  draft: LedgerDraft,
  note: string,
): LedgerDraft | null {
  const lines = priorFeeLines(draft);
  return lines.length === 0
    ? null
    : {
        ...draft,
        note,
        comment: null,
        tags: [],
        recurringId: null,
        isFixed: null,
        budgetMonth: null,
        lines,
        externalRefs: [],
      };
}

export function mirrorRef(source: string, transactionId: string): ExternalRef {
  return {
    origin: source,
    externalId: `${EXTERNAL_ID_PREFIX.transfer}${transactionId}`,
  };
}

function isTransferBookkeepingRef(ref: ExternalRef): boolean {
  return (
    ref.externalId.startsWith(EXTERNAL_ID_PREFIX.transfer) ||
    ref.externalId.startsWith(EXTERNAL_ID_PREFIX.transferFee)
  );
}

interface StandaloneLeg {
  source: string;
  currency: string;
  minor: number;
  occurredOn: string;
}

function standaloneLegs(draft: LedgerDraft): StandaloneLeg[] {
  const mirrors = new Set(
    draft.externalRefs
      .filter((ref) => ref.externalId.startsWith(EXTERNAL_ID_PREFIX.transfer))
      .map((ref) => ref.origin),
  );
  const legs = new Map<string, StandaloneLeg>();
  for (const line of draft.lines) {
    if (
      line.account.kind !== "asset" ||
      line.role === "fee" ||
      mirrors.has(line.account.key)
    ) {
      continue;
    }
    const id = legKey(line.account.key, line.account.currency);
    const leg = legs.get(id) ?? {
      source: line.account.key,
      currency: line.account.currency,
      minor: 0,
      occurredOn: line.occurredOn,
    };
    leg.minor += line.amount;
    if (line.role === "amount" || line.role === "withdrawal") {
      leg.occurredOn = line.occurredOn;
    }
    legs.set(id, leg);
  }
  return [...legs.values()].filter((leg) => leg.minor !== 0);
}

function legIndexFor(ref: ExternalRef, legs: StandaloneLeg[]): number {
  const indexed = legs.map((leg, index) => ({ leg, index }));
  const side =
    ref.side ??
    (ref.externalId.endsWith(LEG_IN_SUFFIX)
      ? "received"
      : ref.externalId.endsWith(LEG_OUT_SUFFIX)
        ? "sent"
        : undefined);
  if (!ref.side && legs.length === 1) return 0;
  const legacy = ref.side
    ? []
    : indexed.filter(({ leg }) => leg.source === ref.origin);
  const candidates = legacy.length ? legacy : indexed;
  const matches = side
    ? candidates.filter(({ leg }) =>
        side === "sent" ? leg.minor < 0 : leg.minor > 0,
      )
    : candidates;
  if (matches.length !== 1) throw new Error("Ambiguous transfer reference");
  return matches[0]!.index;
}

function legKey(source: string, currency: string): string {
  return `${source}|${currency}`;
}

function feeLinesByLeg(
  draft: LedgerDraft,
  legs: StandaloneLeg[],
): PostingLine[][] {
  const byLeg: PostingLine[][] = legs.map(() => []);
  const fees = priorFeeLines(draft);
  const counters = fees.filter((line) => line.account.kind !== "asset");
  const used = new Set<PostingLine>();
  const legIndex = new Map(
    legs.map((leg, index) => [legKey(leg.source, leg.currency), index]),
  );
  for (const line of fees.filter((fee) => fee.account.kind === "asset")) {
    const counter = counters.find(
      (candidate) =>
        !used.has(candidate) &&
        candidate.occurredOn === line.occurredOn &&
        candidate.account.currency === line.account.currency &&
        candidate.amount === -line.amount,
    );
    if (!counter) {
      return legs.map((_, index) => (index === 0 ? fees : []));
    }
    used.add(counter);
    const index =
      legIndex.get(legKey(line.account.key, line.account.currency)) ??
      legs.findIndex((leg) => leg.source === line.account.key);
    byLeg[Math.max(index, 0)]!.push(line, counter);
  }
  const unpaired = counters.filter((line) => !used.has(line));
  if (unpaired.length > 0 && byLeg.length > 0) byLeg[0]!.push(...unpaired);
  return byLeg;
}

export function splitTransfer(draft: LedgerDraft): LedgerDraft[] {
  const legs = standaloneLegs(draft);
  const feesByLeg = feeLinesByLeg(draft, legs);
  const refs = draft.externalRefs.filter(
    (ref) => !isTransferBookkeepingRef(ref),
  );
  const refsByLeg = new Map<number, ExternalRef[]>();
  for (const ref of refs) {
    const index = legIndexFor(ref, legs);
    refsByLeg.set(index, [
      ...(refsByLeg.get(index) ?? []),
      { origin: ref.origin, externalId: ref.externalId },
    ]);
  }
  return legs.map((leg, index) => {
    const kind = leg.minor < 0 ? "expense" : "income";
    const extra =
      index === 0 ? {} : { comment: null, recurringId: null, isFixed: null };
    return {
      ...draft,
      ...extra,
      transitDestination: null,
      occurredOn: leg.occurredOn,
      budgetMonth:
        draft.budgetMonth === leg.occurredOn.slice(0, 7)
          ? null
          : draft.budgetMonth,
      lines: [
        ...minorFlowLines({
          kind,
          source: leg.source,
          currency: leg.currency,
          minor: Math.abs(leg.minor),
          occurredOn: leg.occurredOn,
        }),
        ...feesByLeg[index]!,
      ],
      externalRefs: refsByLeg.get(index) ?? [],
    };
  });
}

export function matchesPrincipalFlow(
  movement: Movement,
  requested: FlowFields,
  scaleOf: ScaleOf,
): boolean {
  return principalAssetLines(movement).some(
    (line) =>
      line.currency === requested.currency &&
      sameMinorAmount(
        Math.abs(line.amount),
        requested.amount,
        scaleOf(line.currency),
      ) &&
      (line.amount < 0 ? "expense" : "income") === requested.kind,
  );
}
