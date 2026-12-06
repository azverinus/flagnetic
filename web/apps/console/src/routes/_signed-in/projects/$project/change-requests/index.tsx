import type { ChangeRequest } from "@flagnetic/api";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { GitPullRequestArrowIcon, LockIcon } from "lucide-react";
import { useMemo, useState } from "react";

import { ChangeRequestStateBadge } from "@/components/change-request-state-badge";
import { EnvironmentName } from "@/components/protected-mark";
import { QueryError } from "@/components/query-error";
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
import { formatDateTime } from "@/i18n/format";
import { useCan, useMissingPermissionReason } from "@/lib/access";
import {
  changeRequestKindName,
  changeRequestKinds,
  changeRequestsFacets,
  type ChangeRequestsSearch,
  changeRequestStateName,
  changeRequestStates,
  type ChangeRequestsTab,
  isChangeRequestsFiltered,
  validateChangeRequestsSearch,
} from "@/lib/change-requests";
import { environmentLabel } from "@/lib/environments";
import {
  changeRequestsQuery,
  environmentsQuery,
  flagChoicesQuery,
  meQuery,
  projectMembersQuery,
} from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";

export const Route = createFileRoute("/_signed-in/projects/$project/change-requests/")({
  validateSearch: validateChangeRequestsSearch,
  loader: ({ context, params: { project }, location }) =>
    readAhead(context, (read) => [
      read(
        changeRequestsQuery(
          project,
          validateChangeRequestsSearch(location.search as Record<string, unknown>),
          context.member?.id,
        ),
      ),
      read(environmentsQuery(project)),
      read(projectMembersQuery(project)),
      read(flagChoicesQuery(project)),
    ]),
  component: ChangeRequests,
});

/**
 * A project's change requests: the view and the facets are in the toolbar
 * above the list, each held in the address; the list is read a page at a
 * time.
 */
function ChangeRequests() {
  const { t } = useLingui();
  const { project } = Route.useParams();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { onReset } = useSearchFacetsReset(changeRequestsFacets);
  return (
    <Page>
      <PageHeader title={t`Change requests`} />
      <div className="flex flex-col gap-3">
        <ChangeRequestViews search={search} />
        <Toolbar
          facets={<ChangeRequestFacets project={project} tab={search.tab ?? "all"} />}
          filtered={isChangeRequestsFiltered(search)}
          onReset={onReset}
        />
      </div>
      <ChangeRequestPages
        project={project}
        search={search}
        // Filters and pages replace the address rather than adding to the
        // history, since the pages seen are remembered on the screen: going
        // back leaves the list instead of walking through its pages.
        onPage={(cursor) =>
          void navigate({ search: (prev) => ({ ...prev, cursor }), replace: true })
        }
        onClear={onReset}
      />
    </Page>
  );
}

/**
 * Which change requests the list shows. All of them is the address
 * without a view, so an address written before the views keeps its list.
 * A view starts again from the first page and drops the facet it fixes:
 * only open change requests await a decision, and the caller's own are
 * those the caller wrote.
 */
function ChangeRequestViews({ search }: { search: ChangeRequestsSearch }) {
  const { t } = useLingui();
  const navigate = useNavigate({ from: Route.fullPath });
  return (
    <SegmentedControl
      label={t`View`}
      options={[
        { value: "awaiting", label: t`Awaiting my decision` },
        { value: "mine", label: t`Mine` },
        { value: "all", label: t`All` },
      ]}
      value={search.tab ?? "all"}
      onValueChange={(next) =>
        void navigate({
          search: (prev) => ({
            ...prev,
            cursor: undefined,
            tab: next === "awaiting" || next === "mine" ? next : undefined,
            ...(next === "awaiting" ? { state: undefined } : {}),
            ...(next === "mine" ? { author: undefined } : {}),
          }),
          replace: true,
        })
      }
    />
  );
}

/** The schedule facet's choices, as the address holds them. */
const scheduleChoices = { scheduled: true, unscheduled: false } as const;

/**
 * The list's facets, each written to the search parameter the API takes.
 * A view hides the facet it fixes. A value the address names that is not
 * among those read is still offered, so it can be seen and cleared: an
 * archived flag, whose change requests are still listed, or an author who
 * is a project token or a member whose grant is gone.
 */
