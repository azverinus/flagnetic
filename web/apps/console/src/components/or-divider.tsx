import { Trans } from "@lingui/react/macro";

/** The line between one way of proving who you are and the others; a screen reader needs none. */
export function OrDivider() {
  return (
    <p
      aria-hidden
      className="flex items-center gap-3 text-xs text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border"
    >
      <Trans>or</Trans>
    </p>
  );
}
