import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { DayRangePicker } from "@/components/daily-chart";
import { FlagEvaluations } from "@/components/flag-evaluations";
import { QueryError } from "@/components/query-error";
import { EnvironmentBar } from "@/components/ui/environment-bar";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { dayRangeOf, daysSearchOf, rangeOf } from "@/lib/daily-counts";
import { validateFlagEvaluationsSearch } from "@/lib/flag-detail";
import { useFlagPage } from "@/lib/flag-page";
import { environmentsQuery, flagEvaluationsQuery, flagQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";
import { useEnvironmentInAddress, shownEnvironment } from "@/lib/use-environment-in-address";

export const Route = createFileRoute("/_signed-in/projects/$project/flags/$flag/evaluations")({
  validateSearch: validateFlagEvaluationsSearch,
  loader: ({ context, params: { project, flag }, location }) => {
    const search = validateFlagEvaluationsSearch(location.search as Record<string, unknown>);
    return readAhead(context, (read) => [
      Promise.all([read(flagQuery(project, flag)), read(environmentsQuery(project))]).then(
        ([{ environments: configured }, environments]) => {
          const keys = new Set(configured.map(({ environment }) => environment));
          const shown = shownEnvironment(
            project,
            environments.filter(({ key }) => keys.has(key)),
            search.environment,
          );
          return shown
            ? read(
                flagEvaluationsQuery(project, flag, shown, rangeOf(new Date(), dayRangeOf(search))),
              )
            : undefined;
        },
      ),
    ]);
  },
  component: FlagEvaluationsTab,
});

/**
 * Whether code still reads the flag, one environment at a time: the
 * environment from the bar, the days from the range, as charts or as a
 * table, each held in the address.
 */
function FlagEvaluationsTab() {
  const { t } = useLingui();
  const { project, flag } = useFlagPage();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const environments = useQuery(environmentsQuery(project));
  const keys = new Set(flag.environments.map((configuration) => configuration.environment));
  const choices = (environments.data ?? []).filter((environment) => keys.has(environment.key));
  const { environment, choose } = useEnvironmentInAddress(
    project,
    environments.data ? choices : undefined,
    { resets: [] },
  );
  const shown = choices.find((candidate) => candidate.key === environment);

  // Without the environments there is nothing to choose or count: say so,
  // rather than leave an empty bar.
  if (environments.isError && environments.data === undefined) {
    return <QueryError error={environments.error} onRetry={() => void environments.refetch()} />;
  }
  return (
    <div className="flex flex-col gap-4">
      <EnvironmentBar
        environments={choices}
        value={environment}
        onChange={choose}
        states={flag.environments.map(({ environment: key, on }) => ({ environment: key, on }))}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <DayRangePicker
          value={dayRangeOf(search)}
          onChange={(days) =>
            void navigate({
              search: (prev) => ({ ...prev, days: daysSearchOf(days) }),
              replace: true,
            })
          }
        />
        <SegmentedControl
          label={t`View`}
          param="view"
          resets={[]}
          options={[
            { value: "chart", label: t`Chart` },
            { value: "table", label: t`Table` },
          ]}
        />
      </div>
      {shown ? (
        <FlagEvaluations
          // Another environment's counts start from their own read.
          key={shown.key}
          project={project}
          flag={flag}
          environment={shown.key}
          environmentName={shown.name}
          days={dayRangeOf(search)}
          view={search.view ?? "chart"}
        />
      ) : null}
    </div>
  );
}
