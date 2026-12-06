import type { ChangeRequest } from "@flagnetic/api";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { KeyValue, KeyValueItem } from "@/components/ui/key-value";
import { Page } from "@/components/ui/page";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { ChangeApplyAt, ChangeRequestActions } from "@/components/change-request-actions";
import { ChangeRequestDiff } from "@/components/change-request-diff";
import { ChangeRequestStateBadge } from "@/components/change-request-state-badge";
import { ChangeRequestTimeline } from "@/components/change-request-timeline";
import { ProtectedMark } from "@/components/protected-mark";
import { QueryError } from "@/components/query-error";
import { ScheduleFailureNotice } from "@/components/schedule-failure-notice";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { PageHeader, PageTitle } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDateTime } from "@/i18n/format";
import { changeRequestKindName, diffBasis } from "@/lib/change-requests";
import { ApiError } from "@/lib/errors";
import { changeRequestQuery, environmentsQuery, flagQuery, segmentQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";

export const Route = createFileRoute(
  "/_signed-in/projects/$project/change-requests/$changeRequest",
)({
  staticData: { crumb: msg`Change request` },
  loader: ({ context, params: { project, changeRequest } }) =>
    readAhead(context, (read) => [
      read(changeRequestQuery(project, changeRequest)).then(({ flag, segment }) =>
        Promise.all([
          flag !== undefined && read(flagQuery(project, flag)),
          segment !== undefined && read(segmentQuery(project, segment)),
        ]),
      ),
      read(environmentsQuery(project)),
    ]),
  component: ChangeRequestDetail,
});

function ChangeRequestDetail() {
  const { project, changeRequest: id } = Route.useParams();
  const changeRequest = useQuery(changeRequestQuery(project, id));

  if (changeRequest.isError) {
    // An identifier that is no UUID is refused as a bad request: it names
    // no change request either.
    const missing =
      changeRequest.error instanceof ApiError &&
      (changeRequest.error.status === 404 || changeRequest.error.status === 400);
    return missing ? (
      <ChangeRequestNotFound project={project} />
    ) : (
      <Page>
        <QueryError error={changeRequest.error} onRetry={() => void changeRequest.refetch()} />
      </Page>
    );
  }
  if (changeRequest.data === undefined) {
    return (
      <Page aria-busy>
        <Skeleton className="h-9 w-64" />
        <Skeleton className="h-24 w-full" />
      </Page>
    );
  }
  return <ChangeRequestPage project={project} changeRequest={changeRequest.data} />;
}

function ChangeRequestNotFound({ project }: { project: string }) {
  return (
    <Page measure="form">
      <PageTitle>
        <Trans>Change request not found</Trans>
      </PageTitle>
      <p className="text-sm text-muted-foreground">
        <Trans>
          The project has no such change request. It goes when the flag or the environment it
          proposes for is deleted.
        </Trans>
      </p>
      <Button className="self-start" asChild variant="outline">
        <Link to="/projects/$project/change-requests" params={{ project }}>
          <Trans>Go to the change requests</Trans>
        </Link>
      </Button>
    </Page>
  );
}

function Moment({ at }: { at: string }) {
  const { i18n } = useLingui();
  return <time dateTime={at}>{formatDateTime(i18n, at)}</time>;
}

/** Only a change request that can still apply has a time ahead of it. */
function waits(state: ChangeRequest["state"]): boolean {
  return state === "draft" || state === "open" || state === "approved";
}

/**
 * One change request: what it would change first, then what it is about
 * and when it applies, then what happened to it, with the actions the
 * caller may take on it in the header.
 */
function ChangeRequestPage({
  project,
  changeRequest,
}: {
  project: string;
  changeRequest: ChangeRequest;
}) {
  const { i18n } = useLingui();
  const flag = useQuery({
    ...flagQuery(project, changeRequest.flag ?? ""),
    enabled: changeRequest.flag !== undefined,
  });
  const segment = useQuery({
    ...segmentQuery(project, changeRequest.segment ?? ""),
    enabled: changeRequest.segment !== undefined,
  });
  const environments = useQuery(environmentsQuery(project));
  const environmentName = (key: string) =>
    environments.data?.find((environment) => environment.key === key)?.name ?? key;
  const environmentProtected = (key: string) =>
    environments.data?.find((environment) => environment.key === key)?.protected === true;
  // What the change request would change as it is now: the segment of a
  // segment's definition, the flag of a flag's, otherwise the
  // environment's configuration.
  const subject = changeRequest.segment !== undefined ? segment : flag;
  const current =
    changeRequest.segment !== undefined
      ? segment.data
      : changeRequest.kind === "definition"
        ? flag.data
        : flag.data?.environments.find(
            (configuration) => configuration.environment === changeRequest.environment,
          );
  const { state, author } = changeRequest;
  const waiting = waits(state);
  const baseMoved =
    waiting && current !== undefined && diffBasis(changeRequest, current) === "patch";
  const baseVersion = changeRequest.base_version;
  const authorName = author.name;
  const environmentKey = changeRequest.environment;
  const environmentShown = environmentKey === undefined ? "" : environmentName(environmentKey);
  // What the change request is about, each linked to its own page: shown
  // in the header's line and again, named, in the summary.
  const subjects: { key: string; term: ReactNode; link: ReactNode }[] = [];
  if (changeRequest.flag) {
    subjects.push({
      key: "flag",
      term: <Trans>Flag</Trans>,
      link: (
        <Link
          to="/projects/$project/flags/$flag"
          params={{ project, flag: changeRequest.flag }}
          className="font-mono text-xs hover:underline"
        >
          {changeRequest.flag}
        </Link>
      ),
    });
  }
  if (changeRequest.segment) {
    subjects.push({
      key: "segment",
      term: <Trans>Segment</Trans>,
      link: (
        <Link
          to="/projects/$project/segments/$segment/definition"
          params={{ project, segment: changeRequest.segment }}
          className="font-mono text-xs hover:underline"
        >
          {changeRequest.segment}
        </Link>
      ),
    });
  }
  if (changeRequest.experiment) {
    subjects.push({
      key: "experiment",
      term: <Trans>Experiment</Trans>,
      link: (
        <Link
          to="/projects/$project/experiments/$experiment"
          params={{ project, experiment: changeRequest.experiment }}
          className="font-mono text-xs hover:underline"
        >
          {changeRequest.experiment}
        </Link>
      ),
    });
  }
  if (environmentKey) {
    subjects.push({
      key: "environment",
      term: <Trans>Environment</Trans>,
      link: (
        <span className="inline-flex flex-wrap items-center gap-2">
          <Link
            to="/projects/$project/environments/$environment"
            params={{ project, environment: environmentKey }}
            className="hover:underline"
          >
            {environmentShown}
          </Link>
          {environmentProtected(environmentKey) ? <ProtectedMark /> : null}
        </span>
      ),
    });
  }

  return (
    <Page>
      <PageHeader
        title={changeRequest.title}
        badge={<ChangeRequestStateBadge state={state} />}
        meta={[
          changeRequestKindName(i18n, changeRequest.kind),
          ...subjects.map((subject) => subject.link),
          author.kind === "token" ? (
            <Trans>Proposed by {authorName} (project token)</Trans>
          ) : (
            <Trans>Proposed by {authorName}</Trans>
          ),
        ]}
        actions={<ChangeRequestActions project={project} changeRequest={changeRequest} />}
      />

      {baseMoved ? (
        <Banner
          tone="warning"
          role="status"
          title={<Trans>What this change request was based on changed after it was written</Trans>}
        >
          {state === "draft" ? (
            <Trans>Rebase it onto the current version before opening it.</Trans>
          ) : (
            <Trans>It can no longer be approved or applied. Copy it to propose it again.</Trans>
          )}
        </Banner>
      ) : null}
      {state === "superseded" ? (
        <Banner role="status" title={<Trans>Superseded</Trans>}>
          <Trans>
            What this change request was based on changed, so it can no longer be applied. Copy it
            to propose it again on the current configuration.
          </Trans>
        </Banner>
      ) : null}
      {changeRequest.schedule_failure !== null ? (
        <ScheduleFailureNotice failure={changeRequest.schedule_failure} state={state} />
      ) : null}

      <Card aria-labelledby="changes">
        <CardHeader
          title={<Trans>Changes</Trans>}
          titleId="changes"
          description={
            changeRequest.kind === "experiment" ? (
              <Trans>What applying it does to the experiment and to the rules serving it.</Trans>
            ) : changeRequest.kind === "definition" ? (
              <Trans>
                What applying it changes in the definition, which every environment shares.
              </Trans>
            ) : (
              <Trans>
                What applying it changes in the configuration of {environmentShown}. Nothing else
                moves.
              </Trans>
            )
          }
        />
        <CardContent>
          {changeRequest.kind === "experiment" ? (
            <ChangeRequestDiff
              changeRequest={changeRequest}
              current={undefined}
              environmentName={environmentName}
            />
          ) : subject.isError ? (
            <QueryError error={subject.error} onRetry={() => void subject.refetch()} />
          ) : subject.isPending && subject.fetchStatus !== "idle" ? (
            <Skeleton className="h-16 w-full" />
          ) : (
            <ChangeRequestDiff changeRequest={changeRequest} current={current} />
          )}
        </CardContent>
      </Card>

      <Card aria-labelledby="summary">
        <CardHeader title={<Trans>Summary</Trans>} titleId="summary" />
        <CardContent>
          <KeyValue>
            {changeRequest.description ? (
              <KeyValueItem term={<Trans>Description</Trans>}>
                <span className="whitespace-pre-wrap">{changeRequest.description}</span>
              </KeyValueItem>
            ) : null}
            {subjects.map((subject) => (
              <KeyValueItem key={subject.key} term={subject.term}>
                {subject.link}
              </KeyValueItem>
            ))}
            <KeyValueItem term={<Trans>Based on</Trans>}>
              <Trans>Version {baseVersion}</Trans>
            </KeyValueItem>
            {waiting ? (
              <KeyValueItem term={<Trans>Applies at</Trans>}>
                <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span>
                    {changeRequest.apply_at !== null ? (
                      <Moment at={changeRequest.apply_at} />
                    ) : (
                      <Trans>By hand</Trans>
                    )}
                    {state === "open" || state === "draft" ? (
                      <>
                        {" · "}
                        <Trans>once approved</Trans>
                      </>
                    ) : null}
                  </span>
                  <ChangeApplyAt project={project} changeRequest={changeRequest} />
                </span>
              </KeyValueItem>
            ) : null}
            {state === "open" ? (
              <KeyValueItem term={<Trans>Can decide</Trans>}>
                <Trans>
                  Any member who may approve change requests in this project. The author cannot
                  decide their own.
                </Trans>
              </KeyValueItem>
            ) : null}
          </KeyValue>
        </CardContent>
      </Card>

      <Card aria-labelledby="timeline">
        <CardHeader title={<Trans>Timeline</Trans>} titleId="timeline" />
        <CardContent>
          <ChangeRequestTimeline changeRequest={changeRequest} />
        </CardContent>
      </Card>
    </Page>
  );
}
