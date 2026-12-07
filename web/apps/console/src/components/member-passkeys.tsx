import {
  type Member,
  type Passkey,
  removeMemberPasskey,
  removeMemberPasskeys,
} from "@flagnetic/api";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";

import { ExperimentalBadge } from "@/components/experimental-badge";
import { useMemberActions } from "@/components/member-actions";
import { lastWayInBanner } from "@/components/my-passkeys";
import { PasskeyList, PasskeysUnavailable } from "@/components/passkey-list";
import { QueryError } from "@/components/query-error";
import { useReauthentication } from "@/components/reauthentication";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { SettingsSection } from "@/components/ui/settings-section";
import { Skeleton } from "@/components/ui/skeleton";
import { type ApiError, unwrap } from "@/lib/errors";
import { useExperimentalFeature } from "@/lib/experimental-features";
import { memberName } from "@/lib/members";
import { useListMutation } from "@/lib/mutations";
import { authMethodsOfQuery, memberIdentitiesQuery, memberPasskeysQuery } from "@/lib/queries";
import { type PasskeyResume, resumeAddress } from "@/lib/reauthentication";

export type MemberPasskeysProps = {
  member: Member;
  /** Whether the member is the instance admin looking at them. */
  self: boolean;
  /** What to pick up after a provider confirmed who the instance admin is. */
  resume?: PasskeyResume;
};

/**
 * A member's passkeys for an instance admin, who removes those of a member
 * that lost them, the last way in included: the page then says how to let
 * the member back in. Their own passkeys an instance admin removes as any
 * member does: after a recent sign-in, and never the last way in. While
 * passkeys are switched off the card is absent, and the page still says how
 * to let in a member whom nothing else signs in.
 */
