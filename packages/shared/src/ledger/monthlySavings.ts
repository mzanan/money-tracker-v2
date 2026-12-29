import type { LedgerAccountKind, LedgerEntry } from "./constants";

type Entry = Pick<
  LedgerEntry,
  "transactionId" | "amount" | "role" | "occurredOn"
> & {
  kind: LedgerAccountKind;
  currency: string;
};

type Conversion = {
  currency: string;
  occurredOn: string;
  amounts: bigint[];
};

type SavingsQuote = { fromMinor: bigint; toMinor: bigint };
type CashFlow = { cash: Entry; countervalue?: Entry };

function cashFlows(lines: Entry[]): CashFlow[] {
  if (lines.some((l) => l.kind === "equity")) return [];
  const assets = lines.filter((l) => l.kind === "asset");
  const flows: CashFlow[] = assets
    .filter((l) => l.role === "fee")
    .map((cash) => ({ cash }));
  const separateFees = flows.length > 0;
  const counterparts = lines.filter(
    (l) =>
      (l.kind === "income" ||
        l.kind === "expense" ||
        (l.kind === "liability" && l.amount > 0n)) &&
      !(l.role === "fee" && separateFees),
  );
  if (!counterparts.length) return flows;

  const payments = assets.filter((l) => l.role === "amount");
  const [cash] = payments;
  if (!cash || payments.length !== 1) throw new Error("Invalid cash flow");
  const countervalue = counterparts.find((l) => l.currency !== cash.currency);
  if (countervalue) {
    if (
      counterparts.length !== 1 ||
      countervalue.kind === "liability" ||
      countervalue.role !== "amount" ||
      countervalue.amount * cash.amount >= 0n
    )
      throw new Error("Invalid countervalue");
  } else if (
    counterparts.reduce((sum, l) => sum + l.amount, cash.amount) !== 0n
  ) {
    throw new Error("Unbalanced cash flow");
  }
  flows.push({ cash, countervalue });
  return flows;
}

export function prepareSavings(entries: readonly Entry[], currency: string) {
  const groups = new Map<string, Entry[]>();
  for (const entry of entries) {
    const group = groups.get(entry.transactionId);
    if (group) group.push(entry);
    else groups.set(entry.transactionId, [entry]);
  }

  const native = new Map<string, bigint>();
  const conversions = new Map<string, Conversion>();
  let exact = 0n;
  for (const lines of groups.values()) {
    for (const { cash, countervalue } of cashFlows(lines)) {
      const { amount, currency: source, occurredOn } = cash;
      native.set(source, (native.get(source) ?? 0n) + amount);
      if (source === currency) exact += amount;
      else if (countervalue?.currency === currency)
        exact -= countervalue.amount;
      else {
        const key = source + ":" + occurredOn;
        const group = conversions.get(key);
        if (group) group.amounts.push(amount);
        else
          conversions.set(key, {
            currency: source,
            occurredOn,
            amounts: [amount],
          });
      }
    }
  }
  const byCurrency = Array.from(native, ([currency, amount]) => ({
    currency,
    amount,
  })).sort((a, b) => a.currency.localeCompare(b.currency));
  return { byCurrency, exact, conversions: [...conversions.values()] };
}

function convertMinor(amount: bigint, { fromMinor, toMinor }: SavingsQuote) {
  const magnitude = amount < 0n ? -amount : amount;
  const rounded = (magnitude * toMinor + fromMinor / 2n) / fromMinor;
  return amount < 0n ? -rounded : rounded;
}

export function savingsTotal(
  { byCurrency, exact, conversions }: ReturnType<typeof prepareSavings>,
  quotes: readonly (SavingsQuote | null)[],
) {
  if (!byCurrency.length)
    return { status: "empty" as const, total: null, missingRates: [] };
  const missingRates = [];
  let total = exact;
  for (const [index, conversion] of conversions.entries()) {
    const { currency, occurredOn, amounts } = conversion;
    const quote = quotes[index];
    if (!quote || quote.fromMinor <= 0n || quote.toMinor <= 0n) {
      missingRates.push({ currency, occurredOn });
      continue;
    }
    for (const amount of amounts) total += convertMinor(amount, quote);
  }
  if (missingRates.length)
    return { status: "missingRate" as const, total: null, missingRates };
  const status: "estimated" | "exact" = conversions.length
    ? "estimated"
    : "exact";
  return { status, total, missingRates };
}
