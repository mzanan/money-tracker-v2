export function convexUrl(): string {
  const url = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!url) throw new Error("NEXT_PUBLIC_CONVEX_URL is not set");
  return url;
}

export function convexOrigins(url: string): string[] {
  const { origin, host, protocol } = new URL(url);
  const socket = protocol === "https:" ? "wss:" : "ws:";
  return [origin, `${socket}//${host}`];
}
