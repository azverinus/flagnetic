import type { Environment, FlagListItem, StaleReason } from "@flagnetic/api";
import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { FlagIcon, HourglassIcon, PlusIcon } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";

import { Can } from "@/components/can";
import { FlagCreateDialog } from "@/components/flag-create-dialog";
import { Moment } from "@/components/moment";
import { QueryError } from "@/components/query-error";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { EnvironmentPicker } from "@/components/ui/environment-picker";
import {
  FacetFilter,
  type FacetFilterOption,
  useSearchFacet,
  useSearchFacetsReset,
} from "@/components/ui/facet-filter";
import { ListFooter } from "@/components/ui/list-footer";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SortHeader } from "@/components/ui/sort-header";
import { EnvironmentStrip, StateCell } from "@/components/ui/state-cell";
import { Table, type TableColumn } from "@/components/ui/table";
import { Toolbar } from "@/components/ui/toolbar";
import { Tooltip } from "@/components/ui/tooltip";
import { useCan } from "@/lib/access";
import { environmentLabel } from "@/lib/environments";
import {
  comparedWith,
  flagStateFilters,
  flagTypeName,
  flagTypes,
  flagsFacets,
  flagsPageSize,
  type FlagsSearch,
  type FlagsSort,
  type FlagStateFilter,
  inEnvironment,
  isFlagsFiltered,
  validateFlagsSearch,
} from "@/lib/flags";
import { madeBy } from "@/lib/project-members";
import { environmentsQuery, flagChoicesQuery, flagsQuery } from "@/lib/queries";
import { staleReasonName, staleReasons } from "@/lib/stale-flags";
import { useEnvironmentInAddress } from "@/lib/use-environment-in-address";
import { useKnownMembers } from "@/lib/use-known-members";

export const Route = createFileRoute("/_signed-in/projects/$project/flags/")({
  validateSearch: validateFlagsSearch,
  component: Flags,
});

const stateNames = {
  on: msg`On`,
  off: msg`Off`,
  rules: msg`Has rules`,
  rollout: msg`Has a rollout`,
  experiment: msg`Serves an experiment`,
} satisfies Record<FlagStateFilter, unknown>;

/**
 * A project's flags in one environment, the current one: its state there
 * in full and every environment's in a strip. The view (every flag, the
 * stale ones, the archived ones), the search and the facets are in the
 * toolbar and the address, and the flags are read a page at a time;
 * creating one opens a dialog over the list, for those who may. The
 * address always names the environment shown: the one asked for, else the
 * one this browser showed last in the project, else the first.
 */
function Flags() {
  const { t } = useLingui();
  const { project } = Route.useParams();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const environmentsRead = useQuery(environmentsQuery(project));
  // A comparison is with the environment shown, so another environment
  // drops it, as it drops the page.
  const { environment, choose } = useEnvironmentInAddress(project, environmentsRead.data, {
    resets: ["cursor", "differs_between"],
  });
  const shown = inEnvironment(search, environment);
  const ready = environmentsRead.data !== undefined;
  const reset = useSearchFacetsReset(flagsFacets);
  const canCreate = useCan("flag.edit");

  // The header's create action shows once the project is known to have
  // flags: while the list loads, fails or is empty it would flicker away,
  // and the empty state carries it. A view, a filter or a later page
  // implies flags exist, so they keep it in place.
  const list = useQuery({ ...flagsQuery(project, shown), enabled: ready });
  const known =
    Boolean(search.cursor) ||
    search.view !== undefined ||
    isFlagsFiltered(search) ||
    (list.data?.items.length ?? 0) > 0;

  // The dialog is a search parameter, so a link opens it and Back closes it.
  const setCreating = (create: boolean) =>
    void navigate({
      search: (prev) => ({ ...prev, create: create ? true : undefined }),
      replace: !create,
    });

  const newFlag = (
    <Can permission="flag.edit" whenMissing="disable">
      <Button onClick={() => setCreating(true)}>
        <PlusIcon aria-hidden />
        <Trans>New flag</Trans>
      </Button>
    </Can>
  );

  return (
    <Page>
      <PageHeader title={t`Flags`} actions={known ? newFlag : null} />
      {environmentsRead.isError ? (
        <QueryError
          error={environmentsRead.error}
          onRetry={() => void environmentsRead.refetch()}
        />
      ) : (
        <>
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <EnvironmentPicker
                environments={environmentsRead.data ?? []}
                value={environment}
                onChange={choose}
              />
              <SegmentedControl
                label={t`View`}
                param="view"
                resets={["cursor", "stale_reason"]}
                options={[
                  { value: "all", label: <Trans>All</Trans> },
                  { value: "stale", label: <Trans>Stale</Trans> },
                  { value: "archived", label: <Trans>Archived</Trans> },
                ]}
              />
            </div>
            <Toolbar
              search={{
                value: search.q ?? "",
                placeholder: t`Key or name`,
                onChange: (q) =>
                  void navigate({
                    search: (prev) => ({ ...prev, q: q.trim() || undefined, cursor: undefined }),
                    replace: true,
                  }),
              }}
              facets={
                <FlagFacets
                  project={project}
                  search={shown}
                  environments={environmentsRead.data ?? []}
                />
              }
              {...reset}
            />
          </div>
          <FlagsPages
            project={project}
            search={shown}
            ready={ready}
            environments={environmentsRead.data ?? []}
            newFlag={newFlag}
          />
        </>
      )}
      <FlagCreateDialog
        project={project}
        // An address can open the dialog, so it opens only for a member who
        // may create a flag; anyone else stays on the list, where New flag
        // shows why it is disabled.
        open={search.create === true && canCreate}
        onOpenChange={setCreating}
      />
    </Page>
  );
}

