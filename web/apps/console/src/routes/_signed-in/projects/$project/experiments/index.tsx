import type { Experiment } from "@flagnetic/api";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, redirect, useNavigate } from "@tanstack/react-router";
import { ClockAlertIcon, FlaskConicalIcon, PlusIcon } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";

import { Can } from "@/components/can";
import { ExperimentCreateDialog } from "@/components/experiment-create-dialog";
import { ExperimentStatusBadge } from "@/components/experiment-status-badge";
import { QueryError } from "@/components/query-error";
import { Badge } from "@/components/ui/badge";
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
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { opensRow } from "@/components/ui/row-open";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Table, type TableColumn } from "@/components/ui/table";
import { Toolbar } from "@/components/ui/toolbar";
import { formatDay } from "@/i18n/format";
import { isOverdue } from "@/lib/experiment-alerts";
import {
  experimentsFacets,
  type ExperimentsSearch,
  experimentStatuses,
  experimentStatusName,
  isExperimentsFiltered,
  isOldExperimentsAddress,
  validateExperimentsSearch,
} from "@/lib/experiments";
import { madeBy } from "@/lib/project-members";
import {
  environmentsQuery,
  experimentsPageSize,
  experimentsQuery,
  experimentTagsQuery,
  flagChoicesQuery,
  unitTypesQuery,
} from "@/lib/queries";
import { readAhead, readKnownMembers } from "@/lib/read-ahead";
import { useKnownMembers } from "@/lib/use-known-members";
import { useNowPassing } from "@/lib/use-now";

export const Route = createFileRoute("/_signed-in/projects/$project/experiments/")({
  validateSearch: validateExperimentsSearch,
  // An address written before the views is rewritten to the view that
  // lists what it did, so the view it shows is the one the address names.
  beforeLoad: ({ location, params }) => {
    const raw = location.search as Record<string, unknown>;
    if (isOldExperimentsAddress(raw)) {
      // Read from the address itself: the routes above pass every
      // parameter through, the old ones included.
      throw redirect({
        to: "/projects/$project/experiments",
        params,
        search: validateExperimentsSearch(raw),
        replace: true,
      });
    }
  },
  loader: ({ context, params: { project }, location }) =>
    readAhead(context, (read) => [
      read(
        experimentsQuery(
          project,
          validateExperimentsSearch(location.search as Record<string, unknown>),
        ),
      ),
      read(flagChoicesQuery(project)),
      read(experimentTagsQuery(project)),
      read(environmentsQuery(project)),
      read(unitTypesQuery(project)),
      ...readKnownMembers(read, project, context.member),
    ]),
  component: Experiments,
});

/**
 * A project's experiments: the view, the search and the facets are in the
 * toolbar above the list, each held in the address; the list is read a
 * page at a time. Creating one opens a dialog over the list, for those
 * who may.
 */
function Experiments() {
  const { t } = useLingui();
  const { project } = Route.useParams();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { onReset } = useSearchFacetsReset(["q", ...experimentsFacets]);
  const list = useQuery(experimentsQuery(project, search));

  // The dialog is a search parameter, so a link opens it and Back closes it.
  const setCreating = (create: boolean) =>
    void navigate({
      search: (prev) => ({ ...prev, create: create ? true : undefined }),
      replace: !create,
    });

  const newExperiment = (
    <Can permission="experiment.edit" whenMissing="disable">
      <Button onClick={() => setCreating(true)}>
        <PlusIcon aria-hidden />
        <Trans>New experiment</Trans>
      </Button>
    </Can>
  );
  // The header's create action shows once the project is known to have
  // experiments: while the list loads, fails or is empty it would flicker
  // away, and the empty state carries it. A view, a filter or a later page
  // implies experiments exist, so they keep it in place.
  const known =
    Boolean(search.cursor) ||
    search.view !== undefined ||
    isExperimentsFiltered(search) ||
    (list.data?.items.length ?? 0) > 0;

  return (
    <Page>
      <PageHeader title={t`Experiments`} actions={known ? newExperiment : undefined} />
      <div className="flex flex-col gap-3">
        <SegmentedControl
          label={t`View`}
          param="view"
          options={[
            { value: "all", label: t`All` },
            { value: "attention", label: t`Needs attention` },
            { value: "archived", label: t`Archived` },
          ]}
        />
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
          facets={<ExperimentFacets project={project} search={search} />}
          filtered={isExperimentsFiltered(search)}
          onReset={onReset}
        />
      </div>
      <ExperimentPages
        project={project}
        search={search}
        // Filters and pages replace the address rather than adding to the
        // history, since the pages seen are remembered on the screen: going
        // back leaves the list instead of walking through its pages.
        onPage={(cursor) =>
          void navigate({ search: (prev) => ({ ...prev, cursor }), replace: true })
        }
        onClear={onReset}
        newExperiment={newExperiment}
      />
      <ExperimentCreateDialog
        project={project}
        open={search.create === true}
        onOpenChange={setCreating}
      />
    </Page>
  );
}

