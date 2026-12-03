import type { ChangeRequest } from "@flagnetic/api";
import { Trans, useLingui } from "@lingui/react/macro";
import { CircleDashedIcon, GitPullRequestArrowIcon } from "lucide-react";
import type { ReactNode } from "react";

import { MemberAvatar } from "@/components/member-avatar";
import { formatDateTime } from "@/i18n/format";
import { cn } from "@/lib/cn";

/** One step of a change request's life: who took it, what, when, and their comment. */
type Step = {
  key: string;
  /** Whose initials the step shows; none for the system or a step not taken yet. */
  actor?: string;
  text: ReactNode;
  /** When it was taken; none for the step the change request waits on. */
  at?: string;
  /** What the decider wrote, under the step. */
  comment?: string;
  /** The step the change request waits on, not taken yet. */
  pending?: boolean;
};

/**
 * What happened to a change request, oldest first: proposed, decided,
 * applied or closed, and, while it waits, the step it waits on. A
 * change request keeps when it was proposed, decided and applied; it
 * keeps no time of its own for being cancelled or superseded, so those
 * steps show when it last changed, which is that write.
 */
export function ChangeRequestTimeline({ changeRequest }: { changeRequest: ChangeRequest }) {
  const { i18n } = useLingui();
  const { state, author, approval, rejection, applied_at, applied_by, apply_at } = changeRequest;
  const authorName = author.name;
  const steps: Step[] = [
    {
      key: "proposed",
      actor: authorName,
      text:
        author.kind === "token" ? (
          <Trans>{authorName} (project token) proposed it</Trans>
        ) : (
          <Trans>{authorName} proposed it</Trans>
        ),
      at: changeRequest.created_at,
    },
  ];
  if (state === "draft") {
    steps.push({
      key: "draft",
      text: <Trans>A draft: its author has not opened it for review yet</Trans>,
      pending: true,
    });
  }
  if (state === "open") {
    steps.push({
      key: "awaiting",
      text: <Trans>Awaiting a decision</Trans>,
      pending: true,
    });
  }
  if (approval) {
    const name = approval.member.name;
    steps.push({
      key: "approved",
      actor: name,
      text: <Trans>Approved by {name}</Trans>,
      at: approval.at,
      comment: approval.comment,
    });
  }
  if (rejection) {
    const name = rejection.member.name;
    steps.push({
      key: "rejected",
      actor: name,
      text: <Trans>Rejected by {name}</Trans>,
      at: rejection.at,
      comment: rejection.comment,
    });
  }
  if (state === "approved") {
    const when = apply_at === null ? "" : formatDateTime(i18n, apply_at);
    steps.push({
      key: "awaiting-application",
      // Once the scheduler stops after repeated failures it no longer
      // applies it at its time; only cancelling and copying it goes on.
      text:
        apply_at === null ? (
          <Trans>Awaiting application by hand</Trans>
        ) : changeRequest.schedule_failure?.stopped ? (
          <Trans>The scheduler stopped trying to apply it</Trans>
        ) : (
          <Trans>Waits for its apply time, {when}</Trans>
        ),
      pending: true,
    });
  }
  if (applied_at !== null) {
    const name = applied_by?.name ?? "";
    steps.push({
      key: "applied",
      actor: applied_by && applied_by.kind !== "system" ? name : undefined,
      // Only the system's application is the scheduled one; an applier
      // the server does not name is left unnamed.
      text:
        applied_by === null ? (
          <Trans>Applied</Trans>
        ) : applied_by.kind === "system" ? (
          <Trans>Applied at its scheduled time</Trans>
        ) : applied_by.kind === "token" ? (
          <Trans>Applied by {name} (project token)</Trans>
        ) : (
          <Trans>Applied by {name}</Trans>
        ),
      at: applied_at,
    });
  }
  if (state === "cancelled") {
    steps.push({ key: "cancelled", text: <Trans>Cancelled</Trans>, at: changeRequest.updated_at });
  }
  if (state === "superseded") {
    steps.push({
      key: "superseded",
      text: <Trans>Superseded: what it was based on changed</Trans>,
      at: changeRequest.updated_at,
    });
  }

  return (
    <ol className="flex flex-col gap-4">
      {steps.map((step) => (
        <li key={step.key} className="flex items-start gap-3 text-sm">
          {step.actor ? (
            <MemberAvatar name={step.actor} email="" className="size-7 rounded-full" />
          ) : (
            <span
              aria-hidden
              className="flex size-7 shrink-0 items-center justify-center rounded-full bg-raised text-muted-foreground"
            >
              {step.pending ? (
                <CircleDashedIcon className="size-3.5" />
              ) : (
                <GitPullRequestArrowIcon className="size-3.5" />
              )}
            </span>
          )}
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className={cn(step.pending && "text-muted-foreground")}>{step.text}</span>
            {step.at ? (
              <time dateTime={step.at} className="text-xs text-muted-foreground">
                {formatDateTime(i18n, step.at)}
              </time>
            ) : null}
            {step.comment ? (
              <blockquote className="mt-1 border-l-2 pl-3 whitespace-pre-wrap text-muted-foreground">
                {step.comment}
              </blockquote>
            ) : null}
          </div>
        </li>
      ))}
    </ol>
  );
}
