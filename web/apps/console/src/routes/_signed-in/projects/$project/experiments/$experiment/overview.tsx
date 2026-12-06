import type { Environment, Experiment, ExperimentAlert, Flag } from "@flagnetic/api";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo } from "react";

import { Can } from "@/components/can";
import { ExperimentAlertsSection } from "@/components/experiment-alerts";
import { ExperimentAssignmentCard } from "@/components/experiment-assignment";
import { ExperimentStatusCard } from "@/components/experiment-transitions";
import { QueryError } from "@/components/query-error";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { EnvironmentName } from "@/components/ui/environment-picker";
import { Lamp } from "@/components/ui/lamp";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, type TableColumn } from "@/components/ui/table";
import { formatNumber } from "@/i18n/format";
import { alertKindName, isOverdue } from "@/lib/experiment-alerts";
import { useExperimentPage } from "@/lib/experiment-page";
import { experimentActions, holdingRules } from "@/lib/experiment-transitions";
import {
  environmentsQuery,
  experimentAlertsQuery,
  experimentExposuresQuery,
  experimentStartedQuery,
  flagQuery,
  experimentQuery,
} from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";
import { useNowPassing } from "@/lib/use-now";

export const Route = createFileRoute(
  "/_signed-in/projects/$project/experiments/$experiment/overview",
)({
  staticData: { crumb: msg`Overview` },
  loader: ({ context, params: { project, experiment } }) =>
    readAhead(context, (read) => [
      read(environmentsQuery(project)),
      read(experimentQuery(project, experiment)).then(({ id, flag, started_at, environments }) =>
        Promise.all([
          read(flagQuery(project, flag)),
          started_at && read(experimentStartedQuery(project, id)),
          environments.length > 0 &&
            read(experimentAlertsQuery(project, experiment, { active: true })),
          ...environments.map((environment) =>
            read(experimentExposuresQuery(project, experiment, environment)),
          ),
        ]),
      ),
    ]),
  component: ExperimentOverview,
});

/**
 * Where the experiment stands: its status and what it tests, how units are
 * assigned with the lookup, the environments holding it with what each
 * shows, and every alert it has had.
 */
function ExperimentOverview() {
  const { t } = useLingui();
  const { project, experiment, ask, editing } = useExperimentPage();
  const started = useQuery({
    ...experimentStartedQuery(project, experiment.id),
    enabled: experiment.started_at !== null,
  });
  // Overdue changes with the UTC day; the page read since is near enough.
  const now = useNowPassing([]);
  const growing = experimentActions(experiment.status).has("grow");

  return (
    <>
      <ExperimentStatusCard
        project={project}
        experiment={experiment}
        editing={editing}
        // The query holds what the note's write answered; the page reads it there.
        onChanged={() => undefined}
        startedBy={started.data?.actor.name}
        overdue={isOverdue(experiment, now)}
      />
      <ExperimentAssignmentCard
        project={project}
        experiment={experiment}
        actions={
          growing ? (
            <Can permission="experiment.edit" whenMissing="disable">
              <Button
                variant="outline"
                size="sm"
                disabled={editing}
                aria-label={t`Grow traffic allocation`}
                onClick={() => ask("grow")}
              >
                <Trans>Grow</Trans>
              </Button>
            </Can>
          ) : undefined
        }
      />
      <HoldingEnvironmentsCard project={project} experiment={experiment} />
      <ExperimentAlertsSection project={project} experiment={experiment} />
    </>
  );
}

/** One environment holding the experiment, with what the table says of it. */
type HoldingRow = {
  environment: Environment;
  on: boolean;
  positions: number[];
};

/**
 * The environments whose rules serve the experiment: whether its flag is
 * on there, which rules serve it, how many units were first exposed and
 * which alerts are active. Each opens the environment's results.
 */