/**
 * The list's facets, each written to the search parameter the API takes.
 * The Archived view hides the Status facet, since it lists one status. A
 * value the address names that is not among those read is still offered,
 * so it can be seen and cleared: an archived flag, whose experiments are
 * still listed, or an owner whose grant is gone.
 */
function ExperimentFacets({ project, search }: { project: string; search: ExperimentsSearch }) {
  const { i18n, t } = useLingui();
  const flags = useQuery(flagChoicesQuery(project));
  const { names: owners } = useKnownMembers(project);
  const status = useSearchFacet("status");
  const flag = useSearchFacet("flag");
  const owner = useSearchFacet("owner");
  const tag = useSearchFacet("tag");

  const withHeld = (
    options: FacetFilterOption[],
    held: readonly string[],
    label = (v: string) => v,
  ) => [
    ...held
      .filter((value) => !options.some((option) => option.value === value))
      .map((value) => ({ value, label: label(value) })),
    ...options,
  ];
  const ownerOptions = [...(owners ?? new Map<string, string>())]
    .map(([value, label]) => ({ value, label }))
    .sort((a, b) => a.label.localeCompare(b.label, i18n.locale));
  const tags = useQuery(experimentTagsQuery(project));

  return (
    <>
      {search.view === "archived" ? null : (
        <FacetFilter
          label={t`Status`}
          options={experimentStatuses
            .filter((value) => value !== "archived")
            .map((value) => ({ value, label: experimentStatusName(i18n, value) }))}
          {...status}
        />
      )}
      <FacetFilter
        label={t`Flag`}
        options={withHeld(
          (flags.data ?? []).map((item) => ({ value: item.key, label: item.key })),
          flag.value,
        )}
        {...flag}
      />
      <FacetFilter
        label={t`Owner`}
        options={withHeld(ownerOptions, owner.value, () => t`A member without a grant here`)}
        {...owner}
      />
      <FacetFilter
        label={t`Tag`}
        options={withHeld(
          (tags.data ?? []).map((value) => ({ value, label: value })),
          tag.value,
        )}
        {...tag}
      />
    </>
  );
}

/**
 * The experiments of one search, a page at a time. The server pages
 * forward only, by the cursor in the address; the cursors of the pages
 * seen before are kept here, so "Previous" goes back one page at a time.
 */
function ExperimentPages({
  project,
  search,
  onPage,
  onClear,
  newExperiment,
}: {
  project: string;
  search: ExperimentsSearch;
  onPage: (cursor: string | undefined) => void;
  onClear: () => void;
  newExperiment: ReactNode;
}) {
  const { t } = useLingui();
  const page = useQuery(experimentsQuery(project, search));
  // The cursor of every page before this one, the first page's as none;
  // other filters start again from their first page.
  const { cursor: _page, create: _create, ...filters } = search;
  const filtersSeen = JSON.stringify(filters);
  const [pages, setPages] = useState<{ of: string; seen: (string | undefined)[] }>({
    of: filtersSeen,
    seen: [],
  });
  if (pages.of !== filtersSeen) setPages({ of: filtersSeen, seen: [] });
  const seen = pages.of === filtersSeen ? pages.seen : [];
  const setSeen = (next: (string | undefined)[]) => setPages({ of: filtersSeen, seen: next });

  if (page.isError) {
    return <QueryError error={page.error} onRetry={() => void page.refetch()} />;
  }
  if (page.data?.items.length === 0 && !search.cursor) {
    if (isExperimentsFiltered(search)) {
      return (
        <Card list>
          <EmptyState
            icon={<FlaskConicalIcon />}
            title={<Trans>No experiment matches these filters.</Trans>}
            action={
              <Button variant="outline" onClick={onClear}>
                <Trans>Clear filters</Trans>
              </Button>
            }
          />
        </Card>
      );
    }
    if (search.view === "attention") {
      return (
        <Card list>
          <EmptyState
            icon={<FlaskConicalIcon />}
            title={<Trans>No experiment needs attention.</Trans>}
            description={
              <Trans>
                An experiment needs a look when it runs past its expected end, has an alert nobody
                acknowledged, or is stopped while SDKs still evaluate its flag.
              </Trans>
            }
          />
        </Card>
      );
    }
    if (search.view === "archived") {
      return (
        <Card list>
          <EmptyState icon={<FlaskConicalIcon />} title={<Trans>No archived experiment.</Trans>} />
        </Card>
      );
    }
    return (
      <Card list>
        <EmptyState
          icon={<FlaskConicalIcon />}
          title={<Trans>This project has no experiment yet.</Trans>}
          description={
            <Trans>
              An experiment compares the variations of one flag on a unit type. It starts as a draft
              and changes nothing until it is started.
            </Trans>
          }
          action={newExperiment}
        />
      </Card>
    );
  }

  const items = page.data?.items ?? [];
  const next = page.data?.next_cursor ?? undefined;
  return (
    <>
      <ExperimentsTable project={project} experiments={items} loading={page.isPending} />
      {page.data ? (
        <ListFooter
          label={t`Pages of experiments`}
          count={items.length}
          total={page.data.total}
          // Every page before this one is full.
          from={seen.length * experimentsPageSize + 1}
          items={(n) => t`${plural(n, { one: "# experiment", other: "# experiments" })}`}
          busy={page.isFetching}
          onPrevious={
            search.cursor !== undefined
              ? () => {
                  setSeen(seen.slice(0, -1));
                  onPage(seen.at(-1));
                }
              : undefined
          }
          onNext={
            next !== undefined
              ? () => {
                  setSeen([...seen, search.cursor]);
                  onPage(next);
                }
              : undefined
          }
        />
      ) : null}
    </>
  );
}

