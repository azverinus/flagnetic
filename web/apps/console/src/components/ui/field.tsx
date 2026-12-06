import type { I18n } from "@lingui/core";
import { useLingui } from "@lingui/react/macro";
import { cloneElement, isValidElement, type ReactElement, type ReactNode, useId } from "react";

import { Details } from "@/components/ui/details";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/cn";
import { ApiError } from "@/lib/errors";
import { violationAt, violationMessage } from "@/lib/problem-messages";

type ControlProps = {
  id?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
};

export type FieldProps = {
  label: ReactNode;
  /** A sentence under the control saying what the field takes. */
  hint?: ReactNode;
  /**
   * What matters beyond the one-sentence hint, such as a command or a side
   * effect: folded under the hint, closed until opened.
   */
  details?: ReactNode;
  /** An error the form found itself, such as a required field left empty. */
  error?: string;
  /**
   * The refusal of the last submission and the JSON Pointer of this field
   * in the request body: the server's violation for it is shown here.
   */
  refusal?: unknown;
  pointer?: string;
  className?: string;
  /** The one control the label names. */
  children: ReactElement<ControlProps>;
};

function violationText(i18n: I18n, refusal: ApiError, pointer: string): string | undefined {
  const violation = violationAt(refusal, pointer);
  return violation && violationMessage(i18n, violation);
}

/**
 * One form field: the label, the control, then the hint and the error, at
 * one spacing. Nothing stands between the label and the control, so fields
 * side by side keep their controls on one line whichever of them has a hint
 * and however long it is. The control is wired to all three, so a screen
 * reader names it by the label and reads the hint and the error with it.
 */
export function Field({
  label,
  hint,
  details,
  error,
  refusal,
  pointer,
  className,
  children,
}: FieldProps) {
  const { i18n } = useLingui();
  const fallbackId = useId();
  const id = (isValidElement(children) && children.props.id) || fallbackId;
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const message =
    error ??
    (refusal instanceof ApiError && pointer ? violationText(i18n, refusal, pointer) : undefined);
  const describedBy = [hint ? hintId : null, message ? errorId : null].filter(Boolean).join(" ");

  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <Label htmlFor={id}>{label}</Label>
      {cloneElement(children, {
        id,
        "aria-describedby": describedBy || undefined,
        "aria-invalid": message ? true : undefined,
      })}
      {hint ? (
        <p id={hintId} className="text-sm text-muted-foreground">
          {hint}
        </p>
      ) : null}
      {message ? (
        <p id={errorId} className="text-sm text-destructive">
          {message}
        </p>
      ) : null}
      {details ? <Details>{details}</Details> : null}
    </div>
  );
}