function HoldingEnvironmentsCard({
  project,
  experiment,
}: {
  project: string;
  experiment: Experiment;
}) {
  const environments = useQuery(environmentsQuery(project));
  const flag = useQuery(flagQuery(project, experiment.flag));
  const alerts = useQuery({
    ...experimentAlertsQuery(project, experiment.key, { active: true }),
    enabled: experiment.environments.length > 0,
  });

  let body;
  if (environments.isError || flag.isError) {
    const failed = environments.isError ? environments : flag;
    body = <QueryError error={failed.error} onRetry={() => void failed.refetch()} />;
  } else if (experiment.environments.length === 0) {
    body = (
      <p className="text-sm text-muted-foreground">
        <Trans>
          No rule serves it: an environment holds the experiment once a rule of its flag serves it
          there.
        </Trans>
      </p>
    );
  } else if (environments.data === undefined || flag.data === undefined) {
    body = <Skeleton className="h-24 w-full" />;
  } else {
    body = (
      <HoldingTable
        project={project}
        experiment={experiment}
        rows={holdingRows(experiment, environments.data, flag.data)}
        alerts={alerts.data?.items ?? []}
      />
    );
  }

  return (
    <Card aria-labelledby="experiment-holding">
      <CardHeader
        titleId="experiment-holding"
        title={<Trans>Holding environments</Trans>}
        description={
          <Trans>The environments where a rule of the flag serves this experiment.</Trans>
        }
      />
      {experiment.environments.length > 0 && environments.data && flag.data ? (
        <CardContent flush>{body}</CardContent>
      ) : (
        <CardContent>{body}</CardContent>
      )}
    </Card>
  );
}

/** The rows of the holding environments, in the project's order. */
function holdingRows(
  experiment: Experiment,
  environments: Environment[],
  flag: Flag,
): HoldingRow[] {
  const rules = holdingRules(flag, experiment.key);
  return environments
    .filter((environment) => experiment.environments.includes(environment.key))
    .map((environment) => ({
      environment,
      on: flag.environments.find((each) => each.environment === environment.key)?.on ?? false,
      positions: rules
        .filter((rule) => rule.environment === environment.key)
        .map((rule) => rule.position),
    }));
}

function HoldingTable({
  project,
  experiment,
  rows,
  alerts,
}: {
  project: string;
  experiment: Experiment;
  rows: HoldingRow[];
  alerts: readonly ExperimentAlert[];
}) {
  const { i18n, t } = useLingui();
  const columns = useMemo<TableColumn<HoldingRow>[]>(
    () => [
      {
        id: "environment",
        header: t`Environment`,
        cell: ({ row }) => (
          <Link
            to="/projects/$project/experiments/$experiment/results"
            params={{ project, experiment: experiment.key }}
            search={{ environment: row.original.environment.key }}
            className="inline-flex items-center gap-1 font-medium hover:underline"
          >
            <EnvironmentName environment={row.original.environment} wrap />
          </Link>
        ),
      },
      {
        id: "state",
        header: t`Flag state`,
        cell: ({ row }) => <Lamp on={row.original.on} />,
      },
      {
        id: "rule",
        header: t`Rule`,
        cell: ({ row }) => {
          const positions = row.original.positions.join(", ");
          return row.original.positions.length === 1 ? t`Rule ${positions}` : t`Rules ${positions}`;
        },
      },
      {
        id: "exposed",
        header: t`Units first exposed`,
        cell: ({ row }) => (
          <FirstExposed
            project={project}
            experiment={experiment.key}
            environment={row.original.environment.key}
          />
        ),
      },
      {
        id: "alerts",
        header: t`Alerts`,
        cell: ({ row }) => {
          const active = alerts.filter(
            (alert) => alert.environment === row.original.environment.key,
          );
          return active.length === 0 ? (
            <span className="text-muted-foreground">{t`None`}</span>
          ) : (
            <ul className="flex flex-col gap-0.5 text-destructive">
              {active.map((alert) => (
                <li key={alert.id}>{alertKindName(i18n, alert.kind)}</li>
              ))}
            </ul>
          );
        },
      },
    ],
    [alerts, experiment.key, i18n, project, t],
  );
  return (
    <Table
      caption={t`Holding environments`}
      hideCaption
      columns={columns}
      data={rows}
      getRowId={(row) => row.environment.key}
    />
  );
}

/** How many units were first exposed to the experiment in one environment, as the rollup counted them. */
function FirstExposed({
  project,
  experiment,
  environment,
}: {
  project: string;
  experiment: string;
  environment: string;
}) {
  const { i18n, t } = useLingui();
  const exposures = useQuery(experimentExposuresQuery(project, experiment, environment));
  if (exposures.isError)
    return <span className="text-muted-foreground">{t`Could not be read`}</span>;
  if (exposures.data === undefined) return <Skeleton className="h-4 w-12" />;
  const total = exposures.data.variations.reduce((sum, row) => sum + row.first_exposures, 0);
  return <span className="tabular-nums">{formatNumber(i18n, total)}</span>;
}
