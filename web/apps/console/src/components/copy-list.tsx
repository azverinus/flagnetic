import { Trans, useLingui } from "@lingui/react/macro";
import { CheckIcon, CopyIcon } from "lucide-react";
import { type ReactNode, useEffect, useId, useState } from "react";

import { Button } from "@/components/ui/button";

/**
 * Values to enter into another system's form, each beside the name that
 * form gives its field, as `CopyRow`s.
 */
export function CopyList({ children }: { children: ReactNode }) {
  return <div className="flex flex-col divide-y rounded-md border bg-muted/40">{children}</div>;
}

/** How long the button says that the value was copied. */
const copiedFor = 2_000;

/**
 * One value of a `CopyList`: shown whole, selectable, with a button that
 * puts it on the clipboard and says so. A browser that refuses the
 * clipboard leaves the member the value on the screen.
 */
export function CopyRow({ label, value }: { label: string; value: string }) {
  const { t } = useLingui();
  const id = useId();
  const [copy, setCopy] = useState<"idle" | "copied" | "refused">("idle");
  useEffect(() => {
    if (copy !== "copied") return;
    const timer = setTimeout(() => setCopy("idle"), copiedFor);
    return () => clearTimeout(timer);
  }, [copy]);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-2 text-sm">
      <span id={id} className="w-44 shrink-0 text-muted-foreground max-sm:w-full">
        {label}
      </span>
      <code
        aria-labelledby={id}
        className="min-w-0 flex-1 font-mono text-xs wrap-anywhere select-all"
      >
        {value}
      </code>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label={t`Copy ${label}`}
        onClick={() => {
          navigator.clipboard.writeText(value).then(
            () => setCopy("copied"),
            () => setCopy("refused"),
          );
        }}
      >
        {copy === "copied" ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
        {copy === "copied" ? <Trans>Copied</Trans> : <Trans>Copy</Trans>}
      </Button>
      <span role="status" className={copy === "refused" ? "w-full text-xs" : "sr-only"}>
        {copy === "copied" ? <Trans>Copied to the clipboard.</Trans> : null}
        {copy === "refused" ? (
          <Trans>The browser refused the clipboard. Select the value and copy it by hand.</Trans>
        ) : null}
      </span>
    </div>
  );
}
