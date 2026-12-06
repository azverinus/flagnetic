import type { Experiment } from "@flagnetic/api";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { BellIcon, ClockAlertIcon, FlaskConicalIcon } from "lucide-react";
import { useMemo, useState } from "react";

import { ExperimentStatusBadge } from "@/components/experiment-status-badge";
import { QueryError } from "@/components/query-error";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { ListFooter } from "@/components/ui/list-footer";
import { opensRow } from "@/components/ui/row-open";
import { Table, type TableColumn } from "@/components/ui/table";
import { formatDay } from "@/i18n/format";
import { isOverdue } from "@/lib/experiment-alerts";
import { environmentExperimentsQuery } from "@/lib/queries";
import { useNowPassing } from "@/lib/use-now";

export type EnvironmentExperimentsProps = {
  project: string;
  environment: { key: string; name: string };
};

/**
 * The experiments the environment holds: those a rule of a flag serves
 * there, whether the flag is on or off, read a page at a time. Each says
 * its status, whether it is past its expected end or has an alert, and
 * which flag it compares.
 */
export function EnvironmentExperiments({ project, environment }: EnvironmentExperimentsProps) {
  const { t } = useLingui();
  // The cursors and sizes of the pages seen before the one shown, so
  // "Previous" goes back one page at a time and the footer says which rows
  // of the total are shown. The pages are the screen's, not the address's:
  // the list is short, and a link opens it from its start.
  const [seen, setSeen] = useState<{ cursor: string | undefined; rows: number }[]>([]);
  const [cursor, setCursor] = useState<string>();
  const page = useQuery(environmentExperimentsQuery(project, environment.key, cursor));
  const name = environment.name;

  if (page.isError) {
    return <QueryError error={page.error} onRetry={() => void page.refetch()} />;
  }
  if (page.data?.items.length === 0 && cursor === undefined) {
    return (
      <Card list>
        <EmptyState
          icon={<FlaskConicalIcon />}
          title={<Trans>No experiment runs in {name}.</Trans>}
          description={
            <Trans>
              An environment holds an experiment once a rule of its flag serves it there.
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
      <EnvironmentExperimentsTable
        project={project}
        environment={environment}
        experiments={items}
        loading={page.isPending}
      />
      {page.data ? (
        <ListFooter
          label={t`Pages of experiments`}
          count={items.length}
          total={page.data.total}
          from={1 + seen.reduce((sum, each) => sum + each.rows, 0)}
          items={(n) => t`${plural(n, { one: "# experiment", other: "# experiments" })}`}
          busy={page.isFetching}
          onPrevious={
            cursor !== undefined
              ? () => {
                  setSeen(seen.slice(0, -1));
                  setCursor(seen.at(-1)?.cursor);
                }
              : undefined
          }
          onNext={
            next !== undefined
              ? () => {
                  setSeen([...seen, { cursor, rows: items.length }]);
                  setCursor(next);
                }
              : undefined
          }
        />
      ) : null}
    </>
  );
}

/** Past its expected end, or holding an alert nobody acknowledged: what asks for a look. */
function AttentionMarkers({ experiment, now }: { experiment: Experiment; now: Date }) {
  const { t } = useLingui();
  const overdue = isOverdue(experiment, now);
  const alerts = experiment.active_alerts;
  if (!overdue && alerts === 0) return null;
  return (
    <ul aria-label={t`Needs attention`} className="flex flex-wrap gap-1">
      {overdue ? (
        <li>
          <Badge variant="muted" className="flex items-center gap-1 whitespace-nowrap">
            <ClockAlertIcon aria-hidden className="size-3" />
            <Trans>Overdue</Trans>
          </Badge>
        </li>
      ) : null}
      {alerts > 0 ? (
        <li>
          <Badge className="flex items-center gap-1 whitespace-nowrap border-destructive/50 text-destructive">
            <BellIcon aria-hidden className="size-3" />
            {t`${plural(alerts, { one: "# alert", other: "# alerts" })}`}
          </Badge>
        </li>
      ) : null}
    </ul>
  );
}

function EnvironmentExperimentsTable({
  project,
  environment,
  experiments,
  loading,
}: {
  project: string;
  environment: { key: string; name: string };
  experiments: Experiment[];
  loading: boolean;
}) {
  const { i18n, t } = useLingui();
  const { key, name } = environment;
  // Overdue changes with the UTC day; the page read since is near enough.
  const now = useNowPassing([]);
  const columns = useMemo<TableColumn<Experiment>[]>(
    () => [
      {
        id: "experiment",
        header: t`Experiment`,
        cell: ({ row }) => (
          <span className="flex flex-col gap-1">
            <Link
              {...opensRow}
              to="/projects/$project/experiments/$experiment"
              params={{ project, experiment: row.original.key }}
              className="flex flex-col hover:underline"
            >
              <span className="font-medium">{row.original.name}</span>
              <code className="font-mono text-xs break-all text-muted-foreground">
                {row.original.key}
              </code>
            </Link>
            <AttentionMarkers experiment={row.original} now={now} />
          </span>
        ),
      },
      {
        id: "status",
        header: t`Status`,
        cell: ({ row }) => <ExperimentStatusBadge status={row.original.status} />,
      },
      {
        id: "flag",
        header: t`Flag`,
        cell: ({ row }) => (
          <Link
            to="/projects/$project/flags/$flag/targeting"
            params={{ project, flag: row.original.flag }}
            search={{ environment: key }}
            className="font-mono text-xs hover:underline"
          >
            {row.original.flag}
          </Link>
        ),
      },
      {
        id: "expected_end",
        header: t`Expected end`,
        cell: ({ row }) =>
          row.original.expected_end_at ? (
            <time dateTime={row.original.expected_end_at} className="whitespace-nowrap">
              {formatDay(i18n, row.original.expected_end_at)}
            </time>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
      },
    ],
    [i18n, key, now, project, t],
  );
  return (
    <Card list>
      <Table
        caption={t`Experiments in ${name}`}
        hideCaption
        columns={columns}
        data={experiments}
        loading={loading}
        getRowId={(experiment) => experiment.id}
      />
    </Card>
  );
}
