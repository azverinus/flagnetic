import { archiveFlag, deleteFlag, type Flag, restoreFlag } from "@flagnetic/api";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useCan, useMissingPermissionReason } from "@/lib/access";
import { cn } from "@/lib/cn";
import { ApiError, unwrap } from "@/lib/errors";
import { ifMatch } from "@/lib/http";
import { flagQuery, flagsQueryKey } from "@/lib/queries";

export type Retiring = "archive" | "restore" | "delete";

/**
 * Archiving, restoring and deleting: the steps of retiring a flag. The menu
 * items go behind the header's "More actions" and the same steps are rows
 * of the Settings tab's danger zone; the dialogs that confirm them stay
 * outside the menu, which unmounts its items once it closes.
 */
export function useFlagLifecycle(
  project: string,
  flag: Flag,
  /** The protected environments the flag is on in, by name. */
  protectedOn: readonly string[],
): {
  menu: ReactNode;
  dialogs: ReactNode;
  /** Asks to confirm a step, as its menu item does. */
  ask: (action: Retiring) => void;
  /** Why a step is refused to the member here, if it is. */
  refused: (action: Retiring) => string | undefined;
} {
  const { i18n, t } = useLingui();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [asking, setAsking] = useState<Retiring>();
  const key = flag.key;
  const detailKey = flagQuery(project, flag.key).queryKey;
  const can = useCan("flag.archive");
  const reason = useMissingPermissionReason("flag.archive");

  const act = useMutation({
    mutationFn: async (action: Retiring) => {
      const options = { path: { project, flag: flag.key }, headers: ifMatch(flag.version) };
      if (action === "archive") return unwrap(archiveFlag(options));
      if (action === "restore") return unwrap(restoreFlag(options));
      await unwrap(deleteFlag(options));
      return undefined;
    },
    meta: { toast: false },
    onSuccess: async (saved, action) => {
      void queryClient.invalidateQueries({ queryKey: [...flagsQueryKey(project), "list"] });
      setAsking(undefined);
      if (action === "delete") {
        toast.success(t`The flag ${key} is deleted.`);
        await navigate({ to: "/projects/$project/flags", params: { project } });
        queryClient.removeQueries({ queryKey: detailKey });
        return;
      }
      if (saved) queryClient.setQueryData(detailKey, saved);
      toast.success(
        action === "archive" ? t`The flag ${key} is archived.` : t`The flag ${key} is restored.`,
      );
    },
    onError: (error) => {
      // The dialog explains the refusal; a newer version is read so that
      // confirming again is based on it.
      if (error instanceof ApiError && error.code === "version_mismatch") {
        void queryClient.invalidateQueries({ queryKey: detailKey });
      }
    },
  });
  const ask = (action: Retiring) => {
    act.reset();
    setAsking(action);
  };
  const dialog = (action: Retiring) => ({
    open: asking === action,
    onOpenChange: (open: boolean) => !open && setAsking(undefined),
    pending: act.isPending,
    refusal: act.error,
    onConfirm: () => act.mutate(action),
  });
  // Archiving or restoring a flag that is on in a protected environment
  // changes what that environment's SDKs receive, which it refuses with no
  // change request that carries it: the flag is switched off there first.
  const names = new Intl.ListFormat(i18n.locale, { type: "conjunction" }).format(protectedOn);
  const protectedReason =
    protectedOn.length > 0
      ? t`The flag is on in ${names}, which is protected, so archiving or restoring it would change what its SDKs receive. Switch it off there first.`
      : undefined;
  const refusedReason = (action: Retiring) =>
    can ? (action === "delete" ? undefined : protectedReason) : reason;
  const item = (action: Retiring, label: ReactNode, destructive = false) => {
    const why = refusedReason(action);
    const refused = why !== undefined;
    // A refused item is marked disabled rather than made disabled: a disabled
    // menu item is skipped by the keyboard and takes no pointer, so its
    // reason could be neither reached nor hovered.
    return (
      <DropdownMenuItem
        aria-disabled={refused ? true : undefined}
        title={why}
        className={cn(
          destructive && "text-destructive focus:text-destructive",
          refused && "opacity-50",
        )}
        onSelect={(event) => {
          if (refused) {
            event.preventDefault();
            return;
          }
          ask(action);
        }}
      >
        {label}
      </DropdownMenuItem>
    );
  };

  return {
    ask,
    refused: refusedReason,
    menu:
      flag.archived_at === null ? (
        item("archive", <Trans>Archive</Trans>)
      ) : (
        <>
          {item("restore", <Trans>Restore</Trans>)}
          {item("delete", <Trans>Delete</Trans>, true)}
        </>
      ),
    dialogs: (
      <>
        <ConfirmDialog
          {...dialog("archive")}
          title={t`Archive ${key}`}
          confirmLabel={<Trans>Archive flag</Trans>}
        >
          <p>
            <Trans>
              SDKs stop receiving the flag in every environment and code falls back to its default.
              It can be restored later; refused while another flag requires it.
            </Trans>
          </p>
        </ConfirmDialog>
        <ConfirmDialog
          {...dialog("restore")}
          title={t`Restore ${key}`}
          confirmLabel={<Trans>Restore flag</Trans>}
        >
          <p>
            <Trans>
              SDKs receive the flag again, configured in every environment as it was left.
            </Trans>
          </p>
        </ConfirmDialog>
        <ConfirmDialog
          {...dialog("delete")}
          title={t`Delete ${key}`}
          confirmLabel={<Trans>Delete flag</Trans>}
          destructive
          typeToConfirm={flag.key}
        >
          <p>
            <Trans>
              The flag and its configuration in every environment are deleted. This cannot be taken
              back; its audit entries stay.
            </Trans>
          </p>
        </ConfirmDialog>
      </>
    ),
  };
}
