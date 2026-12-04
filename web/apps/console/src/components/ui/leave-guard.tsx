import { Trans, useLingui } from "@lingui/react/macro";
import { useBlocker } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";

/** Where a navigation starts or ends: the path and its search parameters. */
export type Place = { pathname: string; search: object };

export type LeaveGuardProps = {
  /** Whether the page holds changes not saved yet; it asks only then. */
  when: boolean;
  /** Drops the unsaved changes, before the navigation goes on. */
  onDiscard?: () => void;
  /**
   * Saves the changes, answering whether they were saved. Given, the guard
   * offers a third choice that saves and goes on, or stays on the page
   * when the save does not go through, so its refusal can be read there.
   */
  onSave?: () => Promise<boolean>;
  /** What the third choice says: "Save and continue" unless the page proposes instead. */
  saveLabel?: ReactNode;
  /** The question's heading; "Leave without saving?" by default. */
  title?: string;
  /** What leaving would lose; a general sentence by default. */
  description?: ReactNode;
  /**
   * Whether a navigation keeps the page on screen, as opening a panel
   * beside it through the address does, so it is not asked about.
   */
  keeps?: (from: Place, to: Place) => boolean;
};

/**
 * Asks before unsaved changes are left behind: on any navigation in the
 * console, which a change of route, of tab or of the environment in the
 * address each is, the member chooses to discard the changes, keep
 * editing, or (where the page can) save and go on; closing or reloading
 * the browser's tab asks the browser's own question.
 */
export function LeaveGuard({
  when,
  onDiscard,
  onSave,
  saveLabel,
  title,
  description,
  keeps,
}: LeaveGuardProps) {
  const { t } = useLingui();
  const [saving, setSaving] = useState(false);
  const blocker = useBlocker({
    shouldBlockFn: ({ current, next }) => when && !keeps?.(current, next),
    // The browser's question is asked below, so a test can see it and a
    // router that leaves it out still asks.
    enableBeforeUnload: false,
    withResolver: true,
  });

  useEffect(() => {
    if (!when) return;
    const ask = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      // Older browsers ask only when this is set.
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [when]);

  const blocked = blocker.status === "blocked";
  const stay = () => {
    if (blocker.status === "blocked") blocker.reset();
  };

  const save = async () => {
    if (!onSave || blocker.status !== "blocked") return;
    const { proceed, reset } = blocker;
    setSaving(true);
    // A save that throws did not go through, as one that answers false.
    const saved = await onSave().catch(() => false);
    setSaving(false);
    if (saved) proceed();
    else reset();
  };

  return (
    <Dialog
      open={blocked}
      onOpenChange={(open) => {
        if (!open) stay();
      }}
      title={title ?? t`Leave without saving?`}
      description={description ?? <Trans>Your changes on this page will be lost.</Trans>}
      dismissible={!saving}
    >
      <DialogActions>
        <Button
          variant="destructive"
          className="sm:mr-auto"
          disabled={saving}
          onClick={() => {
            if (blocker.status !== "blocked") return;
            onDiscard?.();
            blocker.proceed();
          }}
        >
          <Trans>Discard changes</Trans>
        </Button>
        <Button variant="outline" disabled={saving} onClick={stay}>
          <Trans>Keep editing</Trans>
        </Button>
        {onSave ? (
          <Button disabled={saving} onClick={() => void save()}>
            {saveLabel ?? <Trans>Save and continue</Trans>}
          </Button>
        ) : null}
      </DialogActions>
    </Dialog>
  );
}
