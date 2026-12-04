import {
  createEnvironment,
  deleteEnvironment,
  type Environment,
  getEnvironment,
  setEnvironmentProtection,
  updateEnvironment,
} from "@flagnetic/api";
import { Card } from "@/components/ui/card";
import { Page } from "@/components/ui/page";
import { zodResolver } from "@hookform/resolvers/zod";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useMemo, useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";

import { Can } from "@/components/can";
import { NamedConflictBanner } from "@/components/conflict-banner";
import { ProtectedMark } from "@/components/protected-mark";
import { QueryError } from "@/components/query-error";
import {
  DeleteRowDialog,
  RowDialog,
  RowMenu,
  RowMenuItem,
  withRowActions,
} from "@/components/row-dialogs";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { DialogForm } from "@/components/ui/dialog-form";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ListFooter } from "@/components/ui/list-footer";
import { PageHeader } from "@/components/ui/page-header";
import { SwitchField } from "@/components/ui/switch-field";
import { Table, type TableColumn } from "@/components/ui/table";
import { formatDay, formatNumber } from "@/i18n/format";
import { useCan, useMissingPermissionReason } from "@/lib/access";
import type { Permission } from "@/lib/access-names";
import { ApiError, unwrap } from "@/lib/errors";
import { dayOf } from "@/lib/flags";
import { changedFields, keySchema, nameSchema } from "@/lib/forms";
import { ifMatch } from "@/lib/http";
import { useListMutation } from "@/lib/mutations";
import { problemMessage } from "@/lib/problem-messages";
import { environmentsQuery, projectSummaryQuery } from "@/lib/queries";
import { useNewerVersionNotice } from "@/lib/change-stream";
import { useFormConflict } from "@/lib/use-form-conflict";

export const Route = createFileRoute("/_signed-in/projects/$project/environments/")({
  component: Environments,
});

const permission: Permission = "environment.manage";

/**
 * Where a project serves from, in the project's order: each with its key,
 * its protection, how many SDK keys it accepts now and when it was
 * created, its name opening its page. Created, renamed and deleted by
 * those who manage them.
 */
