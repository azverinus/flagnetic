import type { AuditEntry } from "@flagnetic/api";
import { useLingui } from "@lingui/react/macro";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { useMemo } from "react";

import type { Place } from "@/components/audit-log";
import { useEnvironmentPlace } from "@/components/project-audit";
import {
  actorOptions,
  type AuditSearch,
  type FilterOption,
  noProject,
  validateAuditSearch,
  validateProjectAuditSearch,
} from "@/lib/audit";
import { environmentLabel } from "@/lib/environments";
import {
  type AuditScope,
  auditEntriesQuery,
  environmentsQuery,
  meQuery,
  membersQuery,
  projectMembersQuery,
  projectsQuery,
} from "@/lib/queries";

/** The scope's own filter and column: the environment in a project, the project on the instance. */
export type AuditPlace = Place & { filter: "environment" | "project"; options: FilterOption[] };

/**
 * An audit log's filters as the address holds them, and what the facets
 * offer. A facet or the dates replace the history entry and start again
 * from the newest page; turning a page adds an entry, so going back
 * returns to the page read before.
 */
export type AuditFilters = {
  scope: AuditScope;
  search: AuditSearch;
  /** The members the log is filtered by, whoever acted in the entries shown included. */
  actors: FilterOption[];
  place: AuditPlace;
  /** Replaces the search, the page included, in place of the history entry. */
  apply: (search: AuditSearch) => void;
  /**
   * Turns to the page the cursor starts, or the newest without one, as a
   * history entry of its own, so going back returns to the page read before.
   */
  turnPage: (cursor: string | undefined) => void;
  /** Changes some of the filters and returns to the newest page. */
  filter: (patch: Partial<AuditSearch>) => void;
};

/** Everything a scope's filters share once its own actors, place and way to the address are known. */
function useAuditFiltersOf(
  scope: AuditScope,
  search: AuditSearch,
  known: FilterOption[],
  place: AuditPlace,
  go: (search: AuditSearch, replace: boolean) => void,
): AuditFilters {
  const apply = (next: AuditSearch) => go(next, true);
  const { i18n } = useLingui();
  // The same read as the log's own, so it is made once.
  const page = useQuery(auditEntriesQuery(scope, search));
  const items = page.data?.items;
  const actors = useMemo(
    () => actorOptions(i18n, known, items ?? ([] as AuditEntry[]), search.actor),
    [i18n, known, items, search.actor],
  );
  return {
    scope,
    search,
    actors,
    place,
    apply,
    turnPage: (cursor) => go({ ...search, cursor }, false),
    filter: (patch) => apply({ ...search, ...patch, cursor: undefined }),
  };
}

/**
 * The open project's audit log filters. They read the address of the
 * log's route and of its entry's, whichever is open.
 */
export function useProjectAuditFilters(): AuditFilters {
  const { i18n } = useLingui();
  const { project } = useParams({ strict: false }) as { project: string };
  const address = useSearch({ strict: false }) as Record<string, unknown>;
  const search = useMemo(() => validateProjectAuditSearch(address), [address]);
  const navigate = useNavigate();
  const { data: me } = useSuspenseQuery(meQuery);
  const members = useQuery(projectMembersQuery(project));
  // An instance admin acts in every project without a grant; reading
  // every member, which only they may, names them all in the filter.
  const instanceMembers = useQuery({
    ...membersQuery,
    enabled: me.member?.instance_admin === true,
  });
  const environments = useQuery(environmentsQuery(project));
  const known = useMemo(
    () => [
      ...(members.data ?? []).map((member) => ({
        value: member.member,
        label: member.display_name || member.email,
      })),
      ...(instanceMembers.data ?? []).map((member) => ({
        value: member.id,
        label: member.display_name || member.email,
      })),
    ],
    [members.data, instanceMembers.data],
  );
  const environmentPlace = useEnvironmentPlace(project);
  const place = useMemo<AuditPlace>(
    () => ({
      ...environmentPlace,
      filter: "environment",
      options: (environments.data ?? []).map((environment) => ({
        value: environment.id,
        label: environmentLabel(i18n, environment),
      })),
    }),
    [environmentPlace, environments.data, i18n],
  );
  return useAuditFiltersOf(
    { project },
    search,
    known,
    place,
    (next, replace) =>
      void navigate({
        to: "/projects/$project/audit",
        params: { project },
        search: next,
        replace,
      }),
  );
}

/** The instance's audit log filters, read from the address of the log's route and of its entry's. */
export function useInstanceAuditFilters(): AuditFilters {
  const { t } = useLingui();
  const address = useSearch({ strict: false }) as Record<string, unknown>;
  const search = useMemo(() => validateAuditSearch(address), [address]);
  const navigate = useNavigate();
  const members = useQuery(membersQuery);
  const projects = useQuery(projectsQuery);
  const known = useMemo(
    () =>
      (members.data ?? []).map((member) => ({
        value: member.id,
        label: member.display_name || member.email,
      })),
    [members.data],
  );
  const place = useMemo<AuditPlace>(() => {
    const names = new Map((projects.data ?? []).map((project) => [project.id, project.name]));
    const instance = t({
      message: "Instance",
      comment: "An audit entry that belongs to no project.",
    });
    return {
      filter: "project",
      label: t`Project`,
      // The entries of no project come last, after every project's.
      options: [
        ...(projects.data ?? []).map((project) => ({ value: project.id, label: project.name })),
        { value: noProject, label: instance },
      ],
      // A deleted project's entries stay; they show its identifier.
      of: (entry) =>
        entry.project_id ? (names.get(entry.project_id) ?? entry.project_id) : instance,
    };
  }, [projects.data, t]);
  return useAuditFiltersOf(
    "instance",
    search,
    known,
    place,
    (next, replace) => void navigate({ to: "/admin/audit", search: next, replace }),
  );
}
