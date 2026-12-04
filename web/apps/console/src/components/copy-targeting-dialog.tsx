import { Trans, useLingui } from "@lingui/react/macro";
import { type FormEvent, useId, useState } from "react";

import { Dialog } from "@/components/ui/dialog";
import { DialogForm } from "@/components/ui/dialog-form";
import {
  EnvironmentChoices,
  type EnvironmentServing,
  type PickedEnvironment,
} from "@/components/ui/environment-picker";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

export type CopyTargetingDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The environment edited, whose draft takes the copy. */
  into: PickedEnvironment;
  /** The flag's other environments, in the project's order. */
  environments: readonly PickedEnvironment[];
  states: readonly EnvironmentServing[];
  /** Fills the draft from the chosen environment; nothing is saved. */
  onCopy: (from: string, replace: { overrides: boolean }) => void;
};

/**
 * Copying another environment's targeting into the draft of the one
 * edited: its variations, prerequisites and rules, and its overrides
 * when asked. Nothing is saved until the draft is.
 */
export function CopyTargetingDialog({
  open,
  onOpenChange,
  into,
  environments,
  states,
  onCopy,
}: CopyTargetingDialogProps) {
  const { t } = useLingui();
  const name = into.name;
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t`Copy targeting into ${name}`}
      description={
        <Trans>
          The draft of {name} takes the other environment&apos;s off and fallthrough variations,
          prerequisites and rules. Nothing is saved until you save the draft.
        </Trans>
      }
    >
      {open ? (
        <CopyTargetingForm
          into={into}
          environments={environments.filter((environment) => environment.key !== into.key)}
          states={states}
          onCancel={() => onOpenChange(false)}
          onCopy={(from, replace) => {
            onCopy(from, replace);
            onOpenChange(false);
          }}
        />
      ) : null}
    </Dialog>
  );
}

function CopyTargetingForm({
  into,
  environments,
  states,
  onCancel,
  onCopy,
}: Pick<CopyTargetingDialogProps, "into" | "environments" | "states" | "onCopy"> & {
  onCancel: () => void;
}) {
  const { t } = useLingui();
  const overridesId = useId();
  const [from, setFrom] = useState<string>();
  const [overrides, setOverrides] = useState(false);
  const [checked, setChecked] = useState(false);
  const name = into.name;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    if (from !== undefined) onCopy(from, { overrides });
  };

  return (
    <DialogForm
      dirty={from !== undefined || overrides}
      onSubmit={submit}
      onCancel={onCancel}
      submitLabel={<Trans>Copy into the draft</Trans>}
    >
      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium">
          <Trans>Copy from</Trans>
        </span>
        <div className="rounded-md border p-1">
          <EnvironmentChoices
            environments={environments}
            value={from}
            states={states}
            label={t`Environment to copy from`}
            onChoose={setFrom}
          />
        </div>
        {checked && from === undefined ? (
          <p role="alert" className="text-sm text-destructive">
            <Trans>Choose the environment to copy from.</Trans>
          </p>
        ) : null}
      </div>
      <p className="text-sm text-muted-foreground">
        <Trans>
          Rules are copied as new rules: a rollout gets a new salt when the draft is saved, so it
          may take other units than in the environment it came from. {name} stays on or off as it
          is. To keep the rules&apos; salts, use Copy configuration from… in the flag&apos;s menu,
          which writes at once.
        </Trans>
      </p>
      <div className="flex items-center gap-2">
        <Switch id={overridesId} checked={overrides} onCheckedChange={setOverrides} />
        <Label htmlFor={overridesId}>
          <Trans>Replace the overrides with those of the other environment</Trans>
        </Label>
      </div>
    </DialogForm>
  );
}
