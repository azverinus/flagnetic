import { deleteSegment, type Segment } from "@flagnetic/api";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, Outlet, useNavigate } from "@tanstack/react-router";
import { CopyIcon, LockIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { Moment } from "@/components/moment";
import { QueryError } from "@/components/query-error";
import { type SegmentCopy, SegmentCreateDialog } from "@/components/segment-create-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Page } from "@/components/ui/page";
import { PageHeader, PageTitle } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { TabLinks } from "@/components/ui/tabs";
import { useCan, useMissingPermissionReason } from "@/lib/access";
import { ApiError, unwrap } from "@/lib/errors";
import { ifMatch } from "@/lib/http";
import { entityEntriesQuery, segmentQuery, segmentsQuery, segmentUsagesQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";
import { segmentCloneOf, usedByFlags } from "@/lib/segments";

/**
 * One segment as a page: its header and the tabs Definition, Used by and
 * History, each its own address under the segment's.
 */
export const Route = createFileRoute("/_signed-in/projects/$project/segments/$segment")({
  staticData: { crumb: { param: "segment" } },
  loader: ({ context, params: { project, segment } }) =>
    readAhead(context, (read) => [
      read(segmentQuery(project, segment)).then(({ id }) =>
        read(entityEntriesQuery(project, "segment", id, 1)),
      ),
      read(segmentUsagesQuery(project, segment)),
    ]),
  component: SegmentLayout,
});

function SegmentLayout() {
  const { project, segment: key } = Route.useParams();
  const segment = useQuery(segmentQuery(project, key));

  if (segment.isError && segment.error instanceof ApiError && segment.error.status === 404) {
    return <SegmentNotFound project={project} />;
  }
  // A refetch that failed keeps the data it held, and with it the page.
  if (segment.isError && segment.data === undefined) {
    return (
      <Page>
        <QueryError error={segment.error} onRetry={() => void segment.refetch()} />
      </Page>
    );
  }
  if (segment.data === undefined) {
    return (
      <Page aria-busy>
        <Skeleton className="h-9 w-64" />
        <Skeleton className="h-24 w-full" />
      </Page>
    );
  }
  // Another segment's page starts afresh: its dialogs are its own.
  return <SegmentFrame key={`${project}/${key}`} project={project} segment={segment.data} />;
}

function SegmentNotFound({ project }: { project: string }) {
  return (
    <Page measure="form">
      <PageTitle>
        <Trans>Segment not found</Trans>
      </PageTitle>
      <p className="text-sm text-muted-foreground">
        <Trans>The project has no segment with this key. It may have been deleted.</Trans>
      </p>
      <Button className="self-start" asChild variant="outline">
        <Link to="/projects/$project/segments" params={{ project }}>
          <Trans>Go to the segments</Trans>
        </Link>
      </Button>
    </Page>
  );
}

/**
 * The segment's header, what it is, how many conditions it holds, how
 * many flags use it and who changed it last, with Clone and Delete, then
 * its tabs.
 */
function SegmentFrame({ project, segment }: { project: string; segment: Segment }) {
  const { i18n, t } = useLingui();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const key = segment.key;
  const usages = useQuery(segmentUsagesQuery(project, key));
  const latest = useQuery(entityEntriesQuery(project, "segment", segment.id, 1));
  const canClone = useCan("segment.edit");
  const cannotClone = useMissingPermissionReason("segment.edit");
  const canDelete = useCan("segment.delete");
  const cannotDelete = useMissingPermissionReason("segment.delete");
  const [copy, setCopy] = useState<SegmentCopy>();
  const [deleting, setDeleting] = useState(false);

  const remove = useMutation({
    mutationFn: () =>
      unwrap(deleteSegment({ path: { project, segment: key }, headers: ifMatch(segment.version) })),
    meta: { toast: false },
    onSuccess: async () => {
      toast.success(t`The segment ${key} is deleted.`);
      void queryClient.invalidateQueries({ queryKey: segmentsQuery(project).queryKey });
      // The draft of its definition goes with the segment, so leaving
      // does not ask about it.
      await navigate({
        to: "/projects/$project/segments",
        params: { project },
        ignoreBlocker: true,
      });
      queryClient.removeQueries({ queryKey: segmentQuery(project, key).queryKey });
    },
    onError: (error) => {
      // The dialog explains the refusal; what refused it is read again,
      // so confirming once more is based on it.
      if (error instanceof ApiError && error.code === "version_mismatch") {
        void queryClient.invalidateQueries({ queryKey: segmentQuery(project, key).queryKey });
      }
      if (error instanceof ApiError && error.code === "in_use") void usages.refetch();
    },
  });

  const conditions = segment.conditions.length;
  const flags = usages.data === undefined ? undefined : usedByFlags(usages.data);
  const entry = latest.data?.[0];
  const actor = entry?.actor.name ?? "";
  const params = { project, segment: key };

  return (
    <Page>
      <PageHeader
        title={segment.name}
        badge={
          segment.private ? (
            <Badge variant="muted">
              <LockIcon aria-hidden className="size-3" />
              <Trans>Private</Trans>
            </Badge>
          ) : undefined
        }
        meta={[
          <code key="key" className="font-mono text-xs text-foreground-secondary">
            {key}
          </code>,
          t`${plural(conditions, { one: "# condition", other: "# conditions" })}`,
          flags === undefined
            ? null
            : t`Used by ${plural(flags, { one: "# flag", other: "# flags" })}`,
          entry ? (
            <span key="updated">
              <Trans>
                Updated <Moment value={entry.occurred_at} relative /> by {actor}
              </Trans>
            </span>
          ) : (
            <span key="updated">
              <Trans>
                Updated <Moment value={segment.updated_at} relative />
              </Trans>
            </span>
          ),
        ]}
        more={
          <>
            <DropdownMenuItem
              disabled={!canClone}
              title={canClone ? undefined : cannotClone}
              onSelect={() => setCopy({ source: key, ...segmentCloneOf(i18n, segment) })}
            >
              <CopyIcon aria-hidden />
              <Trans>Clone</Trans>
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!canDelete}
              title={canDelete ? undefined : cannotDelete}
              className="text-destructive focus:text-destructive"
              onSelect={() => {
                remove.reset();
                setDeleting(true);
              }}
            >
              <Trash2Icon aria-hidden />
              <Trans>Delete</Trans>
            </DropdownMenuItem>
          </>
        }
      />
      <TabLinks
        label={t`Segment`}
        links={[
          {
            to: "/projects/$project/segments/$segment/definition",
            params,
            label: t`Definition`,
          },
          { to: "/projects/$project/segments/$segment/used-by", params, label: t`Used by` },
          { to: "/projects/$project/segments/$segment/history", params, label: t`History` },
        ]}
      />
      <Outlet />
      <SegmentCreateDialog
        project={project}
        open={copy !== undefined}
        onOpenChange={(open) => !open && setCopy(undefined)}
        copy={copy}
      />
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={t`Delete ${key}`}
        confirmLabel={<Trans>Delete segment</Trans>}
        destructive
        pending={remove.isPending}
        refusal={remove.error}
        onConfirm={() => remove.mutate()}
      >
        <p>
          <Trans>
            The segment is deleted. This cannot be taken back; its audit entries stay. Refused while
            a rule of any flag, archived ones included, names it.
          </Trans>
        </p>
      </ConfirmDialog>
    </Page>
  );
}
