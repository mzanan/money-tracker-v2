import { AmountWithCode } from "@/components/ui/AmountWithCode";
import type { AccountCardData } from "@/lib/accountCards";
import { cn } from "@/lib/utils";

export function AccountCard({
  card,
  hidden,
}: {
  card: AccountCardData;
  hidden: boolean;
}) {
  return (
    <li
      className={cn(
        "rounded-account-card w-account-card flex min-h-28 shrink-0 snap-start flex-col justify-between gap-3 px-5 py-4 wrap-anywhere lg:min-h-40 lg:w-52",
        card.tone,
      )}
    >
      <div>
        <h3 className="text-sm font-semibold">{card.name}</h3>
        {card.held && <p className="text-xs opacity-85">Held</p>}
      </div>
      <div className="space-y-2">
        {card.amounts.length === 0 && (
          <p className="text-sm">No balances yet</p>
        )}
        {card.amounts.map(({ amount, currency }) => (
          <p
            key={currency}
            className="text-3xl font-semibold tracking-tight tabular-nums lg:text-2xl"
          >
            <AmountWithCode
              amount={hidden ? "••••" : amount}
              code={currency}
              codeClassName="text-current text-[0.42em] font-normal opacity-85 lg:text-[0.5em]"
            />
          </p>
        ))}
      </div>
    </li>
  );
}
