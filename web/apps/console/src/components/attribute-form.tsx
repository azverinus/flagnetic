import {
  type Attribute,
  createAttribute,
  getAttribute,
  updateAttribute,
  zAttributeType,
} from "@flagnetic/api";
import { zodResolver } from "@hookform/resolvers/zod";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { PlusIcon } from "lucide-react";
import { createContext, useContext } from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";

import { Can } from "@/components/can";
import { NamedConflictBanner } from "@/components/conflict-banner";
import { Button } from "@/components/ui/button";
import { DialogForm } from "@/components/ui/dialog-form";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useNewerVersionNotice } from "@/lib/change-stream";
import { typeName } from "@/lib/attribute-types";
import { ApiError, unwrap } from "@/lib/errors";
import { changedFields, descriptionSchema, keySchema, nameSchema } from "@/lib/forms";
import { ifMatch } from "@/lib/http";
import { useListMutation } from "@/lib/mutations";
import { attributesQuery } from "@/lib/queries";
import { useFormConflict } from "@/lib/use-form-conflict";

/**
 * Opens the dialog declaring a new attribute, which the attributes screen
 * holds over both its tabs, for a tab's empty state.
 */
export const NewAttributeContext = createContext<() => void>(() => undefined);

/** The button declaring a new attribute, where the screen offers it. */
export function NewAttributeButton() {
  const create = useContext(NewAttributeContext);
  return (
    <Can permission="declaration.manage" whenMissing="disable">
      <Button onClick={create}>
        <PlusIcon aria-hidden />
        <Trans>New attribute</Trans>
      </Button>
    </Can>
  );
}

/** Declares an attribute, or edits one when given it; its key and type stay as declared. */
export function AttributeForm({
  project,
  attribute,
  onDone,
}: {
  project: string;
  attribute?: Attribute;
  onDone: () => void;
}) {
  const { i18n, t } = useLingui();
  const queryClient = useQueryClient();
  const editing = attribute !== undefined;
  const schema = z.object({
    // A disabled field submits no value: what is fixed is shown, not sent.
    key: editing ? z.string().optional() : keySchema(i18n),
    type: editing
      ? z.string().optional()
      : z.string().refine((value) => zAttributeType.safeParse(value).success, t`Choose a type.`),
    name: nameSchema(i18n),
    description: descriptionSchema(i18n),
  });
  type Values = z.infer<typeof schema>;
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      key: attribute?.key ?? "",
      type: attribute?.type ?? "",
      name: attribute?.name ?? "",
      description: attribute?.description ?? "",
    },
  });
  const conflicts = useFormConflict({
    project,
    kind: "attribute",
    initial: attribute,
    read: () => unwrap(getAttribute({ path: { project, attribute: attribute?.key ?? "" } })),
  });
  const { base, conflict } = conflicts;
  useNewerVersionNotice(
    { kind: "attribute", key: attribute?.key ?? "" },
    { dirty: form.formState.isDirty, version: conflicts.version ?? 0 },
    conflicts.meetNewer,
  );
  const list = attributesQuery(project).queryKey;
  const save = useListMutation(
    ({ values: { key, type, name, description }, at }: { values: Values; at?: number }) =>
      unwrap(
        base && at !== undefined
          ? updateAttribute({
              path: { project, attribute: base.key },
              body: changedFields(
                { name: base.name, description: base.description },
                { name, description },
              ),
              headers: ifMatch(at),
            })
          : createAttribute({
              path: { project },
              // The schema has refused any other value already.
              body: { key: key ?? "", type: zAttributeType.parse(type), name, description },
            }),
      ),
    list,
    onDone,
  );
  const send = (at: number | undefined) =>
    form.handleSubmit((values) => {
      conflicts.clear();
      save.mutate({ values, at }, { onError: (error) => conflicts.meet(error) });
    });
  const taken = save.error instanceof ApiError && save.error.code === "already_exists";
  const { errors } = form.formState;
  const fixed = <Trans>Fixed once declared</Trans>;

  return (
    <DialogForm
      dirty={form.formState.isDirty}
      onSubmit={send(conflicts.version)}
      onCancel={onDone}
      submitLabel={editing ? <Trans>Save</Trans> : <Trans>Create attribute</Trans>}
      pending={save.isPending}
      refusal={taken ? undefined : conflicts.refusal(save.error)}
    >
      {base && conflict ? (
        <NamedConflictBanner
          base={base}
          conflict={conflict}
          pending={save.isPending}
          onReload={() => {
            const { current } = conflict;
            form.reset({
              key: current.key,
              type: current.type,
              name: current.name,
              description: current.description,
            });
            conflicts.restart(current);
            save.reset();
            void queryClient.invalidateQueries({ queryKey: list });
          }}
          onKeep={() => void send(conflicts.keep(conflict.current))()}
        />
      ) : null}
      <Field
        label={<Trans>Key</Trans>}
        hint={editing ? fixed : <Trans>Lowercase letters, digits, - and _; it never changes</Trans>}
        error={
          errors.key?.message ??
          (taken
            ? t`This project already has a unit type or an attribute with that key.`
            : undefined)
        }
        refusal={save.error}
        pointer="/key"
      >
        <Input
          autoComplete="off"
          autoFocus={!editing}
          disabled={editing}
          {...form.register("key")}
        />
      </Field>
      <Controller
        control={form.control}
        name="type"
        render={({ field }) => (
          <Field
            label={<Trans>Type</Trans>}
            hint={editing ? fixed : undefined}
            error={errors.type?.message}
            refusal={save.error}
            pointer="/type"
          >
            <Select
              ref={field.ref}
              onBlur={field.onBlur}
              value={field.value || undefined}
              onValueChange={field.onChange}
              disabled={editing}
              placeholder={t`Choose a type`}
            >
              {zAttributeType.options.map((type) => (
                <SelectItem key={type} value={type}>
                  {typeName(i18n, type)}
                </SelectItem>
              ))}
            </Select>
          </Field>
        )}
      />
      <Field
        label={<Trans>Name</Trans>}
        error={errors.name?.message}
        refusal={save.error}
        pointer="/name"
      >
        <Input autoComplete="off" autoFocus={editing} {...form.register("name")} />
      </Field>
      <Field
        label={<Trans>Description</Trans>}
        error={errors.description?.message}
        refusal={save.error}
        pointer="/description"
      >
        <Textarea rows={3} {...form.register("description")} />
      </Field>
    </DialogForm>
  );
}
