import { Account } from "@/components/Account/Account";
import { SITE_NAME } from "@/lib/site";

export default function HomePage() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-6">
      <h1 className="text-2xl font-semibold tracking-tight">{SITE_NAME}</h1>
      <Account />
    </main>
  );
}
