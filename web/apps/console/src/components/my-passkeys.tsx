import {
  beginMyPasskeyRegistration,
  type Passkey,
  registerMyPasskey,
  removeMyPasskey,
  renameMyPasskey,
} from "@flagnetic/api";
import { zodResolver } from "@hookform/resolvers/zod";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery } from "@tanstack/react-query";
import { PlusIcon, UserRoundKeyIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";

import { ExperimentalBadge } from "@/components/experimental-badge";
import { PasskeyList, PasskeyNotice, PasskeysUnavailable } from "@/components/passkey-list";
import { PasskeyRefusal } from "@/components/passkey-refusal";
import { QueryError } from "@/components/query-error";
import { type Confirmed, useReauthentication } from "@/components/reauthentication";
import { RowDialog, RowMenu, RowMenuItem } from "@/components/row-dialogs";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog } from "@/components/ui/dialog";
import { DialogForm } from "@/components/ui/dialog-form";
import { Field } from "@/components/ui/field";
import { FormRefusal } from "@/components/ui/form-page";
import { Input } from "@/components/ui/input";
import { SettingsSection } from "@/components/ui/settings-section";
import { Skeleton } from "@/components/ui/skeleton";
import { type ApiError, unwrap } from "@/lib/errors";
import { useExperimentalFeature } from "@/lib/experimental-features";
import { useListMutation } from "@/lib/mutations";
import { passkeyNameLimit, suggestedPasskeyName } from "@/lib/passkeys";
import { formRefusal } from "@/lib/problem-messages";
import { myPasskeysQuery } from "@/lib/queries";
import { type PasskeyResume, resumeAddress } from "@/lib/reauthentication";
import { createPasskey } from "@/lib/webauthn";

/** The page the card is on, which a provider sends the member back to. */
const page = "/settings/sign-in-methods";

export type MyPasskeysProps = {
  /** What the member was doing when they left to confirm who they are through a provider. */
  resume?: PasskeyResume;
};

/**
 * The member's passkeys: adding one, renaming and removing them. Adding
 * and removing need a recent sign-in, so the member may be asked to
 * confirm who they are first; what they were doing then goes on. Absent
 * while the instance has passkeys switched off.
 */
export function MyPasskeys({ resume }: MyPasskeysProps) {
  const { t } = useLingui();
  const on = useExperimentalFeature("passkeys");
  const passkeys = useQuery({ ...myPasskeysQuery, enabled: on });
  const { confirmed, dialog } = useReauthentication();
  const [adding, setAdding] = useState(resume?.add_passkey === true);
  const [renaming, setRenaming] = useState<Passkey>();
  // By identifier, since the list may still be on its way when the page
  // opens to resume a removal.
  const [removing, setRemoving] = useState(resume?.remove_passkey);

  // Asked for before the name, though the options are only used after it:
  // the server says here whether the member may add one at all, or must
  // confirm who they are first, and a provider's confirmation leaves the
  // page, which would lose a name already typed.
  const start = useMutation({
    mutationFn: () =>
      confirmed(
        () => unwrap(beginMyPasskeyRegistration()),
        resumeAddress(page, { add_passkey: true }),
      ),
    meta: { toast: false, readsAuditAgain: false },
    onSuccess: () => setAdding(true),
  });

  if (!on) return null;
  const held = passkeys.data;
  let body: ReactNode;
  if (held === undefined) {
    body = passkeys.isError ? (
      <QueryError error={passkeys.error} onRetry={() => void passkeys.refetch()} />
    ) : (
      <Skeleton className="h-12 w-full" aria-busy />
    );
  } else if (held === null) {
    body = <PasskeysUnavailable />;
  } else if (held.length === 0) {
    body = (
      <PasskeyNotice icon={<UserRoundKeyIcon aria-hidden />}>
        <Trans>
          You have no passkey yet. Adding one takes a few seconds on the device you are using now.
        </Trans>
      </PasskeyNotice>
    );
  } else {
    body = (
      <PasskeyList
        passkeys={held}
        label={t`Your passkeys`}
        actions={(passkey) => {
          const name = passkey.name;
          return (
            <RowMenu name={name}>
              <RowMenuItem label={t`Rename ${name}`} onSelect={() => setRenaming(passkey)}>
                <Trans>Rename</Trans>
              </RowMenuItem>
              <RowMenuItem
                label={t`Remove ${name}`}
                destructive
                onSelect={() => setRemoving(passkey.id)}
              >
                <Trans>Remove</Trans>
              </RowMenuItem>
            </RowMenu>
          );
        }}
      />
    );
  }

  return (
    <SettingsSection
      title={<Trans>Passkeys</Trans>}
      badge={<ExperimentalBadge />}
      description={
        <Trans>
          Sign in with a fingerprint, a face or a PIN instead of a password. While you hold one,
          signing in with your password asks for it too.
        </Trans>
      }
      actions={
        held ? (
          <Button
            variant={held.length === 0 ? "default" : "outline"}
            disabled={start.isPending}
            onClick={() => start.mutate()}
          >
            <PlusIcon aria-hidden />
            <Trans>Add a passkey</Trans>
          </Button>
        ) : undefined
      }
    >
      <FormRefusal refusal={start.error} />
      {body}
      <Dialog
        open={adding}
        onOpenChange={setAdding}
        title={t`Add a passkey`}
        description={
          <Trans>
            Name it after where it lives, so you recognise it later. Your browser then asks where to
            keep it.
          </Trans>
        }
      >
        {adding ? <NewPasskey confirmed={confirmed} onClose={() => setAdding(false)} /> : null}
      </Dialog>
      <RowDialog
        row={renaming}
        onClose={() => setRenaming(undefined)}
        title={() => t`Rename passkey`}
      >
        {(passkey) => <RenamePasskey passkey={passkey} onClose={() => setRenaming(undefined)} />}
      </RowDialog>
      <RemoveMyPasskey
        passkey={held?.find((passkey) => passkey.id === removing)}
        confirmed={confirmed}
        onClose={() => {
          setRemoving(undefined);
          // "Remove one first" is no longer true once one is removed.
          start.reset();
        }}
      />
      {dialog}
    </SettingsSection>
  );
}

