import { EyeIcon, EyeOffIcon } from "lucide-react";

import { Button } from "@/components/ui/button";

import { AccountCard } from "./AccountCard";
import { useAccountCards } from "./useAccountCards";

export function AccountCards() {
  const { state, notice, hidden, toggle } = useAccountCards();
  if (state.status === "failed")
    return (
      <p role="alert" className="text-destructive">
        Could not load accounts and balances. Reload to try again.
      </p>
    );
  if (state.status === "loading")
    return (
      <p role="status" className="text-muted-foreground">
        {notice ?? "Loading accounts…"}
      </p>
    );
  if (!state.cards.length)
    return (
      <p role="status" className="text-muted-foreground">
        {notice ?? "No accounts yet"}
      </p>
    );
  return (
    <section className="w-full max-w-5xl px-4" aria-label="Accounts">
      <div className="flex items-center gap-1">
        <h2 className="font-semibold">Accounts</h2>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={toggle}
          aria-label={hidden ? "Show amounts" : "Hide amounts"}
        >
          {hidden ? <EyeOffIcon /> : <EyeIcon />}
        </Button>
      </div>
      {notice && (
        <p role="status" className="text-muted-foreground text-sm">
          {notice}
        </p>
      )}
      <ul className="flex snap-x snap-mandatory gap-3 overflow-x-auto py-2 lg:snap-none">
        {state.cards.map((card) => (
          <AccountCard key={card.id} card={card} hidden={hidden} />
        ))}
      </ul>
    </section>
  );
}
