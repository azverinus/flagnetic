import { useLingui } from "@lingui/react/macro";
import { EllipsisIcon } from "lucide-react";
import { type ComponentProps, type ReactNode, useEffect, useRef } from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { IconTile } from "@/components/ui/icon-tile";
import { cn } from "@/lib/cn";

/**
 * The one place a screen's h1 is written: 24/28 at 600. A page header uses
 * it, and so does a signed-out card or a state (not found, gone) that has
 * no header of its own.
 */
export function PageTitle({ className, ...props }: ComponentProps<"h1">) {
  return <h1 {...props} className={cn("text-2xl/7 font-semibold", className)} />;
}

export type PageHeaderProps = {
  title: string;
  /** Above the title: the way up from this page, when it is not the shell's breadcrumb. */
  breadcrumb?: ReactNode;
  /** Before the title: the object's own mark, such as a provider's, which the title names in words. */
  icon?: ReactNode;
  /** Beside the title: one badge naming the object's state, such as Archived. */
  badge?: ReactNode;
  /**
   * Under the title, one line of facts about the object separated by dots:
   * its key with a copy button, its type, its owner, its tags. An absent
   * fact (null, undefined, false) is left out with its dot.
   */
  meta?: readonly ReactNode[];
  description?: ReactNode;
  /**
   * The page's buttons, the primary one last. At most one is filled; the
   * rest are outlined, and a destructive one is outlined too. With three
   * or more secondary actions, keep one or two here and put the rest in
   * `more`.
   */
  actions?: ReactNode;
  /**
   * Menu items (`DropdownMenuItem`) for the rarer actions, behind one
   * "More actions" button after `actions`. A destructive one belongs here
   * or outlined in `actions`, never filled.
   */
  more?: ReactNode;
  className?: string;
};

/**
 * The top of a page: breadcrumb, title and actions. A long title is cut
 * with an ellipsis, on a phone after its second line, and stays readable in full on hover and to a screen
 * reader; the actions wrap under the title on a narrow screen, every
 * button at one height, and at most one of them is filled.
 */
export function PageHeader({
  title,
  breadcrumb,
  icon,
  badge,
  meta,
  description,
  actions,
  more,
  className,
}: PageHeaderProps) {
  const { t } = useLingui();
  const bar = useRef<HTMLDivElement>(null);
  const facts = (meta ?? []).filter(
    (fact) => fact !== null && fact !== undefined && fact !== false && fact !== "",
  );
  useEffect(() => {
    if (import.meta.env.PROD) return;
    const filled = bar.current?.querySelectorAll('[data-variant="default"]').length ?? 0;
    if (filled > 1) {
      console.error(`PageHeader "${title}" has ${filled} filled buttons; at most one is allowed.`);
    }
    // A destructive action in a header is outlined or in the menu, so it is
    // never the loudest thing on the page.
    if (bar.current?.querySelector('[data-variant="destructiveFilled"]')) {
      console.error(`PageHeader "${title}" has a filled destructive button; outline it.`);
    }
  });
  return (
    <header className={cn("flex min-w-0 flex-col gap-2", className)}>
      {breadcrumb}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        {/* The title starts 16rem wide, its badge included, so on a phone
            the actions wrap under it rather than squeezing it to a stub. */}
        <div className="flex min-w-0 flex-[1_1_16rem] items-center gap-2">
          {icon ? <IconTile large>{icon}</IconTile> : null}
          <PageTitle
            className="min-w-0 max-sm:line-clamp-2 max-sm:wrap-anywhere sm:truncate"
            title={title}
          >
            {title}
          </PageTitle>
          {badge ? <span className="shrink-0">{badge}</span> : null}
        </div>
        {actions || more ? (
          <div ref={bar} className="flex flex-wrap items-center gap-2 [&>*]:h-8">
            {actions}
            {more ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="icon" aria-label={t`More actions`}>
                    <EllipsisIcon aria-hidden />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">{more}</DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </div>
        ) : null}
      </div>
      {facts.length > 0 ? (
        // A div rather than a paragraph: a fact may be a list, such as a
        // flag's tags, which a paragraph cannot hold.
        <div
          data-slot="page-header-facts"
          className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground"
        >
          {/* Each separator is held to the fact after it, so a line that
              wraps starts a fact with its dot rather than ending on one. */}
          {facts.map((fact, index) => (
            <span key={index} className="flex min-w-0 items-center gap-2 whitespace-nowrap">
              {index > 0 ? (
                <span aria-hidden className="size-1 shrink-0 rounded-full bg-muted-foreground/60" />
              ) : null}
              <span className="flex min-w-0 items-center gap-1.5 whitespace-normal">{fact}</span>
            </span>
          ))}
        </div>
      ) : null}
      {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
    </header>
  );
}
