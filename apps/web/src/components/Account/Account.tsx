"use client";

import { SignInButton, UserButton } from "@clerk/nextjs";

import { AccountCards } from "@/components/AccountCards/AccountCards";
import { Button } from "@/components/ui/button";

import { useAccount } from "./useAccount";

export function Account() {
  const account = useAccount();

  switch (account.status) {
    case "signedOut":
      return (
        <SignInButton mode="modal">
          <Button size="xl">Sign in with Google</Button>
        </SignInButton>
      );
    case "failed":
      return (
        <p className="text-destructive">
          Could not load your account. Reload to try again.
        </p>
      );
    case "ready":
      return (
        <>
          <div className="flex items-center gap-3">
            <UserButton />
            <div className="flex flex-col">
              <span className="font-medium">{account.me.name}</span>
              <span className="text-muted-foreground text-sm">
                {account.me.email}
              </span>
            </div>
          </div>
          <AccountCards key={account.me._id} />
        </>
      );
    case "offline":
      return (
        <p role="status" className="text-muted-foreground">
          Offline.
        </p>
      );
    case "loading":
      return <p className="text-muted-foreground">Loading…</p>;
  }
}
