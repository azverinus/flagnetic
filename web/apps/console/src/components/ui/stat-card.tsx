import { Link, type LinkProps } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { cn } from "@/lib/cn";

export type StatCardProps = {
  /** What is counted, such as "Flags". */
  label: ReactNode;
  /** The figure, formatted for the member's language. */
  value: ReactNode;
  /** A line under the figure, such as "4 temporary · 2 stale". */
  sub?: ReactNode;
  /** Where the figure's list is, making the whole card a link. */
  link?: Pick<LinkProps, "to" | "params" | "search">;
  className?: string;
};

/** One figure of a dashboard: its name, the number large, and a line under it. */
export function StatCard({ label, value, sub, link, className }: StatCardProps) {
  const body = (
    <>
      <span className="text-xs/4 text-muted-foreground">{label}</span>
      <span className="flex flex-col gap-1">
        <span className="text-3xl/9 font-semibold tracking-tight tabular-nums">{value}</span>
        {sub ? <span className="text-xs text-muted-foreground">{sub}</span> : null}
      </span>
    </>
  );
  const frame = cn(
    "flex min-h-32 min-w-0 flex-col justify-between gap-4 rounded-xl border bg-card p-5 text-card-foreground shadow-xs",
    className,
  );
  return link ? (
    <Link {...link} className={cn(frame, "transition-colors hover:bg-accent/40")}>
      {body}
    </Link>
  ) : (
    <div className={frame}>{body}</div>
  );
}
