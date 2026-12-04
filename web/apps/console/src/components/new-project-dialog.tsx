import { createProject } from "@flagnetic/api";
import { zodResolver } from "@hookform/resolvers/zod";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useForm } from "react-hook-form";
import { z } from "zod";

import { Dialog } from "@/components/ui/dialog";
import { DialogForm } from "@/components/ui/dialog-form";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, unwrap } from "@/lib/errors";
import { descriptionSchema, keySchema, nameSchema } from "@/lib/forms";
import { projectsQuery } from "@/lib/queries";

/**
 * Creating a project, for an instance admin: its name, key and
 * description. The new project starts with its default environments,
 * unit types and standard attributes, and opens once created.
 */
export function NewProjectDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useLingui();
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={t`New project`}
      size="lg"
      description={
        <Trans>
          It starts with the environments development, staging and production, the unit types user
          and anonymous, and the standard attributes.
        </Trans>
      }
    >
      {open ? <NewProjectForm onCancel={onClose} /> : null}
    </Dialog>
  );
}

function NewProjectForm({ onCancel }: { onCancel: () => void }) {
  const { i18n, t } = useLingui();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const schema = z.object({
    name: nameSchema(i18n),
    key: keySchema(i18n),
    description: descriptionSchema(i18n),
  });
  type Values = z.infer<typeof schema>;
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { name: "", key: "", description: "" },
  });
  const create = useMutation({
    mutationFn: (body: Values) => unwrap(createProject({ body })),
    meta: { toast: false },
    onSuccess: async (project) => {
      await queryClient.invalidateQueries({ queryKey: projectsQuery.queryKey });
      await navigate({ to: "/projects/$project", params: { project: project.key } });
    },
  });
  const taken = create.error instanceof ApiError && create.error.code === "already_exists";
  const { errors, isDirty } = form.formState;

  return (
    <DialogForm
      onSubmit={form.handleSubmit((values) => create.mutate(values))}
      onCancel={onCancel}
      submitLabel={<Trans>Create project</Trans>}
      pending={create.isPending}
      refusal={taken ? undefined : create.error}
      dirty={isDirty && !create.isSuccess}
    >
      <div className="grid gap-5 sm:grid-cols-2">
        <Field
          label={<Trans>Name</Trans>}
          error={errors.name?.message}
          refusal={create.error}
          pointer="/name"
        >
          <Input autoComplete="off" {...form.register("name")} />
        </Field>
        <Field
          label={<Trans>Key</Trans>}
          hint={
            <Trans>
              How SDKs and scripts name the project: lowercase letters, digits, - and _; it never
              changes
            </Trans>
          }
          error={
            errors.key?.message ??
            (taken ? t`This instance already has a project with that key.` : undefined)
          }
          refusal={create.error}
          pointer="/key"
        >
          <Input autoComplete="off" className="font-mono" {...form.register("key")} />
        </Field>
      </div>
      <Field
        label={<Trans>Description</Trans>}
        error={errors.description?.message}
        refusal={create.error}
        pointer="/description"
      >
        <Textarea rows={2} {...form.register("description")} />
      </Field>
    </DialogForm>
  );
}