/** Options for the values an address holds that the options read do not offer, so they can be cleared. */
function withHeld(
  options: FacetFilterOption[],
  held: readonly string[],
  label: (value: string) => string = (value) => value,
): FacetFilterOption[] {
  return [
    ...held
      .filter((value) => !options.some((option) => option.value === value))
      .map((value) => ({ value, label: label(value) })),
    ...options,
  ];
}

/**
 * The list's facets, each written to the search parameter the API takes:
 * the state in the environment shown, the type, the owner and the tags,
 * the environment the configurations are compared with, and, in the stale
 * view, why a flag is stale. The tags offered are those the project's
 * flags carry.
 */
function FlagFacets({
  project,
  search,
  environments,
}: {
  project: string;
  search: FlagsSearch;
  environments: readonly Environment[];
}) {
  const { i18n, t } = useLingui();
  const navigate = Route.useNavigate();
  const { names: owners } = useKnownMembers(project);
  const choices = useQuery(flagChoicesQuery(project));
  const state = useSearchFacet("state");
  const type = useSearchFacet("type");
  const owner = useSearchFacet("owner");
  const tag = useSearchFacet("tag");
  const staleReason = useSearchFacet("stale_reason");

  const ownerOptions = useMemo(
    () =>
      [...(owners ?? new Map<string, string>())]
        .map(([value, label]) => ({ value, label }))
        .sort((a, b) => a.label.localeCompare(b.label, i18n.locale)),
    [owners, i18n.locale],
  );
  const tagOptions = useMemo(
    () =>
      [...new Set((choices.data ?? []).flatMap((flag) => flag.tags))]
        .sort((a, b) => a.localeCompare(b, i18n.locale))
        .map((value) => ({ value, label: value })),
    [choices.data, i18n.locale],
  );
  const compared = comparedWith(search);

  return (
    <>
      <FacetFilter
        label={t`State`}
        options={flagStateFilters.map((value) => ({
          value,
          label: i18n._(stateNames[value]),
        }))}
        {...state}
      />
      <FacetFilter
        label={t`Type`}
        options={flagTypes.map((value) => ({ value, label: flagTypeName(i18n, value) }))}
        {...type}
      />
      <FacetFilter
        label={t`Owner`}
        // An owner the address names who is not among the members read is
        // one without a grant here, once the members are read.
        options={withHeld(ownerOptions, owner.value, (value) =>
          owners ? t`A member without a grant here` : value,
        )}
        {...owner}
      />
      <FacetFilter label={t`Tag`} options={withHeld(tagOptions, tag.value)} {...tag} />
      <FacetFilter
        label={t`Differs from`}
        mode="single"
        options={withHeld(
          environments
            .filter((env) => env.key !== search.environment)
            .map((env) => ({ value: env.key, label: environmentLabel(i18n, env) })),
          compared ? [compared] : [],
        )}
        value={compared ? [compared] : []}
        onChange={(values) => {
          const [other] = values;
          void navigate({
            search: (prev) => ({
              ...prev,
              cursor: undefined,
              differs_between:
                other && search.environment ? `${search.environment},${other}` : undefined,
            }),
            replace: true,
          });
        }}
      />
      {search.view === "stale" ? (
        <FacetFilter
          label={t`Stale for`}
          options={staleReasons.map((value) => ({
            value,
            label: staleReasonName(i18n, value),
          }))}
          {...staleReason}
        />
      ) : null}
    </>
  );
}

/**
 * The flags of one search, a page at a time. The server pages forward
 * only, by the cursor in the address; the cursors of the pages seen
 * before are kept here, so "Previous" goes back one page at a time.
 */