/**
 * The form of a passkey's name. It is held to what the server takes before
 * anything is sent, because by the time the server judged a new passkey's
 * name, the device would have created a passkey the instance then refuses.
 */
function usePasskeyNameForm(name: string) {
  const { i18n } = useLingui();
  const limit = passkeyNameLimit;
  const schema = z.object({
    name: z
      .string()
      .trim()
      .min(1, i18n._(msg`Enter a name.`))
      .refine((value) => [...value].length <= limit, i18n._(msg`At most ${limit} characters.`)),
  });
  return useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { name },
  });
}

/** Names the new passkey, then has the browser create it. */
function NewPasskey({ confirmed, onClose }: { confirmed: Confirmed; onClose: () => void }) {
  const { i18n, t } = useLingui();
  const form = usePasskeyNameForm(suggestedPasskeyName(i18n, navigator.userAgent));
  const add = useListMutation(
    ({ name }: { name: string }) =>
      confirmed(
        async () => {
          // New options each time: they are good for five minutes and one
          // answer, and an answer that came too late would leave a passkey
          // on the device that the instance does not know.
          const credential = await createPasskey(await unwrap(beginMyPasskeyRegistration()));
          return unwrap(registerMyPasskey({ body: { credential, name } }));
        },
        resumeAddress(page, { add_passkey: true }),
      ),
    myPasskeysQuery.queryKey,
    () => {
      onClose();
      toast.success(t`The passkey is added.`);
    },
  );
  return (
    <DialogForm
      onSubmit={form.handleSubmit((values) => add.mutate(values))}
      onCancel={onClose}
      submitLabel={<Trans>Continue</Trans>}
      pending={add.isPending}
      dirty={form.formState.isDirty}
    >
      <Field
        label={<Trans>Name</Trans>}
        error={form.formState.errors.name?.message}
        refusal={add.error}
        pointer="/name"
      >
        <Input autoComplete="off" {...form.register("name")} />
      </Field>
      <PasskeyRefusal error={formRefusal(add.error, ["/name"])} doing="creating" />
    </DialogForm>
  );
}

function RenamePasskey({ passkey, onClose }: { passkey: Passkey; onClose: () => void }) {
  const { t } = useLingui();
  const form = usePasskeyNameForm(passkey.name);
  const rename = useListMutation(
    (body: { name: string }) => unwrap(renameMyPasskey({ path: { passkey: passkey.id }, body })),
    myPasskeysQuery.queryKey,
    () => {
      onClose();
      toast.success(t`The passkey is renamed.`);
    },
  );
  return (
    <DialogForm
      onSubmit={form.handleSubmit((values) => rename.mutate(values))}
      onCancel={onClose}
      submitLabel={<Trans>Save</Trans>}
      pending={rename.isPending}
      refusal={formRefusal(rename.error, ["/name"])}
      dirty={form.formState.isDirty}
    >
      <Field
        label={<Trans>Name</Trans>}
        error={form.formState.errors.name?.message}
        refusal={rename.error}
        pointer="/name"
      >
        <Input autoComplete="off" {...form.register("name")} />
      </Field>
    </DialogForm>
  );
}

function RemoveMyPasskey({
  passkey,
  confirmed,
  onClose,
}: {
  passkey: Passkey | undefined;
  confirmed: Confirmed;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const remove = useListMutation(
    (id: string) =>
      confirmed(
        () => unwrap(removeMyPasskey({ path: { passkey: id } })),
        resumeAddress(page, { remove_passkey: id }),
      ),
    myPasskeysQuery.queryKey,
    () => {
      onClose();
      toast.success(t`The passkey is removed.`);
    },
  );
  const name = passkey?.name ?? "";
  return (
    <ConfirmDialog
      open={passkey !== undefined}
      onOpenChange={(open) => {
        if (!open) {
          remove.reset();
          onClose();
        }
      }}
      title={t`Remove “${name}”`}
      confirmLabel={<Trans>Remove passkey</Trans>}
      destructive
      pending={remove.isPending}
      refusal={remove.error}
      refusalBanner={lastWayInBanner}
      onConfirm={() => passkey && remove.mutate(passkey.id)}
    >
      <p>
        <Trans>
          You can no longer sign in with it. Also delete it in your phone's or browser's password
          settings, or it is still offered there.
        </Trans>
      </p>
    </ConfirmDialog>
  );
}

/** Why the caller's last way in stays, for a dialog removing their passkeys. */
export function lastWayInBanner(error: ApiError): ReactNode {
  return error.code === "last_auth_method" ? (
    <Banner tone="error" role="alert" title={<Trans>Not removed: it is your last way in</Trans>}>
      <Trans>
        No password or linked provider would let you in without it. Add another passkey or link a
        provider first.
      </Trans>
    </Banner>
  ) : undefined;
}
