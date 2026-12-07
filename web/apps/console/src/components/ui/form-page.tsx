import { Trans, useLingui } from "@lingui/react/macro";
import { CircleAlertIcon } from "lucide-react";
import type { FormEvent, ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { ApiError } from "@/lib/errors";
import { problemMessage } from "@/lib/problem-messages";

export type FormPageProps = {
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  /** What the primary action is called, such as "Create project". */
  submitLabel: ReactNode;
  /** Cancelling, when the form has somewhere to go back to. */
  onCancel?: () => void;
  pending?: boolean;
  /** The refusal of the last submission, explained above the actions. */
  refusal?: unknown;
  className?: string;
  children: ReactNode;
};

/**
 * A form as a page: one width for every form, the fields at one spacing,
 * and the action row right-aligned with the primary action rightmost and
 * cancel before it.
 */
export function FormPage({
  onSubmit,
  submitLabel,
  onCancel,
  pending = false,
  refusal,
  className,
  children,
}: FormPageProps) {
  return (
    <form
      noValidate
      onSubmit={onSubmit}
      className={cn("flex w-full max-w-2xl flex-col gap-6", className)}
    >
      <div className="flex flex-col gap-5">{children}</div>
      <FormRefusal refusal={refusal} />
      <FormActions submitLabel={submitLabel} onCancel={onCancel} pending={pending} />
    </form>
  );
}

/**
 * The refusal of a form's last submission, explained above its actions;
 * nothing for no refusal. A refusal shown under a field instead is left
 * out by the caller.
 */
export function FormRefusal({ refusal }: { refusal: unknown }) {
  const { i18n } = useLingui();
  if (!(refusal instanceof ApiError)) return null;
  return <RefusalNotice>{problemMessage(i18n, refusal)}</RefusalNotice>;
}

/** Why what the member just asked for was not done, above a form's actions. */
export function RefusalNotice({ children }: { children: ReactNode }) {
  return (
    <p
      role="alert"
      className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm"
    >
      <CircleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
      {children}
    </p>
  );
}

export type FormActionsProps = Pick<FormPageProps, "submitLabel" | "onCancel" | "pending">;

/** A form's action row: right-aligned, the primary action rightmost and cancel before it. */
export function FormActions({ submitLabel, onCancel, pending = false }: FormActionsProps) {
  return (
    <div className="flex flex-wrap justify-end gap-2">
      {onCancel ? (
        <Button type="button" variant="outline" onClick={onCancel}>
          <Trans>Cancel</Trans>
        </Button>
      ) : null}
      <Button type="submit" disabled={pending}>
        {submitLabel}
      </Button>
    </div>
  );
}
