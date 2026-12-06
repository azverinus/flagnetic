import { useLingui } from "@lingui/react/macro";
import { Link, useMatches } from "@tanstack/react-router";
import { ChevronRightIcon } from "lucide-react";
import type { ComponentType } from "react";

import { cn } from "@/lib/cn";
import { useProjectInAddress } from "@/lib/use-project-in-address";

/**
 * The crumb of the route of one project, which the breadcrumb calls by the
 * project's name rather than by a fixed label.
 */
export const projectNameCrumb: unique symbol = Symbol();

/**
 * The crumb of a route of one entity named in code by its key, such as a
 * flag: the breadcrumb calls it by the path parameter holding that key.
 * With a `switcher`, the crumb is that control instead of a plain name or
 * link: given the key, it names the entity and opens the others of its
 * kind, to move to one of them.
 */
export type ParamCrumb = {
  param: string;
  switcher?: ComponentType<{ value: string; current: boolean }>;
};

/**
 * Where the member is, from the crumb each matched route declares in its
 * static data; the last crumb is the page itself.
 */
export function Breadcrumb() {
  const { i18n, t } = useLingui();
  const { key, project } = useProjectInAddress();
  const matches = useMatches();
  const areaMatch = matches.find((match) => match.staticData.area !== undefined);
  const crumbs = matches.flatMap((match) => {
    const crumb = match.staticData.crumb;
    // The area stands between the project and its first screen, as text:
    // it is a name for the group, not a route of its own.
    const area = match === areaMatch ? match.staticData.area : undefined;
    const areaCrumbs =
      area === undefined
        ? []
        : [{ id: `${match.id}#area`, to: null, label: i18n._(area), switcher: undefined }];
    if (crumb === undefined) return areaCrumbs;
    const label =
      crumb === projectNameCrumb
        ? (project?.name ?? key ?? "")
        : "param" in crumb
          ? String((match.params as Record<string, unknown>)[crumb.param] ?? "")
          : i18n._(crumb);
    const switcher = typeof crumb === "object" && "param" in crumb ? crumb.switcher : undefined;
    return [...areaCrumbs, { id: match.id, to: match.pathname, label, switcher }];
  });
  if (crumbs.length === 0) return null;
  return (
    <nav aria-label={t`Breadcrumb`} className="min-w-0">
      <ol className="flex min-w-0 items-center gap-1 text-sm">
        {crumbs.map((crumb, index) => {
          const last = index === crumbs.length - 1;
          return (
            <li
              key={crumb.id}
              // The page's own crumb says where the member is, so a long
              // name before it gives way first: each earlier crumb is
              // capped and shrinks down to its chevron and an ellipsis,
              // while the last keeps its length up to most of the row.
              className={cn(
                "flex items-center gap-1",
                last ? "max-w-[70%] min-w-0 shrink-0" : "max-w-64 min-w-8",
              )}
            >
              {index > 0 ? (
                <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              ) : null}
              {crumb.switcher ? (
                <crumb.switcher value={crumb.label} current={last} />
              ) : last ? (
                <span aria-current="page" className="truncate font-medium" title={crumb.label}>
                  {crumb.label}
                </span>
              ) : crumb.to === null ? (
                <span className="truncate text-muted-foreground" title={crumb.label}>
                  {crumb.label}
                </span>
              ) : (
                <Link
                  to={crumb.to}
                  className="truncate text-muted-foreground hover:text-foreground"
                  title={crumb.label}
                >
                  {crumb.label}
                </Link>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
