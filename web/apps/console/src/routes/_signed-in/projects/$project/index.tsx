import { Trans } from "@lingui/react/macro";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowRightIcon } from "lucide-react";

import { NeedsAttention } from "@/components/needs-attention";
import { EnvironmentCards, ProjectStats } from "@/components/project-overview";
import { QueryError } from "@/components/query-error";
import { Button } from "@/components/ui/button";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import {
  environmentsQuery,
  projectQuery,
  projectSummaryQuery,
  overdueExperimentsQuery,
  projectMeQuery,
} from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";
import { sinksQuery } from "@/lib/sinks";
import { webhooksQuery } from "@/lib/webhooks";

export const Route = createFileRoute("/_signed-in/projects/$project/")({
  loader: ({ context, params: { project } }) =>
    readAhead(context, (read) => [
      read(projectSummaryQuery(project)),
      read(environmentsQuery(project)),
      read(overdueExperimentsQuery(project)),
      read(projectMeQuery(project)).then(({ permissions }) =>
        Promise.all([
          permissions.includes("sink.manage") && read(sinksQuery(project)),
          permissions.includes("webhook.manage") && read(webhooksQuery({ project })),
        ]),
      ),
    ]),
  component: Overview,
});

/**
 * The project at a glance: its figures, what waits on the member, and
 * each environment with its own figures, from the project summary.
 */
function Overview() {
  const { project: key } = Route.useParams();
  const { data: project } = useSuspenseQuery(projectQuery(key));
  const summary = useQuery(projectSummaryQuery(key));
  const environments = useQuery(environmentsQuery(key));

  return (
    <Page>
      <PageHeader
        title={project.name}
        description={
          project.description || (
            <Trans>
              Key <code className="font-mono">{key}</code>
            </Trans>
          )
        }
        actions={
          <Button variant="outline" asChild>
            <Link to="/projects/$project/flags" params={{ project: key }}>
              <Trans>Go to flags</Trans>
              <ArrowRightIcon aria-hidden />
            </Link>
          </Button>
        }
      />
      <ProjectStats
        project={key}
        summary={summary.data}
        error={summary.isError ? summary.error : undefined}
        onRetry={() => void summary.refetch()}
      />
      <NeedsAttention project={key} summary={summary.data} />
      {environments.isError ? (
        <QueryError error={environments.error} onRetry={() => void environments.refetch()} />
      ) : environments.isPending ? (
        <Skeleton className="h-32 w-full rounded-xl" />
      ) : (
        <EnvironmentCards project={key} environments={environments.data} summary={summary.data} />
      )}
    </Page>
  );
}
