import type { SegmentListItem } from "@flagnetic/api";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { LockIcon, PlusIcon, UsersRoundIcon } from "lucide-react";
import { useMemo } from "react";

import { Can } from "@/components/can";
import { Moment } from "@/components/moment";
import { QueryError } from "@/components/query-error";
import { SegmentCreateDialog } from "@/components/segment-create-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { FacetFilter, useSearchFacet, useSearchFacetsReset } from "@/components/ui/facet-filter";
import { ListFooter } from "@/components/ui/list-footer";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { opensRow } from "@/components/ui/row-open";
import { Table, type TableColumn } from "@/components/ui/table";
import { Toolbar } from "@/components/ui/toolbar";
import { formatNumber } from "@/i18n/format";
import { segmentsQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";
import { filterSegments, validateSegmentsSearch } from "@/lib/segments";

export const Route = createFileRoute("/_signed-in/projects/$project/segments/")({
  validateSearch: validateSegmentsSearch,
  loader: ({ context, params: { project } }) =>
    readAhead(context, (read) => [read(segmentsQuery(project))]),
  component: Segments,
});

/**
 * A project's segments with how many flags' rules name each, filtered by
 * what the address holds; creating one opens a dialog over the list, for
 * those who may.
 */
function Segments() {
  const { t } = useLingui();
  const { project } = Route.useParams();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const segments = useQuery(segmentsQuery(project));
  const privateFacet = useSearchFacet("private", { resets: [] });
  const reset = useSearchFacetsReset(["private"], { resets: [] });

  // The dialog is a search parameter, so a link opens it and Back closes it.
  const setCreating = (create: boolean) =>
    void navigate({
      search: (prev) => ({ ...prev, create: create ? true : undefined }),
      replace: !create,
    });

  const newSegment = (
    <Can permission="segment.edit" whenMissing="disable">
      <Button onClick={() => setCreating(true)}>
        <PlusIcon aria-hidden />
        <Trans>New segment</Trans>
      </Button>
    </Can>
  );

  let body;
  if (segments.isError) {
    body = <QueryError error={segments.error} onRetry={() => void segments.refetch()} />;
  } else if (segments.data?.length === 0) {
    body = (
      <Card list>
        <EmptyState
          icon={<UsersRoundIcon />}
          title={<Trans>This project has no segment yet.</Trans>}
          description={
            <Trans>A segment names a group of contexts once, for the rules of every flag.</Trans>
          }
          action={newSegment}
        />
      </Card>
    );
  } else {
    const shown = filterSegments(segments.data ?? [], search);
    body = (
      <>
        <Toolbar
          search={{
            value: search.q ?? "",
            placeholder: t`Key or name`,
            onChange: (q) =>
              void navigate({
                search: (prev) => ({ ...prev, q: q.trim() || undefined }),
                replace: true,
              }),
          }}
          facets={
            <FacetFilter
              label={t`Private`}
              options={[
                { value: "private", label: t`Private` },
                { value: "not_private", label: t`Not private` },
              ]}
              {...privateFacet}
            />
          }
          {...reset}
        />
        {segments.data && shown.length === 0 ? (
          <Card list>
            <EmptyState
              icon={<UsersRoundIcon />}
              title={<Trans>No segment matches these filters.</Trans>}
              action={
                <Button
                  variant="outline"
                  onClick={() =>
                    void navigate({
                      search: (prev) => ({ ...prev, q: undefined, private: undefined }),
                      replace: true,
                    })
                  }
                >
                  <Trans>Clear filters</Trans>
                </Button>
              }
            />
          </Card>
        ) : (
          <SegmentsTable project={project} segments={shown} loading={segments.isPending} />
        )}
        {segments.data ? (
          <ListFooter
            label={t`Pages of segments`}
            count={shown.length}
            items={(n) => t`${plural(n, { one: "# segment", other: "# segments" })}`}
          />
        ) : null}
      </>
    );
  }

  return (
    <Page>
      <PageHeader
        title={t`Segments`}
        actions={(segments.data?.length ?? 0) > 0 ? newSegment : undefined}
      />
      {body}
      <SegmentCreateDialog
        project={project}
        open={search.create === true}
        onOpenChange={setCreating}
        inAddress
      />
    </Page>
  );
}

function SegmentsTable({
  project,
  segments,
  loading,
}: {
  project: string;
  segments: SegmentListItem[];
  loading: boolean;
}) {
  const { i18n, t } = useLingui();
  const columns = useMemo<TableColumn<SegmentListItem>[]>(
    () => [
      {
        id: "segment",
        header: t`Segment`,
        cell: ({ row }) => (
          <span className="flex flex-col">
            <Link
              {...opensRow}
              to="/projects/$project/segments/$segment/definition"
              params={{ project, segment: row.original.key }}
              className="font-medium underline-offset-4 hover:underline"
            >
              {row.original.name}
            </Link>
            <code className="font-mono text-xs text-muted-foreground">{row.original.key}</code>
          </span>
        ),
      },
      {
        id: "private",
        header: t`Private`,
        cell: ({ row }) =>
          row.original.private ? (
            <Badge variant="muted">
              <LockIcon aria-hidden className="size-3" />
              <Trans>Private</Trans>
            </Badge>
          ) : (
            <span className="text-muted-foreground">
              <Trans>No</Trans>
            </span>
          ),
      },
      {
        id: "conditions",
        header: t`Conditions`,
        cell: ({ row }) => formatNumber(i18n, row.original.conditions.length),
      },
      {
        id: "usage",
        header: t`Used by flags`,
        cell: ({ row }) => formatNumber(i18n, row.original.usage_count),
      },
      {
        id: "updated",
        header: t`Updated`,
        cell: ({ row }) => (
          <span className="text-xs text-muted-foreground">
            <Moment value={row.original.updated_at} relative />
          </span>
        ),
      },
    ],
    [i18n, project, t],
  );
  return (
    <Card list>
      <Table
        caption={t`Segments`}
        hideCaption
        columns={columns}
        data={segments}
        loading={loading}
        getRowId={(segment) => segment.id}
      />
    </Card>
  );
}
