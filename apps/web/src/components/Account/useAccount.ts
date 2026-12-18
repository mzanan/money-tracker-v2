"use client";

import { api } from "@money-tracker/backend/api";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { useEffect, useState } from "react";

import { accountState } from "@/lib/accountState";

export function useAccount() {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const signIn = useMutation(api.users.signIn);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!isAuthenticated) return;
    let active = true;
    signIn({})
      .then(() => active && setReady(true))
      .catch(() => active && setFailed(true));
    return () => {
      active = false;
      setReady(false);
      setFailed(false);
    };
  }, [isAuthenticated, signIn]);

  const me = useQuery(api.users.me, ready ? {} : "skip");
  return accountState({ isLoading, isAuthenticated, failed, me });
}