/** The environments whose rules serve an experiment, by the project's names. */
function HoldingEnvironments({
  keys,
  nameOf,
}: {
  keys: readonly string[];
  nameOf: (key: string) => string;
}) {
  const { t } = useLingui();
  if (keys.length === 0) {
    return (
      <span className="text-muted-foreground">
        <Trans>No rule serves it</Trans>
      </span>
    );
  }
  return (
    <ul aria-label={t`Holding environments`} className="flex flex-wrap gap-x-2">
      {keys.map((key) => (
        <li key={key}>{nameOf(key)}</li>
      ))}
    </ul>
  );
}

function ExperimentsTable({
  project,
  experiments,
  loading,
}: {
  project: string;
  experiments: Experiment[];
  loading: boolean;
}) {
  const { i18n, t } = useLingui();
  const { names: owners } = useKnownMembers(project);
  const environments = useQuery(environmentsQuery(project));
  // Overdue changes with the UTC day; the page read since is near enough.
  const now = useNowPassing([]);
  const columns = useMemo<TableColumn<Experiment>[]>(() => {
    const nameOf = (key: string) =>
      environments.data?.find((environment) => environment.key === key)?.name ?? key;
    return [
      {
        id: "experiment",
        header: t`Experiment`,
        cell: ({ row }) => (
          <span className="flex min-w-0 flex-col">
            <Link
              {...opensRow}
              to="/projects/$project/experiments/$experiment/overview"
              params={{ project, experiment: row.original.key }}
              className="truncate font-medium underline-offset-4 hover:underline"
            >
              {row.original.name}
            </Link>
            <code className="truncate font-mono text-xs text-muted-foreground">
              {row.original.key}
            </code>
          </span>
        ),
      },
      {
        id: "status",
        header: t`Status`,
        cell: ({ row }) => {
          const alerts = row.original.active_alerts;
          return (
            <span className="flex flex-col items-start gap-1">
              <ExperimentStatusBadge status={row.original.status} />
              {alerts > 0 ? (
                <span className="text-xs whitespace-nowrap text-destructive">
                  {t`${plural(alerts, { one: "# alert", other: "# alerts" })}`}
                </span>
              ) : null}
            </span>
          );
        },
      },
      {
        id: "flag",
        header: t`Flag`,
        cell: ({ row }) => (
          <Link
            to="/projects/$project/flags/$flag"
            params={{ project, flag: row.original.flag }}
            className="font-mono text-xs hover:underline"
          >
            {row.original.flag}
          </Link>
        ),
      },
      {
        id: "holding",
        header: t`Holding environments`,
        cell: ({ row }) => <HoldingEnvironments keys={row.original.environments} nameOf={nameOf} />,
      },
      {
        id: "owner",
        header: t`Owner`,
        cell: ({ row }) => (owners ? madeBy(i18n, owners, row.original.owner) : null),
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
        id: "expected_end",
        header: t`Expected end`,
        cell: ({ row }) =>
          row.original.expected_end_at ? (
            <span className="flex flex-col gap-1">
              <time
                dateTime={row.original.expected_end_at}
                className="text-xs whitespace-nowrap text-muted-foreground"
              >
                {formatDay(i18n, row.original.expected_end_at)}
              </time>
              {isOverdue(row.original, now) ? (
                <Badge variant="muted" className="flex w-fit items-center gap-1 whitespace-nowrap">
                  <ClockAlertIcon aria-hidden className="size-3" />
                  <Trans>Overdue</Trans>
                </Badge>
              ) : null}
            </span>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
      },
    ];
  }, [environments.data, i18n, now, owners, project, t]);
  return (
    <Card list>
      <Table
        caption={t`Experiments`}
        hideCaption
        stickyFirstColumn
        columns={columns}
        data={experiments}
        loading={loading}
        getRowId={(experiment) => experiment.id}
      />
    </Card>
  );
}
