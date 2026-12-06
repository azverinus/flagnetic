import type { AuditEntry } from "@flagnetic/api";
import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ExternalLinkIcon, HistoryIcon } from "lucide-react";
import { useMemo, useState } from "react";

import { BeforeAfter } from "@/components/audit-entry-sheet";
import type { Place } from "@/components/audit-log";
import { ExpandableHistory } from "@/components/expandable-history";
import { useEnvironmentPlace } from "@/components/project-audit";
import { QueryError } from "@/components/query-error";
import { ExperimentDiff } from "@/components/structural-diff-view";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { ListFooter } from "@/components/ui/list-footer";
import { useExperimentPage } from "@/lib/experiment-page";
import { experimentSides } from "@/lib/experiments";
import { experimentHistoryQuery, environmentsQuery, experimentQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";
import { diffExperiments } from "@/lib/structural-diff";

export const Route = createFileRoute(
  "/_signed-in/projects/$project/experiments/$experiment/history",
)({
  staticData: { crumb: msg`History` },
  loader: ({ context, params: { project, experiment } }) =>
    readAhead(context, (read) => [
      read(experimentQuery(project, experiment)).then(({ id }) =>
        read(experimentHistoryQuery(project, id, undefined)),
      ),
      read(environmentsQuery(project)),
    ]),
  component: ExperimentHistory,
});

/**
 * What changed on the experiment, newest first and a page at a time; a
 * row opens in place to what it changed, and to its audit entry.
 */
function ExperimentHistory() {
  const { t } = useLingui();
  const { project, experiment, nameOf } = useExperimentPage();
  const environmentPlace = useEnvironmentPlace(project);
  const place = useMemo<Place>(
    () => ({
      label: environmentPlace.label,
      // The definition and the status are the same in every environment.
      of: (entry) => (entry.environment_id ? environmentPlace.of(entry) : t`Every environment`),
    }),
    [environmentPlace, t],
  );
  // The cursor of the page shown, and those of the pages before it, so
  // "Previous" goes back one page at a time.
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const cursor = cursors.at(-1);
  const page = useQuery(experimentHistoryQuery(project, experiment.id, cursor));

  if (page.isError) {
    return <QueryError error={page.error} onRetry={() => void page.refetch()} />;
  }
  if (page.data?.items.length === 0 && cursor === undefined) {
    return (
      <Card list>
        <EmptyState
          icon={<HistoryIcon />}
          title={<Trans>Nothing has changed on this experiment yet.</Trans>}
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
          caption={t`History of the experiment`}
          entries={entries}
          loading={page.isPending}
          place={place}
          diff={(entry) => <EntryChanges entry={entry} nameOf={nameOf} />}
          actions={(entry) => (
            <Button variant="ghost" size="icon" asChild>
              <Link
                to="/projects/$project/audit/$entry"
                params={{ project, entry: entry.id }}
                aria-label={t`Open the audit entry`}
                title={t`Open the audit entry`}
              >
                <ExternalLinkIcon aria-hidden />
              </Link>
            </Button>
          )}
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
 * What an entry changed: item by item where both sides hold the
 * experiment and the comparison finds what a member edits; its fields
 * before and after otherwise, as when it was created or deleted, or only
 * its salts or decision changed.
 */
function EntryChanges({
  entry,
  nameOf,
}: {
  entry: AuditEntry;
  nameOf: (member: string) => string;
}) {
  const { before, after } = experimentSides(entry);
  const changes = before && after ? diffExperiments(before, after) : [];
  if (changes.length > 0) return <ExperimentDiff changes={changes} nameOf={nameOf} />;
  return <BeforeAfter before={entry.before} after={entry.after} />;
}
