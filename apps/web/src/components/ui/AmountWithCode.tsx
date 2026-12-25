import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

export function AmountWithCode({
  amount,
  code,
  codeClassName,
}: {
  amount: ReactNode;
  code: string;
  codeClassName?: string;
}) {
  return (
    <>
      {amount}{" "}
      <span
        className={cn("text-muted-foreground tracking-normal", codeClassName)}
      >
        {code}
      </span>
    </>
  );
}
