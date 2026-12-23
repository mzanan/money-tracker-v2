import { fromZonedTime } from "date-fns-tz";

import { timeEditLocked } from "./edits";
import { ledgerTransactionId } from "./movements";

import type { Movement } from "./ledger";

const EDGE_STEP_MS = 60_000;
const DAY_MS = 86_400_000;

export interface DayReorderItem {
  id: string;
  locked: boolean;
  movement: Movement;
}

export function reorderItems(
  movements: ReadonlyArray<Movement>,
  ids: ReadonlyArray<string>,
): DayReorderItem[] {
  const byId = new Map(movements.map((movement) => [movement.id, movement]));
  return ids.flatMap((id) => {
    const movement = byId.get(id);
    return movement ? [{ id, locked: timeEditLocked(movement), movement }] : [];
  });
}

export function canReorderItems(items: ReadonlyArray<DayReorderItem>) {
  return items.length > 1 && items.some((item) => !item.locked);
}

export function transactionIdAt(
  movements: ReadonlyArray<Movement>,
  id: string | null,
): string | null {
  const movement = id ? movements.find((item) => item.id === id) : undefined;
  return movement ? ledgerTransactionId(movement) : null;
}

export function localDayBounds(
  day: string,
  timezone: string,
): { start: string; end: string } {
  const start = fromZonedTime(`${day}T00:00:00`, timezone).getTime();
  return {
    start: new Date(start).toISOString(),
    end: new Date(start + DAY_MS).toISOString(),
  };
}

function midpoint(aboveAt: string, belowAt: string): string | null {
  const above = Date.parse(aboveAt);
  const below = Date.parse(belowAt);
  if (aboveAt.includes(".") && belowAt.includes(".")) {
    if (above - below < 2) return null;
    return new Date(below + Math.floor((above - below) / 2)).toISOString();
  }
  const aboveSeconds = Math.floor(above / 1000);
  const belowSeconds = Math.floor(below / 1000);
  if (aboveSeconds - belowSeconds < 2) return null;
  const seconds = belowSeconds + Math.floor((aboveSeconds - belowSeconds) / 2);
  return new Date(seconds * 1000).toISOString();
}

export function timeBetween(
  aboveAt: string | null,
  belowAt: string | null,
  bounds: { start: string; end: string },
): string | null {
  if (aboveAt && belowAt) return midpoint(aboveAt, belowAt);
  const start = Date.parse(bounds.start);
  const end = Date.parse(bounds.end);
  if (belowAt) {
    const below = Date.parse(belowAt);
    const next = below + EDGE_STEP_MS;
    if (next < end || below >= end) return new Date(next).toISOString();
    return midpoint(bounds.end, belowAt);
  }
  if (aboveAt) {
    const above = Date.parse(aboveAt);
    const previous = above - EDGE_STEP_MS;
    if (previous >= start || above <= start) {
      return new Date(previous).toISOString();
    }
    return midpoint(aboveAt, bounds.start);
  }
  return null;
}
