"use client";

import { SignInButton, UserButton } from "@clerk/nextjs";

import { Button } from "@/components/ui/button";

import { useAccount } from "./useAccount";

export function Account() {
  const { isLoading, isAuthenticated, failed, me } = useAccount();

  if (isLoading) return <p className="text-muted-foreground">Loading…</p>;

  if (!isAuthenticated) {
    return (
      <SignInButton mode="modal">
        <Button>Sign in with Google</Button>
      </SignInButton>
    );
  }

  if (failed) {
    return (
      <p className="text-destructive">
        Could not load your account. Reload to try again.
      </p>
    );
  }

  if (!me) return <p className="text-muted-foreground">Loading…</p>;

  return (
    <div className="flex items-center gap-3">
      <UserButton />
      <div className="flex flex-col">
        <span className="font-medium">{me.name}</span>
        <span className="text-muted-foreground text-sm">{me.email}</span>
      </div>
    </div>
  );
}
