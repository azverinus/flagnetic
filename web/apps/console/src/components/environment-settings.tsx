import { deleteEnvironment, type Environment, updateEnvironment } from "@flagnetic/api";
import { zodResolver } from "@hookform/resolvers/zod";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";

import { Can } from "@/components/can";
import { NamedConflictBanner } from "@/components/conflict-banner";
import { DownloadRuleset } from "@/components/download-ruleset";
import { EnvironmentProtection } from "@/components/environment-protection";
import { Moment } from "@/components/moment";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DangerZone, DangerZoneRow } from "@/components/ui/danger-zone";
import { Field } from "@/components/ui/field";
import { FormActions, FormRefusal } from "@/components/ui/form-page";
import { Input } from "@/components/ui/input";
import { UnsavedChangesBar } from "@/components/ui/unsaved-changes-bar";
import { useCan, useMissingPermissionReason } from "@/lib/access";
import { useNewerVersionNotice } from "@/lib/change-stream";
import { ApiError, unwrap } from "@/lib/errors";
import { changedFields, nameSchema } from "@/lib/forms";
import { ifMatch } from "@/lib/http";
import { environmentQuery, environmentsQuery, projectSummaryQuery } from "@/lib/queries";
import { useFormConflict, useNewerArrival } from "@/lib/use-form-conflict";

export type EnvironmentSettingsProps = {
  project: string;
  environment: Environment;
};

/**
 * The environment's settings: its name, its protection, the ruleset its
 * server SDKs download, and its deletion.
 */
export function EnvironmentSettings({ project, environment }: EnvironmentSettingsProps) {
  return (
    <div className="flex flex-col gap-6">
      <EnvironmentForm project={project} environment={environment} />
      <EnvironmentProtection project={project} environment={environment} />
      <RulesetCard project={project} environment={environment.key} />
      <DeleteEnvironment project={project} environment={environment} />
    </div>
  );
}

/** The environment's name; its key is fixed, since SDK keys and the API name it. */
function EnvironmentForm({ project, environment }: EnvironmentSettingsProps) {
  const { i18n, t } = useLingui();
  const queryClient = useQueryClient();
  const canManage = useCan("environment.manage");
  const missing = useMissingPermissionReason("environment.manage");
  const key = environment.key;
  const one = environmentQuery(project, key);
  const schema = z.object({ name: nameSchema(i18n) });
  type Values = z.infer<typeof schema>;
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { name: environment.name },
  });
  const conflicts = useFormConflict({
    project,
    kind: "environment",
    initial: environment,
    read: () => queryClient.fetchQuery({ ...one, staleTime: 0 }),
  });
  const { base, conflict } = conflicts;
  const restart = (from: Environment) => {
    form.reset({ name: from.name });
    conflicts.restart(from);
  };
  const save = useMutation({
    mutationFn: ({ values, at }: { values: Values; at: number }) =>
      unwrap(
        updateEnvironment({
          path: { project, environment: key },
          body: changedFields({ name: base.name }, values),
          headers: ifMatch(at),
        }),
      ),
    meta: { toast: false },
    onSuccess: (saved: Environment) => {
      queryClient.setQueryData(one.queryKey, saved);
      void queryClient.invalidateQueries({
        queryKey: environmentsQuery(project).queryKey,
        exact: true,
      });
      restart(saved);
      toast.success(t`The environment is saved.`);
    },
    onError: (error) => conflicts.meet(error),
  });
  const { errors, isDirty } = form.formState;
  useNewerVersionNotice(
    { kind: "environment", key },
    { dirty: isDirty, version: conflicts.version },
    conflicts.meetNewer,
  );
  // A newer version the query answered (a protection changed, a refetch
  // after a notice) starts a clean form over from it; one with edits meets
  // it at the notice, or at its save.
  useNewerArrival(
    environment,
    { version: conflicts.version, dirty: isDirty, saving: save.isPending },
    { clean: restart, dirty: () => undefined },
  );
  const send = (at: number) =>
    form.handleSubmit((values) => {
      conflicts.clear();
      save.mutate({ values, at });
    });

  return (
    <>
      {conflict ? (
        <NamedConflictBanner
          base={base}
          conflict={conflict}
          pending={save.isPending}
          onReload={() => {
            queryClient.setQueryData(one.queryKey, conflict.current);
            save.reset();
            restart(conflict.current);
          }}
          onKeep={() => void send(conflicts.keep(conflict.current))()}
        />
      ) : null}
      <Card aria-labelledby="environment-card">
        <CardHeader titleId="environment-card" title={<Trans>Environment</Trans>} />
        <CardContent>
          <form noValidate onSubmit={send(conflicts.version)} className="flex flex-col gap-5">
            <div className="grid gap-5 sm:grid-cols-2">
              <Field
                label={<Trans>Name</Trans>}
                hint={canManage ? undefined : missing}
                error={errors.name?.message}
                refusal={save.error}
                pointer="/name"
              >
                <Input autoComplete="off" readOnly={!canManage} {...form.register("name")} />
              </Field>
              <Field
                label={<Trans>Key</Trans>}
                hint={<Trans>Used in SDK keys and the API; it never changes</Trans>}
              >
                <Input value={key} disabled readOnly className="font-mono" />
              </Field>
            </div>
            <FormRefusal refusal={conflicts.refusal(save.error)} />
            {canManage ? (
              <FormActions submitLabel={<Trans>Save</Trans>} pending={save.isPending} />
            ) : null}
          </form>
        </CardContent>
      </Card>
      <UnsavedChangesBar dirty={isDirty} onDiscard={() => form.reset()} pending={save.isPending} />
    </>
  );
}