function FlagsPages({
  project,
  search,
  ready,
  environments,
  newFlag,
}: {
  project: string;
  search: FlagsSearch;
  /** Whether the environment the list shows is known, which a state filter is judged in. */
  ready: boolean;
  environments: readonly Environment[];
  newFlag: ReactNode;
}) {
  const { t } = useLingui();
  const navigate = Route.useNavigate();
  const page = useQuery({ ...flagsQuery(project, search), enabled: ready });
  // The cursor of every page before this one, the first page's as none;
  // an address opened on a later page has seen none, and goes back to
  // the first. The pages seen belong to one set of filters, so other
  // filters start again from their first page; they are dropped here
  // rather than by mounting the list afresh, which would blank the table
  // instead of keeping it while the new filters' page loads.
  const { cursor: _page, create: _dialog, ...filters } = search;
  const filtersSeen = JSON.stringify(filters);
  const [pages, setPages] = useState<{ of: string; seen: (string | undefined)[] }>({
    of: filtersSeen,
    seen: [],
  });
  if (pages.of !== filtersSeen) setPages({ of: filtersSeen, seen: [] });
  const seen = pages.of === filtersSeen ? pages.seen : [];
  const setSeen = (next: (string | undefined)[]) => setPages({ of: filtersSeen, seen: next });
  // Pages and filters replace the address rather than adding to the
  // history, since the pages seen are remembered on the screen: going back
  // leaves the list instead of walking through its pages.
  const open = (cursor: string | undefined) =>
    void navigate({ search: (prev) => ({ ...prev, cursor }), replace: true });
  // The facets are cleared, the search with them; the environment, the
  // view and the order are how the flags are shown, not which, and stay.
  const clear = () =>
    void navigate({
      search: (prev) => ({
        ...prev,
        ...Object.fromEntries(flagsFacets.map((name) => [name, undefined])),
        q: undefined,
        cursor: undefined,
      }),
      replace: true,
    });

  if (page.isError) {
    return <QueryError error={page.error} onRetry={() => void page.refetch()} />;
  }
  if (page.data?.items.length === 0 && !search.cursor) {
    if (isFlagsFiltered(search)) {
      return (
        <Card list>
          <EmptyState
            icon={<FlagIcon />}
            title={<Trans>No flag matches these filters.</Trans>}
            action={
              <Button variant="outline" onClick={clear}>
                <Trans>Clear filters</Trans>
              </Button>
            }
          />
        </Card>
      );
    }
    // A view is not a filter: an empty one says there are none rather
    // than offering to clear it.
    if (search.view === "archived") {
      return (
        <Card list>
          <EmptyState icon={<FlagIcon />} title={<Trans>No flag is archived.</Trans>} />
        </Card>
      );
    }
    if (search.view === "stale") {
      return (
        <Card list>
          <EmptyState
            icon={<HourglassIcon />}
            title={<Trans>No flag is stale.</Trans>}
            description={
              <Trans>
                A flag shows up here once it outlives its expected removal, stops being evaluated,
                loses its owner, finishes its rollout or keeps an overdue experiment.
              </Trans>
            }
          />
        </Card>
      );
    }
    return (
      <Card list>
        <EmptyState
          icon={<FlagIcon />}
          title={<Trans>This project has no flag yet.</Trans>}
          description={
            <Trans>A new flag is off in every environment until it is switched on.</Trans>
          }
          action={newFlag}
        />
      </Card>
    );
  }

  const next = page.data?.next_cursor ?? undefined;
  const count = page.data?.items.length ?? 0;
  // Where this page starts is known unless the address opened a later page.
  const from = !search.cursor ? 1 : seen.length > 0 ? seen.length * flagsPageSize + 1 : undefined;
  return (
    <>
      <FlagsTable
        project={project}
        search={search}
        flags={page.data?.items ?? []}
        loading={page.isPending}
        environments={environments}
      />
      {page.data ? (
        <ListFooter
          label={t`Pages of flags`}
          count={count}
          total={page.data.total}
          from={from}
          items={(n) => t`${plural(n, { one: "# flag", other: "# flags" })}`}
          busy={page.isFetching}
          onPrevious={
            search.cursor
              ? () => {
                  setSeen(seen.slice(0, -1));
                  open(seen.at(-1));
                }
              : undefined
          }
          onNext={
            next === undefined
              ? undefined
              : () => {
                  setSeen([...seen, search.cursor]);
                  open(next);
                }
          }
        />
      ) : null}
    </>
  );
}

/** A flag's "Stale" mark, naming its reasons on hover, on focus and to a screen reader. */
function StaleBadge({ reasons }: { reasons: readonly StaleReason[] }) {
  const { i18n, t } = useLingui();
  const names = reasons.map((reason) => staleReasonName(i18n, reason)).join(", ");
  return (
    <Tooltip content={t`Stale for: ${names}`}>
      {/* Focusable, so a keyboard reaches the reasons the tooltip names. */}
      <Badge variant="muted" tabIndex={0} className="shrink-0">
        <Trans context="A mark beside one flag's name">Stale</Trans>
      </Badge>
    </Tooltip>
  );
}

