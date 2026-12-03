import { type Condition, createSegment } from "@flagnetic/api";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { Dialog } from "@/components/ui/dialog";
import { DialogForm } from "@/components/ui/dialog-form";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { SwitchField } from "@/components/ui/switch-field";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, unwrap } from "@/lib/errors";
import { keySchema } from "@/lib/forms";
import { segmentsQueryKey } from "@/lib/queries";
import {
  type NewSegmentFields,
  newSegmentOf,
  placeSegmentRefusal,
  segmentFieldIssues,
  segmentViolationMessage,
} from "@/lib/segments";

/** What a clone starts from: the segment's key, the fields to fill and the conditions it carries. */
export type SegmentCopy = { source: string; fields: NewSegmentFields; conditions: Condition[] };

export type SegmentCreateDialogProps = {
  project: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The segment being cloned, when the dialog creates a copy rather than a new one. */
  copy?: SegmentCopy;
  /**
   * The dialog is open because the address says so, as the list's
   * `create` parameter does: the new segment's address then takes the
   * dialog's place in the history, so Back does not reopen it.
   */
  inAddress?: boolean;
};

const blank: NewSegmentFields = { key: "", name: "", description: "", private: false };

/**
 * Creates a segment from what creation needs, its name, key, description
 * and whether it is private, and lands on its definition, where its
 * conditions are edited. A clone starts filled from the segment it copies
 * and carries that segment's conditions.
 */
export function SegmentCreateDialog({
  project,
  open,
  onOpenChange,
  copy,
  inAddress = false,
}: SegmentCreateDialogProps) {
  const { t } = useLingui();
  const source = copy?.source;
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={copy ? t`Clone ${source}` : t`New segment`}
      description={
        copy ? (
          <Trans>A copy of {source}, its conditions included; edit them on its page.</Trans>
        ) : (
          <Trans>
            A named set of conditions that the rules of every flag can target by name. Conditions
            are added on its page.
          </Trans>
        )
      }
    >
      <CreateSegmentForm
        project={project}
        copy={copy}
        inAddress={inAddress}
        onCancel={() => onOpenChange(false)}
      />
    </Dialog>
  );
}

function CreateSegmentForm({
  project,
  copy,
  inAddress,
  onCancel,
}: {
  project: string;
  copy: SegmentCopy | undefined;
  inAddress: boolean;
  onCancel: () => void;
}) {
  const { i18n, t } = useLingui();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const initial = copy?.fields ?? blank;
  const [fields, setFields] = useState(initial);
  // What the member still has to fix shows once they have tried to create.
  const [checked, setChecked] = useState(false);
  const set = (patch: Partial<NewSegmentFields>) => setFields((was) => ({ ...was, ...patch }));

  const create = useMutation({
    mutationFn: (sent: NewSegmentFields) =>
      unwrap(createSegment({ path: { project }, body: newSegmentOf(sent, copy?.conditions) })),
    meta: { toast: false },
    onSuccess: async (segment) => {
      await queryClient.invalidateQueries({ queryKey: segmentsQueryKey(project) });
      // A dialog the address opened gives way to the new segment's address,
      // so Back returns to where it was opened, not into the dialog; one
      // opened on a page, as a clone is, keeps that page in the history.
      await navigate({
        to: "/projects/$project/segments/$segment/definition",
        params: { project, segment: segment.key },
        replace: inAddress,
      });
    },
  });

  const keyIssue = keySchema(i18n).safeParse(fields.key).error?.issues[0]?.message;
  const issues = new Map([
    ...(keyIssue ? [["key", keyIssue] as const] : []),
    ...segmentFieldIssues(i18n, { ...fields, conditions: [] }),
  ]);
  const refusal = create.error instanceof ApiError ? create.error : undefined;
  const taken = refusal?.code === "already_exists";
  const placed = create.variables
    ? placeSegmentRefusal(refusal?.violations ?? [], { ...create.variables, conditions: [] })
    : undefined;
  const errors = new Map<string, string>([
    ...[...(placed?.at ?? [])].map(
      ([at, violation]) => [at, segmentViolationMessage(i18n, violation)] as const,
    ),
    ...(taken ? [["key", t`This project already has a segment with that key.`] as const] : []),
    ...(checked ? issues : []),
  ]);
  // A refusal is explained where it points, and above the actions only when nothing shows it.
  const shownInPlace = taken || (placed !== undefined && placed.at.size > 0);
  const dirty = (Object.keys(initial) as (keyof NewSegmentFields)[]).some(
    (field) => fields[field] !== initial[field],
  );

  return (
    <DialogForm
      onSubmit={(event) => {
        event.preventDefault();
        setChecked(true);
        if (issues.size > 0) return;
        create.mutate(fields);
      }}
      onCancel={onCancel}
      submitLabel={<Trans>Create segment</Trans>}
      pending={create.isPending}
      refusal={shownInPlace ? undefined : create.error}
      dirty={dirty}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={<Trans>Name</Trans>} error={errors.get("name")}>
          <Input
            autoComplete="off"
            autoFocus
            value={fields.name}
            onChange={(event) => set({ name: event.target.value })}
          />
        </Field>
        <Field
          label={<Trans>Key</Trans>}
          hint={<Trans>How rules name the segment; it never changes</Trans>}
          error={errors.get("key")}
        >
          <Input
            autoComplete="off"
            className="font-mono"
            value={fields.key}
            onChange={(event) => set({ key: event.target.value })}
          />
        </Field>
      </div>
      <Field label={<Trans>Description</Trans>} error={errors.get("description")}>
        <Textarea
          rows={3}
          value={fields.description}
          onChange={(event) => set({ description: event.target.value })}
        />
      </Field>
      <SwitchField
        label={<Trans>Private</Trans>}
        hint={
          <Trans>
            Its conditions never leave the server: only server-side evaluation uses it, and a client
            SDK key never receives it.
          </Trans>
        }
        checked={fields.private}
        onCheckedChange={(next) => set({ private: next })}
      />
    </DialogForm>
  );
}
