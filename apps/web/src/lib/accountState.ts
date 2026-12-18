export type AccountState<User> =
  | { status: "loading" | "signedOut" | "failed" }
  | { status: "ready"; me: User };

export function accountState<User>({
  isLoading,
  isAuthenticated,
  failed,
  me,
}: {
  isLoading: boolean;
  isAuthenticated: boolean;
  failed: boolean;
  me: User | null | undefined;
}): AccountState<User> {
  if (isLoading) return { status: "loading" };
  if (!isAuthenticated) return { status: "signedOut" };
  if (failed) return { status: "failed" };
  return me ? { status: "ready", me } : { status: "loading" };
}