function ChangeRequestFacets({ project, tab }: { project: string; tab: ChangeRequestsTab }) {
  const { i18n, t } = useLingui();
  const navigate = useNavigate({ from: Route.fullPath });
  const scheduled = Route.useSearch({ select: (search) => search.scheduled });
  const environments = useQuery(environmentsQuery(project));
  const members = useQuery(projectMembersQuery(project));
  const flags = useQuery(flagChoicesQuery(project));
  const state = useSearchFacet("state");
  const kind = useSearchFacet("kind");
  const flag = useSearchFacet("flag");
  const environment = useSearchFacet("environment");
  const author = useSearchFacet("author");

  const withHeld = (options: FacetFilterOption[], held: readonly string[]) => [
    ...held
      .filter((value) => !options.some((option) => option.value === value))
      .map((value) => ({ value, label: value })),
    ...options,
  ];

  return (
    <>
      {tab === "awaiting" ? null : (
        <FacetFilter
          label={t`State`}
          options={changeRequestStates.map((value) => ({
            value,
            label: changeRequestStateName(i18n, value),
          }))}
          {...state}
        />
      )}
      <FacetFilter
        label={t`Kind`}
        options={changeRequestKinds.map((value) => ({
          value,
          label: changeRequestKindName(i18n, value),
        }))}
        {...kind}
      />
      <FacetFilter
        label={t`Flag`}
        options={withHeld(
          (flags.data ?? []).map((item) => ({ value: item.key, label: item.key })),
          flag.value,
        )}
        {...flag}
      />
      <FacetFilter
        label={t`Environment`}
        options={withHeld(
          (environments.data ?? []).map((item) => ({
            value: item.key,
            label: environmentLabel(i18n, item),
          })),
          environment.value,
        )}
        {...environment}
      />
      <FacetFilter
        label={t`Schedule`}
        mode="single"
        options={[
          { value: "scheduled", label: t`Scheduled` },
          { value: "unscheduled", label: t`Not scheduled` },
        ]}
        value={scheduled === undefined ? [] : [scheduled ? "scheduled" : "unscheduled"]}
        onChange={(values) => {
          const [choice] = values;
          void navigate({
            search: (prev) => ({
              ...prev,
              cursor: undefined,
              scheduled:
                choice === "scheduled" || choice === "unscheduled"
                  ? scheduleChoices[choice]
                  : undefined,
            }),
            replace: true,
          });
        }}
      />
      {tab === "mine" ? null : (
        <FacetFilter
          label={t`Author`}
          options={withHeld(
            (members.data ?? []).map((member) => ({
              value: member.member,
              label: member.display_name,
            })),
            author.value,
          )}
          {...author}
        />
      )}
    </>
  );
}

/**
 * The change requests of one search, a page at a time. The server pages
 * forward only, by the cursor in the address; the cursors of the pages
 * seen before are kept here, so "Previous" goes back one page at a time.
 */
