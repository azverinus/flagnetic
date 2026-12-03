import { CircleAlertIcon, InfoIcon, TriangleAlertIcon } from "lucide-react";
import { type ReactNode, useId } from "react";

import { cn } from "@/lib/cn";

export type BannerProps = {
  /** Info for a plain notice, warning for something at risk, error for something that failed. */
  tone?: "info" | "warning" | "error";
  /** The one line that says what happened. */
  title: ReactNode;
  /** What it means and what to do, under the title. */
  children?: ReactNode;
  /** The way out, such as a button; several only where the member must choose. */
  action?: ReactNode;
  /**
   * "alert" for a banner that appears after the member acted, such as a
   * refused save, "status" for one that comes and goes while they read.
   * Without it the banner is a region named by its title, for a notice
   * that is part of the page.
   */
  role?: "alert" | "status";
  className?: string;
};

const icons = { info: InfoIcon, warning: TriangleAlertIcon, error: CircleAlertIcon } as const;

/**
 * A notice across a page or a card: an icon in the tone's colour, a title,
 * the text under it and the action. The colour is never the only sign:
 * the icon and the words carry the tone too.
 */
export function Banner({ tone = "info", title, children, action, role, className }: BannerProps) {
  const titleId = useId();
  const Icon = icons[tone];
  return (
    <section
      role={role}
      aria-labelledby={role ? undefined : titleId}
      className={cn(
        "flex items-start gap-3 rounded-lg border p-4 text-sm",
        tone === "info" && "bg-card",
        tone === "warning" && "border-state-risk/45 bg-state-risk/5",
        tone === "error" && "border-destructive/40 bg-destructive/5",
        className,
      )}
    >
      <Icon
        aria-hidden
        className={cn(
          "mt-0.5 size-4 shrink-0",
          tone === "info" && "text-muted-foreground",
          tone === "warning" && "text-state-risk",
          tone === "error" && "text-destructive",
        )}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <p id={titleId} className="font-medium">
          {title}
        </p>
        {children ? (
          <div className="flex min-w-0 flex-col gap-2 text-muted-foreground">{children}</div>
        ) : null}
        {action ? <div className="flex flex-wrap items-center gap-2">{action}</div> : null}
      </div>
    </section>
  );
}
