import type { FormEvent, ReactNode } from "react";

import { dialogFooterClassName, useDialogDirty, useDialogGuard } from "@/components/ui/dialog";
import { FormActions, FormRefusal } from "@/components/ui/form-page";

export type DialogFormProps = {
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
  submitLabel: ReactNode;
  pending?: boolean;
  /**
   * The refusal of the last submission, explained above the actions. A
   * refusal the form shows under a field instead is left out by the caller.
   */
  refusal?: unknown;
  /**
   * Whether the form holds input not yet submitted, such as
   * react-hook-form's `formState.isDirty`: Cancel, Escape and the dialog's
   * close button then ask before discarding it.
   */
  dirty?: boolean;
  children: ReactNode;
};

/**
 * A short form inside a dialog, such as creating or editing one row of a
 * table: the fields, then the refusal and the action row pinned at the
 * dialog's bottom. Rendered as the dialog's content, it is mounted only
 * while the dialog is open, so every opening starts from a fresh form.
 */
export function DialogForm({
  onSubmit,
  onCancel,
  submitLabel,
  pending = false,
  refusal,
  dirty = false,
  children,
}: DialogFormProps) {
  const guard = useDialogGuard();
  useDialogDirty(dirty);
  return (
    <form noValidate onSubmit={onSubmit} className="flex flex-1 flex-col gap-5">
      {children}
      <FormRefusal refusal={refusal} />
      <div className={dialogFooterClassName}>
        <FormActions
          submitLabel={submitLabel}
          onCancel={guard ? () => guard.requestClose(onCancel) : onCancel}
          pending={pending}
        />
      </div>
    </form>
  );
}
