import type { Experiment } from "@flagnetic/api";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, Outlet } from "@tanstack/react-router";
import { useMemo, useState } from "react";

import { CopyKey } from "@/components/copy-key";
import { ExperimentAlertBanners } from "@/components/experiment-alerts";
import { ExperimentStatusBadge } from "@/components/experiment-status-badge";
import { ExperimentTransitions } from "@/components/experiment-transitions";
import { QueryError } from "@/components/query-error";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Page } from "@/components/ui/page";
import { PageHeader, PageTitle } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { TabLinks } from "@/components/ui/tabs";
import { formatDay } from "@/i18n/format";
import { ApiError } from "@/lib/errors";
import { type ExperimentPage, ExperimentPageContext } from "@/lib/experiment-page";
import type { ExperimentAction } from "@/lib/experiment-transitions";
import {
  environmentsQuery,
  experimentAlertsQuery,
  experimentQuery,
  flagChoicesQuery,
  unitTypesQuery,
} from "@/lib/queries";
import { readAhead, readKnownMembers } from "@/lib/read-ahead";
import { useExperimentChoices } from "@/lib/use-experiment-choices";
import { useNameOf } from "@/lib/use-known-members";

/**
 * One experiment as a page: its header, what it is and what can be done
 * with it, its active alerts, and the tabs Overview, Results, Settings
 * and History, each its own address under the experiment's.
 */
export const Route = createFileRoute("/_signed-in/projects/$project/experiments/$experiment")({
  staticData: { crumb: { param: "experiment" } },
  loader: ({ context, params: { project, experiment } }) =>
    readAhead(context, (read) => [
      read(experimentQuery(project, experiment)),
      read(experimentAlertsQuery(project, experiment)),
      read(environmentsQuery(project)),
      read(flagChoicesQuery(project)),
      read(unitTypesQuery(project)),
      ...readKnownMembers(read, project, context.member),
    ]),
  component: ExperimentLayout,
});

function ExperimentLayout() {
  const { project, experiment: key } = Route.useParams();
  const experiment = useQuery(experimentQuery(project, key));
  const choices = useExperimentChoices(project);

  if (
    experiment.isError &&
    experiment.error instanceof ApiError &&
    experiment.error.status === 404
  ) {
    return <ExperimentNotFound project={project} />;
  }
  // A refetch that failed keeps the data it held, and with it the page.
  const failed =
    experiment.isError && experiment.data === undefined
      ? { error: experiment.error, retry: () => void experiment.refetch() }
      : choices.state === "failed"
        ? choices
        : undefined;
  if (failed) {
    return (
      <Page>
        <QueryError error={failed.error} onRetry={failed.retry} />
      </Page>
    );
  }
  if (experiment.data === undefined || choices.state !== "ready") {
    return (
      <Page aria-busy>
        <Skeleton className="h-9 w-64" />
        <Skeleton className="h-24 w-full" />
      </Page>
    );
  }
  // Another experiment's page starts afresh: its dialogs and edits are its own.
  return (
    <ExperimentFrame
      key={`${project}/${key}`}
      project={project}
      experiment={experiment.data}
      unitTypes={choices.unitTypes}
    />
  );
}

function ExperimentNotFound({ project }: { project: string }) {
  return (
    <Page measure="form">
      <PageTitle>
        <Trans>Experiment not found</Trans>
      </PageTitle>
      <p className="text-sm text-muted-foreground">
        <Trans>The project has no experiment with this key. It may have been deleted.</Trans>
      </p>
      <Button className="self-start" asChild variant="outline">
        <Link to="/projects/$project/experiments" params={{ project }}>
          <Trans>Go to the experiments</Trans>
        </Link>
      </Button>
    </Page>
  );
}

/**
 * The experiment's header, what it is: its key, flag, unit type, owner,
 * expected end and tags, with the transitions its status allows; its
 * active alerts; then its tabs.
 */
function ExperimentFrame({
  project,
  experiment,
  unitTypes,
}: {
  project: string;
  experiment: Experiment;
  unitTypes: readonly { key: string }[];
}) {
  const { i18n, t } = useLingui();
  const nameOf = useNameOf(project);
  const [asking, setAsking] = useState<ExperimentAction>();
  const [editing, setEditing] = useState(false);
  const params = { project, experiment: experiment.key };
  const flag = experiment.flag;
  const unitType = experiment.unit_type;
  const end = experiment.expected_end_at ? formatDay(i18n, experiment.expected_end_at) : undefined;

  const page = useMemo<ExperimentPage>(
    () => ({ project, experiment, nameOf, ask: setAsking, editing, setEditing }),
    [project, experiment, nameOf, editing],
  );

  return (
    <Page>
      <PageHeader
        title={experiment.name}
        badge={<ExperimentStatusBadge status={experiment.status} />}
        meta={[
          <CopyKey key="key" value={experiment.key} />,
          <span key="flag">
            <Trans>
              Flag{" "}
              <Link
                to="/projects/$project/flags/$flag"
                params={{ project, flag }}
                className="font-mono text-xs text-foreground hover:underline"
              >
                {flag}
              </Link>
            </Trans>
          </span>,
          t`Unit type ${unitType}`,
          <span key="owner">{nameOf(experiment.owner)}</span>,
          end ? t`Expected end ${end}` : null,
          experiment.tags.length > 0 ? (
            <span key="tags" className="flex flex-wrap gap-1">
              {experiment.tags.map((tag) => (
                <Badge key={tag} variant="muted">
                  {tag}
                </Badge>
              ))}
            </span>
          ) : null,
        ]}
        actions={
          <ExperimentTransitions
            project={project}
            experiment={experiment}
            unitTypes={unitTypes}
            editing={editing}
            // The query holds what a transition answered; the tabs read it there.
            onChanged={() => undefined}
            asking={asking}
            onAskingChange={setAsking}
          />
        }
      />
      <ExperimentAlertBanners project={project} experiment={experiment} />
      {editing && experiment.status !== "archived" ? (
        <p role="status" className="text-sm text-muted-foreground">
          <Trans>Save or discard your edits before changing the experiment's status.</Trans>
        </p>
      ) : null}
      <TabLinks
        label={t`Experiment`}
        links={[
          {
            to: "/projects/$project/experiments/$experiment/overview",
            params,
            label: t`Overview`,
          },
          { to: "/projects/$project/experiments/$experiment/results", params, label: t`Results` },
          {
            to: "/projects/$project/experiments/$experiment/settings",
            params,
            label: t`Settings`,
          },
          { to: "/projects/$project/experiments/$experiment/history", params, label: t`History` },
        ]}
      />
      <ExperimentPageContext.Provider value={page}>
        <Outlet />
      </ExperimentPageContext.Provider>
    </Page>
  );
}