export function MemberPasskeys({ member, self, resume }: MemberPasskeysProps) {
  const { t } = useLingui();
  const on = useExperimentalFeature("passkeys");
  const passkeys = useQuery({ ...memberPasskeysQuery(member.id), enabled: on });
  const passkeysOnly = usePasskeysOnly(member);
  const actions = useMemberActions({ member, self });
  const { confirmed, dialog } = useReauthentication();
  // A passkey's identifier, or "all".
  const [removing, setRemoving] = useState(resume?.remove_passkey);
  const name = memberName(member);
  const held = passkeys.data;
  const count = held?.length ?? 0;
  const one = held?.find((passkey) => passkey.id === removing);
  const all = removing === "all" && count > 0;

  const remove = useListMutation(
    (target: string) =>
      confirmed(
        () =>
          unwrap(
            target === "all"
              ? removeMemberPasskeys({ path: { member: member.id } })
              : removeMemberPasskey({ path: { member: member.id, passkey: target } }),
          ),
        resumeAddress(`/admin/members/${member.id}/sign-in-methods`, { remove_passkey: target }),
      ),
    memberPasskeysQuery(member.id).queryKey,
    () => {
      setRemoving(undefined);
      toast.success(all ? t`The passkeys are removed.` : t`The passkey is removed.`);
    },
  );
  const passkeyDialog = {
    destructive: true,
    pending: remove.isPending,
    refusal: remove.error,
    refusalBanner: lastWayInBanner,
    onOpenChange: (open: boolean) => {
      if (!open) {
        remove.reset();
        setRemoving(undefined);
      }
    },
    onConfirm: () => removing && remove.mutate(removing),
  };
  const onlyWayIn =
    passkeysOnly && !self && !remove.error ? (
      <Banner
        tone="warning"
        title={<Trans>This is their only way in</Trans>}
        // Apart from the dialog's paragraph, and not as quiet as it.
        className="mt-2 text-foreground"
      >
        <Trans>
          No password or linked provider lets them in, so issue a password reset link afterwards.
        </Trans>
      </Banner>
    ) : null;

  let body: ReactNode;
  if (held === undefined) {
    body = passkeys.isError ? (
      <QueryError error={passkeys.error} onRetry={() => void passkeys.refetch()} />
    ) : (
      <Skeleton className="h-12 w-full" aria-busy />
    );
  } else if (held === null) {
    body = <PasskeysUnavailable />;
  } else if (count === 0) {
    body = (
      <p className="text-sm text-muted-foreground">
        <Trans>{name} holds no passkey.</Trans>
      </p>
    );
  } else {
    body = (
      <PasskeyList
        passkeys={held}
        label={t`The passkeys of ${name}`}
        actions={({ id, name: passkeyName }: Passkey) => (
          <Button
            variant="ghost"
            size="sm"
            aria-label={t`Remove ${passkeyName}`}
            onClick={() => setRemoving(id)}
          >
            <Trans>Remove</Trans>
          </Button>
        )}
      />
    );
  }
  const removedName = one?.name ?? "";

  return (
    <>
      {passkeysOnly && (!on || (held !== undefined && count === 0)) ? (
        <Banner
          tone="warning"
          role="status"
          title={<Trans>{name} has no way to sign in now</Trans>}
          action={
            <Button variant="outline" size="sm" onClick={() => actions.ask("reset")}>
              <Trans>Issue a password reset link</Trans>
            </Button>
          }
        >
          {on ? (
            <Trans>
              They hold no password and no linked account that lets them in. Issue a password reset
              link and hand it to them: they choose a password with it and can add a new passkey.
            </Trans>
          ) : (
            <Trans>
              They hold no password and no linked account that lets them in. Issue a password reset
              link and hand it to them: they choose a password with it.
            </Trans>
          )}
        </Banner>
      ) : null}
      {on ? (
        <SettingsSection
          title={<Trans>Passkeys</Trans>}
          badge={<ExperimentalBadge />}
          description={
            held && count > 0 && !self ? (
              <Trans>When {name} loses a device, remove its passkey here.</Trans>
            ) : undefined
          }
          actions={
            count > 0 ? (
              <Button variant="outline" size="sm" onClick={() => setRemoving("all")}>
                <Trans>Remove all</Trans>
              </Button>
            ) : undefined
          }
        >
          {body}
        </SettingsSection>
      ) : null}
      <ConfirmDialog
        {...passkeyDialog}
        open={one !== undefined}
        title={t`Remove “${removedName}”`}
        confirmLabel={<Trans>Remove passkey</Trans>}
      >
        <p>
          {self ? (
            <Trans>You can no longer sign in with it. Sessions already open stay open.</Trans>
          ) : (
            <Trans>
              It stops working for {name} at once. They are told by mail when the instance sends
              mail. Sessions already open stay open.
            </Trans>
          )}
        </p>
        {count === 1 ? onlyWayIn : null}
      </ConfirmDialog>
      <ConfirmDialog
        {...passkeyDialog}
        refusalBanner={lastPasskeysBanner}
        open={all}
        title={self ? t`Remove all your passkeys` : t`Remove every passkey of ${name}`}
        confirmLabel={t`${plural(count, { one: "Remove # passkey", other: "Remove # passkeys" })}`}
      >
        <p>
          {self ? (
            <Trans>You can no longer sign in with any of them. Open sessions stay open.</Trans>
          ) : (
            t`${plural(count, {
              one: "Their # passkey stops working at once.",
              other: "Their # passkeys stop working at once.",
            })} They are told by mail when the instance sends mail. Sessions already open stay open.`
          )}
        </p>
        {onlyWayIn}
      </ConfirmDialog>
      {actions.dialogs}
      {dialog}
    </>
  );
}

/**
 * Why an instance admin's own passkeys stay when removing them all would
 * leave no way in. Another passkey would not help: it would be removed too.
 */
function lastPasskeysBanner(error: ApiError): ReactNode {
  return error.code === "last_auth_method" ? (
    <Banner
      tone="error"
      role="alert"
      title={<Trans>Not removed: your passkeys are your last way in</Trans>}
    >
      <Trans>
        No password or linked provider would let you in without them. Keep a passkey, or link a
        provider first.
      </Trans>
    </Banner>
  ) : undefined;
}

/**
 * Whether passkeys are all that could let the member in, so that without
 * one only a password reset link does: an active member with no password
 * and no identity at an enabled provider. Not one whom a provider lets in
 * without either (their directory provisions them, or their email's domain
 * is enforced to it), nor while local login is disabled, when a password
 * would be of no use. False until it is known.
 */
function usePasskeysOnly(member: Member): boolean {
  const { data: held } = useQuery(memberIdentitiesQuery(member.id));
  const { data: methods } = useQuery(authMethodsOfQuery(member.email));
  return (
    member.status === "active" &&
    member.provider === null &&
    held !== undefined &&
    !held.password.set &&
    !held.identities.some((identity) => identity.provider_enabled) &&
    methods !== undefined &&
    methods.local_login_enabled &&
    methods.enforced_provider === undefined
  );
}
