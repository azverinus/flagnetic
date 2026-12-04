import { createExperiment, type ExperimentCreate } from "@flagnetic/api";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { ExperimentFields } from "@/components/experiment-fields";
import { QueryError } from "@/components/query-error";
import { Dialog } from "@/components/ui/dialog";
import { DialogForm } from "@/components/ui/dialog-form";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError, unwrap } from "@/lib/errors";
import {
  experimentFieldPointer,
  experimentIssues,
  type ExperimentValues,
  parsePercent,
  weightsOf,
} from "@/lib/experiments";
import { memberName } from "@/lib/members";
import { experimentsQueryKey, meQuery, projectMembersQuery } from "@/lib/queries";
import { useExperimentChoices } from "@/lib/use-experiment-choices";

export type ExperimentCreateDialogProps = {
  project: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

/**
 * Creates an experiment as a draft in a dialog over the list, and lands on
 * its page. The list's `create` parameter opens it, so the new
 * experiment's address takes the dialog's place in the history and Back
 * returns to the list rather than into the dialog.
 */
export function ExperimentCreateDialog({
  project,
  open,
  onOpenChange,
}: ExperimentCreateDialogProps) {
  const { t } = useLingui();
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="2xl"
      title={t`New experiment`}
      description={
        <Trans>
          The experiment is created as a draft: nothing changes for any unit until a rule serves it
          and it starts.
        </Trans>
      }
    >
      <CreateExperimentForm project={project} onCancel={() => onOpenChange(false)} />
    </Dialog>
  );
}

/** The owner's value for the member creating the experiment, whom the server names when none is sent. */
const me = "me";

const emptyValues: ExperimentValues = {
  key: "",
  name: "",
  hypothesis: "",
  owner: me,
  tags: [],
  flag: "",
  unit_type: "",
  variations: [],
  traffic_allocation: "100",
  expected_end_at: "",
};

function CreateExperimentForm({ project, onCancel }: { project: string; onCancel: () => void }) {
  const { i18n, t } = useLingui();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const caller = useQuery(meQuery);
  const members = useQuery(projectMembersQuery(project));
  const choices = useExperimentChoices(project);
  const [values, setValues] = useState(emptyValues);
  const [checked, setChecked] = useState(false);

  const create = useMutation({
    mutationFn: (sent: ExperimentValues) => {
      const body: ExperimentCreate = {
        key: sent.key.trim(),
        name: sent.name.trim(),
        hypothesis: sent.hypothesis.trim(),
        flag: sent.flag,
        unit_type: sent.unit_type,
        variations: weightsOf(sent.variations),
        traffic_allocation: parsePercent(sent.traffic_allocation),
        expected_end_at: sent.expected_end_at,
        ...(sent.owner !== me ? { owner: sent.owner } : {}),
        ...(sent.tags.length > 0 ? { tags: sent.tags } : {}),
      };
      return unwrap(createExperiment({ path: { project }, body }));
    },
    meta: { toast: false },
    onSuccess: async (experiment) => {
      await queryClient.invalidateQueries({ queryKey: experimentsQueryKey(project) });
      const key = experiment.key;
      toast.success(t`The experiment ${key} is created.`);
      await navigate({
        to: "/projects/$project/experiments/$experiment/overview",
        params: { project, experiment: key },
        replace: true,
      });
    },
  });

  const owners = useMemo(() => {
    const member = caller.data?.member;
    const myName = member ? memberName(member) : "";
    const others = (members.data ?? [])
      .filter((each) => each.status === "active" && each.member !== member?.id)
      .map((each) => ({ value: each.member, label: memberName(each) }))
      .sort((a, b) => a.label.localeCompare(b.label, i18n.locale));
    return [{ value: me, label: i18n._(msg`Me (${myName})`) }, ...others];
  }, [members.data, caller.data?.member, i18n]);

  if (choices.state === "failed") {
    return <QueryError error={choices.error} onRetry={choices.retry} />;
  }
  if (choices.state === "loading") {
    return (
      <div className="flex flex-col gap-3" aria-busy>
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  const variations =
    choices.flags.find((flag) => flag.key === values.flag)?.variations.map(({ key }) => key) ?? [];
  const issues = experimentIssues(i18n, values, { variations });
  const refusal = create.error;
  const taken = refusal instanceof ApiError && refusal.code === "already_exists";
  // A refusal is explained under the fields it names, and above the
  // actions only when no field shows it.
  const shownAtFields =
    taken ||
    (refusal instanceof ApiError &&
      refusal.violations.some((violation) => experimentFieldPointer.test(violation.pointer)));
  if (taken) issues.fields.set("key", t`This project already has an experiment with that key.`);
  const dirty = JSON.stringify(values) !== JSON.stringify(emptyValues);

  return (
    <DialogForm
      dirty={dirty}
      onSubmit={(event) => {
        event.preventDefault();
        setChecked(true);
        // A key the server found taken would only be refused again.
        if (issues.any || taken) return;
        create.mutate(values);
      }}
      onCancel={onCancel}
      submitLabel={<Trans>Create experiment</Trans>}
      pending={create.isPending}
      refusal={shownAtFields ? undefined : refusal}
    >
      <ExperimentFields
        values={values}
        onChange={(next) => {
          // A refusal points at weights by their places, which a new flag
          // or a row added or removed moves; it is dropped rather than
          // shown on a row it was not about.
          if (next.variations.length !== values.variations.length || next.flag !== values.flag) {
            create.reset();
          }
          // A key the server found taken is taken no longer once changed.
          if (taken && next.key !== values.key) create.reset();
          setValues(next);
        }}
        issues={checked ? issues : undefined}
        refusal={refusal}
        flags={choices.flags}
        unitTypes={choices.unitTypes}
        owners={owners}
      />
    </DialogForm>
  );
}
