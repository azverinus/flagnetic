import type { AuditEntry } from "@flagnetic/api";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link, type LinkProps, type RegisteredRouter, useParams } from "@tanstack/react-router";
import { type ComponentProps, useMemo } from "react";

import type { EntryLinkComponent, Place } from "@/components/audit-log";
import { opensRow } from "@/components/ui/row-open";
import { validateProjectAuditSearch } from "@/lib/audit";
import { environmentsQuery } from "@/lib/queries";

/**
 * An environment's name by its identifier, for what an audit entry names;
 * the identifier itself for one the project no longer has, since entries
 * outlive what they name.
 */
export function useEnvironmentName(project: string): (id: string) => string {
  const environments = useQuery(environmentsQuery(project));
  return useMemo(() => {
    const names = new Map(
      (environments.data ?? []).map((environment) => [environment.id, environment.name]),
    );
    return (id: string) => names.get(id) ?? id;
  }, [environments.data]);
}

/** The environment column of a project's audit entries. */
export function useEnvironmentPlace(project: string): Place {
  const { t } = useLingui();
  const environmentName = useEnvironmentName(project);
  return useMemo(
    () => ({
      label: t`Environment`,
      of: (entry: AuditEntry) =>
        entry.environment_id ? environmentName(entry.environment_id) : "",
    }),
    [environmentName, t],
  );
}

type EntryLinkProps = ComponentProps<EntryLinkComponent>;

/** What an entry of the project's audit log opens with: the log's filters, or where it was opened from. */
type EntrySearch = LinkProps<
  "a",
  RegisteredRouter,
  string,
  "/projects/$project/audit/$entry"
>["search"];

const keepFilters = (current: Record<string, unknown>) => validateProjectAuditSearch(current);

/**
 * The link to one entry of the open project's audit log, opened with
 * `search`: by default the log's filters, kept.
 */
export function ProjectAuditEntryLink({
  search = keepFilters,
  entry,
  className,
  children,
}: EntryLinkProps & { search?: EntrySearch }) {
  const { project } = useParams({ from: "/_signed-in/projects/$project" });
  return (
    <Link
      {...opensRow}
      to="/projects/$project/audit/$entry"
      params={{ project, entry: entry.id }}
      search={search}
      className={className}
    >
      {children}
    </Link>
  );
}
