import { useConvexConnectionState } from "convex/react";
import { useLayoutEffect, useRef, useState } from "react";

import type { accountCards } from "@/lib/accountCards";
import { balanceNotice } from "@/lib/balanceNotice";

export function useBalanceNotice(
  ready: boolean,
  accounts: Parameters<typeof accountCards>[0],
  balances: Parameters<typeof accountCards>[1],
) {
  const { isWebSocketConnected, connectionRetries, hasEverConnected } =
    useConvexConnectionState();
  const synced = isWebSocketConnected && connectionRetries === 0;
  const confirmedAt = useRef<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useLayoutEffect(() => {
    if (synced && ready) confirmedAt.current = Date.now();
  }, [synced, ready, accounts, balances]);

  useLayoutEffect(() => {
    if (synced || !ready) return;
    const tick = () =>
      setNotice(
        balanceNotice(isWebSocketConnected, confirmedAt.current, Date.now()),
      );
    tick();
    const timer = setInterval(tick, 10000);
    return () => clearInterval(timer);
  }, [synced, ready, isWebSocketConnected]);

  if (synced || (!hasEverConnected && !connectionRetries)) return null;
  return ready && notice
    ? notice
    : balanceNotice(isWebSocketConnected, null, 0);
}
