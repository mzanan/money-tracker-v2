export function convexUrl(): string {
  const url = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!url) throw new Error("NEXT_PUBLIC_CONVEX_URL is not set");
  return url;
}

export function convexOrigins(url: string): string[] {
  const { host } = new URL(url);
  return [`https://${host}`, `wss://${host}`];
}
