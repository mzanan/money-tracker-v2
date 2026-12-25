import { api } from "@money-tracker/backend/api";
import { useQueries } from "convex/react";
import { useState } from "react";

import { accountCards } from "@/lib/accountCards";

import { useBalanceNotice } from "./useBalanceNotice";

const queries = {
  accounts: { query: api.ledger.accounts, args: {} },
  balances: { query: api.ledger.balances, args: {} },
};

export function useAccountCards() {
  const { accounts, balances } = useQueries(queries);
  const [hidden, setHidden] = useState(false);
  const state = accountCards(accounts, balances);
  const notice = useBalanceNotice(state.status === "ready", accounts, balances);
  return {
    state,
    notice,
    hidden,
    toggle: () => setHidden((value) => !value),
  };
}
