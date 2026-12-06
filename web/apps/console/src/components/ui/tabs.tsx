import { useLingui } from "@lingui/react/macro";
import { Link, type LinkProps, useNavigate, useSearch } from "@tanstack/react-router";
import { Tabs as TabsPrimitive } from "radix-ui";
import type { ReactNode } from "react";

import { formatNumber } from "@/i18n/format";
import { cn } from "@/lib/cn";

/**
 * The pill the tabs sit in: one row as wide as its tabs, scrolling
 * sideways if it must, and on a phone wrapping onto a second row instead,
 * so no tab is cut mid-word at the screen's edge.
 */
export const tabListClassName =
  "flex h-10 w-max items-center gap-1 rounded-lg bg-muted p-1 max-sm:h-auto max-sm:w-auto max-sm:flex-wrap";

/** One tab: muted until open, then lifted onto the page's surface. */
export const tabClassName =
  "inline-flex h-8 items-center rounded-md px-3 text-sm font-medium whitespace-nowrap text-foreground/60 transition-colors hover:text-foreground data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-sm aria-[current=page]:bg-background aria-[current=page]:text-foreground aria-[current=page]:shadow-sm dark:data-[state=active]:bg-foreground/10 dark:aria-[current=page]:bg-foreground/10";

export type Tab = {
  /** The value the search parameter takes for this tab. */
  value: string;
  label: ReactNode;
  content: ReactNode;
};

export type TabsProps = {
  /**
   * The search parameter that holds the open tab, so a link opens it.
   * Switching replaces the history entry, so Back leaves the page rather
   * than stepping through its tabs.
   */
  param?: string;
  tabs: readonly Tab[];
  /** What the row of tabs is called for a screen reader. */
  label: string;
  className?: string;
  /**
   * The open tab and how to open another, for a screen whose tabs are not
   * one search parameter, such as a flag's environments beside its
   * history; `param` is then unused.
   */
  value?: string;
  onValueChange?: (value: string) => void;
};

/**
 * Tabs whose open tab is a search parameter of the address. The first tab
 * is open when the parameter is absent or names no tab, and opening it
 * removes the parameter, so the plain address is the first tab. The row
 * scrolls sideways rather than widen the page; the open tab is lifted
 * out of a muted pill. Arrow keys move between tabs, as screen readers announce them.
 */
export function Tabs({
  param = "tab",
  tabs,
  label,
  className,
  value: controlled,
  onValueChange,
}: TabsProps) {
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const navigate = useNavigate();
  const first = tabs[0]?.value ?? "";
  const asked = controlled ?? search[param];
  const value = tabs.some((tab) => tab.value === asked) ? (asked as string) : first;

  return (
    <TabsPrimitive.Root
      value={value}
      onValueChange={(next) => {
        if (onValueChange) {
          onValueChange(next);
          return;
        }
        void navigate({
          to: ".",
          search: (prev: Record<string, unknown>) => ({
            ...prev,
            [param]: next === first ? undefined : next,
          }),
          replace: true,
        } as never);
      }}
      className={cn("flex min-w-0 flex-col gap-4", className)}
    >
      <div className="min-w-0 overflow-x-auto">
        <TabsPrimitive.List aria-label={label} className={tabListClassName}>
          {tabs.map((tab) => (
            <TabsPrimitive.Trigger key={tab.value} value={tab.value} className={tabClassName}>
              {tab.label}
            </TabsPrimitive.Trigger>
          ))}
        </TabsPrimitive.List>
      </div>
      {tabs.map((tab) => (
        <TabsPrimitive.Content key={tab.value} value={tab.value} className="min-w-0">
          {tab.content}
        </TabsPrimitive.Content>
      ))}
    </TabsPrimitive.Root>
  );
}

export type TabLink = Pick<LinkProps, "to" | "params"> & {
  label: ReactNode;
  /** How many things the tab holds, such as a webhook's deliveries, after its label. */
  count?: number;
};

/**
 * Tabs that are pages of their own, each its own address: links in the
 * same pill as `Tabs`, the current one lifted and marked as the current
 * page, for a screen whose parts are routes rather than one search
 * parameter. A tab may carry a count after its label.
 */
export function TabLinks({ links, label }: { links: readonly TabLink[]; label: string }) {
  const { i18n } = useLingui();
  return (
    <nav aria-label={label} className="min-w-0 overflow-x-auto">
      <div className={tabListClassName}>
        {links.map((link) => (
          <Link
            key={String(link.to)}
            to={link.to}
            params={link.params}
            className={cn(tabClassName, "gap-1.5")}
          >
            {link.label}
            {link.count === undefined ? null : (
              <span className="rounded-sm bg-foreground/10 px-1.5 text-xs/5 font-normal tabular-nums">
                {formatNumber(i18n, link.count)}
              </span>
            )}
          </Link>
        ))}
      </div>
    </nav>
  );
}
