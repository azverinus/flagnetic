import { type Project, updateProject } from "@flagnetic/api";
import { Page } from "@/components/ui/page";
import { zodResolver } from "@hookform/resolvers/zod";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";

import { PermissionGate } from "@/components/can";
import { NamedConflictBanner } from "@/components/conflict-banner";
import { DeleteProject } from "@/components/delete-project";
import { Field } from "@/components/ui/field";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { FormActions, FormRefusal } from "@/components/ui/form-page";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/page-header";
import { Textarea } from "@/components/ui/textarea";
import { UnsavedChangesBar } from "@/components/ui/unsaved-changes-bar";
import { unwrap } from "@/lib/errors";
import { changedFields, descriptionSchema, nameSchema } from "@/lib/forms";
import { ifMatch } from "@/lib/http";
import { projectQuery, projectsQuery } from "@/lib/queries";
import { useNewerVersionNotice } from "@/lib/change-stream";
import { useFormConflict, useNewerArrival } from "@/lib/use-form-conflict";
import { projectSettingsArea } from "@/components/area-screens";

export const Route = createFileRoute("/_signed-in/projects/$project/settings")({
  staticData: {
    crumb: msg`General`,
    area: projectSettingsArea,
  },
  component: Settings,
});

function Settings() {
  const { t } = useLingui();
  const { project } = Route.useParams();
  return (
    <PermissionGate permission="project.update" title={t`General`}>
      {/* Another project's settings start a form of their own: the values
          and the version they were read at belong to one project. */}
      <SettingsForm key={project} />
    </PermissionGate>
  );
}

/** The project's name and description; its key is fixed, since everything refers to it. */
function SettingsForm() {
  const { i18n, t } = useLingui();
  const { project: key } = Route.useParams();
  const queryClient = useQueryClient();
  const { data: project } = useSuspenseQuery(projectQuery(key));
  const schema = z.object({ name: nameSchema(i18n), description: descriptionSchema(i18n) });
  type Values = z.infer<typeof schema>;
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { name: project.name, description: project.description },
  });
  const conflicts = useFormConflict({
    project: key,
    kind: "project",
    initial: project,
    read: () => queryClient.fetchQuery({ ...projectQuery(key), staleTime: 0 }),
  });
  const { base, conflict } = conflicts;
  const restart = (from: Project) => {
    form.reset({ name: from.name, description: from.description });
    conflicts.restart(from);
  };
  const save = useMutation({
    mutationFn: ({ values, at }: { values: Values; at: number }) =>
      unwrap(
        updateProject({
          path: { project: key },
          body: changedFields({ name: base.name, description: base.description }, values),
          headers: ifMatch(at),
        }),
      ),
    meta: { toast: false },
    onSuccess: (saved: Project) => {
      queryClient.setQueryData(projectQuery(key).queryKey, saved);
      void queryClient.invalidateQueries({ queryKey: projectsQuery.queryKey, exact: true });
      restart(saved);
      toast.success(t`The project is saved.`);
    },
    onError: (error) => conflicts.meet(error),
  });
  const { errors, isDirty } = form.formState;
  useNewerVersionNotice(
    { kind: "project", key },
    { dirty: isDirty, version: conflicts.version },
    conflicts.meetNewer,
  );
  // A newer version the query answered (a refetch after a notice or on
  // focus) starts a clean form over from it; one with edits meets it at
  // the notice, or at its save.
  useNewerArrival(
    project,
    { version: conflicts.version, dirty: isDirty, saving: save.isPending },
    { clean: restart, dirty: () => undefined },
  );
  const send = (at: number) =>
    form.handleSubmit((values) => {
      conflicts.clear();
      save.mutate({ values, at });
    });

  return (
    <Page measure="form">
      <PageHeader title={t`General`} />
      {conflict ? (
        <NamedConflictBanner
          base={base}
          conflict={conflict}
          pending={save.isPending}
          onReload={() => {
            queryClient.setQueryData(projectQuery(key).queryKey, conflict.current);
            save.reset();
            restart(conflict.current);
          }}
          onKeep={() => void send(conflicts.keep(conflict.current))()}
        />
      ) : null}
      <Card aria-labelledby="project-card">
        <CardHeader titleId="project-card" title={<Trans>Project</Trans>} />
        <CardContent>
          <form noValidate onSubmit={send(conflicts.version)} className="flex flex-col gap-5">
            <div className="grid gap-5 sm:grid-cols-2">
              <Field
                label={<Trans>Name</Trans>}
                error={errors.name?.message}
                refusal={save.error}
                pointer="/name"
              >
                <Input autoComplete="off" {...form.register("name")} />
              </Field>
              <Field
                label={<Trans>Key</Trans>}
                hint={
                  <Trans>Fixed once the project is created, since SDKs and scripts use it</Trans>
                }
              >
                <Input value={project.key} disabled readOnly className="font-mono" />
              </Field>
            </div>
            <Field
              label={<Trans>Description</Trans>}
              error={errors.description?.message}
              refusal={save.error}
              pointer="/description"
            >
              <Textarea rows={3} {...form.register("description")} />
            </Field>
            <FormRefusal refusal={conflicts.refusal(save.error)} />
            <FormActions submitLabel={<Trans>Save</Trans>} pending={save.isPending} />
          </form>
        </CardContent>
      </Card>
      <DeleteProject project={project} />
      <UnsavedChangesBar dirty={isDirty} onDiscard={() => form.reset()} pending={save.isPending} />
    </Page>
  );
}
