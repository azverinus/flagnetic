import type { Project, Role } from "@flagnetic/api";
import { zodResolver } from "@hookform/resolvers/zod";
import { Trans, useLingui } from "@lingui/react/macro";
import { type ComponentProps, type ReactNode, useState } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { z } from "zod";

import { memberFields } from "@/components/member-form";
import { QueryError } from "@/components/query-error";
import { RoleField } from "@/components/role-field";
import { Button } from "@/components/ui/button";
import { ChoiceCards } from "@/components/ui/choice-cards";
import { DialogForm } from "@/components/ui/dialog-form";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { ApiError } from "@/lib/errors";
import { generatePassword } from "@/lib/generate-password";
import { formRefusal, violationAt } from "@/lib/problem-messages";

/**
 * Who to invite, or to create with a password, and the role they get in
 * which project, if any.
 */
export type InviteValues = {
  email: string;
  display_name: string;
  /** The project's key; empty when the invitation grants no role. */
  project: string;
  /** The role's name; empty when the invitation grants no role. */
  role: string;
  /** The password to create the member with; absent when they are invited. */
  password?: string;
};

/** The projects an instance admin may invite to, as far as they are read. */
export type InviteProjects =
  | { status: "pending" }
  | { status: "error"; error: unknown; retry: () => void }
  | { status: "success"; projects: readonly Pick<Project, "key" | "name">[] };

export type InviteFormProps = {
  /**
   * The roles the invitation may grant: in a project, those the inviter
   * may grant there; to the instance, every role.
   */
  roles: readonly Role[];
  /**
   * The projects to choose from when inviting to the instance, where a
   * project and its role are optional; absent when inviting to one
   * project, where the role is required.
   */
  projects?: InviteProjects;
  pending: boolean;
  /** The refusal of the last submission. */
  refusal: unknown;
  onSubmit: (values: InviteValues) => void;
  onCancel: () => void;
};

/** The project choice meaning no project, as a choice cannot be empty. */
const noProject = "none";

/** Why the server refused the password, in words for whoever sets it for another. */
function usePasswordRefusal(refusal: unknown): { message?: string; min?: number } {
  const { t } = useLingui();
  if (!(refusal instanceof ApiError)) return {};
  if (refusal.code === "local_login_disabled") {
    return {
      message: t`This instance signs nobody in with a password. Send an invitation instead.`,
    };
  }
  if (refusal.code === "sso_required") {
    return {
      message: t`This email address signs in through an identity provider only. Send an invitation instead.`,
    };
  }
  const params = violationAt(refusal, "/password")?.params;
  if (params?.rule === "email") {
    return {
      message: t`The password must not contain the part of their email address before the @.`,
    };
  }
  return typeof params?.min === "number" ? { min: params.min } : {};
}

/**
 * The password a member is created with, readable because whoever sets it
 * passes it on, with a button that draws one.
 */
function PasswordInput({
  onGenerate,
  ...input
}: ComponentProps<"input"> & { onGenerate: () => void }) {
  return (
    <div className="flex items-center gap-2">
      <Input
        type="text"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        className="min-w-0 flex-1 font-mono"
        {...input}
      />
      <Button type="button" variant="outline" onClick={onGenerate}>
        <Trans>Generate</Trans>
      </Button>
    </div>
  );
}

/**
 * Inviting someone by email and name, in a dialog: to a project with one
 * role, or to the instance with a role in a project if the inviter
 * chooses one. Instead of sending an invitation the inviter may set a
 * password, which creates the member at once. An email the instance already holds is said under the
 * email, where it is corrected.
 */
