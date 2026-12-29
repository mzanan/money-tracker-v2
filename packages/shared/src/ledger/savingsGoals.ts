const zero = BigInt(0);

type Money = { currency: string; amount: bigint };
type Account = {
  currencies: readonly string[];
  archived?: boolean;
  hold?: { purpose: string } | null;
};

export function goalFunds(
  account: Account,
  currency: string,
  balance: bigint | null,
  reserved: bigint,
) {
  const held = !!account.hold;
  const archived = account.archived ?? false;
  const source = { currency, balance, reserved, archived, held };
  if (balance === null) return { ...source, assignable: null, shortfall: null };
  const allowed =
    !account.currencies.length || account.currencies.includes(currency);
  const coverage = held || balance < zero ? zero : balance;
  const free = coverage - reserved;
  return {
    ...source,
    assignable: allowed && !archived && free > zero ? free : zero,
    shortfall: free < zero ? -free : zero,
  };
}

export function prepareGoal(
  allocations: readonly { money: Money }[],
  target: string,
  today: string,
) {
  const native = new Map<string, bigint>();
  for (const {
    money: { currency, amount },
  } of allocations)
    native.set(currency, (native.get(currency) ?? zero) + amount);
  const byCurrency = Array.from(native, ([currency, amount]) => ({
    currency,
    amount,
  })).sort((a, b) => a.currency.localeCompare(b.currency));
  const conversions = byCurrency
    .filter(({ currency }) => currency !== target)
    .map(({ currency, amount }) => ({
      currency,
      occurredOn: today,
      amounts: [amount],
    }));
  return { exact: native.get(target) ?? zero, conversions, byCurrency };
}
