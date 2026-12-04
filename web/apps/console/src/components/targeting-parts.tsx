import { Trans } from "@lingui/react/macro";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";

/**
 * A targeting card's title followed by the environment it applies to, so
 * no card can be read as applying to every environment.
 */
export function ScopedTitle({ title, environment }: { title: ReactNode; environment?: string }) {
  if (environment === undefined) return <>{title}</>;
  return (
    <>
      {title} <span className="font-normal text-muted-foreground">· {environment}</span>
    </>
  );
}

/**
 * A saved item the draft removed: struck through until the draft is
 * saved or discarded, with Undo putting it back where it was.
 */
export function RemovedItem({
  children,
  undoLabel,
  onUndo,
  disabled = false,
  className,
}: {
  children: ReactNode;
  /** The Undo button's accessible name, naming the item. */
  undoLabel: string;
  onUndo: () => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex min-w-0 items-center justify-between gap-3 rounded-md border border-dashed px-3 py-2 text-sm",
        className,
      )}
    >
      <span className="min-w-0 text-muted-foreground line-through">{children}</span>
      {disabled ? null : (
        <Button type="button" variant="ghost" size="sm" aria-label={undoLabel} onClick={onUndo}>
          <Trans>Undo</Trans>
        </Button>
      )}
    </div>
  );
}
