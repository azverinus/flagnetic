import { type Experiment, updateExperiment } from "@flagnetic/api";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { CircleAlertIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import { ConflictBanner } from "@/components/conflict-banner";
import { ExperimentFields } from "@/components/experiment-fields";
import { Moment } from "@/components/moment";
import { QueryError } from "@/components/query-error";
import { ExperimentDiff } from "@/components/structural-diff-view";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { DangerZone, DangerZoneRow } from "@/components/ui/danger-zone";
import { FormRefusal } from "@/components/ui/form-page";
import { KeyValue, KeyValueItem } from "@/components/ui/key-value";
import { Skeleton } from "@/components/ui/skeleton";
import { UnsavedChangesBar } from "@/components/ui/unsaved-changes-bar";
import { useCan, useMissingPermissionReason } from "@/lib/access";
import { useNewerVersionNotice } from "@/lib/change-stream";
import { ApiError, unwrap } from "@/lib/errors";
import { useExperimentPage } from "@/lib/experiment-page";
import { type ExperimentAction, experimentActions } from "@/lib/experiment-transitions";
import {
  experimentFieldPointer,
  experimentIssues,
  experimentPatchOf,
  experimentValues,
  type ExperimentValues,
} from "@/lib/experiments";
import { ifMatch } from "@/lib/http";
import { memberName } from "@/lib/members";
import { madeBy } from "@/lib/project-members";
import {
  experimentQuery,
  experimentsQueryKey,
  flagChoicesQuery,
  projectMembersQuery,
  unitTypesQuery,
} from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";
import { diffExperiments } from "@/lib/structural-diff";
import { useExperimentChoices } from "@/lib/use-experiment-choices";
import { useFormConflict, useNewerArrival } from "@/lib/use-form-conflict";
import { useKnownMembers } from "@/lib/use-known-members";

export const Route = createFileRoute(
  "/_signed-in/projects/$project/experiments/$experiment/settings",
)({
  staticData: { crumb: msg`Settings` },
  loader: ({ context, params: { project } }) =>
    readAhead(context, (read) => [
      read(flagChoicesQuery(project)),
      read(unitTypesQuery(project)),
      read(projectMembersQuery(project)),
    ]),
  component: ExperimentSettings,
});

/** The experiment's definition, the facts that identify it, and what destroys it. */
function ExperimentSettings() {
  const { project, experiment } = useExperimentPage();
  const choices = useExperimentChoices(project);
  if (choices.state === "failed") {
    return <QueryError error={choices.error} onRetry={choices.retry} />;
  }
  if (choices.state === "loading") return <Skeleton className="h-64 w-full" />;
  return (
    <>
      <DefinitionCard
        project={project}
        experiment={experiment}
        flags={choices.flags}
        unitTypes={choices.unitTypes}
      />
      <DetailsCard experiment={experiment} />
      <ExperimentDangerZone experiment={experiment} />
    </>
  );
}

/**
 * The experiment's form, saved under the version it was filled from;
 * fields its status locks are shown with the reason, and a save that
 * meets a newer version shows who saved it and what changed.
 */
function DefinitionCard({
  project,
  experiment,
  flags,
  unitTypes,
}: {
  project: string;
  experiment: Experiment;
  flags: Parameters<typeof ExperimentFields>[0]["flags"];
  unitTypes: Parameters<typeof ExperimentFields>[0]["unitTypes"];
}) {
  const { i18n, t } = useLingui();
  const queryClient = useQueryClient();
  const { setEditing } = useExperimentPage();
  const canEdit = useCan("experiment.edit");
  const missing = useMissingPermissionReason("experiment.edit");
  const { projectMembers, names } = useKnownMembers(project);
  const detailKey = experimentQuery(project, experiment.key).queryKey;
  const conflicts = useFormConflict({
    project,
    kind: "experiment",
    initial: experiment,
    read: () =>
      queryClient.fetchQuery({ ...experimentQuery(project, experiment.key), staleTime: 0 }),
  });
  const { base, conflict } = conflicts;
  const [values, setValues] = useState<ExperimentValues>(() => experimentValues(i18n, experiment));
  const [checked, setChecked] = useState(false);

  const nameOf = (member: string) => (names ? madeBy(i18n, names, member) : member);
  const owners = useMemo(() => {
    const listed = (projectMembers.data ?? [])
      .filter((member) => member.status === "active")
      .map((member) => ({ value: member.member, label: memberName(member) }));
    // The owner stays offered when they no longer hold a grant here, so
    // the form shows who owns the experiment.
    if (!listed.some((member) => member.value === base.owner)) {
      listed.push({
        value: base.owner,
        label: names ? madeBy(i18n, names, base.owner) : base.owner,
      });
    }
    return listed.sort((a, b) => a.label.localeCompare(b.label, i18n.locale));
  }, [projectMembers.data, base.owner, names, i18n]);

  const restart = (from: Experiment) => {
    setValues(experimentValues(i18n, from));
    setChecked(false);
    conflicts.restart(from);
  };

  const save = useMutation({
    mutationFn: ({ sent, at }: { sent: ExperimentValues; at: number }) =>
      unwrap(
        updateExperiment({
          path: { project, experiment: experiment.key },
          body: experimentPatchOf(base, sent),
          headers: ifMatch(at),
        }),
      ),
    meta: { toast: false },
    onSuccess: (saved) => {
      queryClient.setQueryData(detailKey, saved);
      void queryClient.invalidateQueries({ queryKey: experimentsQueryKey(project) });
      restart(saved);
      toast.success(t`The experiment is saved.`);
    },
    onError: (error) => conflicts.meet(error),
  });

  const variations =
    flags.find((flag) => flag.key === values.flag)?.variations.map(({ key }) => key) ??
    (values.flag === base.flag ? base.variations.map(({ variation }) => variation) : []);
  const issues = experimentIssues(i18n, values, { variations, base });
  const dirty = canEdit && Object.keys(experimentPatchOf(base, values)).length > 0;
  // The header's transitions wait while the definition holds edits, since
  // a transition answers a version the edits were not made on.
  useEffect(() => {
    setEditing(dirty);
  }, [dirty, setEditing]);
  useEffect(() => () => setEditing(false), [setEditing]);
  useNewerVersionNotice(
    { kind: "experiment", key: experiment.key },
    { dirty, version: conflicts.version },
    conflicts.meetNewer,
  );
  // A newer version the query answered (another member started the
  // experiment, a transition from the header, a refetch after a notice)
  // starts a clean form over from it; one with edits meets it at the
  // notice, or at its save.
  useNewerArrival(
    experiment,
    { version: conflicts.version, dirty, saving: save.isPending },
    { clean: restart, dirty: () => undefined },
  );
  const refusal = conflicts.refusal(save.error);
  const shownAtFields =
    refusal instanceof ApiError &&
    refusal.violations.some((violation) => experimentFieldPointer.test(violation.pointer));

  const send = (at: number) => {
    setChecked(true);
    if (issues.any) return;
    conflicts.clear();
    save.mutate({ sent: values, at });
  };

  return (
    <Card aria-labelledby="experiment-definition">
      <CardHeader titleId="experiment-definition" title={<Trans>Definition</Trans>} />
      <CardContent>
        {canEdit ? null : (
          <p role="status" className="rounded-md border bg-muted/40 p-3 text-sm">
            {missing}
          </p>
        )}
        {conflict ? (
          <ConflictBanner
            subject="form"
            entry={conflict.entry}
            diff={
              <ExperimentDiff changes={diffExperiments(base, conflict.current)} nameOf={nameOf} />
            }
            actions={
              <>
                <Button
                  type="button"
                  variant="outline"
                  disabled={save.isPending}
                  onClick={() => {
                    queryClient.setQueryData(detailKey, conflict.current);
                    save.reset();
                    restart(conflict.current);
                  }}
                >
                  <Trans>Reload and lose my edits</Trans>
                </Button>
                <Button
                  type="button"
                  disabled={save.isPending}
                  onClick={() => send(conflicts.keep(conflict.current))}
                >
                  <Trans>Keep my edits</Trans>
                </Button>
              </>
            }
          />
        ) : null}
        <ExperimentFields
          values={values}
          onChange={(next) => {
            // A refusal points at weights by their places, which a new flag
            // or a row added or removed moves; it is dropped rather than
            // shown on a row it was not about.
            if (next.variations.length !== values.variations.length || next.flag !== values.flag) {
              save.reset();
            }
            setValues(next);
          }}
          issues={checked ? issues : undefined}
          refusal={refusal}
          base={base}
          flags={flags}
          unitTypes={unitTypes}
          owners={owners}
          disabled={!canEdit}
        />
        {checked && issues.any ? (
          <p role="alert" className="flex items-start gap-2 text-sm">
            <CircleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
            <Trans>Fix what is marked above before saving.</Trans>
          </p>
        ) : null}
        {shownAtFields ? null : <FormRefusal refusal={refusal} />}
      </CardContent>
      <UnsavedChangesBar
        dirty={dirty}
        onDiscard={() => restart(base)}
        onSave={() => send(conflicts.version)}
        pending={save.isPending}
      />
    </Card>
  );
}

/** What identifies the experiment and its buckets: its salts, and who created it when. */
function DetailsCard({ experiment }: { experiment: Experiment }) {
  const { nameOf } = useExperimentPage();
  const creator = experiment.created_by ? nameOf(experiment.created_by) : undefined;
  return (
    <Card aria-labelledby="experiment-details">
      <CardHeader titleId="experiment-details" title={<Trans>Details</Trans>} />
      <CardContent>
        <KeyValue named>
          <KeyValueItem term={<Trans>Inclusion salt</Trans>}>
            <code className="font-mono text-xs break-all">{experiment.inclusion_salt}</code>
          </KeyValueItem>
          <KeyValueItem term={<Trans>Variation salt</Trans>}>
            <code className="font-mono text-xs break-all">{experiment.variation_salt}</code>
          </KeyValueItem>
          <KeyValueItem term={<Trans>Created</Trans>}>
            {creator ? (
              <Trans>
                <Moment value={experiment.created_at} /> by {creator}
              </Trans>
            ) : (
              <Moment value={experiment.created_at} />
            )}
          </KeyValueItem>
        </KeyValue>
      </CardContent>
    </Card>
  );
}

/**
 * What destroys something of the experiment, each row saying when its
 * status allows it; the buttons open the header's own confirmations.
 */
function ExperimentDangerZone({ experiment }: { experiment: Experiment }) {
  const { ask, editing } = useExperimentPage();
  const actions = experimentActions(experiment.status);
  const mayEdit = useCan("experiment.edit");
  const editReason = useMissingPermissionReason("experiment.edit");
  const mayDelete = useCan("experiment.delete");
  const deleteReason = useMissingPermissionReason("experiment.delete");

  const button = (action: ExperimentAction, label: React.ReactNode) => {
    const may = action === "delete" ? mayDelete : mayEdit;
    const reason = action === "delete" ? deleteReason : editReason;
    return (
      <Button
        variant="destructive"
        disabled={!actions.has(action) || !may || editing}
        title={may ? undefined : reason}
        onClick={() => ask(action)}
      >
        {label}
      </Button>
    );
  };

  return (
    <DangerZone>
      <DangerZoneRow
        title={<Trans>Regenerate salts</Trans>}
        description={
          <Trans>
            Draws a new inclusion salt and variation salt, so every unit is bucketed afresh. Only a
            draft has its salts regenerated: past the draft, units have been assigned from them.
          </Trans>
        }
        action={button("salts", <Trans>Regenerate salts</Trans>)}
      />
      <DangerZoneRow
        title={<Trans>Archive this experiment</Trans>}
        description={
          <Trans>
            Nothing about it changes any more. A draft or a stopped experiment can be archived; stop
            a running one with a decision first.
          </Trans>
        }
        action={button("archive", <Trans>Archive experiment</Trans>)}
      />
      <DangerZoneRow
        title={<Trans>Delete this experiment</Trans>}
        description={
          <Trans>
            Only a draft can be deleted. This cannot be taken back; its audit entries stay.
          </Trans>
        }
        action={button("delete", <Trans>Delete experiment</Trans>)}
      />
    </DangerZone>
  );
}
