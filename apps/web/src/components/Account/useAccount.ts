import { useAuth } from "@clerk/nextjs";
import { api } from "@money-tracker/backend/api";
import {
  useConvexAuth,
  useConvexConnectionState,
  useMutation,
  useQuery,
} from "convex/react";
import { useEffect, useState } from "react";

import { accountState } from "@/lib/accountState";

export function useAccount() {
  const { sessionId } = useAuth();
  const { isAuthenticated, isLoading } = useConvexAuth();
  const { isWebSocketConnected, connectionRetries } =
    useConvexConnectionState();
  const signIn = useMutation(api.users.signIn);
  const [readySession, setReadySession] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!sessionId || !isAuthenticated) return;
    let active = true;
    signIn({})
      .then(() => active && setReadySession(sessionId))
      .catch(() => active && setFailed(true));
    return () => {
      active = false;
      setReadySession(null);
      setFailed(false);
    };
  }, [isAuthenticated, sessionId, signIn]);

  const ready = !!sessionId && sessionId === readySession;
  const me = useQuery(api.users.me, ready ? {} : "skip");
  const state = accountState({ isLoading, isAuthenticated, failed, me });
  if (
    state.status === "loading" &&
    !isWebSocketConnected &&
    connectionRetries > 0
  )
    return { status: "offline" } as const;
  return state;
}
