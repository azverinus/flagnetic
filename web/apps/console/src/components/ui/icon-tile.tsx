import type { ReactNode } from "react";

import { cn } from "@/lib/cn";

/**
 * The square an icon stands in at the start of a row, or larger before a
 * page's title; what is beside it names the row or the page in words.
 */
export function IconTile({ large = false, children }: { large?: boolean; children: ReactNode }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid shrink-0 place-items-center rounded-lg border bg-background",
        large ? "size-10 [&_svg]:size-5" : "size-8 [&_svg]:size-4",
      )}
    >
      {children}
    </span>
  );
}
