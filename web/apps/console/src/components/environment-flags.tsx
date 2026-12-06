import {
  type Environment,
  type FlagListItem,
  getFlagConfiguration,
  putFlagConfiguration,
} from "@flagnetic/api";
import type { I18n } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { FlagIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { Can } from "@/components/can";
import { Moment } from "@/components/moment";
import { QueryError } from "@/components/query-error";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import {
  FacetFilter,
  type FacetFilterOption,
  useSearchFacet,
  useSearchFacetsReset,
} from "@/components/ui/facet-filter";
import { ListFooter } from "@/components/ui/list-footer";
import { opensRow } from "@/components/ui/row-open";
import { StateCell } from "@/components/ui/state-cell";
import { Switch } from "@/components/ui/switch";
import { Table, type TableColumn } from "@/components/ui/table";
import { Toolbar } from "@/components/ui/toolbar";
import {
  environmentFlagsFacets,
  type EnvironmentFlagsSearch,
  isEnvironmentFlagsFiltered,
} from "@/lib/environment-page";
import { ApiError, unwrap } from "@/lib/errors";
import { configurationPut } from "@/lib/flag-detail";
import { type FlagStateFilter, flagStateFilters, flagTypeName, flagTypes } from "@/lib/flags";
import { ifMatch } from "@/lib/http";
import { problemMessage } from "@/lib/problem-messages";
import { madeBy } from "@/lib/project-members";
import {
  environmentFlagsQuery,
  environmentQuery,
  flagChoicesQuery,
  flagsQueryKey,
} from "@/lib/queries";
import { useKnownMembers } from "@/lib/use-known-members";

const stateNames = {
  on: msg`On`,
  off: msg`Off`,
  rules: msg`Has rules`,
  rollout: msg`Has a rollout`,
  experiment: msg`Serves an experiment`,
} satisfies Record<FlagStateFilter, unknown>;

function stateName(i18n: I18n, state: FlagStateFilter): string {
  return i18n._(stateNames[state]);
}

export type EnvironmentFlagsProps = {
  project: string;
  environment: Environment;
  search: EnvironmentFlagsSearch;
  /** Writes the words searched for to the address. */
  onSearch: (q: string | undefined) => void;
  /** Opens another page of the list, by the server's cursor; none is the first. */
  onPage: (cursor: string | undefined) => void;
};

/**
 * The flags as one environment serves them: searched and narrowed from
 * the toolbar, each with its state there. Where the environment is not
 * protected each row carries a switch that turns the flag on or off there
 * at once; a protected environment is changed through review, from the
 * flag's own page, so it says so and offers no switch.
 */
export function EnvironmentFlags({
  project,
  environment,
  search,
  onSearch,
  onPage,
}: EnvironmentFlagsProps) {
  const { t } = useLingui();
  const reset = useSearchFacetsReset([...environmentFlagsFacets, "q"]);
  const name = environment.name;

  return (
    <div className="flex flex-col gap-4">
      {environment.protected ? (
        <Banner title={<Trans>{name} is a protected environment.</Trans>}>
          <Trans>Flags are switched on their own pages, through a change request.</Trans>
        </Banner>
      ) : null}
      <Toolbar
        search={{
          value: search.q ?? "",
          placeholder: t`Key or name`,
          onChange: (q) => onSearch(q.trim() || undefined),
        }}
        facets={<EnvironmentFlagFacets project={project} environment={name} />}
        {...reset}
      />
      <EnvironmentFlagPages
        project={project}
        environment={environment}
        search={search}
        onPage={onPage}
        onClear={reset.onReset}
      />
    </div>
  );
}

/**
 * The list's facets, each written to the search parameter the API takes.
 * A value the address names that is not among those read is still
 * offered, so it can be seen and cleared: an owner whose grant is gone, or
 * a tag no flag carries any more.
 */
function EnvironmentFlagFacets({ project, environment }: { project: string; environment: string }) {
  const { i18n, t } = useLingui();
  const { names } = useKnownMembers(project);
  const flags = useQuery(flagChoicesQuery(project));
  const state = useSearchFacet("state");
  const type = useSearchFacet("type");
  const owner = useSearchFacet("owner");
  const tag = useSearchFacet("tag");

  const owners = useMemo(
    () =>
      [...(names ?? new Map<string, string>())]
        .map(([value, label]) => ({ value, label }))
        .sort((a, b) => a.label.localeCompare(b.label, i18n.locale)),
    [names, i18n.locale],
  );
  const tags = useMemo(
    () =>
      [...new Set((flags.data ?? []).flatMap((flag) => flag.tags))]
        .sort((a, b) => a.localeCompare(b, i18n.locale))
        .map((value) => ({ value, label: value })),
    [flags.data, i18n.locale],
  );
  const withHeld = (options: FacetFilterOption[], held: readonly string[], other: string) => [
    ...held
      .filter((value) => !options.some((option) => option.value === value))
      .map((value) => ({ value, label: other || value })),
    ...options,
  ];

  return (
    <>
      <FacetFilter
        label={t`State in ${environment}`}
        options={flagStateFilters.map((value) => ({ value, label: stateName(i18n, value) }))}
        {...state}
      />
      <FacetFilter
        label={t`Type`}
        options={flagTypes.map((value) => ({ value, label: flagTypeName(i18n, value) }))}
        {...type}
      />
      <FacetFilter
        label={t`Owner`}
        options={withHeld(owners, owner.value, t`A member without a grant here`)}
        {...owner}
      />
      <FacetFilter label={t`Tag`} options={withHeld(tags, tag.value, "")} {...tag} />
    </>
  );
}

/**
 * The flags of one search, a page at a time. The server pages forward
 * only, by the cursor in the address; the cursors and sizes of the pages
 * seen before are kept here, so "Previous" goes back one page at a time
 * and the footer says which rows of the total are shown.
 */
function EnvironmentFlagPages({
  project,
  environment,
  search,
  onPage,
  onClear,
}: {
  project: string;
  environment: Environment;
  search: EnvironmentFlagsSearch;
  onPage: (cursor: string | undefined) => void;
  onClear: () => void;
}) {
  const { t } = useLingui();
  const page = useQuery(environmentFlagsQuery(project, environment.key, search));
  // The pages seen belong to one set of filters, so other filters start
  // again from their first page; they are dropped here rather than by
  // mounting the list afresh, which would blank the table instead of
  // keeping it while the new filters' page loads.
  const { cursor: _page, ...filters } = search;
  const filtersSeen = JSON.stringify(filters);
  type Seen = { cursor: string | undefined; rows: number };
  const [pages, setPages] = useState<{ of: string; seen: Seen[] }>({ of: filtersSeen, seen: [] });
  if (pages.of !== filtersSeen) setPages({ of: filtersSeen, seen: [] });
  const seen = pages.of === filtersSeen ? pages.seen : [];
  const setSeen = (next: Seen[]) => setPages({ of: filtersSeen, seen: next });

  if (page.isError) {
    return <QueryError error={page.error} onRetry={() => void page.refetch()} />;
  }
  if (page.data?.items.length === 0 && !search.cursor) {
    return (
      <Card list>
        {isEnvironmentFlagsFiltered(search) ? (
          <EmptyState
            icon={<FlagIcon />}
            title={<Trans>No flag matches these filters.</Trans>}
            action={
              <Button variant="outline" onClick={onClear}>
                <Trans>Clear filters</Trans>
              </Button>
            }
          />
        ) : (
          <EmptyState
            icon={<FlagIcon />}
            title={<Trans>This project has no flag yet.</Trans>}
            description={
              <Trans>A new flag is off in every environment until it is switched on.</Trans>
            }
          />
        )}
      </Card>
    );
  }

  const items = page.data?.items ?? [];
  const next = page.data?.next_cursor ?? undefined;
  // An address opened on a later page has seen none before it, and does
  // not know where its rows start.
  const from =
    search.cursor === undefined || seen.length > 0
      ? 1 + seen.reduce((sum, each) => sum + each.rows, 0)
      : undefined;
  return (
    <>
      <EnvironmentFlagsTable
        project={project}
        environment={environment}
        flags={items}
        loading={page.isPending}
      />
      {page.data ? (
        <ListFooter
          label={t`Pages of flags`}
          count={items.length}
          total={page.data.total}
          from={from}
          items={(n) => t`${plural(n, { one: "# flag", other: "# flags" })}`}
          busy={page.isFetching}
          onPrevious={
            search.cursor !== undefined
              ? () => {
                  setSeen(seen.slice(0, -1));
                  onPage(seen.at(-1)?.cursor);
                }
              : undefined
          }
          onNext={
            next !== undefined
              ? () => {
                  setSeen([...seen, { cursor: search.cursor, rows: items.length }]);
                  onPage(next);
                }
              : undefined
          }
        />
      ) : null}
    </>
  );
}

function EnvironmentFlagsTable({
  project,
  environment,
  flags,
  loading,
}: {
  project: string;
  environment: Environment;
  flags: FlagListItem[];
  loading: boolean;
}) {
  const { i18n, t } = useLingui();
  const { names } = useKnownMembers(project);
  const key = environment.key;
  const name = environment.name;
  const switchable = !environment.protected;
  const columns = useMemo<TableColumn<FlagListItem>[]>(
    () => [
      {
        id: "flag",
        header: t`Flag`,
        cell: ({ row }) => (
          // Held in view at a bounded width, as on the flags list, so a long
          // name or key is cut short rather than stacking a line per word.
          <Link
            {...opensRow}
            to="/projects/$project/flags/$flag/targeting"
            params={{ project, flag: row.original.key }}
            search={{ environment: key }}
            title={row.original.name}
            className="flex min-w-0 flex-col hover:underline"
          >
            <span className="truncate font-medium">{row.original.name}</span>
            <code
              title={row.original.key}
              className="truncate font-mono text-xs text-muted-foreground"
            >
              {row.original.key}
            </code>
          </Link>
        ),
      },
      { id: "type", header: t`Type`, cell: ({ row }) => flagTypeName(i18n, row.original.type) },
      {
        id: "state",
        header: t`State in ${name}`,
        cell: ({ row }) => {
          const state = row.original.states.find((each) => each.environment === key);
          return switchable && state ? (
            <span className="flex items-center gap-3">
              <FlagSwitch project={project} flag={row.original} environment={environment} />
              <StateCell state={state} />
            </span>
          ) : (
            <StateCell state={state} />
          );
        },
      },
      {
        id: "owner",
        header: t`Owner`,
        cell: ({ row }) => (names ? madeBy(i18n, names, row.original.owner) : null),
      },
      {
        id: "tags",
        header: t`Tags`,
        cell: ({ row }) =>
          row.original.tags.length > 0 ? (
            <ul aria-label={t`Tags`} className="flex flex-wrap gap-1">
              {row.original.tags.map((tag) => (
                <li key={tag} className="rounded-sm bg-muted px-1.5 py-0.5 text-xs">
                  {tag}
                </li>
              ))}
            </ul>
          ) : null,
      },
      {
        id: "updated",
        header: t`Updated`,
        cell: ({ row }) => <Moment value={row.original.updated_at} relative />,
      },
    ],
    [environment, i18n, key, name, names, project, switchable, t],
  );
  return (
    <Card list>
      <Table
        caption={t`Flags in ${name}`}
        hideCaption
        stickyFirstColumn
        columns={columns}
        data={flags}
        loading={loading}
        getRowId={(flag) => flag.id}
      />
    </Card>
  );
}

/**
 * Turns one flag on or off in the environment at once. The list carries
 * the flag's state, not its configuration, so the configuration is read
 * first and written back whole with only `on` changed, on the version
 * read: a change someone made meanwhile is refused rather than lost.
 */
function FlagSwitch({
  project,
  flag,
  environment,
}: {
  project: string;
  flag: FlagListItem;
  environment: Environment;
}) {
  const { i18n, t } = useLingui();
  const queryClient = useQueryClient();
  const key = flag.key;
  const name = environment.name;
  const on = flag.states.find((state) => state.environment === environment.key)?.on ?? false;

  const toggle = useMutation({
    mutationFn: async (next: boolean) => {
      const path = { project, flag: flag.key, environment: environment.key };
      const configuration = await unwrap(getFlagConfiguration({ path }));
      if (configuration.on === next) return configuration;
      return unwrap(
        putFlagConfiguration({
          path,
          body: { ...configurationPut(configuration), on: next },
          headers: ifMatch(configuration.version),
        }),
      );
    },
    meta: { toast: false },
    onSuccess: (configuration) => {
      toast.success(configuration.on ? t`${key} is on in ${name}.` : t`${key} is off in ${name}.`);
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === "version_mismatch") {
        toast.error(
          t`Someone changed this configuration a moment ago. It is read again: switch it once more if you still mean to.`,
        );
        return;
      }
      // The environment became protected since the page was read: it is
      // read again, and the switches leave with the notice in their place.
      if (error instanceof ApiError && error.code === "change_request_required") {
        void queryClient.invalidateQueries({
          queryKey: environmentQuery(project, environment.key).queryKey,
        });
      }
      toast.error(error instanceof ApiError ? problemMessage(i18n, error) : String(error));
    },
    // Whatever the answer, the list shows the state the server holds now,
    // and the switch holds the state asked for until it does. The flag's
    // other reads are read again when next shown.
    onSettled: async () => {
      void queryClient.invalidateQueries({ queryKey: flagsQueryKey(project), refetchType: "none" });
      await queryClient.invalidateQueries({
        queryKey: [...flagsQueryKey(project), "environment", environment.key],
      });
    },
  });

  return (
    <Can permission="flag_configuration.update" whenMissing="disable">
      <Switch
        checked={toggle.isPending ? (toggle.variables ?? on) : on}
        disabled={toggle.isPending}
        // One name whatever the state, which the switch announces itself.
        aria-label={t`${key} on in ${name}`}
        onCheckedChange={(next) => toggle.mutate(next)}
      />
    </Can>
  );
}
