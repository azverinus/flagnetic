import { Plural, Trans } from "@lingui/react/macro";
import { CheckIcon, ChevronRightIcon } from "lucide-react";
import { type ReactNode, useId } from "react";

import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/cn";

/** The steps of one guide, closer together than the cards of a page. */
export function Guide({ children }: { children: ReactNode }) {
  return <div className="flex min-w-0 flex-col gap-2">{children}</div>;
}

export type GuideStepProps = {
  /** The step's number, which the other parts of the page call it by. */
  number: number;
  title: ReactNode;
  /** Whether the guide can be finished without it. */
  optional?: boolean;
  /** Whether everything the step asks for is set. */
  done: boolean;
  /** How many things the step still lacks, said while it is folded. */
  missing?: number;
  /** Whether the step holds edits not saved yet, said while it is folded. */
  unsaved?: boolean;
  /** One line of what is set, or of what the step is about, while it is folded. */
  summary: ReactNode;
  /** What the step is for, above its content. */
  description?: ReactNode;
  open: boolean;
  onToggle: () => void;
  /** The id of the heading's button, for the page to move the focus to the step. */
  headingId?: string;
  children: ReactNode;
};

/**
 * One step of a guide: a heading that folds and unfolds it, and its
 * content. Folded, it says on one line what is set, and what it lacks. The
 * content stays mounted while it is folded, so nothing typed is lost.
 */
export function GuideStep({
  number,
  title,
  optional = false,
  done,
  missing = 0,
  unsaved = false,
  summary,
  description,
  open,
  onToggle,
  headingId,
  children,
}: GuideStepProps) {
  const id = useId();
  return (
    <Card aria-labelledby={`${id}-title`} className="scroll-mt-4">
      <div
        className={cn(
          "relative flex min-w-0 items-center gap-4 rounded-xl px-5 py-4 transition-colors max-sm:gap-3 max-sm:px-4",
          !open && "hover:bg-accent/50",
        )}
      >
        <span
          aria-hidden
          className={cn(
            "grid size-7 shrink-0 place-items-center rounded-full border text-sm font-medium tabular-nums",
            done && "border-primary bg-primary text-primary-foreground",
          )}
        >
          {done ? <CheckIcon className="size-3.5" /> : number}
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h2 id={`${id}-title`} className="text-base/6 font-medium">
            <button
              id={headingId}
              type="button"
              aria-expanded={open}
              aria-controls={`${id}-content`}
              aria-describedby={open ? undefined : `${id}-summary`}
              onClick={onToggle}
              // Reaches over the whole heading, so a click anywhere on it folds.
              className="cursor-pointer text-left outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring after:rounded-xl"
            >
              {title}
            </button>
            {optional ? (
              <span className="text-sm font-normal text-muted-foreground">
                {" "}
                · <Trans>optional</Trans>
              </span>
            ) : null}
          </h2>
          {open ? null : (
            <p id={`${id}-summary`} className="min-w-0 text-sm wrap-anywhere text-muted-foreground">
              {summary}
            </p>
          )}
        </div>
        {open ? null : (
          <span className="flex shrink-0 flex-wrap justify-end gap-1.5">
            {unsaved ? (
              <Badge variant="muted">
                <Trans>Not saved</Trans>
              </Badge>
            ) : null}
            {missing > 0 ? (
              <Badge variant="warning">
                <Plural value={missing} one="# missing" other="# missing" />
              </Badge>
            ) : null}
          </span>
        )}
        <ChevronRightIcon
          aria-hidden
          className={cn(
            "size-4 shrink-0 text-muted-foreground transition-transform",
            open && "rotate-90",
          )}
        />
      </div>
      <div
        id={`${id}-content`}
        hidden={!open}
        className="flex min-w-0 flex-col gap-5 px-5 pb-5 max-sm:px-4 max-sm:pb-4 sm:pl-16"
      >
        {description ? <p className="-mt-2 text-sm text-muted-foreground">{description}</p> : null}
        {children}
      </div>
    </Card>
  );
}
