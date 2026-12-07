import { Trans } from "@lingui/react/macro";
import type { ReactNode } from "react";

/**
 * The line between one way of proving who you are and the others, saying
 * "or" unless told more; a screen reader needs none.
 */
export function OrDivider({ children = <Trans>or</Trans> }: { children?: ReactNode }) {
  return (
    <p
      aria-hidden
      className="flex items-center gap-3 text-xs text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border"
    >
      {children}
    </p>
  );
}
