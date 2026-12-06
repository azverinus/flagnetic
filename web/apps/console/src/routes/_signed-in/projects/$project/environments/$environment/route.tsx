import type { Environment } from "@flagnetic/api";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, Outlet } from "@tanstack/react-router";
import { useEffect, useMemo } from "react";

import { CopyKey } from "@/components/copy-key";
import { DownloadRuleset } from "@/components/download-ruleset";
import { EnvironmentSwitcher } from "@/components/environment-switcher";
import { Moment } from "@/components/moment";
import { ProtectedMark } from "@/components/protected-mark";
import { QueryError } from "@/components/query-error";
import { Button } from "@/components/ui/button";
import { Page } from "@/components/ui/page";
import { PageHeader, PageTitle } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { TabLinks } from "@/components/ui/tabs";
import { formatNumber } from "@/i18n/format";
import { EnvironmentPageContext } from "@/lib/environment-page";
import { ApiError } from "@/lib/errors";
import { rememberLastEnvironment } from "@/lib/preferences";
import { environmentQuery, projectSummaryQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";

/**
 * One environment as a page: what it serves now, in figures, and the tabs
 * Flags, Experiments, SDKs, SDK keys and Settings, each its own address
 * under the environment's.
 */
export const Route = createFileRoute("/_signed-in/projects/$project/environments/$environment")({
  staticData: { crumb: { param: "environment", switcher: EnvironmentSwitcher } },
  loader: ({ context, params: { project, environment } }) =>
    readAhead(context, (read) => [
      read(environmentQuery(project, environment)),
      read(projectSummaryQuery(project)),
    ]),
  component: EnvironmentLayout,
});

function EnvironmentLayout() {
  const { project, environment: key } = Route.useParams();
  const environment = useQuery(environmentQuery(project, key));

  if (
    environment.isError &&
    environment.error instanceof ApiError &&
    environment.error.status === 404
  ) {
    return <EnvironmentNotFound project={project} />;
  }
  // A refetch that failed keeps the data it held, and with it the page.
  if (environment.isError && environment.data === undefined) {
    return (
      <Page>
        <QueryError error={environment.error} onRetry={() => void environment.refetch()} />
      </Page>
    );
  }
  if (environment.data === undefined) {
    return (
      <Page aria-busy>
        <Skeleton className="h-9 w-64" />
        <Skeleton className="h-40 w-full" />
      </Page>
    );
  }
  // Another environment's page starts afresh: its forms and dialogs are its own.
  return (
    <EnvironmentFrame key={`${project}/${key}`} project={project} environment={environment.data} />
  );
}

function EnvironmentNotFound({ project }: { project: string }) {
  return (
    <Page measure="form">
      <PageTitle>
        <Trans>Environment not found</Trans>
      </PageTitle>
      <p className="text-sm text-muted-foreground">
        <Trans>The project has no environment with this key. It may have been deleted.</Trans>
      </p>
      <Button className="self-start" asChild variant="outline">
        <Link to="/projects/$project/environments" params={{ project }}>
          <Trans>Go to the environments</Trans>
        </Link>
      </Button>
    </Page>
  );
}

/**
 * The environment's header: its name, then its key, its protection and
 * what it serves now from the project summary (flags on, SDKs seen in the
 * last day, its ruleset's last change); Download ruleset beside it. Under
 * it the tabs, and the tab open.
 */
function EnvironmentFrame({ project, environment }: { project: string; environment: Environment }) {
  const { i18n, t } = useLingui();
  const summary = useQuery(projectSummaryQuery(project));
  const key = environment.key;
  const figure = summary.data?.environments.find((each) => each.key === key);

  // Opening an environment's page makes it the one the project's flags
  // list and flags open in next, as choosing it there would.
  useEffect(() => rememberLastEnvironment(project, key), [project, key]);

  const params = useMemo(() => ({ project, environment: key }), [project, key]);
  const page = useMemo(() => ({ project, environment }), [project, environment]);

  const meta = [
    <CopyKey key="key" value={key} />,
    environment.protected ? <ProtectedMark key="protected" /> : null,
  ];
  if (summary.data && figure) {
    const on = formatNumber(i18n, figure.flags_on);
    const total = summary.data.flags.total;
    const seen = figure.sdks_seen_24h.server + figure.sdks_seen_24h.client;
    meta.push(
      <span key="on">{t`${on} of ${plural(total, { one: "# flag", other: "# flags" })} on`}</span>,
      <span key="sdks">
        {t`${plural(seen, { one: "# SDK seen in 24 h", other: "# SDKs seen in 24 h" })}`}
      </span>,
      <span key="changed">
        <Trans>
          Last change <Moment value={figure.last_changed_at} relative />
        </Trans>
      </span>,
    );
  }

  return (
    <Page>
      <PageHeader
        title={environment.name}
        meta={meta}
        actions={<DownloadRuleset project={project} environment={key} />}
      />
      <TabLinks
        label={t`Environment`}
        links={[
          {
            to: "/projects/$project/environments/$environment/flags",
            params,
            label: t`Flags`,
          },
          {
            to: "/projects/$project/environments/$environment/experiments",
            params,
            label: t`Experiments`,
          },
          { to: "/projects/$project/environments/$environment/sdks", params, label: t`SDKs` },
          {
            to: "/projects/$project/environments/$environment/sdk-keys",
            params,
            label: t`SDK keys`,
          },
          {
            to: "/projects/$project/environments/$environment/settings",
            params,
            label: t`Settings`,
          },
        ]}
      />
      <EnvironmentPageContext.Provider value={page}>
        <Outlet />
      </EnvironmentPageContext.Provider>
    </Page>
  );
}