function Environments() {
  const { i18n, t } = useLingui();
  const { project } = Route.useParams();
  const environments = useQuery(environmentsQuery(project));
  const summary = useQuery(projectSummaryQuery(project));
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<Environment>();
  const [deleting, setDeleting] = useState<Environment>();

  const canManage = useCan(permission);

  const sdkKeys = useMemo(
    () => new Map(summary.data?.environments.map((each) => [each.key, each.sdk_keys])),
    [summary.data],
  );
  const columns = useMemo<TableColumn<Environment>[]>(() => {
    const columns: TableColumn<Environment>[] = [
      {
        id: "name",
        header: t`Name`,
        cell: ({ row }) => (
          <Link
            to="/projects/$project/environments/$environment"
            params={{ project, environment: row.original.key }}
            className="font-medium underline-offset-4 hover:underline"
          >
            {row.original.name}
          </Link>
        ),
      },
      {
        id: "key",
        header: t`Key`,
        cell: ({ row }) => <code className="font-mono text-xs">{row.original.key}</code>,
      },
      {
        id: "protected",
        header: t`Protection`,
        cell: ({ row }) =>
          row.original.protected ? (
            <ProtectedMark />
          ) : (
            <span className="text-muted-foreground">
              <Trans>None</Trans>
            </span>
          ),
      },
      {
        id: "sdk_keys",
        header: t`SDK keys`,
        cell: ({ row }) => {
          const count = sdkKeys.get(row.original.key);
          return count === undefined ? null : (
            <span className="tabular-nums">{formatNumber(i18n, count)}</span>
          );
        },
      },
      {
        id: "created",
        header: t`Created`,
        cell: ({ row }) => (
          <time dateTime={row.original.created_at} className="whitespace-nowrap">
            {formatDay(i18n, dayOf(row.original.created_at))}
          </time>
        ),
      },
    ];
    return withRowActions(columns, canManage, (row) => {
      const { key } = row;
      return (
        <RowMenu name={key}>
          <RowMenuItem label={t`Rename ${key}`} icon={PencilIcon} onSelect={() => setRenaming(row)}>
            <Trans>Rename</Trans>
          </RowMenuItem>
          <RowMenuItem
            label={t`Delete ${key}`}
            icon={Trash2Icon}
            destructive
            onSelect={() => setDeleting(row)}
            refused={
              row.protected
                ? t`A protected environment cannot be deleted: stop protecting it first.`
                : undefined
            }
          >
            <Trans>Delete</Trans>
          </RowMenuItem>
        </RowMenu>
      );
    });
  }, [canManage, i18n, project, sdkKeys, t]);
  const all = environments.data ?? [];
  const guarded = all.filter((environment) => environment.protected).length;

  return (
    <Page>
      <PageHeader
        title={t`Environments`}
        actions={
          <Can permission={permission} whenMissing="disable">
            <Button onClick={() => setCreating(true)}>
              <PlusIcon aria-hidden />
              <Trans>New environment</Trans>
            </Button>
          </Can>
        }
      />
      {environments.isError ? (
        <QueryError error={environments.error} onRetry={() => void environments.refetch()} />
      ) : (
        <>
          <Card list>
            <Table
              caption={t`Environments`}
              hideCaption
              stickyFirstColumn
              columns={columns}
              data={all}
              loading={environments.isPending}
              getRowId={(environment) => environment.id}
            />
          </Card>
          {environments.data ? (
            <ListFooter
              label={t`Pages of environments`}
              count={all.length}
              items={(n) =>
                t`${plural(n, { one: "# environment", other: "# environments" })} · ${plural(guarded, { one: "# protected", other: "# protected" })}`
              }
            />
          ) : null}
        </>
      )}

      <Dialog open={creating} onOpenChange={setCreating} title={t`New environment`}>
        <CreateEnvironment project={project} onDone={() => setCreating(false)} />
      </Dialog>
      <RowDialog
        row={renaming}
        onClose={() => setRenaming(undefined)}
        title={({ key }) => t`Rename ${key}`}
      >
        {(environment) => (
          <RenameEnvironment
            project={project}
            environment={environment}
            onDone={() => setRenaming(undefined)}
          />
        )}
      </RowDialog>
      <DeleteRowDialog
        rowKey={deleting?.key}
        onDone={() => setDeleting(undefined)}
        title={(key) => t`Delete ${key}`}
        confirmLabel={<Trans>Delete environment</Trans>}
        // An environment will carry flag values and SDK keys: deleting
        // the wrong one is costly, so its key is typed out first.
        typeToConfirm
        remove={(key) =>
          unwrap(
            deleteEnvironment({
              path: { project, environment: key },
              headers: deleting && ifMatch(deleting.version),
            }),
          )
        }
        list={environmentsQuery(project).queryKey}
      >
        {(key) => (
          <p>
            <Trans>The environment {key} is deleted. This cannot be undone.</Trans>
          </p>
        )}
      </DeleteRowDialog>
    </Page>
  );
}

/**
 * A new environment: its key and name, and whether it starts protected.
 * The server creates an environment unprotected, so a protected one is
 * created and then protected, two writes; the switch is disabled, saying
 * what it takes, for a member who may not protect environments. Should the
 * protection be refused, the new environment is deleted again, so no
 * environment meant to be protected is left serving unprotected, and the
 * refusal is shown in the dialog to try again. Only if that deletion fails too does the
 * environment stay, unprotected, and the member is told so.
 */
