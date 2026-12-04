import { copyFlagConfiguration, type Environment, type Flag } from "@flagnetic/api";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { toast } from "sonner";

import { Dialog } from "@/components/ui/dialog";
import { DialogForm } from "@/components/ui/dialog-form";
import { Field } from "@/components/ui/field";
import { Label } from "@/components/ui/label";
import { Select, SelectItem } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { environmentLabel } from "@/lib/environments";
import { ApiError, unwrap } from "@/lib/errors";
import { ifMatch } from "@/lib/http";
import { auditQueryKey, flagQuery } from "@/lib/queries";
import { useConfigurationAnswer } from "@/lib/use-configuration-answer";

export type CopyConfigurationDialogProps = {
  project: string;
  flag: Flag;
  /** The project's environments, in their order. */
  environments: readonly Environment[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The environment copied into when the dialog opens. */
  into: string | undefined;
};

/**
 * Copying the flag's configuration in one environment into another, both
 * chosen here: the target takes the source's rules with their identifiers
 * and salts, its prerequisites and its off and fallthrough variations,
 * and stays on or off as it is. The copy is written at once, so a
 * protected target refuses it, as the comparison's copy does.
 */
export function CopyConfigurationDialog(props: CopyConfigurationDialogProps) {
  const { t } = useLingui();
  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={t`Copy configuration`}
      description={
        <Trans>
          The configuration of one environment is written into another at once. Overrides stay as
          they are unless you replace them.
        </Trans>
      }
    >
      {/* Mounted only while open, so each opening starts from the environment it was asked for. */}
      {props.open ? <CopyForm {...props} /> : null}
    </Dialog>
  );
}

function CopyForm({
  project,
  flag,
  environments,
  onOpenChange,
  into,
}: CopyConfigurationDialogProps) {
  const { i18n, t } = useLingui();
  const queryClient = useQueryClient();
  const answered = useConfigurationAnswer(project, flag.key);
  const overridesId = useId();
  const keys = flag.environments.map((configuration) => configuration.environment);
  const [target, setTarget] = useState(() => (into && keys.includes(into) ? into : keys[0]) ?? "");
  const [source, setSource] = useState(() => keys.find((key) => key !== target) ?? "");
  const [overrides, setOverrides] = useState(false);
  const environmentOf = (key: string) => environments.find((env) => env.key === key);
  const labelOf = (key: string) => {
    const environment = environmentOf(key);
    return environment ? environmentLabel(i18n, environment) : key;
  };
  const nameOf = (key: string) => environmentOf(key)?.name ?? key;
  const configuration = flag.environments.find((each) => each.environment === target);
  const from = nameOf(source);
  const to = nameOf(target);

  const copy = useMutation({
    mutationFn: () =>
      unwrap(
        copyFlagConfiguration({
          path: { project, flag: flag.key, environment: target },
          body: { from: source, include_overrides: overrides },
          headers: ifMatch(configuration?.version ?? 0),
        }),
      ),
    meta: { toast: false },
    onSuccess: (copied) => {
      answered(copied);
      void queryClient.invalidateQueries({ queryKey: auditQueryKey });
      onOpenChange(false);
      toast.success(t`The configuration of ${from} is copied into ${to}.`);
    },
    onError: (error) => {
      // The refusal is explained in the dialog; a newer version is read,
      // so copying again is based on it.
      if (error instanceof ApiError && error.code === "version_mismatch") {
        void queryClient.invalidateQueries({ queryKey: flagQuery(project, flag.key).queryKey });
      }
    },
  });

  // A copy writes the target's configuration at once; a protected
  // environment refuses every write that changes what its SDKs receive
  // without a review, so choosing one as the target is refused here with
  // that reason rather than left for the server to refuse.
  const protectedTarget = environmentOf(target)?.protected === true;
  const same = source === target;
  const problem = protectedTarget
    ? t`${to} is protected, so a copy is not written into it: it would change what its SDKs receive without a review.`
    : same
      ? t`Choose two different environments.`
      : undefined;

  const choice = (
    label: string,
    value: string,
    onChange: (key: string) => void,
    error?: string,
  ) => (
    <Field label={label} error={error}>
      <Select
        value={value}
        onValueChange={(next) => {
          copy.reset();
          onChange(next);
        }}
      >
        {keys.map((key) => (
          <SelectItem key={key} value={key}>
            {labelOf(key)}
          </SelectItem>
        ))}
      </Select>
    </Field>
  );

  return (
    <DialogForm
      onSubmit={(event) => {
        event.preventDefault();
        if (problem === undefined) copy.mutate();
      }}
      onCancel={() => onOpenChange(false)}
      submitLabel={<Trans>Copy configuration</Trans>}
      pending={copy.isPending}
      refusal={copy.error}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {choice(
          t({ message: "From", context: "the environment a configuration is copied from" }),
          source,
          setSource,
          same ? problem : undefined,
        )}
        {choice(
          t({ message: "Into", context: "the environment a configuration is copied into" }),
          target,
          setTarget,
          protectedTarget ? problem : undefined,
        )}
      </div>
      {configuration && !same ? (
        <p className="text-sm text-muted-foreground">
          {configuration.on ? (
            <Trans>
              {to} takes the rules of {from} with their identifiers and salts, its prerequisites and
              its off and fallthrough variations. {to} stays on.
            </Trans>
          ) : (
            <Trans>
              {to} takes the rules of {from} with their identifiers and salts, its prerequisites and
              its off and fallthrough variations. {to} stays off.
            </Trans>
          )}
        </p>
      ) : null}
      <div className="flex items-center gap-2">
        <Switch id={overridesId} checked={overrides} onCheckedChange={setOverrides} />
        <Label htmlFor={overridesId}>
          <Trans>Replace the overrides of the target with those of the source</Trans>
        </Label>
      </div>
    </DialogForm>
  );
}
