import type { AuditEntry } from "@flagnetic/api";
import { Trans } from "@lingui/react/macro";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowUpRightIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import {
  changeRequestQuery,
  environmentsQuery,
  experimentQuery,
  flagChoicesQuery,
  flagQuery,
  meQuery,
  memberQuery,
  projectsQuery,
  segmentsQuery,
} from "@/lib/queries";
import { sinkQuery } from "@/lib/sinks";
import { webhookQuery } from "@/lib/webhooks";

export type AuditEntityLinkProps = {
  entry: AuditEntry;
  /**
   * The key of the project the entry belongs to, when it belongs to one
   * that still exists; undefined for an entry of no project, or while the
   * project's key is not known.
   */
  project: string | undefined;
};

/**
 * "Open the <entity>" for an audit entry, once the entity is found to
 * exist still: a flag, segment, experiment, change request, environment,
 * webhook subscription, sink, member or project, the kinds with a page of
 * their own. Keys can be renamed after the entry was written, so the
 * entity is looked up by its identifier, which follows it whatever its
 * key, and linked under the key it has now. Nothing is shown for another
 * kind, for an entity that is gone, or for one the member may not read.
 */
export function AuditEntityLink({ entry, project }: AuditEntityLinkProps) {
  const { kind, id } = entry.entity;
  const projectId = entry.project_id;
  if (kind === "project") return <ProjectLink id={projectId ?? id} />;
  if (kind === "member") return <MemberLink id={id} />;
  if (kind === "webhook" && !projectId) return <InstanceWebhookLink id={id} />;
  if (project === undefined) return null;
  switch (kind) {
    case "flag":
      return <FlagLink project={project} entry={entry} />;
    case "experiment":
      return <ExperimentLink project={project} entry={entry} />;
    case "segment":
      return <SegmentLink project={project} id={id} />;
    case "environment":
      return <EnvironmentLink project={project} id={id} />;
    case "change_request":
      return <ChangeRequestLink project={project} id={id} />;
    case "webhook":
      return <ProjectWebhookLink project={project} id={id} />;
    case "sink":
      return <SinkLink project={project} id={id} />;
    default:
      return null;
  }
}

/** The link as the sheet shows it: an outlined button. */
function Open({ children }: { children: ReactNode }) {
  return (
    <Button variant="outline" size="sm" asChild>
      {children}
    </Button>
  );
}

function Label({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <ArrowUpRightIcon aria-hidden />
    </>
  );
}

/**
 * A flag by the key the entry names, when that key is still the flag's;
 * once renamed, the flag is found by its identifier among those not
 * archived.
 */
function FlagLink({ project, entry }: { project: string; entry: AuditEntry }) {
  const byKey = useQuery(flagQuery(project, entry.entity.key));
  const keyHolds = byKey.data?.id === entry.entity.id;
  const choices = useQuery({
    ...flagChoicesQuery(project),
    enabled: byKey.isError || (byKey.isSuccess && !keyHolds),
  });
  const key = keyHolds
    ? byKey.data?.key
    : choices.data?.find((flag) => flag.id === entry.entity.id)?.key;
  if (!key) return null;
  return (
    <Open>
      <Link to="/projects/$project/flags/$flag" params={{ project, flag: key }}>
        <Label>
          <Trans>Open the flag</Trans>
        </Label>
      </Link>
    </Open>
  );
}

/** An experiment by the key the entry names, when that key is still the experiment's. */
function ExperimentLink({ project, entry }: { project: string; entry: AuditEntry }) {
  const experiment = useQuery(experimentQuery(project, entry.entity.key));
  if (experiment.data?.id !== entry.entity.id) return null;
  return (
    <Open>
      <Link
        to="/projects/$project/experiments/$experiment"
        params={{ project, experiment: experiment.data.key }}
      >
        <Label>
          <Trans>Open the experiment</Trans>
        </Label>
      </Link>
    </Open>
  );
}

function SegmentLink({ project, id }: { project: string; id: string }) {
  const segments = useQuery(segmentsQuery(project));
  const key = segments.data?.find((segment) => segment.id === id)?.key;
  if (!key) return null;
  return (
    <Open>
      <Link to="/projects/$project/segments/$segment" params={{ project, segment: key }}>
        <Label>
          <Trans>Open the segment</Trans>
        </Label>
      </Link>
    </Open>
  );
}

function EnvironmentLink({ project, id }: { project: string; id: string }) {
  const environments = useQuery(environmentsQuery(project));
  const key = environments.data?.find((environment) => environment.id === id)?.key;
  if (!key) return null;
  return (
    <Open>
      <Link
        to="/projects/$project/environments/$environment"
        params={{ project, environment: key }}
      >
        <Label>
          <Trans>Open the environment</Trans>
        </Label>
      </Link>
    </Open>
  );
}

function ChangeRequestLink({ project, id }: { project: string; id: string }) {
  const changeRequest = useQuery({ ...changeRequestQuery(project, id), retry: false });
  if (!changeRequest.isSuccess) return null;
  return (
    <Open>
      <Link
        to="/projects/$project/change-requests/$changeRequest"
        params={{ project, changeRequest: id }}
      >
        <Label>
          <Trans>Open the change request</Trans>
        </Label>
      </Link>
    </Open>
  );
}

function ProjectWebhookLink({ project, id }: { project: string; id: string }) {
  const webhook = useQuery(webhookQuery({ project }, id));
  if (!webhook.isSuccess) return null;
  return (
    <Open>
      <Link to="/projects/$project/webhooks/$webhook" params={{ project, webhook: id }}>
        <Label>
          <Trans>Open the webhook subscription</Trans>
        </Label>
      </Link>
    </Open>
  );
}

function InstanceWebhookLink({ id }: { id: string }) {
  const webhook = useQuery(webhookQuery("instance", id));
  if (!webhook.isSuccess) return null;
  return (
    <Open>
      <Link to="/admin/webhooks/$webhook" params={{ webhook: id }}>
        <Label>
          <Trans>Open the webhook subscription</Trans>
        </Label>
      </Link>
    </Open>
  );
}

function SinkLink({ project, id }: { project: string; id: string }) {
  const sink = useQuery(sinkQuery(project, id));
  if (!sink.isSuccess) return null;
  return (
    <Open>
      <Link to="/projects/$project/sinks/$sink" params={{ project, sink: id }}>
        <Label>
          <Trans>Open the sink</Trans>
        </Label>
      </Link>
    </Open>
  );
}

/** A member's page, which only an instance admin may open. */
function MemberLink({ id }: { id: string }) {
  const { data: me } = useSuspenseQuery(meQuery);
  const admin = me.member?.instance_admin === true;
  const member = useQuery({ ...memberQuery(id), enabled: admin });
  if (!admin || !member.isSuccess) return null;
  return (
    <Open>
      <Link to="/admin/members/$member" params={{ member: id }}>
        <Label>
          <Trans>Open the member</Trans>
        </Label>
      </Link>
    </Open>
  );
}

function ProjectLink({ id }: { id: string }) {
  const projects = useQuery(projectsQuery);
  const key = projects.data?.find((project) => project.id === id)?.key;
  if (!key) return null;
  return (
    <Open>
      <Link to="/projects/$project" params={{ project: key }}>
        <Label>
          <Trans>Open the project</Trans>
        </Label>
      </Link>
    </Open>
  );
}
