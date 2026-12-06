import { msg } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMemo } from "react";

import { DayRangePicker } from "@/components/daily-chart";
import { ExperimentResults } from "@/components/experiment-exposures";
import { QueryError } from "@/components/query-error";
import { Card, CardContent } from "@/components/ui/card";
import { EnvironmentBar } from "@/components/ui/environment-bar";
import { Skeleton } from "@/components/ui/skeleton";
import { dayRangeOf, daysSearchOf, rangeOf } from "@/lib/daily-counts";
import { useExperimentPage } from "@/lib/experiment-page";
import {
  resultsEnvironment,
  resultsEnvironments,
  validateExperimentResultsSearch,
} from "@/lib/experiment-health";
import {
  environmentsQuery,
  experimentConflictsQuery,
  experimentExposuresQuery,
  experimentQuery,
  experimentTimelineQuery,
} from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";
import { useNowPassing } from "@/lib/use-now";

export const Route = createFileRoute(
  "/_signed-in/projects/$project/experiments/$experiment/results",
)({
  staticData: { crumb: msg`Results` },
  validateSearch: validateExperimentResultsSearch,
  loader: ({ context, params: { project, experiment }, location }) => {
    const search = validateExperimentResultsSearch(location.search as Record<string, unknown>);
    return readAhead(context, (read) => [
      Promise.all([
        read(experimentQuery(project, experiment)),
        read(environmentsQuery(project)),
      ]).then(([{ environments: holding }, environments]) => {
        const offered = resultsEnvironments(
          environments.map(({ key }) => key),
          holding,
        );
        const shown = resultsEnvironment(offered, search.environment) ?? offered[0];
        if (shown === undefined) return undefined;
        const { from, to } = rangeOf(new Date(), dayRangeOf(search));
        return Promise.all([
          read(experimentExposuresQuery(project, experiment, shown)),
          read(experimentTimelineQuery(project, experiment, shown, { from, to })),
          read(experimentConflictsQuery(project, experiment, shown)),
        ]);
      }),
    ]);
  },
  component: ExperimentResultsTab,
});

/**
 * The experiment's results, one environment at a time: chips of the
 * environments holding it, every environment when none does, and the
 * range of days the Per day card covers, both held in the address.
 */
function ExperimentResultsTab() {
  const { project, experiment } = useExperimentPage();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const environments = useQuery(environmentsQuery(project));
  const days = dayRangeOf(search);
  // The days move on with the UTC day; the range read since is near enough.
  const now = useNowPassing([]);
  const range = useMemo(() => {
    const { from, to } = rangeOf(now, days);
    return { from, to };
  }, [now, days]);

  if (environments.isError) {
    return <QueryError error={environments.error} onRetry={() => void environments.refetch()} />;
  }
  if (environments.data === undefined) return <Skeleton className="h-40 w-full" />;
  if (environments.data.length === 0) {
    return (
      <Card>
        <CardContent>
          <p className="text-sm text-muted-foreground">
            <Trans>The project has no environment.</Trans>
          </p>
        </CardContent>
      </Card>
    );
  }

  const offered = resultsEnvironments(
    environments.data.map(({ key }) => key),
    experiment.environments,
  );
  const open = resultsEnvironment(offered, search.environment) ?? offered[0]!;
  const first = offered[0];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <EnvironmentBar
            environments={environments.data.filter(({ key }) => offered.includes(key))}
            // The environments holding the experiment are all shown; only
            // every environment of the project, offered when none holds
            // it, keeps the rest under More.
            wrap={offered.some((key) => experiment.environments.includes(key))}
            value={open}
            onChange={(environment) =>
              void navigate({
                search: (prev) => ({
                  ...prev,
                  environment: environment === first ? undefined : environment,
                }),
                replace: true,
              })
            }
          />
        </div>
        <DayRangePicker
          value={days}
          onChange={(next) =>
            void navigate({
              search: (prev) => ({ ...prev, days: daysSearchOf(next) }),
              replace: true,
            })
          }
        />
      </div>
      <ExperimentResults
        key={open}
        project={project}
        experiment={experiment}
        environment={open}
        range={range}
      />
    </div>
  );
}
