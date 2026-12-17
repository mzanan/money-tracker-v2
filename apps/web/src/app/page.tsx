import { SITE_NAME } from "@/lib/site";

export default function HomePage() {
  return (
    <main className="flex min-h-dvh items-center justify-center">
      <h1 className="text-2xl font-semibold tracking-tight">{SITE_NAME}</h1>
    </main>
  );
}