/**
 * The ruleset server SDKs download from the environment: its version now
 * and when it last changed, from the project summary, and its download.
 */
function RulesetCard({ project, environment }: { project: string; environment: string }) {
  const summary = useQuery(projectSummaryQuery(project));
  const figure = summary.data?.environments.find((each) => each.key === environment);
  // A version names a ruleset, as an SDK reports it, so it is never grouped
  // into thousands as a count would be.
  const version = figure ? String(figure.ruleset_version) : undefined;
  return (
    <Card aria-labelledby="ruleset-card">
      <CardHeader
        titleId="ruleset-card"
        title={<Trans>Ruleset</Trans>}
        description={<Trans>What server SDKs download from this environment</Trans>}
      />
      <CardContent>
        <div className="flex flex-wrap items-center gap-4">
          <DownloadRuleset project={project} environment={environment} />
          {figure ? (
            <p className="text-sm text-muted-foreground">
              <Trans>
                Version {version}, changed <Moment value={figure.last_changed_at} relative />
              </Trans>
            </p>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * The environment's deletion, as its settings' danger zone: refused while
 * it is protected, and confirmed by typing its key, since its flags'
 * configurations and its SDK keys go with it. Afterwards the member lands
 * on the project's environments.
 */
function DeleteEnvironment({ project, environment }: EnvironmentSettingsProps) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [asking, setAsking] = useState(false);
  const key = environment.key;
  const one = environmentQuery(project, key);
  const remove = useMutation({
    mutationFn: () =>
      unwrap(
        deleteEnvironment({
          path: { project, environment: key },
          headers: ifMatch(environment.version),
        }),
      ),
    meta: { toast: false },
    onSuccess: async () => {
      setAsking(false);
      toast.success(t`The environment ${key} is deleted.`);
      // Unsaved edits of the name are not asked about: the environment is
      // gone, so staying could save them nowhere.
      await navigate({
        to: "/projects/$project/environments",
        params: { project },
        ignoreBlocker: true,
      });
      queryClient.removeQueries({ queryKey: one.queryKey });
      await queryClient.invalidateQueries({
        queryKey: environmentsQuery(project).queryKey,
        exact: true,
      });
    },
    onError: (error) => {
      // A newer version is read so that confirming again is based on it.
      if (error instanceof ApiError && error.code === "version_mismatch") {
        void queryClient.invalidateQueries({ queryKey: one.queryKey, exact: true });
      }
    },
  });

  return (
    <>
      <DangerZone>
        <DangerZoneRow
          title={<Trans>Delete this environment</Trans>}
          description={
            environment.protected ? (
              <Trans>A protected environment cannot be deleted: stop protecting it first.</Trans>
            ) : (
              <Trans>
                Every flag's configuration here and the environment's SDK keys are deleted with it.
                This cannot be undone.
              </Trans>
            )
          }
          action={
            <Can permission="environment.manage" whenMissing="disable">
              <Button
                variant="destructive"
                disabled={environment.protected}
                onClick={() => {
                  remove.reset();
                  setAsking(true);
                }}
              >
                <Trans>Delete environment</Trans>
              </Button>
            </Can>
          }
        />
      </DangerZone>
      <ConfirmDialog
        open={asking}
        onOpenChange={(open) => {
          if (!open) setAsking(false);
        }}
        title={t`Delete ${key}`}
        confirmLabel={<Trans>Delete environment</Trans>}
        destructive
        pending={remove.isPending}
        refusal={remove.error}
        typeToConfirm={key}
        onConfirm={() => remove.mutate()}
      >
        <p>
          <Trans>The environment {key} is deleted. This cannot be undone.</Trans>
        </p>
      </ConfirmDialog>
    </>
  );
}