function CreateEnvironment({ project, onDone }: { project: string; onDone: () => void }) {
  const { i18n, t } = useLingui();
  const queryClient = useQueryClient();
  const canProtect = useCan("environment.protect");
  const cannotProtect = useMissingPermissionReason("environment.protect");
  const schema = z.object({ key: keySchema(i18n), name: nameSchema(i18n), protect: z.boolean() });
  type Values = z.infer<typeof schema>;
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { key: "", name: "", protect: false },
  });
  const list = environmentsQuery(project).queryKey;
  const create = useMutation({
    mutationFn: async ({ key, name, protect }: Values) => {
      const created = await unwrap(createEnvironment({ path: { project }, body: { key, name } }));
      if (!protect) return { created, unprotected: undefined };
      try {
        await unwrap(
          setEnvironmentProtection({
            path: { project, environment: created.key },
            body: { protected: true },
            headers: ifMatch(created.version),
          }),
        );
        return { created, unprotected: undefined };
      } catch (refusal) {
        try {
          await unwrap(
            deleteEnvironment({
              path: { project, environment: created.key },
              headers: ifMatch(created.version),
            }),
          );
        } catch {
          return { created, unprotected: refusal };
        }
        throw refusal;
      }
    },
    meta: { toast: false },
    onSuccess: async ({ created, unprotected }) => {
      await queryClient.invalidateQueries({ queryKey: list });
      onDone();
      const name = created.name;
      if (unprotected === undefined) {
        toast.success(t`${name} is created.`);
        return;
      }
      const reason =
        unprotected instanceof ApiError ? problemMessage(i18n, unprotected) : String(unprotected);
      toast.error(t`${name} is created, but it could not be protected: ${reason}`);
    },
  });
  const taken = create.error instanceof ApiError && create.error.code === "already_exists";
  const { errors } = form.formState;

  return (
    <DialogForm
      dirty={form.formState.isDirty}
      onSubmit={form.handleSubmit((values) => create.mutate(values))}
      onCancel={onDone}
      submitLabel={<Trans>Create environment</Trans>}
      pending={create.isPending}
      refusal={taken ? undefined : create.error}
    >
      <p className="text-sm text-muted-foreground">
        <Trans>Every flag gets a configuration in it, switched off.</Trans>
      </p>
      <Field
        label={<Trans>Key</Trans>}
        hint={<Trans>Lowercase letters, digits, - and _; it never changes</Trans>}
        error={
          errors.key?.message ??
          (taken ? t`This project already has an environment with that key.` : undefined)
        }
        refusal={create.error}
        pointer="/key"
      >
        <Input autoComplete="off" autoFocus {...form.register("key")} />
      </Field>
      <Field
        label={<Trans>Name</Trans>}
        error={errors.name?.message}
        refusal={create.error}
        pointer="/name"
      >
        <Input autoComplete="off" {...form.register("name")} />
      </Field>
      <Controller
        control={form.control}
        name="protect"
        render={({ field }) => (
          <SwitchField
            label={<Trans>Protected</Trans>}
            hint={
              canProtect ? (
                <Trans>Changes to what its SDKs receive go through a change request.</Trans>
              ) : (
                cannotProtect
              )
            }
            checked={field.value}
            onCheckedChange={field.onChange}
            disabled={!canProtect}
          />
        )}
      />
    </DialogForm>
  );
}

function RenameEnvironment({
  project,
  environment,
  onDone,
}: {
  project: string;
  environment: Environment;
  onDone: () => void;
}) {
  const { i18n } = useLingui();
  const queryClient = useQueryClient();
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
    read: () => unwrap(getEnvironment({ path: { project, environment: environment.key } })),
  });
  const { base, conflict } = conflicts;
  useNewerVersionNotice(
    { kind: "environment", key: environment.key },
    { dirty: form.formState.isDirty, version: conflicts.version },
    conflicts.meetNewer,
  );
  const list = environmentsQuery(project).queryKey;
  const rename = useListMutation(
    ({ values, at }: { values: Values; at: number }) =>
      unwrap(
        updateEnvironment({
          path: { project, environment: environment.key },
          body: changedFields({ name: base.name }, values),
          headers: ifMatch(at),
        }),
      ),
    list,
    onDone,
  );
  const send = (at: number) =>
    form.handleSubmit((values) => {
      conflicts.clear();
      rename.mutate({ values, at }, { onError: (error) => conflicts.meet(error) });
    });

  return (
    <DialogForm
      dirty={form.formState.isDirty}
      onSubmit={send(conflicts.version)}
      onCancel={onDone}
      submitLabel={<Trans>Save</Trans>}
      pending={rename.isPending}
      refusal={conflicts.refusal(rename.error)}
    >
      {conflict ? (
        <NamedConflictBanner
          base={base}
          conflict={conflict}
          pending={rename.isPending}
          onReload={() => {
            form.reset({ name: conflict.current.name });
            conflicts.restart(conflict.current);
            rename.reset();
            void queryClient.invalidateQueries({ queryKey: list });
          }}
          onKeep={() => void send(conflicts.keep(conflict.current))()}
        />
      ) : null}
      <Field
        label={<Trans>Name</Trans>}
        error={form.formState.errors.name?.message}
        refusal={rename.error}
        pointer="/name"
      >
        <Input autoComplete="off" autoFocus {...form.register("name")} />
      </Field>
    </DialogForm>
  );
}