/** How many of a flag's tags a row shows before counting the rest. */
const tagsShown = 2;

function Tags({ tags }: { tags: readonly string[] }) {
  const { t } = useLingui();
  if (tags.length === 0) return null;
  const rest = tags.slice(tagsShown);
  const more = rest.length;
  return (
    <ul aria-label={t`Tags`} className="flex flex-wrap items-center gap-1">
      {tags.slice(0, tagsShown).map((tag) => (
        <li key={tag}>
          <Badge
            variant="muted"
            className="inline-block max-w-40 truncate align-middle"
            title={tag}
          >
            {tag}
          </Badge>
        </li>
      ))}
      {more > 0 ? (
        <li>
          <Tooltip content={rest.join(", ")}>
            <Badge variant="muted" tabIndex={0}>
              <span aria-hidden>+{more}</span>
              <span className="sr-only">{t`${plural(more, { one: "# more tag", other: "# more tags" })}`}</span>
            </Badge>
          </Tooltip>
        </li>
      ) : null}
    </ul>
  );
}

function FlagsTable({
  project,
  search,
  flags,
  loading,
  environments,
}: {
  project: string;
  search: FlagsSearch;
  flags: FlagListItem[];
  loading: boolean;
  environments: readonly Environment[];
}) {
  const { i18n, t } = useLingui();
  const navigate = Route.useNavigate();
  const { names: owners } = useKnownMembers(project);
  const { environment } = search;
  const current = environments.find((env) => env.key === environment);
  const sort: FlagsSort = search.sort ?? "key";
  const sortBy = (value: string) =>
    void navigate({
      search: (prev) => ({
        ...prev,
        cursor: undefined,
        sort: value === "name" || value === "updated" ? value : undefined,
      }),
      replace: true,
    });

  const columns = useMemo<TableColumn<FlagListItem>[]>(() => {
    const where = current ? environmentLabel(i18n, current) : "—";
    return [
      {
        id: "flag",
        header: () => (
          <SortHeader
            label={t`Flag`}
            choices={[
              { value: "key", label: t`Key` },
              { value: "name", label: t`Name` },
            ]}
            value={sort}
            direction="ascending"
            onSort={sortBy}
          />
        ),
        cell: ({ row }) => (
          // The table holds this column in view at a bounded width, so a long
          // name or key is cut short rather than covering the other columns.
          <span className="flex min-w-0 flex-col">
            <span className="flex min-w-0 items-center gap-2">
              <Link
                to="/projects/$project/flags/$flag/targeting"
                params={{ project, flag: row.original.key }}
                search={{ environment }}
                title={row.original.name}
                className="truncate font-medium underline-offset-4 hover:underline"
              >
                {row.original.name}
              </Link>
              {row.original.stale_reasons.length > 0 ? (
                <StaleBadge reasons={row.original.stale_reasons} />
              ) : null}
            </span>
            <code className="truncate font-mono text-xs text-muted-foreground">
              {row.original.key}
            </code>
          </span>
        ),
      },
      { id: "type", header: t`Type`, cell: ({ row }) => flagTypeName(i18n, row.original.type) },
      {
        id: "state",
        header: t`State in ${where}`,
        cell: ({ row }) => (
          <StateCell
            state={row.original.states.find((state) => state.environment === environment)}
          />
        ),
      },
      {
        id: "environments",
        header: t`All environments`,
        cell: ({ row }) => (
          <EnvironmentStrip environments={environments} states={row.original.states} />
        ),
      },
      {
        id: "owner",
        header: t`Owner`,
        cell: ({ row }) => (owners ? madeBy(i18n, owners, row.original.owner) : null),
      },
      { id: "tags", header: t`Tags`, cell: ({ row }) => <Tags tags={row.original.tags} /> },
      {
        id: "updated",
        header: () => (
          <SortHeader
            label={t`Updated`}
            choices={[{ value: "updated", label: t`Updated` }]}
            value={sort}
            direction="descending"
            onSort={sortBy}
          />
        ),
        cell: ({ row }) => (
          <span className="text-xs whitespace-nowrap text-muted-foreground">
            <Moment value={row.original.updated_at} relative />
          </span>
        ),
      },
    ];
    // sortBy navigates from the address it is given, so it needs no memo of its own.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, environment, environments, i18n, owners, project, sort, t]);

  return (
    <Card list>
      <Table
        caption={t`Flags`}
        hideCaption
        stickyFirstColumn
        columns={columns}
        data={flags}
        loading={loading}
        getRowId={(flag) => flag.id}
        sorted={
          sort === "updated"
            ? { column: "updated", direction: "descending" }
            : { column: "flag", direction: "ascending" }
        }
      />
    </Card>
  );
}
