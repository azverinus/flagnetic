import type { ReactNode } from "react";

/** The square an icon stands in at the start of a row; what is beside it names the row in words. */
export function IconTile({ children }: { children: ReactNode }) {
  return (
    <span
      aria-hidden
      className="grid size-8 shrink-0 place-items-center rounded-lg border bg-background [&_svg]:size-4"
    >
      {children}
    </span>
  );
}