function ChangeRequestPages({
  project,
  search,
  onPage,
  onClear,
}: {
  project: string;
  search: ChangeRequestsSearch;
  onPage: (cursor: string | undefined) => void;
  onClear: () => void;
}) {
  const { t } = useLingui();
  const canDecide = useCan("change_request.approve");
  const missing = useMissingPermissionReason("change_request.approve");
  const me = useQuery(meQuery);
  const member = me.data?.member?.id;
  // A caller who is not a member, such as an instance admin acting
  // without one, has written no change request.
  const authorless = search.tab === "mine" && me.isSuccess && member === undefined;
  const page = useQuery({
    ...changeRequestsQuery(project, search, member),
    // The caller's own are asked for by the caller's identifier, known
    // once the caller is read.
    enabled: search.tab !== "mine" || member !== undefined,
  });
  const { cursor: _page, ...filters } = search;
  const filtersSeen = JSON.stringify(filters);
  const [pages, setPages] = useState<{ of: string; seen: (string | undefined)[] }>({
    of: filtersSeen,
    seen: [],
  });
  if (pages.of !== filtersSeen) setPages({ of: filtersSeen, seen: [] });
  const seen = pages.of === filtersSeen ? pages.seen : [];
  const setSeen = (next: (string | undefined)[]) => setPages({ of: filtersSeen, seen: next });

  if (search.tab === "awaiting" && !canDecide) {
    return (
      <Card list>
        <EmptyState
          icon={<LockIcon />}
          title={<Trans>No change request awaits your decision.</Trans>}
          description={missing}
        />
      </Card>
    );
  }
  if (authorless) {
    return (
      <Card list>
        <EmptyState
          icon={<GitPullRequestArrowIcon />}
          title={<Trans>You have proposed no change request here.</Trans>}
        />
      </Card>
    );
  }
  if (page.isError) {
    return <QueryError error={page.error} onRetry={() => void page.refetch()} />;
  }
  if (page.data?.items.length === 0 && !search.cursor) {
    if (isChangeRequestsFiltered(search)) {
      return (
        <Card list>
          <EmptyState
            icon={<GitPullRequestArrowIcon />}
            title={<Trans>No change request matches these filters.</Trans>}
            action={
              <Button variant="outline" onClick={onClear}>
                <Trans>Clear filters</Trans>
              </Button>
            }
          />
        </Card>
      );
    }
    return (
      <Card list>
        <EmptyState
          icon={<GitPullRequestArrowIcon />}
          title={
            search.tab === "awaiting" ? (
              <Trans>No change request awaits your decision.</Trans>
            ) : search.tab === "mine" ? (
              <Trans>You have proposed no change request here.</Trans>
            ) : (
              <Trans>This project has no change request yet.</Trans>
            )
          }
          description={
            <Trans>
              A change to a protected environment is proposed as a change request from the flag's
              configuration.
            </Trans>
          }
        />
      </Card>
    );
  }

  const items = page.data?.items ?? [];
  const next = page.data?.next_cursor ?? undefined;
  return (
    <>
      <ChangeRequestsTable project={project} changeRequests={items} loading={page.isPending} />
      {page.data ? (
        <ListFooter
          label={t`Pages of change requests`}
          count={items.length}
          // The rows of this page: the list answers no total, so the count
          // says nothing of how many more await a decision.
          items={(n) => t`${plural(n, { one: "# change request", other: "# change requests" })}`}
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

/** Only a change request that can still apply has a time ahead of it. */
function waits(state: ChangeRequest["state"]): boolean {
  return state === "draft" || state === "open" || state === "approved";
}

function ChangeRequestsTable({
  project,
  changeRequests,
  loading,
}: {
  project: string;
  changeRequests: ChangeRequest[];
  loading: boolean;
}) {
  const { i18n, t } = useLingui();
  const environments = useQuery(environmentsQuery(project));
  const columns = useMemo<TableColumn<ChangeRequest>[]>(() => {
    const environmentName = (key: string) => {
      const environment = environments.data?.find((candidate) => candidate.key === key);
      return environment ? <EnvironmentName environment={environment} /> : key;
    };
    return [
      {
        id: "title",
        header: t`Change request`,
        cell: ({ row }) => {
          const { id, title, flag, segment, experiment } = row.original;
          return (
            <span className="flex min-w-0 flex-col">
              <Link
                {...opensRow}
                to="/projects/$project/change-requests/$changeRequest"
                params={{ project, changeRequest: id }}
                className="truncate font-medium hover:underline"
              >
                {title}
              </Link>
              {flag ? (
                <Link
                  to="/projects/$project/flags/$flag"
                  params={{ project, flag }}
                  className="truncate font-mono text-xs text-muted-foreground hover:underline"
                >
                  {flag}
                </Link>
              ) : (
                <span className="truncate font-mono text-xs text-muted-foreground">
                  {segment ?? experiment}
                </span>
              )}
            </span>
          );
        },
      },
      {
        id: "state",
        header: t`State`,
        cell: ({ row }) => <ChangeRequestStateBadge state={row.original.state} />,
      },
      {
        id: "apply_at",
        header: t`Applies at`,
        cell: ({ row }) => {
          const { apply_at, schedule_failure, state } = row.original;
          if (!waits(state)) return null;
          if (apply_at === null) {
            return (
              <span className="whitespace-nowrap text-muted-foreground">
                <Trans>By hand</Trans>
              </span>
            );
          }
          return (
            <span className="flex flex-col whitespace-nowrap">
              <time dateTime={apply_at}>{formatDateTime(i18n, apply_at)}</time>
              {schedule_failure !== null ? (
                <span className="text-xs text-destructive">
                  {schedule_failure.stopped ? t`Failed, stopped` : t`Failed`}
                </span>
              ) : null}
            </span>
          );
        },
      },
      {
        id: "environment",
        header: t`Environment`,
        cell: ({ row }) =>
          row.original.environment ? environmentName(row.original.environment) : null,
      },
      {
        id: "author",
        header: t`Author`,
        cell: ({ row }) => row.original.author.name,
      },
      {
        id: "updated",
        header: t`Updated`,
        cell: ({ row }) => (
          <time dateTime={row.original.updated_at} className="whitespace-nowrap">
            {formatDateTime(i18n, row.original.updated_at)}
          </time>
        ),
      },
    ];
  }, [environments.data, i18n, project, t]);
  return (
    <Card list>
      <Table
        caption={t`Change requests`}
        hideCaption
        stickyFirstColumn
        columns={columns}
        data={changeRequests}
        loading={loading}
        getRowId={(changeRequest) => changeRequest.id}
      />
    </Card>
  );
}
