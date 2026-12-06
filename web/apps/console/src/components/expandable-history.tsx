import type { AuditEntry } from "@flagnetic/api";
import { Trans, useLingui } from "@lingui/react/macro";
import { ChevronRightIcon } from "lucide-react";
import { Fragment, type ReactNode, useId, useState } from "react";

import { BeforeAfter } from "@/components/audit-entry-sheet";
import type { Place } from "@/components/audit-log";
import { Moment } from "@/components/moment";
import { opensRow, rowOpenProps } from "@/components/ui/row-open";
import { Skeleton } from "@/components/ui/skeleton";
import { actionLabel, actorKindLabel } from "@/lib/audit";
import { cn } from "@/lib/cn";

export type ExpandableHistoryProps = {
  /** What the history is, such as "History of the flag", for a screen reader. */
  caption: string;
  /** The entries of one entity, newest first. */
  entries: readonly AuditEntry[];
  loading?: boolean;
  /** Where an entry happened, such as its environment. */
  place: Place;
  /**
   * What an entry changed, shown once its row is open; the fields before
   * and after by default. A screen that can compare the entity's versions
   * item by item passes that comparison instead.
   */
  diff?: (entry: AuditEntry) => ReactNode;
  /** Under the diff of an open row: what can be done from it, such as "Revert to this version". */
  expanded?: (entry: AuditEntry) => ReactNode;
  /** At the end of every row, such as a menu that opens the full audit entry. */
  actions?: (entry: AuditEntry) => ReactNode;
};

const loadingRows = 3;

/**
 * The audit entries of one object, newest first, as rows of when, who,
 * what and where. A row opens in place to what it changed, with the
 * actions that belong to that version, so a history is read without
 * leaving the page.
 */
export function ExpandableHistory({
  caption,
  entries,
  loading = false,
  place,
  diff = (entry) => <BeforeAfter before={entry.before} after={entry.after} />,
  expanded,
  actions,
}: ExpandableHistoryProps) {
  const { i18n, t } = useLingui();
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const base = useId();
  const width = actions ? 6 : 5;
  const toggle = (id: string) =>
    setOpen((was) => {
      const next = new Set(was);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="relative w-full max-w-full min-w-0 overflow-x-auto">
      <table aria-busy={loading || undefined} className="w-full border-collapse text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b bg-raised">
            <th scope="col" className="w-10">
              <span className="sr-only">
                <Trans>Changes</Trans>
              </span>
            </th>
            {[t`Time`, t`Actor`, t`Action`, place.label].map((header) => (
              <th
                key={header}
                scope="col"
                className="h-9 px-3 text-left align-middle text-[13px] font-medium whitespace-nowrap text-muted-foreground"
              >
                {header}
              </th>
            ))}
            {actions ? (
              <th scope="col" className="w-14">
                <span className="sr-only">
                  <Trans>Actions</Trans>
                </span>
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {loading
            ? Array.from({ length: loadingRows }, (_, row) => (
                <tr key={row} className="border-b bg-card">
                  {Array.from({ length: width }, (_, cell) => (
                    <td key={cell} className="px-3 py-3">
                      <Skeleton className="h-4 w-20" />
                    </td>
                  ))}
                </tr>
              ))
            : entries.map((entry) => {
                const isOpen = open.has(entry.id);
                const panel = `${base}-${entry.id}`;
                const action = actionLabel(i18n, entry.action);
                return (
                  <Fragment key={entry.id}>
                    <tr
                      {...rowOpenProps}
                      className={cn(
                        "border-b bg-card hover:bg-raised",
                        rowOpenProps.className,
                        isOpen && "bg-raised",
                      )}
                    >
                      <td className="pl-2 align-middle">
                        <button
                          {...opensRow}
                          type="button"
                          aria-expanded={isOpen}
                          aria-controls={isOpen ? panel : undefined}
                          aria-label={t`Changes of ${action}`}
                          onClick={() => toggle(entry.id)}
                          className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                        >
                          <ChevronRightIcon
                            aria-hidden
                            className={cn("size-4 transition-transform", isOpen && "rotate-90")}
                          />
                        </button>
                      </td>
                      <td className="h-11 px-3 py-2 align-middle whitespace-nowrap">
                        <Moment value={entry.occurred_at} relative />
                      </td>
                      <td className="px-3 py-2 align-middle">
                        <span className="flex flex-col">
                          <span>{entry.actor.name}</span>
                          <span className="text-xs text-muted-foreground">
                            {actorKindLabel(i18n, entry.actor.kind)}
                          </span>
                        </span>
                      </td>
                      <td className="px-3 py-2 align-middle">
                        <span className="flex flex-col">
                          <span className="font-medium">{action}</span>
                          <code className="font-mono text-xs text-muted-foreground">
                            {entry.action}
                          </code>
                        </span>
                      </td>
                      <td className="px-3 py-2 align-middle">{place.of(entry)}</td>
                      {actions ? (
                        <td className="px-3 py-2 text-right align-middle">{actions(entry)}</td>
                      ) : null}
                    </tr>
                    {isOpen ? (
                      <tr id={panel} className="border-b bg-card">
                        <td />
                        <td colSpan={width - 1} className="px-3 pt-2 pb-4">
                          <div className="flex min-w-0 flex-col gap-3">
                            {diff(entry)}
                            {expanded ? (
                              <div className="flex flex-wrap items-center gap-3">
                                {expanded(entry)}
                              </div>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
        </tbody>
      </table>
      {loading ? (
        <span role="status" className="sr-only">
          <Trans>Loading…</Trans>
        </span>
      ) : null}
    </div>
  );
}
