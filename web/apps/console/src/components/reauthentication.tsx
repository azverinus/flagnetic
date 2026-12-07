import { beginReauthentication, type Me, reauthenticate } from "@flagnetic/api";
import { zodResolver } from "@hookform/resolvers/zod";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { UserRoundKeyIcon } from "lucide-react";
import { type ReactNode, useCallback, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

import { OrDivider } from "@/components/or-divider";
import { PasskeyRefusal } from "@/components/passkey-refusal";
import { ProviderButton } from "@/components/provider-button";
import { QueryError } from "@/components/query-error";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { FormRefusal } from "@/components/ui/form-page";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { reauthenticateStartPath } from "@/lib/auth-providers";
import { ApiError, unwrap } from "@/lib/errors";
import { forgetsSecret } from "@/lib/mutations";
import { formRefusal } from "@/lib/problem-messages";
import { authMethodsOfQuery, meQuery, myIdentitiesQuery, myPasskeysQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";
import { rememberReauthenticating } from "@/lib/reauthentication";
import { askForPasskey } from "@/lib/webauthn";

/** The member closed the dialog without confirming, so the action was not done. */
export class ReauthenticationCancelled extends Error {}

/**
 * Runs an action that may need a recent sign-in. While the server refuses
 * it for want of one, the member is asked to confirm who they are, and the
 * action then runs again. `returnTo` is the page that picks the action up
 * after a provider confirmed them, since the browser leaves this one for
 * it. Rejects with {@link ReauthenticationCancelled} when they cancel.
 */
export type Confirmed = <T>(action: () => Promise<T>, returnTo: string) => Promise<T>;

type Asking = {
  email: string;
  returnTo: string;
  confirm: () => void;
  cancel: () => void;
};

/**
 * Re-authentication for a screen whose actions may need it: `confirmed`
 * runs one, and `dialog` is where the member is asked, rendered anywhere
 * on the screen. `reason` says there why this screen asks; without it the
 * dialog speaks of adding and removing passkeys.
 */
export function useReauthentication(reason?: ReactNode): {
  confirmed: Confirmed;
  dialog: ReactNode;
} {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState<Asking>();

  const confirmed = useCallback<Confirmed>(
    async (action, returnTo) => {
      try {
        return await action();
      } catch (error) {
        if (!(error instanceof ApiError && error.code === "reauthentication_required")) throw error;
      }
      const email = queryClient.getQueryData<Me>(meQuery.queryKey)?.member?.email ?? "";
      // The dialog opens whole: it offers what the member holds.
      await readAhead({ queryClient }, (read) => [
        read(myPasskeysQuery),
        read(myIdentitiesQuery),
        read(authMethodsOfQuery(email)),
      ]);
      await new Promise<void>((confirm, reject) =>
        setAsking({
          email,
          returnTo,
          confirm,
          cancel: () => reject(new ReauthenticationCancelled()),
        }),
      );
      return action();
    },
    [queryClient],
  );

  const dialog = (
    <Dialog
      open={asking !== undefined}
      onOpenChange={(open) => {
        if (open) return;
        setAsking(undefined);
        asking?.cancel();
      }}
      title={t`Confirm it is you`}
      description={
        reason ?? (
          <Trans>
            You signed in more than 10 minutes ago. Adding or removing a passkey changes who can get
            into your account, so confirm first.
          </Trans>
        )
      }
    >
      {asking ? (
        <WaysToConfirm
          email={asking.email}
          returnTo={asking.returnTo}
          onConfirmed={() => {
            setAsking(undefined);
            asking.confirm();
          }}
          onCancel={() => {
            setAsking(undefined);
            asking.cancel();
          }}
        />
      ) : null}
    </Dialog>
  );
  return { confirmed, dialog };
}

/**
 * What the member may confirm with: a passkey when they hold one, the
 * password only when they hold none or passkeys are switched off, and the
 * providers they linked. An email whose domain is enforced to a provider confirms through it alone,
 * as it signs in.
 */
function WaysToConfirm({
  email,
  returnTo,
  onConfirmed,
  onCancel,
}: {
  email: string;
  returnTo: string;
  onConfirmed: () => void;
  onCancel: () => void;
}) {
  const passkeys = useQuery(myPasskeysQuery);
  const held = useQuery(myIdentitiesQuery);
  const methods = useQuery(authMethodsOfQuery(email));

  const failed = [passkeys, held, methods].find((query) => query.isError);
  let body: ReactNode;
  if (failed) {
    body = <QueryError error={failed.error} onRetry={() => void failed.refetch()} />;
  } else if (passkeys.data === undefined || !held.data || !methods.data) {
    body = <Skeleton className="h-9 w-full" aria-busy />;
  } else {
    const enforced = methods.data.enforced_provider?.slug;
    const providers = held.data.identities.filter(
      (identity) =>
        identity.provider_enabled && (enforced === undefined || identity.provider === enforced),
    );
    const icons = new Map(methods.data.providers.map(({ slug, icon }) => [slug, icon]));
    const byPasskey = enforced === undefined && (passkeys.data?.length ?? 0) > 0;
    const byPassword =
      enforced === undefined &&
      !byPasskey &&
      held.data.password.set &&
      methods.data.local_login_enabled;
    body = (
      <>
        {byPasskey ? <PasskeyConfirmation onConfirmed={onConfirmed} /> : null}
        {byPassword ? <PasswordConfirmation onConfirmed={onConfirmed} /> : null}
        {(byPasskey || byPassword) && providers.length > 0 ? <OrDivider /> : null}
        {providers.map((identity) => {
          const name = identity.provider_name;
          return (
            <ProviderButton
              key={identity.id}
              icon={icons.get(identity.provider) ?? "key"}
              href={reauthenticateStartPath(identity.provider, returnTo)}
              onClick={rememberReauthenticating}
            >
              <Trans>Continue with {name}</Trans>
            </ProviderButton>
          );
        })}
        {byPasskey && held.data.password.set ? (
          <p className="text-xs text-muted-foreground">
            <Trans>You hold a passkey, so your password alone is not enough here.</Trans>
          </p>
        ) : null}
        {!byPasskey && !byPassword && providers.length === 0 ? (
          <p className="text-sm">
            <Trans>
              Nothing you hold can confirm it from here. Sign out and sign in again, then repeat
              this within 10 minutes.
            </Trans>
          </p>
        ) : null}
      </>
    );
  }
  return (
    <>
      {body}
      <DialogActions>
        <Button variant="outline" onClick={onCancel}>
          <Trans>Cancel</Trans>
        </Button>
      </DialogActions>
    </>
  );
}

function PasskeyConfirmation({ onConfirmed }: { onConfirmed: () => void }) {
  const queryClient = useQueryClient();
  const confirm = useMutation({
    mutationFn: async () => {
      const credential = await askForPasskey(await unwrap(beginReauthentication()));
      await unwrap(reauthenticate({ body: { credential } }));
    },
    meta: { toast: false },
    onSuccess: onConfirmed,
    onError: (error) => {
      // Their last passkey was removed elsewhere since, or passkeys were
      // switched off: the dialog then asks for the password.
      if (
        error instanceof ApiError &&
        (error.code === "no_passkey" || error.code === "experimental_feature_disabled")
      ) {
        void queryClient.invalidateQueries({ queryKey: myPasskeysQuery.queryKey });
      }
    },
  });
  return (
    <>
      <PasskeyRefusal error={confirm.error} doing="asking" />
      <Button className="w-full" disabled={confirm.isPending} onClick={() => confirm.mutate()}>
        <UserRoundKeyIcon aria-hidden />
        <Trans>Confirm with a passkey</Trans>
      </Button>
    </>
  );
}

function PasswordConfirmation({ onConfirmed }: { onConfirmed: () => void }) {
  const { i18n } = useLingui();
  const queryClient = useQueryClient();
  const schema = z.object({ password: z.string().min(1, i18n._(msg`Enter your password.`)) });
  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { password: "" },
  });
  const confirm = useMutation({
    mutationFn: (body: { password: string }) => unwrap(reauthenticate({ body })),
    ...forgetsSecret,
    meta: { toast: false },
    onSuccess: onConfirmed,
    onError: (error) => {
      // They added a passkey elsewhere since: the dialog then asks for it.
      if (error instanceof ApiError && error.code === "second_factor_required") {
        void queryClient.invalidateQueries({ queryKey: myPasskeysQuery.queryKey });
      }
    },
  });
  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={form.handleSubmit((values) => confirm.mutate(values))}
    >
      <Field
        label={<Trans>Password</Trans>}
        error={form.formState.errors.password?.message}
        refusal={confirm.error}
        pointer="/password"
      >
        <Input type="password" autoComplete="current-password" {...form.register("password")} />
      </Field>
      <FormRefusal refusal={formRefusal(confirm.error, ["/password"])} />
      <Button type="submit" className="w-full" disabled={confirm.isPending}>
        <Trans>Confirm</Trans>
      </Button>
    </form>
  );
}
