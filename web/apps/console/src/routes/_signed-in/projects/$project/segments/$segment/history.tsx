import type { AuditEntry } from "@flagnetic/api";
import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { HistoryIcon } from "lucide-react";
import { useState } from "react";

import type { Place } from "@/components/audit-log";
import { BeforeAfter } from "@/components/audit-entry-sheet";
import { ExpandableHistory } from "@/components/expandable-history";
import { QueryError } from "@/components/query-error";
import { SegmentDiff } from "@/components/structural-diff-view";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { ListFooter } from "@/components/ui/list-footer";
import { segmentHistoryQuery, segmentQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";
import { segmentSides } from "@/lib/segments";
import { diffSegments } from "@/lib/structural-diff";

export const Route = createFileRoute("/_signed-in/projects/$project/segments/$segment/history")({
  staticData: { crumb: msg`History` },
  loader: ({ context, params: { project, segment } }) =>
    readAhead(context, (read) => [
      read(segmentQuery(project, segment)).then(({ id }) =>
        read(segmentHistoryQuery(project, id, undefined)),
      ),
    ]),
  component: SegmentHistory,
});

/**
 * What changed on the segment, newest first and a page at a time; a row
 * opens in place to what it changed. A segment is the same in every
 * environment, so every entry happened in all of them.
 */
function SegmentHistory() {
  const { t } = useLingui();
  const { project, segment: key } = Route.useParams();
  const segment = useQuery(segmentQuery(project, key));
  // The cursor of the page shown, and those of the pages before it, so
  // "Previous" goes back one page at a time.
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const cursor = cursors.at(-1);
  const id = segment.data?.id ?? "";
  const page = useQuery({ ...segmentHistoryQuery(project, id, cursor), enabled: id !== "" });

  const place: Place = { label: t`Environment`, of: () => t`Every environment` };

  if (page.isError) {
    return <QueryError error={page.error} onRetry={() => void page.refetch()} />;
  }
  if (page.data?.items.length === 0 && cursor === undefined) {
    return (
      <Card list>
        <EmptyState
          icon={<HistoryIcon />}
          title={<Trans>Nothing has changed on this segment yet.</Trans>}
        />
      </Card>
    );
  }
  const entries = page.data?.items ?? [];
  const next = page.data?.next_cursor ?? undefined;
  return (
    <div className="flex flex-col gap-3">
      <Card list>
        <ExpandableHistory
          caption={t`History of the segment`}
          entries={entries}
          loading={page.isPending}
          place={place}
          diff={(entry) => <EntryChanges entry={entry} />}
        />
      </Card>
      <ListFooter
        label={t`Pages of the history`}
        count={entries.length}
        items={(n) => t`${plural(n, { one: "# change", other: "# changes" })}`}
        busy={page.isFetching}
        onPrevious={cursors.length > 1 ? () => setCursors(cursors.slice(0, -1)) : undefined}
        onNext={next === undefined ? undefined : () => setCursors([...cursors, next])}
      />
    </div>
  );
}

/**
 * What an entry changed: item by item where both sides hold the segment,
 * its fields before and after otherwise, as when it was created.
 */
function EntryChanges({ entry }: { entry: AuditEntry }) {
  const { before, after } = segmentSides(entry);
  if (before && after) return <SegmentDiff changes={diffSegments(before, after)} />;
  return <BeforeAfter before={entry.before} after={entry.after} />;
}
