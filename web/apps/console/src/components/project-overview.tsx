import type { Environment, ProjectSummary } from "@flagnetic/api";
import { Trans, useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { useId } from "react";

import { Moment } from "@/components/moment";
import { EnvironmentName } from "@/components/protected-mark";
import { QueryError } from "@/components/query-error";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { StatCard } from "@/components/ui/stat-card";
import { formatNumber } from "@/i18n/format";

const statsClassName = "grid grid-cols-2 gap-4 xl:grid-cols-4 max-sm:grid-cols-1";

/**
 * The project's four headline figures from its project summary: flags,
 * running experiments, change requests awaiting the member and SDKs seen
 * in the past day, each but the last opening the list it counts.
 */
export function ProjectStats({
  project,
  summary,
  error,
  onRetry,
}: {
  project: string;
  summary: ProjectSummary | undefined;
  error?: unknown;
  onRetry?: () => void;
}) {
  const { i18n, t } = useLingui();
  if (error) return <QueryError error={error} onRetry={onRetry} />;
  if (!summary) {
    return (
      <div className={statsClassName}>
        {[0, 1, 2, 3].map((index) => (
          <Skeleton key={index} className="min-h-32 rounded-xl" />
        ))}
      </div>
    );
  }
  const n = (value: number) => formatNumber(i18n, value);
  const { flags, experiments, sdks_seen_24h: sdks } = summary;
  const temporary = n(flags.temporary);
  const stale = n(flags.stale);
  const draft = n(experiments.draft);
  const stopped = n(experiments.stopped);
  const server = n(sdks.server);
  const client = n(sdks.client);
  return (
    <div className={statsClassName}>
      <StatCard
        label={t`Flags`}
        value={n(flags.total)}
        sub={t`${temporary} temporary · ${stale} stale`}
        link={{ to: "/projects/$project/flags", params: { project } }}
      />
      <StatCard
        label={t`Experiments running`}
        value={n(experiments.running)}
        sub={t`${draft} draft · ${stopped} stopped`}
        link={{ to: "/projects/$project/experiments", params: { project } }}
      />
      <StatCard
        label={t`Change requests`}
        value={n(summary.change_requests_awaiting_me)}
        sub={t`awaiting your decision`}
        link={{
          to: "/projects/$project/change-requests",
          params: { project },
          search: { tab: "awaiting" },
        }}
      />
      <StatCard
        label={t`SDKs seen, 24 h`}
        value={n(sdks.server + sdks.client)}
        sub={t`${server} server · ${client} client`}
      />
    </div>
  );
}

/**
 * Each environment of the project as a card, in environment order, with
 * its figures from the project summary: flags on of the project's flags,
 * running experiments, SDKs seen in the past day and when its ruleset last
 * changed. A card opens the environment's page. Until the summary is read,
 * or when it could not be, the cards name the environments only.
 */
export function EnvironmentCards({
  project,
  environments,
  summary,
}: {
  project: string;
  environments: Environment[];
  summary: ProjectSummary | undefined;
}) {
  const { i18n, t } = useLingui();
  const heading = useId();
  const figures = new Map(summary?.environments.map((entry) => [entry.key, entry]));
  const n = (value: number) => formatNumber(i18n, value);

  return (
    <section aria-labelledby={heading} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        {/* The note stays out of the heading, so the section is named by it alone. */}
        <div className="flex flex-wrap items-baseline gap-x-2">
          <h2 id={heading} className="text-base/6 font-medium">
            <Trans>Environments</Trans>
          </h2>
          <span className="text-xs text-muted-foreground">
            <Trans>SDKs seen in the last 24 h</Trans>
          </span>
        </div>
        <Link
          to="/projects/$project/environments"
          params={{ project }}
          className="text-sm text-muted-foreground hover:text-foreground hover:underline"
        >
          <Trans>Manage environments</Trans>
        </Link>
      </div>
      <ul
        aria-label={t`Environments`}
        className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-3"
      >
        {environments.map((environment) => {
          const figure = figures.get(environment.key);
          const on = n(figure?.flags_on ?? 0);
          const total = n(summary?.flags.total ?? 0);
          const running = n(figure?.experiments_running ?? 0);
          return (
            <li key={environment.id} className="min-w-0">
              <Card className="relative h-full transition-colors focus-within:outline-2 focus-within:outline-ring hover:bg-accent/40">
                <CardContent className="gap-3 p-4">
                  <h3 className="min-w-0 font-medium break-words">
                    {/* The whole card is the link's target, its name the environment's. */}
                    <Link
                      to="/projects/$project/environments/$environment"
                      params={{ project, environment: environment.key }}
                      className="outline-none after:absolute after:inset-0 after:rounded-xl"
                    >
                      <EnvironmentName environment={environment} />
                    </Link>
                  </h3>
                  {figure ? (
                    <dl className="grid grid-cols-[1fr_auto] gap-x-2 gap-y-1 text-xs">
                      <dt className="text-muted-foreground">
                        <Trans>Flags on</Trans>
                      </dt>
                      <dd className="text-right tabular-nums">{t`${on} of ${total}`}</dd>
                      <dt className="text-muted-foreground">
                        <Trans>Experiments</Trans>
                      </dt>
                      <dd className="text-right tabular-nums">{t`${running} running`}</dd>
                      <dt className="text-muted-foreground">
                        <Trans>SDKs seen</Trans>
                      </dt>
                      <dd className="text-right tabular-nums">
                        {n(figure.sdks_seen_24h.server + figure.sdks_seen_24h.client)}
                      </dd>
                      <dt className="text-muted-foreground">
                        <Trans>Changed</Trans>
                      </dt>
                      <dd className="text-right">
                        <Moment value={figure.last_changed_at} relative />
                      </dd>
                    </dl>
                  ) : null}
                </CardContent>
              </Card>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