export function InviteForm({
  roles,
  projects,
  pending,
  refusal,
  onSubmit,
  onCancel,
}: InviteFormProps) {
  const { i18n, t } = useLingui();
  const toInstance = projects !== undefined;
  const rolePointer = toInstance ? "/grant/role" : "/role";
  const [joining, setJoining] = useState<"invitation" | "password">("invitation");
  const withPassword = joining === "password";
  const fieldPointers = ["/email", "/display_name", rolePointer, "/grant/project", "/password"];
  const schema = z
    .object({
      ...memberFields(i18n),
      project: z.string(),
      role: z.string(),
      // Kept as typed: a space at either end is part of a password.
      password: withPassword ? z.string().min(1, t`Enter a password.`) : z.string(),
    })
    .superRefine((values, context) => {
      // A role is chosen whenever the invitation is to a project: always
      // from a project's page, and once a project is chosen otherwise.
      if ((!toInstance || values.project !== "") && values.role === "") {
        context.addIssue({ code: "custom", path: ["role"], message: t`Choose a role.` });
      }
    });
  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { email: "", display_name: "", project: "", role: "", password: "" },
  });
  const project = useWatch({ control: form.control, name: "project" });
  const taken = refusal instanceof ApiError && refusal.code === "already_exists";
  const passwordRefusal = usePasswordRefusal(refusal);
  const { errors } = form.formState;
  const offered = projects?.status === "success" ? projects.projects : [];

  const roleHint: ReactNode =
    toInstance && project === "" ? <Trans>Choose a project first.</Trans> : undefined;

  return (
    <DialogForm
      dirty={form.formState.isDirty}
      onSubmit={form.handleSubmit((values) =>
        onSubmit({
          email: values.email.trim(),
          display_name: values.display_name.trim(),
          project: values.project,
          role: values.project === "" && toInstance ? "" : values.role,
          ...(withPassword ? { password: values.password } : {}),
        }),
      )}
      onCancel={onCancel}
      submitLabel={withPassword ? <Trans>Create member</Trans> : <Trans>Invite</Trans>}
      pending={pending}
      refusal={taken || passwordRefusal.message ? undefined : formRefusal(refusal, fieldPointers)}
    >
      <Field
        label={<Trans>Email</Trans>}
        error={
          errors.email?.message ??
          (taken
            ? toInstance
              ? t`Another member already has this email address.`
              : t`Another member already has this email address. Grant them a role instead.`
            : undefined)
        }
        refusal={refusal}
        pointer="/email"
      >
        <Input type="email" autoComplete="off" {...form.register("email")} />
      </Field>
      <Field
        label={<Trans>Display name</Trans>}
        error={errors.display_name?.message}
        refusal={refusal}
        pointer="/display_name"
      >
        <Input autoComplete="off" {...form.register("display_name")} />
      </Field>
      <ChoiceCards
        label={<Trans>How they join</Trans>}
        value={joining}
        onChange={(value) => setJoining(value === "password" ? "password" : "invitation")}
        columns={2}
        options={[
          {
            value: "invitation",
            title: <Trans>Send an invitation</Trans>,
            description: (
              <Trans>
                They set their own password through a link, mailed to them when the instance can
                send mail and shown to you once otherwise.
              </Trans>
            ),
          },
          {
            value: "password",
            title: <Trans>Set a password</Trans>,
            description: (
              <Trans>They can sign in at once. You pass the password on to them yourself.</Trans>
            ),
          },
        ]}
      />
      {withPassword ? (
        <Field
          label={<Trans>Password</Trans>}
          hint={<Trans>You know it until they change it in their settings</Trans>}
          error={errors.password?.message ?? passwordRefusal.message}
          refusal={refusal}
          pointer="/password"
        >
          <PasswordInput
            {...form.register("password")}
            onGenerate={() =>
              form.setValue(
                "password",
                generatePassword(form.getValues("email"), passwordRefusal.min),
                { shouldDirty: true, shouldValidate: form.formState.isSubmitted },
              )
            }
          />
        </Field>
      ) : null}
      {projects !== undefined ? (
        <>
          <Controller
            control={form.control}
            name="project"
            render={({ field }) => (
              <Field
                label={<Trans>Project</Trans>}
                hint={
                  withPassword ? (
                    <Trans>Optional; they hold the role you choose in this project at once</Trans>
                  ) : (
                    <Trans>
                      Optional; accepting the invitation grants the role you choose in this project
                    </Trans>
                  )
                }
                refusal={refusal}
                pointer="/grant/project"
              >
                <Select
                  ref={field.ref}
                  onBlur={field.onBlur}
                  value={field.value === "" ? noProject : field.value}
                  onValueChange={(value) => {
                    field.onChange(value === noProject ? "" : value);
                    if (value === noProject) form.setValue("role", "");
                  }}
                  disabled={projects.status !== "success"}
                >
                  <SelectItem value={noProject}>{t`No project`}</SelectItem>
                  {offered.map((candidate) => (
                    <SelectItem key={candidate.key} value={candidate.key}>
                      {candidate.name}
                    </SelectItem>
                  ))}
                </Select>
              </Field>
            )}
          />
          {projects.status === "error" ? (
            <QueryError error={projects.error} onRetry={projects.retry} />
          ) : null}
        </>
      ) : null}
      <Controller
        control={form.control}
        name="role"
        render={({ field }) => (
          <RoleField
            roles={roles}
            value={field.value}
            onChange={field.onChange}
            onBlur={field.onBlur}
            ref={field.ref}
            error={errors.role?.message}
            refusal={refusal}
            pointer={rolePointer}
            hint={roleHint}
            disabled={toInstance && project === ""}
          />
        )}
      />
    </DialogForm>
  );
}
